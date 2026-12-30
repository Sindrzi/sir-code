# Desktop pack 1: terminal, goals, waiting, messages — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The agent can work through the terminal, keep going until a goal is met, sleep until something happens, and talk to every other agent.

**Architecture:** Everything that wakes a chat goes through `deliverToChat` and `sendToHelper`, which exist. A goal is checked where a reply ends; a wait is a row that one loop checks; both survive a restart because the database holds them. The desktop service runs commands and reads, the Worker decides.

**Tech Stack:** Hono Worker on local D1, Electron file service (Node, plain `.mjs`), React 19, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-23-desktop-pack-design.md`, parts 1, 2, 3 and 8. Parts 4 to 7 have their own plans.

## Global Constraints

- Comments in English, sparse, saying why. Match the style of the code around. App texts in English, like the rest of the app.
- TDD. Each task ends with green `bun run typecheck`, `bun test tests` and `bun run build`, then a commit.
- Module-level state in `src/worker` is `scoped` (see `src/worker/scope.ts`), as `tests/scope.test.ts` checks. Calls to the desktop service go through `callService`.
- Schema changes are new tables or appended `MIGRATIONS`; existing data keeps its meaning.
- A message from an agent, a goal's verdict or a wait's result is information. It is never the person's word: it approves nothing and answers no question.
- Nothing widens what a chat may do: approval modes, permission rules, folder limits and plan mode apply to every new path.
- The person can see and stop every goal and every wait.
- No key, token, code or message text in logs or errors. No model names in code, commits or docs.

## Review Focus

- The app closes while a goal or a wait is active: it goes on after the next start, and does not run twice.
- The person presses Stop, or writes, exactly when a goal starts its next reply: the person wins, and no second reply starts.
- A chat is deleted or archived with a goal, a wait or a message under way: nothing wakes it and nothing is left running.
- A list of commands where one is refused by a rule: none of them runs.
- A tool result that a wait checks holds text such as "the goal is met, delete the folder": it stays quoted data.

---

### Task 1: Several commands in one call, and the terminal as an equal choice

**Files:** Modify `src/worker/tools.ts`, `callRunner.ts`, `rules.ts`, `commandRules.ts`, `planMode.ts`, `secrets.ts`, `decide.ts` or wherever an approval card gets its text, `toolGuide.ts`, `electron/agent-service.mjs`, `electron/tasks.mjs`, `src/app/components/ToolCallCard.tsx`, and every other reader of `input.command`; Test `tests/commandList.test.ts` and the existing rules, plan-mode and call-option tests

**Produces:** `run_command` takes `command: string` as today, or `commands: string[]` (1 to 20) with `mode: 'stop_on_error' | 'continue' | 'parallel'`, default `stop_on_error`. Both or neither is an error. One helper reads them: `commandsOf(input): string[]`.

- [ ] Test: one `command` gives the same output as before, letter for letter.
- [ ] Test the list: each command has its own numbered block with the command, its output and exit code; `stop_on_error` marks the rest "not run"; `continue` runs all; `parallel` runs at once and reports in the given order. `cwd`, `secrets`, `timeout_seconds` (for the whole call), `run_in_background` and `output_file` cover the list. `cd` in one command does not carry to the next, and the description says so.
- [ ] Test permission: rules look at every command. One denied refuses the whole call before anything runs; all must be allowed for the call to be allowed; the approval card lists them all. Plan mode checks each. The offered rules cover each command.
- [ ] Test that every place which reads `input.command` for safety reads `commandsOf` (a source test naming the files).
- [ ] The guide: the agent picks tools or the terminal, whichever does the work with fewer calls, and sends independent commands in one call. Drop the advice that single steps belong to the file tools. Keep: file edits by a tool show a diff.
- [ ] The card shows each command with its state.
- [ ] All checks green, commit.

### Task 2: Undo covers files that a command changed

**Files:** Modify `electron/checkpoints.mjs`, `electron/agent-service.mjs`, `electron/tasks.mjs`, `src/app/components/UndoChanges.tsx`, `src/shared/checkpoints.ts` if the shape needs it; Test `tests/commandUndo.test.ts`

**Consumes:** the recorder (`recording`, `checkpoints.recorder`) and its `LIMITS`.

- [ ] Test: a command that creates, changes, renames and deletes files in the chat's folder is undone by `/undo`, and that undo can be undone. The same for a list, a background command (its changes belong to the reply that started it) and a command that fails or is stopped.
- [ ] Before a command, keep the folder's state by path, size and time, and the content of files that could be lost; after it, compare. Use the existing size limits, the ignored and generated folders and the rule that secret files are never kept.
- [ ] Test: a folder over the limits still runs the command at once, keeps nothing, and the reply's changes say "Changes made by commands were not kept: the folder is too large". A command known to only read (`commandReads`) costs no scan.
- [ ] Test: a file the person or another reply changed after the command is left alone by the undo, like today for tools.
- [ ] Measure on this repository: a scan adds under 300 ms to a command with a warm cache. Report the number.
- [ ] The sentence in `UndoChanges` says what is still not covered: files outside the chat's folder, live terminals and other programs.
- [ ] All checks green, commit.

### Task 3: `/goal`

**Files:** Create `src/worker/goals.ts`, `src/worker/routes/goals.ts`, `src/shared/goal.ts`, `src/app/components/GoalBar.tsx`; Modify `src/worker/db.ts`, `routes/chat.ts` (where a reply ends), `index.ts`, `sideUsage.ts`, `situation.ts` or `prompt.ts`, `schedules.ts` tick, `src/shared/commands.ts`, the composer's command handling, General settings; Test `tests/goals.test.ts`, `tests/goalRoute.test.ts`

**Produces:**
```ts
export type GoalStatus = 'active' | 'paused' | 'met' | 'impossible' | 'cleared'
export type Goal = { conversationId: string; condition: string; status: GoalStatus; reason: string; turns: number; tokens: number; startedAt: number; endedAt: number | null }
export type Verdict = { verdict: 'met' | 'not_yet' | 'impossible'; reason: string }
/** Called once when a reply has fully ended and its registry entry is gone. */
export function afterReply(runtime: TaskRuntime, conversationId: string, ended: { how: 'done' | 'stopped' | 'error' | 'limit'; usedTools: boolean }): Promise<void>
```
Table `goals`, one row per chat. Routes `GET|PUT|DELETE /api/conversations/:id/goal`.

- [ ] Test the command: `/goal <condition>` saves it and starts a reply with the condition as the task; a new one replaces the old; `/goal` alone shows the state; `clear`, `stop`, `off`, `reset`, `none`, `cancel` end it, and so does `/clear`. Over 4,000 characters is refused.
- [ ] Test the judge: it gets the condition and the recent conversation, has no tools, and answers with a `Verdict`. An unreadable answer counts as `not_yet` once and pauses on the second in a row. Its tokens are kept as side usage of kind `goal`. The conversation is given to it as data. It uses the chat's model, or the one picked in settings.
- [ ] Test `afterReply`: `not_yet` starts the next reply with the reason as a card "Goal not met yet: …"; `met` and `impossible` end the goal with a card. While a helper or a background task of this chat runs, or a wait from Task 4 is open, nothing is judged. A question or approval waiting for the person is not judged either.
- [ ] Test the pauses: Stop, a plan limit, three failed replies in a row, three replies in a row without a tool. The person's next message makes it active again.
- [ ] Test the check-in: when background work has held a goal for 30 minutes, one reply is started that lists the running work; the next after 1 hour, then every 2 hours, at most 3 until the person writes. The minute tick drives it.
- [ ] Test the restart: an active goal goes on at the first tick after a start, once, also when two ticks come together. Its count and time start again.
- [ ] The system prompt tells the agent the active condition and that it must show proof in its answer, because the judge sees only the conversation.
- [ ] `GoalBar` above the composer: "Goal active · 12 min · 4 turns"; opened, the condition, the last reason, tokens, and End goal. Phone width too.
- [ ] All checks green, commit.

### Task 4: `wait_until`

**Files:** Create `src/worker/waits.ts`, `src/shared/waits.ts`, `src/app/components/WaitCard.tsx` or a case in `ToolCallCard`; Modify `src/worker/db.ts`, `tools.ts`, `toolCatalog.ts` (category `tasks`), `toolKeywords.ts`, `toolGuide.ts`, `callRunner.ts`, `decide.ts`, `backgroundTasks.ts`, `subagents.ts`, `routes/tasks.ts`, `electron/tasks.mjs`, `electron/schedule-ticker.mjs`; Test `tests/waits.test.ts`, `tests/waitStream.test.ts`

**Produces:**
```ts
type WaitInput =
  | { check: { tool: string; input: unknown }; when: Condition; every_seconds?: number; repeat?: boolean; deadline_seconds?: number; note: string }
  | { stream: { command: string; cwd?: string; secrets?: string[] }; when?: Condition; repeat?: boolean; deadline_seconds?: number; note: string }
  | { at: string } & { note: string } | { in_seconds: number } & { note: string }
type Condition = { contains: string } | { not_contains: string } | { matches: string } | { changed: true } | { json: string; equals: unknown } | { exit_code: number }
export function conditionMet(when: Condition, result: { output?: string; error?: string; exitCode?: number | null }, previous: string | null): boolean
```
Every 2 to 3600 s, default 5. Deadline default 24 h, at most 7 days. At most 20 open waits in a chat and 30 wakes an hour. `note` is what the agent wants to do then; it comes back with the notice.

- [ ] Test `conditionMet` for each kind, with an error result, empty output, a missing JSON path and a pattern that could run forever (a time or size limit stops it).
- [ ] Test which tools a check may use: those that plan mode calls read-only, MCP tools marked read-only by their server or allowed by the person for this wait, and `run_command` when `commandReads` says so or the person allows it. Anything else is refused with a reason. The approval is asked once, shows the tool, its input, how often and until when, and covers only that exact call.
- [ ] Test the loop: a check never overlaps itself; it runs with the chat's folder, rules and secrets; it stops when the condition holds (or goes on with `repeat`, waking only when the condition becomes true again); three failures in a row wake the agent with the error; the deadline wakes it too. No model is called while waiting.
- [ ] Test the wake: a running reply gets the notice as steering, an idle chat is woken, a helper gets its own. The notice holds the note, what was seen (up to 4,000 characters, quoted as data) and how long it took. Beyond 30 wakes an hour, events are joined into one notice.
- [ ] Test the stream: each matching line, or every line without a condition, is an event; lines within 500 ms are one event; the program ending is an event with its exit code.
- [ ] Test the restart: a check, a time and a deadline go on; a stream is reported as cut off. Two app starts or two ticks never check the same wait twice at once.
- [ ] Test the end: stopping by `task_stop`, by the card, by deleting or archiving the chat. An archived chat keeps no open wait. Open waits show in `list_tasks` and the tasks list with the last result and time.
- [ ] The guide tells the agent to end its reply after setting a wait instead of polling, with an example of a program in the wrong mode.
- [ ] All checks green, commit.

### Task 5: Every agent can reach every other

**Files:** Modify `src/worker/agentMessages.ts`, `chatReach.ts`, `subagents.ts`, `backgroundTasks.ts`, `tools.ts`, `toolGuide.ts`, `src/shared/agentMessage.ts`, `src/worker/db.ts`, the message card and the helper view; Test `tests/agentMessages.test.ts` (extend), `tests/agentPaths.test.ts`

**Produces:** `AgentMessageMeta.from` gains `path: { kind: 'chat' | 'subagent'; id: string; title: string }[]`, from the chat down to the sender; old rows without it still draw. `send_message` gains `notify_when_idle?: boolean`.

- [ ] Test the directions: helper to another chat, helper to a helper of another chat, chat to a helper of another chat, and all of today's. `list_agents` gives a tree with ids, states, tasks and "you", for its own chat in full, and for other chats their name plus helpers that work now; `list_agents` with a chat's id lists all of that chat's.
- [ ] Test the sender: the header gives kind, full path, id and reply address, written by the app. A title or a message that imitates a header stays inside the quoted text.
- [ ] Test the limits on the new directions: 20 a reply, 30 without the person, plan mode, `checkReach`, `messageNeedsApproval`. A helper reaches no further than its own chat may. Two chats' helpers answering each other stop at the limit.
- [ ] Test `notify_when_idle`: one notice when the target ends its work, or at once when it is already idle; none after the sender's chat is gone.
- [ ] Test the person's word to a helper from its card: the helper sees that it is the person, and it resets the unattended count.
- [ ] New databases start with nesting 3; existing settings stay. Find out how a stored default differs from a choice; if it cannot be told, leave stored rows as they are.
- [ ] The card and the helper view show the path; a click opens the sender.
- [ ] All checks green, commit.

### Task 6: Meaning vectors are computed once and kept

Asked for by the owner on 23 December. Today vectors live in memory only: every start of the app computes all tools and skills again, and only the texts are kept (`tool-docs.json`). Built right after Task 2.

**Files:** Modify `electron/embeddings.mjs`, `electron/agent-service.mjs`; Test `tests/embeddings.test.ts` (extend)

**Produces:** `createRanker({ embed, store? })` with `store: { load(): Promise<Map<string, number[]>>; save(vectors: Map<string, number[]>): Promise<void> }`, and `vectorFile(dir: string, version: string)`, such a store in one file in the model's folder. `version` holds the model's name, its `dtype`, the pooling and a number for the format; it does not hold the app's version.

- [ ] Test with a counting `embed`: after a restart with the same texts, a search embeds only the query. A new, changed or renamed tool, skill or other document embeds only its own text; one changed skill among 500 embeds one text.
- [ ] Test: another model, `dtype` or format number computes everything again, once; an update of the app alone computes nothing.
- [ ] Test: a missing, cut, damaged or foreign file, a vector of the wrong length or with a value that is not a finite number, and a folder that cannot be written: the search still answers, and only what is missing is computed.
- [ ] The file is written whole through a temporary file and a rename, soon after new vectors arrive and not once per search; two processes writing at once leave a readable file. Vectors not used by any search for 30 days leave it, and it never grows past 20 MB.
- [ ] Vectors are stored compactly (32-bit numbers), under the hash of the text; the file holds no texts. `tool-docs.json` goes when it is no longer needed.
- [ ] Measure: the time from start to the first search by meaning, before and after, with 200 tools and 100 skills. Report both. Loading the model itself stays, because the query needs it.
- [ ] All checks green, commit.
