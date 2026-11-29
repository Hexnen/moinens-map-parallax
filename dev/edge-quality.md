# Strome krawędzie: jeden automatyczny wygląd

Oznaczenia: [Z] zmierzone / sprawdzone, [T] testy node, [W] wniosek, niezweryfikowany.

## Problem

Promień paralaksy, który trafia w bok wysokiej rzeczy (ściana budynku, kontener, skrzynia, ściana krateru), dostaje
wysokość gdzieś między gruntem a dachem, ale kolor zawsze z tych samych kilku tekseli na krawędzi głębi. Cały bok to jeden
piksel krawędzi rozciągnięty w długi pas. Przy mocnym wychyleniu pas ma kilkadziesiąt pikseli ekranu.

## Decyzja właściciela (2026-11-29)

Nic do przełączania. Jeden wygląd, domyślnie włączony, najlepszy wszędzie: „Ściany” na budynkach, kontenerach i terenie,
„Grunt” na warstwach zniszczeń moinen-maps, bez ciemnego bloku tam, gdzie głębia AI nie zgadza się z obrazem.

## Co robi teraz (`scripts/edge-core.mjs`, `scripts/filter.mjs`)

Wykrywanie jak w prototypie: marsz i tak czyta wysokość w kroku, który trafił („góra” krawędzi); dwa dodatkowe odczyty głębi
2 teksle przed i za trafieniem dają górę i stopę ściany. Piksel jest „na ścianie”, gdy pokazuje powierzchnię co najmniej
~1–2 px ekranu poniżej góry, a wysokość rośnie szybciej niż ~1 px na px (łagodne zbocza zostają). Przejście płynne.

- **Mapa i zwykłe kafle (tryb auto):** ściana. Dach jest „złożony w dół” przez krawędź (piksel czyta mapę tak daleko za
  krawędzią, jak głęboko leży pod górą), ton 0,8 pod okapem do 0,5 przy stopie.
- **Test obrazu (nowe):** zanim ściana zostanie użyta, shader porównuje kolor rozciągniętej krawędzi (to, co pokazałoby
  zwykłe rozciąganie) z gruntem przed krawędzią (2 odczyty: 4 i 8 tekseli przed trafieniem). Jeśli oba są tego samego koloru
  (odległość RGB < 0,05–0,12, płynnie), obraz nie ma w tym miejscu żadnej krawędzi, a głębia ma; jeśli przy tym ściana
  odbiegałaby od tego koloru (> 0,15–0,30, płynnie), byłaby blokiem na gładkiej podłodze. Tylko wtedy pas wypełnia grunt
  (odbity przez stopę, jak „Grunt”). Ściana podobna do krawędzi zostaje ścianą (ciemne podwórze, ciemna ściana).
  Bliźniak JS: `pictureAgrees()`; ściana jako `edgeStep()`.
- **Warstwy zniszczeń moinen-maps (program kafli w trybie kontenera, drape.mjs):** zawsze grunt. Gruz z brzegu dołu i
  spłaszczonego dachu nie ciągnie się w pasy po ścianie.
- Tryb to uniform `uEdge` tego samego programu: 0 rozciąganie, 1 auto, 2 grunt. Filtr tła daje 1, filtr kafla daje 1 albo 2
  (`this.container`). Brak nowych wariantów programu, brak kompilacji przy przełączaniu [T].

## Ustawienie i migracja

- Jedno ustawienie klienta `edges` („Strome krawędzie”, bool, domyślnie **wł.**), jako bezpiecznik do porównania. Działa na
  żywo (uniform).
- Ustawienia prototypu `edgeMode` i `edgeStrength` nie są już rejestrowane; ich zapisane wartości są usuwane z localStorage
  przy starcie. Nic nie przechodzi dalej: prototyp był domyślnie wyłączony i służył tylko do porównań, a właściciel chce jeden
  wygląd włączony. Siła zawsze 1.
- Klucze językowe: `MMPX.Settings.Edges.Name/Hint` (en, pl); stare `EdgeMode.*`, `EdgeStrength.*` usunięte (test-lang to
  sprawdza) [T].

## Weryfikacja offline [Z]

`node dev/edge-shots.mjs <katalog> --scene yard|interior [--modes off,on] [--damage] [--video] [--time]` (prawdziwy filtr
modułu, PIXI 7 Foundry, chrome-headless-shell, ANGLE D3D11, RTX 3070 Ti, 1600×900, głębia MoGe-3 + poprawki właściciela,
siła 1, cap 0,12). Te same widoki i te same wycinki 320×320 co przy prototypie. Każdy obejrzany.

- **Industrial Yard a/b/c** (`auto-yard-*_100pct_N.png`, „przed | nowe”): wszędzie wygląd ścian jak w prototypie
  (ciemniejszy bok kontenera, ściany budynków z fakturą). Test obrazu prawie nigdzie nie zmienia ścian w grunt; pojedyncze
  piksele w teksturach żwiru, niewidoczne na wycinkach 1:1.
- **Warehouse Interior a/b/c** (`auto-interior-*`): ściany jak w prototypie. **interior-b_1** (plama światła z okna w
  drzwiach): ciemny blok z ostrym pionowym cięciem zniknął, światło przechodzi jak przy rozciąganiu; zostaje ~20 px ciemnego
  boku przy ościeżnicy (tam obraz ma swoją krawędź). Porównanie z prototypem „Ściany”: `auto-interior-b-proto-vs-nowe_100pct_1/2.png`.
- **Zniszczenia offline** (`auto-dmg-*`, `--damage`): zastępnik warstwy zniszczeń (proceduralny gruz w jednym kontenerze z
  filtrem kafla w trybie kontenera, głębia pod nim spłaszczona albo z dołem jak w drape-core) przy budynkach i kontenerach
  Industrial Yard. Przed: gruz z dołu i spłaszczenia ciągnie się w poziome pasy; nowe: gruz zostaje w swoim kształcie, pasy
  znikają, tło dookoła ma ściany.
- Film (`auto-yard-przed-nowe.webm`, `auto-interior-przed-nowe.webm`): 5 s, kamera w ruchu, dwie pełne klatki pod sobą
  („przed” u góry, „nowe” na dole). Osobno sprawdzony wolny przejazd nad drzwiami interior-b i nad kontenerem yard-a (24
  klatki): bez migotania na kontenerze; przy drzwiach kilka krótkich ciemnych kresek (patrz słabe strony).
- Całe klatki: `auto-full_yard-a_*.jpg`, `auto-full_interior-b_*.jpg`, `auto-full_dmg-a_*.jpg`.

## Koszt GPU [Z]

Ten sam harness, `--time`: 10 klatek pod jednym zapytaniem timera (karta nie zasypia na niskich zegarach), tryby na przemian
w blokach po 40 próbek, 320 próbek na tryb i widok, trzy przebiegi (`auto-time-*.json`):

| widok | przed (rozciąganie) med | nowe med | dodatek |
|---|---|---|---|
| Industrial Yard a/b/c (zoom 2,2) | 0,134–0,177 ms | 0,156–0,182 ms | **+0,004–0,009 ms** typowo (rozrzut −0,007…+0,027: szum) |
| Warehouse Interior a/b/c (zoom 1,8) | 0,156–0,165 ms | 0,165–0,175 ms | **+0,007–0,016 ms** |

- ≤ 0,3 % budżetu 6,06 ms (165 Hz). p95 bez wyraźnej zmiany. Dodatkowe odczyty (3 tekstury: grunt 2×, ściana; odbicie gruntu
  tylko gdy test go wybiera) są tylko na pikselach boku.
- Zmierzone tylko tło. Program kafla (zniszczenia) robi tam mniej (grunt, bez testu obrazu); nie mierzyłem go osobno.
- Brak osobnego kosztu zimnego startu: te same cztery programy co dotąd (tło / kafel × ze światłem / bez), kompilowane w tle
  przy wejściu na scenę. Wszystkie cztery kompilują się i linkują na GPU (`edge-shots` wypisuje `compile`) [Z].

## Testy [T]

`node dev/run-tests.mjs` przechodzi. `dev/test-edge.mjs`: przełącznik i tryby (auto dla mapy i kafli, grunt dla kontenerów,
wył. wszędzie), geometria ściany i gruntu, test obrazu (plama światła → grunt, prawdziwa krawędź → ściana, ciemna ściana na
ciemnym gruncie → ściana, płynne przejście), shader we wszystkich czterech wariantach ma te same liczby co bliźniak, oba filtry
ustawiają `uEdge` z przełącznika, stare ustawienia nie są rejestrowane i są usuwane. `dev/test-lang.mjs`: klucze `Edges.*`
są, klucze prototypu nie.

## Słabe strony, które zostały

- **Krótkie ciemne kreski przy plamie światła** (interior-b): gdy odczyt gruntu trafi w kreskę tuszu na podłodze, test uznaje
  krawędź za prawdziwą i te piksele dostają ścianę. Kilka kresek po ~10×3 px; w ruchu skaczą. Mediana z 3 odczytów gruntu je
  usuwa, ale dodaje jasne kropki w ciemnych ścianach podwórza, więc zostało „maksimum z 2”. [Z]
- **Lustro dachu na ścianie:** dach z wyraźnym wzorem przy okapie (świetliki, skrzynie) daje „podwojony” wzór; kolor ściany
  zawsze z dachu (bok kontenera ma kolor jego dachu). Bez zmian wobec prototypu; nie znalazłem taniej poprawki bez straty.
- **Grunt kopiuje rzeczy sprzed budynku** przy dużym wychyleniu (dotyczy teraz tylko zniszczeń i miejsc, gdzie test wybrał
  grunt, czyli niskich pasów).
- Oba: ostre załamanie wysokości wewnątrz jednego teksla wciąż daje 1–2 px przejścia.
- Test obrazu patrzy na kolor, nie na sens: krawędź budynku, którego dach ma kolor gruntu, a bok wyszedłby dużo ciemniejszy,
  dostanie grunt zamiast ściany. Na obu scenach nie widziałem takiego miejsca. [W]

## Czego nie sprawdziłem

- Na żywo (lane): nowa wersja nie była uruchomiona w Foundry. Lane 20 był zajęty przez inny test przez cały czas pracy, a
  zasada to jeden serwer lane naraz. Zniszczenia sprawdzone tylko offline na zastępniku, nie na prawdziwej warstwie moinen-maps
  (gruz z moinen-maps, efekty `fx`, kafel zapadliska). Ustawienie w oknie ustawień i usunięcie starych kluczy nie widziane na
  żywo.
- Gracz, GTX 1080, DPR 2, scena ze światłem kursora (warianty ze światłem kompilują się, test-edge sprawdza źródło, ale zdjęć
  nie robiłem).

## Historia: prototyp (1d2805a)

Prototyp miał ustawienie `edgeMode` (Wył. / Ściany / Grunt, domyślnie Wył.) i `edgeStrength` 0–1. Pliki prototypu w
`dev/videos/edge-quality/` (bez przedrostka `auto-`): `yard-*`, `interior-*` (Wył. | Ściany | Grunt), `live-*` (na żywo, lane 8,
kopia sceny Industrial Yard z prawdziwymi zniszczeniami: dół poziom 3 i spłaszczenie poziom 2), `*-before-walls-ground.webm`.

- Koszt prototypu (pomiar jedną klatką na zapytanie): +0,003–0,006 ms dla Ścian i Gruntu.
- Wnioski prototypu, które dały obecny wygląd: Ściany najlepsze na budynkach i kontenerach; Grunt najczystszy na zniszczeniach
  (na żywo: pasy z brzegu dołu i spłaszczenia w większości znikają, Ściany zostawiały schodkowe bloki); Ściany robiły ciemny
  prostokąt z ostrym pionowym cięciem tam, gdzie głębia AI mówi „ściana”, a obraz pokazuje jasną podłogę (plama światła w
  drzwiach Warehouse Interior) — to naprawia test obrazu.
