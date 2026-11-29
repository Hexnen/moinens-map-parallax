# Strome krawędzie: „prawdziwe ściany” i „lepsze wypełnienie gruntu” (prototyp)

Oznaczenia: [Z] zmierzone / sprawdzone, [T] testy node, [W] wniosek, niezweryfikowany.

## Problem

Promień paralaksy, który trafia w bok wysokiej rzeczy (ściana budynku, kontener, skrzynia, ściana krateru), dostaje
wysokość gdzieś między gruntem a dachem, ale kolor zawsze z tych samych kilku tekseli na krawędzi głębi. Cały bok to jeden
piksel krawędzi rozciągnięty w długi pas. Przy mocnym wychyleniu pas ma kilkadziesiąt pikseli ekranu.

## Co robi prototyp

Jedno przełączanie po stronie klienta (Ustawienia modułu, `edgeMode`): **Wył. (rozciąganie)** / **Ściany** / **Grunt**,
domyślnie Wył., oraz suwak `edgeStrength` 0–1 (domyślnie 1). Oba działają na żywo (to uniformy tego samego programu, bez
restartu i bez nowej kompilacji), więc przed/po da się porównać na tej samej klatce.

Wykrywanie (wspólne dla obu pomysłów, `scripts/edge-core.mjs`, bliźniak JS shadera):
- marsz i tak czyta wysokość w kroku, który trafił; to jest „góra” krawędzi. Dwa dodatkowe odczyty głębi 2 teksle przed i za
  trafieniem (wzdłuż kierunku wychylenia) dają górę i stopę ściany;
- piksel jest „na ścianie”, gdy pokazuje powierzchnię co najmniej ~1–2 px ekranu poniżej góry krawędzi, a wysokość w oknie
  próbek rośnie szybciej niż ~1 px na px (łagodne zbocza terenu zostają jak były). Przejście jest płynne (smoothstep), więc na
  krawędzi dachu nie ma szwu.

**1. Ściany.** Dach jest „złożony w dół” przez krawędź: piksel czyta mapę tak daleko za krawędzią, jak głęboko leży pod górą
ściany. Ściana ma więc kolor i fakturę dachu przy krawędzi w skali 1:1 (nie jeden rozciągnięty piksel), a ton schodzi od 0,8
pod okapem do 0,5 przy stopie (ciemniej przy gruncie).

**2. Grunt.** Odsłonięty pas jest traktowany jako grunt: piksel czyta grunt przed stopą krawędzi, odbity lustrzanie przez
stopę (tak daleko przed stopą, jak wysoko jest nad nią). Tuż pod okapem trochę cienia (do 30 %), dalej czysty grunt. Budynek
wygląda wtedy jak bryła bez widocznego boku.

**Zniszczenia.** Ten sam krok jest w programie kafli (kafle leżące na mapie i warstwy zniszczeń moinen-maps, tryb kontenera
drape). Warstwa zniszczeń na boku budynku albo w ścianie krateru czyta więc swoją własną treść złożoną (Ściany) albo odbitą
(Grunt), zamiast ciągnąć gruz z brzegu krateru w długi pas.

## Koszt

GPU, izolowany pomiar [Z] (offline: prawdziwy filtr modułu na PIXI 7 Foundry, chrome-headless-shell, ANGLE D3D11, RTX 3070 Ti,
1600×900, timer query na całym renderze, siła 1, cap 0,12, 200–300 klatek na tryb):

| scena / widok | Wył. med | Ściany med | Grunt med | dodatek |
|---|---|---|---|---|
| Industrial Yard, 3 widoki (zoom 2,2) | 0,123–0,162 ms | 0,126–0,165 ms | 0,126–0,165 ms | **+0,003–0,004 ms** |
| Warehouse Interior, 3 widoki (zoom 1,8) | 0,117–0,129 ms | 0,122–0,135 ms | 0,122–0,135 ms | **+0,005–0,006 ms** |

- To ≤ 0,1 % budżetu 6,06 ms (165 Hz). p95 rośnie tak samo jak mediana.
- Zimne pierwsze użycie: brak osobnego kosztu. Tryb to uniform, nie wariant programu; nowe linie są w tym samym programie, który
  moduł już kompiluje w tle przy wejściu na scenę (gl-warm). Pierwsza klatka po przełączeniu mieści się w tych samych p95 [Z].
- Wszystkie cztery warianty programu (tło / kafel × ze światłem / bez) kompilują się i linkują na GPU [Z].

## Na żywo: scena właściciela (lane 8) [Z]

- Kopia sceny „Industrial Yard” z głównego świata (tylko odczyt: kopia bazy scen, ten sam `_id`, poziom, kafel zapadliska,
  flagi parallaxy z poprawkami głębi i flagi moinen-maps ze zniszczeniami, pliki mapy x4, głębi MoGe-3, poprawek, kafla i
  wypalonych zniszczeń). moinen-maps na lane: kopia drzewa roboczego właściciela (0.7.12, `C:\mmwt-edgeq2`).
- Różnice wobec oryginału: bez tokenów, pogoda wyłączona (krople soczewki zasłaniały kadr), gra odpauzowana i UI ukryte na czas
  zdjęć, siła 1 i cap 0,12 (świat). Światło kursora zostało włączone jak u właściciela (siła 0,25).
- Zniszczenia: oprócz tych, które już są na scenie, dorobiłem na lane dół (poziom 3) przy krawędzi budynku po prawej i
  spłaszczenie (poziom 2) na jego dachu (`api.destruction.paint`), potem scena usunięta.
- Wynik (`live-damage-pit-flatten_100pct_1/2.png`): bez nowego trybu gruz z brzegu dołu i spłaszczenia ciągnie się w długie
  poziome pasy na ścianę budynku (to jest zgłoszony problem z destruction.md). **Ściany**: pasy zamieniają się w ciemniejszą,
  krótszą fakturę gruzu, ale wciąż widać schodkowe bloki. **Grunt**: pasy w większości znikają, na ich miejscu grunt; najczystsze.
- `live-yard-*`, `live-dmg-*`, `live-damage-owner-crater.png`, `live-sinkhole-tile_100pct.png`, `full_live-damage_*.jpg`: to
  samo na żywo (wycinki 1:1). Ściany kontenerów i skrzyń wyglądają na żywo tak samo jak offline.
- Ustawienia widać w oknie ustawień (en sprawdzone na żywo: „Steep edges (prototype)”, Off (stretched) / Walls / Ground).
- Nie mierzyłem na żywo czasu klatki ani nie nagrywałem filmu na lane (to cięższe testy); film i GPU są z harnessu offline,
  który używa tego samego filtra i tej samej głębi. Nie sprawdzone: gracz, GTX 1080, DPR 2, Warehouse Interior na żywo.

## Pliki do porównania (`dev/videos/edge-quality/`)

- `yard-*_100pct_N.png`, `interior-*_100pct_N.png`: wycinki 1:1 (320×320 px ekranu) miejsc, gdzie tryby różnią się
  najbardziej, w kolejności Wył. | Ściany | Grunt.
- `full_yard-a_*.jpg`, `full_interior-b_*.jpg`: całe klatki 1600×900 tych samych widoków.
- `yard-before-walls-ground.webm`, `interior-before-walls-ground.webm`: kamera w ruchu (5 s), trzy panele obok siebie,
  wycinek 600×900 z tej samej klatki.
- Zrobione `node dev/edge-shots.mjs <katalog> --scene yard|interior [--video] [--time]` (pliki scen: mapa x4, głębia MoGe-3 i
  zapisane poprawki głębi właściciela; siła 1, cap 0,12).

## Słabe strony

- **Ściany:** złożony dach to lustrzane odbicie. Przy dachach z wyraźnym wzorem przy okapie (okna świetlików, skrzynie) widać
  „podwojony” wzór na ścianie. Kolor zawsze z dachu, więc ściana kontenera ma kolor jego dachu, a nie boku.
- **Ściany:** głębia AI ma krawędzie nie tam, gdzie obraz. Gdzie głębia mówi „ściana”, a na obrazie jest jasna podłoga (plama
  światła z okna w Warehouse Interior, przejście w drzwiach), Ściany robią ciemny prostokąt z ostrą pionową krawędzią. To prawda
  geometrii głębi, ale wygląda gorzej niż jasne rozciągnięcie.
- **Grunt:** lustro gruntu przy dużym wychyleniu kopiuje obiekty leżące przed budynkiem (jasna plama, linie, skrzynki) do pasa
  za nim. Budynek zaczyna „wisieć”, bo nie ma boku.
- Oba: tylko piksele, których marsz trafił w bok; ostre załamanie wysokości wewnątrz jednego teksla wciąż daje 1–2 px przejścia.

## Rekomendacja

- **Do dalszej pracy: Ściany jako domyślny wygląd budynków i kontenerów.** Na ścianach budynków, kontenerów i skrzyń daje
  najwięcej: zamiast białej lub szarej smugi jest ciemniejszy bok z fakturą, który czyta się jak ściana. Koszt pomijalny.
- **Grunt jest lepszy dla zniszczeń i dla płaskich obiektów** (gruz na brzegu krateru, spłaszczony dach, niskie skrzynie):
  usuwa długie pasy najczyściej. Na wysokich budynkach budynek „wisi”, bo nie ma boku.
- Najlepsza wersja to pewnie połączenie: Ściany dla tła, Grunt dla warstw zniszczeń (program kafli / drape). Kosztuje to tyle
  samo; potrzebny tylko drugi uniform dla filtra kafli. Do decyzji właściciela.
- Przed wydaniem: zmiękczyć ostre pionowe cięcie tam, gdzie głębia nie zgadza się z obrazem (np. nie przyciemniać ściany, gdy
  kolor złożonego dachu bardzo różni się od rozciągniętego), sprawdzić gracza i słabsze GPU. Dziś domyślnie Wył.
