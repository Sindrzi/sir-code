# Katalog narzędzi — plan wykonania

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agent dostaje rdzeń narzędzi i spis kategorii, a resztę włącza przez `open_tools` i `search_tools`, zamiast dostawać 133 narzędzia w każdym zapytaniu.

**Architecture:** Czysta logika w nowych modułach workera: `toolCatalog.ts` (rdzeń, kategorie, przypisanie narzędzi), `toolState.ts` (stan włączonych narzędzi rozmowy, stabilna lista `tools`), `toolSearch.ts` (wyszukiwanie), `catalogPrompt.ts` (spis w prompcie i odpowiedzi narzędzi meta). `routes/chat.ts` i `subagents.ts` tylko je wołają i zapisują stan w nowej kolumnie. UI: karty narzędzi meta i przypinanie kategorii w Ustawieniach.

**Tech Stack:** TypeScript, Hono Worker + D1, React 19, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-21-tool-catalog-design.md`

## Global Constraints

- Rdzeń dokładnie: `ask_questions`, `todo_write`, `read_skill`, `list_files`, `find_files`, `read_file`, `read_many`, `write_file`, `edit_file`, `edit_many`, `grep`, `run_command`, `web_search`, `fetch_url`, `attach_file`, `open_tools`, `search_tools`.
- `search_tools` zwraca najwyżej 8 trafień.
- Kategoria z więcej niż 12 narzędziami ma podkategorie.
- Lista `tools` w zapytaniu: rdzeń w kolejności `TOOLS`, potem włączone narzędzia w kolejności włączenia; nigdy przetasowana.
- To, co raz włączone w rozmowie, zostaje (kompaktowanie, edycja, ponowienie niczego nie wyłączają).
- Zgody (`needsApproval`) działają tak samo dla każdego narzędzia, niezależnie od tego, jak zostało włączone.
- Teksty UI i opisy narzędzi po angielsku. Prefiks `sircode`.
- Każde zadanie kończy się zielonym `bun run typecheck` i `bun test tests`.

## Review Focus

1. Model woła narzędzie z katalogu, które nie było włączone: wykonuje się (z tą samą zgodą) i jego kategoria zostaje włączona — test w zadaniu 2.
2. `open_tools` z nieistniejącą nazwą lub literówką (`"browsr"`): błąd z listą poprawnych nazw i najbliższą propozycją, nic się nie włącza — test w zadaniu 4.
3. `search_tools` bez trafień (np. zapytanie po polsku „kliknij”): odpowiedź mówi, że nic nie pasuje, i podaje spis kategorii zamiast pustki — test w zadaniu 3.
4. Stara rozmowa z pustym `tool_state`: zachowuje się jak nowa (rdzeń + przypięte), kolejność spisu ustalana przy pierwszej odpowiedzi — test w zadaniu 2.
5. Narzędzie ryzykowne włączone przez `search_tools` (np. `delete_file`): nadal pyta o zgodę — test w zadaniu 5 (na `needsApproval` z nazwą z katalogu).

---

### Task 1: Katalog — rdzeń, kategorie, przypisanie

**Files:**
- Create: `src/worker/toolCatalog.ts`
- Modify: `src/worker/tools.ts` (eksport `ALL_TOOLS` = obecne `TOOLS`; `TOOLS` zostaje aliasem do czasu zadania 5)
- Test: `tests/toolCatalog.test.ts`

**Interfaces:**
- Produces:
  - `type ToolCategory = { id: string; name: string; description: string; parent?: string; tools: string[]; guide?: string; defaultRank: number }`
  - `CORE_TOOLS: readonly string[]` (lista z Global Constraints)
  - `CATEGORIES: ToolCategory[]` — kategorie główne: `files`, `system`, `browser`, `chrome`, `computer`, `terminal`, `artifacts`, `media`, `memory`, `chats`, `subagents`; podkategorie z id `rodzic/nazwa` (np. `browser/read`, `browser/act`, `browser/debug`)
  - `categoryOf(tool: string): string | null` (najgłębsza kategoria; `null` dla rdzenia i nieznanych)
  - `toolsIn(categoryId: string): string[]` (kategoria z podkategoriami)
  - `isCatalogTool(name: string): boolean`

- [ ] **Step 1: Testy**
  - `every tool is core or in exactly one leaf category` — dla każdego `ALL_TOOLS` nazwa jest w `CORE_TOOLS` albo `categoryOf(n) !== null`, i nie występuje w dwóch kategoriach-liściach.
  - `core is exactly the spec list` — `CORE_TOOLS` równe liście z Global Constraints; wszystkie poza `open_tools`/`search_tools` istnieją w `ALL_TOOLS`.
  - `core schemas stay under 5000 tokens` — `JSON.stringify(rdzeń).length / 3.6 < 5000` (rdzeń bez `open_tools`/`search_tools`, które dochodzą w zadaniu 4).
  - `a category with more than 12 tools has subcategories` — dla każdej głównej kategorii z `toolsIn(id).length > 12` istnieje kategoria z `parent === id`.
  - `toolsIn("browser") includes web_click and preview_reload`; `categoryOf("computer_use_mouse")` zaczyna się od `computer`.
- [ ] **Step 2:** `bun test tests/toolCatalog.test.ts` → FAIL (brak modułu).
- [ ] **Step 3:** Zaimplementuj. Przypisanie jawnymi listami nazw (nie regexami), opisy jednolinijkowe po angielsku. `guide` kategorii = odpowiedni fragment z `toolGuide.ts` (np. `## The browser panel` → `browser`, `# Memory tools` → `memory`); same teksty przenieś w zadaniu 4.
- [ ] **Step 4:** Test → PASS; `bun run typecheck`.
- [ ] **Step 5: Commit** `Tool catalog: core tools and categories`

### Task 2: Stan narzędzi rozmowy

**Files:**
- Create: `src/worker/toolState.ts`
- Test: `tests/toolState.test.ts`

**Interfaces:**
- Consumes: `CORE_TOOLS`, `toolsIn`, `categoryOf`, `isCatalogTool` (zadanie 1)
- Produces:
  - `type ToolState = { open: string[]; tools: string[]; order: string[] }` (`open` — włączone kategorie, `tools` — pojedyncze narzędzia, oba w kolejności włączenia; `order` — zamrożona kolejność kategorii w spisie, puste = jeszcze nie ustalona)
  - `parseToolState(raw: unknown): ToolState` (pusty/zepsuty JSON → `{open:[],tools:[],order:[]}`)
  - `serializeToolState(state: ToolState): string`
  - `openCategories(state: ToolState, ids: string[]): ToolState` (idempotentne; otwarcie rodzica otwiera też jego podkategorie)
  - `enableTools(state: ToolState, names: string[]): ToolState` (pomija rdzeń i już włączone)
  - `afterCall(state: ToolState, name: string): ToolState` (narzędzie z katalogu, które nie było aktywne → otwiera jego kategorię-liść; inne → bez zmian)
  - `activeToolNames(state: ToolState, pinned: string[]): string[]` (rdzeń w kolejności `ALL_TOOLS`, potem przypięte kategorie, potem `open` i `tools` w kolejności włączenia, bez duplikatów)
  - `activeTools(state, pinned, all: ToolDef[], extra: ToolDef[]): ToolDef[]` (`extra` = `open_tools`/`search_tools` z zadania 4, wstawione zaraz po rdzeniu)

- [ ] **Step 1: Testy**
  - `empty or broken state parses as empty` — `parseToolState('')`, `parseToolState('{x')`, `parseToolState(null)`.
  - `old conversation behaves as new` — `activeToolNames(parseToolState(''), [])` równe rdzeniowi bez meta.
  - `order is stable: core first, then enabled in enable order` — otwórz `memory`, potem `browser`; nazwy z `memory` przed nazwami z `browser`; ponowne otwarcie `memory` nic nie zmienia.
  - `opening a parent opens its subcategories` — `openCategories(s, ['browser'])` aktywuje `web_click` i `web_console`.
  - `calling an inactive catalog tool enables its category` — `afterCall(empty, 'web_click')` → `web_click` aktywny; `afterCall(empty, 'read_file')` → bez zmian; `afterCall(empty, 'no_such')` → bez zmian.
  - `pinned categories come before opened ones and are not stored in state`.
- [ ] **Step 2:** FAIL. **Step 3:** implementacja. **Step 4:** PASS + typecheck.
- [ ] **Step 5: Commit** `Tool state: enabled categories, stable tool order`

### Task 3: Wyszukiwanie narzędzi

**Files:**
- Create: `src/shared/match.ts` (przeniesione `matchScore` z `src/app/lib/searchIndex.ts`; `searchIndex.ts` importuje je stąd)
- Create: `src/worker/toolSearch.ts`
- Test: `tests/toolSearch.test.ts` (istniejące `tests/searchIndex.test.ts` musi dalej przechodzić)

**Interfaces:**
- Consumes: `ALL_TOOLS`, `CATEGORIES`, `categoryOf`
- Produces:
  - `matchScore(query: string, text: string): number` w `src/shared/match.ts`
  - `type ToolHit = { name: string; category: string; description: string; score: number }`
  - `searchTools(query: string, limit?: number): ToolHit[]` — punktuje każde słowo zapytania osobno przeciw nazwie (waga 3, `_` jak spacja), nazwie kategorii (2) i pierwszemu zdaniu opisu (1); suma; tylko narzędzia spoza rdzenia; domyślnie i najwyżej 8.

- [ ] **Step 1: Testy**
  - `finds by name words` — `searchTools('click')[0].name === 'web_click'` lub `browser_click` (oba w top 2).
  - `finds by description` — `searchTools('pdf')` zawiera narzędzie z „PDF” w opisie, jeśli takie jest; inaczej `searchTools('screenshot')` zawiera `web_screenshot` i `computer_use_screenshot`.
  - `never more than 8` — `searchTools('a').length <= 8`.
  - `no hits returns empty` — `searchTools('kliknij')` → `[]`.
  - `core tools are not returned` — `searchTools('read file')` nie zawiera `read_file`.
- [ ] **Step 2:** FAIL. **Step 3:** implementacja. **Step 4:** PASS (oba pliki testów) + typecheck.
- [ ] **Step 5: Commit** `search_tools: rank catalog tools by name, category and description`

### Task 4: Spis w prompcie i narzędzia meta

**Files:**
- Create: `src/worker/catalogPrompt.ts`
- Modify: `src/worker/toolGuide.ts` (teksty kategorii przeniesione do `CATEGORIES[].guide`; `toolsGuide` zostawia część ogólną: pliki, skille, planowanie, polecenia, pytania + nowa sekcja „# More tools” o `open_tools`/`search_tools`)
- Test: `tests/catalogPrompt.test.ts`

**Interfaces:**
- Consumes: zadania 1–3
- Produces:
  - `META_TOOLS: ToolDef[]` — `open_tools` (`{ categories: string[] }`) i `search_tools` (`{ query: string }`), opisy po angielsku, mówiące, że narzędzia działają od następnego kroku.
  - `rankCategories(counts: Record<string, number>): string[]` — główne kategorie malejąco po sumie użyć ich narzędzi, remis i brak danych → `defaultRank`.
  - `catalogPrompt(order: string[], opts: { hidden?: string[] }): string` — pierwsze 5 kategorii z `order`: `- id — opis (N tools) · common: a, b, c`; reszta w jednej linii `More: x, y, z`. `hidden` pomija kategorie (np. `chats` u pomocnika).
  - `openToolsResult(ids: string[], ctx: { unavailable: (id: string) => string | null }): { output?: string; error?: string; open: string[] }` — dla poprawnych id: lista narzędzi z jednolinijkowymi opisami i `guide` kategorii; dla niepoprawnych: `error` z listą poprawnych id i najbliższą nazwą (odległość edycyjna); dla niedostępnych: powód w `output`, bez dodania do `open`.
  - `searchToolsResult(query: string): { output: string; tools: string[] }` — trafienia z kategorią i opisem; bez trafień: „No tool matches …” + `catalogPrompt` jako podpowiedź.

- [ ] **Step 1: Testy**
  - `prompt lists five categories and folds the rest` — `catalogPrompt(rankCategories({}), {})` ma 5 linii `- ` i jedną `More:`.
  - `usage moves a category up` — `rankCategories({ web_click: 9 })[0] === 'browser'`.
  - `hidden categories are left out` — `catalogPrompt(order, { hidden: ['chats'] })` nie zawiera `chats`.
  - `unknown category suggests the closest` — `openToolsResult(['browsr'], …).error` zawiera `browser`; `open` puste.
  - `unavailable category says why and enables nothing`.
  - `opening returns tools and the category guide` — `openToolsResult(['browser'])` zawiera `web_click` i nagłówek przewodnika przeglądarki.
  - `no search hits shows the catalog`.
  - `core guide shrank` — `toolsGuide().length` mniejsze niż przed zmianą o co najmniej połowę (porównaj ze stałą zapisaną w teście).
- [ ] **Step 2:** FAIL. **Step 3:** implementacja. **Step 4:** PASS + typecheck.
- [ ] **Step 5: Commit** `Tool catalog prompt, open_tools and search_tools`

### Task 5: Podłączenie w czacie

**Files:**
- Modify: `src/worker/db.ts` (`ALTER TABLE conversations ADD COLUMN tool_state TEXT NOT NULL DEFAULT ''`; `ALTER TABLE user_settings ADD COLUMN pinned_tools TEXT NOT NULL DEFAULT '[]'`)
- Modify: `src/worker/routes/chat.ts`, `src/worker/prompt.ts`, `src/worker/tools.ts`
- Test: `tests/toolState.test.ts` (dopisane), `tests/needsApproval.test.ts` (dopisane)

**Interfaces:**
- Consumes: zadania 1–4
- Produces: `toolUsageCounts(db, owner): Promise<Record<string, number>>` w `src/worker/toolState.ts` (z `tools` w meta ostatnich 300 odpowiedzi asystenta użytkownika); `ChatPromptInput.catalog: string`.

Wymagania:
- Przy odpowiedzi: wczytaj `tool_state`; gdy `order` puste → `rankCategories(await toolUsageCounts(...))` i zapisz. Prompt dostaje `catalogPrompt(order, {})`.
- Każda runda: `tools: activeTools(state, pinned, ALL_TOOLS, META_TOOLS)` zamiast `TOOLS`.
- `open_tools` i `search_tools` obsługiwane w dispatchu obok `todo_write` (nie idą do serwisu desktopowego). `unavailable('chrome')` woła `runTool(…, 'browser_status', {})` i zwraca powód, gdy rozszerzenie nie jest połączone; inne kategorie w czacie → `null`.
- Po każdym wywołaniu: `state = afterCall(state, call.name)`; po meta: `openCategories`/`enableTools`. Zmieniony stan zapisz od razu (`UPDATE conversations SET tool_state = ?`).
- Zgoda liczona jak dziś: `needsApproval(call.name, call.input)` przed wykonaniem, niezależnie od stanu.

- [ ] **Step 1: Testy** — `needsApproval('delete_file', {})` nadal `true` (Review Focus 5, dopisane do istniejącego pliku); `toolUsageCounts` na tablicy wierszy: wyodrębnij czystą `countToolUses(rows: { meta: string }[]): Record<string, number>` i przetestuj (zepsuty JSON pomijany).
- [ ] **Step 2:** FAIL. **Step 3:** implementacja. **Step 4:** PASS + typecheck.
- [ ] **Step 5: Na żywo (OpenCode Go):** nowa rozmowa „Open example.com in the browser panel and tell me its title” → w odpowiedzi widać `open_tools` lub `search_tools`, potem `web_open`; w bazie `tool_state` zawiera `browser`. Druga wiadomość w tej samej rozmowie nie woła już `open_tools`. Zużycie tokenów wejścia pierwszej rundy porównaj z rozmową sprzed zmiany i zapisz w ledgerze.
- [ ] **Step 6: Commit** `Chats load the tool core and expand categories on demand`

### Task 6: Pomocnicy

**Files:**
- Modify: `src/worker/subagents.ts`, `src/worker/tools.ts` (pole `tools` w `spawn_subagent`), `src/worker/prompt.ts`
- Test: `tests/toolState.test.ts` (dopisane)

**Interfaces:**
- Consumes: zadania 1–5
- Produces: `subagentToolState(requested: unknown): ToolState` — z listy id kategorii od rodzica, tylko poprawne id, `order` od rodzica.

Wymagania:
- `spawn_subagent` dostaje opcjonalne `tools: string[]` („Tool categories the helper starts with, e.g. ["browser"]”). Pomocnik startuje z rdzeniem, przypiętymi i tymi kategoriami; swój stan trzyma we własnej rozmowie (ta sama kolumna, jeśli pomocnik jest wierszem `conversations`; inaczej w meta pomocnika — sprawdź schemat i zapisz Ruling).
- Prompt pomocnika: `catalogPrompt(order, { hidden: ['chats', 'subagents' gdy nie może zagnieżdżać] })`.
- `open_tools` u pomocnika dla `chats` → niedostępne z powodem „Helpers cannot manage chats.”

- [ ] **Step 1: Testy** — `subagentToolState(['browser','nope'])` otwiera tylko `browser`; `subagentToolState('x')` → pusty.
- [ ] **Step 2–4:** FAIL → implementacja → PASS + typecheck.
- [ ] **Step 5: Na żywo:** poproś agenta o pomocnika z zadaniem w przeglądarce; pomocnik używa `web_*` bez błędu.
- [ ] **Step 6: Commit** `Helpers start from the tool core and expand on their own`

### Task 7: UI — karty i przypinanie

**Files:**
- Modify: `src/app/components/ToolCallCard.tsx` (`TOOL_META`: `open_tools: { label: 'Open tools', icon: Layers }`, `search_tools: { label: 'Find tools', icon: Search }`; `summarize`: „Browser, Memory” / „"pdf" · 5 found”)
- Modify: `src/worker/routes/account.ts` (ustawienie `pinnedTools: string[]`, walidowane względem `CATEGORIES`), `src/worker/routes/` (GET `/api/tool-catalog`: `{ id, name, description, count, parent }[]`)
- Modify: `src/app/pages/Settings.tsx` (sekcja w zakładce General: „Always-on tools” — lista głównych kategorii z przełącznikiem, opis „Pinned categories are in every chat from the first message; the rest open when the agent needs them.”)
- Test: `tests/catalogPrompt.test.ts` (dopisane: `normalizePinned(['browser','x','browser'])` → `['browser']`)

- [ ] **Step 1:** test → FAIL. **Step 2:** implementacja. **Step 3:** PASS + typecheck + `bun run build`.
- [ ] **Step 4:** Zrzuty (`scripts/screenshots.mjs`) Ustawień i rozmowy z Task 5 przy 1440 i 420 px w obu motywach; karta pokazuje „Open tools · Browser”.
- [ ] **Step 5: Commit** `Show tool catalog calls; pin categories in Settings`

## Po ostatnim zadaniu

- `rg -n "TOOLS\b" src/worker` — nic poza `ALL_TOOLS` i miejscami celowo używającymi pełnej listy (katalog, wyszukiwanie, testy).
- `bun run typecheck && bun test tests && bun run build` → wszystko zielone.
