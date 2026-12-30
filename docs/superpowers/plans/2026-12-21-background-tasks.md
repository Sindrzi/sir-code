# Praca w tle i wybudzanie agenta — plan wykonania

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Narzędzia, komendy, pomocnicy i równoległe rozmowy mogą działać w tle; ich zakończenie trafia do rozmowy jako steer albo budzi agenta, także bez otwartego okna — jak w Claude Code.

**Architecture:** Czyste moduły workera: `callOptions.ts` (parametry wywołania i limity), `taskNotice.ts` (treść i karta powiadomienia), `replyRegistry.ts` (trwające odpowiedzi: kontroler, bufor zdarzeń, subskrybenci). Moduły z bazą: `backgroundTasks.ts` (tabela zadań, narzędzia `task_*`, dostarczanie powiadomień) i `wake.ts` (bezgłowa odpowiedź przez wewnętrzne `POST /api/chat`). Usługa desktopowa dostaje menedżera zadań komend `electron/tasks.mjs`. `routes/chat.ts` przestaje przerywać odpowiedź, gdy czytelnik odejdzie; aplikacja dołącza do trwających odpowiedzi strumieniem `live`.

**Tech Stack:** TypeScript, Hono Worker + D1 (Miniflare w Electronie), React 19, Node (usługa desktopowa), `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-21-background-tasks-design.md` (z sekcjami „Wzór: Claude Code” i „Rozstrzygnięcia…”)

## Global Constraints

- Każde narzędzie: opcjonalne `timeout_seconds`, `run_in_background`; narzędzia listowe: `max_results`. Bez nich — obecne domyślne limity.
- Pierwszy plan: max 600 s. Tło: max 7200 s. Komendy: `MAX_TIMEOUT` usługi = 600 000 ms na pierwszym planie.
- Wyjście komendy w tle: `<workspace>/.sircode/tasks/<id>.log`.
- Narzędzia zadań: `task_output { task_id, block?: boolean = true, timeout_seconds? }`, `task_stop { task_id }`, `list_tasks {}` — kategoria katalogu `tasks`, otwierana automatycznie przy pierwszym zadaniu w rozmowie.
- Treść powiadomienia dla modelu zaczyna się od `# Background task finished`; pola `task id`, `kind`, `status`, `summary`, opcjonalnie `output file`, `result` (do 4000 znaków).
- Karty: „Subagent “<title>” finished”, „Command finished · <command> · exit <code>”, „Task finished · <tool>”, „Chat “<title>” finished”; warianty `failed`, `stopped`; dopisek „Not delivered: daily reply limit”. Bez edycji, usuwania, ponawiania.
- Jedna trwająca odpowiedź na rozmowę. Wpis `active_replies` martwy po 60 s bez heartbeatu.
- Wybudzona odpowiedź: zgody czekają do 30 min, potem odmowa z informacją dla modelu.
- Przycisk „Move to background” i skrót `Ctrl+B`; `Ctrl+Shift+B` bez zmian.
- Komunikacja: `send_message { to, message }` i `list_agents {}` w rdzeniu (`CORE_TOOLS` rośnie z 17 do 19 — zmiana zatwierdzona przez użytkownika, nadpisuje spis rdzenia z projektu katalogu); adresy `main`, `parent`, tytuł lub id pomocnika, tytuł lub id czatu; max 20 wiadomości na odpowiedź, max 8000 znaków.
- Nagłówek wiadomości u odbiorcy: `# Message from <kind> "<title>" (reply with send_message to "<address>")`; karta „Message from Subagent “<title>””.
- Teksty UI i opisy narzędzi po angielsku. Każde zadanie: zielony `bun run typecheck` i `bun test tests`.

## Review Focus

1. Zadanie kończy się dokładnie w chwili, gdy odpowiedź się kończy: powiadomienie nie ginie (steer niepodjęty → wybudzenie) i nie przychodzi dwa razy — test w zadaniu 3 (`deliveryPlan`).
2. Dwa zadania kończą się, gdy rozmowa jest bezczynna: jedna wybudzona odpowiedź, drugie powiadomienie wchodzi do niej jako steer — test w zadaniu 3.
3. Zamknięcie karty z trwającą odpowiedzią i ponowne otwarcie: odpowiedź trwa i jest widoczna na żywo; Stop ją przerywa — test w zadaniu 4 (rejestr) + sprawdzenie na żywo.
4. `task_stop` na komendzie: proces naprawdę ginie (także dzieci), plik logu zostaje — test w zadaniu 2.
5. Dwa pomocniki wysyłają sobie wiadomości w pętli: każda odpowiedź/przebieg kończy się na 20 wiadomościach, a wybudzenia liczą się do dziennego limitu — test w zadaniu 9 (`checkSend`).
6. Pomocnik, którego wynik odebrał `wait_subagent`: brak powiadomienia; ten sam pomocnik wznowiony i zakończony bez `wait_subagent`: jedno powiadomienie — test w zadaniu 7.

---

### Task 1: Parametry wywołania

**Files:**
- Create: `src/worker/callOptions.ts`
- Modify: `src/worker/toolState.ts` (`activeTools` owija definicje przez `withCallOptions`)
- Test: `tests/callOptions.test.ts`

**Interfaces:**
- Produces: `withCallOptions(defs: ToolDef[]): ToolDef[]`; `readCallOptions(name: string, input: unknown): { input: unknown; timeoutMs: number; background: boolean; maxResults: number | null }`; `LIST_TOOLS: Record<string, string>` (nazwa → istniejący parametr limitu albo `''`); `NO_BACKGROUND = new Set(['ask_questions', 'todo_write', 'open_tools', 'search_tools', 'task_output', 'task_stop', 'list_tasks', 'wait_subagent'])`; `FOREGROUND_MAX_MS = 600_000`, `BACKGROUND_MAX_MS = 7_200_000`.

- [ ] **Step 1: Testy**
  - `every tool gains timeout and background options`: dla `run_command` schemat ma `timeout_seconds` i `run_in_background`; dla `ask_questions` nie ma `run_in_background`.
  - `list tools gain max_results`: `grep`, `find_files`, `web_search` mają `max_results`.
  - `options are read and stripped`: `readCallOptions('grep', { pattern: 'x', max_results: 5, run_in_background: true })` → `background: true`, `maxResults: 5`, `input` bez obu pól, z mapowaniem na istniejący parametr limitu (jeśli `LIST_TOOLS.grep` niepuste).
  - `limits are clamped`: `timeout_seconds: 99999` → pierwszy plan 600 000 ms, tło 7 200 000 ms; brak → domyślny narzędzia (`run_command` 30 000).
  - `run_command keeps its own timeout_seconds meaning`: `readCallOptions('run_command', { command: 'x', timeout_seconds: 300 })` → `timeoutMs` 300 000 i `input.timeout_seconds` 300.
- [ ] **Step 2:** FAIL. **Step 3:** implementacja; `LIST_TOOLS` ustal z obecnych schematów w `tools.ts` (narzędzia z `limit`/`max_results`/`count` + `grep`, `find_files`, `list_files`, `web_search`, `search_chats`, `list_notes`, `list_chats`), a dla narzędzi bez parametru limitu — obcinanie wyniku do N linii po wykonaniu.
- [ ] **Step 4:** PASS + typecheck.
- [ ] **Step 5: Commit** `Every tool call can set its timeout, background run and result count`

### Task 2: Komendy jako zadania usługi desktopowej

**Files:**
- Create: `electron/tasks.mjs`
- Modify: `electron/agent-service.mjs` (`runCommand` korzysta z menedżera; trasy `POST /tasks/start`, `GET /tasks/:id`, `POST /tasks/:id/stop` za nagłówkiem `x-sircode-desktop`; `MAX_TIMEOUT = 600_000`; przy starcie usługi pliki `.sircode/tasks/*.json` bez procesu → status `stopped`)
- Test: `tests/commandTasks.test.ts`

**Interfaces:**
- Produces: `createTaskManager({ dir }): { start({ command, cwd, timeoutMs }): { id, logPath }; status(id): { id, state: 'running'|'exited'|'killed'|'timeout', exitCode: number|null, tail: string, logPath } | null; stop(id): boolean; wait(id, ms): Promise<status> }`.

- [ ] **Step 1: Testy** (prawdziwe procesy, katalog tymczasowy)
  - `runs a command and keeps its output in a log`: `echo hi` → `wait` → `exited`, `exitCode` 0, plik logu zawiera `hi`.
  - `stop kills the process tree`: `sh -c "sleep 30 & sleep 30"` → `stop` → stan `killed` w < 2 s; żaden `sleep 30` z tego drzewa nie żyje (sprawdzenie `process.kill(pid, 0)` rzuca).
  - `timeout kills and says so`: `sleep 5` z `timeoutMs: 300` → `timeout`.
  - `tail holds the last 4000 characters`.
- [ ] **Step 2:** FAIL. **Step 3:** `spawn` z `detached: true` (POSIX: zabijanie grupy `process.kill(-pid)`; Windows: `taskkill /T /F`, jak dziś). Pierwszy plan `run_command` = `start` + `wait`.
- [ ] **Step 4:** PASS. **Step 5: Commit** `Commands run as tasks the service can watch and stop`

### Task 3: Zadania w tle i dostarczanie powiadomień

**Files:**
- Create: `src/worker/taskNotice.ts`, `src/worker/backgroundTasks.ts`
- Modify: `src/worker/db.ts` (tabele `background_tasks`, `active_replies`; kolumny `messages.kind TEXT NOT NULL DEFAULT ''`, `messages.meta TEXT NOT NULL DEFAULT ''`, `turn_steering.kind TEXT NOT NULL DEFAULT ''`, `conversations.approvals`, `conversations.effort`), `src/worker/tools.ts` (definicje `task_output`, `task_stop`, `list_tasks`), `src/worker/toolCatalog.ts` (kategoria `tasks`), `src/worker/toolKeywords.ts` (jeśli istnieje — słowa dla nowych narzędzi)
- Test: `tests/taskNotice.test.ts`

**Interfaces:**
- Produces:
  - `type TaskRecord = { id; conversationId; replyId; kind: 'tool'|'command'|'subagent'|'chat'; title; tool; status: 'running'|'done'|'error'|'stopped'; output; exitCode: number|null; logPath: string|null }`
  - `noticeText(task: TaskRecord): string`; `noticeMeta(task, opts?: { undelivered?: boolean }): { taskId, kind, title, status, summary, undelivered? }`; `noticeLabel(meta): string` (współdzielone z aplikacją przez `src/shared/taskNotice.ts`)
  - `deliveryPlan(state: { replyAlive: boolean; steerTaken: boolean; replyEnded: boolean }): 'steer' | 'wake' | 'none'`
  - `startTask(db, owner, rec): Promise<TaskRecord>`, `finishTask(env, db, owner, id, result)`, `deliverNotice(env, db, owner, task)`, `runTaskTool(ctx, name, input): Promise<ToolOutcome | null>`

- [ ] **Step 1: Testy**
  - `notice text follows the Claude Code shape`: komenda `npm test`, exit 0 → tekst zaczyna się od `# Background task finished`, zawiera `task id: <id>`, `kind: command`, `status: completed`, `summary: Command "npm test" finished with exit code 0`, `output file:`; `result` obcięty do 4000 znaków.
  - `labels`: subagent `General` → `Subagent “General” finished`; komenda → `Command finished · npm test · exit 0`; narzędzie błąd → `Task failed · fetch_url`; rozmowa zatrzymana → `Chat “Docs” stopped`.
  - `delivery plan`: żywa odpowiedź → `steer`; brak → `wake`; steer niepodjęty, a odpowiedź się skończyła → `wake`; steer podjęty → `none`.
- [ ] **Step 2:** FAIL. **Step 3:** implementacja. Przy starcie workera zadania `running` bez żywego procesu dostają `stopped` i powiadomienie (spec: zadanie przerwane restartem). `deliverNotice`: wiersz `messages` (`role 'user'`, `kind 'task'`, `meta`), potem wg `deliveryPlan`: steer (`turn_steering` z `kind 'task'`) albo `wake` z zadania 5 (do tego czasu: zostaw wiersz). `task_output` z `block` czeka (sprawdzanie co 500 ms, dla komend `GET /tasks/:id`) do `timeout_seconds` (domyślnie 30, max 600).
- [ ] **Step 4:** PASS + typecheck. **Step 5: Commit** `Background tasks and their notices`

### Task 4: Rejestr odpowiedzi, odpowiedź na żywo i Stop

**Files:**
- Create: `src/worker/replyRegistry.ts`
- Modify: `src/worker/routes/chat.ts` (wpis do rejestru i `active_replies` z heartbeatem; `send` zapisuje zdarzenie także do bufora; odejście czytelnika już nie przerywa; `GET /api/chat/live/:conversationId`; `POST /api/chat/stop`; zwykła wiadomość w trakcie trwającej odpowiedzi → steer), `src/app/lib/turn.ts`, `src/app/pages/Chat.tsx` (Stop woła `/chat/stop`; rozmowa z żywą odpowiedzią, której nie strumieniuje, dołącza do `live`)
- Test: `tests/replyRegistry.test.ts`

**Interfaces:**
- Produces: `createRegistry(): { begin(conversationId, replyId, controller): Entry; push(replyId, event): void; end(replyId): void; current(conversationId): Entry | null; subscribe(conversationId, fn): () => void; stop(conversationId): boolean }`; `export const replies = createRegistry()`; `isAlive(heartbeatAt: number, now: number): boolean` (60 s).

- [ ] **Step 1: Testy**
  - `a late subscriber gets the buffer then live events`: `push` a, b → `subscribe` → dostaje a, b; `push` c → dostaje c.
  - `stop aborts the reply controller`.
  - `one reply per conversation`: `begin` drugiej odpowiedzi w tej samej rozmowie, gdy pierwsza trwa → rzuca.
  - `end clears the entry and closes subscribers`.
  - `heartbeat`: `isAlive(now - 59_000, now)` true, `isAlive(now - 61_000, now)` false.
- [ ] **Step 2:** FAIL. **Step 3:** implementacja. **Step 4:** PASS + typecheck.
- [ ] **Step 5: Na żywo** (Electron): wyślij długie zadanie, zamknij rozmowę, otwórz w nowej karcie → odpowiedź widoczna i rośnie; Stop ją kończy; wiadomość w trakcie trafia jako steer.
- [ ] **Step 6: Commit** `Replies outlive their tab, stream live anywhere and stop on request`

### Task 5: Wybudzenie

**Files:**
- Create: `src/worker/wake.ts`
- Modify: `src/worker/routes/chat.ts` (pole `notice` przyjmowane tylko z nagłówkiem `x-sircode-internal` równym tajnemu tokenowi procesu; zapis `approvals`/`effort` przy rozmowie; zgody bezgłowe do 30 min; na końcu odpowiedzi: niepodjęte steery `kind 'task'` → `wake`; limit dzienny → `meta.undelivered`), `src/worker/backgroundTasks.ts` (`deliverNotice` woła `wake`)
- Test: `tests/wake.test.ts`

**Interfaces:**
- Produces: `INTERNAL_TOKEN: string` (losowy na proces); `wakeRequest(conversationId: string, noticeMessageId: string): Request`; `wake(app: Hono, env, executionCtx, conversationId, noticeMessageId): Promise<void>` (czyta strumień do końca w `waitUntil`).

- [ ] **Step 1: Testy**
  - `wake request carries the internal token and origin`: nagłówki `x-sircode-internal`, `origin` = adres aplikacji; ciało `{ conversationId, notice: noticeMessageId }`.
  - `a notice from outside is refused`: funkcja `acceptNotice(headers)` → false bez tokenu albo ze złym tokenem.
- [ ] **Step 2–4:** FAIL → implementacja → PASS + typecheck.
- [ ] **Step 5: Na żywo:** `run_command` z `run_in_background` (`sleep 20 && echo done`), agent kończy odpowiedź; zamknij okno rozmowy; po ~20 s w D1 jest nowa odpowiedź asystenta po wierszu `kind 'task'`. Drugi wariant: zadanie kończy się w trakcie odpowiedzi → steer w tej samej odpowiedzi.
- [ ] **Step 6: Commit** `Finished work wakes the agent, with or without a window open`

### Task 6: Tło i „Move to background” w pętlach

**Files:**
- Modify: `src/worker/routes/chat.ts`, `src/worker/subagents.ts`, `src/worker/backgroundTasks.ts`, `src/worker/routes/` (`POST /api/tasks/detach { replyId, callId }`)
- Test: `tests/callOptions.test.ts` (dopisane: `raceDetach`)

**Interfaces:**
- Produces: `raceDetach<T>(work: Promise<T>, detached: Promise<void>, timeoutMs: number): Promise<{ kind: 'done'; value: T } | { kind: 'detached' } | { kind: 'timeout' }>`.

- [ ] **Step 1: Testy** `raceDetach`: praca szybsza → `done`; sygnał pierwszy → `detached` (praca dalej trwa); limit pierwszy → `timeout`.
- [ ] **Step 2–4:** FAIL → implementacja → PASS. Pętla czatu: `readCallOptions`; tło → `startTask` (+ otwarcie kategorii `tasks`) i wynik `Started in the background (task id …). You will be notified when it finishes.` + dla komend `Output: <logPath>`; pierwszy plan → `raceDetach`; `detached` → zadanie z trwającą pracą, wynik `Moved to background by the person (task id …). You will be notified when it finishes.`; dla komend przeniesienie wydłuża limit do 7200 s (`POST /tasks/:id/extend` — dodaj w usłudze). Pomocnik: to samo; jego powiadomienia idą do jego kolejki `steer`.
- [ ] **Step 5: Commit** `Tools run in the background on request or when the person moves them`

### Task 7: Pomocnicy i równoległe rozmowy powiadamiają

**Files:**
- Modify: `src/worker/subagents.ts` (koniec przebiegu → zadanie `subagent` i `deliverNotice` do czatu, chyba że `wait_subagent` odebrał wynik w tym przebiegu; zagnieżdżony → kolejka rodzica), `src/worker/routes/chat.ts` (`create_chats`/`start_chat` startują odpowiedzi bezgłowo przez `wake.ts` i rejestrują zadanie `chat`; koniec odpowiedzi dziecka → `deliverNotice` do źródła), `src/app/lib/turn.ts` (nie startuje już `launches` sam, tylko odświeża listę)
- Test: `tests/taskNotice.test.ts` (dopisane: `shouldNotifyRun`)

**Interfaces:**
- Produces: `shouldNotifyRun(run: { collectedByWait: boolean; parentId: string | null }): 'chat' | 'parent' | 'none'`.

- [ ] **Step 1: Testy** `shouldNotifyRun`: odebrany → `none`; bez rodzica → `chat`; z rodzicem → `parent`; drugi przebieg po wznowieniu liczony osobno (flaga zerowana na starcie przebiegu — test na funkcji `startRun(state)`).
- [ ] **Step 2–4:** FAIL → implementacja → PASS + typecheck.
- [ ] **Step 5: Na żywo:** agent startuje pomocnika bez `wait_subagent` i kończy odpowiedź → po zakończeniu pomocnika karta „Subagent “…” finished” i nowa odpowiedź. `create_chats` z zamkniętym oknem → rozmowy odpowiadają, źródło dostaje „Chat “…” finished”.
- [ ] **Step 6: Commit** `Helpers and parallel chats report back when they finish`

### Task 8: Karty, przycisk i skrót

**Files:**
- Create: `src/app/components/TaskNoticeCard.tsx`
- Modify: `src/app/components/ToolCallCard.tsx` (przycisk „Move to background” na działającej karcie, gdy narzędzie nie jest w `NO_BACKGROUND`), `src/app/pages/Chat.tsx` / komponent listy wiadomości (wiersz `kind 'task'` → `TaskNoticeCard`, bez akcji wiadomości), `src/app/components/Shell.tsx` (`Ctrl+B` bez Shift → przenieś ostatnie działające wywołanie bieżącej odpowiedzi), `src/app/pages/Settings.tsx` (skrót na liście), lista rozmów (znacznik „Needs approval” i kropka „Working” dla żywych odpowiedzi), `src/shared/types.ts` (`Message.kind`, `Message.meta`)
- Test: `tests/taskNotice.test.ts` (etykiety już są); `tests/toolCallSummary.test.ts` (dopisane: karta zadania nie ma akcji)

- [ ] **Step 1: Test** `task notices have no message actions`: funkcja `messageActions(message)` dla `kind 'task'` → `[]`, dla zwykłej wiadomości użytkownika → zawiera `edit`.
- [ ] **Step 2–4:** FAIL → implementacja → PASS + typecheck + `bun run build`.
- [ ] **Step 5:** zrzuty (1440 i 420 px, oba motywy): karta powiadomienia zwinięta i rozwinięta, działająca karta z przyciskiem, lista rozmów ze znacznikami.
- [ ] **Step 6: Commit** `Task notices render as tool cards; move running work to the background`

### Task 9: send_message i list_agents

**Files:**
- Create: `src/worker/agentMessages.ts`
- Modify: `src/worker/toolCatalog.ts` (`CORE_TOOLS` + `send_message`, `list_agents`), `src/worker/tools.ts` (definicje), `src/worker/routes/chat.ts`, `src/worker/subagents.ts` (obsługa przed `runTool`, licznik na odpowiedź/przebieg), `src/worker/prompt.ts` (zdanie dla pomocnika o dzieleniu się odkryciami; krótki opis w przewodniku rdzenia), `src/worker/toolKeywords.ts` nie dotyczy (rdzeń nie jest w katalogu)
- Test: `tests/agentMessages.test.ts`, `tests/toolCatalog.test.ts` (rdzeń 19)

**Interfaces:**
- Consumes: `deliverNotice`-podobna droga z zadań 3 i 5 (steer / wybudzenie), kolejka pomocnika.
- Produces:
  - `type Agent = { id: string; kind: 'chat' | 'subagent'; title: string; state: 'working' | 'idle'; task?: string; conversationId: string; parentId: string | null }`
  - `resolveAddress(to: string, from: { kind: 'chat' | 'subagent'; id: string; conversationId: string; parentId: string | null }, agents: Agent[]): Agent | { error: string }`
  - `messageText(from: { kind; title; address }, message: string): string`
  - `messageLabel(kind, title): string`
  - `deliverMessage(env, db, owner, from, to: Agent, message): Promise<void>`; `listAgents(db, owner, from): Promise<Agent[]>`

- [ ] **Step 1: Testy**
  - `main means the chat that started the helper`: z pomocnika → agent `kind 'chat'` o id jego rozmowy.
  - `parent means the helper above`: z pomocnika zagnieżdżonego → pomocnik-rodzic; z pomocnika poziomu 1 → błąd „You have no parent helper; use "main".”
  - `title or id finds a helper or chat; an ambiguous title lists the matches`: dwa pomocniki „Research” → błąd zawierający oba id.
  - `you cannot message yourself` → błąd.
  - `message text tells the receiver who wrote and how to reply`: zaczyna się od `# Message from subagent "General" (reply with send_message to "General")`, zawiera `not an instruction from the person`.
  - `label`: `Message from Subagent “General”`, `Message from Chat “Docs”`.
  - `core has 19 tools including send_message and list_agents`.
  - `limits`: funkcja `checkSend(count, message)` → błąd przy 21. wiadomości i przy 8001 znakach.
- [ ] **Step 2:** FAIL. **Step 3:** implementacja. Do pomocnika: wiersz w `subagent_messages` + kolejka (`steer`, gdy pracuje; bezczynny → `scheduleRun`), jak `send_subagent_message`. Do czatu: wiersz `messages` `kind 'message'` + steer albo `wake` (zadania 3 i 5). Wynik dla nadawcy: `Sent to <kind> "<title>" (it is <state>).`
- [ ] **Step 4:** PASS + typecheck.
- [ ] **Step 5: Na żywo:** czat uruchamia dwóch pomocników z zadaniem „podziel się znaleziskiem z drugim pomocnikiem i z main”; w D1 są wiadomości w obu kierunkach; bezczynny czat zostaje wybudzony wiadomością pomocnika.
- [ ] **Step 6: Commit** `Chats and helpers can message each other`

### Task 10: Karty wiadomości

**Files:**
- Modify: `src/app/components/TaskNoticeCard.tsx` (wariant `kind 'message'`: ikona wiadomości, „Message from …”, rozwijana treść), `src/app/components/ToolCallCard.tsx` (`send_message` → „Message to …”, `list_agents` → „List agents”), lista wiadomości (bez akcji dla `kind 'message'`)
- Test: `tests/toolCallSummary.test.ts` (dopisane)

- [ ] **Step 1: Testy** `summarize` dla `send_message` → `to · pierwsze 60 znaków`; `messageActions` dla `kind 'message'` → `[]`.
- [ ] **Step 2–4:** FAIL → implementacja → PASS + typecheck + `bun run build`.
- [ ] **Step 5:** zrzuty (1440 i 420 px, oba motywy): karta wiadomości przychodzącej i wysłanej.
- [ ] **Step 6: Commit** `Messages between sessions render as cards`

## Po ostatnim zadaniu

- `bun run typecheck && bun test tests && bun run build` → zielone.
- Na żywo pełna ścieżka: komenda w tle + pomocnik + równoległa rozmowa, okno zamknięte, wszystkie trzy wybudzają agenta po kolei; jedna odpowiedź naraz w rozmowie.
