# Pakiet pulpitu: cel, czekanie, wiadomości, metadane, zrzut okna, tray, instalator — projekt

Status: zatwierdzony 23 grudnia 2026, budowany równolegle z chmurą.

## Po co

Sir Code ma pracować dalej, gdy człowiek zajmuje się czymś innym: sam dążyć do celu, czekać na zdarzenia, działać przy zamkniętym oknie. I ma być zwykłym programem, który się instaluje, aktualizuje i odinstalowuje.

## Co jest dziś

| Prośba | Stan | Czego brakuje |
|---|---|---|
| `/goal` | Nie ma | Wszystko |
| Wiadomości między agentami | W dużej części: `send_message`, `list_agents`, `main`, `parent`, karta z nadawcą, budzenie odbiorcy, pomocnicy do 4 poziomów | Pomocnik nie napisze do innego czatu ani czat do pomocnika innego czatu; nadawca to sam tytuł, bez ścieżki; brak „daj znać, gdy skończy” |
| Metadane załączników | Mała część: nazwa i rozmiar, przy zrzutach także program i tytuł okna | Wymiary, czas trwania, daty, aparat, strony, kodeki |
| Zrzut aktywnego okna | Działa `Alt+P`, pewnie tylko na Windows | Na macOS i Linuksie program zgaduje okno (bierze pierwsze z listy); skrótu nie da się zmienić; mało danych o oknie |
| Instalator i aktualizacje | Nie ma. Aplikacja działa z folderu kodu przez `bun run dev` i `Start Sir Code.bat`, wersja 0.1.0 stoi w miejscu | Wszystko |
| Czekanie na coś | Częściowo: koniec komendy, pomocnika i czatu budzi agenta; `wait_for_http`; zadania o godzinie | Czekanie na dowolny warunek i na linie z działającego programu |
| Praca w tle, tray | Nie ma: zamknięcie okna kończy aplikację | Wszystko, także panel rozmowy głosowej |
| Praca przez terminal | Częściowo: `run_command`, żywe terminale, ale prompt kieruje pojedyncze kroki do narzędzi plikowych | Swoboda wyboru, kilka komend w jednym wywołaniu, cofanie zmian zrobionych komendą |

## Podejścia

1. **Każda funkcja osobno, własnym mechanizmem.** Szybki start, ale cel, czekanie i tray miałyby trzy różne sposoby budzenia agenta. Odrzucone.
2. **Jedno budzenie dla wszystkiego (wybrane).** `/goal`, czekanie i wiadomości używają istniejącego dostarczania powiadomień do czatu. Działa też bez okna, a później w chmurze.
3. **Najpierw instalator, reszta potem.** Dopiero w zainstalowanym programie widać tray i aktualizacje, ale to najdłuższa część i nie blokuje pozostałych. Dlatego jest na końcu.

## 1. `/goal`

Tak jak w Claude Code:
- `/goal <warunek>` ustawia cel i od razu zaczyna pracę. `/goal` pokazuje stan. `/goal clear` (także `stop`, `off`, `reset`, `none`, `cancel`) kończy. Jeden cel na czat, do 4000 znaków; nowy zastępuje stary.
- Po każdej odpowiedzi osobne, krótkie zapytanie do modelu ocenia rozmowę: **spełniony**, **jeszcze nie** albo **niemożliwy**, z jednym zdaniem powodu. „Jeszcze nie” zaczyna następną odpowiedź z tym powodem.
- Sędzia nie ma narzędzi. Ocenia tylko to, co agent pokazał, więc agent wie, że ma pokazać dowód, np. wynik testów.
- Gdy działa pomocnik lub komenda w tle, ocena czeka na ich koniec. Co 30 minut, potem coraz rzadziej (do 2 godzin), agent sprawdza, czy praca się nie zawiesiła.
- Limit może być w samym warunku: „albo zatrzymaj się po 20 turach”.
- Pauza, a nie koniec: limit planu, trzy nieudane próby z rzędu, kilka odpowiedzi z rzędu bez żadnego narzędzia, przycisk Stop. Wiadomość od człowieka wznawia.
- Cel nie zmienia trybu zgód. Przeżywa ponowne uruchomienie aplikacji.
- Nad polem wiadomości: „Cel aktywny · 12 min · 4 tury”, po kliknięciu warunek, ostatni powód, zużycie i przycisk zakończenia.
- **Moja decyzja:** ocenia model tego czatu, bo użytkownik ma tylko swój klucz. W ustawieniach można wybrać tańszy.

## 2. Czekanie na dowolną rzecz

Przykład z Roblox Studio: agent potrzebuje trybu edycji, a człowiek testuje grę. Agent ustawia czekanie i kończy odpowiedź. Gdy tryb gry się wyłączy, budzi się i pracuje dalej.

Jedno narzędzie `wait_until`, trzy źródła:
- **Sprawdzanie.** Co ustalony czas uruchamiane jest dowolne narzędzie, które tylko czyta: także narzędzie MCP (np. stan Studio), komenda, plik, adres, port, proces albo okno. Warunek dotyczy wyniku: zawiera, nie zawiera, pasuje do wzoru, zmienił się, pole JSON ma wartość, kod wyjścia.
- **Strumień.** Program działa w tle, a każda pasująca linia budzi agenta, np. błąd w logu.
- **Czas.** Obudź o godzinie albo za ile minut.

Zasady:
- Sprawdzanie robi aplikacja, nie model, więc czekanie nie zużywa tokenów.
- Raz albo za każdym razem. Odstęp od 2 s, domyślnie 5 s. Termin domyślnie 24 godziny, najwyżej 7 dni; po terminie agent też dostaje powiadomienie.
- Zgoda jest jedna, na całe czekanie, i pokazuje, co będzie uruchamiane. Narzędzia, które coś zmieniają, są odrzucane.
- Przeżywa ponowne uruchomienie aplikacji. Program ze strumienia nie, więc wtedy agent dostaje informację, że czekanie się urwało.
- Najwyżej 20 czekań na czat i 30 budzeń na godzinę; zdarzenia ponad limit są łączone w jedno.
- Trzy błędy sprawdzania z rzędu budzą agenta z treścią błędu, zamiast czekać w ciszy.
- Karta w czacie i na liście zadań: na co czeka, od kiedy, ostatni wynik, przycisk anulowania.

## 3. Wiadomości między agentami

- **Każdy z każdym:** czat z czatem, pomocnik ze swoim czatem, z innym pomocnikiem na dowolnym poziomie, z innym czatem i z pomocnikiem innego czatu.
- **Kto mówi:** nagłówek podaje rodzaj, pełną ścieżkę, np. `czat „Gra” › pomocnik „Mapa” › pomocnik „Testy”`, id i adres do odpowiedzi. Nagłówek dopisuje aplikacja, nie nadawca, więc nie da się podszyć.
- Wiadomość od agenta nigdy nie liczy się jako polecenie ani zgoda człowieka.
- Człowiek może napisać do pomocnika prosto z jego karty; pomocnik widzi, że to człowiek.
- `list_agents` pokazuje drzewo zamiast płaskiej listy.
- `notify_when_idle`: jedno powiadomienie, gdy wskazany agent skończy.
- Zostają dzisiejsze zabezpieczenia: 20 wiadomości na odpowiedź, 30 bez słowa człowieka, zgoda, gdy odbiorca może więcej niż nadawca. Obejmą też nowe kierunki.
- Zagnieżdżanie zostaje w ustawieniach (do 4). Dla nowych instalacji proponuję domyślnie 3, jak w Claude Code; dziś jest 1.

## 4. Metadane załączników

| Rodzaj | Co agent dostaje |
|---|---|
| Każdy plik | nazwa, typ, rozmiar, data utworzenia i zmiany, ścieżka kopii, skąd pochodzi |
| Obraz | wymiary, przezroczystość, animacja, data zdjęcia, aparat |
| Film | czas, wymiary, klatki na sekundę, kodeki, czy ma dźwięk |
| Dźwięk | czas, kodek, kanały, tytuł i wykonawca |
| PDF, dokument | liczba stron, tytuł, autor |
| Archiwum | liczba plików, rozmiar po rozpakowaniu, początek listy |
| Folder | liczba plików i rozmiar |

- Ta sama krótka linia trafia do modelu i do podpowiedzi po najechaniu na załącznik.
- Położenie GPS ze zdjęcia nie jest wysyłane do modelu. Agent wie tylko, że zdjęcie je zawiera.
- Metadane to dane, nie polecenia: tytuł pliku nie może sterować agentem.
- Zepsuty plik nie blokuje wysłania; brakujące pola są pomijane.
- Czytanie robi aplikacja na komputerze. Pliki z telefonu i wklejone dostają to samo po zapisaniu.

## 5. Zrzut aktywnego okna

- **Domyślny skrót: lewy Alt + prawy Alt.** Liczy się tylko wciśnięcie obu bez innego klawisza, więc polskie litery z prawym Alt działają jak dotąd. `Shift+Shift` odpada jako domyślny: używają go inne programy, a Windows włącza Shiftem klawisze trwałe.
- W ustawieniach skrót można nagrać, zmienić, wyłączyć albo przywrócić. Zajęty skrót daje jasny komunikat. `Alt+P` zostaje jako zapasowy.
- Elektron nie rozróżnia lewego i prawego Alt, więc potrzebny jest osobny moduł nasłuchu klawiszy (`uiohook-napi`). Program sprawdza tylko ustawiony skrót i nie zapisuje niczego, co ktoś pisze. Moduł włącza się tylko przy skrócie z samych klawiszy Alt, Shift lub Ctrl.
- Dane o oknie: program, wersja, ścieżka, tytuł, wymiary i położenie, monitor i skala, system, czas. Dla przeglądarki adres karty tylko wtedy, gdy działa rozszerzenie Sir Code.
- Okna z hasłami i okna chronione przed zrzutem są pomijane z komunikatem.
- Zrzut trafia do ostatnio otwartego czatu i nic nie jest wysyłane bez człowieka.

| System | Jak działa |
|---|---|
| Windows | w pełni |
| macOS | po zgodzie na nagrywanie ekranu; skrót z samych klawiszy może wymagać zgody na dostępność (do sprawdzenia) |
| Linux X11 | w pełni |
| Linux Wayland | system nie pozwala programom podglądać okien ani klawiszy: zwykły skrót przez portal systemu, a okno wskazuje człowiek |

## 6. Praca w tle

- Zamknięcie okna chowa je do traya. Agent, zaplanowane zadania, telefon i rozmowa głosowa działają dalej. „Zakończ” jest w trayu i w menu; gdy coś trwa, aplikacja najpierw pyta.
- Powiadomienie: „Okno Sir Code jest zamknięte. Agent pracuje dalej.” Ma przyciski otwarcia i zakończenia; można je wyłączyć w ustawieniach.
- Tray: otwórz, nowy czat, lista pracujących czatów, wstrzymaj wszystko, zakończ. Ikona pokazuje pracę i pytanie do człowieka.
- **Pytania przy zamkniętym oknie, rozwiązanie:** powiadomienie z treścią. Prostą zgodę (Pozwól / Odmów) można dać z powiadomienia tam, gdzie system ma przyciski; pytania i formularze otwierają okno od razu na nich. Sparowany telefon też może odpowiedzieć. Dzisiejszy limit 30 minut nie biegnie przy zamkniętym oknie, więc pytanie nie przepada.
- Agent wie, że okno jest zamknięte: woli zrobić, co się da, i zapytać na końcu.
- **Rozmowa głosowa:** w prawym dolnym rogu ekranu mały panel zawsze na wierzchu: wycisz siebie, wycisz agenta, rozłącz, otwórz okno. Widać, kto mówi, i da się go przesunąć.
- Uruchamianie razem z systemem: przełącznik, domyślnie wyłączony.
- Linux: część pulpitów (np. GNOME bez dodatku) nie ma traya. Wtedy okno otwiera się ponownie z menu programów, a na Waylandzie system może sam ustawić miejsce panelu.

## 7. Instalator, wersje, aktualizacje

**Najpierw fundament.** Dziś aplikacja potrzebuje folderu z kodem, programu bun i serwera deweloperskiego. Instalator wymaga zbudowanej aplikacji z własnym serwerem w środku. Czaty leżą teraz w `.wrangler/state` obok kodu. Pierwsze uruchomienie przenosi je do folderu danych użytkownika: kopia, sprawdzenie, a stare pliki zostają.

**Instalator** (electron-builder):
- Windows: kreator z wyborem folderu, skrótami i polem „Aktualizuj automatycznie”, domyślnie zaznaczonym.
- macOS: DMG. Linux: AppImage i deb. Te formaty nie mają własnych stron z pytaniami, więc to samo pole jest na ekranie pierwszego uruchomienia.

**Odinstalowanie:** usuwa program, skróty i wpis startowy. Pyta osobno, czy usunąć czaty, klucze i ustawienia; domyślnie zostają. Przy aktualizacji nie pyta i niczego nie usuwa.

**Wersje:** numer `1.2.3`, tag w repozytorium, lista zmian. Zbudowanie i wydanie robi GitHub Actions dla trzech systemów. Kanał stabilny, a beta później.

**Aktualizacje:**
- Sprawdzanie nowej wersji działa zawsze: po starcie i co 6 godzin.
- Automatycznie włączone: pobiera w tle i instaluje przy zamknięciu programu, nigdy w trakcie pracy agenta.
- Automatycznie wyłączone: nic nie pobiera samo. W ustawieniach jest „Sprawdź aktualizacje”, wynik, lista zmian i przycisk instalacji.
- W obu przypadkach, gdy jest nowsza wersja, w lewym dolnym rogu obok konta pojawia się ikona pobierania z podpowiedzią „Dostępna wersja 1.2.3”. Kliknięcie pobiera, pokazuje postęp, a potem proponuje ponowne uruchomienie.
- Każda paczka ma sprawdzany podpis; błędna nie jest instalowana. Przed zmianą bazy powstaje jej kopia.

**Zależy od właściciela:**
- **Miejsce na wydania.** Repozytorium jest prywatne, a zwykły użytkownik nie pobierze z niego aktualizacji. Propozycja: osobne publiczne repozytorium tylko na instalatory. Kodu się tam nie publikuje, ale z instalatora da się odczytać kod programu, jak w każdej aplikacji Electron.
- **macOS:** automatyczne aktualizacje wymagają podpisu, czyli konta Apple Developer za 99 $ rocznie. Bez niego na Macu zostaje ręczne pobranie i ostrzeżenie systemu.
- **Windows:** bez certyfikatu instalator działa, ale system może pokazać ostrzeżenie o nieznanym wydawcy. Usługa Microsoftu dla osób prywatnych jest tylko w USA i Kanadzie, w UE dla firm. Certyfikat można dodać później.

## 8. Praca przez terminal

- Prompt pozwala agentowi wybrać: narzędzia albo terminal, zależnie od tego, co jest szybsze. Znika zalecenie, że pojedyncze kroki robi się narzędziami plikowymi.
- `run_command` przyjmuje listę komend. Każda ma osobny wynik i kod wyjścia. Domyślnie po kolei i do pierwszego błędu; opcjonalnie dalej mimo błędu albo naraz, gdy od siebie nie zależą.
- Zgoda w trybie Ask pokazuje całą listę. Tryb Plan dalej przepuszcza tylko komendy, które czytają, i sprawdza każdą z listy.
- **Cofanie:** dziś `/undo` nie obejmuje zmian zrobionych komendą. W folderze projektu aplikacja porówna pliki sprzed komendy i po niej. Zmiany poza folderem i w bardzo dużych projektach nadal nie są objęte, a karta wtedy to mówi.

## Poza zakresem

- Budzenie zamkniętej aplikacji: po „Zakończ” nic nie działa. Od tego będzie chmura.
- Sklepy z aplikacjami, aktualizacja aplikacji na telefonie, zrzuty całego ekranu.
- `/goal` i czekanie w chmurze: powstają tak, by działały też tam, ale dołącza je dopiero część chmurowa.

## Anty-cele

- Agent nie może czekać ani pracować w pętli w sposób, którego człowiek nie widzi albo nie umie zatrzymać.
- Żadna aktualizacja ani odinstalowanie nie usuwa czatów bez wyraźnej zgody.
- Nasłuch klawiszy nigdy nie zapisuje pisanego tekstu.

## Kolejność

1. Terminal i lista komend (mała)
2. `/goal` (średnia)
3. Czekanie na dowolną rzecz (średnia)
4. Wiadomości między agentami (mała, większość już jest)
5. Metadane załączników (średnia)
6. Zrzut okna i skróty (średnia)
7. Tray, pytania bez okna, panel rozmowy (duża)
8. Instalator i aktualizacje (największa)

Kroki 1–4 zmieniają ten sam kod odpowiedzi co chmura, więc nie idą równolegle z jej zadaniami. Każdy krok dostaje własny plan, testy i niezależną kontrolę. Tray i zrzuty na macOS i Linuksie wymagają sprawdzenia na prawdziwym sprzęcie.

## Do sprawdzenia przed budową

- `uiohook-napi`: zgody na macOS i zachowanie na Waylandzie. Dokumentacja o tym milczy; lewy i prawy Alt mają osobne kody.
- Własna strona w kreatorze Windows: czy najnowszy electron-builder ma gotowe miejsce, czy trzeba własnego skryptu.
- Czy lokalna baza i serwer działają w spakowanej aplikacji na trzech systemach.
