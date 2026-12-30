# Telefon, etap 1: klucz lokalny i transport — plan wykonania

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tylko Sir Code może wołać swój serwer i usługę plików, a wszystkie zapytania ekranów przechodzą przez jedno wymienne miejsce.

**Architecture:** Losowy klucz leży w pliku w katalogu domowym. Czytają go serwer deweloperski (przekazuje Workerowi jako zmienną) i proces Electrona (dokleja nagłówek do zapytań własnego okna). Ekrany wołają serwer przez interfejs `Transport`; ten etap dodaje tylko wykonanie `local`.

**Tech Stack:** TypeScript, React 19, Hono Worker, Vite z `@cloudflare/vite-plugin`, Electron, Node `crypto`, `bun test`. Bez nowych zależności.

**Spec:** `docs/superpowers/specs/2026-12-22-phone-app-design.md` (kroki 1 i 2 z „Kolejności”)

## Co sprawdzono przed planem

- `GET /api/conversations` bez żadnego dowodu tożsamości zwraca 200. Zmiany wymagają tylko nagłówka `Origin`, który każdy program może wpisać.
- Usługa plików na porcie 4319 uruchamia komendy, a sprawdza tylko stały nagłówek `x-sircode-desktop: 1`. To poważniejsze niż `/api`, dlatego plan obejmuje ją także.
- `/cdn-cgi/local/explorer/api` (dodatek Cloudflare) daje każdemu lokalnemu programowi surowy SQL do bazy z czatami i kluczami dostawców. `X_LOCAL_EXPLORER=false` go wyłącza. Własny middleware Vite nie działa, bo wtyczka odpowiada wcześniej.
- Zmienna dodana przez `cloudflare({ config: () => ({ vars }) })` dociera do Workera. Nie nadpisuje jednak wartości z `.env`.
- Obcy nagłówek `Host` jest już odrzucany na obu portach (403).

## Global Constraints

- Klucz: 32 losowe bajty jako 64 znaki hex, plik `~/.sircode/local-key`, uprawnienia `0600`.
- Nagłówek: `x-sircode-key`, ten sam dla `/api` i usługi plików. Zastępuje `x-sircode-desktop`.
- Klucza nie ma w logach (jedyny wyjątek: link w terminalu `bun run dev`), w ciasteczkach, w `process.env`, w commitach ani w wyniku `bun run build`. Ciasteczko odpada, bo trafiałoby też do innych serwerów na `localhost`.
- Brak klucza w Workerze zamyka `/api`, a nie otwiera.
- Bez klucza odpowiadają tylko `/api/health` i `/api/auth/status`.
- Teksty UI po angielsku. Na komputerze nic innego się nie zmienia.
- Każde zadanie kończy się zielonym `bun run typecheck`, `bun test tests` i `bun run build`.

## Czego to nie daje

Program uruchomiony na tym samym koncie systemowym może przeczytać plik z kluczem. Klucz chroni przed stronami WWW, innymi użytkownikami komputera i programami, które tylko znają port. README ma to mówić wprost.

## Review Focus

1. Serwer już działał przed startem okna: okno i serwer czytają ten sam plik, więc klucz się zgadza — test w zadaniu 2 (dwa wywołania dają ten sam klucz).
2. Dwa procesy tworzą klucz w tej samej chwili: oba kończą z tym samym — test w zadaniu 2.
3. Plik jest pusty albo uszkodzony: powstaje nowy klucz zamiast pustego, który przepuściłby każdego — test w zadaniu 2.
4. Karta przeglądarki bez klucza: czytelny ekran z instrukcją, a nie pusty czat i zapytania w pętli — test w zadaniu 3 i zrzut w zadaniu 4.
5. Obudzenie czatu po pracy w tle wywołuje `/api/chat` od środka, bez klucza, i ma działać dalej — test w zadaniu 3.

---

### Task 1: Transport w ekranach

**Files:**
- Create: `src/shared/transport.ts`, `src/app/lib/transport.ts`
- Modify: `src/app/lib/api.ts`, `src/app/lib/stream.ts`, `src/app/lib/voiceApi.ts`
- Test: `tests/transport.test.ts`

**Interfaces:**
- Produces, `src/shared/transport.ts`:
  ```ts
  export type TransportRequest = { method?: string; headers?: Record<string, string>; body?: string | Blob; signal?: AbortSignal }
  /** path zaczyna się od "/", bez "/api". Strumień to response.body, przerwanie to signal. */
  export type Transport = { kind: 'local' | 'relay' | 'direct'; send(path: string, request?: TransportRequest): Promise<Response> }
  ```
- Produces, `src/app/lib/transport.ts`: `localTransport(): Transport`, `send(path, request?)` przez bieżący transport, `setTransport(next: Transport): void`.

- [ ] **Step 1: Napisz testy**
  - `api, streamChat, streamLive and fetchSpeech go through the transport`: `setTransport` z nagrywającą atrapą; oczekiwane ścieżki `['/me', '/chat', '/chat/live/c1', '/voice/speak']`.
  - `an aborted signal reaches the transport`: `streamChat` z przerwanym sygnałem odrzuca się z `AbortError`.
  - `events split across chunks arrive whole`: atrapa zwraca strumień, który dzieli zdarzenie z literą `ż` w połowie bajtu; `onEvent` dostaje je raz i w całości.
  - `no screen calls the server on its own`: przeszukuje `src/app/**/*.{ts,tsx}`; napis `/api` w wywołaniu `fetch(` występuje tylko w `lib/transport.ts`.
- [ ] **Step 2:** `bun test tests/transport.test.ts` → FAIL, brak modułu `transport`.
- [ ] **Step 3: Zaimplementuj** oba pliki i przełącz cztery wywołania. `localTransport` robi `fetch('/api' + path, { credentials: 'same-origin', ...request })`. `api()` zachowuje swój podpis.
- [ ] **Step 4:** `bun test tests/transport.test.ts` → PASS, potem trzy komendy z Global Constraints.
- [ ] **Step 5:** Commit `Send every request from the screens through one transport`.

### Task 2: Klucz i usługa plików

**Files:**
- Create: `electron/local-key.mjs`, `src/worker/service.ts`
- Modify: `electron/agent-service.mjs` (sprawdzenie nagłówka, `claimAgentService`, ochrona pliku), `electron/main.mjs` (`startService`), `vite.config.ts`, `src/worker/env.ts`, oraz pliki Workera wołające usługę: `voice.ts`, `skills.ts`, `backgroundTasks.ts`, `notify.ts`, `apiTools.ts`, `tools.ts`, `toolSearch.ts`, `projectMemory.ts`, `mentionSources.ts`, `routes/mentions.ts`
- Test: `tests/localKey.test.ts`; poprawki w testach, które startują usługę albo sprawdzają stary nagłówek

**Interfaces:**
- Produces, `electron/local-key.mjs`: `KEY_HEADER = 'x-sircode-key'`, `ensureLocalKey(home = os.homedir()): Promise<string>`, `sameKey(given: unknown, key: string): boolean` (stały czas porównania; `false`, gdy którakolwiek strona nie ma 64 znaków hex).
- Produces, `src/worker/service.ts`: `serviceUrl(env: Env): string` (bez końcowego `/`), `serviceHeaders(env: Env): Record<string, string>`.
- Produces, `Env`: `SIRCODE_LOCAL_KEY?: string`.
- `startAgentService` i `claimAgentService` dostają wymagane pole `key: string`; bez poprawnego klucza rzucają błąd.

- [ ] **Step 1: Napisz testy**
  - `the key is made once and kept`: dwa wywołania w pustym katalogu dają ten sam ciąg `/^[0-9a-f]{64}$/`; poza Windows tryb pliku `0o600`.
  - `two starts at once agree on one key`: `Promise.all` z 10 wywołań daje jedną wartość.
  - `an empty or broken file is replaced`: dla `''` i `'abc'` wynik ma 64 znaki hex, a plik zawiera ten wynik.
  - `sameKey refuses anything but the key`: `undefined`, `''`, skrócony i inny klucz → `false`; `sameKey('', '')` → `false`.
  - `the file service answers only with the key`: bez nagłówka, ze starym `x-sircode-desktop: 1` i z obcym kluczem → 403 na `/tool`, `/speech` i `/yield`; z kluczem `/health` → 200.
  - `file tools cannot open the key`: `read_file` na pliku klucza zwraca błąd także przy pełnym dostępie do komputera.
  - `no worker file builds the service address itself`: `127.0.0.1:4319` i `x-sircode-desktop` nie występują w `src/worker` poza `service.ts`.
- [ ] **Step 2:** `bun test tests/localKey.test.ts` → FAIL, brak `local-key.mjs`.
- [ ] **Step 3: Zaimplementuj klucz.** Zapis do pliku tymczasowego, potem `link` na docelową nazwę; przy `EEXIST` przeczytaj istniejący. Uszkodzony plik zastąp przez `rename`.
- [ ] **Step 4: Przełącz usługę i Workera** na `x-sircode-key`. Trasa `/preview/<token>` i most przeglądarki (`/upgrade`) zostają, bo mają własne sprawdzenia.
- [ ] **Step 5: Podłącz Vite.** `defineConfig(async ({ command }) => …)`: tylko dla `serve` ustaw `process.env.X_LOCAL_EXPLORER = 'false'`, pobierz klucz, przekaż go do `startAgentService` i do `cloudflare({ config: () => ({ vars: { SIRCODE_LOCAL_KEY: key } }) })`. Dla `build` klucza nie czytaj.
- [ ] **Step 6:** `bun test tests/localKey.test.ts` → PASS, trzy komendy, potem `grep -rc "$(cat ~/.sircode/local-key)" dist` → same zera.
- [ ] **Step 7:** Commit `Ask for a key before the file service does anything`.

### Task 3: Klucz dla `/api`, okna i przeglądarki

**Files:**
- Create: `src/app/lib/localKey.ts`, `src/app/pages/Locked.tsx`, `electron/window-key.mjs`
- Modify: `src/worker/auth.ts`, `src/app/lib/transport.ts`, `src/app/App.tsx`, `src/main.tsx`, `electron/main.mjs`, `vite.config.ts`
- Test: `tests/auth.test.ts`, `tests/windowKey.test.ts`, `tests/transport.test.ts`; testy tras dostają `SIRCODE_LOCAL_KEY` i nagłówek

**Interfaces:**
- Consumes: `ensureLocalKey`, `KEY_HEADER`, `Env.SIRCODE_LOCAL_KEY`, `isInternal(headers)` z `wake.ts`.
- Produces, `electron/window-key.mjs`: `keyedHeaders(details: { url: string; initiatorOrigin: string }, headers: Record<string, string>, key: string): Record<string, string>`.
- Produces, `src/app/lib/localKey.ts`: `takeKeyFromAddress(): void`, `localKey(): string`.

- [ ] **Step 1: Napisz testy**
  - `/api refuses a caller without the key`: GET i POST bez klucza → 401 z `{ error: 'locked' }`; z kluczem GET → 200.
  - `a Worker without a key stays closed`: `env = {}` → 503 z `{ error: 'no-key' }`, także gdy nagłówek jest pusty.
  - `the key does not replace the origin check`: dobry klucz i obcy `Origin` przy POST → 403.
  - `a chat woken from inside needs no key`: `wakeRequest('c', 'n')` przechodzi przez `requireUser`; ten sam nagłówek z wymyśloną wartością → 401.
  - `only the app's own page gets the key`: `keyedHeaders` dodaje nagłówek dla `http://localhost:5173/api/me` ze strony `http://localhost:5173`; nie dodaje dla strony `http://127.0.0.1:4319`, dla `http://localhost:5173/favicon.svg` ani dla `http://localhost:5173.evil.example/api/me`.
  - `the key is taken from the address and hidden`: po `#key=<64 hex>` klucz jest w `sessionStorage`, a adres go nie zawiera; zła wartość jest ignorowana.
  - `the local transport sends the key it has`: nagłówek jest, gdy klucz jest, i nie ma go wcale, gdy go brak.
- [ ] **Step 2:** `bun test tests/auth.test.ts tests/windowKey.test.ts tests/transport.test.ts` → FAIL na nowych testach.
- [ ] **Step 3: Zaimplementuj Workera.** Kolejność w `requireUser`: wywołanie wewnętrzne, brak klucza (503), zły klucz (401), pochodzenie (403). Porównanie w stałym czasie.
- [ ] **Step 4: Zaimplementuj okno.** `session.defaultSession.webRequest.onBeforeSendHeaders` z filtrem na adresy aplikacji i `keyedHeaders`. Strona w oknie nie poznaje klucza. Panel przeglądarki ma osobną partycję, więc go nie dostaje.
- [ ] **Step 5: Zaimplementuj przeglądarkę.** `bun run dev` wypisuje `Open Sir Code: http://localhost:5173/#key=…`, ale nie wtedy, gdy `SIRCODE_DESKTOP=1`. `takeKeyFromAddress()` działa przed pierwszym renderem i czyści adres przez `history.replaceState`.
- [ ] **Step 6: Ekran `Locked`** przy `error: 'locked'` z `/me`: tytuł „Sir Code is locked”, tekst „Open the desktop app, or use the link that bun run dev printed in its terminal.” Bez ponawiania zapytań.
- [ ] **Step 7:** Te same testy → PASS, potem trzy komendy z Global Constraints.
- [ ] **Step 8:** Commit `Only Sir Code itself can call its server`.

### Task 4: Próba na żywo i opis

**Files:**
- Modify: `README.md` („Run it”, „Security notes”), `src/worker/skills/sirCode.ts`, `scripts/screenshots.mjs`

- [ ] **Step 1: Uruchom `bun run dev`** i sprawdź: `/api/conversations` bez klucza → 401, z kluczem → 200; `/tool` na 4319 ze starym nagłówkiem → 403; `/cdn-cgi/local/explorer/api` nie zwraca 200, a następne zapytanie do `/api` działa po najwyżej sekundzie.
- [ ] **Step 2: Playwright.** Link z kluczem otwiera czat, wiadomość dostaje strumieniowaną odpowiedź, narzędzie `read_file` i Stop działają, dyktowanie się otwiera. Bez klucza widać `Locked`. Zrzuty jasny i ciemny.
- [ ] **Step 3: Electron** pod `xvfb-run`, jeśli wystartuje w kontenerze: okno otwiera czaty bez linku. Jeśli nie wystartuje, zapisz to w PR jako niesprawdzone.
- [ ] **Step 4: Opisz** w README link z terminala, plik klucza i jego granice (sekcja „Czego to nie daje”).
- [ ] **Step 5:** Trzy komendy, commit `Describe the local key`, push, aktualizacja PR.

---

## Następne etapy (osobne plany, po tym)

| Etap | Co powstanie | Czego potrzeba od właściciela |
|---|---|---|
| 2 | Brama na komputerze, parowanie kodem QR, szyfrowanie, pośrednik; identyfikator wiadomości, żeby ponowienie nie wysłało jej dwa razy | konto Cloudflare |
| 3 | Aplikacja Android, układ na mały ekran | telefon do prób |
| 4 | Powiadomienia push | darmowy projekt Firebase |
| 5 | iPhone | konto Apple Developer i Mac albo budowanie w chmurze |
| 6 | Wynajęta maszyna: najpierw osobny projekt | decyzja o dostawcy i limicie kosztów |

Każdy dostanie plan po zakończeniu poprzedniego, bo opiera się na jego gotowych nazwach i wynikach prób.
