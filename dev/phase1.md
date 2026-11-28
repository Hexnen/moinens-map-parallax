# Moinen's Map Parallax: faza 1 (Rdzeń), raport (2026-11-28)

Oznaczenia: [Z] zmierzone/zweryfikowane na żywo, [T] testy node, [W] wniosek/szacunek, niezweryfikowany.

## Co działa

- **Filtr tła napędzany kamerą**, osobno na każdym kliencie, bez synchronizacji (§13). Filtr GLSL 300 es siedzi na
  `canvas.primary.background` jako pierwszy filtr siatki. Wychylenie liczy się tak: `L(s) = k·zoom·(s − środek ekranu)`,
  przycięte do limitu px. Odczyt mapy następuje w `s − L·(h − grunt)`. Marsz idzie tylko po zakresie [hMin, hMax]
  z liczbą kroków dobieraną per piksel (3..64) i 6 bisekcjami.
  Kolor bierze z wejścia filtra, a poza ekranem z tekstury mapy (textureGrad). Alfa wejścia zostaje bez zmian.
- **Grunt się nie rusza.** Teksele gruntu mają dokładnie wartość uniformu gruntu (ta sama kwantyzacja), więc ich przesunięcie
  wynosi 0. Na żywo [Z]: różnica kadrów wł./wył. na yard i interior jest na podłodze zerowa, zmieniają się tylko obiekty
  (`MX.moved` + mapy różnic). Siatka, tokeny i ściany są rysowane nad tłem i zostają na miejscu (klipy).
- **Lokalna podłoga (nowe w tej fazie).** MoGe-3 widzi podłogę yardu jako lekko pochyłą i wybrzuszoną (wartości 0,04–0,12).
  Przy jednej wartości gruntu fragment betonu wokół tokena „pływał”: było to widać na mapie różnic jako pierścień.
  `depth-prep.mjs` dopasowuje więc gładką powierzchnię podłogi:
  1. na siatce o dłuższym boku 192 bierze średnią niskich tekseli w każdym bloku;
  2. robi 4 rundy znormalizowanego szerokiego rozmycia po tekselach w paśmie 0,05 nad bieżącą powierzchnią;
  3. odejmuje tę powierzchnię i opiera wysokości na wartości gruntu.

  Nic nie schodzi poniżej podłogi, więc w fazie 1 nie ma dołów. Efekt: 47–54% tekseli trafia dokładnie w grunt we wszystkich
  trzech modelach na obu mapach [Z, node]. Pierścień na żywo zniknął [Z]. Test: pochyła i wybrzuszona podłoga ze skrzynią [T].
- **Wczytywanie głębi**, w tej kolejności:
  1. flaga sceny `depth` (file picker w konfiguracji sceny);
  2. `game.modules.get("moinens-ai-gen").api.depthMaps.lookup(src)`, czyli tylko publiczne API, bez importów;
  3. sonda HEAD po `<mapa>_depth.{webp,png,jpg,jpeg}`.

  MG zapisuje znalezioną ścieżkę we fladze.
- **Auto-dopasowanie** (port `align2.py`): NCC krawędzi, z grubego do drobnego (384/768/1024), skala i przesunięcie osobno
  w X i Y. MG liczy je raz, wynik trafia do `flags.align`, a przycisk „Dopasuj ponownie” je kasuje.
  - **Nowe:** jeśli zysk NCC względem zwykłego rozciągnięcia jest mniejszy niż 6% (`MIN_GAIN`), zostaje rozciągnięcie 1:1.
    Głębia liczona na tej samej mapie (MoGe/DP2/DA3) jest już wyrównana, a „dopasowanie” do szumu krawędzi przesuwało ją
    o 1,2 px.
  - Rendery „clay” właściciela dalej się dopasowują: yard ma zysk +37% (sx 1,01, sy 1,007, tx 4,8, ty 2,8), interior +41%
    [Z, node, ok. 8,5 s].
  - Na żywo w workerze: 11–21 s, jednorazowo, tylko u MG.
- **Zimne wejście bez kosztu w `canvasReady`.**
  1. Odczekanie 3 klatek.
  2. Worker (OffscreenCanvas + createImageBitmap) dekoduje, wyrównuje, czyści i kwantyzuje. Jest awaryjna ścieżka na stronie.
  3. Upload R8 paskami po ok. 1 MiB, tylko w klatkach z zapasem (ROOM 20 ms, najpóźniej po 30 klatkach).
  4. Rozgrzanie programu przez KHR_parallel_shader_compile.
  5. Fade-in 1 s.
- **Limit wychylenia**: domyślnie 6% krótszego boku ekranu (zakres 1–12%).
- **Reduced motion** (`prefers-reduced-motion`, nasłuch na żywo) wyłącza efekt.
- Flaga per scena oraz ustawienia:
  - świat: `enabled`, `strength` (0,5), `leanCap` (0,06);
  - klient: `clientOff`, `quality` (full / light).

  Sekcja w konfiguracji sceny (tylko MG): włącz, plik głębi, poziom gruntu, siła, limit, delikatne czyszczenie, „Dopasuj
  ponownie” [Z, zapis sprawdzony].
- en + pl (`lang/`).
- Testy node: `node dev/run-tests.mjs`, 11 + 6 testów zielonych [T].
- Rozmiar głębi: małe mapy (do 2048) w pełnym rozmiarze, większe w ½ boku, nie więcej niż 4096; tryb `light` daje
  dodatkowe ½ (§13).

## Pliki

- `module.json`: v0.1.0; compatibility 14/14; `relationships.recommends` moinens-ai-gen (nie `requires`, bo nic nie
  importuję); pola url/manifest/download/bugs dla Hexnen/moinens-map-parallax.
- `scripts/core.mjs`: czysta matematyka (lean, kroki, kwantyzacja, rozmiar głębi, transformata wyrównania, fade, decyzja
  wł./wył., flagi).
- `scripts/depth-prep.mjs`: wysokości, lokalna podłoga, snap podłogi, closing, mediana, kwantyzacja.
- `scripts/align.mjs`: auto-dopasowanie z progiem `MIN_GAIN`.
- `scripts/depth-io.mjs`, `scripts/depth-worker.mjs`: dekodowanie i przygotowanie poza wątkiem głównym.
- `scripts/filter.mjs`: shader, zasób paskowy R8, klasa filtra.
- `scripts/gl-warm.mjs`: równoległa kompilacja programu.
- `scripts/scene-config.mjs`: pola w konfiguracji sceny.
- `scripts/main.mjs`: ustawienia, maszyna stanów widoku, hooki, `api` (status / refresh / realign / setAttached).
- `lang/en.json`, `lang/pl.json`.
- `dev/test-core.mjs`, `dev/test-prep.mjs`, `dev/run-tests.mjs`.
- `dev/videos/phase1/*.webm`: klipy (VP9, 5–6 MB każdy; folder jest w .gitignore).

## Źródło głębi w testach

Zgodnie z decyzją właściciela (§13 p. 10) domyślnie używam **MoGe-3** (`dev/depth-compare/<mapa>/moge3.png` → 8-bit
`<mapa>_depth.webp`). Depth Pro 2 i DA3 fp32 wgrałem jako `_depth_dp2` / `_depth_da3` i przełączałem flagą `depth`.

Moduł w fazie 1 tylko **importuje** pliki, więc nie ma jeszcze wyboru modelu w ustawieniach. Gdy dojdzie lokalna
inferencja (ai-gen), lista ma pokazywać trzy modele: MoGe-3 (domyślny), Depth Pro 2, DA3 Mono-Large **fp32**.
Ścieżka importu i dopasowania dla renderów clay działa (sprawdzone w node, wyżej).

## Klipy (`dev/videos/phase1/`, 1366×768 na pół, 12,4 s, ta sama choreografia kamery: pan, zoom 1,4, przejazd, oddalenie)

- `yard_off-vs-on_moge3.webm`, `interior_off-vs-on_moge3.webm`: domyślna siła 0,5.
- `yard_off-vs-strength1_moge3.webm`, `interior_off-vs-strength1_moge3.webm`: siła 1,0, dla oceny wyraźniejszego efektu.
- `yard_models_moge3-dp2-da3.webm`, `interior_models_moge3-dp2-da3.webm`: trzy modele obok siebie (wszystkie wł.).

Sprawdzenie ruchu: paski klatek wł. vs wył. przy zoomie 1,4 oraz mapy różnic [Z]. Podłoga i siatka zgadzają się kadr
w kadr, a tokeny stoją. Na krawędziach wychylonych obiektów widać rozciągnięte „ściany”: to zamierzony efekt POM,
czytają się jak boki obiektów.

## Wydajność (RTX 3070 Ti, ANGLE D3D11, headless Chrome, lane 8)

**Koszt GPU samego filtra** (`MX.bgCost`): timer query na samym rysowaniu siatki tła do celu wielkości ekranu, wł. vs wył.
naprzemiennie, 200 + 200 klatek po ścieżce pan + zoom 0,6–1,4. Ustawienia domyślne [Z]:

| scena | 1920×1080 med / p95 | 2560×1440 med / p95 |
|---|---|---|
| ZZ-ultra (mapa 4320×7680, głębia 2160×3840) | 0,14 / 0,16 ms | 0,28 / 0,32 ms |
| industrial-yard (3×, głębia 561×1000) | 0,10 / 0,41 ms | 0,12 / 0,21 ms |
| warehouse-interior (3×, głębia 736×1308) | 0,10 / 0,13 ms | 0,16 / 0,25 ms |

- Najgorszy przypadek, siła 1,0 i limit 12%, ZZ-ultra przy 1440p: **0,42 / 0,51 ms** [Z].
- Szacunek z propozycji to 0,5–1 ms przy 1080p, czyli zmierzony koszt jest 4–7 razy niższy.
- Budżet 6,06 ms przy 165 Hz: filtr zużywa 2–8% budżetu.
- Pomiar całej klatki (`MX.gpu`) na ZZ-ultra: klatka sceny ma ok. 14 ms GPU z dużym rozrzutem, w którym koszt filtra ginie
  (różnice −0,3…+2,1 ms między przebiegami). Dlatego do liczb wyżej służy pomiar izolowany. Na yard/interior cała klatka
  daje +0,06…+0,35 ms, zgodnie z pomiarem izolowanym.
- GTX 1080: niezmierzone. [W] Około 2–3 razy więcej, czyli ok. 0,3–1,2 ms.

**Zimne wejście** (świeży profil Chrome na każde podejście, wejście na scenę i 8 s klatek; ustawienie świata wł./wył.
naprzemiennie):

- ZZ-ultra, 3 × wł., 3 × wył.:
  - Największy przestój po canvasReady to wył. 1,5–2,4 s, wł. 1,0–2,4 s. To upload mapy przez Foundry i inne moduły,
    w obu trybach.
  - Klatki >33 ms: wł. 41/50/43, wył. 45/39/40. Klatki >50 ms: wł. 24/26/28, wył. 33/31/29.
  - **Moduł nie dodaje przestojów pierwszego wejścia** w granicach szumu [Z, n=3].
  - Fazy modułu: dekodowanie w workerze 1,6–3,7 s, upload pasków 1,1–1,5 s wall (czas GL łącznie ok. 1 ms), live po
    4,0–4,6 s. W jednym podejściu (zz3) wejście było wolne i upload jeszcze trwał w 8. sekundzie.
- warehouse-interior, 2 × wł., 2 × wył.: największy przestój wył. 702/121 ms, wł. 666/569 ms (oba w pierwszej sekundzie,
  przed startem modułu); live po 1,4–1,5 s. Mały zbiór, mieszany wynik, bez wzoru przypisującego przestoje modułowi.
- Uwaga dla czytającego liczby: wł./wył. to przełącznik świata ustawiany 3 s przed wejściem. Odczyt `readyAt` różnił się
  systematycznie między trybami (wł. ok. 0,7 s, wył. ok. 1,4 s na ZZ-ultra), czego nie umiem wyjaśnić modułem. Licz to
  jako szum procedury, nie jako zysk.

## Czego nie ma (poza fazą 1 albo świadomie odłożone)

- Światło kursora (§13: dostępne później, domyślnie wyłączone, nie budowane teraz).
- Edytor głębi, kafelkowanie i wyrównanie po stronie ai-gen (§13: docelowo w ai-gen), lokalna inferencja i wybór modelu.
- Cache spoczynku i frame guard (koszt zmierzony tak niski, że na razie zbędne [W]).
- Integracja z moinen-maps (nie dotykałem).
- Doły i woda poniżej podłogi: obcinane do podłogi.
- Szybkość auto-dopasowania w workerze (11–21 s, jednorazowo u MG; można zrównoleglić lub zmniejszyć siatkę).
- Pomiar na GTX 1080 i 4K.
- Fałszywe garby od plam światła z okien w interior dotyczyły renderu clay. Na MoGe/DP2/DA3 ich nie widać (zgodnie
  z depth-compare.md).

## Decyzje tymczasowe (do potwierdzenia)

1. ai-gen jako `recommends`, nie `requires`. Użycie tylko przez `api.depthMaps.lookup`. **Brak zmian w ai-gen.**
2. Model siły: `k = siła · 0,18 · (grid/100)`. Wychylenie skaluje się z siatką sceny, limit to ułamek krótszego boku ekranu.
3. Głębia R8 (8 bitów), a teksele gruntu mają dokładnie wartość gruntu.
4. Bez wypełniania dziur: rozciągnięte boki czytają się jak ściany.
5. Lokalna podłoga z obcięciem poniżej (bez dołów) i próg `MIN_GAIN` 6% w auto-dopasowaniu.
6. Testy na żywo na lane 8 pod trzymanym slotem heavy (wyłączność na wszystkie lane'y), bo lane 5 nigdy nie jest
   restartowany i nie podchwyci nowego modułu.

## Sprzątanie

- Sceny tymczasowe usunięte. Flaga ZZ-ultra usunięta (wcześniej jej nie było). Dokumenty ustawień modułu w świecie lane 8
  usunięte. Pauza z powrotem włączona.
- Moduł usunięty z `core.moduleConfiguration` lane 8. Serwer lane 8 zatrzymany, lock usunięty. Junction modułu, kopie map
  i pliki głębi usunięte.
- Chrome zamknięty, mój profil tymczasowy usunięty, oba sloty oddane. Nic nie działa.
