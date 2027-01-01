# Część 1: wspólna usługa i telefon bez komputera

Status: **zatwierdzony 23 grudnia 2026**. Całość produktu: `2026-12-23-sir-code-product-design.md`

## Po co

Ktoś instaluje aplikację na telefonie, loguje się GitHubem, podaje klucz AI
i rozmawia z agentem. Nie zakłada niczego więcej i nie potrzebuje PC.

## Co zobaczy użytkownik

```
Jak chcesz używać Sir Code?
[ Zaloguj przez GitHub ]   Działa bez komputera.
[ Połącz z komputerem ]    Zeskanuj kod QR.   (jak dziś, bez konta)
```

1. GitHub otwiera się w przeglądarce telefonu i wraca do aplikacji. Prosimy tylko
   o tożsamość. O dostęp do repo zapytamy dopiero w części 4.
2. Klucz API dostawcy, tak jak na PC, albo logowanie OpenCode. Potem wybór modelu.
3. Nowy czat.

**Na co dzień**

- Te same ekrany: czaty, projekty, plany, pytania, zgody, pomocnicy, kolejka,
  pamięć i użycie. Te same czaty na każdym telefonie z tym kontem.
- Po zamknięciu aplikacji agent kończy bieżący krok, najwyżej 2 minuty, i czeka.
  Po powrocie rusza dalej w tej samej odpowiedzi.
- Ze sparowanym PC u góry listy czatów wybiera się **Chmura** albo nazwę
  komputera. Wspólna lista powstanie w części 5.
- Bez internetu: ostatnio otwarte czaty do czytania.
- Agent potrzebuje terminala: mówi, że w chmurze go nie ma, i kończy to, co może.
- **Settings → Account:** urządzenia, wylogowanie, zajęte miejsce, eksport,
  **Delete account**.

## Cele i granice

- **Cel:** od instalacji do pierwszej odpowiedzi dwa podłączenia: GitHub i AI.
- **Cel:** jeden kod agenta na PC i w chmurze.
- **Cel:** dane jednej osoby nigdy nie trafiają do drugiej.
- **Poza częścią 1:** płatności, praca w tle, zadania zaplanowane, powiadomienia
  przy uśpionej aplikacji, VM, zapis do GitHuba, chmura w aplikacji na PC.
- **Także później:** sekrety dla agenta, MCP, własne narzędzia, instalowanie
  skilli, logowanie ChatGPT. **iPhone:** aplikacja istnieje dziś tylko na Androida.
- **Porażką byłoby:** cudze dane na ekranie, wyciek klucza, zgubiona odpowiedź.

## Rozważone drogi

| Droga | Zysk | Koszt |
|---|---|---|
| **Wspólna usługa (wybrane)** | dwa podłączenia, stały agent | utrzymujesz ją i odpowiadasz za dane |
| Usługa na koncie każdego użytkownika | dane u użytkownika | za dużo zakładania, więc odpada |
| Cały Sir Code na VM | najmniej zmian | płatna VM do każdej rozmowy |
| Agent na telefonie | bez serwera | Android go usypia; druga kopia silnika |

## Jak to działa

### Konta i rozdzielenie danych

- Osobne wejście `src/worker/cloud.ts`. Mała baza D1 trzyma konta i urządzenia:
  identyfikator GitHub, klucze publiczne urządzeń, plan. Bez treści rozmów.
- Każdy użytkownik ma **własny Durable Object `Brain`** z własną bazą SQLite. Jego
  identyfikator wynika z zalogowanego konta, nigdy z danych z zapytania. Kod już
  zakłada jednego użytkownika na proces, więc działa bez przebudowy.
- **Uwaga na stan modułów:** Cloudflare może trzymać kilka obiektów w jednym
  procesie. `replies`, `controllers`, `waiting`, `voiceChats`, token z `wake.ts`
  i pozostałe zmienne modułów muszą przejść do kontekstu użytkownika. Wspólna może
  zostać tylko pamięć podręczna bez danych osoby. Pilnuje tego test na dwóch
  użytkownikach naraz.
- Bazę obiektu podaje nakładka o kształcie `D1Database`; `batch` jest transakcją.

### Logowanie i urządzenia

- GitHub App i logowanie przez przeglądarkę ze `state` i PKCE. Sekret GitHuba
  zna tylko usługa.
- Po zalogowaniu usługa zapisuje klucz publiczny telefonu przy koncie. Dalej
  telefon używa istniejącego tunelu Noise z `src/shared/remote/`.
- Nowy telefon wymaga tylko zalogowania. Urządzenie można usunąć, co odcina je
  od razu.
- Na początek wpuszczamy tylko konta z listy zaproszonych.

### Klucze AI

- Szyfrowane osobno dla każdego konta kluczem wyprowadzonym z sekretu usługi.
  Aplikacja widzi tylko końcówkę. Nie trafiają do logów ani do modelu.
- **Uczciwie:** usługa używa klucza i widzi rozmowę, więc jej właściciel ma do nich
  techniczny dostęp. Aplikacja mówi to przed podaniem klucza.
- Wbudowany klucz właściciela (`OPENAI_API_KEY`) jest w chmurze wyłączony.

### Praca odcinkami

Darmowy Cloudflare pozwala na 50 zapytań wychodzących w jednym przebiegu,
a pojedynczą operację utrzymuje najwyżej 15 minut.

- Odpowiedź pracuje w alarmach obiektu: do około 40 zapytań, 10 minut albo 10 000 kawałków odpowiedzi modelu, potem
  zapis i następny alarm. Pomocnicy liczą się do tego samego budżetu.
- Zapis po każdym kroku i najwyżej co 5 sekund. Oczekujące zgody, pytania i plany
  przeżywają restart.
- Przerwana odpowiedź wznawia się istniejącą drogą „Continuing your interrupted
  reply”. Po trzech nieudanych próbach staje i mówi dlaczego.
- Przerwane narzędzie nie jest powtarzane automatycznie. Agent najpierw sprawdza,
  co się stało.
- Po odejściu telefonu ta sama droga wstrzymuje pracę. W części 2 Pro to wyłączy.

### Narzędzia

Miejsca wołające dziś usługę plików przez `serviceUrl` przechodzą na jedną funkcję
w `service.ts` z wykonaniem PC i chmura. Część 3 doda VM.

| W chmurze od razu | Dopiero z VM lub PC |
|---|---|
| szukanie i czytanie stron, zapytania HTTP, pobieranie | komendy, terminal, procesy, `git` |
| pliki: czytanie, pisanie, edycja, szukanie, porównanie | Python, OCR, własne narzędzia |
| obrazy z modelu, `decide`, głos przez API | przeglądarka, ekran, mysz, schowek |
| pamięć, notatki, pomocnicy, inne czaty | lokalny Whisper |

- Pliki leżą w bazie użytkownika: do 25 MB na plik, 100 MB na konto.
- Reguły edycji, szukania i czytania stron wychodzą z `electron/` do modułów
  wspólnych.
- Niedostępne narzędzia nie trafiają do katalogu ani promptu.
- Zapytania HTTP nie mogą trafić pod adres usługi ani adresy prywatne.
- Limity na konto: odpowiedzi dziennie, zapytania HTTP i odpowiedzi naraz.

## Koszt

Budowa i testy na darmowym planie: **0 $**. Limit około 28 godzin czuwania na dobę
jest wspólny dla wszystkich kont, więc wystarczy na małą grupę testową. Po jego
wyczerpaniu usługa może odmawiać do północy UTC, a aplikacja mówi to wprost.

**Niewiadoma:** dokumentacja nie jest zgodna, czy darmowy plan daje 10 ms, czy 30 s
procesora na przebieg. Dlatego budowę zaczyna pomiar. Jeśli się nie uda, pytam Cię,
czy przejść na plan za 5 $, czy na inną usługę.

## Jak sprawdzimy, że działa

- Dwa konta naraz: żadna trasa, zdarzenie ani pamięć podręczna nie przecieka.
- Logowanie z cudzym lub powtórzonym `state`, usunięte urządzenie, konto spoza listy.
- Zabicie obiektu w każdym etapie odpowiedzi; przejście przez ponad 50 zapytań;
  zgoda po restarcie; odejście i powrót telefonu.
- Limity plików, eksport, usunięcie konta razem z danymi i kluczami.
- Istniejące testy PC przechodzą bez zmian w zachowaniu.
- Na prawdziwym koncie i telefonie: od instalacji do odpowiedzi, uśpienie, powrót,
  drugi telefon.

## Kolejność budowy

1. Pomiar na darmowym Cloudflare. Bez dobrego wyniku dalsze kroki nie ruszają.
2. Stan modułów w kontekście użytkownika i jedna funkcja usługi plików, bez zmian
   dla PC.
3. `Brain` z bazą, plikami i narzędziami.
4. Praca odcinkami, zapis, wstrzymanie i wznawianie.
5. Konta, GitHub, tunel, trasy i szyfrowanie kluczy.
6. Ekrany telefonu.

## Czego potrzebuję od właściciela

Darmowego konta Cloudflare z tokenem do pomiaru, później GitHub App i telefonu
z Androidem do prób.

## Zmiana z 1 stycznia 2027: na telefonie najpierw sam czat

Decyzja właściciela. Ma pierwszeństwo przed wcześniejszym tekstem, gdy się różnią.

- Telefon bez komputera ma na razie tylko czat z narzędziami, które nie potrzebują VM. Tryb Code w VM dojdzie później.
- Narzędzia: szukanie w internecie i w historii czatów, krótkie pliki Pythona (hasze, obliczenia), artefakty i strony HTML, tworzenie i czytanie obrazów, wideo i dźwięku (narzędziami i programowo), wykresy, czytanie i tworzenie docx, pdf i arkuszy, OCR, oraz nasze pozostałe narzędzia niewymagające VM.

Propozycja wykonania (nie jest decyzją właściciela):

- Python działa w telefonie (Pyodide, w odizolowanym wątku), nie na serwerze. Usługa wysyła zadanie do połączonego telefonu i dostaje wynik z plikami. Gdy telefonu nie ma, zadanie czeka tak jak pytanie o zgodę.
- Obróbka wideo wymaga sprawdzenia pamięci telefonu, zanim zostanie obiecana.

Jak zbudowane (1 stycznia 2027), razem z moimi rozstrzygnięciami:

- Python: tylko w telefonie. Czat w trybie Chat na komputerze go nie ma, bo okno komputera nie ma jeszcze ramki bez sieci i plików. Koszt pomyłki: na komputerze model liczy bez programu albo prosi o tryb Code.
- Program dostaje kopie plików czatu (do 30 MB) i nic więcej: żadnej sieci, kluczy ani innych czatów. Pakiety pobiera aplikacja i sprawdza ich skrót. Koszt pomyłki: pakietu spoza listy nie da się użyć.
- OCR: przez OCR.space, Cloudflare albo Mistral z kluczem użytkownika, bo Tesseract wymaga komputera.
- Wideo: bez ffmpeg. Pewne są animacje GIF i WebP.
- PDF: telefon zapisuje go i otwiera w innej aplikacji, bo WebView nie ma podglądu PDF.
- Strona od agenta działa w ramce bez dostępu do aplikacji. Pliki, które leżą obok niej, są wklejane do środka, najwyżej 40 plików i 15 MB.
- Klucze dostawców i ustawienia są osobne w chmurze i na każdym komputerze. Koszt pomyłki: klucz trzeba dodać dwa razy.
- Nie ma jeszcze w chmurze: strony Artifacts (artefakty są w swoich czatach), własnych umiejętności i komend z plików, SIR.md, konektorów, zadań zaplanowanych.

## Tryb Chat na komputerze i synchronizacja czatów (1 stycznia 2027)

Decyzja właściciela:

- Na komputerze też jest tryb Chat. Chat albo Code wybiera się przed rozpoczęciem czatu.
- Synchronizacja czatów przez chmurę, jeśli się da. Na razie przez podpięcie własnej chmury, także w Connectors. Później dojdzie taka, za którą płaci właściciel.

Propozycja wykonania (nie jest decyzją właściciela):

- Tryb jest zapisany przy czacie i nie zmienia się po pierwszej wiadomości. Czaty sprzed zmiany są w trybie Code.
- Chat ma te same narzędzia co czat w telefonie: bez terminala, bez folderu projektu i bez sterowania komputerem.
- Synchronizacja zaczyna od WebDAV i magazynów zgodnych z S3. Google Drive i OneDrive wymagają rejestracji aplikacji, więc później.
- Czaty i ich pliki są szyfrowane na urządzeniu hasłem, którego magazyn nie zna. Klucze API, hasła i sekrety nie są synchronizowane.
