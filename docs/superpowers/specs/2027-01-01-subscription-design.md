# Guest, konto i pakiety Plus oraz Pro

Status: **kierunek zatwierdzony. Start jako Guest, konta i Guest na telefonie są
zbudowane, pakiety nie.** Zamówiony 1 stycznia 2027, tego samego dnia rozszerzony przez
właściciela o obrazy i VM. Zastępuje plany, kredyty i ceny VM z
`2026-12-23-sir-code-product-design.md`.

## Co chce właściciel

- Zaczynasz jako **Guest** albo z **kontem**.
- Guest może sam podłączyć wszystkie usługi. Osoba z kontem też.
- Z kontem można kupić od nas **Plus** albo **Pro**. Pakiet daje **modele AI,
  obrazy i pracę przy wyłączonym komputerze (VM)**, bez własnych kluczy.
- **Plus: 10 $ miesięcznie. Pro: 20 $ miesięcznie.**
- Limity na 5 godzin, tydzień i miesiąc.
- To będzie pozycja, która dziś w menu modeli nazywa się „Built-in”.

## Kto co ma

| | Guest | Konto bez pakietu | Plus / Pro |
|---|---|---|---|
| Własne klucze AI, obrazów, głosu, OCR, szukania, konektory | tak | tak | tak |
| Modele AI i obrazy od nas | nie | nie | **tak** |
| Te same czaty na urządzeniach | Wi‑Fi albo własna chmura | w chmurze konta | w chmurze konta |
| Telefon bez komputera | agent w telefonie, na własnym kluczu | agent w chmurze, na własnym kluczu | agent w chmurze, na naszych modelach |
| Praca przy wyłączonym PC, sam czat | na własnym serwerze | 2 minuty po wyjściu, potem po powrocie | **do końca zadania** |
| Praca przy wyłączonym PC, kod i komendy | na własnym serwerze | na własnym serwerze | **na VM od nas** |

Pakiet niczego nie zabiera: własny klucz działa zawsze i nie ma naszych limitów.

### Guest na telefonie

**Zbudowane.** Bez tego telefon bez komputera wymagał konta, a to nie zgadza się
z „Guest podłącza wszystko sam”.

| Droga | Zysk | Koszt |
|---|---|---|
| **Agent w samym telefonie (wybór)** | nic nie trafia do nas, działa bez uruchomionej usługi, nic nas nie kosztuje | odpowiedź zatrzymuje się, gdy Android uśpi aplikację |
| Bezimienne miejsce w naszej chmurze | szybkie do zrobienia, odpowiedź trwa dłużej | Guest miał nie mieć chmury; płacimy za każdego i łatwo to nadużyć |
| Tylko z własnym komputerem | już działa | bez komputera Guest nie ma nic |

To ten sam serwer czatów co w chmurze, uruchomiony w telefonie na jego własnej
bazie (SQLite w pamięci strony, z drugą kopią w plikach aplikacji). Żądania idą
przez część natywną, bo dostawcy AI nie odpowiadają stronom w przeglądarce.

Gość, który się zaloguje, może zabrać czaty: do konta idzie kopia z obrazami,
plikami i projektami. Klucze, pamięć i ustawienia zostają u gościa.

Czego jeszcze nie ma: synchronizacji gościa z telefonu przez Wi‑Fi albo własną
chmurę. Bez konta zgubiony telefon to zgubione czaty; można je eksportować.

### Własny serwer

Sir Code bez okna na Linuksie użytkownika. Telefon i komputer łączą się z nim
kodem, tak jak dziś telefon z komputerem. Nie ma wtedy osobnego „trybu VM” dla
Guesta: to po prostu komputer, który jest zawsze włączony.

## Najpierw: czego nie wolno

Dziś „Built-in” działa na kluczu OpenCode Go właściciela. **Na tym nie da się
oprzeć subskrypcji.** Regulamin OpenCode (wersja z 25 listopada 2026) zabrania
odsprzedaży, udostępniania klucza i konta oraz używania usługi „on behalf of or for
the benefit of any third party” bez pisemnej zgody. Tak samo odpadają plany ChatGPT
i Claude.

| Skąd brać modele | Zysk | Koszt |
|---|---|---|
| **Płatne API dostawców, płacone za token (wybór)** | wolno, da się policzyć, przewidywalne | cena katalogowa |
| Pośrednik, np. OpenRouter | jeden klucz do wielu modeli | ich prowizja; trzeba sprawdzić regulamin |
| Pisemna zgoda OpenCode | najtańsze modele | zależy od nich, mogą cofnąć |

Warunki każdego dostawcy trzeba przeczytać przed podpięciem: czy wolno budować na
nim usługę dla innych i co trzeba napisać użytkownikom.

## Ile z tego zostaje

Paddle bierze 5% + 0,50 $ od płatności. Przy cenach **bez** VAT:

| | Plus | Pro |
|---|---|---|
| Cena | 10,00 $ | 20,00 $ |
| Prowizja | 1,00 $ | 1,50 $ |
| Najwyżej na modele, obrazy i VM w miesiącu | **6,00 $** | **13,00 $** |
| Zostaje, gdy ktoś zużyje wszystko | 3,00 $ | 5,50 $ |

Z tego idzie jeszcze serwer, zwroty, oszustwa i podatek dochodowy. Te kwoty
to **mój wybór**, do zmiany przez właściciela. Na cenniku VAT jest doliczany albo
wliczony: to trzeba zdecydować, bo przy 23% wliczonym z 10 $ zostaje 8,13 $.

## Jedna pula na wszystko

| Droga | Zysk | Koszt |
|---|---|---|
| **Jedna pula na AI, obrazy i VM (wybór)** | każdy używa jej, jak chce; nigdy nie wydamy więcej niż 6 $ i 13 $ | długa praca VM zostawia mniej na AI |
| Osobno: tokeny, sztuki obrazów, godziny VM | łatwo napisać w cenniku | trzy limity do pilnowania, a niewykorzystane przepadają |
| Dokupowane kredyty | można przekroczyć pakiet | drugi portfel i zwroty; na start ich nie ma |

Na ile to starcza, gdy **cała** pula idzie na jedną rzecz. Ceny katalogowe
Cloudflare z grudnia 2026:

| | Koszt u nas | Plus, 6 $ | Pro, 13 $ |
|---|---|---|---|
| Krok agenta, szybki model (GLM‑5.3‑flash) | 0,002 $ | 3000 | 6500 |
| Krok agenta, mocny model (GLM‑5.3) | 0,018 $ | 340 | 740 |
| Obraz 1024×1024, FLUX.2 klein 9B | 0,015 $ | 400 | 870 |
| Mała VM: 1 CPU, 2 GB | do 0,09 $/h | 65 h | 140 h |
| Średnia VM: 2 CPU, 4 GB | do 0,18 $/h | 33 h | 71 h |

Krok to 40 tys. tokenów z pamięci podręcznej, 2 tys. nowych i tysiąc odpowiedzi. VM
jest policzona z procesorem zajętym przez cały czas. Cloudflare liczy procesor
tylko, gdy pracuje, więc zwykle wyjdzie taniej.

## VM w pakiecie

- Agent pyta „Uruchomić VM?”. Okno pokazuje rozmiar i ile procent limitu zabiera
  godzina. Plus zaczyna od małej, Pro od średniej.
- Zasypia po 10 minutach bez pracy i wtedy nic nie kosztuje.
- Pliki zostają w zapisie dysku, najdłużej 30 dni od ostatniego użycia. Kod
  trafia też na GitHuba użytkownika.
- Przy końcu limitu VM zapisuje pliki i gaśnie, a czat mówi, kiedy ruszy dalej.
- Zakaz kopania kryptowalut, VPN i proxy. Pilnuje tego limit i blokada wyjść.

## Limity

Liczą się w pieniądzach, które płacimy, a nie w wiadomościach. Tani model starcza
więc na dużo dłużej niż drogi.

| Okno | Część miesiąca | Plus | Pro | Kiedy się odnawia |
|---|---|---|---|---|
| 5 godzin | 20% | 1,20 $ | 2,60 $ | 5 godzin po pierwszej wiadomości |
| Tydzień | 50% | 3,00 $ | 6,50 $ | 7 dni po pierwszej wiadomości |
| Miesiąc | 100% | 6,00 $ | 13,00 $ | w dniu płatności |

Takie same części ma OpenCode Go. Użytkownik widzi **procenty i godzinę
odnowienia**, a nie dolary: tak jak dziś w oknie zużycia.

- **Przed odpowiedzią** serwer rezerwuje jej największy możliwy koszt: wejście oraz
  ustawiony limit wyjścia. Po odpowiedzi zostaje prawdziwy koszt. Dzięki temu
  kilka czatów naraz nie przebije limitu.
- **Długa praca agenta** rezerwuje po jednym kroku. Gdy limit kończy się w środku,
  krok się kończy, praca zostaje zapisana, a czat mówi, kiedy ruszy dalej.
- Karta przy limicie: `Poczekaj do 18:40`, `Użyj własnego klucza`, a w Plus także
  `Przejdź na Pro`. Własny klucz nigdy nie ma naszych limitów.
- Ostrzeżenie przychodzi raz, przy 80%.

## Modele

- **Plus i Pro mają te same modele.** Różni je ilość. Prościej i uczciwiej.
- Lista jest krótka: jeden szybki, jeden zwykły do kodu, jeden mocny i jeden, który
  robi obrazy. Nazwy i ceny wybierzemy tuż przed startem, bo się zmieniają.
- Przy każdym modelu widać, jak szybko zużywa limit: `1×`, `4×`, `12×`.
- Tryby Fast i persistent są tylko na własnym kluczu. Zjadłyby miesiąc w godzinę.

## Jak to działa

```
Apka na PC ──┐                        ┌── dostawca A
             ├─ HTTPS + token konta ─ usługa Sir Code ─┤
Telefon ─────┘      (Account)         └── dostawca B
```

1. Potrzebne jest konto. Guest widzi przy subskrypcji „Najpierw załóż konto”.
2. Apka wysyła rozmowę do naszej usługi, a usługa z naszym kluczem do dostawcy.
   Odpowiedź płynie z powrotem na żywo. Nasz klucz nigdy nie trafia do apki.
3. Gdy komputer jest włączony, agent i narzędzia działają na nim jak dotąd. Zmienia
   się tylko adres, pod którym jest model. Gdy jest wyłączony, pracuje agent
   w chmurze, a komendy idą na VM.
4. Obiekt `Account` trzyma plan, trzy okna i rezerwacje, więc dwa urządzenia
   nie policzą się osobno.
5. Usługa nie zapisuje treści rozmów z tej drogi, tylko datę, model, liczbę
   tokenów i koszt.

Darmowy plan Cloudflare na to nie wystarczy: 10 ms procesora na żądanie i 100 000
żądań dziennie dla wszystkich. Potrzebny jest Workers Paid, od 5 $ miesięcznie.

## Płatności

| Droga | Zysk | Koszt |
|---|---|---|
| **Paddle jako sprzedawca (wybór)** | rozlicza VAT w każdym kraju, faktury i zwroty | 5% + 0,50 $; najpierw sprawdzają sprzedawcę |
| Stripe sam | niższa prowizja | VAT w całej UE jest na głowie właściciela |
| Lemon Squeezy, Polar | podobne do Paddle | właściciel nie ma konta; porównać przed startem |

- Zakup otwiera się w przeglądarce. Karta nigdy nie przechodzi przez Sir Code.
- O planie decyduje wyłącznie podpisana wiadomość od Paddle do usługi. Każda liczy
  się raz, także gdy przyjdzie dwa razy albo nie po kolei.
- Zmiana na Pro działa od razu i dopłaca się różnicę. Zmiana na Plus i rezygnacja
  działają od końca opłaconego miesiąca.
- Nieudana płatność: 7 dni na poprawkę, potem plan znika. Czaty i konto zostają.
- Usunięcie konta anuluje też subskrypcję i mówi o tym przed potwierdzeniem.
- Zwrot: 14 dni, jeśli zużyto mniej niż 10% miesiąca. W UE prawo do odstąpienia
  wymaga osobnej zgody przy zakupie; **to musi sprawdzić prawnik albo księgowy.**

## Co musi być, zanim ktoś zapłaci

- Limit wydatków całej usługi na dzień u nas i u dostawcy. Po nim plan mówi
  „chwilowo niedostępne”, a właściciel dostaje mail.
- Jedno konto = jedna osoba. Stałe zużycie 24 godziny na dobę z wielu miejsc
  zatrzymuje plan do wyjaśnienia.
- Bez darmowego okresu próbnego na start: to główna droga nadużyć.
- Regulamin, polityka prywatności, adres do kontaktu, wiek użytkownika i działalność
  gospodarcza właściciela albo sprawdzenie, że nie jest potrzebna.
- **Obrazy: zgoda Paddle.** Ich strona pomocy (13 kwietnia 2026) zakazuje deepfake'ów,
  podmiany twarzy i używania czyjegoś wizerunku bez zgody, a generowanie ludzkich
  twarzy ma jako kategorię, którą sprawdzają osobno. Trzeba to napisać we
  wniosku. Odmowa nie blokuje reszty: pakiet rusza wtedy bez obrazów.
- **VM: pisemna zgoda Cloudflare.** Ich umowa zakazuje sprzedaży dostępu do usług
  osobom trzecim bez zgody na piśmie, a o VM dla klientów naszej aplikacji nie
  mówi nic wprost. Nowa wersja umowy obowiązuje od 15 stycznia 2027 i trzeba ją
  przeczytać. Tak samo warunki każdego modelu.
- Filtr treści u dostawców i zgłaszanie nadużyć. Głos na razie zostaje na
  własnym kluczu.

## Co się zmieni w apce

- „Built-in” w menu modeli zmienia nazwę na **Sir Code**. Bez planu pokazuje
  „Plus, od 10 $” i „własny klucz”.
- Settings → Account dostaje plan, trzy paski z godziną odnowienia, zmianę planu
  i link do faktur.
- Kto dziś ma własny klucz w „Built-in”, zachowuje go: przejdzie on do zwykłych
  dostawców. Nic nie znika po aktualizacji.

## Kolejność

Każdy punkt to osobny kawałek pracy i działa sam.

1. ~~**Guest na telefonie** na własnym kluczu.~~ Zrobione. Nie potrzebuje usługi,
   płatności ani zgód.
2. ~~Przenoszenie czatów gościa do konta.~~ Zrobione. Uruchomienie kont, najpierw
   tylko dla właściciela: kod jest gotowy, czeka na jego zgodę i sposób logowania.
3. Licznik i trzy okna w `Account`, z testami na rezerwacje i dwa urządzenia naraz.
4. Modele i obrazy od nas przez tę usługę, tylko dla właściciela, z twardym limitem.
5. Ekrany: pakiet, paski, karta przy limicie.
6. VM z oknem zgody i zapis na GitHuba.
7. Własny serwer: Sir Code bez okna na Linuksie.
8. Paddle w trybie testowym, potem prawdziwy zakup przez właściciela.
9. Kilka zaproszonych osób przez miesiąc. Dopiero wtedy ceny i limity na stałe.

## Do decyzji właściciela

1. Ceny z VAT w środku czy VAT doliczany?
2. Czy 6 $ i 13 $ na modele, obrazy i VM razem to dobry podział?
3. Od jakiego dostawcy zacząć?
