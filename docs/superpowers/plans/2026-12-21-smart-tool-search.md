# Smart tool search — plan wykonania

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `search_tools` znajduje narzędzia po opisie zadania, słowach kluczowych i zgadywanych nazwach, z pomocą małego modelu embeddingów i z wyszukiwaniem słownym jako zapasem.

**Architecture:** Słowa kluczowe w `src/worker/toolKeywords.ts`. Ranking słowny w `toolSearch.ts` (czysty). Usługa desktopowa dostaje trasę `POST /embed-rank`, która w module `electron/embeddings.mjs` liczy podobieństwo zapytania do tekstów narzędzi modelem `Xenova/all-MiniLM-L6-v2`. Worker łączy oba wyniki w `toolSearch.ts`; wywołanie modelu ma limit 400 ms i wtedy zostaje sam wynik słowny.

**Tech Stack:** TypeScript, Hono Worker + D1, Node (usługa desktopowa), `@huggingface/transformers`, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-21-smart-tool-search-design.md`

## Global Constraints

- Model: `Xenova/all-MiniLM-L6-v2`, wersja skwantyzowana; pliki w `<workspace>/.sircode/models/embeddings`.
- Limit czasu modelu: 400 ms. Każda porażka modelu → wynik słowny, bez błędu dla agenta.
- `search_tools`: pola `query`, `keywords: string[]`, `names: string[]`, `limit` (1–20, domyślnie 8); co najmniej jedno z trzech pierwszych.
- Każde narzędzie katalogu ma 3–8 angielskich słów kluczowych; słowa kluczowe ważą jak nazwa (×3).
- Ustawienie „Smart tool search”, domyślnie włączone.
- Teksty UI i opisy narzędzi po angielsku. Każde zadanie kończy się zielonym `bun run typecheck` i `bun test tests`.
- Zasady z poprzedniego przeglądu zostają: słowa < 3 liter i słowa pospolite pomijane; trafienia słabsze niż 1/3 najlepszego odrzucane; ukryte kategorie pomocnika pomijane.

## Review Focus

1. Pierwsze użycie bez pobranego modelu (albo offline): wynik słowny w czasie zwykłego wyszukiwania, pobieranie idzie w tle — test w zadaniu 4 (fetch, który nie odpowiada).
2. Model odpowiada po 2 s (słaby PC, pierwsze ładowanie): agent dostaje wynik słowny po ~400 ms — test w zadaniu 4.
3. Samo `names: ["page_capture"]` bez `query`: zwraca narzędzia zrzutu strony — test w zadaniu 2.
4. Zapytanie nie po angielsku („kliknij”): brak trafień i spis kategorii, bez błędu — istniejący test zostaje zielony.
5. Pomocnik: trafienia semantyczne z kategorii czatów są odrzucane tak samo jak słowne — test w zadaniu 4.

---

### Task 1: Słowa kluczowe

**Files:**
- Create: `src/worker/toolKeywords.ts`
- Modify: `src/worker/toolSearch.ts` (`ENTRIES` dostaje `keywords: string`, punktowane jak `words`)
- Test: `tests/toolSearch.test.ts`

**Interfaces:**
- Produces: `TOOL_KEYWORDS: Record<string, string[]>`

- [ ] **Step 1: Testy**
  - `every catalog tool has 3 to 8 English keywords`: dla każdej nazwy z `CATEGORIES.flatMap(c => c.tools)` — `TOOL_KEYWORDS[name]` istnieje, długość 3–8, każde słowo pasuje do `/^[a-z0-9 \-]+$/`.
  - `keywords find tools their names miss`: `names('take a picture of the page').slice(0, 3)` zawiera `web_screenshot`; `names('capture screen')` zawiera `computer_use_screenshot`.
- [ ] **Step 2:** uruchom → FAIL (brak modułu).
- [ ] **Step 3:** wypełnij `TOOL_KEYWORDS` dla wszystkich narzędzi katalogu (synonimy czasowników i rzeczowników, np. `web_screenshot`: `screenshot, capture, picture, image of page, snapshot`). Punktacja: `wordScore(word, entry.keywords) * 3`.
- [ ] **Step 4:** PASS + typecheck.
- [ ] **Step 5: Commit** `Tools carry keywords for search`

### Task 2: Wejście search_tools: opis, słowa, nazwy, limit

**Files:**
- Modify: `src/worker/toolSearch.ts`, `src/worker/catalogPrompt.ts` (schemat i `searchToolsResult`), `src/worker/routes/chat.ts`, `src/worker/subagents.ts`
- Test: `tests/toolSearch.test.ts`, `tests/catalogPrompt.test.ts`

**Interfaces:**
- Produces: `type ToolQuery = { query: string; keywords: string[]; names: string[]; limit: number }`; `parseToolQuery(input: unknown): ToolQuery | { error: string }`; `searchTools(q: ToolQuery | string, limit?: number): ToolHit[]` (tekst = stare zachowanie); `searchToolsResult(input: unknown, order: string[], opts?: { hidden?: string[]; semantic?: Map<string, number> | null })`.

- [ ] **Step 1: Testy**
  - `names alone find the tool`: `searchTools({ query: '', keywords: [], names: ['page_capture'], limit: 8 })` zawiera `web_screenshot`.
  - `keywords and query combine`: `{ query: 'open a website', keywords: ['navigate'], names: [], limit: 8 }` → pierwsze trafienie w kategorii `browser`.
  - `limit is clamped`: `parseToolQuery({ query: 'file', limit: 50 }).limit === 20`; `limit: 0` → 1; brak → 8.
  - `empty input is an error`: `parseToolQuery({})` → `{ error }` z tekstem zawierającym `query, keywords or names`.
  - `searchToolsResult` z `limit: 3` zwraca najwyżej 3 linie trafień.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** `names` rozbijane na słowa po `_`, `-`, spacji i dopasowywane tylko do `entry.words` i `entry.keywords`; `keywords` liczone jak słowa zapytania z wagą ×2. Schemat `search_tools` w `META_TOOLS` — opis dokładnie:
  `Finds tools across every category and makes them callable from your next step. Write in English. Describe the task ("query": "take a screenshot of the page"), give keywords ("keywords": ["screenshot", "capture"]), guess tool names ("names": ["page_capture", "screenshot_capture"]), or combine them. "limit" sets how many tools come back (default 8, at most 20).`
  `required: []`. Obie pętle (czat, pomocnik) przekazują całe `call.input`.
- [ ] **Step 4:** PASS + typecheck.
- [ ] **Step 5: Commit** `search_tools takes a description, keywords, guessed names and a limit`

### Task 3: Model w usłudze desktopowej

**Files:**
- Create: `electron/embeddings.mjs`
- Modify: `electron/agent-service.mjs` (trasa `POST /embed-rank` obok `/binary`, za tym samym nagłówkiem `x-sircode-desktop`; rozgrzanie przy starcie), `package.json` (`@huggingface/transformers`)
- Test: `tests/embeddings.test.ts`

**Interfaces:**
- Produces: `createRanker({ embed, cacheDir }): { rank(query: string, docs: { id: string; text: string }[]): Promise<{ id: string; score: number }[]>; ready(): boolean; warm(): Promise<void> }`. `embed(texts: string[]) => Promise<number[][]>` (znormalizowane wektory) — w produkcji z `pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'q8', cache_dir })`, `pooling: 'mean', normalize: true`. Trasa: wejście `{ query, docs }`, wyjście `{ scores: { id, score }[] }` albo `503 { error: 'loading' }`, gdy model nie jest gotowy (wtedy zaczyna ładowanie w tle).

- [ ] **Step 1: Testy** (z udawanym `embed`)
  - `ranks by cosine similarity`: docs `a` ⟂ zapytania, `b` równoległe → `b` pierwsze, wynik `b` ≈ 1.
  - `doc vectors are computed once per text`: dwa wywołania `rank` z tymi samymi docs → `embed` wołane z tekstami docs tylko raz (zapytania liczone za każdym razem).
  - `not ready until warm resolves`: `ready()` false przed `warm()`, true po.
- [ ] **Step 2:** FAIL. **Step 3:** implementacja; ładowanie pakietu przez dynamiczny `import()`, jak `tesseract.js`. Przy starcie usługi `warm()` tylko, gdy katalog modelu już istnieje.
- [ ] **Step 4:** PASS. **Step 5: Na żywo:** w usłudze uruchomionej lokalnie dwa wywołania `/embed-rank` ze 133 tekstami narzędzi; zapisz w ledgerze czas pierwszego (z pobraniem) i drugiego wywołania. Oczekiwane: drugie < 100 ms.
- [ ] **Step 6: Commit** `The desktop service ranks tools with a small embedding model`

### Task 4: Wynik mieszany z limitem czasu

**Files:**
- Modify: `src/worker/toolSearch.ts`, `src/worker/catalogPrompt.ts`, `src/worker/routes/chat.ts`, `src/worker/subagents.ts`
- Test: `tests/toolSearch.test.ts`

**Interfaces:**
- Consumes: trasa z zadania 3.
- Produces: `semanticScores(env: Env, q: ToolQuery, opts?: { timeoutMs?: number; fetcher?: typeof fetch }): Promise<Map<string, number> | null>` (null przy każdej porażce i po `timeoutMs`, domyślnie 400); `searchTools(q, limit, semantic?: Map<string, number> | null)`.

- [ ] **Step 1: Testy**
  - `semantic scores lift a tool the words miss`: mapa `{ web_screenshot: 0.8 }` dla zapytania `'grab what the page looks like'` → `web_screenshot` w wynikach.
  - `weak semantic scores are ignored`: wynik < 0.35 nic nie dodaje.
  - `a slow model falls back to words`: `fetcher` czekający 2 s → `semanticScores` zwraca `null` w < 600 ms.
  - `an unreachable model falls back to words`: `fetcher` rzucający błąd i odpowiedź 503 → `null`.
  - `hidden categories stay hidden with semantic hits`: `searchToolsResult(..., { hidden: ['chats'], semantic: new Map([['update_chat', 0.9]]) })` nie zawiera `update_chat`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Łączenie: `score = wordScore + (s >= 0.35 ? s * 20 : 0)`, potem obecny próg 1/3 najlepszego i `limit`. Tekst narzędzia dla modelu: `nazwa ze spacjami + słowa kluczowe + pierwsze zdanie opisu`. Czat i pomocnik wołają `semanticScores` tylko, gdy ustawienie jest włączone (zadanie 5; do tego czasu zawsze).
- [ ] **Step 4:** PASS + typecheck. **Step 5: Na żywo:** w czacie przez OpenCode Go poproś o „take a picture of what the page looks like”; `search_tools` zwraca `web_screenshot`. Zapisz czas wywołania.
- [ ] **Step 6: Commit** `Tool search mixes words with meaning and falls back on time`

### Task 5: Ustawienie „Smart tool search”

**Files:**
- Modify: `src/worker/db.ts` (`ALTER TABLE user_settings ADD COLUMN smart_tool_search INTEGER NOT NULL DEFAULT 1`), `src/worker/routes/account.ts` (`smartToolSearch: boolean` w GET/PUT `/settings`), `src/app/lib/api.ts`, `src/app/components/AlwaysOnTools.tsx` (przełącznik nad listą kategorii), `src/worker/routes/chat.ts`, `src/worker/subagents.ts`
- Test: `tests/toolSearch.test.ts` (dopisane)

- [ ] **Step 1: Test** `smart search off never calls the model`: funkcja `toolSearchSemantic(env, q, enabled: false, fetcher)` nie woła `fetcher` i zwraca `null`.
- [ ] **Step 2–4:** FAIL → implementacja → PASS + typecheck + `bun run build`. Przełącznik: tytuł „Smart tool search”, opis „Finds tools by meaning with a small local model (about 23 MB, downloaded on first use). When it is off or slow, search matches words only.”
- [ ] **Step 5:** zrzut Ustawień przy 1440 i 420 px w obu motywach.
- [ ] **Step 6: Commit** `Smart tool search can be turned off in Settings`

## Po ostatnim zadaniu

- `bun run typecheck && bun test tests && bun run build` → zielone.
- Na żywo: wyłączona usługa desktopowa → `search_tools` dalej odpowiada wynikiem słownym.
