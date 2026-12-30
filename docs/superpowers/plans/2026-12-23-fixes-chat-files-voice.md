# Auto mode, one browser per chat, chat files and live dictation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Auto really stops asking, every chat has its own browser and preview, a chat can be exported whole and imported again, speech becomes text while the person talks, and a chat is named at once.

**Architecture:** The mode of a chat becomes state of the chat on the server, read before every call. A tool call carries the chat it belongs to, down to the window, and the main process keeps one page per chat instead of one for the app. A chat file is versioned JSON. Dictation transcribes the open part of a recording again and again and the whole once at the end.

**Tech Stack:** React 19, Hono Worker with D1, Electron, bun test.

**Spec:** the owner's message of 23 December 2026, restated in each task.

## Global Constraints

- App copy is English, in the app's own short style. Messages say what happened and what to do.
- Works on Windows, macOS and Linux; in the browser version what needs the desktop app says so.
- The phone's rules stay: a phone that may not use Auto cannot switch a chat to it, by any route.
- Plan mode is never left or entered by these changes except where the person picks a mode.
- No secret, key or token in a file, log or test.
- Tests first; each fix has a test that fails before it. Full suite in 3 parallel groups, typecheck and build before a commit.
- Commits carry the session's trailer lines. No push.

## Review Focus

- A mode change while an approval card is open, and one that arrives in the same moment as the next call.
- Two chats that use the browser at the same time while a third is on screen, and a chat that is deleted while its page is open.
- A chat file that was cut off, edited by hand, made by a newer version, very large, or is not one at all.
- A recording with long silence, a very short one, and one cancelled while a request runs.
- A person who moves the cursor or types while provisional text is shown.

---

### Task 1: Auto stops asking

**Causes found**
1. `setMode` in `src/app/pages/Chat.tsx:706` only writes `localStorage`. A reply that runs keeps its own `approvals` (`src/worker/routes/chat.ts:215`), so a switch to Auto counts from the next message. Replies the chat starts by itself use the mode of the last message sent (`chat.ts:266`).
2. A helper keeps the mode it was made with (`subagents.approvals`); nothing updates it.
3. `namesKeys` in `src/worker/secrets.ts:75` asks also in Auto for ordinary Windows paths, because its list of harmless parts wants a separator behind the name and takes unknown parts only with `/`: `Get-ChildItem .sircode\artifacts -Recurse`, `Test-Path "C:\My Project\.sircode\artifacts"`, `cd C:\proj\.sircode\worktrees\a`, `type .sircode\plans\a.md`.

**Files:** Modify `src/worker/secrets.ts`, `src/worker/routes/chat.ts`, `src/worker/subagents.ts`, `src/app/pages/Chat.tsx`, and the route file that holds the chat's settings. Tests beside the existing ones for these modules.

**Interfaces:**
- Produces: `POST /conversations/:id/approvals` with `{ mode: ApprovalMode }`. Saves the mode of the chat and of its helpers that are not in plan mode, and tells a running reply (its registry entry) to use it from the next call. The app calls it whenever the person changes the mode in a chat that exists.

Rules:
- A change to Auto also answers an open approval card of that chat and its helpers with yes, if Auto would not have asked for that call. Cards that Auto also shows stay.
- A change to Ask counts from the next call, in the reply and in every helper.
- A change to or from Plan during a reply does not touch that reply; it counts from the next message, as today, and the picker says so in its tooltip.
- A phone that may not use Auto gets the same refusal here as for a message.
- What still asks in Auto stays: the folder with the app's keys, a secret not marked for use without asking, making an own tool, a task or chat that reaches further than this chat, and a rule the person made to be asked. The card then says in one line why it asks although Auto is on, and where that is changed if it can be.
- A path outside the chat's folder does not ask in Auto (the owner's decision of 23 December). In Ask it asks as today. The app's keys and the person's own block and ask rules hold there too. Settings, the mode picker, the README and the agent's own guide say so.
- `namesKeys`: both separators count the same, and a name may end at a space, a quote or the end of the line. It still asks for `.sircode` itself, `.sircode\local-key`, `.sircode\secrets…`, `.sircode\mcp…`, every way back up (`..`), wildcards that can match them (`.sircode\*`, `dir .s*`) and the split spellings covered today.

- [ ] Write failing tests: a table for `namesKeys` with the commands above in both separators and all the existing refusals; a running reply that asked before the change and runs the next command without asking after it; the same for a helper; an open card answered by the change; a card for a secret not answered by it; Ask during an Auto reply; Plan untouched; a phone refused.
- [ ] Implement, run the suite, commit.

### Task 2: Each chat has its own browser and preview

**Cause found:** `electron/main.mjs` keeps one `browser.activeId` for the app, `callService('/tool')` does not say which chat calls, and `Shell.tsx` opens `sircode:web-open` and `sircode:preview` in the chat on screen (`chatKey`). So an agent's page lands in another chat, and its clicks and screenshots go to whatever page was active last.

**Files:** Modify `src/worker/tools.ts` (the `/tool` call), `src/worker/routes/chat.ts`, `src/worker/subagents.ts`, `electron/agent-service.mjs`, `electron/main.mjs`, `electron/preload.cjs`, `src/app/lib/desktop.ts`, `src/app/components/Shell.tsx`, `src/app/components/WebApp.tsx`, `src/app/components/FilesApp.tsx`. Put the bookkeeping of pages in a module of its own, `electron/chatPages.mjs`, that can be tested without Electron.

**Interfaces:**
- Produces: `chat` (the conversation id) in the body of `/tool`; every `host.preview*` and `host.web*` function gets it; `createChatPages()` with `register(chat, tab, contentsId)`, `unregister(contentsId)`, `activate(chat, contentsId)`, `active(chat)`, `drop(chat)`. Events to the window carry `chat`.

Rules:
- A page or preview that an agent opens belongs to its chat. It never opens in, replaces or closes a tab of another chat and never brings another chat to the front.
- Reading, clicking, typing, console output and screenshots use the page of the calling chat, also while another chat or no chat is on screen. A chat without a page gets the message "No browser page is open", never another chat's page.
- A page of a chat that is not on screen is really drawn, so its screenshot shows what a person would see. At most 4 such hidden pages stay alive; the one unused longest closes first, and its chat gets it back at its last address with the next browser call.
- Two chats work at the same time without waiting for each other; calls of one chat run in order.
- A helper uses its chat's page. Shared tabs (shown in every chat) are the person's: an agent uses one only if it is open and active in its own chat.
- A chat on screen shows its agent's page as today. For another chat a small mark in the sidebar row says that a page was opened.
- The person's real browser (`browser_*` tools): each chat remembers the tab it opened or used last, and a call without `tab_id` uses that one; without one, the active tab as today. Two chats never share a remembered tab.
- Computer use drives the one real screen and is not changed.

- [ ] Write failing tests for `createChatPages`, for `chat` in the `/tool` body from replies and helpers, and for the tab rules of `browser_*`.
- [ ] Reproduce with the running desktop app (Electron under xvfb): three chats, two of them open an artifact and take a screenshot at the same time, the third is on screen. Keep the script in the scratch folder and paste what it saw before and after into the report.
- [ ] Implement, run the suite and the script, commit.

### Task 3: Export a whole chat, import one or many

**Files:** Create `src/shared/chatFile.ts` (format, `writeChatFile`, `readChatFile`), `src/worker/routes/chatFiles.ts`, `src/app/components/ImportChats.tsx`. Modify `src/app/lib/exportChat.ts`, `ConversationRow.tsx`, `Chat.tsx`, the chat list's menu, and the backup or delete code that lists a chat's tables. Test `tests/chatFile.test.ts`, `tests/exportChat.test.ts`.

**Interfaces:**
- Produces: `GET /conversations/:id/file`, `POST /conversations/import` (one file per request, answers the new chat). File: `<title>.sircode-chat.json`, `{ format: 'sir-code-chat', version: 1, exportedAt, chat, messages, marks, helpers }`.

Rules:
- The file holds everything the chat keeps: messages of both sides with times and models, the reasoning, every tool call with input, result, error, status and duration, pictures, notices, marks and summaries, directions sent during a reply, questions with answers, plans with decisions, files changed, tokens and cost, and all helpers with their transcripts, also nested ones.
- It holds no key, secret, permission rule, approval, or folder of the app's own. Results stay masked as they are stored. The export dialog says in one line that tool results can hold private content.
- Export offers "Whole chat (can be imported)", first, and "Markdown to read". Markdown now also shows reasoning, tool calls and results, in collapsed blocks. Several chats can be marked in the list and exported at once, one file each.
- Import: the person picks one or many files or drops them on the window. A list shows title, date, number of messages and any problem, each with a checkbox, all good ones ticked. Every import makes a new chat with new ids; the same file twice gives two chats, and the list says "Already here" for one whose id exists.
- An imported chat is set to Ask, belongs to no project and no folder, has nothing running or queued, and can be continued. A model that is not connected here falls back to the default one, and the chat says so.
- A wrong file gets a true sentence: not a Sir Code chat, made by a newer version, damaged, too large (over 200 MB). An old Markdown export is named as such and cannot be imported. One bad file does not stop the others, and a failed import leaves nothing behind.
- All texts from a file are data: sizes and types are checked, and nothing in it runs or opens by itself.

- [ ] Write failing tests: a round trip of a chat with every kind of row gives the same chat apart from ids; no secret, rule or approval in the file; each kind of bad file; many files with one bad; nothing left after a failure halfway.
- [ ] Implement, look at the dialog in the running app (screenshot in the report), run the suite, commit.

### Task 4: Text while the person speaks

**Files:** Create `src/app/lib/liveDictation.ts` (no React; takes frames and a transcribe function, gives `{ settled, provisional }`). Modify `Dictation.tsx`, `Composer.tsx`, `voiceApi.ts`. Test `tests/liveDictation.test.ts`.

Rules, as in the owner's screenshots of another composer:
- While recording, the text appears in the message box where the cursor was: settled words in the normal colour, the part still being heard grey and italic. The waveform, stop and send stay below.
- The recording is cut at pauses (`voiceVad.ts`) and at 15 s at the latest. The open part is transcribed again about every second, never two requests at once; a late answer never replaces a newer one.
- On stop the whole recording is transcribed once more and that text replaces what was shown. If this fails, the shown text stays and a line says that it was not checked. Up to 30 s the final text is one request; longer ones are checked part by part.
- Send while recording stops, waits for the final text and sends it. Cancel takes out everything that was spoken and leaves the rest of the draft untouched.
- Typing during the recording stays possible: spoken text keeps its own place and never overwrites what was typed.
- With a connected API, live text costs more requests. Settings → Voice has "Show text while I speak", on by default, with that sentence.
- The same live text is shown as the caption in voice mode.

- [ ] Write failing tests with a fake clock and a fake transcriber: order of answers, pauses, cancel, stop, a failing final request, silence, text typed in between.
- [ ] Implement, check in the running app with a recorded voice as microphone, run the suite, commit.

### Task 5: Faster listening and speaking

**Files:** `electron/speech.mjs`, `src/worker/voice.ts`, `src/app/lib/voiceApi.ts`, `voiceSpeaker.ts`, `voiceReply.ts`; numbers in the report.

- [ ] Measure first, for the local small model and with a stand-in API of known delay: time from the end of speech to text, from the first words of a reply to the first sound, and the pause between sentences. Say where the time goes.
- [ ] Listening: open the local model as soon as the microphone opens; use the processor threads that measure best; try the graphics processor (DirectML on Windows, WebGPU elsewhere) where the library offers it, with a silent return to the processor when it fails or is slower. The language found in the first part is kept for the recording.
- [ ] Speaking: play the first sound as it arrives instead of after the whole file where the API streams; let the first spoken part of a reply be short (a first clause of at least 4 words); fetch the next two parts ahead; open the connection when voice mode starts.
- [ ] A change that does not measure better is not kept. Nothing may cut words, change their order or speak with two voices. Tests for each rule, suite, commit.

### Task 6: A chat gets its name at once

Added by the owner on 23 December: chats are to be named right after the person's first message, not when the reply is done.

**Files:** the code that names chats (`titled` in `src/worker`), `src/app/lib/turn.ts`, tests beside them.

Rules:
- The name is made from the person's first message, in parallel with the reply, as soon as the message is saved. It never delays or stops the reply, and a reply that fails, is stopped or takes an hour does not hold it back.
- Until it is there, the list shows the beginning of the message, as short as a name. The name then appears in the open window, the list and on a paired phone without a reload.
- A message with only pictures or files is named after them. A name the person typed is never replaced, also when it was typed while the name was being made. One request for each chat; when it fails, the beginning of the message stays and the next message tries once more.
- The same holds for chats an agent starts and for scheduled tasks without a name of their own.

- [ ] Write failing tests: the name is saved while a slow reply still runs; the failed, stopped and renamed cases; pictures only.
- [ ] Implement, run the suite, commit.

### Task 7: "New chat" is always a new chat

Added by the owner on 23 December: after sending the first message of a new chat, pressing New chat leads back to that chat instead of an empty one. Built right after Task 1.

**Causes found**
1. `src/app/pages/Chat.tsx:221-223`: on `/` the screen shows any reply started from a new chat that has no id yet, so the "new" chat is still the old one.
2. `Chat.tsx:417-421`: when the server names the chat, `navigate('/c/…')` runs always, also when the person has already gone elsewhere. The name comes only with the `start` event (`src/worker/routes/chat.ts:1178`), after tools, memory and a possible summary are ready, so this can take seconds.
3. `src/app/lib/turn.ts:139`: a message sent from the new empty chat counts as "the same chat" while the first has no id, and **stops the first reply**.
4. The New chat link points to `/`, which is where the person already is, so nothing resets. `NEW_CHAT_QUEUE` and the draft are shared by all new chats in the same way.

**Files:** Modify `src/app/pages/Chat.tsx`, `src/app/lib/turn.ts`, the places that open a new chat (`Shell.tsx`, `ProjectGroups.tsx`, `SearchPalette.tsx`, `/new`, shortcuts and tray). Tests in `tests/` beside those for turns.

**Interfaces:**
- Produces: `draftId: string` in `ChatRequest` handling and `Turn`: the id of the empty chat a message was sent from. Every opening of a new chat gives a new one. A turn belongs to a screen by `conversationId`, or by `draftId` while it has none.

Rules:
- New chat always shows an empty chat at once, also right after sending, several times in a row, and with several first messages waiting for the server.
- The first chat goes on in the background and shows in the list at once (its beginning as the name until Task 6 names it). Clicking it opens it, also before the server has answered.
- The screen moves to `/c/…` only if the person is still on the chat that was sent from. Back and forward do not lead into a wrong chat.
- Sending in one new chat never stops, replaces or queues behind another. Queue, draft, attachments, chosen folder and project belong to one new chat. Text typed but not sent in a new chat is still there after a look at another chat, as today; New chat pressed after sending starts empty.
- A first message that fails gives its text back to its own chat and says so, without pulling the person out of another one.

- [ ] Write failing tests with a server that holds back `start`: send, New chat, screen is empty and stays so after `start`; a second first message does not stop the first; three at once; a failing one; a person who stays is moved to `/c/…` as today.
- [ ] Check it in the running app with a delayed `start`. Implement, run the suite, commit.

### Task 8: Speed of a reply

Added by the owner on 23 December: the end of a reply shows the average tokens per second beside tokens and cost; a click shows the highest, lowest and average speed, a graph of the speed over time, the time to the first token, and the like. Built right after Task 6.

**Files:** Create `src/worker/speed.ts` (pure), `src/app/components/ReplySpeed.tsx`. Modify `src/worker/ai.ts` (stream readers), `src/worker/routes/chat.ts`, `src/worker/subagents.ts`, `src/worker/db.ts`, `src/worker/conversationOps.ts` (branch and delete), `src/app/components/Message.tsx`. Reuse `Chart.tsx`. Tests `tests/speed.test.ts` and beside the message footer's.

**Interfaces:**
- Produces: `createSpeedMeter(now = Date.now)` with `request()`, `chars(count)`, `done(usage)` and `result(): ReplySpeed`; `ReplySpeed = { average, highest, lowest, firstTokenMs, writingMs, waitingMs, toolsMs, totalMs, estimated: boolean, points: { ms, rate, round }[] }`, kept as JSON in a new column `message_usage.speed`.

Rules:
- The average is the output tokens the API reported, divided by the time the model was writing: from the first to the last piece of each request, added up. Waiting for the first piece and running tools do not count.
- Pieces carry characters, not tokens, so the graph shares the reported tokens of a request out over its pieces by length. Thinking and the input of tool calls count as writing, so the stream readers report those pieces too as they arrive. Thinking tokens the API counts but does not send are named in the details and left out of the graph, and the average then says "about".
- Highest and lowest come from windows of one second of writing. The first and last part of a window and requests of under one second or 20 tokens give no highest or lowest.
- A request without streaming, or whose tokens the API did not report, shows what is known and never a made-up number. Old replies show nothing.
- The footer shows "42 tok/s" after tokens and cost, in the same style. A click (or Enter) opens a small panel, on the phone a sheet: average, highest, lowest, time to the first token (of the reply, and the average over its requests), writing, waiting and tool time, total time, input, cached and output tokens, number of requests, model, and the graph with seconds across and tokens per second up. Pauses for tools are gaps with the tool's name, not a line at zero.
- At most 120 points are kept for each reply; thinning keeps the highest and lowest. Measuring must not slow the stream.
- A branch, the export and the import carry the numbers. Helpers' replies show their own.
- Dark and light, keyboard and screen reader as elsewhere: the graph has its numbers as text too.

- [ ] Write failing tests with a fake clock: one steady request; two requests with a tool in between; long thinking first; tool input only; no streaming; no usage; hidden thinking; a stopped reply; a very short one; 10,000 pieces thinned to 120.
- [ ] Implement, look at it in the running app in dark, light and phone width (screenshots in the report), run the suite, commit.

### Task 9: All models, with their real thinking levels

Added by the owner on 23 December: models are missing from the list, and models that can think without or with thinking have no "Off". Built right after Task 7.

**Causes found** (OpenCode's public lists and models.dev read on 23 December 2026)
1. `MODELS` in `src/shared/config.ts:95` names 4 models by hand. OpenCode Go serves 41, of which 33 are for chat, and `availableModels` throws the others away.
2. The models of a connection are stored when it is made (`ai_connections.models`, `chatgpt_accounts.models`), so later ones never appear. The ChatGPT fallback list is from the time of GPT-5.1.
3. OpenCode marks a model whose thinking can be turned off with `capabilities.reasoning.toggle: true`; `modelsAt` in `src/worker/ai.ts:371` reads only `effort`. So Qwen 3.7 Plus, 3.8 and 4 Max, MiniMax M3, LongCat 2.5, Claude Haiku 5.5 and DeepSeek V4.1 Flash Fast have no Off.
4. Models connected by key and through ChatGPT get `efforts: []` (`account.ts:100, 116`, `connectedCapabilities`), and `ai.ts:685` does not send a level for them. So GPT models by key have no thinking control at all.

**Files:** Modify `src/shared/config.ts`, `src/shared/types.ts` (`ModelInfo`), `src/worker/ai.ts`, `src/worker/routes/account.ts`, `src/worker/routes/providers.ts`, `src/worker/chats.ts`, `src/app/components/ModelPicker.tsx`, `EffortPicker.tsx`. Create `src/worker/modelCatalog.ts`. Tests beside the existing ones.

**Interfaces:**
- Produces: `Capabilities.thinking: { off: 'effort' | 'toggle' | null; efforts: string[]; default?: string; budgetMax?: number }`; `catalogOf(provider, modelId)`, which gives name, levels, context, prices and type from models.dev for providers whose own list does not say; `applyThinking(body, target, thinking, level)`, the one place that writes a level into a request.

Rules:
- The built-in list is what OpenCode Go serves now, only models for chat, with their names, refreshed every 10 minutes. `MODELS` remains as the default and for the time without a network. A model id that is gone falls back as today.
- Connections ask for their list again once a day, when the picker opens and it is older than that, and on "Refresh". New models appear and gone ones leave; models the person picked by hand stay as picked.
- The picker has search, groups by provider, favourites and last used on top, "Free" and "New" signs, and shows models for pictures, sound, embeddings and decisions nowhere among those for chat. It stays quick with 300 models and usable on the phone.
- The slider offers what the model takes, no more: Off when it is `toggle` or the effort `none` (one stop named Off for both), then the levels, then Default with the level the provider names as such. A model that always thinks (GLM 5.3 and 5.4, Kimi K3.1, DeepSeek V4.1 Flash, GPT-6.3 Astra) has no Off and the tooltip says that it always thinks.
- A budget of tokens without levels (Qwen 3.7 Plus) gets Off and Default, not made-up levels.
- How Off is sent depends on the endpoint and is not described in OpenCode's documents: read it in OpenCode's open source client and write the source into the report. Without an account to test with, say so, and put one step for each kind into the owner's click-list. If a provider refuses a level, the reply goes on once without it, and a line in the chat says so.
- The level goes with every way a model is reached: built in, by key, through sign-in, helpers, chats made by agents, scheduled tasks, `/think`. A chat that changes its model keeps the level if the new one takes it, else Default.
- `list_models` gives the agent the same facts, short: with many models it takes a search word and names the total.

- [ ] Write failing tests with the saved lists of 23 December 2026 as fixtures (cut down): number and names of the chat models; Off for each kind; none for those that always think; GPT-6 Luna by key has none to max; a level sent in the right form for each endpoint; a list that is old, unreachable or empty; a refused level.
- [ ] Implement, look at picker and slider in the running app and at phone width, run the suite, commit.

### Task 10: Persistent mode and other modes of a model

Added by the owner on 23 December. Built after Task 1 of the Claude connections plan, which makes the Responses API stream.

Facts, from OpenAI's guide "Persistent reasoning" (beta) and the page of `gpt-6.3-astra`, read on 23 December 2026: `reasoning.experimental.persistent.deadline: "24h"` is the only value, together with the hosted tool `{ "type": "clock" }` and without an effort. It works in the Responses API, up to 24 hours for one request, and time spent waiting for tools counts. A tool result after the deadline is refused with HTTP 400; `response.incomplete` with `reasoning_deadline_exceeded` ends it. Every continuation repeats the same `reasoning` and `tools`. Read the guide again before building, as it can change.

**Files:** Modify `src/worker/modelCatalog.ts` (`modes: ModelMode[]`), `src/worker/ai.ts` and its Responses reader, `src/worker/routes/chat.ts`, `EffortPicker.tsx`, `src/worker/db.ts`.

**Interfaces:**
- Produces: `ModelMode = 'persistent' | 'fast'`, `ModelInfo.modes`, `mode` in the chat request beside `effort`.

Rules:
- A button ∞ stands beside the slider for models that have the mode, now GPT-6.3 Astra. While it is on, the slider is grey, as both cannot be sent. A tooltip says: works on one task for up to 24 hours and can use many more tokens.
- Before the first use in a chat the person confirms once, with an optional highest cost for the reply. At that cost the reply stops after the running step, keeps its work and says why. Nobody but the person turns the mode on: no agent, helper or scheduled task.
- The reply runs in the background at OpenAI, is found again after a lost connection, a closed window or a restart of the app, and Stop cancels it there. Today's limit of 240 seconds for one request does not count for it.
- The reply shows time passed, time left, tokens and cost so far. Notes on the way and tool cards as always. A question or an approval that nobody answers says that the time goes on. Close to the end a notice appears; time that ran out keeps the work and offers "Go on".
- Directions during the reply use the guide's own way and do not extend the time.
- Whether ChatGPT sign-in and OpenCode pass this mode on is not documented. It is offered where a request with it was accepted, else with OpenAI by key only, and the picker says so.
- "Fast" of OpenAI (twice the price for GPT-6.3 Astra) is a switch in the same place for models that have it, with its price named; read OpenAI's guide on it first. A mode of another provider is added the same way: a line in the catalog, a form in `applyThinking`, a test.

- [ ] Write failing tests with a stand-in for the Responses API: the exact request, continuation with tool results, a lost connection, stop, cost limit, deadline in the middle and before a tool result, a direction, an agent that asks for the mode.
- [ ] Implement, look at it in the running app, run the suite, commit.

### Task 11: SIR.md and AGENTS.md of the project, visible in the context

Added by the owner on 23 December: SIR.md and AGENTS.md in the project's folder go into the context of its chats, in a section for files, as in Claude Code. Built right after Task 7.

**What is there already:** `electron/projectMemory.mjs` finds both files, in any letter case, in every folder down to the chat's folder, and in a subfolder when something there is opened; `src/worker/routes/chat.ts:519` sends them to the model.

**Gaps found**
1. `src/worker/routes/context.ts` never loads these files, so the context window neither lists nor counts them, and its numbers are too low.
2. The files are read only if the folder is on the service's list of open folders (`electron/agent-service.mjs:3560`). The window puts the project folders there when it starts (`Shell.tsx:457`). When that has not happened (service restarted, reply without a window, project made by an agent or on the phone), the project's files are left out without a word in the chat.
3. A chat in a project that works in another folder gets only that folder's files, not the project's.

**Files:** Modify `src/worker/routes/context.ts`, `src/worker/contextBreakdown.ts`, `src/worker/projectMemory.ts`, `src/worker/routes/chat.ts`, `src/worker/subagents.ts`, `electron/projectMemory.mjs`, `src/app/components/ContextMeter.tsx`. Tests in `tests/contextBreakdown.test.ts`, `tests/projectMemory.test.ts`, `tests/projectMemoryService.test.ts`.

Rules:
- The context window has a section "Files" of its own, beside the others: each loaded file with its short path and tokens, also imports and those of subfolders joined during the last reply. A click opens it in the editor /memory uses. A file that was cut says so.
- The sum of the sections equals what the next request sends, as for the other parts.
- Before the files are read, the Worker opens the folder of the project or chat itself (`openFolder`), as scheduled runs do. This is only for folders the person chose for a project or chat, never one a model or a file names.
- The project's folder counts always; if the chat works in another folder, that one's files come after it and win. One file is loaded once.
- When a folder is gone or the desktop app does not answer, the Files section and /memory say so.
- A new file, or a changed one, counts from the next message. Nothing about which folders tools may write to changes.

- [ ] Write failing tests: the files and their tokens in the context answer, also for a new chat in a project; a service that has just restarted; a chat with its own folder inside and outside the project; SIR.MD and AGENTS.MD in capitals; a missing folder; a folder named by a model stays closed.
- [ ] Implement, look at the section in the running app (screenshot in the report), run the suite, commit.

### Task 12: Provider keys in the system's own key manager

Ordered by the owner on 23 December: keys of providers are not encrypted in a file of the app but kept in the system's built-in manager: Credential Manager on Windows, Keychain on macOS, Secret Service (GNOME Keyring, KWallet) on Linux. Built after Tasks 9 and 11, because it changes the same files as Task 9.

**Where they are today:** in plain text in the local database: `ai_connections.api_key`, `chatgpt_accounts.access_token, refresh_token, id_token`, `opencode_accounts.access_token, refresh_token` (`src/worker/db.ts:248-274`). The desktop's `search-apis.json` and `chatgpt-auth.json`: check how each is kept and move what is a key. The person's own secrets (`electron/secrets.mjs`) are sealed with the system's store already and stay.

**Facts** (read 23 December 2026)
- `@napi-rs/keyring` (MIT, 2.1.3 at that date) has ready builds for Windows, macOS and Linux on x64 and arm64, and `AsyncEntry`.
- On Linux it goes over silently to the kernel's `keyutils` when there is no Secret Service; that store is gone after a restart.
- One entry in Windows Credential Manager holds at most 2,560 bytes. Sign-in tokens can be longer.
- Microsoft's page gives no rule that keeps other programs of the same person from reading a generic entry. Keychain on macOS asks before another app reads one.

**Files:** Create `electron/keyStore.mjs`, `src/worker/keyStore.ts`. Modify `electron/agent-service.mjs`, `electron/main.mjs`, `electron/search-apis.mjs`, `electron/chatgpt-auth.mjs`, `src/worker/ai.ts`, `src/worker/apiTools.ts`, `src/worker/opencodeAccount.ts`, `src/worker/routes/providers.ts`, `src/worker/db.ts`, `package.json`, the build configuration. Tests beside the existing ones.

**Interfaces:** `keyStore.get(ref)`, `set(ref, value)`, `remove(ref)`, `status()`: `{ kind: 'windows' | 'macos' | 'linux' | 'none', reason? }`. The database keeps only `ref` and the last four characters as today.

Rules:
- Entries are named so a person finds them in the system's window: service "Sir Code", account the name of the connection and its id.
- Values over the limit are split into numbered parts, written before the old ones are removed; a half-written set never replaces a good one.
- The Worker asks the desktop service over the private channel they share, on use, and keeps a value in memory for at most 10 minutes. No tool, page, phone or log can ask for one. The route is not in the list of routes a phone may use.
- Moving: at the first start each key is written, read back and compared; only then is the column emptied, and afterwards the database file and its write-ahead log are cleaned so the old text is not left on the disk. A stop in between loses nothing and goes on at the next start. A line in Settings says where the keys are now.
- `keyutils` counts as no store. Without a store, or while it is locked or refused, the app says so with the reason. Existing keys stay usable and stay where they are; nothing is moved into a store that forgets.
- Removing a connection, signing out and deleting an account's data remove the entries. A new sign-in token replaces the old one.
- The browser version without the desktop app keeps the keys as today and says so. The shared cloud service is not touched: it has its own encryption.
- Deleting the app's data folder does not delete the entries: Settings gets "Remove all keys", and the uninstaller of the later plan asks about them.
- The text in Settings is honest: the store protects from other people, copied files and backups; a program that runs as the same person can still ask the system for a key on Windows and Linux. The checks of Task 1 stay, and commands that ask these stores for entries of "Sir Code" (`cmdkey`, `CredRead`, `security find-generic-password`, `secret-tool`) ask first in Auto.

- [ ] Write failing tests with a stand-in store: move, stop in the middle, value over 2,560 bytes, locked and missing store, `keyutils` refused, removal, renewal of a token by two replies at once, no key left in the database file's bytes, none in logs or answers.
- [ ] Implement; try the real Secret Service here in a session with `gnome-keyring` if it can be installed; put Windows and macOS on the owner's click-list. Run the suite and commit.
