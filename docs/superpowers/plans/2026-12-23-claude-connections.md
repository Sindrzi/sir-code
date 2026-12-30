# Claude, OpenAI and OpenCode Connections Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude works in Sir Code by API key and through the person's own Claude Code on their computer; OpenCode has a pay-as-you-go key, and ChatGPT answers stream.

**Architecture:** Claude by key is a third adapter behind `complete()` in `src/worker/ai.ts`, with its own store of the exact messages sent, because Anthropic checks that history is only added to. Claude Agent is another way to produce a reply: the desktop service runs `claude` through the Agent SDK and gives events that the chat route turns into today's `ChatEvent`s.

**Tech Stack:** `@anthropic-ai/sdk` in the Worker, `@anthropic-ai/claude-agent-sdk` in the desktop service, Hono, D1, Electron, bun test.

**Spec:** `docs/superpowers/specs/2026-12-23-claude-connections-design.md`, parts 4, 1 and 2. Part 3 (cloud sessions) gets its own plan after the tests named there.

## Global Constraints

- No sign-in with Claude in Sir Code; Claude's credential files are never opened, and no token of Claude's is stored or passed on.
- The menu name is "Claude Agent". The entry is behind a switch that is off in public builds and on in the owner's.
- Claude Code is not shipped: the SDK's own platform packages (`@anthropic-ai/claude-agent-sdk-<platform>-<arch>`) are left out of installs and builds, and `pathToClaudeCodeExecutable` is always set.
- Sir Code's block rules, Ask questions and key protection hold for every call of Claude Agent, also for calls the person's Claude settings allow.
- SDK names come from the packages' own types and Anthropic's documents, never from memory. No OpenAI-compatible detour to Claude.
- Tests need no real account: a stand-in for the API, and for Claude Code the real `claude` program pointed at that stand-in with `ANTHROPIC_BASE_URL` and a made-up key.
- App copy in English; Windows, macOS, Linux. No key in a file, log or test.

## Review Focus

- A chat that changes from Claude to another model and back, and one that is edited, regenerated or branched in the middle.
- A call allowed in the person's own Claude settings that Sir Code blocks.
- `claude` missing, too old, signed out during a reply, updated while it runs, or installed only inside WSL.
- The app closed, the computer asleep or the service restarted in the middle of a Claude Agent reply.
- A usage limit reached in the middle of a reply.

---

### Task 1: OpenCode by pay-as-you-go key, ChatGPT streams

**Files:** Modify `src/shared/config.ts` (`AI_PROVIDERS`), the providers screen, `src/worker/ai.ts` (`chatgptComplete`, from line 514). Tests beside the existing ones for `ai.ts` and providers.

- [ ] Add the preset `opencode-zen`, "OpenCode pay-as-you-go", `https://opencode.ai/inference/openai/v1`, beside Go. A key of one kind entered for the other says which one it belongs to.
- [ ] Failing test: a `/responses` stream with thinking, text, two tool calls and usage gives the same `Piece`s, in order, as the whole answer does today, and the first text arrives before the stream ends.
- [ ] Read the stream (`stream: true`); a broken one gives today's error, an abort ends it at once. Suite, commit.

### Task 2: Connect Claude with an API key

**Files:** Modify `src/shared/config.ts`, `src/worker/routes/providers.ts`, `src/worker/routes/account.ts`, `src/worker/ai.ts` (`ModelTarget`, `resolveModel`, `capabilitiesOf`), `src/worker/chats.ts`. Create `src/worker/claudeModels.ts`.

**Interfaces:**
- Produces: provider id `anthropic` in `AI_PROVIDERS` (base URL `https://api.anthropic.com`, key placeholder `sk-ant-…`, link to the Claude Console); `ModelTarget.kind` gets `'anthropic'`; `claudeModels(apiKey): Promise<{ id: string; name: string; capabilities: Capabilities }[]>`.

- [ ] Failing tests: a good key lists the models from Anthropic's Models API with context size, output size, pictures and effort levels; a wrong key, no credit and no network each give their own sentence; the key never comes back to the app.
- [ ] Prices are not in the Models API: a table by model id with its date; an unknown model shows tokens without a price.
- [ ] Implement, suite, commit.

### Task 3: The Claude adapter

**Files:** Create `src/worker/claude.ts`; modify `complete()` in `src/worker/ai.ts` to hand over for `kind === 'anthropic'`. Test `tests/claude.test.ts` with recorded streams.

**Interfaces:**
- Produces: `claudeComplete(env, target, input): AsyncGenerator<Piece, ToolCall[]>`, and a new piece `{ kind: 'wire'; content: unknown[] }` with the answer's blocks exactly as they came, sent once at the end of a round.

Rules:
- Official SDK, streaming. Adaptive thinking with readable summaries on the models that have it; Sir Code's effort levels map to those the model lists. `max_tokens` is the model's own maximum from Task 2.
- The caller's tools become Anthropic tools with `eager_input_streaming`; each input is checked against its schema before it runs, and a cut-off or unreadable one goes back to the model as an error result. Tools run only when the answer stopped for them.
- Tool results of one round go back together in one message, pictures as pictures.
- Caching: the end of the fixed part (tools, system text) and the newest message are marked. The report shows cache reads in the second round and in the second message.
- `refusal`, a full context, an answer cut at its length, overload, a rate limit with its time and no credit each have a true sentence. After a refusal another model is not used by itself.

- [ ] Failing tests for each rule. Implement, suite, commit.

### Task 4: History that is only added to

**Files:** Create `src/worker/claudeHistory.ts`; modify `src/worker/db.ts`, `src/worker/routes/chat.ts` (history, lines 520 to 706), `src/worker/subagents.ts`, delete and export code. Test `tests/claudeHistory.test.ts`.

**Interfaces:**
- Produces: table `claude_history (owner_sub, scope_id, seq, message_id, role, content)` with the exact blocks sent and received, `scope_id` being a chat or a helper; `claudeHistory(db, owner, scopeId)` with `load()`, `append(messageId, role, blocks)`, `cutAfter(messageId)`, `restart(summary)`.

Rules:
- For a Claude model the request is the stored messages plus what is new. System text and tool definitions are stored with the chat and sent as they were; changed facts (clock, memory, instructions, folder, skills) follow as an added system message, and tools that join later by the documented way to add a tool. Read `shared/preserved-thinking-migration/causes.md` of the `claude-api` skill first.
- Edit, regenerate and going back cut the stored messages at that point. A branch copies them up to it.
- A chat that reaches Sir Code's limit is summed up and starts anew from the summary, with nothing kept from before.
- A chat that had other models, was imported or is older than this feature starts from today's text form. Messages by other models in between are added as text.
- A secret that is taken out of a chat is taken out here too, and the part after it starts anew.
- The stored messages hold what the rest of the database may hold, not more: masked results stay masked.

- [ ] Failing tests: the bytes of request N are the beginning of request N+1 over ten messages with tools, a memory change, a tool that joins and a day change; every case above.
- [ ] Implement, suite, commit.

### Task 5: Find Claude Code and show its state

**Files:** Create `electron/claude-agent.mjs` (with `.d.mts`), `src/app/components/ClaudeAgentCard.tsx`; modify `electron/agent-service.mjs` (routes), the providers screen, build files. Test `tests/claudeAgent.test.ts`.

**Interfaces:**
- Produces: `findClaude(): Promise<{ state: 'missing' | 'old' | 'signed_out' | 'ready'; path?: string; version?: string }>`, `claudeEnv(base): Record<string, string>`; service routes `GET /claude-agent`, later used by Tasks 6 to 8.

Rules:
- Looks on the PATH of a login shell and in the usual install places of each system; Windows `.cmd` and `.exe`. A path can be chosen by hand. The state is asked again when Settings opens, after "Check again", and after a failed start.
- Signed in or not comes from `claude auth status`. `claudeEnv` keeps the environment but takes out `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` and the cloud-provider switches of Claude Code, so the plan is used. An own key set inside the person's Claude settings is shown as "uses an API key".
- "Sign in" opens Sir Code's terminal with the official command. Nothing is typed for the person.
- The lowest version that works with the SDK's version is found by trying, and written down with its reason.

- [ ] Failing tests with stand-in programs for every state on each system's path rules. Implement, look at the card in the app, suite, commit.

### Task 6: A reply by Claude Agent

**Files:** Extend `electron/claude-agent.mjs`; create `src/worker/claudeAgent.ts`; modify `src/worker/routes/chat.ts` (a reply by the agent instead of the rounds), `src/shared/config.ts` (model ids `ca:<model>`), the model picker, `db.ts` (`conversations.claude_session`).

**Interfaces:**
- Consumes: `findClaude`, `claudeEnv`.
- Produces: `POST /claude-agent/reply` (events as a stream), `/claude-agent/stop`, `/claude-agent/steer`, `/claude-agent/answer`; `agentEvents(message: SDKMessage): ChatEvent[]`, a pure function that maps the SDK's messages to the app's.

Rules:
- One process for each running reply, in the chat's folder, with Claude Code's own system prompt plus a short addition from Sir Code, the person's Claude settings, and `resume` with the stored session. A session that is gone starts anew with the chat's text and says so.
- Text and thinking stream. Claude's tools show as the matching Sir Code cards (command, read, edit with changes, search, web, list of steps, helper); an unknown one shows as a plain card. Helpers' work appears under their own card.
- Stop interrupts and keeps what was written. A direction goes into the running reply. The queue works as today. A closed window does not end the reply; a restarted service marks it as interrupted, and the next message resumes the session.
- Editing or regenerating an earlier message forks the session at that point if the SDK can, else starts anew from the chat's text.
- Usage: tokens as reported; no money for a plan. A limit shows the time it renews, also when it comes in the middle.
- Claude Agent and Sir Code's models are not mixed in one chat; "Continue with Sir Code" and the other way round make a new chat.

- [ ] Failing tests for `agentEvents` with recorded messages of every kind. One test runs the real `claude` program against the stand-in API: text, a file edit, a command, stop, resume. Implement, suite, commit.

### Task 7: Permissions, questions and plans

**Files:** Extend `electron/claude-agent.mjs`, `src/worker/claudeAgent.ts`; reuse `src/worker/rules.ts`, `src/worker/secrets.ts` and the approval cards. Test `tests/claudeAgentRules.test.ts`.

**Interfaces:**
- Produces: `judge(call): { allow: true; input? } | { deny: string } | { ask: Reason }`, the one gate for Claude's calls, which translates Claude's tool names to those Sir Code's rules know.

Rules:
- Every call passes a `PreToolUse` hook, because `canUseTool` is not asked about calls that Claude's settings or mode already allow. A block rule and the key protection deny there. In Ask, what Sir Code would ask about is asked, whatever Claude's settings say.
- If the gate cannot be reached, gives an error or takes too long to start, the call is denied.
- Ask, Auto and Plan follow the chat's mode, also when it changes during the reply (Task 1 of the fixes plan). Auto means Sir Code's Auto. Bypassing permissions in Claude is not used.
- Claude's questions use Sir Code's question popup and its plans the plan card. How a finished plan reaches the SDK is not documented: find out with the real program first and write down what was seen.
- An answer can come from the phone. Without one the card waits, as today.
- Calls by helpers of Claude pass the same gate and say who asks.

- [ ] Failing tests first, with the real program against the stand-in API: a command that Claude's settings allow and Sir Code blocks does not run; the same in Ask is asked; key files stay closed; the hook fails and nothing runs; a mode change in between; a plan accepted, refused and answered with a remark.
- [ ] Implement, suite, commit.

### Task 8: Sir Code's tools, undo and commands for Claude Agent

**Files:** Extend `electron/claude-agent.mjs`, `src/worker/claudeAgent.ts`, `electron/checkpoints.mjs` use, `useComposerMentions.ts`.

Rules:
- One server made with `createSdkMcpServer` offers what Claude lacks: the chat's browser and preview, memory, artifacts, own tools, messages to other chats, skills, waiting and goals when they exist. The calls run through `runTool` as today, with the chat's id, checks and masking. No tool gives Claude the value of a secret.
- `/undo` takes back what a Claude Agent reply changed with edits and commands, with the same rules as for Sir Code's own replies.
- `/` in the composer lists Claude's commands with "Claude" as their source; a name both have runs Sir Code's.
- Attachments and `@` mentions reach Claude as files or pictures. Voice, export, search, messages from other chats and the phone work in these chats. Scheduled tasks do not offer Claude Agent and say why.

- [ ] Failing tests for each line. Implement, suite, commit.

### Task 9: The whole thing in the running app

- [ ] With the desktop app and the real program against the stand-in API: connect, first message, edit with question, stop, direction, resume after a restart, signed out in the middle, the phone view. Screenshots into the report.
- [ ] README: how to connect each account, what goes to Anthropic, and what does not work with Claude Agent. A click-list of at most 10 steps for the owner's own computer with a real plan.
- [ ] Final review of the branch, suite, commit.
