# Sir Code na telefonie: projekt

Status: **zatwierdzony 22 grudnia 2026**. Krok 2 (parowanie, relay, aplikacja na Androida)
jest zbudowany i sprawdzony w przeglądarce, ale nie na prawdziwym telefonie ani z relayem na Cloudflare.

## Po co

Chcesz z telefonu zlecać agentowi pracę, patrzeć, co robi, i odpowiadać na jego
pytania. Sama praca dzieje się na twoim komputerze, a później także na
wynajętej maszynie. Aplikacji nie piszemy od nowa: telefon używa tych samych
ekranów co komputer.

## Co zobaczysz

1. Na komputerze: **Settings → Phone → Connect a phone**. Pojawia się kod QR,
   ważny 2 minuty i na jedno użycie.
2. Na telefonie: otwierasz Sir Code i skanujesz kod. Komputer pyta „Allow
   Pixel 9?” i pokazuje 6 cyfr. Te same cyfry widać na telefonie. Potwierdzasz.
3. Telefon pokazuje te same czaty, projekty, plany i karty zgody. Możesz pisać,
   dyktować, dodać zdjęcie, zatrzymać odpowiedź i zatwierdzić plan albo komendę.
4. Gdy agent skończy albo o coś zapyta, dostajesz powiadomienie. Dotknięcie
   otwiera właściwy czat.
5. Gdy komputer jest wyłączony, telefon mówi to wprost i pokazuje ostatnio
   pobrane czaty do czytania. Niczego nie udaje i nie wysyła po cichu później.
6. **Settings → Phone** na komputerze pokazuje połączone telefony, ostatnie
   użycie i przycisk **Remove**, który odcina telefon od razu.

## Cele i granice

- **Cel:** ten sam kod ekranów na komputerze i telefonie.
- **Cel:** pośrednik nie może przeczytać rozmów ani niczego uruchomić.
- **Cel:** sposób łączenia można wymienić bez zmian w ekranach.
- **Poza zakresem:** panel przeglądarki, terminal i sterowanie ekranem na
  telefonie. Agent nadal może ich używać na komputerze, a ty widzisz wynik.
- **Poza zakresem na start:** wynajęta maszyna. Projekt zostawia na nią miejsce.
- **Porażką byłoby:** dostęp do komputera dla kogoś, kto zna tylko adres.

## Rozważone drogi

### Aplikacja

| Droga | Zysk | Koszt |
|---|---|---|
| **Capacitor (wybrane)** | te same ekrany React w aplikacji ze sklepu, z powiadomieniami i aparatem | trzeba dopracować układ na mały ekran |
| Strona dodana do ekranu głównego | najmniej pracy | słabsze powiadomienia i praca w tle, szczególnie na iPhonie |
| React Native | najbardziej „natywna” | drugi komplet ekranów, czyli pisanie od nowa |

### Połączenie z komputerem

| Droga | Zysk | Koszt |
|---|---|---|
| **Własny pośrednik (wybrane)** | działa z każdej sieci po zeskanowaniu kodu; ta sama droga obsłuży później maszynę | mała usługa w chmurze do utrzymania |
| Tailscale | prawie nic do napisania | instalacja i konto na obu urządzeniach, powiadomienia i tak osobno |
| Tylko domowe Wi-Fi | najprostsze | nie działa poza domem |

Zostawiłeś mi ten wybór i poprosiłeś, żeby dało się go łatwo zmienić. Dlatego
telefon zna tylko jeden interfejs transportu, a adres jest ustawieniem.

## Jak to działa

```
telefon ──(szyfrowane)──▶ pośrednik ◀──(szyfrowane)── komputer
  ekrany React            nie zna treści               Sir Code + pliki
```

Komputer sam łączy się na zewnątrz z pośrednikiem, więc nie otwiera portów w
domowym routerze. Pośrednik tylko przekazuje zaszyfrowane pakiety między dwoma
urządzeniami, które zna z parowania.

### Części

1. **Transport** (`src/shared/transport.ts`): jeden interfejs z trzema
   działaniami: zapytanie, strumień odpowiedzi i przerwanie. Dziś ekrany
   wołają `/api` w `src/app/lib/api.ts` i `src/app/lib/stream.ts`; te dwa
   miejsca przechodzą na interfejs. Są trzy wykonania:
   - `local`: zwykłe zapytanie, tak jak teraz na komputerze;
   - `relay`: przez pośrednika;
   - `direct`: pod podany adres, na przykład Tailscale albo własny serwer,
     z tym samym parowaniem i szyfrowaniem.
2. **Brama na komputerze** (`electron/remote/`): utrzymuje połączenie z
   pośrednikiem, sprawdza telefon, odszyfrowuje zapytania i podaje je do
   lokalnego `/api`. Przepuszcza tylko trasy z krótkiej listy.
3. **Pośrednik** (`relay/`): mały Cloudflare Worker z Durable Object na każdy
   komputer. Trzyma identyfikatory urządzeń, ich klucze publiczne i tokeny
   powiadomień. Nie zapisuje pakietów.
4. **Aplikacja** (`mobile/`): powłoka Capacitor na Androida i iPhone'a, która
   zawiera zbudowane ekrany. Dodaje skaner, bezpieczny schowek na klucz
   i powiadomienia.

### Parowanie i szyfrowanie

- Każde urządzenie tworzy własną parę kluczy. Prywatny klucz nie opuszcza
  urządzenia: na telefonie leży w Keychain albo Keystore, na komputerze
  w `safeStorage` Electrona.
- Kod QR zawiera adres pośrednika, klucz publiczny komputera i jednorazowy
  sekret. Sześć cyfr jest liczone z obu kluczy, więc podmiana klucza po
  drodze daje różne cyfry.
- Połączenie używa gotowego protokołu Noise z audytowanej biblioteki. Własnej
  kryptografii nie piszemy.
- Każda wiadomość ma numer; powtórzona lub stara jest odrzucana.
- Usunięcie telefonu kasuje jego klucz na komputerze i u pośrednika oraz
  zrywa trwające połączenie.

### Co wolno telefonowi

- Czaty, projekty, plany, pytania, zgody, użycie i wybór modelu: tak.
- Klucze API i logowanie dostawców: tylko na komputerze.
- `!komenda` z telefonu: domyślnie wyłączona, włącznik na komputerze.
- Zgoda na ryzykowne narzędzie z telefonu wymaga odcisku palca albo twarzy.
- Na komputerze można ustawić, że czaty z telefonu nigdy nie działają w trybie
  Auto.

### Powiadomienia

Treść powiadomienia nie przechodzi otwartym tekstem przez Google i Apple.
Wysyłane jest „Sir Code: a chat needs you”, a telefon pobiera szczegóły
szyfrowanym połączeniem. Istniejące miejsce, które dziś wysyła powiadomienia
Windows, dostaje drugi odbiorca.

### Zerwane połączenie

Odpowiedź powstaje na komputerze niezależnie od telefonu, tak jak dziś po
zamknięciu okna. Po powrocie telefon dołącza do trwającej odpowiedzi istniejącą
trasą `/api/chat/live`. Wysyłana wiadomość ma identyfikator, więc ponowienie nie
tworzy drugiej.

## Tryb drugi: wynajęta maszyna (później)

Na maszynie działa ten sam Sir Code bez okna i ta sama brama. Dla telefonu to
po prostu drugi „komputer” na liście. Osobnego projektu wymagają: uruchamianie
i zatrzymywanie maszyny, limit kosztów, kopie danych, oraz to, jak klucze trafiają
na maszynę. Jedyna rzecz do zachowania teraz: brama nie może zależeć od okna
Electrona.

## Kolejność

1. **Zabezpieczenie komputera.** Serwer słucha tylko na tym komputerze (już
   zrobione) i wymaga tajnego klucza sesji także lokalnie, żeby inny program ani
   strona nie mogły wołać `/api`.
2. **Transport** w ekranach, bez zmian w działaniu na komputerze.
3. **Brama, parowanie i pośrednik**, sprawdzane w zwykłej przeglądarce telefonu.
4. **Aplikacja Android**, potem **iPhone**.
5. **Powiadomienia push.**
6. Osobny projekt wynajętej maszyny.

Każdy krok da się wydać sam i po każdym aplikacja na komputerze działa jak
dotąd.

## Jak to sprawdzimy

- Obcy klucz, zużyty kod QR, powtórzony pakiet i usunięty telefon są odrzucane.
- Zapis całego ruchu u pośrednika nie zawiera treści testowej wiadomości.
- Trasa spoza listy jest odrzucana przez bramę.
- Zerwanie sieci w trakcie odpowiedzi: po powrocie tekst jest pełny
  i niepowtórzony.
- Te same ekrany przechodzą testy z transportem `local` i `relay`.

## Czego będzie potrzeba od ciebie

- Konto Cloudflare na pośrednika. Zanim cokolwiek tam trafi, sprawdzimy aktualny
  cennik.
- Android: plik instalacyjny działa bez sklepu; konto Google Play tylko do
  publikacji i darmowy projekt Firebase do powiadomień.
- iPhone: płatne konto Apple Developer i Mac (albo usługa budowania w chmurze).

## Moje decyzje, które możesz zmienić

- Android przed iPhone'em, bo da się go zbudować i zainstalować bez Maca.
- Jeden użytkownik i kilka jego urządzeń, bez kont i haseł.
- Panel przeglądarki, terminal i klucze API nie trafiają na telefon.
- Interfejs telefonu po angielsku, tak jak reszta aplikacji.
