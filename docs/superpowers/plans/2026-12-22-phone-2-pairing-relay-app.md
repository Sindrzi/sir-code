# Phone, step 2: pairing, relay and the Android app — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A phone paired by QR code uses the same screens as the computer over an end-to-end encrypted connection, and ships as an installable Android app.

**Architecture:** Phone and computer speak Noise over WebSocket through a relay that only forwards opaque frames. The relay's logic is one pure module with two hosts: a Cloudflare Durable Object, and a small Node server the desktop app can open itself for the same Wi-Fi or Tailscale, so the phone works without any cloud account. Inside the tunnel, HTTP-like frames carry requests to the computer's own `/api`, which the gateway checks against an allow list.

**Tech Stack:** TypeScript, React 19, `ws`, `@noble/curves`, `@noble/ciphers`, `@noble/hashes` (all 2.x), `qrcode-generator`, Cloudflare Workers + Durable Objects (SQLite, WebSocket hibernation), Capacitor 9, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-22-phone-app-design.md` (Polish; the authority)

## Global Constraints

- UI texts in English, plain and short. Comments in English, sparse, saying why. Match the style of the code around.
- TDD: write the failing test, watch it fail, implement. Each task ends with green `bun run typecheck`, `bun test tests` and `bun run build`.
- No secret (key, token, pairing secret) in logs, errors, commits, URLs' query strings or build output.
- The desktop app must work exactly as before when no phone is connected. Everything here is off until the person turns it on.
- Fail closed: unknown route, unknown phone, bad frame, expired code → refused.
- Never weaken `requireUser`, `electron/local-key.mjs` or `electron/window-key.mjs`.
- Pairing code: valid 2 minutes, one use. Six digits shown on both devices. The computer must confirm.
- Nothing is deployed or published. No Claude model names in code, commits or docs.

## Decisions

- **Noise:** no maintained library runs the standard patterns in Node and a WebView, so `src/shared/remote/noise.ts` drives the handshake over the audited `@noble` primitives and must reproduce the published test vectors (cacophony / snow) byte for byte. No primitive is written by hand. Suite `25519_ChaChaPoly_SHA256`. Pairing uses `IKpsk2` (psk = the QR secret), later connections use `IK`.
- **IK message 1 can be replayed**, so the computer acts on nothing until the phone's first transport message decrypts.
- **Relay sign-in:** `computerId` is `base64url(sha256(computerSecret))`; the computer connects with the secret and the relay checks the hash, so nobody else can take its place and no account is needed. Each phone gets a random token inside the tunnel; the relay stores only its sha256. The pairing ticket is the sha256 of a value derived from the QR secret, never the secret itself.
- **Relay credentials travel in the first WebSocket message**, never in the URL.
- **Push** needs a Firebase project the owner must create, so this plan stops at notifications while the app is connected.

## Review Focus

1. The network drops in the middle of a streamed reply: the phone reconnects, joins `/chat/live/:id`, and the text is whole and not repeated.
2. The same message is sent twice after a lost answer: one user message, one reply.
3. A removed phone with a live connection: cut at once, and its next connection is refused.
4. The computer sleeps or Sir Code is closed: the phone says so within seconds and shows cached chats read-only.
5. A 20 MB dictation or photo upload while a reply streams: both finish, neither blocks the other for long.

---

### Task 1: Noise and the tunnel's frames

**Files:** Create `src/shared/remote/noise.ts`, `src/shared/remote/frames.ts`, `src/shared/remote/tunnel.ts`; Test `tests/remoteNoise.test.ts`, `tests/remoteTunnel.test.ts` (vectors in `tests/fixtures/noise-vectors.json`, with their source named)

Must run unchanged in Node, Bun, a browser and a WebView: `Uint8Array` only, no `Buffer`, no Node imports.

**Produces:**
```ts
// noise.ts
export type KeyPair = { publicKey: Uint8Array; secretKey: Uint8Array }
export function newKeyPair(): KeyPair
export type NoiseSession = { encrypt(plain: Uint8Array): Uint8Array; decrypt(cipher: Uint8Array): Uint8Array; readonly handshakeHash: Uint8Array; readonly remoteKey: Uint8Array }
export type Handshake = { write(payload?: Uint8Array): Uint8Array; read(message: Uint8Array): Uint8Array; readonly done: NoiseSession | null; readonly remoteKey: Uint8Array | null }
export function handshake(options: { pattern: 'IK' | 'IKpsk2'; initiator: boolean; prologue: Uint8Array; own: KeyPair; remote?: Uint8Array; psk?: Uint8Array; ephemeral?: KeyPair /* tests only */ }): Handshake
export function sixDigits(handshakeHash: Uint8Array): string // "482 913", even over 0..999999
// frames.ts: 1 byte type, 4 byte id (big endian), payload
export type Frame =
  | { type: 'request'; id: number; method: string; path: string; headers: Record<string, string>; body: boolean }
  | { type: 'response'; id: number; status: number; headers: Record<string, string> }
  | { type: 'data'; id: number; bytes: Uint8Array } | { type: 'end'; id: number }
  | { type: 'abort'; id: number } | { type: 'error'; id: number; message: string }
  | { type: 'control'; id: 0; body: unknown }
export function encodeFrame(frame: Frame): Uint8Array; export function decodeFrame(bytes: Uint8Array): Frame // throws on anything malformed
export const MAX_DATA = 32 * 1024
// tunnel.ts
export type Pipe = { send(bytes: Uint8Array): void; onMessage(listener: (bytes: Uint8Array) => void): void; onClose(listener: () => void): void; close(): void; buffered?(): number }
export function clientTunnel(pipe: Pipe): { send(path: string, request?: TransportRequest): Promise<Response>; control(body: unknown): void; onControl(listener: (body: unknown) => void): void; close(): void }
export function serverTunnel(pipe: Pipe, handle: (request: { method: string; path: string; headers: Record<string, string>; body: ReadableStream<Uint8Array> | null; signal: AbortSignal }) => Promise<Response>): { control(body: unknown): void; onControl(listener: (body: unknown) => void): void; close(): void }
```

- [ ] Tests, noise: published vectors for `Noise_IK_25519_ChaChaPoly_SHA256` and `Noise_IKpsk2_25519_ChaChaPoly_SHA256` match every message and the handshake hash; a flipped bit, a replayed transport message, a message out of order, a wrong psk and a wrong computer key all throw, and after a throw the session refuses further use; both sides show the same `sixDigits`.
- [ ] Tests, frames: every kind round-trips including `ż` and an empty body; truncated, unknown-type and over-long input throws.
- [ ] Tests, tunnel: a JSON request; a streamed response arrives chunk by chunk; `signal` abort reaches the handler's signal and rejects with `AbortError`; a 5 MB upload and a stream interleave; a closed pipe rejects everything pending with a `TypeError` like a failed `fetch`; status 204 has a null body; a handler that throws gives status 502 without its message; ids are never reused.
- [ ] Implement, all checks green, commit.

### Task 2: The relay

**Files:** Create `relay/core.ts` (pure), `relay/worker.ts` (Durable Object), `relay/node.mjs` or `.ts` built so Electron's Node can import it without a build step, `relay/wrangler.jsonc`, `relay/README.md`; Test `tests/relayCore.test.ts`, `tests/relayHosts.test.ts`

If Electron must import the core, write it as plain ESM `relay/core.mjs` with JSDoc types and import it from the Worker too.

**Produces:** one WebSocket path, `GET /v1/connect`. The first message is text JSON, within 5 seconds, at most 1 KB:
```
computer: {"role":"computer","id":computerId,"secret":base64url}
phone:    {"role":"phone","id":computerId,"token":base64url}        a paired phone
          {"role":"phone","id":computerId,"ticket":base64url}       while pairing
relay:    {"ok":true,"online":boolean} | {"ok":false,"reason":"refused"|"offline"|"busy"|"slow down"}
```
Computer → relay, text: `{"allow":[sha256…]}` (replaces the list; live connections of a removed phone are closed), `{"ticket":{"hash":…,"expires":ms}}` (one use), `{"close":n}`. Relay → computer, text: `{"open":n,"via":"token"|"ticket","token":sha256?}`, `{"closed":n}`. Relay → phone, text: `{"online":boolean}` when the computer comes or goes. Binary computer frames start with 4 bytes, the connection number; the phone's are the bare payload. `n` is never reused while the computer is connected.
`createRelayServer({ port, host }): Promise<{ port, close() }>` hosts the same logic on Node.

- [ ] Tests, core: wrong secret refused; unknown token refused, with the same answer as an unknown computer; a ticket works once and not after expiry; removing a hash closes that phone at once; two phones never see each other's bytes; a second computer connection with the right secret replaces the first; limits hold (8 phones, 1 MB a message, 10 failed sign-ins a minute per computer id and address); a phone waits online while the computer is away and hears when it returns.
- [ ] Tests, hosts: the same short script passes against the Node host and against the Worker in Miniflare (already a dependency through wrangler). In the Durable Object use the hibernation API; the allow list and connection numbers survive hibernation (`serializeAttachment`, SQLite storage). Stores hashes only.
- [ ] `relay/README.md`: how the owner deploys it (`bunx wrangler deploy -c relay/wrangler.jsonc`), that the Workers Free plan covers Durable Objects with SQLite, 100,000 requests a day and 20 incoming WebSocket messages counted as one, and what the relay can and cannot see. Do not deploy.
- [ ] All checks green, commit.

### Task 3: The gateway on the computer, and Settings → Phone

**Files:** Create `electron/remote/gateway.mjs`, `electron/remote/devices.mjs`, `electron/remote/routes.mjs`, `src/app/components/PhoneSettings.tsx`; Modify `electron/main.mjs`, `electron/preload.cjs`, `src/app/lib/desktop.ts`, `src/app/pages/Settings.tsx`; Test `tests/remoteGateway.test.ts`, `tests/remoteRoutes.test.ts`

Electron runs plain ESM. Share Task 1's code without a copy: Electron's Node strips types, so import the `.ts` files directly if that works in the project's Electron version (verify), otherwise bundle them in a small script that `desktop` runs first. The gateway itself imports nothing from `electron` (a rented machine will run it without a window).

**Produces:**
- `createGateway({ store, connect, request, onChange, now })`: `status()`, `enable(options)`, `disable()`, `startPairing()`, `confirm(accept)`, `remove(deviceId)`, `setOptions()`, `close()`. `request(path, init)` performs the call on the local app with the key and the right `Origin`.
- `allowed(method, path): boolean` in `routes.mjs`.
- QR text: `sircode://pair#` + base64url(JSON `{v:1, relay, id, key, secret, name}`).
- Settings kept with Electron `safeStorage` (computer key pair, computer secret) and a JSON file for devices `{id, name, key, tokenHash, pairedAt, lastSeen}`.
- Options: way of connecting (`network`: Sir Code opens the Node relay on this computer's port 4320; `relay`: an address the person types), `allowShell` (default false), `neverAuto` (default false).

- [ ] Tests, routes: chats, projects, plans, questions, approvals, queue, tasks, usage, search, mentions, voice, skills (reading), memory, `/me`, `/models` and reading settings pass; provider keys and sign-ins, `/shell` (unless `allowShell`), deleting all chats, anything unknown, `..`, encoded slashes, `//` and other methods are refused. Read `src/worker/routes/*` and list every route on purpose; a test fails when a new route appears in the Worker that the list does not mention.
- [ ] Tests, gateway against the real Node relay and a client made from Task 1: pair with the right code; both sides show the same six digits; before `confirm(true)` no request is answered; `confirm(false)`, a used code and an expired code leave no device; a paired phone reconnects with `IK`; a stranger's key is refused; `remove` cuts a live phone; `neverAuto` turns `approvals: "auto"` into `"ask"` in a chat request, wherever the body names a mode; the relay's recorded traffic does not contain a test message; reconnects with back-off after the relay restarts.
- [ ] UI, Settings → Phone (hidden in a plain browser tab, like other desktop-only settings): off by default; choose the way; for `network` say plainly that it opens a port on this network, list the addresses found, and mention Windows may ask about the firewall; `Connect a phone` shows the QR and a countdown; `Allow “Pixel 9”?` with six digits, Allow and Refuse; the list with last use and Remove; both switches.
- [ ] All checks green, screenshots light and dark checked by eye, commit.

### Task 4: The phone side

**Files:** Create `src/app/remote/connection.ts`, `src/app/remote/pairing.ts`, `src/app/remote/store.ts`, `src/app/remote/PairScreen.tsx`, `src/app/remote/ConnectionBar.tsx`, `src/app/lib/platform.ts`; Modify `src/app/App.tsx`, `src/main.tsx`, `src/app/lib/stream.ts`, `src/worker/routes/chat.ts`, `src/worker/db.ts`; Test `tests/remoteClient.test.ts`, `tests/chatRetry.test.ts`

**Produces:** `isPhone(): boolean` (Capacitor native, or `?phone` in development); `connectRemote(saved): RemoteConnection` with `transport: Transport`, `state: 'connecting' | 'online' | 'computer-away' | 'removed'`, `subscribe`; `KeyStore` interface `{get,set,remove}` with a browser version now and a native one in Task 5; `parsePairingLink(text)`.

- [ ] Tests: a pairing link with a wrong version, a missing field or a non-`ws(s)` address is refused with a clear message; the transport reconnects with back-off and requests made while connecting wait up to 10 seconds, then fail like a lost network; a removed phone says so and offers pairing again; after a drop in mid-reply the client rejoins `/chat/live/:id` and the final text has no gap and no repetition.
- [ ] Server test: `POST /chat` with a `clientId` (UUID, made by the client per message) seen before in this chat does not add a second message: it answers with the running reply, or 409 `{error:'sent'}` when it is finished, and the client then reloads the chat. Without a `clientId` nothing changes.
- [ ] Screens: first start shows “Connect to your computer” with Scan and “Paste the link”; then six digits and “Check that your computer shows the same number”; then the normal app. When the computer is away a bar says “Your computer is off or Sir Code is closed” and sending is disabled; the last 20 opened chats and the chat list stay readable from a local cache.
- [ ] On the phone hide what only the computer has: browser panel, terminal, files panel, provider keys, Phone settings itself.
- [ ] All checks green, a Playwright run of pairing and a streamed answer in a 390×844 viewport against the real gateway, commit.

### Task 5: The Android app

**Files:** Create `mobile/` (own `package.json`, `capacitor.config.ts`, `android/`, `src/native.ts`, `README.md`), `scripts/build-mobile.mjs`; Modify `.gitignore`

- [ ] A web build of the same screens without the Worker (`vite build` with its own config into `mobile/www`), Capacitor 9, application id `app.sircode.mobile`, name `Sir Code`, the app's own icon and splash made from `public/favicon.svg`.
- [ ] Native parts behind the interfaces of Task 4: QR scanner, `KeyStore` on the Android Keystore, biometric check before approving a tool from the phone (falls back to the device PIN; without any lock on the phone, it asks to confirm), a local notification when a chat finishes or asks something while the app is in the background and still connected, the back button, the keyboard and safe areas, sharing a photo into a message, the microphone.
- [ ] `ws://` is allowed because the tunnel is encrypted end to end; say so in a comment next to the setting. No other cleartext.
- [ ] Install the Android SDK outside the repository, build `mobile/android` with Gradle to a debug APK, check it with `aapt2 dump badging` and `apksigner verify`, and report its path and size. Do not commit the APK, the SDK, `www` or signing keys. If the emulator can run here, install and open it; if not, say so.
- [ ] `mobile/README.md`: building, installing on a phone, what a release build and iPhone still need from the owner.
- [ ] Commit.

### Task 6: End to end

- [ ] One script, `tests/remoteEndToEnd.test.ts`, starts the service, the Worker, the Node relay and the gateway, pairs a client, sends a message to a fake model server, drops the socket in mid-reply, and gets the whole answer; then removes the phone.
- [ ] README section “Your phone”, the app guide in `src/worker/skills/sirCode.ts`, the spec's status.
- [ ] All checks green, commit.
