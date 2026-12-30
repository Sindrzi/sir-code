# Sir Code (dawniej Quill): nowa nazwa, jedna wyszukiwarka, porządki w UI i poprawki funkcji

## Po co

Quill ma działać jak dopracowany harness agentowy (Claude Code, Codex, opencode)
na modelach DeepSeek przez OpenCode Go. Funkcje są, ale UI miejscami się
nakłada, wygląda nieprofesjonalnie albo pokazuje rzeczy, które nie powinny być
widoczne. Kilka funkcji nie działa jak trzeba.

Właściciel zdecydował: **jedna wyszukiwarka do wszystkiego** (czaty, artefakty
itd.), wzorowana na palecie wyszukiwania z aplikacji Claude. Resztę poprawek
zostawił do mojej oceny. Wszystkie punkty poniżej poza A są więc moimi
decyzjami.

## Cele

- Jedno miejsce do szukania i przechodzenia: paleta zamiast dwóch wyszukiwarek.
- Spokojny, czysty wygląd: równe odstępy, nic się nie nakłada, nic nie
  udaje wyłączonego.
- Działa od razu z kluczem OpenCode Go i DeepSeekiem jako domyślnym modelem.
- Odpowiedź agenta nigdy nie znika z rozmowy.

## Poza zakresem

- Nowe narzędzia, nowi dostawcy, zmiany w logice agenta poza wymienionymi.
- Przebudowa kart narzędzi od zera. Poprawiamy to, co widać na zrzutach.
- Zmiany w Electronie (computer use, przeglądarka w okienku).

## Czego nie wolno zepsuć

- Bezpieczeństwo kluczy (`README.md`, sekcja Security notes).
- Działające skróty klawiszowe poza tymi, które tu zmieniamy.
- `bun run typecheck` i `bun test tests` mają przechodzić.

## Podejścia do wyszukiwarki

1. **Paleta w modalu, Ctrl+K (wybrane).** Jedno okno nad aplikacją, zakładki
   typów, klawiatura do wszystkiego. Tak robią aplikacje Claude, Linear,
   VS Code. Zwalnia miejsce w pasku bocznym.
2. Pole w pasku bocznym rozszerzone na wszystkie typy. Taniej, ale wyniki
   artefaktów, pluginów i ustawień nie mieszczą się w wąskiej kolumnie.
3. Osobna strona „Search”. Wymaga zmiany ekranu, czyli gubi kontekst rozmowy.

## A. Paleta wyszukiwania

**Otwieranie:** pozycja „Search” w pasku bocznym, Ctrl+K oraz dotychczasowe
Ctrl+Shift+K. Ctrl+K dotąd ustawiał kursor w polu wiadomości. Ta funkcja
przechodzi na Ctrl+L.

**Wygląd:** okno na środku u góry, szerokość ok. 640 px, na telefonie cały
ekran. Na górze pole „Search”, pod nim zakładki:
All · Chats · Artifacts · Projects · Plugins · Models · Settings.

**Bez wpisanego tekstu** pokazuje sekcje:
- Active: rozmowy, w których agent właśnie pracuje.
- Recent: ostatnie rozmowy i artefakty.
- Actions: New chat, Open settings, Connect provider.

**Z tekstem (od 1 znaku dla nazw, od 2 dla treści wiadomości)** zwraca wyniki
pogrupowane według typu:
- Chats: tytuł plus fragment pasującej wiadomości (istniejące `/api/search`).
- Artifacts: z `desktop().artifacts.list()`. W przeglądarce tej grupy nie ma.
- Projects, Models: z istniejących zapytań.
- Plugins: z katalogu w `Plugins.tsx`, wyniesionego do osobnego modułu.
- Settings: sekcje ustawień po nazwie.

**Klawiatura:**
- ↑↓ wybiera wynik, Enter go otwiera.
- ←→ zmienia zakładkę.
- Esc zamyka okno.

Stopka podpowiada skróty, jak na wzorze.

**Pasek boczny:** znika pole „Search chats” i podpis „Ctrl+Shift+K”, a lista
rozmów wraca na swoje miejsce.

## B. Poprawki UI

1. **Nagłówek czatu.** Tytuł i przycisk folderu („Whole PC”) trzymają się tej
   samej kolumny co wiadomości. Przycisk prawego panelu trafia do nagłówka,
   bez osobnego pustego paska z ramką.
2. **Rytm rozmowy.** Mniejsze, równe odstępy między wiadomościami, a pierwsza
   wiadomość z marginesem od nagłówka.
3. **Pole wpisywania.**
   - Przycisk wysyłania jest wyraźny, gdy jest co wysłać.
   - Ikona „dłoni” (zgody na narzędzia) dostaje podpis albo tooltip, z którego
     widać, co ustawia.
   - Podpowiedź „Enter queues…” i przycisk „Steer” nie nakładają się na siebie.
4. **Karty nad polem wpisywania.** Plan (todo) i prośba o zgodę nie zasłaniają
   rozmowy. Plan zwija się do jednej linii, a zgoda ma stałe miejsce.
5. **Komunikaty (toast).** Pojawiają się nad polem wpisywania, a nie na nim.
6. **Menu modeli.**
   - Jedna lista pogrupowana według dostawcy, zamiast dwóch kroków „dostawca →
     model”.
   - Zamyka się po wyborze i po wysłaniu wiadomości.
   - Nie zachodzi na krawędź pola wpisywania.
7. **Plugins.** Karty mają równą wysokość, a ikony stoją w jednej linii. Napis
   „CONNECTOR” znika z każdej karty, bo rodzaj mówią już zakładki.
8. **Artifacts.** Kafelki „Page / Presentation / Document” nie wyglądają na
   wyłączone. W przeglądarce, gdzie nie działają, zamiast nich jest jedno
   wyjaśnienie.
9. **Settings.** Nagłówki sekcji bez ikon w ramkach i lżejsze menu po lewej.
10. **Karta „Working…”.** Pokazuje ludzką nazwę narzędzia (np. „Fetch”), a nie
    `http_request`. Długie adresy obcinają się wielokropkiem.

## C. Rzeczy do schowania

- Podpis „X of 50 replies today” pod nazwą użytkownika. W lokalnej aplikacji z
  własnym kluczem nie ma sensu. Limit zostaje w kodzie, nie jest pokazywany.
- Model „Beam Free” na liście, bo nie istnieje w OpenCode Go (zastępuje go
  SubQ Savant 1.4 Free, punkt E).

## D. Poprawki funkcji

1. **OpenCode Go jako domyślne API.** Wbudowane API wskazuje na
   `https://opencode.ai/zen/go/v1`. Freebuff znika całkowicie (punkt E). Nagłówki `user-agent:
   quill/1.0` i `x-opencode-session` już są wysyłane (`src/worker/ai.ts`). Go
   wymaga ich do routingu.
2. **Domyślny model to DeepSeek V4.1 Flash.** Gdy model wybrany dla rozmowy
   jest niedostępny, aplikacja sama bierze pierwszy dostępny i nie wysyła
   zapytania skazanego na błąd.
3. **Odpowiedź nie znika.** Przerwana odpowiedź bez tekstu zapisuje się dziś
   jako pusta wiadomość bez aktywności i w rozmowie nie widać nic. Ma
   zapisywać to, co agent zdążył zrobić, i pokazywać stan „Stopped”.
4. **Zgoda na `http_request`.** Zapytanie GET o publiczną stronę nie dostaje
   opisu „This changes something on your computer”. Odczyt bez zmian (GET/HEAD)
   nie wymaga zgody albo ma prawdziwy opis. Moja decyzja: GET/HEAD bez zgody,
   tak jak `fetch_url`.

## E. Nowa nazwa i usunięcie Freebuffa (decyzje właściciela)

- **Nazwa.** Właściciel poprosił o „fajną nazwę harnessu”. Nazwę wybrałem sam:
  **Sir Code**, zgodną z nazwą repozytorium. Łatwo ją zmienić, bo wszystkie
  wystąpienia przechodzą przez jedną stałą.
- **Co dostaje nową nazwę:** wszystko, co widać (tytuły, teksty, ikona okna,
  nazwa produktu w Electronie, `package.json`, README) oraz identyfikatory w
  kodzie (zdarzenia `quill:*`, `window.__quill*`, `user-agent: sir-code/1.0`,
  nagłówek `x-quill-desktop`, zmienne `QUILL_*`).
- **Dane na dysku nie mogą przepaść.** Folder `.quill/` (artefakty, analizy) i
  klucze `localStorage` `quill.*` przenoszę jednorazową migracją przy starcie:
  stara nazwa jest czytana, kopiowana pod nową i dopiero potem przestaje być
  używana.
- **Freebuff znika całkowicie:** stała `FREEBUFF_API_URL`, preset dostawcy,
  jego obsługa w `src/worker/ai.ts` i `src/worker/routes/providers.ts`,
  wzmianki w README i w tekstach UI. Wbudowane API to wyłącznie OpenCode Go.
- **Darmowy model zamiast „Beam Free”:** **SubQ Savant 1.4 Free**
  (`subq-savant-1.4-free`). To najnowszy darmowy model w Go (6 grudnia 2026):
  kontekst 4M tokenów, obrazy i PDF na wejściu, poziomy effortu low/high/max,
  w teście poprawnie wywołał narzędzie. Odrzucone: Iceman Contributor Free
  („stealth, free for a limited time”, tylko tekst) i Beam Contributor
  (starszy, tylko tekst). Domyślnym modelem zostaje DeepSeek V4.1 Flash.

## Co zostawiam wykonawcy

- Dokładne wartości odstępów i kolorów, w obrębie tokenów z `src/styles.css`.
- Ludzkie nazwy narzędzi na karcie „Working…”, o ile mapa już istnieje w
  `ToolCallCard.tsx`.

## Sprawdzenie

Zrzuty ekranu przed i po (jasny i ciemny motyw, szerokość 1440 px i 420 px)
dla: czatu pustego, czatu z narzędziami, palety, Plugins, Artifacts, Models i
Settings. Do tego jedna prawdziwa rozmowa przez OpenCode Go z narzędziami i
zgodą.
