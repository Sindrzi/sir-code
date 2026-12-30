# Katalog narzędzi: agent rozwija kategorie i szuka narzędzi zamiast dostawać wszystkie naraz

## Po co

Agent dostaje dziś w każdym zapytaniu wszystkie 133 narzędzia: ~29 tys. tokenów samych schematów
(`TOOLS` w `src/worker/tools.ts`), do tego ~5 tys. tokenów wskazówek (`toolsGuide` w
`src/worker/toolGuide.ts`). Tak samo pomocnicy (`src/worker/subagents.ts`). Każda nowa integracja —
computer use, przeglądarka zewnętrzna, wtyczki, MCP z setkami narzędzi — dokłada do tego kosztu i
rozmywa wybór narzędzia. Użytkownik chce, żeby agent miał od razu tylko najczęstsze narzędzia i spis
kategorii, a resztę rozwijał lub wyszukiwał, kiedy jej potrzebuje.

Sukces: zwykła rozmowa wysyła do modelu kilka tysięcy tokenów narzędzi zamiast ~34 tys., a agent
nadal sam znajduje i używa każdego narzędzia, którego potrzebuje, bez pytania człowieka.

## Cele

- Rdzeń narzędzi zawsze dostępny (~15 narzędzi, ~3,5 tys. tokenów), reszta w kategoriach.
- W prompcie krótki spis kategorii: nazwa, opis, liczba narzędzi, kilka najczęstszych nazw. Częste
  kategorie wypisane, rzadkie zwinięte w jedną linię „Więcej: …”.
- `open_tools` — rozwija kategorię (lub podkategorię): zwraca listę jej narzędzi z jednolinijkowymi
  opisami i włącza je jako prawdziwe narzędzia od następnego kroku modelu.
- `search_tools` — wyszukuje narzędzia po zapytaniu w całym katalogu (nazwa, opis, kategoria): zwraca
  najlepsze trafienia z opisami i kategorią i włącza znalezione narzędzia od następnego kroku.
- Rozwinięte kategorie i znalezione narzędzia zostają włączone do końca rozmowy.
- Wskazówki do kategorii (część `toolsGuide`) trafiają do kontekstu dopiero razem z kategorią.
- Każde źródło narzędzi — wbudowane, Chrome (`browser_*`), computer use, a później wtyczki i MCP — jest
  w katalogu jako kategoria z opisem, a jego narzędzia jako jej zawartość.
- Pomocnicy działają na tym samym katalogu.
- Kolejność w spisie: częstość użycia narzędzi w czatach tego użytkownika; przy braku danych stała
  kolejność domyślna.
- W UI: karta wywołania `open_tools`/`search_tools` czytelna („Rozwinięto: Przeglądarka”, „Znaleziono 5
  narzędzi”); w Ustawieniach można przypiąć kategorię jako zawsze rozwiniętą.

## Nie-cele

- Obsługa MCP i wtyczek jako takich (ich jeszcze nie ma w serwerze). Katalog ma tylko przyjąć je
  później bez zmian w mechanizmie.
- Zmiana działania samych narzędzi, ich nazw czy schematów.
- Funkcje przeglądarki z wcześniejszej propozycji (odłożone przez użytkownika).

## Anty-cele (porażka, nawet jeśli technicznie działa)

- Agent pyta człowieka „czy mam rozwinąć przeglądarkę?” albo odmawia, bo „nie ma takiego narzędzia”,
  gdy narzędzie jest w katalogu.
- Agent rozwija wszystko na starcie, przez co oszczędność znika.
- Wywołanie narzędzia, które istnieje w katalogu, ale nie było rozwinięte, kończy się błędem.
- Zgoda na ryzykowne narzędzie (`needsApproval`) da się obejść przez katalog.

## Ograniczenia

- API w stylu OpenAI (`complete()` w `src/worker/ai.ts`, pole `tools`), modele DeepSeek/GLM/SubQ przez
  OpenCode Go oraz dostawcy własni. Lista `tools` może się zmieniać między krokami jednej odpowiedzi.
- Pamięć podręczna modelu opiera się na prefiksie zapytania; zmiana listy narzędzi unieważnia ją od tego
  miejsca. Dlatego kolejność narzędzi ma być stabilna: rdzeń, potem włączone narzędzia w kolejności
  włączenia, nigdy przetasowane.
- Stan włączonych narzędzi trzymamy w nowej kolumnie rozmowy (patrz Ustalenia), bo historia czytana
  przy odpowiedzi jest ucięta i kompaktowana — odtwarzanie z wiadomości gubiłoby stare rozwinięcia.
- Testy w `tests/` (bun test), czysta logika w małych modułach, jak w poprzednim planie.

## Podejścia

1. **Prawdziwe narzędzia po rozwinięciu (wybrane).** `open_tools`/`search_tools` dopisują schematy
   do pola `tools` od następnego kroku. Model woła je natywnie, z walidacją argumentów, tak jak dziś.
   Koszt: pamięć podręczna traci ważność raz przy każdym rozwinięciu.
2. **Jedno ogólne `call_tool(name, args)`.** Schematy trafiają do modelu tekstem, lista `tools` się nie
   zmienia, pamięć podręczna zostaje. Koszt: modele częściej mylą argumenty, a karty w UI i zgody
   musiałyby rozpakowywać wywołanie.
3. **Wszystko naraz, tylko krótsze opisy.** Najprostsze, ale nie skaluje się na MCP i nie spełnia celu.

Wybór: 1 — decyzja asystenta, bo użytkownik mówi o efekcie, nie o sposobie; trafność wywołań jest
ważniejsza niż jednorazowa utrata pamięci podręcznej.

## Ustalenia

- Rdzeń (propozycja asystenta): `ask_questions`, `todo_write`, `read_skill`, `list_files`,
  `find_files`, `read_file`, `read_many`, `write_file`, `edit_file`, `edit_many`, `grep`,
  `run_command`, `web_search`, `fetch_url`, `attach_file` oraz `open_tools` i `search_tools`.
- Kategorie startowe (propozycja asystenta, podział z obecnych narzędzi): files+ (pozostałe narzędzia
  plików), system (http, porty, git, schowek, procesy), browser (przeglądarka w panelu `web_*`,
  `preview_*`), chrome (`browser_*`), computer (`computer_use_*`), terminal, artifacts, media (obrazy,
  mowa), memory (fakty, notatki, historia), chats (czaty, kolejka), subagents. Podkategorie tam, gdzie
  kategoria ma >12 narzędzi.
- Wywołanie narzędzia z katalogu, które nie było włączone: serwer je wykonuje (z tymi samymi zgodami) i
  od razu włącza jego kategorię; agent nie dostaje błędu.
- `search_tools` zwraca do 8 trafień; dopasowanie po słowach w nazwie, opisie i nazwie kategorii
  (ten sam styl punktacji co `matchScore` w `src/app/lib/searchIndex.ts`).

## Decyzje asystenta po sprawdzeniu przez budowniczego

- **Trwałość:** nowa kolumna `conversations.tool_state` (JSON: włączone kategorie i pojedyncze
  narzędzia w kolejności włączenia, oraz zamrożona kolejność spisu). Zapis przy każdym rozwinięciu.
  Kompaktowanie, utrata starych wiadomości z okna historii, edycja i ponowienie odpowiedzi niczego nie
  wyłączają — to, co raz włączone w rozmowie, zostaje. Koszt pomyłki: kilka zbędnych schematów w
  długiej rozmowie.
- **Pomocnicy:** startują z rdzeniem, przypiętymi kategoriami i kategoriami, które rodzic poda przy
  uruchomieniu (opcjonalne pole w `spawn_subagent`); sami mogą rozwijać dalej, ich stan jest ich
  własny (osobna rozmowa) i nie wraca do rodzica.
- **Niedostępne kategorie:** zawsze w spisie, żeby prefiks był stały. `open_tools`/`search_tools` dla
  kategorii, która teraz nie zadziała (brak rozszerzenia Chrome, brak computer use, narzędzia czatów u
  pomocnika), zwraca jasny powód i jak to naprawić, zamiast włączać narzędzia, które i tak zawiodą.
- **Kolejność spisu:** liczona z częstości użycia przy tworzeniu rozmowy i zamrożona w `tool_state`;
  nowa rozmowa dostaje świeżą kolejność. Stabilność pamięci podręcznej wygrywa ze świeżością.

## Zostawione budowniczemu

- Dokładny podział na podkategorie i jednolinijkowe opisy.
- Jak liczyć częstość użycia (z zapisanych `tools` wiadomości) i jak często ją odświeżać.
- Gdzie w Ustawieniach stoi przypinanie kategorii.
- Jak podzielić `toolsGuide` na część ogólną i części kategorii.
