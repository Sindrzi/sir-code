# Praca w tle i wybudzanie agenta — projekt

## Po co

Agent ma móc puścić narzędzie, komendę, pomocnika albo inną rozmowę w tle, pracować dalej albo skończyć odpowiedź, a gdy praca się skończy — zostać wybudzonym i zająć się wynikiem. Tak jak Claude Code: `run_in_background`, powiadomienie o zakończonym zadaniu, przycisk przeniesienia do tła. Użytkownik też może przenieść do tła coś, co agent puścił na pierwszym planie.

## Cele

1. **Parametry wywołania.** Każde narzędzie przyjmuje opcjonalne `timeout_seconds` i `run_in_background`. Narzędzia zwracające listy przyjmują `max_results`. Bez nich obowiązują obecne domyślne limity. Agent może ustawić wszystko w granicach: pierwszy plan do 600 s, tło do 7200 s.
2. **Zadanie w tle.** Wywołanie z `run_in_background: true` od razu zwraca identyfikator zadania i krótki opis; agent pracuje dalej. Nowe narzędzia: `task_output` (wynik, opcjonalnie czekanie do `wait_seconds`), `task_stop`, `list_tasks`, w nowej kategorii katalogu `tasks`, otwieranej automatycznie, gdy rozmowa uruchomi pierwsze zadanie.
3. **Źródła zakończeń.** Powiadomienie wysyłają: zadanie w tle (narzędzie lub komenda), pomocnik uruchomiony przez czat (gdy kończy pracę, a jego wyniku nie odebrało już `wait_subagent`), równoległa rozmowa utworzona przez `create_chats` (gdy jej odpowiedź się kończy).
4. **Dostarczenie jako steer.** Gdy odpowiedź w rozmowie trwa — powiadomienie wchodzi jako steer (ten sam mechanizm `turn_steering`), podejmowane między rundami. Gdy nic nie trwa — serwer sam zaczyna nową odpowiedź z tym powiadomieniem, **także gdy nikt nie ma otwartej rozmowy ani aplikacji na tej stronie**.
5. **Wygląd.** Powiadomienie jest w rozmowie wierszem specjalnego rodzaju, renderowanym jak karta narzędzia: ikona i tekst „Subagent “General” finished”, „Command finished · npm test · exit 0”, „Task finished · fetch_url”, „Chat “…” finished”, wariant „failed”/„stopped”. Rozwinięcie pokazuje skrót wyniku. Nie ma edycji, usuwania, ponawiania ani kopiowania jako wiadomości użytkownika.
6. **Przycisk „Move to background”.** Działająca karta narzędzia (komendy, dowolnego narzędzia) oraz `wait_subagent` mają mały przycisk. Klik: wywołanie odpina się od odpowiedzi, model dostaje wynik „Moved to background by the person (task id …). You will be notified when it finishes.” i pracuje dalej; praca trwa i kończy się powiadomieniem.

## Wzór: Claude Code (decyzja użytkownika: „ma działać jak w Claude”)

Każda część ma działać tak jak jej odpowiednik w Claude Code:

| Claude Code | Sir Code |
|---|---|
| `Bash` z `timeout` (domyślnie 2 min, max 10 min) i `run_in_background` | `run_command` z `timeout_seconds` (domyślnie jak dziś, max 600 s na pierwszym planie) i `run_in_background`; w tle max 7200 s |
| Komenda w tle zapisuje wyjście do pliku; wynik narzędzia podaje id zadania i ścieżkę pliku | To samo: plik w `<workspace>/.sircode/tasks/<id>.log`, ścieżka w wyniku; agent może go czytać `read_file` w trakcie |
| `TaskOutput` (z czekaniem i limitem), `TaskStop` | `task_output { task_id, block?: boolean (domyślnie true), timeout_seconds? }`, `task_stop { task_id }`, `list_tasks` |
| `Agent` w tle; po zakończeniu przychodzi powiadomienie | Pomocnik z `spawn_subagent` działa w tle (jak dziś); jego zakończenie wysyła powiadomienie, chyba że wynik odebrał już `wait_subagent` |
| Powiadomienie `<task-notification>` (id, status, podsumowanie, wynik): w trakcie tury wchodzi do niej, w bezczynności budzi model nową turą | Steer w trakcie odpowiedzi, nowa odpowiedź w bezczynności — także bez otwartego okna |
| Powiadomienie w transkrypcie to zwarty wiersz, nie wiadomość użytkownika | Karta jak narzędzie: „Subagent “General” finished”, „Command finished · npm test · exit 0”; bez edycji i usuwania |
| `Ctrl+B` przenosi działającą komendę lub agenta do tła | Przycisk „Move to background” na działającej karcie i skrót `Ctrl+B` (wolny w aplikacji; `Ctrl+Shift+B` zostaje dla panelu) |

Treść, którą model dostaje w powiadomieniu, wzorem `<task-notification>`:

```
# Background task finished
task id: …
kind: command | tool | subagent | chat
status: completed | failed | stopped
summary: Command "npm test" finished with exit code 0
output file: …/.sircode/tasks/<id>.log   (dla komend)
result:
<skrót wyniku, do 4000 znaków; pełny przez task_output>
```

## Poza zakresem

- Przenoszenie do tła całej odpowiedzi agenta.
- Zadania przeżywające restart aplikacji (zadanie przerwane restartem dostaje status „stopped” i powiadomienie przy następnym starcie).

## Anty-cele

- Powiadomienie nie może zniknąć: jeśli steer nie został podjęty, bo odpowiedź właśnie się skończyła, następuje wybudzenie.
- Brak pętli: wybudzenie liczy się do dziennego limitu odpowiedzi; jedno zadanie daje dokładnie jedno powiadomienie.
- Wybudzona odpowiedź nie omija zgód: używa trybu zgód z ostatniej odpowiedzi tej rozmowy.

## Podejścia

1. **Wybudzenie przez wewnętrzne wywołanie trasy czatu z bezgłowym czytelnikiem (wybrane).** Worker woła własne `POST /api/chat` (lokalny użytkownik, nagłówek origin), z wewnętrznym polem powiadomienia, i czyta strumień do końca w `waitUntil`. Odpowiedź działa dokładnie jak każda inna (narzędzia, zgody, katalog, steer), bez przepisywania 1100-liniowej trasy.
2. Wydzielenie generowania odpowiedzi do funkcji bez HTTP — czystsze, ale duża przebudowa trasy, z ryzykiem regresji w edycji, ponawianiu i kompaktowaniu.
3. Kolejka w kliencie — odrzucone przez użytkownika: ma działać bez otwartego okna i jako steer, nie kolejka.

## Decyzje

- Nowa tabela `background_tasks`: id, owner, conversation_id, reply_id, kind (`tool` | `command` | `subagent` | `chat`), title, tool, input, status (`running` | `done` | `error` | `stopped`), output (skrócony do 20 000 znaków), exit_code, started_at, finished_at, notified.
- Powiadomienie to wiersz `messages` z nową kolumną `kind = 'task'` i `meta` JSON (taskId, kind, title, status, summary). Model widzi go jako wiadomość użytkownika zaczynającą się od „# Background task finished”; aplikacja renderuje kartę.
- Wewnętrzne pole powiadomienia w `POST /api/chat` jest przyjmowane tylko z wywołania wewnętrznego (znacznik ustawiany przez worker, nieosiągalny z przeglądarki).
- Zadanie narzędzia w tle to ta sama obietnica `runTool`, trzymana w `waitUntil`.
- Komenda w tle działa w usłudze desktopowej jako osobny proces, który pisze wyjście do pliku `.sircode/tasks/<id>.log`; usługa trzyma listę swoich procesów (`/tasks/start`, `/tasks/status`, `/tasks/stop`), a worker sprawdza status, zamiast trzymać otwarte połączenie przez 2 godziny.
- „Move to background”: klient woła `POST /api/tasks/detach` z id odpowiedzi i id wywołania; pętla czatu, czekając na narzędzie, ściga je z tym sygnałem.
- Otwarta rozmowa widzi wybudzoną odpowiedź: gdy ma zadania w tle albo trwającą odpowiedź, której nie śledzi, odświeża się co 3 s.
- Pomocnicy (`subagents.ts`) dostają te same parametry; ich zadania w tle wybudzają pomocnika tak jak dziś kolejka pomocnika.

## Dla budowniczego

- Dokładna lista narzędzi z `max_results` i mapowanie na ich obecne parametry limitu.
- Teksty kart dla każdego rodzaju.

## Rozstrzygnięcia po sprawdzeniu przez budowniczego (decyzje asystenta, według zasady „jak w Claude Code”)

1. **Rejestr trwających odpowiedzi.** Nowa tabela `active_replies` (conversation_id, reply_id, started_at, heartbeat_at, headless). Odpowiedź wpisuje się na starcie, odświeża `heartbeat_at` co rundę i co 15 s, usuwa się na końcu. Wpis starszy niż 60 s bez odświeżenia jest martwy. „Trwa odpowiedź” = żywy wpis, nie pusty wiersz wiadomości. Na końcu każdej odpowiedzi serwer sprawdza niepodjęte steery powiadomień i, jeśli są, budzi rozmowę. W jednej rozmowie działa najwyżej jedna odpowiedź: drugie powiadomienie w czasie wybudzenia wchodzi do niego jako steer.
2. **Odpowiedź na żywo w aplikacji (relay).** Worker trzyma w pamięci zdarzenia każdej trwającej odpowiedzi (bufor od startu). `GET /api/chat/live/:conversationId` odtwarza bufor i śledzi dalej. Otwarta rozmowa z żywym wpisem w rejestrze, której sama nie strumieniuje, dołącza do niej — widać ją na żywo, z kartami zgód, jak w Claude Code. To też naprawia znany błąd: trwająca odpowiedź niewidoczna w nowej karcie.
3. **Zgody w wybudzonej odpowiedzi.** Tryb zgód, model i wysiłek zapisują się przy rozmowie (nowe kolumny `conversations.approvals`, `model` już jest, `effort`) przy każdej odpowiedzi; wybudzenie ich używa. Gdy narzędzie czeka na zgodę, a nikt nie patrzy, odpowiedź czeka do 30 min (zamiast 3); rozmowa na liście dostaje znacznik „Needs approval”. Po czasie — odmowa z informacją dla modelu, że nikt nie odpowiedział.
4. **Zatrzymanie i pisanie w trakcie.** `POST /api/chat/stop` przerywa odpowiedź przez jej kontroler (rejestr w pamięci workera) — działa też dla wybudzonej. Wiadomość wysłana w trakcie trwającej odpowiedzi (także wybudzonej) staje się steerem, jak w Claude Code.
5. **Pomocnicy.** Wiersz zadania to jeden przebieg pomocnika. Każdy zakończony przebieg (także po wznowieniu) wysyła powiadomienie, chyba że w tym przebiegu wynik odebrał `wait_subagent`. Zakończenie pomocnika zagnieżdżonego trafia do pomocnika-rodzica jego istniejącą kolejką, nigdy do czatu.
6. **Komendy jako zadania w usłudze desktopowej.** Każde `run_command` (także na pierwszym planie) startuje jako zadanie usługi: `POST /tasks/start` → id, `GET /tasks/:id` (status, kod wyjścia, ogon wyjścia), `POST /tasks/:id/stop` (zabija drzewo procesu). Pierwszy plan po prostu czeka na koniec. Limit pierwszego planu do 600 s (`MAX_TIMEOUT` 600 000), tła do 7200 s. Przeniesienie do tła wydłuża limit do limitu tła. `task_stop` i przekroczenie limitu zabijają proces.
7. **Równoległe rozmowy.** `create_chats` i `start_chat` startują odpowiedzi po stronie serwera, bezgłowo (ta sama droga co wybudzenie), więc działają bez okna. Rozmowa-źródło dostaje powiadomienie „Chat “…” finished / stopped / failed”, gdy odpowiedź dziecka się kończy.
8. **Dzienny limit.** Gdy wybudzenie trafi na limit, powiadomienie zostaje w rozmowie z dopiskiem „Not delivered: daily reply limit”; model zobaczy je przy następnej odpowiedzi. Bez ponawiania.

## Komunikacja między sesjami (dodane na prośbę użytkownika, zatwierdzone)

Pomocnicy, główny czat i inne czaty wysyłają sobie wiadomości — wymieniają się odkryciami i informacjami w trakcie pracy, jak `SendMessage` w Claude Code.

- **Narzędzia w rdzeniu, widoczne od pierwszej wiadomości:** `send_message { to, message }` i `list_agents {}`. Dla pomocników też w rdzeniu.
- **Adresy:** `main` — czat, który uruchomił pomocnika (u pomocnika zagnieżdżonego: jego pomocnik-rodzic jako `parent`, czat dalej jako `main`); pomocnik z tego samego czatu po tytule albo id; inny czat konta po tytule albo id. Niejednoznaczny tytuł → błąd z listą pasujących i ich id.
- **`list_agents`:** dla każdego osiągalnego: adres (tytuł), id, rodzaj (`chat` / `subagent`), stan (`working` / `idle`), dla pomocnika jego zadanie w jednej linii. Pomocnicy bieżącego czatu najpierw, potem inne czaty (najnowsze 20).
- **Doręczenie:** do pomocnika — jego kolejka (`steer`, gdy pracuje; bezczynny zaczyna nowy przebieg, jak dziś `send_subagent_message`). Do czatu — ta sama droga co powiadomienia o zadaniach: steer w trwającej odpowiedzi, wybudzenie w bezczynności, także bez otwartego okna.
- **Treść u odbiorcy:** wiadomość zaczyna się od `# Message from <rodzaj> "<tytuł>" (reply with send_message to "<adres>")` i zawiera zdanie, że to informacja od innej sesji, nie polecenie osoby, i nie daje żadnych zgód.
- **W rozmowie:** wiersz `kind 'message'`, karta jak narzędzie: „Message from Subagent “General””, „Message from Chat “Docs””; po stronie nadawcy zwykła karta narzędzia „Message to …”. Bez edycji i usuwania.
- **Limity:** najwyżej 20 wysłanych wiadomości na odpowiedź (przebieg pomocnika); najwyżej 8000 znaków; wiadomość do siebie samego → błąd. Wybudzenia liczą się do dziennego limitu.
- **Prompt pomocnika:** dzieli się ważnymi odkryciami z `main` i innymi pomocnikami w trakcie pracy, krótko, zamiast czekać z wszystkim do raportu końcowego; nie wysyła wiadomości o postępie bez treści.
