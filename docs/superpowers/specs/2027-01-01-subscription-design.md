# Subskrypcja Sir Code: AI w cenie, Plus i Pro

Status: **plan, nic z tego nie jest zbudowane.** Zamówiony 1 stycznia 2027.
Zastępuje plany z `2026-12-23-sir-code-product-design.md` (jeden Pro za 10 $).
VM i praca w tle z tamtego projektu zostają osobną sprawą.

## Co chce właściciel

- Subskrypcja daje AI bez własnego klucza.
- **Plus: 10 $ miesięcznie. Pro: 20 $ miesięcznie.**
- Limity na 5 godzin, tydzień i miesiąc.
- To będzie pozycja, która dziś w menu modeli nazywa się „Built-in”.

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
| Najwyżej na modele w miesiącu | **6,00 $** | **13,00 $** |
| Zostaje, gdy ktoś zużyje wszystko | 3,00 $ | 5,50 $ |

Z tego idzie jeszcze serwer, zwroty, oszustwa i podatek dochodowy. Kwoty na modele
to **mój wybór**, do zmiany przez właściciela. Na cenniku VAT jest doliczany albo
wliczony: to trzeba zdecydować, bo przy 23% wliczonym z 10 $ zostaje 8,13 $.

## Limity

Liczą się w pieniądzach, które płacimy za modele, a nie w wiadomościach. Tani model
starcza więc na dużo dłużej niż drogi.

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
- Lista jest krótka: jeden szybki, jeden zwykły do kodu, jeden mocny, oraz model do
  obrazów w tekście. Nazwy i ceny wybierzemy tuż przed startem, bo się zmieniają.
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
3. Agent i narzędzia działają jak dotąd na komputerze. Zmienia się tylko adres,
   pod którym jest model.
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
- Filtr treści u dostawców i zgłaszanie nadużyć. Paddle nie pozwala m.in. na
  deepfake i podmianę twarzy, więc obrazy i głos **nie wchodzą** do subskrypcji.

## Co się zmieni w apce

- „Built-in” w menu modeli zmienia nazwę na **Sir Code**. Bez planu pokazuje
  „Plus, od 10 $” i „własny klucz”.
- Settings → Account dostaje plan, trzy paski z godziną odnowienia, zmianę planu
  i link do faktur.
- Kto dziś ma własny klucz w „Built-in”, zachowuje go: przejdzie on do zwykłych
  dostawców. Nic nie znika po aktualizacji.

## Kolejność

1. Konta działają u prawdziwych osób (ta część jest gotowa, czeka na uruchomienie).
2. Licznik i trzy okna w `Account`, z testami na rezerwacje i dwa urządzenia naraz.
3. Przekazywanie rozmów do jednego dostawcy, tylko dla właściciela, z twardym limitem.
4. Ekrany: plan, paski, karta przy limicie.
5. Paddle w trybie testowym, potem prawdziwy zakup przez właściciela.
6. Kilka zaproszonych osób przez miesiąc. Dopiero wtedy ceny i limity na stałe.

## Do decyzji właściciela

1. Ceny z VAT w środku czy VAT doliczany?
2. Czy 6 $ i 13 $ na modele to dobry podział?
3. Od jakiego dostawcy zacząć?
