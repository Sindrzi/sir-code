# Guest albo konto, i te same czaty na wielu urządzeniach

Status: **zamówione przez właściciela 1 stycznia 2027.** Miejsca oznaczone
„wybór” to decyzje wykonawcy; właściciel może je zmienić.

## Co chce właściciel

- Przy pierwszym starcie: **Continue as Guest** albo **Create account**.
- Guest działa jak dotąd. Czaty są na komputerze, bez chmury Sir Code. Może
  synchronizować przez Wi‑Fi albo podpiąć własną chmurę.
- Konto: logowanie przez Google, e-mail albo Apple. Zapis w naszej bazie (baza
  dojdzie później). Czaty są wtedy w chmurze.
- Profil zakłada każdy. Konto można założyć także później, w Settings.

## Start

1. Ekran wyboru: konto albo Guest.
2. Profil. **Wybór:** imię jest wymagane, reszta pytań dalej ma „Skip”.
   Z konta Google albo Apple imię wpisuje się samo i można je zmienić.

Kto używał już apki, nie widzi ekranu wyboru. Konto ma w Settings → Account.
Gdy wersja nie zna adresu usługi, przycisk konta jest wyłączony i mówi to wprost.

## Jedna synchronizacja, pięć miejsc

| Miejsce | Dla kogo | Klucz |
|---|---|---|
| Konto Sir Code | konto | klucz konta, daje go usługa |
| Ta sama sieć Wi‑Fi | Guest | jest w kodzie parowania |
| Folder (np. Dysku Google, OneDrive, iCloud, Dropboksa, Syncthing) | Guest | hasło użytkownika |
| WebDAV (Nextcloud i podobne) | Guest | hasło użytkownika |
| S3 (Cloudflare R2, MinIO, B2 i podobne) | Guest | hasło użytkownika |

Folder załatwia Dysk Google, OneDrive i iCloud bez rejestracji aplikacji u tych
firm: ich programy i tak synchronizują foldery.

**Rozważone drogi**

| Droga | Zysk | Koszt |
|---|---|---|
| **Jeden czat = jeden zaszyfrowany plik (wybór)** | ten sam kod dla każdego miejsca; mamy już format pliku czatu | zmiana w długim czacie wysyła cały plik |
| Dziennik pojedynczych zmian | małe przesyłki | osobny serwer z logiką, nie zadziała na WebDAV ani w folderze |
| Cała baza jako plik | proste | dwa komputery naraz niszczą sobie dane |

## Zasady

- Przed wysłaniem czat jest pakowany i szyfrowany (AES‑256‑GCM). Nazwy plików to
  skróty z kluczem, więc miejsce nie zna nawet identyfikatorów czatów.
- **Nigdy nie idą:** klucze API, sekrety, połączenia, zgody, foldery i pliki
  projektu. Idą: wiadomości, obrazy w nich, nazwa, model, przypięcie i nazwa projektu.
- Zmiana po obu stronach naraz: gdy jedna zawiera drugą, wygrywa pełniejsza. Gdy
  rozeszły się, zostają **oba** czaty, jeden jako kopia z nazwą urządzenia.
- Usunięcie idzie dalej, ale nowsza wiadomość wygrywa z usunięciem. Brak pliku
  w miejscu to nie usunięcie: czat zostaje i jest wysyłany ponownie.
- Czat, który właśnie pracuje, czeka do następnej rundy.
- Runda co minutę, a gdy okno jest ukryte, co pięć minut.
- Konto: usługa zna klucz konta, więc **może czytać** te czaty. Tak samo działa
  później agent na telefonie. Apka mówi to przy zakładaniu konta. Pozostałe
  miejsca niczego nie przeczytają.

## Konto w usłudze

- Obiekt `Desk` trzyma konta i trwające logowania, a każde konto ma własny obiekt
  `Account` z urządzeniami i czatami. To baza SQLite w Durable Objects; osobna baza
  nie jest potrzebna. Agent w chmurze (`Brain`) jest osobno.
- **Google, Apple:** przeglądarka systemowa → usługa → powrót na `127.0.0.1`
  z kodem na jeden raz. Kod działa tylko z sekretem, który ma ta apka (PKCE).
- **E-mail:** kod z 6 cyfr, 10 minut, 5 prób. Wysyła go dostawca poczty (Resend).
- Ten sam potwierdzony e-mail to jedno konto, ale tylko gdy dostawca naprawdę
  ręczy za adres: kod z maila, Gmail albo firmowy Google.
- Usługa trzyma: identyfikator u dostawcy, e-mail, imię, urządzenia, czaty. Token
  urządzenia trzyma tylko jako skrót.
- Settings → Account: urządzenia, wylogowanie, usunięcie konta ze wszystkim.
- Limity konta: 25 MB na czat, 100 MB razem, 20 urządzeń, 3000 zapisów dziennie.
- `INVITED`: puste nie wpuszcza nikogo, `*` wpuszcza wszystkich, inaczej lista adresów.
- Adres usługi stoi w `package.json` w polu `service`. Puste pole: konta są zamknięte.

## Czego nie ma w tej części

- Subskrypcja: osobny plan `2027-01-01-subscription-design.md`.
- Telefon bez komputera: części 6–10 planu `2026-12-23-cloud-1-shared-service.md`.
  Logowanie z tej części zastępuje tam GitHuba.
