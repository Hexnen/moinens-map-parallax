# Moinen's Map Parallax — propozycja (2026-11-28)

Roboczo: id `moinens-map-parallax`, tytuł „Moinen's Map Parallax”. Nie widzę powodu, by to zmieniać. Ten dokument opisuje
moduł, ale nie zawiera jeszcze jego kodu (nie ma też `module.json`). Prototyp i pomiary leżą w `dev/proto/`, klipy w
`dev/videos/`.

Oznaczenia: **[Z]** znaczy zmierzone w tym prototypie, **[K]** to fakt odczytany z kodu (podaję plik), **[W]** to moja
interpretacja albo szacunek.

## 0. W skrócie

- Paralaksa całej mapy to **filtr PIXI na tle sceny** (`canvas.primary.background`), zrobiony tym samym sposobem co
  paralaksa tokenów w ai-gen (`token-parallax.mjs`). Shader to sprawdzony ray-march z ai-gen. Działa w kontekście Foundry,
  więc nie potrzebuje osobnego canvasu WebGL. [K]+[W]
- Najważniejsza zasada: **płaszczyzna ostrości = poziom gruntu**. Piksele gruntu nigdy się nie przesuwają, ruszają się tylko
  rzeczy wyższe (dachy, skrzynie) i niższe (doły). Dzięki temu tokeny, ściany, siatka, mgła i warstwy moinen-maps leżące na
  gruncie zostają na swoim miejscu. [W, pokazane w klipach]
- Moja propozycja napędu to **kamera** (pan i zoom): perspektywa per piksel, budynki odchylają się od środka ekranu. Każdy
  klient liczy to sam z własnej kamery, bez synchronizacji. Do tego opcjonalne **światło z kursora**, czyli prośba
  właściciela. Pozostałe napędy (kursor-przechył, dryf, tylko-w-ruchu) też są do wyboru. [W]
- **Głębia może mieć mniejszą rozdzielczość niż mapa.** 1/2 boku jest wizualnie nie do odróżnienia. 1/4 lekko rozmywa krawędź
  wysokich obiektów (rozjazd na szerokość kilku pikseli). 1/8 daje już widoczną „rampę” przy krawędziach. Edge-aware
  upsampling (guided, JBU) w moich testach **nie pomógł**, a guided wręcz zaszkodził (szczegóły w §5.2). Zalecam przechowywać
  głębię w 1/2 boku mapy, z limitem 4096 px dłuższego boku. [Z]
- **Dwie prawdziwe głębie od właściciela** (yard, interior) to rendery „clay” z generatora. Są **przesunięte i przeskalowane**
  względem mapy: do ~20 px w rogu, skala o 1–3 % inna, więc trzeba je automatycznie dopasować. Moje dopasowanie jest w
  prototypie. Mają też **wypalone cieniowanie** i **złą kolejność wysokości** w kilku miejscach: kontenery wychodzą wyżej niż
  dachy hal, skrzynie wyżej niż antresola, a ściany zewnętrzne na poziomie podłogi. Potrzebny jest lepszy prompt i ręczna
  korekta poziomów przez MG. [Z]
- Źródło głębi: domyślnie **lokalny model na PC właściciela** (ComfyUI albo lokalny serwer, darmo). Płatni dostawcy ai-gen
  to alternatywa: ~$0.04–0.24 za dużą mapę jednym wywołaniem, ~$0.005–0.07 za małą (szacunki kalkulatora ai-gen).
  Wybór lokalnego modelu zależy od raportu innego agenta (`dev/depth-compare/`). [W]
- Zimne wejście (ZZ-ultra już się tnie): moduł **nic nie robi w `canvasReady`**. Głębię dekoduje worker po pierwszej klatce,
  upload idzie w paskach w wolnych klatkach, program linkuje się równolegle (KHR_parallel_shader_compile), a efekt wchodzi
  płynnie po ~1 s. Zanim się wczyta, mapa jest po prostu płaska. [W]

## 1. Co już jest (czytane z kodu)

**ai-gen (`modules/moinens-ai-gen`)** [K]
- `scripts/parallax/parallax-gl.mjs` `ParallaxRenderer`: osobny kontekst WebGL2, ray-search (8–64 kroków + 6 bisekcji,
  `stepsFor` w `parallax-core.mjs`), wypełnianie dziur od dalszej strony krawędzi, światło + rim z normalnych, kurz,
  overscan. Służy do okna portretu i portretów w kartach.
- `scripts/parallax/token-parallax.mjs` + `token-core.mjs`: **filtr PIXI 7 na meshu tokena** w kontekście Foundry (TOKEN_VS /
  TOKEN_FS, `otherMatrix` = uv tekstury z `calculateSpriteMatrix`). Napęd: `pointer` albo `camera` (miejsce na ekranie).
  Ma flagi świat / scena / token, frame guard (A/B z podwójnym przebiegiem), limity (12 tokenów), sprężyny, cache tekstur
  głębi (≤ 512 px, RGBA16F, zwalnianie po 10 s) i worker do kondycjonowania. **To jest wzorzec dla całej mapy.**
- `scripts/depth/`: `run.mjs` tworzy głębię silnikiem `browser` (transformers.js 4.3.2, Depth Anything V2 Large / Small,
  WebGPU albo WASM, model w 518 px, opcjonalnie 770) albo `generative` (płatne wywołanie modelu obrazu z promptem „depth map”,
  zawsze z kosztorysem i potwierdzeniem). Potem `post.mjs`: normalizacja, „flying pixels”, guided upsampling na luminancji
  obrazu, gamma. Zapis to PNG16 albo png-rg16 obok obrazu, sidecar `_depth.json`, wpis do światowego indeksu
  `depthIndex` (ustawienie świata). `comfyui` jest zaplanowany, ale niezbudowany (`comfyNotBuilt`).
- API: `game.modules.get("moinens-ai-gen").api` oraz hook `aiImageGen.ready`. Już wystawione: `api.depthMaps.lookup / peek /
  load / onChange / remember` (zapis tylko dla MG), `api.parallax.open / portraits / tokens`. **Renderera ani shadera API
  nie wystawia.**
- Twarde limity, które dotyczą całych map:
  - `DEPTH_LIMITS.map` = maks. 4096×4096 px (`parallax-core.mjs`). Głębia 4320×7680 w pełnej rozdzielczości zostałaby
    odrzucona przy wczytaniu.
  - `runDepth` wczytuje cały obraz i robi postprocess na wątku głównym, w pełnej rozdzielczości obrazu. Dla 33 Mpx to
    tablice Float32 po ~133 MB i sekundy zamrożenia [W].
  - Model widzi obraz w 518 px, czyli dla ZZ-ultra 1/8 krótszego boku bez kafelkowania.

**Talking Heads (`scripts/depth-aigen.mjs`)** [K] importuje pliki ai-gen **po ścieżce**
(`/modules/moinens-ai-gen/scripts/parallax/parallax-gl.mjs` itd.) i korzysta z ich wewnętrznych eksportów. Działa, ale to
kruche sprzężenie: każda zmiana nazwy w ai-gen może po cichu zepsuć TH. Na plus: przy braku ai-gen jest fallback.
**Dla map proponuję lepszą wersję:** ai-gen wystawia wersjonowane API (`api.parallaxLib`, §8), a nasz moduł sprawdza
`version` i dopiero wtedy importuje.

**moinen-maps** [K]
- Warstwy w `canvas.primary` nad tłem: woda (między tłem a dzielnicami), dzielnice, zniszczenia, ogień, pogoda. Kilka z nich
  **czyta teksturę tła bezpośrednio**:
  - łatki mapy w zniszczeniach (`destruction/masked-map.mjs`, `display.mjs:758`),
  - wycinek tła przy hoverze dzielnicy (`districts.mjs:367`),
  - migotanie nad pożarem (`display.mjs:1991`),
  - źródło do wypiekania zniszczeń (`destruction/source.mjs`).
  Wszystkie widzą niewysunięte piksele mapy (§4).
- `view-angle.mjs`: stała konwencja ukosu, `lift` (px ekranu na px wysokości, domyślnie 0.5) i `squash`. Mapa „nigdy nie
  jest spłaszczana”. Ogień i pogoda rysują wysokości tym liftem.
- Wydajność: `dev/perf-arrival.md` (wejście na `street` 4320×7680):
  - upload tekstury mapy w pierwszej klatce ~270 ms (Foundry),
  - pixel-vfx `engine.js` ~1 s w `canvasReady`,
  - przy chybionym cache programów linkowanie 2–4.5 s, stąd `load-warm.mjs` (link programów od `canvasInit`).
  Licznik VRAM (`vram.mjs`) sam przypisuje tekstury do modułu po stosie wywołań, więc nasze tekstury PIXI pokażą się tam
  bez dodatkowej pracy.
- Reguła właściciela: jakość ponad GTX 1080; optymalizować tylko bez widocznej straty, a pierwsze (zimne) odtworzenie jest
  miarą.

## 2. Co napędza paralaksę (do decyzji)

Pokazane obok siebie: `videos/yard_modes.webm`, `videos/interior_modes.webm` (siatka 2×2: kamera / kursor / dryf / płasko,
ta sama kamera i ten sam kursor).

| Napęd | Jak działa | Plusy | Minusy |
|---|---|---|---|
| **A. Kamera (perspektywa)** | przesunięcie piksela = K·zoom·(p − środek kamery)·(h − grunt), z limitem | wygląda jak prawdziwa kamera nad mapą; ruch tylko wtedy, gdy gracz sam rusza widok, więc nie męczy; zoom w głąb wzmacnia efekt jak w 3D; bez synchronizacji | w spoczynku mapa nie jest identyczna z oryginałem (budynki przy brzegu ekranu są odchylone); filtr pracuje w każdej klatce (albo cache, §6) |
| A′. Kamera tylko w ruchu | jak A, ale przesunięcie liczone z różnicy kamery względem pozycji „wygaszanej” sprężyną; w spoczynku 0 | w spoczynku 1:1 z oryginałem i zerowy koszt | efekt „galaretki” przy panowaniu, mniej naturalny niż A |
| B. Kursor (przechył) | cała mapa przechyla się w stronę kursora (jak tokeny ai-gen) | mocny, czytelny efekt | kursor ciągle jeździ po mapie przy przesuwaniu tokenów, więc mapa ciągle się kiwa: męczące i mylące przy celowaniu [W] |
| C. Dryf | powolne kołysanie (okres ~6 s) | „żywa” mapa bez interakcji | ciągły ruch pod tokenami, możliwa choroba lokomocyjna; koszt w każdej klatce |
| D. Światło z kursora | punktowe światło nad kursorem: Lambert z normalnych głębi + rzucane cienie (16 kroków przez pole wysokości) | wysokość czytelna bez ruchu geometrii; tokeny i ściany w ogóle nie są dotknięte | to nie jest paralaksa, tylko relighting; w nocy pod ciemnością Foundry słabo widoczne (§7) |
| E. Reżyser / cinematic | wynika z A: ruchy kamery reżysera moinen-maps same dają paralaksę | za darmo z A | brak |

**Moja rekomendacja [W]:** A jako domyślny napęd, z suwakiem siły i limitem odchylenia (domyślnie 6 % krótszego boku
ekranu, czyli ≤ ~¼ pola siatki przy typowym zoomie). D jako osobny przełącznik, który da się łączyć z A
(`videos/*_cursor_light.webm`: samo światło, światło + kamera, płasko). A′ i C jako opcje dla stołów, które wolą mapę 1:1
w spoczynku. B tylko jako „pokaz” dla MG (włączany na chwilę), nie na grę.

## 3. Per klient czy wspólne

- **Napęd jest per klient [W].** Kamera i kursor są i tak lokalne, więc A, A′, B i D nie wymagają żadnej synchronizacji ani
  socketu. C (dryf) ma zegar lokalny; wspólnego zegara moinen-maps (`shared-clock.mjs`) nie potrzeba, bo nikt nie porównuje
  fazy kołysania między ekranami.
- **Wspólne (flaga sceny, pisze MG):** która głębia (ścieżka + rev), poziom gruntu, siła, limit odchylenia, napęd domyślny,
  korekty wysokości (§5.5).
- **Per klient (ustawienie client):** wyłącz u mnie, tryb redukcji ruchu (`prefers-reduced-motion` = A′ albo wyłączone),
  światło z kursora tak/nie, jakość (§6). Gracz może wyłączyć, ale nie może włączyć, gdy MG wyłączył scenę.
- Zgodne z regułą GMALLMAPS w moinen-maps: opcje stołu są światowe, per klient zostaje tylko to, o czym decyduje maszyna
  albo system (wydajność, redukcja ruchu).

## 4. Jak wszystko zostaje wyrównane

Zasada: ostrość na gruncie. Piksel na wysokości gruntu ma przesunięcie 0. Grunt wyznaczam jako modę histogramu głębi
(yard 0.332, interior 0.223 [Z]); MG może go poprawić. W klipach drogi, linie na drodze, plamy światła na podłodze
interioru i namalowana siatka stoją w miejscu. Ruszają się tylko dachy i skrzynie.

| Element | Co się dzieje | Uwagi |
|---|---|---|
| Tokeny | stoją na gruncie, bez przesunięcia | token na dachu (elevation albo `alt` z moinen-maps) wizualnie „odkleja się” od odchylonego dachu o ≤ limit. Faza 4: opcjonalne przesunięcie wizualne tokena o `leanAt(x, y, h)` (sam mesh, nie dokument) [W] |
| Paralaksa tokenów ai-gen | niezależna (filtr na meshu tokena) | bez konfliktu, różne meshe [K] |
| Ściany, drzwi, wizja, światła Foundry | liczone na gruncie i tam zostają | to perspektywicznie poprawne: podstawa ściany stoi, dach się odchyla; przy krawędzi ekranu dach zachodzi na grunt za ścianą o ≤ limit |
| Siatka | na gruncie, bez zmian | namalowana siatka w obrazie też stoi |
| Mgła wojny | maska ekranowa, nie ruszamy jej | **przeciek ≤ limit px**: odchylony dach budynku stojącego we mgle może zajrzeć w widoczny pas, a odsłonięty piksel może pochodzić z zakrytego miejsca. Ograniczony limitem odchylenia; opcja „przytnij odchylenie na granicy mgły” w fazie 3 [W] |
| Oświetlenie i ciemność Foundry | nakładane nad tłem, w ekranie | bez zmian; wypalone światło w obrazie (plamy okien) leży na gruncie, więc nie „pływa” [Z, interior] |
| moinen-maps: woda, powódź, rysy, kratery | na gruncie, zgodne | |
| moinen-maps: łatki zniszczeń, hover dzielnic, migotanie | czytają **niewysunięte** tło | na dachu rozjazd o (h − grunt)·przesunięcie. Rozwiązanie (faza 3): (1) zniszczenie **spłaszcza** głębię pod swoim pokryciem (zburzony dom to grunt, fizycznie poprawne); (2) dla hovera dzielnic i migotania moinen-maps może podpiąć nasz filtr do swojego sprite'a (`api.attach(sprite)`). To wymaga zmiany w moinen-maps, więc tylko za zgodą właściciela |
| moinen-maps: ogień, dym, pogoda (wysokość z `lift`) | rysowane na swoim miejscu | ogień na dachu nie odchyla się razem z dachem. Faza 4: `api.leanAt` dla warstw z wysokością. Konwencja `view-angle` (stały ukos) zostaje bez zmian, nasza perspektywa to osobna, dynamiczna warstwa [W] |
| Kafelki (tiles) | nad tłem, bez przesunięcia | jeśli kafelek ma własną głębię, to później (poza zakresem) |
| Poziomy v14 (`canvas.level`) | tło jest per poziom | filtr podpinamy do tła bieżącego poziomu i przepinamy przy zmianie poziomu [K: moinen-maps czyta `canvas.level?.background`] |

## 5. Głębia dla całych map

### 5.1 Skąd

| Źródło | Koszt | Jakość / ryzyko |
|---|---|---|
| **Przeglądarka (DA V2, transformers.js, WebGPU)**, już w ai-gen | 0 zł; jednorazowe pobranie modelu (Large fp16 669 MB, Small fp16 50 MB) [K: `depth-settings.mjs`]; inferencja 0.1–0.5 s na kafel 518 px (szacunek z `depth-model-research.md`, **niezmierzone**) | DA trenowano na zdjęciach perspektywicznych. Na mapach z góry spodziewam się pochylonej „podłogi” (gradient przez całą mapę), którą trzeba odjąć dopasowaniem płaszczyzny [W, niezweryfikowane: nie wolno mi było pobrać modelu]. Względna głębia per kafel wymaga sklejania kafli (§5.3) |
| **Generatywnie** (ai-gen `generative`: OpenAI / Gemini / OpenRouter), jedno wywołanie na całą mapę | szacunki z kalkulatora ai-gen (`image-cost.mjs`, liczby firm trzecich, nie sprawdzone kluczem) [Z]: GPT Image 2.5 low 720×1280 ≈ $0.005, medium ≈ $0.011, high ≈ $0.04; GPT Image 2.6 low ≈ $0.02, medium ≈ $0.034; wejście (ref 512 px) ≈ $0.005. Gemini (cennik w `models.mjs`): Nano Banana 2 1K $0.067 / 2K $0.10 / 4K $0.15 (batch połowa); NB 2.1 1K $0.034 / 4K $0.113; NB Pro 4K $0.24. **Mapa 4K (np. ZZ-ultra w 1/2 boku = 2160×3840): ~$0.04–0.24 za mapę** | przesunięcie i skala względem mapy, wypalone cieniowanie, błędna kolejność wysokości (§5.4). Kafelkowanie generatywne odradzam: każdy kafel to inna „interpretacja”, szwy |
| **Lokalny dostawca na PC właściciela** (ComfyUI / skrypt z lokalnym modelem: MoGe-3 ViT-L, Depth Anything 3 Mono-Large, Apple Depth Pro; ai-gen ma już miejsce na silnik `comfyui`) | 0 zł, bez limitu wywołań; 1036–1536 px na przebieg, więc duża mapa w kilku kaflach albo jednym przebiegu zgrubnym + kafle (§5.3); RTX 3070 Ti 8 GB | **proponuję jako domyślne źródło** obok płatnych dostawców ai-gen. Inny agent właśnie instaluje te modele i porównuje je na czterech mapach testowych (`dev/depth-compare/depth-compare.md`): wybór modelu zależy od tego raportu. Działa tylko tam, gdzie stoi PC właściciela (MG), a gracze dostają gotowy plik |
| **Ręcznie / korekta MG** (pędzel wysokości) | czas MG | potrzebne zawsze: do poprawy kolejności poziomów, spłaszczenia podłogi i zniszczeń |

Koszt dla czterech map testowych [W na podstawie rozmiarów]:
- street / ZZ-ultra (4320×7680) i The Warehouse (5102×6650): jedno wywołanie 2K–4K każda, czyli ~$0.04–0.24 za mapę;
  lokalnie 0 zł i ~60 kafli.
- yard (561×1000) i interior (736×1308): wystarczy 1K, czyli ~$0.005–0.07; lokalnie 1–2 kafle.

Właściciel ma już głębie dla yard i interior. Dla street i The Warehouse **nie ma żadnej głębi**: na dysku znalazłem tylko
portrety i fixtures TH. W prototypie użyłem więc ręcznie narysowanych głębi (wycinki 2160² i 2400²).

### 5.2 Czy głębia może być mniejsza niż mapa? (pytanie właściciela)

Metoda [Z]: ten sam ray-march co w ai-gen (CPU, `proto/render.py`), ostre odchylenie (2.5 % krótszego boku wycinka), cztery
mapy. Referencja to głębia w pełnej rozdzielczości. Warianty:
- **bil:f**: głębia w 1/f boku, w shaderze bilinearnie;
- **guided:f**: przy wypiekaniu jednorazowo powiększona guided filtrem po luminancji mapy (jak `post.mjs`);
- **jbu:f**: w shaderze ray-march bilinearny plus jedna korekta joint-bilateral w trafieniu (4 teksele głębi ważone
  podobieństwem koloru z mipa mapy).

Błąd liczę w paśmie krawędzi (0–255, średnia; w nawiasie liczba pikseli z błędem > 20).

| mapa (wycinek) | bil2 | bil4 | bil8 | guided4 | jbu4 |
|---|---|---|---|---|---|
| street 2160² | 0.26 (4.3k) | 1.02 (25.6k) | 1.82 (46.7k) | 2.31 (59.1k) | 1.16 (32.7k) |
| The Warehouse 2400² | 0.32 (3.7k) | 1.20 (22.3k) | 2.25 (42.5k) | 3.28 (65.8k) | 2.32 (37.5k) |
| yard 561×1000 | 1.23 (2.6k) | 3.40 (7.8k) | 6.90 (16.8k) | 10.13 (25.1k) | 3.71 (8.4k) |
| interior 736×1308 | 0.89 (4.0k) | 2.15 (10.8k) | 4.21 (22.6k) | 6.21 (32.4k) | 2.26 (12.4k) |

Wnioski:
- Na stillach (`proto/out/sheet_street_res.png`, `sheet_warehouse_res.png`, `sheet_interior_hand_res.png`) **1/2 jest nie do
  odróżnienia** od pełnej głębi.
- **1/4**: pionowa krawędź wysokiego obiektu (klimatyzator na ścianie) zamienia się w krótką rampę, a krawędź obiektu
  rozmazuje się ukośnie na szerokość ~f px mapy. Przy typowym zoomie (0.5–1) to 2–4 px ekranu.
- **1/8**: rampa jest już wyraźna, sylwetka „ciągnie się” jak guma.
- Halo w sensie jasnej obwódki nie występuje. Artefakt to **rozmazanie sylwetki** w odsłoniętym pasie, bo piksele na rampie
  dostają pośrednią wysokość.
- **Edge-aware nie pomógł:**
  - guided kopiuje teksturę mapy do głębi (dachy w paski, postrzępione krawędzie, `sheet_street_edgeaware.png`) i wychodzi
    najgorzej;
  - JBU w trafieniu to praktycznie bil.
  - Zastrzeżenie: moje ręczne głębie mają krawędzie rysowane „na oko”, nie idealnie na krawędziach obrazu, a to krzywdzi
    metody, które przyciągają krawędzie do koloru. Z prawdziwą głębią z modelu wynik może być lepszy. Na dziś nie ma
    dowodu, że warto [Z + zastrzeżenie].
- Prawdziwy punkt danych: głębie właściciela mają 939×1675 przy mapach 561×1000 i 736×1308, czyli są **większe** niż mapa.
  Nadmiar nic nie daje, więc skalujemy w dół do rozmiaru mapy.

**Rekomendacja:**
- przechowywać głębię w **1/2 boku mapy, nie więcej niż 4096 px dłuższego boku** (ZZ-ultra 2160×3840, The Warehouse
  2551×3325), w shaderze bilinearnie;
- małe mapy (≤ 2048) w pełnej rozdzielczości;
- 1/4 jako tryb „lekki” dla słabych GPU, ale tylko jeśli pomiar pokaże, że 1/2 nie mieści się w budżecie (§6). Przy limicie
  4096 nie spodziewam się tego.
- Klip: `videos/street_res_full_vs_quarter.webm`, `videos/interior_res_full_vs_quarter.webm` (prawdziwa głębia),
  `videos/warehouse_res_full_vs_eighth.webm`.

### 5.3 Kafelkowanie dużych map (silnik przeglądarkowy)

Dla 4320×7680 model w 518 px widzi całą mapę w 1/8, a to za mało (§5.2). Plan [W, do pomiaru w fazie 1]:
1. Przebieg zgrubny: cała mapa w 518 (albo 770). Daje niską częstotliwość, czyli to, co jest wyżej, a co niżej w skali
   całej mapy.
2. Kafle po ~1036 px mapy (model 518, czyli 1/2 boku) z zakładką 25 %. Dla ZZ-ultra to ~6×10 = 60 kafli, czyli 6–30 s
   inferencji (szacunek), plus jednorazowe pobranie modelu.
3. Każdy kafel dopasowany skalą i przesunięciem (najmniejsze kwadraty) do przebiegu zgrubnego, potem zszyty wagami
   zanikającymi w zakładce. To podejście znane z „boosting / patch fusion” [W].
4. Odjęcie płaszczyzny (pochylona podłoga z modelu perspektywicznego) i wyznaczenie gruntu.
5. Postprocess w workerze (dziś `runDepth` robi to na wątku głównym w pełnej rozdzielczości obrazu, §8).
6. Wynik w 1/2 boku: PNG16 jako master, a do wczytywania przy wejściu WebP bezstratny 8-bit (dekoduje go przeglądarka poza
   JS). Rozmiar: prawdziwe głębie 16-bit mają ~1.2 B/px [Z], więc 2160×3840 PNG16 ≈ 10 MB, a 8-bit WebP pewnie poniżej 1 MB
   [W]. 8 bitów wystarczy na wysokości mapy (kilkanaście realnych poziomów) po lekkim wygładzeniu, które ai-gen już robi
   (`dequantize`) [W].

### 5.4 Prawdziwe głębie właściciela (yard, interior) [Z]

- **Wyrównanie** (`proto/align2.py`, dopasowanie skali x/y + przesunięcia po korelacji krawędzi):
  - yard: sx 1.033, sy 1.0065, przesunięcie (10, 2.5) px, czyli do **19 px** błędu w rogu przy zwykłym przeskalowaniu;
  - interior: sx 0.987, sy 1.02, (−4, 8.5) px, czyli do **22 px**.
  - Proporcje plików są zgodne co do 0.03 %, więc dryf jest *wewnątrz* obrazu z generatora (ai-gen sam o tym ostrzega w
    `generative.mjs`).
  - `proto/out/sheet_yard_alignment.png`: czerwone krawędzie głębi przed i po dopasowaniu.
  - Wniosek: **automatyczne dopasowanie musi być częścią importu** każdej głębi z generatora.
- **Kolejność wysokości:** etykiety to moje kształty z `depthmaps.py`, mediana jasności per obiekt.
  - yard: wszystkie 19 obiektów jaśniejsze od gruntu (dobrze). Ale **kontenery (0.77–0.80) wychodzą wyżej niż płaskie dachy
    hal (0.49–0.56)**: wnętrza dachów są ciemniejsze niż ich jasne obrzeża (cieniowanie jak w clay).
  - interior: **antresola 0.55 < skrzynie 0.58–0.77** (powinno być odwrotnie), **ściany zewnętrzne 0.22–0.48**, czyli
    jedna na poziomie podłogi, **słupy 0.53–0.61** niżej niż skrzynie (słupy sięgają sufitu).
  - Rozrzut jasności wewnątrz jednej płaskiej powierzchni (p90 − p10) to średnio 0.42–0.44, czyli prawie pół skali.
  - Jasne poświaty okien przy ścianach w głębi interioru dają **fałszywe garby** na podłodze (widać w
    `videos/interior_raw_vs_soft_depth.webm`).
- **Co z tym zrobić:**
  1. Prompt dla map zamiast portretowego: „orthographic top-down HEIGHT map, flat-shaded, no lighting, no ambient
     occlusion, no glow; every flat surface one uniform grey by its height; floor/ground uniform dark grey; taller =
     brighter; buildings > containers > crates > ground”. Do sprawdzenia płatnym wywołaniem tylko za zgodą właściciela.
  2. Automatyczne czyszczenie: łagodne ściągnięcie podłogi do poziomu gruntu z płynną rampą, domknięcie szczelin
     (closing ~0.4 % boku), mediana 3 px (`prep_real.py`). Wygładza pręgi, rowki blach i drobny gruz. **Kolejności
     wysokości nie naprawia**, a zbyt mocne (closing 1.2 %) zlewa skrzynie w bloby (`proto/out/real_raw_vs_clean_both.png`).
  3. **Korekta przez MG**, czyli „poziomy”: klik w obszar (magiczna różdżka po kolorze mapy i głębi) i wybór wysokości z
     palety (grunt / niski / średni / wysoki / dach), do tego pędzel spłaszcz / podnieś. To pewny sposób na kolejność.
     Faza 2.

### 5.5 Tekstury, VRAM, słabsze GPU

- Mapa ZZ-ultra RGBA8 4320×7680 to 127 MiB (+mipy 169 MiB) i już jest w pamięci (Foundry).
- Głębia RG16F (wysokość + lokalne minimum do wypełniania dziur):
  - 1/2 = 2160×3840 → **31.6 MiB**,
  - 1/4 → 7.9 MiB,
  - pełna → 127 MiB (i odrzucona przez limit 4096 ai-gen).
  - Normalne do światła liczę w shaderze z różnic, więc bez dodatkowej tekstury.
- Filtr PIXI bierze z puli teksturę wielkości ekranu (4K RGBA8 = 32 MiB, i tak współdzieloną).
- Dla GTX 1080 (8 GB, MAX_TEXTURE_SIZE 16384) +32–64 MiB to mało przy 3–5 GB z ultra testu moinen-maps.
- Słabe iGPU (MAX_TEXTURE_SIZE 8192 albo 4096): głębia ≤ 4096 zawsze się zmieści; tryb lekki 1/4.

## 6. Wydajność

**Koszt na klatkę (GPU):**
- Shader w każdym pikselu tła na ekranie robi:
  - ray-march: kroki = ceil(przesunięcie w tekselach głębi / 1.5) + 6, w granicach 8–64; przy limicie 6 % ekranu i
    głębi 1/2 wychodzi zwykle 16–40;
  - 6 bisekcji;
  - wypełnianie dziur tylko na krawędziach;
  - światło z kursora: +16 kroków cienia, tylko w zasięgu światła.
- Pomiar GPU: patrz §6.1. [Z jeśli dostępny slot, inaczej W]

**Spoczynek:** w trybie A obraz w spoczynku jest stały. Proponuję cache: gdy kamera stoi i nic się nie animuje (bez dryfu,
światło nie zmienia miejsca), wynik filtra trafia do tekstury ekranowej i jest tylko rysowany. To jeden zwykły sprite, koszt
jak bez modułu. Każdy pan, zoom albo ruch kursora z włączonym światłem unieważnia cache. Zgodne z dyscypliną spoczynku
moinen-maps (~0.25 ms) [W].

**Frame guard** jak w ai-gen: sondowanie A/B (podwójny przebieg) mierzy własny koszt modułu i przy przeciążeniu łagodnie,
czasowo zmniejsza liczbę kroków. Wraca do pełnej jakości (reguła „quality over 1080”: jedyny dozwolony spadek to tymczasowy
pod realnym przeciążeniem).

**Zimne pierwsze wejście (ZZ-ultra):** nic nie może dojść do istniejącego zacięcia.
1. `canvasInit`: tylko odczyt flagi sceny. Jeśli scena ma głębię: start linkowania programu filtra przez
   KHR_parallel_shader_compile (wzorzec `load-warm.mjs`) i `fetch` pliku głębi (sieć, nie wątek główny).
2. `canvasReady`: **nic synchronicznego.** Rejestrujemy się w tickerze z niskim priorytetem.
3. Po pierwszej narysowanej klatce: dekodowanie w workerze (`createImageBitmap` dla WebP albo inflate PNG16 w workerze).
   Zmierzone [Z, node, `decodePng` ai-gen na 1 wątku]: 1080×1920 83 ms, 2160×3840 219 ms, 4320×7680 1273 ms. Dlatego
   pełnej rozdzielczości nie bierzemy. W workerze nie blokuje to ramki.
4. Upload: `texImage2D` z pustą alokacją, potem `texSubImage2D` paskami po ≤ 2 MB w kolejnych klatkach, tylko gdy klatka
   ma zapas (budżet ~2 ms). Czas pojedynczego uploadu: §6.1.
5. Gdy program jest zlinkowany i tekstura gotowa: siła 0 → 1 sprężyną w ~1 s (bez skoku z płaskiej mapy na odchyloną).
6. Gracz dołączający w trakcie: to samo, nic od MG nie jest potrzebne.
7. Pomiar w fazie 1: narzędzia moinen-maps `dev/arrival-perf.mjs` / `arrival-ab.mjs` z modułem i bez, na `street` / ZZ-ultra,
   GM + Test Gracz 1, zimny profil.

### 6.1 Pomiar GPU (prototyp `proto/gpu-bench.html`)

**Niezmierzone.** Slot przeglądarki na lane 1 cały czas trzymał inny agent, więc z niego zrezygnowałem. Strona
`proto/gpu-bench.html` jest gotowa. Liczy na prawdziwej mapie street 4320×7680 i syntetycznej głębi 1/1–1/8:
- czas przebiegu dla 1920×1080 / 2560×1440 / 3840×2160 i zoomu 0.5 / 1;
- warianty: płasko / paralaksa / + dziury / + światło z cieniami;
- link programu na zimno oraz upload mapy i głębi.

Uruchomienie: serwer statyczny w `Data/`, adres `/modules/moinens-map-parallax/dev/proto/gpu-bench.html`, wynik w
`window.RESULT`, oczywiście pod slotem.

Szacunek [W]: ~40 odczytów głębi na piksel ekranu przy 1080p to ~80 mln odczytów na klatkę, czyli rząd 0.5–1 ms na
3070 Ti i 1–2 ms na GTX 1080. Przy 4K to ×4. Przy 165 Hz (6 ms) to dużo, stąd cache spoczynku i guard. Liczby trzeba
potwierdzić pomiarem w fazie 1, zanim cokolwiek obiecam.

## 7. Światło z kursora (prośba właściciela)

- Punktowe światło ~0.3 krótszego boku mapy nad gruntem, w miejscu kursora.
- Jasność = albedo mapy × (0.5 + 1.15 · zanik · Lambert · widoczność): Lambert z normalnych wygładzonej głębi, widoczność
  z 16 kroków ku światłu przez pole wysokości. Daje prawdziwe rzucane cienie skrzyń i dachów.
- Poza zasięgiem mapa jest przyciemniona do 0.5, żeby plama światła była czytelna. Siłę przyciemnienia daję jako suwak,
  bo przy grze 0.5 może być za ciemno [W].
- Klipy: `videos/yard_cursor_light.webm`, `videos/interior_cursor_light.webm` (samo światło, światło + kamera, płasko).
- Moje uwagi [W]:
  - To jest per klient, kursor każdego świeci u niego.
  - Nocą (darkness Foundry) mnożymy tło **pod** warstwą ciemności, więc efekt słabnie. Opcja: w nocy światło kursora jako
    lekki addytywny blask, albo prawdziwe źródło światła Foundry, ale to drugie odpada, bo zmienia wizję.
  - Na mapach z wypalonym światłem (interior) nowe światło nakłada się na namalowane. Wygląda dobrze, bo mnożymy, a nie
    zastępujemy.
  - Cienie z głębi clay mają jej błędy kolejności (§5.4), więc korekta poziomów pomaga też światłu.
  - Dla ai-gen to inne światło niż `fxLightRim` (tam kierunkowe, zależne od „look”). Dodajemy punktowe z cieniami jako
    nowy fragment GLSL (§8).

## 8. Architektura i co musi wystawić ai-gen

**Moduł `moinens-map-parallax`** (zależność `relationships.requires: moinens-ai-gen`, zgodnie ze słowami właściciela
„nowy moduł z dependency ai gen”):
- `scripts/main.mjs`: ustawienia, flagi, wpięcie w `canvasInit` / `canvasReady` / `canvasTearDown`, zmiana poziomu v14.
- `scripts/map-filter.mjs`: filtr PIXI na `canvas.primary.background` (wzór: `TokenDepthFilter`); uv tła przez
  `calculateSpriteMatrix`, przesunięcie per piksel z kamery (uniformy: środek kamery, zoom, K, limit), cache spoczynku.
- `scripts/depth-load.mjs`: znajdowanie głębi przez `api.depthMaps.lookup(src)` (indeks ai-gen), wczytanie w workerze,
  upload paskami, zwolnienie przy tearDown.
- `scripts/editor/`: okno MG „Głębia mapy”: podgląd, generuj (przez ai-gen), importuj plik, auto-wyrównanie, czyszczenie,
  poziomy (różdżka + paleta), pędzel, grunt.
- `scripts/api.mjs`: `game.modules.get(id).api`: `status()`, `leanAt(x, y, h)`, `heightAt(x, y)`, `attach(sprite)`,
  `heightPatch(...)` (dla moinen-maps w fazie 3/4).

**Lokalny dostawca głębi [W]:** Foundry to kod przeglądarki, więc z lokalnym modelem rozmawiamy przez HTTP. Najprościej
przez ComfyUI na `127.0.0.1` (ai-gen ma już silnik `comfyui` w ustawieniach, tylko niezbudowany) albo przez mały lokalny
serwer z modelem. MG klika „Generuj głębię”, a przeglądarka MG wysyła mapę do lokalnego serwera. Wynik przechodzi przez
to samo co reszta: kafle i zszycie, wyrównanie, czyszczenie, zapis 1/2 boku, wpis do indeksu. Gracze dostają plik i nic
nie liczą. Ten silnik powinien siedzieć w ai-gen (jako `comfyui` / `local`), żeby portrety i tokeny też z niego
korzystały.

**Zmiany w ai-gen (tylko propozycja, nie edytuję go):**
1. **Wersjonowane API biblioteki**, np. `api.parallaxLib = { version, glsl: { march, holeFill, lightRim, pointLight },
   condition(src, opts), loadDepthConditioned, stepsFor, DEPTH_LIMITS }`. Dziś TH importuje pliki po ścieżce. To samo
   naprawiłoby kruchość TH.
2. **Głębia dla dużych obrazów:** kafelkowanie z przebiegiem zgrubnym (§5.3), postprocess w workerze, rozmiar wyniku z
   limitem (`maxSide`, domyślnie 1/2 boku, ≤ 4096). Dziś: pełna rozdzielczość na wątku głównym i odrzucenie > 4096² przy
   wczytaniu.
3. **Typ obrazu „mapa”** w silniku generatywnym: prompt mapy (§5.4), wyjście 2K/4K z proporcjami mapy, automatyczne
   dopasowanie affine po korelacji krawędzi przed zapisem (kod do przeniesienia z `proto/align2.py`).
4. **Odjęcie płaszczyzny** i „grunt = moda” w postprocessie dla map.
5. `api.depthMaps.remember` już jest, więc wpis indeksu dla tła sceny działa od razu.

Alternatywa [W]: kafelkowanie i dopasowanie trzymać w naszym module, a od ai-gen brać tylko „uruchom model na tym RGBA”
(`estimateDepth`). Mniej zmian w ai-gen, ale wtedy logika głębi jest w dwóch miejscach. Wolę pierwsze.

## 9. Ustawienia i UI (PL + EN)

| Klucz | Zakres | Domyślnie | PL / EN |
|---|---|---|---|
| `enabled` | world | tak | Paralaksa map / Map parallax |
| `drive` | world | `camera` | Napęd: kamera, kamera tylko w ruchu, kursor, dryf / Drive: camera, camera while moving, pointer, drift |
| `strength` | world | 0.5 | Siła / Strength |
| `leanCap` | world | 6 % | Największe odchylenie / Maximum lean |
| `cursorLight` | world (MG włącza dla stołu) + client (wyłącz u mnie) | wył. | Światło z kursora / Cursor light |
| `lightDim` | world | 0.5 | Przyciemnienie poza światłem / Dim outside the light |
| `clientOff` | client | nie | Wyłącz paralaksę u mnie / Turn map parallax off for me |
| `quality` | client | auto | Jakość: pełna, lekka (1/4) / Quality: full, light |
| flaga sceny | per scena | wył. | głębia (ścieżka, rev), grunt, siła/napęd sceny (puste = świat), korekty |

- `prefers-reduced-motion`: wyłączone albo A′ (do decyzji).
- UI MG: przycisk w konfiguracji sceny albo w docku moinen-maps (jeśli jest) „Głębia mapy”. Gracz widzi tylko swój
  przełącznik.
- Wszystkie napisy en + pl, naturalnie (np. „Odchylenie”, „Grunt”, „Poziomy”).

## 10. Fazy

0. **Decyzje właściciela** (§12) oraz raport `dev/depth-compare/` (lokalne modele na czterech mapach, robi go inny agent):
   który model daje na mapach z góry dobrą kolejność wysokości i ostre krawędzie. Potem ewentualnie test DA V2 w
   przeglądarce (tylko za zgodą na pobranie) jako fallback dla MG bez lokalnego modelu.
1. **Rdzeń:**
   - filtr tła z napędem A, wczytywanie głębi (plik albo indeks ai-gen), zimne wejście bez kosztu w `canvasReady`;
   - pomiary: GPU per klatka na 3070 Ti, GTX 1080 jako szacunek, `arrival-ab` na ZZ-ultra przed i po;
   - testy node: matematyka przesunięcia, limit, grunt, kroki;
   - tylko istniejące głębie (yard, interior + ręczne).
2. **Edytor głębi MG:** import, auto-wyrównanie, łagodne czyszczenie, poziomy + paleta, pędzel, grunt. Światło z kursora.
3. **Generowanie dla dużych map** (zmiany w ai-gen §8: kafle, worker, prompt mapy, wyrównanie). Spłaszczanie pod
   zniszczeniami. `api.attach` dla hovera dzielnic i migotania (zmiany w moinen-maps za zgodą).
4. Dodatki: tokeny na wysokości, `leanAt` dla ognia i pogody, opcja „przytnij na granicy mgły”, dryf / A′.

## 11. Czego NIE zweryfikowano

- Wszystko w prototypie to CPU (numpy), bez Foundry. Shader w PIXI, filtr na tle i współpraca z warstwami moinen-maps to
  plan, nie test.
- Głębia z modelu przeglądarkowego na mapach z góry: niezmierzona (nie wolno było pobierać).
- Czasy inferencji DA V2: szacunek z researchu ai-gen.
- Ceny generatywne: kalkulator ai-gen (liczby firm trzecich), bez prawdziwego klucza.
- Lepszy prompt dla map (§5.4): niesprawdzony (płatne).
- Głębie dla street i The Warehouse: ręczne, bo prawdziwych nie ma.
- Wpływ na zimne wejście ZZ-ultra: plan, niezmierzony w Foundry.
- Fałszywe garby od poświat interioru po czyszczeniu: zmniejszone, nie usunięte.
- Edge-aware upsampling oceniony na ręcznych głębiach (krawędzie na oko). Z prawdziwą głębią wynik może być inny.

## 12a. Pliki prototypu i klipy

Klipy (VP9, `dev/videos/`, każdy < 5 MB, obok każdego `_strip.jpg` z 4 klatkami):
- `yard_modes.webm`, `interior_modes.webm`: kamera / kursor-przechył / dryf / płasko, prawdziwe głębie właściciela (po
  wyrównaniu);
- `yard_cursor_light.webm`, `interior_cursor_light.webm`: światło z kursora samo / z kamerą / płasko;
- `street_res_full_vs_quarter.webm` (ręczna głębia), `interior_res_full_vs_quarter.webm` (prawdziwa),
  `warehouse_res_full_vs_eighth.webm` (ręczna): rozdzielczość głębi;
- `interior_raw_vs_soft_depth.webm`: surowa głębia z generatora vs łagodne czyszczenie (fałszywe garby od poświat).

Prototyp (`dev/proto/`, CPU, bez Foundry):
- `render.py`: bliźniak shadera ai-gen;
- `video.py`: napędy, światło, klipy;
- `depthmaps.py`: ręczne głębie;
- `exp_res.py` → `res_metrics.json`;
- `real_depth.py` → `real_metrics.json`;
- `align2.py` → `align_metrics.json`;
- `prep_real.py`: wyrównane i oczyszczone głębie;
- `gpu-bench.html`: pomiar GPU, gotowy, nieuruchomiony;
- stille w `proto/out/sheet_*.png`.

Ponowne uruchomienie: `python -I depthmaps.py`, `python -I exp_res.py`, `python -I video.py <klip>` (w `dev/proto`).
Prawdziwe głębie z raportu `dev/depth-compare/` (lokalne modele) można podstawić w `video.py`: wpis `MapData(name,
plik16, grunt)`.

## 12. Decyzje dla właściciela (z moją rekomendacją)

1. **Napęd domyślny:** kamera (A) / kamera tylko w ruchu (A′) / kursor (B) / dryf (C). **Rekomenduję A**, z A′ i C jako
   opcjami, B tylko jako pokaz.
2. **Światło z kursora:** domyślnie wł. czy wył. dla stołu, i czy łączyć z paralaksą. **Rekomenduję: dostępne, domyślnie
   wył., MG włącza per scena; działa razem z A.**
3. **Rozdzielczość głębi:** **1/2 boku mapy, max 4096 px**, w pełni dla małych map; 1/4 jako tryb lekki.
4. **Źródło głębi dla dużych map:** lokalny model na PC właściciela (darmo, bez limitu) / przeglądarka z kafelkami (darmo,
   ryzyko jakości na mapach z góry) / generatywnie jednym wywołaniem (~$0.04–0.24 za mapę, wymaga wyrównania i korekty).
   **Rekomenduję lokalny model jako domyślny** (którego modelu, rozstrzygnie raport `dev/depth-compare/`). Generatywne
   z promptem mapy zostaje jako płatna alternatywa dla MG bez mocnego GPU. Korekta poziomów zostaje w każdym wariancie.
5. **Gdzie żyje kafelkowanie i wyrównanie:** w ai-gen (wersjonowane API) czy w nowym module. **Rekomenduję ai-gen** (jedno
   miejsce na głębię, TH też skorzysta).
6. **Integracja z moinen-maps** (spłaszczanie pod zniszczeniami, `attach` dla hovera dzielnic, `leanAt` dla ognia):
   **rekomenduję w fazie 3–4, osobnymi zmianami w moinen-maps za Twoją zgodą**. Do tego czasu limit odchylenia trzyma
   rozjazd na dachach w ryzach.
7. **Mgła wojny:** zgoda na przeciek ≤ limit px czy przycinać odchylenie na granicy mgły (więcej kosztu). **Rekomenduję
   zgodę na start i przycinanie jako opcję w fazie 4.**
8. **Redukcja ruchu (`prefers-reduced-motion`):** całkiem wyłączyć czy przejść na A′. **Rekomenduję wyłączyć paralaksę,
   zostawić światło z kursora.**
9. **Nazwa:** „Moinen's Map Parallax” / `moinens-map-parallax`. **Zostawiam.**

## 13. Decyzje właściciela (2026-11-28)
1. Napęd: **kamera** (per klient, bez synchronizacji).
2. Światło z kursora: tak (dostępne, domyślnie wyłączone, MG włącza per scena).
3. Rozdzielczość głębi: tak (1/2 boku, max 4096; małe mapy w pełnej; 1/4 tryb lekki).
4. Źródło głębi: tak (lokalny model domyślnie, wybór po `depth-compare/`; płatne jako alternatywa; korekta poziomów zawsze).
5. Kafelkowanie i wyrównanie: tak, w ai-gen.
6. Integracja z moinen-maps: tak (fazy 3–4, osobne zmiany).
7. Przeciek mgły do limitu wychylenia: tak, akceptujemy na razie.
8. Ograniczony ruch: tak (paralaksa off, światło zostaje).
9. Nazwa: bez odpowiedzi, zostaje „Moinen's Map Parallax”.
10. Lokalne modele głębi (2026-11-28, po `depth-compare/`): **MoGe-3 ViT-L (domyślny); Depth Pro 2 H+ i DA3 Mono-Large fp32 (opcje)** „na razie”. Depth Pro 2: licencja wag Apple tylko do badań — moduł prywatny, właściciel akceptuje.
