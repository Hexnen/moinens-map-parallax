# Moinen's Map Parallax: faktura powierzchni (2026-12-03, prototyp)

Oznaczenia: [Z] zmierzone na żywo (lane 20, Chrome w panelu, RTX 3070 Ti), [T] testy node, [W] wniosek, niezweryfikowany.

Problem (właściciel): mapa głębi daje same bloki (płaskie dachy, pionowe ściany), bez faktury. Zatwierdzone do prototypu:
opcja 1 (faktura tylko w świetle) i opcja 3 (drobna faktura w wysokości). Opcja 2 (zaokrąglone krawędzie) odrzucona przez
właściciela w trakcie: nie ma jej w kodzie. Opcja 4 (8-bitowe schodki) tylko zmierzona.

**Decyzja właściciela 2026-12-03: zostaje opcja 1 bez zmian (domyślnie wł., siła 0,3; potem siła świata 0,8, sekcja „Kto decyduje”). Opcja 3 przetestowana i USUNIĘTA
z kodu** (ustawienia, klucze lang, ścieżka w workerze/depth-io/main, testy): na bezpiecznym capie niewidoczna, powyżej capu
ryzyko (migotanie, wgniecione malowane cienie, nieplaska podłoga kafelków). Głębia (bajty q, 16-bitowa trzymana głębia,
nachylenia, test płaskiej podłogi kafelków) jest identyczna jak przed pracą nad fakturą. Opis opcji 3 niżej to zapis próby.

## Kto decyduje (właściciel 2026-12-03, po 0.2.6)

Siłę faktury ustala MG dla wszystkich, nie każdy klient osobno.

| poziom | ustawienie | klucz | domyślnie |
|---|---|---|---|
| świat (MG) | Faktura powierzchni / Surface texture: wł./wył. dla wszystkich scen (główny wyłącznik) | `detail` | wł. |
| świat (MG) | Siła faktury / Surface texture strength: 0,05–1, krok 0,05, dla scen bez własnej | `detailStrength` | **0,8** |
| scena (flaga, zakładka Paralaksa → Wygląd światła) | Faktura powierzchni: Jak w świecie / Własna siła / Wyłączona | `flags.<mod>.detail` = `world`/`own`/`off` | `world` |
| scena | Siła faktury (aktywna tylko przy „Własna siła”; podpowiedź pokazuje wartość świata) | `flags.<mod>.detailStrength` | – |
| klient | Wyłącz u mnie fakturę powierzchni / Turn the surface texture off for me (słaby komputer) | `detailOff` | wył. |

Reguła (light.mjs `detailChoice`, testy w dev/test-surface-detail.mjs): klient „wył. dla mnie” > świat wył. (na żadnej scenie,
także z własną siłą sceny, jak przełączniki świata paralaksy i światła) > scena `off` > siła = własna sceny albo świata.
Zmiana siły (świat lub scena) to tylko uniform: u wszystkich od razu, bez przeładowania i bez ponownego bake'u (main.mjs
`readDetail` w `updateLook`, wywoływane z onChange ustawień, `updateScene` i podglądu zakładki sceny). Włączenie/wyłączenie
restartuje widok (inny program, inny bake), jak wcześniej. `api.status().surfaceTexture` = {on, strength, why}.

Migracja z ≤ 0.2.6 (dwa ustawienia KLIENTA `lightDetail` / `lightDetailStrength`, siła domyślna 0,3): przy starcie każdego
klienta stare `lightDetail = false` → `detailOff = true`; obie stare wartości usuwane z localStorage. Stara siła klienta
jest porzucana na każdym kliencie, także u MG: właściciel w tym samym czasie ustalił domyślną siłę świata 0,8, a wartość
zostawiona w jakiejś przeglądarce MG (tory testowe, nagrania) nie powinna jej nadpisać. MG ustawia siłę w ustawieniach świata.

## Opcja 1: faktura w świetle (świat `detail`, domyślnie wł., siła `detailStrength` 0,8; do 0.2.6 klient `lightDetail` / 0,3)

- Worker (zadanie `load`, depth-io.mjs) pobiera obraz mapy, rysuje go w rozmiarze głębi (bez wyrównania: tekstura głębi leży
  na prostokącie mapy), liczy luminancję, lekko rozmywa (σ 0,7 teksela, szum/JPEG), odejmuje rozmycie σ = 0,08 pola siatki
  (górnoprzepustowy: zostają cegły, dachówki, bruk, deski, szwy), ściska tanh na skali odpornej (2,5 × średnie |hp|),
  różnice centralne → gradient, długość gradientu miękko obcięta na 3 × średniej (ostra krawędź malowanego cienia = co najwyżej
  mocny szew). Wynik: tekstura RG8 w rozmiarze głębi (light.mjs `detailBump` / `detailGrad`).
- Shader: tylko program tła ze światłem (`fragmentSource(light, false, true)`); jeden odczyt `uDetail` w `direct()`, PO teście
  plamy (piksele poza światłem nic nie czytają); gradient dodany do nachylenia normalnej (`sl += …`). Żaden piksel się nie
  przesuwa: march, tokeny, kafelki, pogoda, zniszczenia widzą tę samą głębię co bez faktury.
- Kafelki: własna faktura z WŁASNEGO obrazu kafelka; grunt pogody: faktura MAPY pod nim; zniszczenia i efekty: bez (sekcja
  "Kafelki i warstwy moinen-maps" niżej).
- Siła: `uDetailK = siła × 0,05 pola × teksele na pole` (nachylenie bezwymiarowe, niezależne od zoomu).
- Wył. = źródło shadera identyczne bajt w bajt jak przed zmianą (porównane z HEAD dla wszystkich 4 wariantów) [T], brak
  tekstury, ten sam klucz cache, to samo zadanie workera.
- Przełącznik restartuje widok (inny program, inny bake); siła to uniform (na żywo).

## Kafelki i warstwy moinen-maps (właściciel 2026-12-03)

- **Kafelki**: ten sam bake co mapa (depth-io.mjs `detailOf`, zadanie workera `tileDetail`) z WŁASNEGO obrazu kafelka, raz na obraz
  i rozmiar bake'u (klucz `src|WxH|sigma`), wspólna tekstura RG8 dla wszystkich kafelków z tym obrazem (scripts/tile-detail.mjs).
  Rozmiar: natywny, najwyżej 100 tekseli na pole siatki i 2048 na bok (light.mjs `tileDetailSize`); filtr górnoprzepustowy
  w polach siatki jak na mapie. Jedno zadanie naraz, wysyłka pasami (≤ 1 MB / klatkę), filtr kafelka przebudowany z wariantem
  `"tile"` dopiero gdy tekstura jest cała na GPU. Wideo-kafelki: bez.
- Shader kafelka (`fragmentSource(light, true, "tile")`): jeden odczyt w `direct()` po teście plamy i po zerowaniu nachylenia
  podniesionego kafelka, przy uv kafelka powierzchni oświetlanej (`otherMatrix * (vTextureCoord + d)`); gradient → nachylenie na
  ekranie przez `uDetailM` (vec4, light.mjs `tileDetailM`: macierz sprite'a × rozmiar bake'u × siła × 0,05 × px pola na ekranie),
  więc obrót, lustro i rozciągnięcie kafelka są uwzględnione, a przy tej samej gęstości wychodzi dokładnie wzmocnienie mapy [T].
  Na żywo: obrócony o 90° i obrócony+lustrzany kafelek mają relief oświetlony z tej samej strony co mapa obok [Z].
  Siła i przełącznik te same co mapy (sekcja „Kto decyduje”).
- Pamięć: obrazy nieużywane przez żaden kafelek zostają (cofnięcie, ponowne położenie) do 32 MB / 24 sztuk, potem najstarsze
  zwalniane (`evictable`); całość zwalniana z widokiem (zmiana sceny, restart, wyłączenie). Zmiana sceny: tekstury RG8
  8 → 2 (zostają tylko nachylenia i faktura mapy nowej sceny) [Z].
- **Grunt pogody** (mokry grunt, kałuże, śnieg, piasek: warstwa liniowa drape.mjs): faktura MAPY pod nią przy uv mapy, ta sama
  tekstura i to samo wzmocnienie co tło (wariant `"map"`, 1 odczyt, zero nowych tekstur i zadań). Deszcz: różnica
  niewidoczna (p99 0,7 poziomu); śnieg: p99 3, p99,9 7 poziomów: śnieg na bruku dostaje relief bruku (spójny z mapą obok) [Z].
- **Zniszczenia: BEZ faktury.** Sprawdzone w tej samej klatce (A/B przez zerowanie `uDetailM`): gruz kraterów dostaje relief
  UKRYTEJ pod nim mapy (bruk, a krawężnik przechodzi przez krater jako linia, do 50 poziomów) - wygląda źle; własnej
  faktury gruzu nie ma tanio (rysunek jest dynamiczny). Warstwa efektów (ogień, dym): bez (to nie powierzchnia).
  **Zastąpione 2026-12-03/04 (właściciel: „faktura do zniszczeń, ich krawędzi i odłamków”):** faktura mapy dalej NIE wchodzi pod
  zniszczenia, ale warstwa zniszczeń ma własny relief, wariant `"self"` (filter.mjs, light.mjs `selfDetailU`, test
  `dev/test-damage-relief.mjs`): w `direct()`, po teście plamy, 4 sąsiednie odczyty WŁASNEGO wejścia filtra (jasność narysowanego
  gruzu, jeden piksel artu w każdą stronę; jasne = wyżej; puste miejsca warstwy nie robią fazy na obrysie) → nachylenie z miękkim
  limitem (`SELF_GAIN` 8, `SELF_CLIP` 2), oświetlone jak faktura mapy (`DETAIL_LIGHT`, bez soczewki). Krawędzie krateru, płyty i
  odłamki dostają jasną/ciemną fazę, biały pył mniej się przepala. Ten sam przełącznik i siła co faktura mapy (`detailS`); wył. =
  zwykły program kafelka. Zero tekstur i zadań, program grzany w tej samej ścieżce co `"tile"`/`"map"` (tiles-live.mjs).
  Relief UKRYTEJ mapy jest wyciszany pod zniszczeniami w samej teksturze faktury (drape-core `quietDetail`, w łatce i w
  `flattenAll` przy ładowaniu; cofnięcie przywraca bajty), więc ani tło, ani grunt pogody nie pokazują bruku przez krater (krater:
  średni |gradient| 0 zamiast 20,98 [Z]). Koszt GPU bez zmian w pomiarze (lane 8, DPR 2: drape 0,29 → 0,29 ms, mapa 0,65 →
  0,64-0,67 ms) [Z]. Klipy: `dev/shots/damage-relief/` (sbs-*.webm przed|po, zz-live-on/off.png A/B tej samej klatki).
- Wył.: programy kafelków i drape bajt w bajt jak HEAD, brak tekstur kafelków i zadań `tileDetail` [T][Z].

Koszt [Z] (lane 20, ZZ-sdt-tiles = kopia ZZ-sd-street + 53 kafelki, wszystkie z filtrem w kadrze, w tym podniesione, obrócone, lustrzane;
GPU timer query wokół każdego przebiegu filtra, suma na klatkę, mediana 90 klatek, DPR 2 = 2880×1800, zoom 0,6, światło w środku):

| przebieg | wył. | wł. |
|---|---|---|
| 53 filtry kafelków razem | 1,431 / 1,440 ms | 1,380 / 1,420 ms |
| drape (zniszczenia + grunt pogody, śnieg) | 0,689 ms | 0,683 ms |
| mapa | 0,633 ms | 0,641 ms |
| cała klatka | 4,14-4,22 ms | 4,19-4,28 ms |

Różnice w granicach szumu. Bake kafelków: 4 obrazy (1200², 1900×1340, 440×580, 440×640) razem 216-333 ms w workerze,
8 bake'ów (2 rozmiary) 3,4 MB tekstur.

## Opcja 3 (USUNIĘTA 2026-12-03, zapis próby): faktura w wysokości (`heightDetail`, świat, domyślnie WYŁ., siła 0,5, cap)

- Ten sam bump dodany do wysokości PRZED czymkolwiek innym (G16 do malowania, bajty q, nachylenia, test płaskiej podłogi
  kafelków): jedno źródło prawdy, tokeny/kafelki/pogoda/zniszczenia jadą po tych samych bajtach. Tokeny czytają medianę z pół
  pola, więc drobny relief prawie ich nie rusza (±1 bajt zmierzone [Z]).
- Amplituda ±1 bumpa = siła × 0,05 pola (cap: 0,0227 j. wys. ≈ 5,8 bajta).
- Nie na wypalonej głębi (png16: jej wysokości są już ostateczne; uwaga: wypalenie z włączoną opcją zapisze fakturę na stałe).
- Klucz cache workera ma `hd<amp>` tylko gdy włączona.
- Efekt uboczny: podłoga nie jest już idealnie płaska → test `flatUnder` kafelków przestaje uznawać ich podłoże za płaskie
  (więcej kafelków dostaje filtr) [W].

## Koszt (GPU timer query, DPR 2, 2880×1800, przebieg filtra mapy, mediana 120 klatek) [Z]

| mapa / widok | wył. | faktura w świetle | + wysokość (opcja 3, usunięta) |
|---|---|---|---|
| ZZ-sd-warehouse (5102×6650, głębia 2551×3325), zoom 0,35, plama na cały ekran | 1,10 / 1,16 / 1,11 ms | 1,10 / 1,10 ms | 1,16 ms |
| ZZ-sd-street (4320×7680, 2160×3840), zoom 0,5 | 0,45 ms | 0,44 ms | 0,40 ms |
| ZZ-sd-street, zoom 1,5 | 0,61 ms | 0,56 ms | 0,57 ms |
| ZZ-sd-yard (561×1000), zoom 1,8 | 0,42 ms | 0,44 ms | 0,45 ms |

Różnice w granicach szumu (±0,05 ms). Cała klatka 1,2–2,0 ms GPU.

Load: bake faktury w workerze 1,2–1,7 s (warehouse 1,6 s, street 1,2 s; Node: 2160×3840 ≈ 0,95 s), wysyłka tekstury RG8
pasami ≤ 1 MB/klatkę (GL łącznie +2…+9 ms rozłożone). Długie zadania na stronie przy przeładowaniu widoku występują też BEZ
faktury (0,1–4,2 s, nieregularnie; seria 6+6 przeładowań) – istniejący problem, nie z tej zmiany; nie zbadany do końca [Z/W].

## 8-bitowe schodki (opcja 4) [T/W]

Analiza na 4 głębiach (MoGe-3, 16 bit) przez pełne `prepareHeights`, źródło 8-bitowe i 16-bitowe:
- 44–66 % nie-gruntowych tekseli leży na łagodnych zboczach (0,1–3 bajta/teksel), średnio 0,6–1,05 bajta/teksel; tarasy
  równych bajtów mają średnio 4,6–5,7 teksela długości.
- 8-bitowe vs 16-bitowe źródło: statystyki praktycznie identyczne (bajt q i tak jest 8-bitowy).
- Błąd kwantyzacji ≤ 0,5 bajta = ≤ 0,5/255 j. wys.; przesunięcie = L × Δh, |L| ≤ cap (6 % krótszego boku ekranu, niezależnie od
  zoomu) → skok na granicy tarasu ≤ cap/255 ≈ 0,21 px CSS (900 px wysokości; 0,42 px urządzenia przy DPR 2), błąd ≤ połowa;
  przy capie 12 % ≈ 0,42 px CSS. Liniowe filtrowanie R8 robi z każdego skoku rampę na 1 tekselu.
- Światło liczy nachylenia z float (przed kwantyzacją, rozmyte) → schodki w cieniowaniu nie występują.
- Wniosek: tarasy są w danych, ale ich widoczny efekt to < 0,5 px urządzenia; nie warto R16 / dithera teraz.

## Klipy (dev/shots/surface-detail/, gitignored)

`sd-<mapa>-<off|light|height>.webm` (height = opcja 3, usunięta; nagrane przed usunięciem) (6–7 s, 1440×900, DPR 1, ten sam pan kamery, światło krąży wokół środka),
`sd-street-heightmax.webm` (wysokość na capie). `frames/` porównania i paski klatek.

Kafelki / pogoda (2026-12-03, ZZ-sdt-tiles, 1440×900, DPR 1, 6-7 s): `sdt-tiles-<off|on>.webm` (5 kafelków: płaski, obrócony o 90°,
podniesiony dach, obrócony+lustrzany, podłoga; zoom 1,2, światło krąży), `sdt-snow-crater-<off|on>.webm` (śnieg + krater,
53 kafelki; płatki i pokrywa śniegu różnią się między przebiegami - porównanie A/B tylko ze stopklatek tej samej klatki).

## „Soczewka pod kursorem” (właściciel 2026-12-03) - przyczyna i poprawka

Zmierzone [Z] (lane 20, ZZ-sd-street, 1440×900, zoom 1, siła 0,8; `dev/lens-ab.mjs` + `dev/lens-ab.py`: dopasowanie bloków NCC,
odporne na zmianę jasności; klipy i klatki w `dev/shots/lens-ab/`):
- Paralaksa nie zależy od kursora: światło wyzerowane, kursor w A i w B - klatki identyczne bajt w bajt. Wyłączenie paralaksy nie
  zmienia wyniku niżej (1,96 vs 1,97 px).
- Światło bez faktury: nic się nie przesuwa (0,11 px, poziom szumu).
- Faktura 0.2.6 (nachylenie bumpa dodane do normalnej światła): bump to górnoprzepustowa luminancja samego obrazu, więc relief
  oświetlony w kierunku kursora = pochodna obrazu wzdłuż tego kierunku = obraz przesunięty promieniowo (średnio 0,7 px do kursora,
  do 6,6 px). Gdy światło przejedzie 300 px nad tymi samymi miejscami, faktura „pływa” średnio 1,97 px (p90 5, max 7). Do tego
  relief był najsilniejszy w pierścieniu 200-300 px od kursora, słaby w środku (std 4,3 / 6,2 poziomu): brzeg soczewki.
- Hipoteza właściciela (relief tylko pod światłem) też prawdziwa: w plamie 4-7 poziomów, daleko 0,5-1,4. To jest zamierzone
  (opcja 1), ale razem z przesunięciem i pierścieniem dawało wrażenie szkła.

Poprawka (filter.mjs, wszystkie 3 warianty: mapa, kafelek, grunt pogody): faktura nie wchodzi już do normalnej; jej relief jest
oświetlony ze STAŁEGO kierunku (light.mjs `DETAIL_LIGHT`, z lewej-góry, ~59°) i mnoży plamę (`att`), czyli zmienia tylko jasność
pod światłem. Pływanie 1,97 → 0,13 px (= bez faktury 0,11), stałe przesunięcie bez kierunku promieniowego (−0,71 → −0,00 px),
relief najsilniejszy pod kursorem i łagodnie gaśnie z plamą (0-100 px 7,7, 200-300 px 3,7, 400-520 px 1,2): bez pierścienia.
Sprawdzone też: „centre” (relief od kursora, ale szczyt w środku) - nadal pływa 1,36 px, odrzucone; „steady” (słaby relief
wszędzie ze stałego światła) - faktura widoczna na całej mapie także bez światła: zmienia wygląd poza plamą, niewdrożone
(propozycja dla właściciela). Siła i przełączniki bez zmian.

## „Na całej” jako wybór, mocniejszy relief zniszczeń (właściciel 2026-12-04)

- **Gdzie faktura** (świat `detailWhere` = `light` / `whole`, domyślnie `whole`; scena `flags.<mod>.detailWhere` = `world` / `light` /
  `whole`, w zakładce Paralaksa pod siłą faktury): „Tylko w świetle” = jak dotąd; „Cała mapa” = dodatkowo słaby stały relief na całej
  powierzchni (mapa, kafelki, grunt pogody, relief „self” zniszczeń), oświetlony z tego samego `DETAIL_LIGHT`, tylko jasność, na
  składowej otoczenia (`amb = uAmb × relief(uSteady × sd)`); plama zostaje z pełnym reliefem. `uSteady` = `DETAIL_STEADY` (0,2) × wejście
  światła (light.mjs `steadyOf`), liniowo z siłą (bo nachylenie już jest liniowe). Tylko uniform: przełączanie na żywo, bez restartu i
  bez bake'u. Przy `light` odczyt faktury dalej tylko w `direct()` po teście plamy (gałąź po uniformie) [T].
- 0,2 wybrane z klipów (`dev/shots/steady/st1-street-*.webm`, siła 0,8): 0,35 wygląda jak filtr „emboss” na gładkim betonie, 0,12
  ledwo widać; 0,2: bruk i szwy czytają się jako relief, beton dostaje tylko trochę ziarna [Z].
- Koszt [Z] (lane 20, ZZ-sdt-tiles + śnieg + krater, DPR 2 = 2880×1800, zoom 0,6, mediana 90 klatek, dwa przebiegi):
  mapa 0,584/0,604 → 0,607/0,610 ms, 5 kafelków 0,310/0,314 → 0,317/0,319 ms, drape (grunt+zniszczenia) 0,666/0,668 → 0,672/0,676 ms,
  klatka 2,76-2,80 ms w obu: +0,01-0,02 ms.
- Relief zniszczeń: `SELF_GAIN` 8 → 14, `SELF_CLIP` 2 → 2,5 (słaby relief +75 %, najmocniejsze krawędzie +40 %, cap 4 → 5,6);
  `dev/shots/steady/sbs-damage-before-after.webm` (przed | po, światło krąży nad kraterem) [Z].
