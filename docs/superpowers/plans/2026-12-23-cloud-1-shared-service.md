# Cloud, part 1: the shared service and a phone without a computer — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Someone signs in with GitHub on the phone, adds an AI key and chats with the same agent, with no computer involved.

**Architecture:** One Cloudflare Worker for everybody. A small D1 database knows accounts; each account has its own Durable Object, `Brain`, that runs the existing Hono app over its own SQLite. Replies run inside the object's alarms in short segments that save the whole run, so a segment can end, or die, and the next one goes on. The phone speaks its existing Noise tunnel, with `Brain` in the computer's place.

**Tech Stack:** TypeScript, Hono, Cloudflare Workers, Durable Objects (SQLite, alarms), D1, `AsyncLocalStorage` (`nodejs_als`), `@noble/*`, React 19, Capacitor, `bun test`, Miniflare.

**Spec:** `docs/superpowers/specs/2026-12-23-cloud-agent-design.md` (Polish; the authority), within `docs/superpowers/specs/2026-12-23-sir-code-product-design.md`

## Global Constraints

- UI texts in English, plain and short. Comments in English, sparse, saying why. Match the style of the code around.
- TDD. Each task ends with green `bun run typecheck`, `bun test tests` and `bun run build`, then a commit. Baseline: 1335 tests pass.
- The desktop app and a phone paired with a computer behave exactly as before.
- One agent. No copy of chat, tool or prompt logic for the cloud.
- An account is taken from the verified connection, never from a path, body or header the client wrote.
- No key, token, code or message text in logs, errors, URLs' query strings (except GitHub's own `code` and `state`), commits or build output. `observability` stays off.
- Fail closed: unknown route, device, account or tool → refused. The owner's `OPENAI_API_KEY` is never used in the cloud.
- Limits per account: 25 MB a file, 100 MB of files, 3 replies at once, `DAILY_MESSAGE_LIMIT` replies a day, 500 outgoing tool requests a day.
- Segment: at most 40 outgoing requests, 10 minutes, or 10,000 pieces of streamed answer (one event of a model's stream), whichever comes first, counted over everything the alarm runs and while answers stream. Measured: 0.12 to 1 ms of CPU a piece; bytes do not matter. Without a phone for 2 minutes, a reply waits.
- Rows: Cloudflare's free day is 5 million rows read and 100,000 written for all accounts together, and every object stops when it is used up. A reply reads its chat once and keeps it in memory for the segment, not again for every tool call; text is saved in few rows. Each account has a daily share of rows, and a used-up day gives a true sentence with the time it renews (00:00 UTC). Task 10 measures rows per turn.
- Nothing is deployed for other people. No paid plan is turned on. No model names in code, commits or docs.

## Decisions

- **Module state** moves behind `scoped()`: one value per account through `AsyncLocalStorage`, one plain value on the computer. This keeps every import as it is.
- **All work of an account runs in one alarm at a time**, replies and helpers together, sharing the budget. Separate alarms would deadlock a reply that waits for its helper.
- **A saved run is the model's whole message list**, not the shortened note that "continue" uses today, so ordinary segments lose nothing. The note stays for replies the person stopped.
- **Tools and a crash:** a call saved as running and never finished is not run again. The model gets `This call was cut off and its result is unknown. Check before repeating it.` Waiting calls (approvals, questions, plans, `wait_subagent`, `task_output`) change nothing, so they are simply waited for again.
- **`Brain` speaks the relay's phone-side protocol** (`relay/README.md`), so `src/app/remote/link.ts` does not change. The address names the account by a random public `ref`; the token and the Noise key prove the device.
- **What was measured** (`cloud/README.md`): an alarm has 30 s of CPU in all its rounds together, 50 outgoing requests and 15 minutes; the next one starts anew. A Worker cannot read its own CPU, so the bytes read stand in for it: 12 MB of model stream cost 2.5 to 5 s. A crash can come at any time, also long after a deploy.
- **The Worker in front has 10 ms**, so it only routes. Everything of the sign-in that hashes, asks GitHub or touches D1 runs in one Durable Object, `Desk`; a wrong token is found by the account's `Brain`.
- **Web search:** the computer searches in a hidden browser when no search key exists; the cloud has none. The owner may set one search key for everybody, 30 searches a day per account. Without it `web_search` is not offered, and `fetch_url` still works.

## File Structure

| File | Responsibility |
|---|---|
| `src/worker/scope.ts` | `scoped`, `runInScope`: state per account |
| `src/worker/service.ts` | `callService`: the only way to the file and tool service |
| `src/worker/runs.ts` | Saving, loading and listing runs |
| `src/worker/segment.ts` | The budget of a segment and how work asks to end it |
| `src/worker/cloud/index.ts` | The Worker: sign-in pages, and passing sockets to a `Brain` |
| `src/worker/cloud/brain.ts` | The Durable Object: scope, alarm, app |
| `src/worker/cloud/door.ts` | Devices, handshake, tunnel, allowed routes |
| `src/worker/cloud/sqlite.ts` | `D1Database` over the object's SQLite |
| `src/worker/cloud/files.ts`, `tools.ts` | Files in SQLite, and the cloud's answer to `callService` |
| `src/worker/cloud/accounts.ts`, `github.ts`, `vault.ts`, `outbound.ts` | Accounts, GitHub, sealed keys, guarded requests |
| `src/shared/tools/*.mjs` | Edit, search and page rules used by both computer and cloud |
| `cloud/wrangler.jsonc`, `cloud/README.md` | Configuration and what the owner sets up |

## Review Focus

1. Two people use the service in the same isolate at the same moment: neither sees the other's chats, running replies, live events, keys or helper state.
2. The object dies between a tool's effect and its saved result: the effect happens once, and the reply goes on.
3. The phone comes back while a reply is moving between segments: the text is whole and nothing appears twice.
4. A person taps Stop while a reply waits or sleeps between segments: it stops and does not start again.
5. The daily limit of the free plan runs out mid-reply: the phone says when it can go on, and the reply is kept.

---

### Task 1: Measure the free plan

**Files:** Create `cloud/probe/worker.ts`, `cloud/probe/wrangler.jsonc`, `cloud/probe/run.mjs`, `cloud/README.md`

**Needs the owner:** a free Cloudflare account and a token, given through the secure form, never in chat. Tasks 2 and 3 do not wait for this. Tasks 4 to 10 do.

- [ ] Write a probe with one Durable Object and these measurements, each printed as one JSON line: CPU milliseconds an alarm may burn before `exceededCpu` (steps 5, 10, 20, 50, 100, 500, 2000); outgoing requests before a refusal in one alarm and whether the next alarm starts from zero; whether a request to the object itself opens a fresh budget; how long an alarm holds one silent streamed response (up to 16 minutes); what a redeploy does to a running alarm; bytes one row and one object take.
- [ ] Bundle the real worker once with `wrangler deploy --dry-run -c cloud/probe/wrangler.jsonc` and record its size and, deployed, its startup time.
- [ ] Measure the CPU of a real turn: parse a 200 KB streamed answer and build the prompt of a 100-message chat, inside the object.
- [ ] Run it, write the numbers with their date into `cloud/README.md`, delete the probe's Worker, commit.
- [ ] **Gate.** Go on only when a real turn fits the CPU of one alarm with room for twice as much, and a new alarm has a new request budget. Otherwise stop and bring the owner the numbers and two choices: the plan for 5 $ or another host. If the real request budget differs from 50, set the segment to 80% of it.

### Task 2: State that belongs to an account

**Files:** Create `src/worker/scope.ts`; Modify `replyRegistry.ts`, `backgroundTasks.ts` (`boot`, `waiting`, `collected`, `revived`), `subagents.ts` (`controllers`, `runTasks`), `schedules.ts` (`starting`), `checkpoints.ts` (`helperReplies`), `voicePrompt.ts` (`voiceChats`), `voice.ts` (`cached`), `planLimits.ts` (`recent`), `wake.ts` (`token`), `routes/chat.ts` (`arriving`), `wrangler.jsonc` (`"compatibility_flags": ["nodejs_als"]`); Test `tests/scope.test.ts`

**Produces:**
```ts
export type Scope = { readonly id: string }
/** One value per scope, made on first use. Outside every scope: one shared value, as on the computer. */
export function scoped<T extends object>(make: () => T): T        // a proxy, so call sites stay as they are
export function scopedValue<T>(make: () => T): { get(): T; set(value: T): void }   // for `let boot`, `token`, `revived`
export function runInScope<T>(scope: Scope, work: () => T): T
export const currentScope: () => Scope | null
```
Values live in a `WeakMap<Scope, …>`, so an object that goes away takes its state with it. `scoped` binds methods to the real value: `Map` and `Set` reject a proxy as `this`.

- [ ] Test `scoped`: two scopes with interleaved awaits, timers and a `ReadableStream` keep separate `Map`s; no scope gives one shared value; iteration, `size` and spread work.
- [ ] Test `replies`: the same conversation id runs in two scopes at once, and `stop` in one leaves the other running.
- [ ] Test the list: read every file of `src/worker`, find module-level `let` and `new Map|Set|WeakMap(`, and fail unless it is scoped or on a list with its reason. Allowed: constant tables, `modelCache` and `modelInflight` (public model lists), `ready` (keyed by database), `appFetch`, `catalogSizes`, `text` in `skills/createTool.ts`, `byTool`.
- [ ] Watch them fail, implement, all checks green, commit.

### Task 3: One way to the service, and shared tool rules

**Files:** Modify `src/worker/service.ts` and its callers `tools.ts`, `apiTools.ts`, `voice.ts`, `mcp.ts`, `skills.ts`, `backgroundTasks.ts`, `secrets.ts`, `notify.ts`, `projectMemory.ts`, and any other file importing `serviceUrl`; Create `src/shared/tools/edits.mjs`, `search.mjs`, `pages.mjs`, `paths.mjs` from `electron/agent-service.mjs`, `lineDiff.mjs`, `web-sources.mjs`, `webText.mjs`, `search-apis.mjs`; Test `tests/service.test.ts`, `tests/sharedTools.test.ts`

**Produces:**
```ts
export type ServiceRequest = { method?: 'GET' | 'POST'; json?: unknown; body?: BodyInit; headers?: Record<string, string>; signal?: AbortSignal }
/** Throws like fetch when nothing answers. */
export function callService(env: ServiceEnv, path: string, request?: ServiceRequest): Promise<Response>
// env.ts
SERVICE?: (path: string, request: ServiceRequest) => Promise<Response>   // the cloud's own; absent on the computer
```
```js
// src/shared/tools: no Node imports, text in and text out
replaceOnce(content, oldText, newText, replaceAll); editLines(content, edits); numbered(content, range)
diffLines(before, after); matchLines(content, query, options); globToRegExp(glob)
htmlToText(html); formatFetchedPage(page); formatSearchEvidence(found); searchWith(provider, key, query, options)
cleanPath(path) // "a/b.txt" inside a root; throws on "..", absolute paths, drive letters and NUL
```

- [ ] Test `callService`: without `SERVICE` it sends the same URL, key header and body as today; with it, no `fetch` happens. A source test fails when another file of `src/worker` uses `serviceUrl` or `serviceHeaders`.
- [ ] Test the shared rules with the cases the desktop's tests already have for edits, line edits, grep, diff and pages, called directly. Add `cleanPath` with `../x`, `/etc/passwd`, `C:\x`, `a/../../b`, `a//b`, `ż.txt`.
- [ ] Move the rules out of `electron/` and import them back there. Error texts and outputs stay the same, letter for letter.
- [ ] All checks green, commit.

### Task 4: `Brain`, its database and its files

**Files:** Create `src/worker/cloud/{index,brain,sqlite,files}.ts`, `cloud/wrangler.jsonc`, `cloud/tsconfig.json`; Modify `package.json` (`typecheck` also runs `-p cloud`); Test `tests/cloudSqlite.test.ts`, `tests/cloudFiles.test.ts`, `tests/cloudBrain.test.ts`, `tests/cloudFixture.ts` (Miniflare, built the way `tests/relayHosts.test.ts` does)

**Interfaces:** Consumes `runInScope`, `callService`. Produces:
```ts
export function d1Over(storage: DurableObjectStorage): D1Database   // prepare/bind/first/all/run/raw/batch, `meta.changes`
export type Files = {
  read(root: string, path: string): Uint8Array | null
  write(root: string, path: string, bytes: Uint8Array): void      // throws FileLimit with a sentence for the model
  remove(root: string, path: string): boolean; move(root: string, from: string, to: string): void
  list(root: string, folder?: string): { path: string; bytes: number; changedAt: number }[]
  used(): number; removeRoot(root: string): void
}
export function filesIn(storage: DurableObjectStorage): Files      // pieces of 1 MB, replaced in one transaction
export class Brain extends DurableObject<CloudEnv> { fetch(request: Request): Promise<Response>; alarm(): Promise<void> }
```
`Brain` has one `Scope` of its own and enters it in `fetch`, `alarm` and every socket event. Inside, the app gets `DB: d1Over(…)`, `SERVICE`, a random `SIRCODE_LOCAL_KEY` made per start, and no `OPENAI_API_KEY`. A chat's root is `project/<id>` or `chat/<id>`; deleting the chat or project removes it.

- [ ] Test the database: the whole `SCHEMA` and `MIGRATIONS` of `db.ts` run twice; numbered (`?1`) and plain parameters; `batch` is undone as a whole when its last statement fails; `meta.changes`; a 1.5 MB text.
- [ ] Test the files: 0 bytes, 1 MB, 25 MB; 25 MB + 1 refused; 100 MB for the account counted over all roots and freed by removing; a refused overwrite leaves the old file whole.
- [ ] Test `Brain` in Miniflare: two accounts create chats at once and each lists only its own; the data is there after the object restarts.
- [ ] Watch them fail, implement, all checks green, commit.

### Task 5: The cloud's tools

**Files:** Create `src/worker/cloud/tools.ts`, `src/worker/cloud/outbound.ts`; Modify `toolCatalog.ts`, `catalogPrompt.ts`, `toolSearch.ts`, `prompt.ts`, `skills/` text of `sir-code`, `tools.ts`, `routes/chat.ts`, `subagents.ts`; Test `tests/cloudTools.test.ts`, `tests/outbound.test.ts`

**Produces:**
```ts
export const CLOUD_TOOLS: ReadonlySet<string>   // every service tool the cloud can run
export function cloudService(options: { files: Files; outbound: Outbound; search: { provider: string; key: string } | null }): NonNullable<Env['SERVICE']>
export type Outbound = (url: string, init?: RequestInit) => Promise<Response>   // checks every redirect hop, throws RefusedAddress
/** The tools that exist here at all. The computer has them all. */
export function availableTools(env: Env): ChatTool[]
```
`CLOUD_TOOLS`: `list_files find_files read_file read_many write_file edit_file edit_many edit_lines grep file_info create_dir move_file delete_file diff_files json_query code_outline fetch_url http_request download_file attach_file web_search`. Everything else the service runs is unavailable. Worker-side tools stay, without `list_secrets`, `request_secret`, own-tool tools, MCP, `notify` and schedule tools; `generate_image`, `transcribe_audio`, `speak` and `decide` need the person's own connection. Other service paths answer: `/attach` and previews from the files, `/binary` with the files, checkpoints and the rest 404 with `Not available in the cloud yet.`

- [ ] Test every tool in `CLOUD_TOOLS` once through `runTool`, with the same input and the same output as the desktop service for a folder with the same files.
- [ ] Test that no unavailable tool appears in the prompt, the catalog, `search_tools`, a helper's tools or pinned tools, and that calling one anyway answers `This tool needs a computer. It is not available in the cloud yet.`
- [ ] Test `Outbound`: refuses the service's own hosts, `localhost`, IP literals of private, loopback, link-local and mapped ranges, `*.internal`, ports other than 80 and 443, `user:pass@`, and a public page that redirects to any of them; drops `authorization` and `cookie` when the origin changes; stops at 500 requests a day.
- [ ] A connected provider's address must be `https` and pass the same check in the cloud.
- [ ] Watch them fail, implement, all checks green, commit.

### Task 6: Replies in segments

**Files:** Create `src/worker/runs.ts`, `src/worker/segment.ts`; Modify `db.ts`, `routes/chat.ts`, `subagents.ts`, `backgroundTasks.ts`, `wake.ts`, `cloud/brain.ts`; Test `tests/runs.test.ts`, `tests/cloudReplies.test.ts`

**Produces:**
```ts
// db.ts: reply_runs(reply_id, part, owner_sub, conversation_id, kind 'chat'|'helper', status 'ready'|'working'|'waiting'|'away', attempts, updated_at, data), key (reply_id, part)
export type SavedRun = {
  v: 1; input: unknown            // the request body the reply began with
  messages: ChatMessage[]; steps: ActivityStep[]; tools: ToolCall[]; text: string
  usage: TokenUsage; requests: TokenUsage[]; startedAt: number; approvals: ApprovalMode
  calls: ToolCall[]; next: number // the round's calls and which of them is due
}
export function saveRun(db, owner, key: RunKey, run: SavedRun, status: RunStatus): Promise<void>  // parts of 1 MB, one batch
export function loadRun(db, owner, replyId): Promise<SavedRun | null>
export function dueRuns(db, owner): Promise<RunKey[]>
export function dropRun(db, owner, replyId): Promise<void>
export function eventsOf(run: SavedRun, start: ChatEvent): ChatEvent[]   // what a reader joining now must see
// segment.ts
export type Segment = { spend(requests?: number): void; read(pieces: number): void; readonly over: boolean; end(why: 'budget' | 'away' | 'update'): void; readonly signal: AbortSignal }
export const segment: () => Segment | null   // null on the computer: nothing ever ends early
export class SegmentOver extends Error {}
```

How a reply runs in the cloud:
1. `POST /api/chat` prepares as today, saves the run as `ready`, sets the alarm for now, and answers with `follow()`. On the computer nothing changes.
2. The alarm starts every due run through the app's internal `POST /api/chat` with `{ conversationId, resume: replyId }`. That path skips saving the question and the daily count, and hands `generate` the saved run.
3. `generate` saves before each round, before each tool call (as running) and after it, and at most every 5 seconds while text streams. It looks at `segment()?.over` before a round and before a call. Waiting loops throw `SegmentOver`.
4. A segment that ends keeps the `ReplyEntry`, so a reader notices nothing. A cut model call is asked again; its unfinished text leaves by the existing `withdraw` event.
5. A finished, stopped or failed reply drops its run. `attempts` grows when a run is found `working` at the start of an alarm and returns to 0 after a finished round. At 3 the reply ends with `The reply was interrupted three times and stopped here. Send “continue” to go on.`
6. `settleTasks` does not mark helpers with a saved run as lost.

- [ ] Test `runs.ts`: a 5 MB run round-trips; a save that fails leaves the earlier one; `eventsOf` followed by the rest of the live events rebuilds exactly the text, notes and steps of a run without a break.
- [ ] Test in Miniflare against a scripted model server: a reply with 90 tool rounds finishes in several alarms with every tool run once and one assistant message.
- [ ] Test a kill at each point: before the round, mid-text, tool saved as running, tool done but not saved, waiting for approval, for an answer and for a plan, in a helper, while saving the last message. Each time the reply ends well, `write_file` ran at most once, and the model was told about an unknown result (Review Focus 2).
- [ ] Test joining `/chat/live/:id` at a segment change: no gap and no repeat (3). Test Stop while waiting, away and between segments (4). Test `wait_subagent` longer than a segment.
- [ ] Test three interrupted attempts, and that three replies run at once while the fourth waits.
- [ ] Watch them fail, implement, all checks green, commit.

### Task 7: Accounts and GitHub sign-in

**Files:** Create `src/worker/cloud/accounts.ts`, `src/worker/cloud/github.ts`; Modify `cloud/index.ts`, `cloud/wrangler.jsonc`, `cloud/README.md`; Test `tests/cloudAccounts.test.ts`

**Produces:**
```
GET  /login?challenge=<base64url sha256>      → GitHub, with a random state (stored hashed, 10 minutes, one use) and PKCE
GET  /login/callback?code&state               → sircode://signed-in?code=<one-time, 2 minutes>
POST /login/finish {code, verifier, publicKey, device} → {ref, id, key, token, login}
GET  /u/<ref>/v1/connect                      → WebSocket to that account's Brain
```
```sql
accounts(id, github_id UNIQUE, login, ref UNIQUE, plan DEFAULT 'free', created_at)
logins(state_hash PRIMARY KEY, challenge, verifier, code_hash, github_id, login, expires_at)
```
The GitHub user token is used once for `GET /user` and forgotten. Secrets: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `MASTER_KEY`. Var: `INVITED`, GitHub logins separated by spaces; empty lets nobody in. All of it runs in the object `Desk` (`src/worker/cloud/desk.ts`); `cloud/index.ts` only passes requests on. `/login` and `/login/finish` allow 10 tries a minute per address. CORS answers only `https://localhost`, the app's origin.

- [ ] Test: a new and a returning person; a person who renamed their GitHub login keeps the account; one not invited gets `Sir Code is invite-only for now.` and no account.
- [ ] Test refusals: unknown, used and expired state; used and expired code; wrong verifier; GitHub answering an error or no id; another origin. None says which part was wrong.
- [ ] Watch them fail, implement, all checks green, commit.

### Task 8: The door, routes and sealed keys

**Files:** Create `src/worker/cloud/door.ts`, `src/worker/cloud/vault.ts`; Modify `brain.ts`, `env.ts`, `ai.ts`, `apiTools.ts`, `voice.ts`, `opencodeAccount.ts`, `routes/providers.ts`, `routes/account.ts`; Test `tests/cloudDoor.test.ts`, `tests/vault.test.ts`

**Produces:**
```ts
export function createDoor(options: { storage: DurableObjectStorage; request(path: string, init: RequestInit): Promise<Response>; onPresence(there: boolean): void }): {
  addDevice(name: string, publicKey: string): { id: string; key: string; token: string }
  accept(socket: WebSocket): void
  devices(): { id: string; name: string; addedAt: number; lastSeen: number; online: boolean }[]
  removeDevice(id: string): void   // cuts it at once
}
export const CLOUD_ROUTES: Record<string, 'yes' | 'bytes' | 'no'>   // same shape as electron/remote/routes.mjs
export function vault(master: string, account: string): { seal(text: string): Promise<string>; open(sealed: string): Promise<string> }  // AES-GCM, key by HKDF, prefix "sc1:"
```
The door follows the phone's half of `relay/README.md`, then Noise `IK` with the prologue of `link.ts`, then `serverTunnel`. The tunnel's `ready` words are `{ ready: true, cloud: true, computer: 'Cloud', options: { allowShell: false, neverAuto: false } }`. New routes: `GET /devices`, `DELETE /devices/:id`, `GET /export`, `DELETE /account`. `env.VAULT` is absent on the computer, where keys stay as they are.

Presence: two minutes after the last device leaves, `segment().end('away')` and every run becomes `away`; a device arriving makes them `ready` and sets the alarm.

- [ ] Test the door with the real `openLink`: works; wrong token, a right token with another device's key, another account's token, and a removed device are refused; removal cuts a live stream; bodies over 25 MB are refused.
- [ ] Test routes: every route of the app is on the list, on purpose; `yes` includes providers and settings; `no` includes shell, MCP, secrets, own tools, schedules, skill installs, checkpoints and ChatGPT sign-in. Unknown is refused.
- [ ] Test the vault: another account cannot open a sealed key; a changed character fails; no stored row, response, event, export or console line holds the plain key.
- [ ] Test presence: the phone leaves, the reply finishes its round and waits, no model request happens for the rest of the test, the phone returns and the same reply ends. Leaving for one minute changes nothing.
- [ ] Test `DELETE /account`: replies stop, storage is empty, the D1 row is gone, the device is refused, and signing in again starts empty.
- [ ] Test two accounts through real tunnels at the same moment, streaming, stopping and exporting (Review Focus 1).
- [ ] Watch them fail, implement, all checks green, commit.

### Task 9: The phone

**Files:** Create `src/app/remote/Welcome.tsx`, `src/app/remote/signIn.ts`, `src/app/remote/PlaceSwitch.tsx`, `src/app/remote/CloudAccount.tsx`; Modify `PhoneGate.tsx`, `session.ts`, `store.ts`, `ConnectionBar.tsx`, `platform.ts`, `mobile/src/native.ts`, `mobile/vite.config.ts`, `AndroidManifest.xml`, `pages/Settings.tsx` and `components/ProvidersSettings.tsx`, which a phone hides today; Test `tests/cloudPhone.test.tsx`, `tests/cloudStore.test.ts`

**Produces:**
```ts
export type Saved = { v: 1; /* as today */ kind?: 'cloud' }          // no `kind`: a computer
export function readPlaces(): Promise<{ cloud: Saved | null; computer: Saved | null; last: 'cloud' | 'computer' }>
export function signIn(): Promise<Saved>                              // system browser, app link, /login/finish
// platform.ts
openOutside(url: string): Promise<void>; onLink(listener: (url: string) => void): () => void
```
The service's address comes from `VITE_CLOUD_URL` at build time and is the only `https:` origin added to `connect-src`. Without it the app starts at the pairing screen, as today. Copies of chats are kept per place: `cloud chat <id>` and `chat <id>`.

Texts: `Sign in with GitHub` / `Works without a computer.`; `Connect to your computer` / `Scan its QR code.`; before the first key: `Sir Code's service uses this key and can read your chats, because the agent runs there.`; away: `Paused while the app was closed. Going on.`; limit: `The service has used up today's free capacity. It goes on at <local time>.`

- [ ] Test: an existing paired phone opens its computer with no new screen; first start shows both choices; a cancelled, late or foreign app link signs nobody in; switching places changes the transport and shows only that place's chats.
- [ ] Test Settings: Providers is there in the cloud and not for a computer; Account shows devices, space used, export, sign out and delete; deleting asks for the phone's lock and the typed login.
- [ ] Test the bar for no internet, a paused reply, and the used-up limit with its time (Review Focus 5).
- [ ] After the first key is saved, the first model of that connection is chosen and a new chat opens.
- [ ] Look at every new screen at phone size, light and dark, in Chromium. Build the APK if the SDK is there; say so if not.
- [ ] Watch tests fail, implement, all checks green, commit.

### Task 10: Whole, and for real

**Files:** Modify `README.md`, `mobile/README.md`, `cloud/README.md`, the `sir-code` skill; Test `tests/cloudEndToEnd.test.ts`

- [ ] End-to-end test in Miniflare: sign in with a fake GitHub, add a key to a fake provider, chat, write a file, approve, drop the socket, restart the object, return, export, delete.
- [ ] Document what the owner sets up (GitHub App with no permissions, three secrets, `INVITED`, optional search key), what the service can see, and every limit.
- [ ] With the owner's yes, deploy for one invited account and check on a real phone: install to first answer, a reply of 20 minutes with the app open, sleep and return, a redeploy mid-reply, a second phone, account deletion.
- [ ] Review the whole branch for the five Review Focus lines, then commit.

## What part 1 leaves out

Payments, background work, push, schedules, VM, saving to GitHub, the cloud on the computer, secrets, MCP, own tools, iPhone. A privacy policy and terms must exist before `INVITED` is opened to strangers.
