# Smart tool search — krótki projekt

## Po co

`search_tools` dziś liczy tylko słowa z nazwy, kategorii i opisu. Agent, który pisze „take a picture of the page”, nie znajduje `web_screenshot`. Chcemy, żeby agent znajdował narzędzie po tym, co chce zrobić, po słowach kluczowych albo po nazwie, którą zgaduje — i żeby to działało szybko także na słabym komputerze.

## Cele

- Każde narzędzie z katalogu ma 3–8 angielskich słów kluczowych (synonimy, typowe sformułowania).
- `search_tools` przyjmuje dowolne z: opisu zadania (`query`), słów kluczowych (`keywords`), zgadywanych nazw narzędzi (`names`, np. `page_capture`, `screenshot_capture`), oraz `limit` (1–20, domyślnie 8). Może podać kilka naraz.
- Opis narzędzia mówi, żeby pisać po angielsku, i podaje przykłady wszystkich trzech sposobów.
- Wyszukiwanie mieszane: wynik słowny + podobieństwo znaczeniowe z małego modelu embeddingów `Xenova/all-MiniLM-L6-v2` (skwantyzowany, ok. 23 MB), uruchamianego w usłudze desktopowej.
- Limit czasu dla modelu: 400 ms. Spóźnienie, brak modelu, wyłączone ustawienie albo niedziałająca usługa → wynik z samego wyszukiwania słownego, bez błędu.

## Poza zakresem

- Model wielojęzyczny (wybrany angielski; agent pyta po angielsku).
- Embeddingi dla czegokolwiek poza narzędziami.

## Anty-cele

- Wyszukiwarka nie może czekać na pobieranie modelu ani blokować odpowiedzi agenta.
- Słabe trafienia nie mogą być włączane hurtem (zasada z przeglądu: każde trafienie zostaje włączone do końca rozmowy).

## Podejścia

1. **Model w usłudze desktopowej, wektory narzędzi w jej pamięci (wybrane).** Jak OCR: pakiet ładowany leniwie, plik modelu w `.sircode/models/embeddings`. Worker wysyła zapytanie i teksty narzędzi; usługa trzyma wektory narzędzi po hashu tekstu. Działa offline po pierwszym pobraniu.
2. Model w Workerze — odrzucone: Worker nie ma dostępu do plików ani natywnego ONNX, a każdy start liczyłby wektory od nowa.
3. Zewnętrzne API embeddingów — odrzucone: wymaga klucza i sieci, a celem jest szybkość lokalnie.

## Decyzje

- Słowa kluczowe w osobnym module `src/worker/toolKeywords.ts` (nazwa → lista), nie w schemacie wysyłanym do modelu; test pilnuje, że każde narzędzie katalogu ma co najmniej 3.
- Słowa kluczowe ważą jak nazwa (×3). `names` dopasowuje do nazw narzędzi po słowach nazwy (`page_capture` → „page”, „capture”).
- Model pobiera się przy pierwszym użyciu, bez pytania; to zapytanie idzie ścieżką słowną. Przy starcie usługi model ładuje się w tle, jeśli plik już jest.
- Ustawienie „Smart tool search” w Ustawieniach → General, domyślnie włączone, z informacją o rozmiarze modelu.
- Ten sam mechanizm dla pomocników (z ich ukrytymi kategoriami).

## Dla budowniczego

- Dokładne wagi łączenia wyniku słownego i podobieństwa oraz próg podobieństwa — ustalić testami: „take a picture of the page” → `web_screenshot` w pierwszej trójce; „go to page” bez narzędzi historii i kolejki.
