# Sir Code: nowa nazwa, jedna wyszukiwarka, porządki w UI — plan wykonania

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quill staje się Sir Code: bez Freebuffa, na OpenCode Go, z jedną paletą wyszukiwania i z wyczyszczonym UI.

**Architecture:** Logikę, którą da się sprawdzić testem (lista modeli, wybór modelu,
zgoda na narzędzie, zapis przerwanej odpowiedzi, migracja nazw, wyniki wyszukiwania),
wynosimy do małych, czystych modułów z testami w `tests/`. Komponenty React tylko je
wołają. Zmiany czysto wizualne sprawdzamy skryptem robiącym zrzuty ekranu.

**Tech Stack:** React 19, TypeScript, Tailwind 4, Hono Worker + D1 (Miniflare w dev), Electron, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-21-sir-code-ui-polish-design.md`

## Global Constraints

- Nazwa produktu: `Sir Code`. Jedno źródło: `BRAND` w `src/shared/config.ts`.
- Identyfikatory: prefiks `sircode` (zdarzenia `sircode:*`, klucze `sircode.*`, folder `.sircode/`), `user-agent: sir-code/1.0`.
- Wbudowane API: `https://opencode.ai/zen/go/v1`. Nagłówki `user-agent` i `x-opencode-session` zostają.
- Domyślny model: `deepseek-v4.1-flash`. Darmowy model: `{ id: 'subq-savant-1.4-free', name: 'SubQ Savant 1.4 Free', description: 'OpenCode Go, free' }`.
- Słowo „freebuff” nie występuje nigdzie w repo poza historią git.
- Dane użytkownika z nazwą `quill` (localStorage, folder `.quill/`) są migrowane, nigdy kasowane przed skopiowaniem.
- Teksty UI po angielsku, jak dotąd.
- Każde zadanie kończy się zielonym `bun run typecheck` i `bun test tests`.

## Review Focus

1. Zapisany w przeglądarce model, który zniknął z listy (np. `beam-free`): czat ma wziąć dostępny model, a nie wysłać zapytania skazanego na błąd (test w zadaniu 2).
2. Istniejące połączenie dostawcy zapisane w bazie jako `freebuff`: ma się wczytać jako `custom` i nie wywrócić listy dostawców (test w zadaniu 1).
3. Migracja, gdy istnieją już i stary, i nowy klucz albo folder: nowy wygrywa, a starego nie nadpisujemy (testy w zadaniu 5).
4. Przerwana odpowiedź, w której agent zdążył tylko pomyśleć albo wywołać narzędzie, bez tekstu: ma zostać zapisana i pokazana jako „Stopped” (test w zadaniu 3).
5. `http_request` bez pola `method` albo z `method: 'get'` małymi literami liczy się jako odczyt, a `POST` nadal pyta o zgodę (test w zadaniu 4).

---

### Task 1: Usunięcie Freebuffa, OpenCode Go jako wbudowane API, nowa lista modeli

**Files:**
- Modify: `src/shared/config.ts` (MODELS, DEFAULT_MODEL, `ProviderId`, `AI_PROVIDERS`, usunąć `FREEBUFF_API_URL`, dodać `OPENCODE_GO_API_URL`, `normalizeProviderId`)
- Modify: `src/worker/ai.ts` (usunąć `freebuffCapabilities`/`freebuffCache`, domyślny adres z `OPENCODE_GO_API_URL`)
- Modify: `src/worker/routes/providers.ts` (usunąć `verifyFreebuffKey` i 3 wywołania, odczyt `provider` przez `normalizeProviderId`)
- Modify: `README.md`, `.env.example` (opis: OpenCode Go jako wbudowane API, bez Freebuffa)
- Test: `tests/config.test.ts`

**Interfaces:**
- Produces: `OPENCODE_GO_API_URL = 'https://opencode.ai/zen/go/v1'`; `normalizeProviderId(value: unknown): ProviderId` (nieznane, w tym `'freebuff'`, dają `'custom'`); `ProviderId` bez `'freebuff'`; `MODELS` = `[deepseek-v4.1-flash, subq-savant-1.4-free, glm-5.3, glm-5.3-flash]` w tej kolejności; `DEFAULT_MODEL = 'deepseek-v4.1-flash'`.

- [ ] **Step 1: Write the failing test** `tests/config.test.ts`:
  - `MODELS.map(m => m.id)` równa się `['deepseek-v4.1-flash', 'subq-savant-1.4-free', 'glm-5.3', 'glm-5.3-flash']`
  - `DEFAULT_MODEL === 'deepseek-v4.1-flash'`
  - `OPENCODE_GO_API_URL === 'https://opencode.ai/zen/go/v1'`
  - `AI_PROVIDERS.some(p => p.id === ('freebuff' as never))` jest `false`
  - `normalizeProviderId('freebuff') === 'custom'`, `normalizeProviderId('openrouter') === 'openrouter'`, `normalizeProviderId(42) === 'custom'`
- [ ] **Step 2:** `bun test tests/config.test.ts`. Oczekiwane: FAIL (brak eksportów, stara lista).
- [ ] **Step 3:** Zmiany w `config.ts` jak w Interfaces. Opis `subq-savant-1.4-free`: `'OpenCode Go, free'`.
- [ ] **Step 4:** `ai.ts`: `apiBase`/`builtinTarget` używają `env.OPENAI_BASE_URL || OPENCODE_GO_API_URL`. `capabilitiesFor` dla `compatible` od razu zwraca `connectedCapabilities()`. Usunąć `freebuffCache`, `freebuffCapabilities` i komentarz o Freebuffie.
- [ ] **Step 5:** `providers.ts`: usunąć `verifyFreebuffKey` i jego 3 wywołania (linie ~154, ~180, ~223, łącznie z komunikatem błędu ~182). Każde miejsce czytające kolumnę `provider` przepuszcza ją przez `normalizeProviderId`.
- [ ] **Step 6:** README i `.env.example`: wbudowane API to OpenCode Go. Klucz Go w `OPENAI_API_KEY`, a `OPENAI_BASE_URL` opcjonalnie wskazuje na inny endpoint zgodny z OpenAI.
- [ ] **Step 7:** `grep -rni freebuff --exclude-dir=node_modules --exclude-dir=.git .` Oczekiwane: tylko pliki w `docs/superpowers/` (spec i plan opisują usunięcie).
- [ ] **Step 8:** `bun test tests && bun run typecheck`. Oczekiwane: PASS.
- [ ] **Step 9: Commit** `Remove Freebuff; OpenCode Go is the built-in API; SubQ Savant replaces Beam Free`

### Task 2: Czat nie wybiera niedostępnego modelu

**Files:**
- Modify: `src/app/lib/modelGroups.ts` (dodać `pickModel`)
- Modify: `src/app/pages/Chat.tsx:62-66` i miejsce, gdzie przychodzi lista modeli (`useModels`): po załadowaniu listy `newModel = pickModel(newModel, models)`
- Test: `tests/pickModel.test.ts`

**Interfaces:**
- Consumes: `DEFAULT_MODEL` (zadanie 1), `ModelInfo` z `src/shared/types.ts` (`id`, `available`).
- Produces: `pickModel(saved: string | null, models: Pick<ModelInfo, 'id' | 'available'>[]): string`.

- [ ] **Step 1: Write the failing test.** Przypadki:
  - `pickModel('glm-5.3', [{id:'glm-5.3',available:true}])` daje `'glm-5.3'`.
  - `pickModel('beam-free', [{id:'deepseek-v4.1-flash',available:true},{id:'glm-5.3',available:true}])` daje `'deepseek-v4.1-flash'`.
  - `pickModel('glm-5.3', [{id:'glm-5.3',available:false},{id:'subq-savant-1.4-free',available:true}])` daje `'subq-savant-1.4-free'`.
  - `pickModel(null, [{id:'deepseek-v4.1-flash',available:false},{id:'glm-5.3',available:true}])` daje `'glm-5.3'`.
  - `pickModel('x', [])` daje `'x'` (lista jeszcze nie przyszła: nic nie zmieniamy).
  - `pickModel(null, [])` daje `DEFAULT_MODEL`.
- [ ] **Step 2:** `bun test tests/pickModel.test.ts`. Oczekiwane: FAIL.
- [ ] **Step 3:** Implementacja `pickModel`: zapisany, jeśli dostępny; potem `DEFAULT_MODEL`, jeśli dostępny; potem pierwszy dostępny; przy pustej liście zapisany albo `DEFAULT_MODEL`.
- [ ] **Step 4:** Podpięcie w `Chat.tsx`. Gdy wynik różni się od zapisanego, zapisz go pod `MODEL_STORAGE_KEY`.
- [ ] **Step 5:** `bun test tests && bun run typecheck`. Oczekiwane: PASS.
- [ ] **Step 6: Commit** `Fall back to an available model instead of a dead one`

### Task 3: Przerwana odpowiedź nie znika

**Files:**
- Create: `src/worker/replyOutcome.ts`
- Modify: `src/worker/routes/chat.ts` (gałąź `if (gone) return` w `catch` ~1050 i miejsce zamknięcia strumienia przy odejściu klienta; `else await (text ? save(true) : discard())` ~1056)
- Modify: `src/app/components/Message.tsx` (asystent z pustą treścią i bez aktywności pokazuje „Stopped” zamiast niczego)
- Test: `tests/replyOutcome.test.ts`

**Interfaces:**
- Produces: `keepStoppedReply(text: string, steps: readonly { kind: string }[], pendingTools: number): boolean`. Daje `true`, gdy jest tekst, choć jeden krok albo choć jedno narzędzie w toku.

- [ ] **Step 1: Write the failing test.** `keepStoppedReply('', [], 0)` daje `false`; `('', [{kind:'thought'}], 0)` daje `true`; `('', [], 1)` daje `true`; `('Hi', [], 0)` daje `true`; `('   ', [], 0)` daje `false`.
- [ ] **Step 2:** `bun test tests/replyOutcome.test.ts`. Oczekiwane: FAIL.
- [ ] **Step 3:** Implementacja w `replyOutcome.ts`.
- [ ] **Step 4:** W `chat.ts` każde zakończenie bez sukcesu (błąd, odejście klienta, stop) wywołuje `keepStoppedReply(text, steps, tools.size) ? save(true) : discard()`. Gałąź `gone` też zapisuje, zanim zrobi `return`. Wyjątek bez zmian: `replacedIds.length` daje `discard()`.
- [ ] **Step 5:** `Message.tsx`: gdy `role === 'assistant'`, `content` jest pusty, `activity` jest pusta, a `interrupted` ustawione albo wiadomość nie jest w toku, renderuj wiersz `Stopped` z przyciskiem „Continue”, jeśli jest `onContinue`.
- [ ] **Step 6: Weryfikacja ręczna.** Uruchom `bun run dev`, wyślij wiadomość wymagającą zgody na narzędzie i zamknij kartę przed decyzją. Po ponownym otwarciu rozmowy widać kroki i „Stopped”.
- [ ] **Step 7:** `bun test tests && bun run typecheck`. Oczekiwane: PASS.
- [ ] **Step 8: Commit** `Keep stopped replies and show them as Stopped`

### Task 4: GET/HEAD przez `http_request` bez zgody

**Files:**
- Modify: `src/shared/config.ts` (dodać `needsApproval`)
- Modify: `src/worker/routes/chat.ts:923`, `src/worker/subagents.ts:491` (`isDangerousTool(call.name)` zamienić na `needsApproval(call.name, args)`)
- Test: `tests/needsApproval.test.ts`

**Interfaces:**
- Produces: `needsApproval(name: string, input: unknown): boolean`. Dla `http_request` daje `false`, gdy `method` jest brakujące albo (po `toUpperCase()`) równe `GET` lub `HEAD`. Dla każdego innego narzędzia daje `isDangerousTool(name)`.

- [ ] **Step 1: Write the failing test.** `needsApproval('http_request', {url:'https://x'})` daje `false`; `{method:'get'}` daje `false`; `{method:'HEAD'}` daje `false`; `{method:'POST'}` daje `true`; `('http_request', null)` daje `false`; `('run_command', {})` daje `true`; `('read_file', {})` daje `false`.
- [ ] **Step 2:** Run. Oczekiwane: FAIL.
- [ ] **Step 3:** Implementacja i podmiana obu wywołań. Argumenty to sparsowany JSON wywołania, ta sama zmienna, którą przekazujecie do wykonania narzędzia.
- [ ] **Step 4:** `bun test tests && bun run typecheck`. Oczekiwane: PASS.
- [ ] **Step 5: Commit** `Read-only HTTP requests no longer ask for approval`

### Task 5: Zmiana nazwy na Sir Code z migracją danych

**Files:**
- Create: `src/app/lib/legacyMigration.ts`, `electron/legacy.mjs`
- Modify: `src/main.tsx` (wywołać `migrateLegacyStorage(localStorage)` przed renderem), `electron/main.mjs` (wywołać `migrateLegacyDir` dla katalogu roboczego przed startem `agent-service`)
- Modify: wszystkie pliki z „quill” (`grep -rli quill --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.wrangler --exclude-dir=docs .`): `BRAND = 'Sir Code'`; zdarzenia `quill:*` zamienić na `sircode:*`; `window.__quill*` na `window.__sircode*`; klucze `quill.*` i `quill:*` na `sircode.*` i `sircode:*`; `.quill/` na `.sircode/`; `x-quill-desktop` na `x-sircode-desktop`; `QUILL_PYTHON` na `SIRCODE_PYTHON`; `user-agent: quill/1.0` na `sir-code/1.0`; `package.json` `"name": "sir-code"`, `productName: "Sir Code"`; `Start Quill.bat` na `Start Sir Code.bat`, `start-quill.ps1` na `start-sir-code.ps1`; `src/worker/skills/quill.ts` na `sircode.ts`; teksty w UI i w promptach przez `BRAND`, gdzie się da
- Test: `tests/legacyMigration.test.ts`

**Interfaces:**
- Produces: `migrateLegacyStorage(storage: Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>): number`. Każdy klucz `quill.X` lub `quill:X` kopiuje pod `sircode.X` lub `sircode:X`, chyba że nowy już istnieje, a potem usuwa stary. Zwraca liczbę skopiowanych.
- Produces: `migrateLegacyDir(root: string): Promise<'moved' | 'kept' | 'none'>`. Gdy jest `root/.quill`, a nie ma `root/.sircode`, zmienia nazwę folderu (`moved`). Gdy są oba, niczego nie rusza (`kept`). Gdy nie ma starego, zwraca `none`.

- [ ] **Step 1: Write the failing tests.**
  - Fałszywy Storage na `Map`: `{'quill.theme':'dark','quill:queues:v1':'[]','model':'x'}` po migracji ma `sircode.theme`, `sircode:queues:v1`, `model`, nie ma kluczy `quill*`, a wynik to `2`.
  - Gdy jest i `quill.theme='dark'`, i `sircode.theme='light'`: zostaje `light`, `quill.theme` znika, wynik to `0`.
  - `migrateLegacyDir` na `fs.mkdtemp`: tylko `.quill/artifacts/a.html` daje `moved` i plik pod `.sircode/artifacts/a.html`; oba foldery dają `kept` i oba zostają; brak folderów daje `none`.
- [ ] **Step 2:** Run. Oczekiwane: FAIL.
- [ ] **Step 3:** Implementacja obu funkcji i podpięcie w `main.tsx` oraz `electron/main.mjs`.
- [ ] **Step 4:** Zmiana nazw według listy z Files.
- [ ] **Step 5:** `grep -rni quill --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.wrangler .` Oczekiwane: tylko `legacyMigration.ts`, `legacy.mjs`, ich testy i `docs/`.
- [ ] **Step 6:** `bun test tests && bun run typecheck && bun run build`. Oczekiwane: PASS, build bez błędów.
- [ ] **Step 7: Commit** `Rename Quill to Sir Code, migrating saved settings and folders`

### Task 6: Jedna paleta wyszukiwania

**Files:**
- Create: `src/app/lib/pluginCatalog.ts` (przeniesione `Plugin`, `CONNECTORS`, `SKILLS`, `ITEMS` z `Plugins.tsx`)
- Create: `src/app/lib/searchIndex.ts`
- Create: `src/app/components/SearchPalette.tsx`
- Create: `scripts/screenshots.mjs` (krok 7, używany też w zadaniach 7 i 8)
- Modify: `src/app/pages/Plugins.tsx` (import z `pluginCatalog.ts`), `src/app/pages/Settings.tsx` (wyeksportować listę sekcji jako `SETTINGS_SECTIONS`)
- Modify: `src/app/components/Shell.tsx`: usunąć pole „Search chats”, podpis „Ctrl+Shift+K” i `SearchResults`; „Search” w pasku otwiera paletę; Ctrl+K i Ctrl+Shift+K otwierają paletę; fokus pola wiadomości przenieść na Ctrl+L; zaktualizować listę skrótów w Settings → Shortcuts
- Test: `tests/searchIndex.test.ts`

**Interfaces:**
- Consumes: `useSearchHistory` (`/api/search`, od 2 znaków), `useConversations`, `useProjects`, `useModels`, `desktop()?.artifacts.list()`, `useTurns()` (aktywne rozmowy).
- Produces:
  ```ts
  export type PaletteTab = 'all' | 'chats' | 'artifacts' | 'projects' | 'plugins' | 'models' | 'settings'
  export type PaletteItem = { kind: Exclude<PaletteTab, 'all'> | 'action'; id: string; title: string; subtitle?: string; href: string; updatedAt?: number }
  export type PaletteGroup = { label: string; items: PaletteItem[] }
  export function buildPalette(input: { query: string; tab: PaletteTab; active: PaletteItem[]; recent: PaletteItem[]; actions: PaletteItem[]; sources: PaletteItem[] }): PaletteGroup[]
  export function matchScore(query: string, text: string): number // 0 = brak dopasowania
  ```
  `href` dla ustawień: `/settings?section=<id>`, dla czatu: `/c/<id>` (z `?m=<messageId>` dla trafienia w treści), dla modelu: `/models`, dla pluginu: `/plugins?q=<name>`.

- [ ] **Step 1: Write the failing tests.**
  - Pusty `query` i tab `all` dają grupy `Active`, `Recent`, `Actions` w tej kolejności, z pominięciem pustych.
  - `query: 'gma'` i tab `all` dają grupę `Plugins` z `Gmail`, a grupy są posortowane według najlepszego `matchScore`.
  - Tab `chats` z zapytaniem pokazuje tylko elementy `kind: 'chat'`.
  - `matchScore('gm', 'Gmail')` jest większe od `matchScore('gm', 'Programming')`, a to większe od `0`; `matchScore('zzz', 'Gmail') === 0`; wielkość liter nie ma znaczenia.
  - Zapytanie bez trafień daje `[]`.
- [ ] **Step 2:** Run. Oczekiwane: FAIL.
- [ ] **Step 3:** `searchIndex.ts`. Dopasowanie na początku słowa wygrywa nad dopasowaniem w środku, a to nad podciągiem liter.
- [ ] **Step 4:** `SearchPalette.tsx`:
  - Modal około 640 px pod górną krawędzią, na ekranach `max-md` na całą wysokość.
  - Pole „Search” i zakładki `All · Chats · Artifacts · Projects · Plugins · Models · Settings`.
  - Grupy z `buildPalette`; trafienia w treści wiadomości z `/api/search` jako elementy `chat` z `subtitle` = fragment.
  - Klawiatura: ↑↓, Enter (nawigacja i zamknięcie), ←→ zmiana zakładki, Esc.
  - Stopka: `Close Esc · Change type ← → · Open ↵`.
  - Wygląd na tokenach z `src/styles.css`, jak `ViewportMenu`/`ui.tsx`.
  - Grupa Artifacts tylko gdy `desktop()?.artifacts` istnieje.
- [ ] **Step 5:** Zmiany w `Shell.tsx`, `Plugins.tsx`, `Settings.tsx` według Files. Settings otwiera sekcję z `?section=`, a to już działa przez `useSearchParams`, więc tylko sprawdź.
- [ ] **Step 6:** `bun test tests && bun run typecheck`. Oczekiwane: PASS.
- [ ] **Step 7: Weryfikacja zrzutami.** Napisz `scripts/screenshots.mjs` (Playwright: ekrany `/`, `/c/<id>`, `/artifacts`, `/plugins`, `/models`, `/settings` i otwarta paleta przez Ctrl+K; motywy dark i light; rozmiary 1440×900 i 420×860; katalog wyjściowy z `argv[2]`; bez nowej zależności w `package.json`, używa globalnego `playwright`). Sprawdź: paleta pusta, z zapytaniem `gma` i z zapytaniem pasującym do rozmowy, w obu motywach, przy szerokości 1440 i 420 px. Pasek boczny bez drugiej wyszukiwarki.
- [ ] **Step 8: Commit** `One search palette for chats, artifacts, projects, plugins, models and settings`

### Task 7: Porządki w czacie (nagłówek, rytm, pole wpisywania, karty, toast, karta Working)

**Files:**
- Modify: `src/app/components/Shell.tsx` (nagłówek czatu, przycisk prawego panelu), `src/app/pages/Chat.tsx` (odstępy wiadomości, miejsce planu i zgody), `src/app/components/Composer.tsx` (przycisk wysyłania, podpis zgód, „Steer” i podpowiedź), `src/app/components/ApprovalPicker.tsx` (tooltip/podpis), `src/app/components/ui.tsx` (pozycja toastów), `src/app/components/TodoCard.tsx` (zwijanie do jednej linii), `src/app/components/ToolCallCard.tsx` (karta „Working…” używa `ToolMeta.label`; dodać `http_request: { label: 'Fetch', icon: Globe }`, jeśli brak; długie wartości `truncate`)

Wymagania (spec B1–B5, B10):
- Tytuł rozmowy i przycisk folderu mają tę samą maksymalną szerokość i wcięcie co kolumna wiadomości. Przycisk prawego panelu jest w tym samym nagłówku, bez osobnej kolumny z ramką.
- Odstęp między kolejnymi wiadomościami jest jednakowy (jedna wartość, około 24 px). Pierwsza wiadomość ma margines od nagłówka.
- Przycisk wysyłania ma pełny kolor akcentu, gdy jest co wysłać, a `disabled` tylko wtedy, gdy nie ma.
- Ikona zgód ma `title` i `aria-label` z bieżącym trybem („Ask before risky tools” / „Run tools without asking”).
- Podpowiedź „Enter queues…” i „Steer” są w jednym wierszu, flex z `gap` i bez nakładania przy 420 px.
- Plan nad polem wpisywania jest domyślnie zwinięty do jednego wiersza („Plan 1/3 · bieżący krok”), a kliknięcie go rozwija. Karta zgody ma stałe miejsce tuż nad polem i nie przykrywa wiadomości (lista wiadomości dostaje dolny padding równy ich wysokości).
- Toasty pojawiają się nad polem wpisywania (wyżej niż jego górna krawędź), a nie na nim.
- Karta „Working…” pokazuje `label`, a nie surową nazwę narzędzia. Argument jest jedną linią z wielokropkiem.

- [ ] **Step 1:** Zrzuty „przed” skryptem `scripts/screenshots.mjs` (z zadania 6) do katalogu w scratchpadzie.
- [ ] **Step 2:** Wprowadź zmiany z listy wymagań.
- [ ] **Step 3:** `bun run typecheck && bun test tests`. Oczekiwane: PASS.
- [ ] **Step 4:** Zrzuty „po”. Sprawdź każdy punkt wymagań na zrzutach przy 1440 i 420 px w obu motywach, a do tego jedną prawdziwą rozmowę z narzędziem wymagającym zgody (OpenCode Go).
- [ ] **Step 5: Commit** `Tidy the chat: header, spacing, composer, plan and approval, toasts`

### Task 8: Porządki na pozostałych ekranach i schowanie limitu

**Files:**
- Modify: `src/app/components/ModelPicker.tsx` (B6), `src/app/pages/Plugins.tsx` (B7), `src/app/pages/Artifacts.tsx` (B8), `src/app/pages/Settings.tsx` i `src/app/components/SettingsIntro.tsx` (B9), `src/app/components/Shell.tsx` (C: wiersz konta bez „X of N replies today”)

Wymagania:
- Menu modeli to jedna przewijana lista z nagłówkami dostawców, bez kroku „Choose a provider”. Niedostępne modele są wyszarzone z powodem, na dole są linki „All models” i „Manage providers”. Menu zamyka się po wyborze i po wysłaniu wiadomości, a otwiera nad polem wpisywania bez zachodzenia na jego ramkę.
- Plugins: karty w siatce mają równą wysokość (`grid-auto-rows: 1fr` lub odpowiednik), ikona i tytuł w jednej linii na każdej karcie, bez znacznika „CONNECTOR”/„SKILL” na kartach.
- Artifacts: kafelki tworzenia mają pełny kontrast. Bez aplikacji desktopowej (`!desktop()?.artifacts`) kafelków nie ma, a w ich miejscu jest jeden wiersz: „Artifacts are made and opened in the desktop app.”
- Settings: nagłówki sekcji bez ikon w obramowanych kwadratach, a menu sekcji to lista bez obramowanego pudełka, z zaznaczeniem tylko na aktywnej pozycji.
- Wiersz konta w pasku bocznym: awatar, nazwa i ikona ustawień, bez licznika odpowiedzi. Limit działa dalej po stronie serwera.

- [ ] **Step 1:** Zrzuty „przed” (`scripts/screenshots.mjs`).
- [ ] **Step 2:** Zmiany z listy wymagań.
- [ ] **Step 3:** `bun run typecheck && bun test tests`. Oczekiwane: PASS.
- [ ] **Step 4:** Zrzuty „po”. Sprawdź każdy punkt przy 1440 i 420 px w obu motywach.
- [ ] **Step 5: Commit** `Tidy model picker, Plugins, Artifacts and Settings; hide the reply counter`
