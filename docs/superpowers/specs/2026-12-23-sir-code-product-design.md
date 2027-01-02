# Sir Code dla innych: konta, plany, kredyty i kolejność części

Status: **zatwierdzony 23 grudnia 2026**. Ceny są propozycją do policzenia po pomiarze.
Plany, kredyty i ceny VM zastąpił 1 stycznia 2027 projekt
`2027-01-01-subscription-design.md`.

## Po co

Z Sir Code mają korzystać też inni ludzie. Mają podłączyć najwyżej dwie rzeczy:
**GitHub i AI**. Darmowa część działa na ich kluczu. Kto chce pracy w tle albo VM,
płaci Tobie, a Ty płacisz dostawcom.

## Plany

| | Free | Pro (propozycja: 10 $ / mies.) | Kredyty bez Pro |
|---|---|---|---|
| Czat, narzędzia chmury, te same czaty wszędzie | tak | tak | tak |
| Własny klucz AI | tak | tak | tak |
| Praca po zamknięciu aplikacji, zadania zaplanowane | nie | w cenie, do 100 h / mies. | 1 kredyt / h |
| VM | nie | 600 kredytów / mies. w cenie | tak |
| Pliki w chmurze | 100 MB | 1 GB | 100 MB |

- **PC zostaje darmowy.** Praca w tle i komendy na własnym komputerze nic nie kosztują.
- **Free po zamknięciu aplikacji:** agent kończy bieżący krok, najwyżej 2 minuty,
  zapisuje się i czeka. Po powrocie sam rusza dalej. Nic nie ginie.

## Kredyty: jeden portfel

| Droga | Zysk | Koszt |
|---|---|---|
| **Jeden portfel (wybieram)** | jedno saldo i jeden zakup; AI dojdzie później bez zmian dla użytkownika | trzeba jasno pokazać, co ile kosztuje |
| Osobne kredyty Compute i AI | łatwiej liczyć marżę | dwa salda, a jedno zwykle zostaje niewykorzystane |

- 1 kredyt = 0,01 $. Paczki: 5 $, 10 $ i 25 $.
- Najpierw schodzą kredyty z Pro, które przepadają z końcem miesiąca. Kupione
  zostają.
- Kredyty AI to ostatnia część. Własny klucz działa zawsze, także w Pro.

**Propozycja cen VM**

| Rozmiar | Koszt u Cloudflare, najwyżej | Cena |
|---|---|---|
| 1 CPU, 2 GB | ok. 0,09 $/h | 15 kredytów/h |
| 2 CPU, 4 GB | ok. 0,18 $/h | 30 kredytów/h |
| 4 CPU, 8 GB | ok. 0,36 $/h | 60 kredytów/h |

Przykład dla Pro: z 10 $ odchodzi ok. 1 $ prowizji i najwyżej 3,60 $ za 20 godzin
średniej VM. Zostaje ok. 5,40 $ przed podatkami i kosztem pracy w tle.

**Saldo nie może zejść poniżej zera**

- Start VM rezerwuje kredyty na 10 minut i na zapis plików, potem odnawia
  rezerwację. Rozliczenie jest co do sekundy.
- Ostrzeżenie przychodzi, gdy zostaje 15 minut. Na końcu VM zapisuje pliki i gaśnie.
- Każda VM ma limit kosztu z popupu, a konto limit VM naraz. Ty masz limit
  wydatków całej usługi, po którym nowe VM nie startują.

## Agent wie, co działa

- Serwer przy każdej odpowiedzi podaje agentowi: plan, zaokrąglone saldo i co jest
  teraz dostępne, np. „VM: brak kredytów”.
- Narzędzia, które nie zadziałają, znikają z jego listy. Nie próbuje ich na ślepo.
- To tylko podpowiedź. O dostępie zawsze decyduje serwer przy wywołaniu.

## Agent proponuje Pro albo kredyty

Narzędzie `suggest_upgrade`. Agent podaje wyłącznie powód z listy: `background`,
`vm`, `storage`. Kartę rysuje aplikacja, z prawdziwą ceną, więc model nie może
wymyślić ceny ani obietnicy.

```
Propozycja Sir Code
To zadanie potrwa dłużej. Z Pro skończę je, gdy zamkniesz aplikację.
[ Zobacz Pro ]   [ Nie teraz ]   Nie proponuj więcej
```

Limity pilnuje serwer, a nie prompt:

- najwyżej raz w czacie i raz na 3 dni;
- po dwóch „Nie teraz” 30 dni ciszy; „Nie proponuj więcej” wyłącza na stałe;
- tylko gdy zadanie naprawdę tego potrzebuje, nigdy w odpowiedzi z błędem
  i nigdy osobom, które już to mają;
- odpowiedź zawsze jest pełna. Agent nie przerywa ani nie pogarsza darmowej pracy;
- jeśli zadanie da się zrobić za darmo na sparowanym PC, agent mówi to najpierw.

Gdy użytkownik sam prosi o komendę, pojawia się popup VM. To nie reklama, więc nie
zużywa limitu.

## Płatności

- Sprzedaż na stronie przez pośrednika, który jest formalnym sprzedawcą i rozlicza
  VAT. Kandydat: Paddle, 5% + 0,50 $ według porównań. Lemon Squeezy podobno
  zamyka się w marcu 2027.
- Aplikacja ze sklepu Google Play podlega jego zasadom i opłatom: według bloga
  Google od 10%, plus 5% przy ich płatnościach. Decyzja przed publikacją w Play.
- Serwer dodaje kredyty tylko po podpisanym powiadomieniu od pośrednika, a każde
  liczy raz. Księga jest dopisywana, nigdy zmieniana.
- Zwrot pieniędzy odbiera niewykorzystane kredyty. Anulowane Pro działa do końca
  opłaconego okresu.

## Dostawca VM

**Zmiana:** Daytona odpada jako pierwszy wybór. Jej regulamin wymienia odsprzedaż
wśród zakazów, więc trzeba by pisemnej zgody. Pierwszy kandydat to **Cloudflare
Containers**: to samo konto co usługa, więc jeden dostawca mniej. Do sprawdzenia
przed częścią 3: regulamin, zmiana CPU i pamięci przy każdym starcie, zapis
dysku. Jeśli rozmiary będą stałe, popup pokaże trzy z tabeli.

## Co to znaczy dla Ciebie

- **Budowa i testy: 0 $.** Przed sprzedażą i VM potrzebny jest płatny plan
  Cloudflare, od 5 $ miesięcznie. Darmowy limit jest wspólny dla wszystkich,
  a kontenery w ogóle go nie obejmują.
- Przechowujesz cudze czaty i klucze. Przed otwarciem dla obcych muszą być:
  polityka prywatności, regulamin, eksport danych i usuwanie konta.
- Sprzedaż oznacza podatki i formalności. Sprawdź je z księgowym.

## Kolejność części

1. **Wspólna usługa:** logowanie GitHubem, własny klucz AI, czaty na telefonie.
   Tylko Free. Osobny projekt: `2026-12-23-cloud-agent-design.md`
2. **Plany i portfel:** Pro, praca w tle, powiadomienia, kredyty, płatności, propozycje
3. **VM:** popup, rozmiary, usypianie, zapis plików
4. **GitHub:** wybór repo, gałąź, podgląd zmian, PR
5. **Środowisko przy nowym czacie:** to urządzenie, chmura, inne urządzenie (QR),
   oraz miejsce zapisu plików; chmura także na PC
6. **Kredyty AI** z tego samego portfela

Każda część dostaje własny projekt i plan.

## Czego unikamy

- Rachunku, którego nie pokrywa saldo.
- Agenta, który namawia zamiast pomagać.
- Płatnej wersji tego, co na PC jest dziś darmowe.
