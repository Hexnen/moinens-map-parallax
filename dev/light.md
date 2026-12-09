# Moinen's Map Parallax: światło z kursora (2026-11-28)

Oznaczenia: [Z] zmierzone/zweryfikowane na żywo (lane 8, headless Chrome, RTX 3070 Ti), [T] testy node, [W] wniosek, niezweryfikowany.

## Jak MG to włącza

Konfiguracja sceny → zakładka **Podstawy** → sekcja „Paralaksa mapy” → ramka **„Światło z kursora”** → **„Włączone na tej
scenie”** → Zapisz. Scena musi mieć mapę głębi (ta sama co dla paralaksy: znaleziona automatycznie albo wskazana w polu
„Mapa głębi”). Paralaksa na scenie nie musi być włączona: światło działa z nią albo bez niej.

## Co to robi

- Każdy klient świeci **własnym kursorem**, bez synchronizacji (§7, §13.2). Inni gracze nie widzą cudzego światła.
- Punktowe światło nad gruntem pod kursorem: Lambert z normalnych głębi, miękka plama Gaussa, **prawdziwe krótkie cienie**
  (16 kroków ku światłu przez pole wysokości, tylko po tej części promienia, która jest jeszcze poniżej najwyższego punktu mapy;
  półcień rośnie z odległością od przeszkody; dither kroków przypięty do tekseli mapy, więc nie pełza przy ruchu kamery).
- Normalne: worker liczy z gładkich (float) wysokości po czyszczeniu **mapę nachyleń RG8** (rozmycie 3× box ≈ Gauss σ = 0,4 %
  krótszego boku, min 1,2 teksela; różnice centralne; kompresja sqrt, 128 = płasko). Bez tego 8-bitowe schodki głębi dawały
  paski w cieniowaniu.
- Liczy na powierzchni, którą paralaksa pokazuje w danym pikselu (płaska pozycja mapy + jej wysokość), więc światło jest
  przyklejone do mapy także przy wychyleniu. **Podłoga nie pływa**: na gruncie przesunięcie = 0, a cieniowanie zależy tylko od
  punktu mapy i pozycji światła [T: test „floor shading does not depend on the camera”; Z: klipy].
- Poza plamą tło jest przyciemnione (`uAmb`), w plamie rozjaśnione; jasne miejsca **łagodnie wchodzą w biel** (roll-off od
  max(0,75, własny kolor mapy)), więc oświetlony beton zachowuje fakturę zamiast się przepalać.
- Światło idzie za kursorem z miękkim opóźnieniem τ = 35 ms. Przed pierwszym ruchem myszy stoi na środku ekranu; gdy kursor
  zejdzie z planszy, zostaje tam, gdzie był.
- Tokeny, ściany, siatka i mgła nie są oświetlane (filtr siedzi tylko na tle). Wejście i wyjście światła płynnie (ten sam fade
  co paralaksa).
- **Ograniczony ruch** (`prefers-reduced-motion`): paralaksa wył., światło zostaje (§13.8) [Z: emulacja mediów → parallax false,
  light true, filtr podpięty; powrót → oba wł.].
- Osobny program shadera tylko dla scen ze światłem: sceny bez światła używają starego programu i nic nie płacą.

## Ustawienia

Scena (flagi `flags.moinens-map-parallax.*`, ramka „Światło z kursora” w konfiguracji sceny, tylko MG):

| klucz | domyślnie | zakres | co |
|---|---|---|---|
| `light` | wył. | tak/nie | Włączone na tej scenie |
| `lightStrength` | 1 | 0,1–2 | Jasność |
| `lightRadius` | 4 pola | 2–20 | Zasięg (promień plamy w polach siatki) |
| `lightShade` | 0,35 | 0–0,8 | Przyciemnienie reszty (0 = wcale) |
| `lightColor` | #ffe4c0 | kolor | Kolor światła (ciepła biel) |

Klient: **„Wyłącz u mnie światło z kursora”** (`lightOff`). Świat: istniejący przełącznik „Paralaksa map” wyłącza oba efekty
(dopisane w podpowiedzi).

Jasność, zasięg, przyciemnienie i kolor zmieniają tylko uniformy (bez przeładowania głębi) [Z: zapis z okna sceny → nowe
wartości na żywo]. Włączenie/wyłączenie światła przeładowuje głębię (potrzebna mapa nachyleń i inny program). Uwaga: pierwszy
zapis okna sceny po fazie 1 dopisuje puste pola paralaksy (ground/strength/cap/clean) i dlatego też przeładowuje (ok. 0,3 s,
bez przestoju); kolejne zapisy już nie.

Stałe (scripts/light.mjs): wysokość światła 0,6 × promień, rzeźba 2,2 pola na jednostkę głębi (jak prototyp), wzmocnienie 1,15
i blask 0,06 (prototyp), 16 kroków cienia, półcień 1,5 px + 0,12 × odległość. Dobrane na oko z klipów: promień 6 dawał zbyt
płaską, rozlaną poświatę (porównanie 3 / 4,5 / 6 pól), wysokość 0,8 → 0,6 wydłuża cienie bez utraty plamy.

## Wydajność (RTX 3070 Ti, ANGLE D3D11, headless chrome-headless-shell, lane 8)

**GPU, izolowany pomiar** (timer query na samym rysowaniu siatki tła do celu wielkości ekranu; naprzemiennie bez filtra /
filtr paralaksy / filtr paralaksy + światło, 300 klatek każdy, ścieżka kamery pan + zoom 0,6–1,4 i światło w ruchu) [Z]:

| scena | ekran | paralaksa med / p95 | paralaksa + światło med / p95 | **dodatek światła med / p95** |
|---|---|---|---|---|
| warehouse-interior | 1920×1080 | 0,212 / 0,259 ms | 0,353 / 0,443 ms | **0,141 / 0,184 ms** |
| industrial-yard | 1920×1080 | 0,130 / 0,154 ms | 0,218 / 0,259 ms | **0,088 / 0,105 ms** |
| warehouse-interior | 2560×1440 | 0,236 / 0,270 ms | 0,391 / 0,446 ms | **0,155 / 0,176 ms** |
| industrial-yard | 2560×1440 | 0,221 / 0,249 ms | 0,361 / 0,416 ms | **0,140 / 0,167 ms** |

- Mierzone przy promieniu 6 pól (przed strojeniem na 4): plama obejmowała cały ekran, czyli to **najgorszy przypadek**
  (koszt rośnie z liczbą pikseli w plamie, a ta jest ograniczona ekranem). Przy 4 polach jest taniej [W].
- Dodatek światła ≤ 0,18 ms p95, czyli ≤ 3 % budżetu 6,06 ms (165 Hz); paralaksa + światło razem ≤ 0,45 ms p95 (≤ 7,5 %).
- Niezmierzone: ZZ-ultra (głębia 2160×3840) ze światłem, 4K, GTX 1080 [W: ok. 2–3× więcej na 1080].

**Zimne wejście** (świeży profil przeglądarki na każde podejście, wejście na warehouse-interior; Long Animation Frames
z przypisaniem skryptów, n = 2 wł. / 2 wył.) [Z]:

- **Żadna długa klatka nie ma skryptu modułu** (atrybucja LoAF: `ours: []` we wszystkich 4 podejściach, także w oknie
  dekodowania i uploadu). Długie klatki w oknie wejścia pochodzą od socket.io, moinen-maps, moinen-pixel-vfx, dice-so-nice,
  sketch-reveal, i są takie same wł. i wył. (np. 135/111 ms wł. vs 136/108 ms wył.).
- Pierwsze podejście w ogóle (zimny cache sterownika) miało duże klatki dice-so-nice (960 ms) i sketch-reveal (690 ms): nie
  od nas.
- Światło wydłuża tylko czas do „live” (poza wątkiem głównym): mapa nachyleń w workerze 49–52 ms (interior 736×1308; 103 ms przy
  całkiem zimnym starcie), upload RG8 paskami w klatkach z zapasem +20–110 ms; live po 0,58 s vs 0,42 s bez światła.
- W tej samej sesji (ciepło), zmiana sceny ×3 wł. / ×3 wył.: 0 klatek > 33 ms w obu trybach, live 353–396 ms vs 294–295 ms.

## Klip

`dev/videos/light/light_yard_interior_moge3.webm` (VP9, 1280×720, 60 kl./s, 32 s, 5,7 MB): industrial-yard, potem
warehouse-interior, głębia MoGe-3 (`worlds/invincible/maps/depth/*_moge3.png`), domyślne ustawienia światła, paralaksa wł.
Każda połowa: 6,5 s kursor krąży nad obiektami przy stojącej kamerze, potem przejazd z przybliżeniem i oddalenie przy ruchomym
świetle. Kursor na filmie to nakładka testowa (headless nie rysuje kursora). Szare pasy na brzegu w ostatnich sekundach
interioru to tło Foundry poza sceną (padding 0, oddalenie), nie moduł.

Ocena w ruchu (paski klatek, pełne klatki z momentów ruchu) [Z]: plama czyta się jak latarka, skrzynie i kontenery rzucają
cienie od światła, które obracają się z kursorem; boki zwrócone do światła się rozjaśniają; podłoga i światło na podłodze stoją
równo z mapą podczas przejazdu; bez pasków od 8-bitowej głębi.

## Zweryfikowane

- [T] `node dev/run-tests.mjs`: test-core 11, test-light 11, test-prep 6, wszystko zielone. test-light: ustawienia i zakresy,
  uniformy (skala z siatką i zoomem, fade = mapa nietknięta), podążanie, kodowanie nachyleń, rozmycie schodków, mapa nachyleń
  skrzyni, plama/Lambert, cienie (za skrzynią tak, przed nie, kończą się, wyższe światło = krótszy cień, długość zgodna z
  geometrią), niezależność od kamery, kolor + roll-off, `decide()` (osobny przełącznik, ograniczony ruch, wideo, świat).
- [Z] Shader kompiluje się i działa na obu mapach; błąd NaN w roll-offie (cyjanowe plamy w oknach interioru) znaleziony na żywo
  i naprawiony.
- [Z] Okno sceny: ramka po polsku, suwaki i kolor, zapis działa i zmienia światło na żywo.
- [Z] Ograniczony ruch, koszt GPU, zimne wejście (wyżej).

## Niezweryfikowane / nie zrobione

- Gracz (nie-MG) na żywo: nie logowałem Test Gracza; logika jest ta sama (światło per klient, flaga sceny czytana przez
  wszystkich) [W].
- Noc / ciemność Foundry: światło mnoży tło **pod** warstwą oświetlenia Foundry, więc w ciemności słabnie (§7). Nie robiłem
  wariantu addytywnego.
- Ostatnie zmiany podpisów (etykieta „Włączone na tej scenie”, dopisek w podpowiedzi przełącznika świata) zmienione po
  testach na żywo: tylko tekst.
- ZZ-ultra / 4K / GTX 1080 ze światłem, frame guard, cache spoczynku (przy świetle w ruchu i tak nieprzydatny).
- Główny serwer (30000) ma moduł włączony: nowe pliki zadziałają u właściciela po przeładowaniu strony (F5); nic tam nie
  zmieniałem.

## Pliki

- `scripts/light.mjs` (nowy): ustawienia, uniformy, mapa nachyleń, bliźniak JS cieniowania, roll-off.
- `scripts/filter.mjs`: `fragmentSource(light)`, wariant programu ze światłem, RG8 w zasobie paskowym, uniformy światła.
- `scripts/main.mjs`: ustawienie klienta `lightOff`, nasłuch wskaźnika tylko gdy światło żyje, stan światła per klatka,
  upload mapy nachyleń po wysokościach (jeden pasek na klatkę z zapasem), odświeżanie tylko uniformów dla kluczy wyglądu.
- `scripts/core.mjs`: `decide()` zwraca `parallax` i `light` osobno.
- `scripts/depth-prep.mjs`, `depth-io.mjs`, `depth-worker.mjs`: float wysokości → mapa nachyleń w workerze (tylko gdy światło).
- `scripts/scene-config.mjs`: ramka „Światło z kursora”.
- `lang/en.json`, `lang/pl.json`; `dev/test-light.mjs`.

## Decyzje tymczasowe

1. Przełącznik świata „Paralaksa map” wyłącza też światło (jeden główny wyłącznik modułu).
2. Wszystkie parametry światła per scena (bez wartości świata); domyślne: jasność 1, zasięg 4 pola, przyciemnienie 0,35,
   kolor #ffe4c0.
3. Światło zostaje tam, gdzie był kursor, gdy ten zejdzie z planszy (nie gaśnie, żeby mapa nie mrugała przy ruchu do panelu).

## Sprzątanie

Sceny testowe usunięte, The Warehouse z powrotem aktywna, pauza wł., moduł usunięty z `core.moduleConfiguration` lane 8,
brak ustawień świata modułu. Junction modułu i kopie map usunięte z lane 8. Serwer lane 8 zatrzymany, lock usunięty.
Przeglądarki zamknięte, slot oddany. Nic nie działa.

## Samo światło, bez paralaksy (2026-11-28, prośba właściciela)

„Powinna być też możliwość samego światła ale bez paralaksy przy ruchu kamery”. Każdy poziom ma teraz dwa osobne przełączniki
(paralaksa / światło), więc „samo światło” działa wszędzie:

| poziom | samo światło | zmiana |
|---|---|---|
| scena (MG) | „Światło z kursora → Włączone na tej scenie” wł., „Paralaksa na tej scenie” wył. | było; podpowiedzi mówią to wprost |
| świat (MG) | nowy przełącznik **„Światło z kursora”** (`worldLight`, wł.) wł., „Paralaksa map” wył. | „Paralaksa map” wyłącza już **tylko paralaksę** (dawniej oba) |
| klient (gracz) | „Wyłącz u mnie paralaksę map” wł. | było (światło zostawało); podpowiedź mówi to wprost |

- **Migracja**: świat, który miał zapisane „Paralaksa map” = wył. (dawniej = wszystko wył.), dostaje przy pierwszym wejściu MG
  zapisane `worldLight` = wył., więc nic się nie zapala samo. Do tego czasu klienci liczą to samo z odczytu
  (`worldLightOf`: brak zapisanego `worldLight` → idzie za zapisanym `enabled`). Świat bez zapisów: oba wł., jak wcześniej.
  Decyzja tymczasowa 1 wyżej jest tym zastąpiona.
- **Przełączanie na żywo**: włączenie/wyłączenie paralaksy przy działającym świetle (scena, świat, klient, ograniczony ruch)
  nie przeładowuje głębi: paralaksa wjeżdża/zjeżdża rampą 1 s (`rampParallax`, smoothstep) na tym samym filtrze. Zmiana światła
  dalej restartuje (inny program + mapa nachyleń) — `needsRestart`.
- **Zero ruchu**: przy rampie 0 `uKZ = 0` i `uCap = 0`, shader wychodzi przed marszem (d = 0), światło liczy się na płaskiej
  pozycji piksela z jego wysokości, więc jest przyklejone do mapy. Nic nie działa, gdy oba są wyłączone (brak filtra,
  nasłuchu, tickera) — bez zmian.
- Pliki: `scripts/core.mjs` (`decide` z `worldLight`, `needsRestart`, `rampParallax`/`easeRamp`, `worldLightOf`),
  `scripts/main.mjs` (ustawienie `worldLight`, migracja w `ready` u MG, rampa w `filterState`, `updateLook` dla przełączników
  i flag `enabled`/`light`, `api.status().parallax` = bieżąca rampa), `lang/en.json`, `lang/pl.json`, `dev/test-light.mjs`
  (+2 testy, poprawiony przypadek świata).

Zweryfikowane:
- [T] `node dev/run-tests.mjs`: test-core 11, test-light 13, test-prep 6, zielone. Nowe: przełączniki świata/klienta w
  `decide`, `needsRestart`, rampa (0,5 w połowie, dokładnie 0 i 1 na końcach), zerowe przesunięcie przy rampie 0 na
  każdym zoomie/wysokości, `worldLightOf` (stare światy).
- [Z] lane 8, GM (claude), industrial-yard 3× z głębią MoGe-3, 1280×720:
  - migracja: zapisane `enabled` = false bez `worldLight` → po przeładowaniu `worldLight` zapisane jako false;
  - samo światło (świat: paralaksa wył., światło wł.): klatka z filtrem vs bez filtra (światło odsunięte poza ekran,
    przyciemnienie 0) przy 4 ustawieniach kamery (zoom 0,6–3, różne miejsca): **różnica 0 we wszystkich pikselach**
    wnętrza; jedyna różnica to 1 kolumna na samym brzegu tła mapy (ułamkowy piksel brzegu przez obszar filtra PIXI;
    jest przy każdym filtrze, nie jest przesunięciem);
  - paralaksa wł. na żywo (świat): rampa 0,17 po 250 ms, 1 po 1,5 s, `uKZ` 0,216, obraz się wychyla (różnica do 220),
    bez przeładowania głębi (`loads` 1 → 1); wył.: rampa 0, `uKZ` = `uCap` = 0, różnica znowu 0;
  - scena („Paralaksa na tej scenie” wył./wł.) i klient („Wyłącz u mnie paralaksę map”) to samo: samo światło, różnica 0,
    bez przeładowania; `worldLight` wył. → restart do samej paralaksy; oba wył. → `off:world`, filtra brak;
  - światło w trybie samego światła widać na zrzucie (plama + cienie przy kontenerze pod kursorem);
  - okno ustawień: „Map parallax”, „Cursor light”, …; okno sceny: nowe podpowiedzi.

Niezweryfikowane:
- Gracz (nie-MG) na żywo i polskie napisy w oknach (tylko sprawdzone w plikach); ograniczony ruch po zmianie na `updateLook`
  (logika `decide` ta sama, testy node).
- Nagrania nie robiłem (lekki slot); rampa sprawdzona liczbami, nie okiem w ruchu.

Sprzątanie: scena testowa usunięta, The Warehouse aktywna, pauza wł., ustawienia modułu (świat + localStorage) usunięte,
moduł usunięty z `core.moduleConfiguration` lane 8, junction i kopie map usunięte, serwer lane 8 zatrzymany, lock usunięty,
przeglądarka zamknięta, slot oddany.

## Bughunt r4: wartości na mapę, prace MG, usunięcie flag (2026-11-28)

Decyzje tymczasowe (wybrane najbezpieczniejsze zachowanie, czekają na właściciela):

1. **Głębia znaleziona automatycznie i wyrównanie są zapisywane osobno dla każdej mapy**, nie dla całej sceny:
   `flags.moinens-map-parallax.auto[<klucz mapy>] = { map, depth, align }` (klucz = skrót ścieżki mapy, `core.mjs mapKey`;
   `align.depth` = plik głębi, dla którego zmierzono). Każdy poziom v14 ma swoje tło, a tło sceny można podmienić; dawniej
   wartość jednego poziomu przechodziła na pozostałe. Ręcznie wpisana ścieżka głębi (`depth`) zostaje wspólna dla sceny.
   - Stare sceny: dawne wspólne `align` służy graczom jako najlepsze przybliżenie, dopóki MG nie zmierzy pary mapa + głębia
     (MG mierzy raz, przy pierwszym otwarciu po aktualizacji). Dawna wspólna ścieżka, która jest plikiem `_depth` **innej**
     mapy, jest pomijana, gdy bieżąca mapa ma własny plik (gdy nie ma — używana jak dawniej).
   - Nowy plik głębi wybrany dla mapy = nowe wyrównanie (stare było zmierzone dla innego pliku).
2. **MG wyłączony tylko u siebie** („Wyłącz u mnie…”, ograniczony ruch) i tak wykonuje wspólne prace: szuka i zapisuje głębię,
   mierzy wyrównanie — bez rysowania, bez filtra. Inaczej gracze zostawali bez wyrównania.
3. **„Dopasuj ponownie”** (okno sceny i `api.realign`) zapomina wyrównanie i automatycznie znalezioną głębię **wszystkich** map
   sceny jednym zapisem; bieżąca mapa jest mierzona od razu, pozostałe przy pierwszym wejściu na ich poziom.
4. Usunięcie lub zastąpienie całego zakresu flag modułu (makro, `flags: { "moinens-map-parallax": _del }`) restartuje widok u
   wszystkich (v14 daje w diffie operator, nie klucz `-=`).

Poprawka bez decyzji: `heightsFromRgba` nie dzieli już przez alfę (dane z `getImageData` nie są premnożone), więc brzeg
częściowo pokryty przy wygładzaniu i pas skopiowany z niego przy przesunięciu wyrównania mają prawdziwą wysokość.

Zweryfikowane [T]: `node dev/run-tests.mjs` (test-core 12, test-light 13, test-prep 7, test-strip 3). Niezweryfikowane na
żywo: scena wielopoziomowa, MG z „Wyłącz u mnie”, zapis i odczyt `auto` przez serwer, usunięcie całego zakresu flag.

## Kafle (2026-11-28, prośba właściciela)

„Kafle powinny być pod wpływem efektów modułu: światło, cień i paralaksa, bez własnej paralaksy, ale mają reagować na tę
z modułu”. Do tej pory filtr siedział tylko na tle.

### Co robi

- Każdy kafel na ekranie dostaje **własny filtr kafla** (`filter.mjs` program `-tile`, `-tile-light`), który liczy
  **tę samą paralaksę i to samo światło co tło**, na **głębi sceny** pod kaflem. Kafel nie ma własnej głębi.
- **Kafle na podłodze są „położone” na mapie**: każdy piksel kafla ma wysokość mapy pod sobą, więc kafel na betonie stoi,
  kafel nad skrzynią / kontenerem wychyla się i jest oświetlony jak ta skrzynia, a kafel częściowo nad obiektem a częściowo
  na podłodze wychyla się tylko tam, gdzie leży na obiekcie. Kafel i tło mają **jedno pole przesunięć** (ten sam marsz, te
  same uniformy z jednej klatki), więc nie ma szwów ani pływania między nimi. Obiekt mapy, który przy wychyleniu zasłania
  podłogę, zasłania też leżący na niej kafel (tam, gdzie powierzchnia nie ma kafla, piksel jest pusty i widać tło).
- **Światło i cienie** padają na kafle tak jak na tło: Lambert z nachyleń mapy, plama, krótkie cienie od obiektów mapy,
  przyciemnienie poza plamą (`uAmb`) — bez tego kafle świeciłyby jaśniej niż przyciemniona mapa. Kafle nie rzucają cieni
  (nie mają wysokości).
- **Kafle uniesione** (wysokość kafla > dół poziomu, np. dach / kafel „nad głową”) nie są kładzione: poruszają się jako
  **jedna sztywna płaska płyta** na wysokości najwyższego punktu mapy pod nimi (`tiles.mjs raisedHeight`) i są oświetlone jak
  płaska płyta. Pierwsza wersja kładła też dachy — dach nad antresolą wnętrza zaginał się na krawędzi ściany; po zmianie jest
  sztywny [Z: klipy].
- Poza ekranem (z marginesem 64 px), niewidoczne, poza mapą (brak głębi) i wyłączone kafle nie mają filtra (zero kosztu).
  W samej paralaksie kafel na całkiem płaskiej podłodze (z marginesem wychylenia) też nie dostaje filtra (`flatUnder`, siatka
  maksimów 8×8 liczona w workerze); na mapach MoGe-3 podłoga jest płaska tylko w ~50 % tekseli, więc tam to rzadko działa.
- Przełączniki działają dla kafli tak samo jak dla tła [Z, lane 8]: samo światło (klient / świat / scena: `uKZ` = 0, światło
  zostaje, bez przeładowania), oba wył. → brak filtrów, sama paralaksa (osobny program bez światła), ograniczony ruch (emulacja
  mediów: paralaksa 0, światło zostaje), „Paralaksa map” świata wył./wł. na żywo.
- **Wyłączenie dla jednego kafla**: konfiguracja kafla → zakładka **Wygląd** → „Paralaksa mapy” → **„Bez paralaksy i światła
  mapy”** (`flags.moinens-map-parallax.tileOff`, tylko MG). Działa na żywo [Z: zapis z okna, filtr znika w następnej klatce].

### Poprawka przy okazji (tło też)

Filtr tła trzymał funkcję stanu klatki w `this.state`, a to w PIXI.Filter jest **stan blendingu WebGL**. Tło jest
nieprzezroczyste, więc nie było tego widać; filtry kafli rysowały przez to czarne prostokąty zamiast przezroczystości.
Przemianowane na `frameState` w obu klasach (tło ma teraz normalny blending).

### Ustawienia

Brak nowych ustawień świata / klienta / sceny. Nowa flaga kafla `tileOff` (okno kafla). Stałe: `TILE_MARGIN_PX` 64,
`BLOCK` 8 (`scripts/tiles.mjs`); padding filtra kafla = bieżący limit wychylenia + 2 px (0 w trybie samego światła).

### Wydajność (RTX 3070 Ti, ANGLE D3D11, chrome-headless-shell, lane 8, 1920×1080, światło wł. = najgorszy przypadek)

**Cała klatka** (`MX.gpu`: timer query na całym ticku, moduł wł. vs wył. naprzemiennie blokami, ścieżka pan + zoom 0,6–1,4,
360 klatek) — dodatek modułu (tło + światło + kafle) [Z]:

| kafli w scenie (yard) | widocznych z filtrem (med / max) | GPU dodatek med | GPU klatki wł. p95 | CPU (wall) wł. vs wył. med |
|---|---|---|---|---|
| 6 (prawdziwe) | 3 / 6 | **+0,37 ms** | 3,5 ms | 0,4 vs 0,3 ms |
| 66 | 31 / 51 | **+0,98 ms** | 4,2 ms | 0,6 vs 0,3 ms |
| 206 (stres) | 96 / 181 | **+2,13 ms** | 4,5 ms | 1,1 vs 0,5 ms |

- Same kafle, izolowany pomiar (tylko siatki kafli z filtrem vs bez, do celu wielkości ekranu): 6 kafli +0,08 ms med
  (p95 +0,13), 66 kafli +0,54 ms (p95 +0,91), 206 kafli +1,0 ms med. Przy 206 kaflach i oddaleniu (157 kafli na ekranie)
  pojedyncze klatki tego pomiaru miały do 12 ms; w pomiarze całej klatki p95 = 4,5 ms. Stała poza: 160 kafli, zoom 0,6:
  nasz filtr 1,42 ms vs **pusty `AlphaFilter` 3,1 ms** — koszt to głównie przełączenia celu renderowania na kafel (jeden
  przebieg filtra na kafel), nie shader.
- Synchronizacja kafli na CPU (`prerender`): 0,02 ms/klatkę przy 6 kaflach, 0,06 przy 66, 0,12–0,16 przy 206.
- Budżet 6,06 ms (165 Hz): zwykła scena z kilkoma–kilkudziesięcioma kaflami mieści się z zapasem (+0,4…1 ms); 150+ kafli
  na ekranie ze światłem to ~1/3 budżetu. [W] GTX 1080: ok. 2–3× więcej.
- **Zimne wejście**: program kafli łączony w tle (`KHR_parallel_shader_compile`) tylko gdy scena ma kafle (19–26 ms, poza
  wątkiem), filtry kafli powstają dopiero po „live”; siatka maksimów liczona w workerze. Wejście na wnętrze z 5 kaflami,
  2 × kafle wł. / 2 × wył. (flaga `tileOff` na wszystkich), po przeładowaniu strony: **0 klatek > 33 ms w obu**, maks.
  16,8 ms (stały zegar 60 Hz shella), live po 329–338 ms w obu [Z, ciepły cache shaderów przeglądarki; świeżego profilu
  nie robiłem].

### Jakość (ocena w ruchu)

- **Test szwu** [Z]: kafel będący dokładnym wycinkiem mapy (210×200 px mapy, położony dokładnie w swoim miejscu) przy
  paralaksie + świetle nad kaflem, 4 pozy kamery (zoom 0,7–1,4, kafel w środku / na brzegu ekranu): kadr z kaflem vs bez
  kafla różni się średnio o **0,001–0,05 poziomu** (0–0,3 % pikseli > 4, maks. 24 — tylko pas zewnętrznej krawędzi kafla,
  która przy wychyleniu wchodzi w mierzony prostokąt). Czyli kafel na mapie pokazuje dokładnie to, co tło.
- Klipy: skrzynie na naczepie ciężarówki z mapy jadą razem z naczepą przy przejeździe kamery, spodek i beczki na podłodze
  stoją, zielona skrzynia na dachu budynku i na stosie kontenerów wychyla się z nimi, światło i cienie przechodzą przez kafle
  bez granicy, dachy (uniesione) przesuwają się sztywno i są równo oświetlone.
- Klip: `dev/videos/tiles/tiles_yard_interior_moge3.webm` (VP9, 1280×720, 30 kl./s, 37 s, 13 MB; pasek
  `…_strip.jpg`): industrial-yard, potem warehouse-interior, głębia MoGe-3, domyślne światło, paralaksa wł. Kafle testowe:
  wycięte z kafli ai-gen właściciela (spodek, ciężarówka, zielona skrzynia, białe skrzynie, beczki) + narysowany dach
  z blachy (uniesiony, wysokość 20). Kursor to nakładka testowa.

### Zweryfikowane / niezweryfikowane

- [T] `node dev/run-tests.mjs`: test-core 12, test-light 13, test-prep 7, test-strip 3, **test-tiles 11** — prostokąt kafla
  (v14: x, y = punkt zaczepienia, domyślnie środek; obrót wokół niego), ekran, odcinanie, opt-out, macierz ekran → uv tła
  równa tej z `calculateSpriteMatrix`, „wycinek mapy pokazuje to co tło” (jedno pole przesunięć), padding, kafle uniesione
  i ich wysokość, siatka maksimów i `flatUnder`, wariant shadera (program tła bez zmian bajt w bajt).
- [Z] Wszystko wyżej na lane 8 jako MG (claude).
- Niezweryfikowane: gracz (nie-MG) na żywo [W: ta sama logika, flagi kafli czytane przez wszystkich]; kafle wideo (brak
  pliku testowego; filtr bierze to, co narysowano w danej klatce, więc powinny działać); kafle na innych poziomach v14;
  zanikanie dachu przy tokenie pod spodem (przejście przez filtr, nie sprawdzałem okiem); świeży profil przeglądarki dla
  zimnego wejścia; GTX 1080; 4K.

### Decyzje tymczasowe (czekają na właściciela)

1. **Kafle na podłodze są kładzione na mapę** (każdy piksel ma wysokość mapy pod sobą), więc kafel przechodzący przez
   krawędź obiektu „zagina się” razem z mapą. Alternatywa: każdy kafel jako sztywna płyta na jednej wysokości.
2. **Kafel uniesiony = wysokość kafla > dół bieżącego poziomu** (dach, kafel nad głową): sztywna płaska płyta na najwyższym
   punkcie mapy pod nim, oświetlona jak płaska; nie rzuca cieni.
3. **Kafle innych poziomów**: dostają filtr tylko te, które Foundry rysuje (widoczne) na bieżącym poziomie; wszystkie
   reagują na głębię bieżącego tła.
4. **Kafle wideo**: objęte efektami jak każdy kafel (tło wideo dalej wyłącza moduł).
5. **Zanikanie dachu** (occlusion fade): bez zmian — Foundry rysuje kafel z zanikiem, filtr bierze wynik.
6. **Wyłączenie dla kafla**: pole „Bez paralaksy i światła mapy” w zakładce Wygląd (MG); domyślnie kafle biorą efekty.
   Brak przełącznika „kafle” na scenę / świat.
7. Kafle poza mapą (w obramowaniu sceny) nie dostają efektów (nie ma pod nimi głębi).

### Pliki

- `scripts/tiles.mjs` (nowy, czysty): wybór kafli, prostokąt, macierz ekran → uv tła, padding, kafle uniesione,
  `blockMax` / `flatUnder`.
- `scripts/filter.mjs`: `VS_TILE`, `fragmentSource(light, tile)` (wariant kafla; tło bez zmian), `tileFilterClass()`,
  `program(light, tile)`, `state` → `frameState`.
- `scripts/main.mjs`: `frameState()` (stan raz na klatkę dla tła i wszystkich kafli), `syncTiles` na `prerender`,
  rozgrzewanie programu kafli, sprzątanie, `api.status().tiles`, `setAttached` zdejmuje też kafle.
- `scripts/depth-io.mjs`, `depth-worker.mjs`: siatka maksimów `blocks`.
- `scripts/scene-config.mjs`: `registerTileConfig` (pole w oknie kafla). `lang/en.json`, `lang/pl.json`: `MMPX.Tile.*`.
- `dev/test-tiles.mjs`.

Sprzątanie: sceny testowe usunięte, The Warehouse aktywna, pauza wł., moduł usunięty z `core.moduleConfiguration` lane 8,
ustawienia modułu (świat + localStorage) usunięte, junction modułu, mapy, głębie i kafle testowe usunięte z lane 8, serwer
lane 8 zatrzymany, lock usunięty, przeglądarka zamknięta, sloty oddane. Nic nie działa.

## Tokeny (2026-11-29, prośba właściciela)

„Tak jak na tile działa paralaksa tak na tokeny powinna działać, ale nie powinna ich zniekształcać, ale powinny wyglądać
jakby respektowały wysokość”.

### Co robi

- Każdy token przesuwa się **w całości, sztywno** (bez filtra, bez zniekształcenia) o to przesunięcie, które paralaksa tła
  daje powierzchni mapy pod nim: token na dachu / kontenerze jedzie z dachem, token na ulicy stoi z ulicą. Przesunięcie
  liczone tym samym modelem co shader (`tokens.mjs rigidShift`: punkt stały s = p + L(s)(h − grunt), z limitem wychylenia),
  więc token trzyma się dokładnie tego miejsca dachu, na którym stoi [T: test „ta sama pozycja co tło”, Z: klip].
- **Wysokość pod tokenem** = mediana wysokości mapy w środkowej połowie pola tokenu (≤ 256 odczytów, tylko gdy token się
  ruszy / zmieni rozmiar / wysokość): krawędź dachu albo pojedynczy szum głębi go nie podnosi. Pokazywana wysokość dochodzi
  do nowej łagodnie (stała czasu 70 ms), więc wejście z ulicy na dach to krótkie „wspięcie się”, nie skok.
- **Wysokość własna tokenu (elevation)**: liczy się, gdy jest wyższa niż mapa pod nim: (elevation − dół poziomu) / dystans
  pola / 2,2 pola na jednostkę wysokości (`RELIEF_SQUARES` światła), najwyżej 1,5 jednostki nad gruntem. Token na dachu
  z elevation równą dachowi nie dostaje podwójnie.
- Jak: `pivot` kontenera tokenu (ramka zaznaczenia, paski, nazwa, ikony efektów, strzałki celu, znacznik tury, tooltip,
  **obszar klikania**) i `pivot` obrazka tokenu w grupie primary (z odwróconą macierzą obrotu / skali, więc obrót, lustro
  i skala tekstury działają). `token.x/y`, dokument, `center`, wizja, światła, linijka, siatka zostają na gruncie.
  Pozycji (`position`) nie ruszamy, więc moinen-maps (unoszenie / „ext” w carry, które dodają do `mesh.position`) składa
  się z tym bez konfliktu.
- **ai-gen (własne pochylenie tokenu z jego mapy głębi, też z ramką Tokenizera)**: filtr ai-gen siedzi na obrazku tokenu,
  który my tylko przesuwamy, więc oba się składają (sztywne przesunięcie mapy + wewnętrzne pochylenie ai-gen) [Z: Piotr na
  dachu, ai-gen „live”, głębia załadowana, token przesunięty, klip].
- **Halo invincible-plus-ultra** (`isp-halo-<id>`, pierścień zaznaczenia w grupie primary, ustawiany tylko przy
  `refreshToken`): bez tego zostawało na gruncie obok przesuniętego tokenu [Z: zrzut]; teraz dostaje ten sam pivot co token
  (po nazwie, bez zmian w plus-ultra) [Z].
- **Podgląd przeciągania** (klon w `canvas.tokens.preview`) też jedzie z wysokością pod sobą.
- Wył. / samo światło / ograniczony ruch / `setAttached(false)` / zmiana sceny: wszystkie pivoty wracają do 0.
- Nowe ustawienie świata **„Tokeny podążają za paralaksą mapy”** (domyślnie wł., na żywo). API: `api.tokenShift(token|id)`
  → bieżące przesunięcie {x, y} w px sceny (dla innych modułów, które rysują coś „przy tokenie”); `api.status().tokens`.
- **`api.tokenLean(token|id)`** (2026-11-29, dla grubych tokenów ai-gen): pochylenie kamery w miejscu narysowanego tokenu jako
  wektor w kole jednostkowym (ekran; 0 w środku ekranu, 1 tam, gdzie pochylenie mapy jest przycięte limitem; rośnie z wejściem
  efektu), `null`, gdy ten klient nie pokazuje tu paralaksy. Czytać w czasie renderu. Test: test-tokens „lean unit”.

### Co NIE idzie za tokenem (zostaje na gruncie)

Linijka ruchu Foundry i podświetlenie pól ruchu (plan na podłodze, jak siatka), wizja / mgła / światła tokenu, maska
okluzji dachów (zanikanie dachu nad tokenem liczone na gruncie), efekty Sequencera / moinen-pixel-vfx / moinen-maps fx
(cień unoszenia itp.) przypięte do `token.center`, HUD tokenu (HTML). Różnica to najwyżej kilkadziesiąt px przy brzegu
ekranu; moduły, które chcą iść za tokenem, mogą dodać `api.tokenShift(token)`.

### Wydajność (RTX 3070 Ti, chrome-headless-shell, lane 3, 1600×900, zegar filmu 30 kl./s, ulica 4320×7680, głębia MoGe-3)

Ścieżka kamery pan + zoom 0,6–1,4, 2 × wł. / 2 × wył. naprzemiennie [Z]:

| tokenów | przesuniętych | `syncTokens` CPU / klatkę | CPU renderu wł. med / p95 | wył. med / p95 |
|---|---|---|---|---|
| 30 | 19 | **0,06 ms** | 0,7 / 0,9 ms; 0,6 / 0,8 ms | 0,7 / 0,8; 0,6 / 0,8 ms |
| 100 | 60 | **0,10 ms** | 1,1 / 1,3; 1,1 / 1,2 ms | 1,1 / 1,3; 1,2 / 1,5 ms |

- GPU: **zero dodatkowych przebiegów** (brak filtra; pivot to tylko inna macierz). Render nie różni się wł./wył. w granicach
  dokładności zegara (0,1 ms).
- Pierwsza klatka po włączeniu (wszystkie wysokości liczone od nowa, 100 tokenów): 0,3–0,5 ms łącznie [Z]. Zimne wejście:
  nic przed „live” (tokeny ruszają dopiero, gdy tło żyje); budżet 6,06 ms nienaruszony.

### Zweryfikowane / niezweryfikowane

- [T] `node dev/run-tests.mjs`: **test-tokens 11** (mediana pod tokenem, szum, budżet, elevation, przesunięcie = pozycja
  tła i marsz shadera na płaskowyżu, sztywność, wygładzanie, pivot z obrotem / skalą / lustrem, klucz) + wszystkie stare.
- [Z] lane 3 jako MG: przesunięcia (dachy 15–45 px sceny, ulica 0), obraz tokenu dokładnie w przesuniętym miejscu,
  **trafienie myszą**: punkt przy krawędzi narysowanego tokenu poza polem na gruncie trafia token, punkt na gruncie poza
  narysowanym nie; prawdziwy klik (CDP) zaznacza przesunięty token; cel klawiszem T; halo plus-ultra idzie z tokenem.
- [Z] lane 3 jako **Test Gracz 1**: live, 7 z 10 przesuniętych, trafienia w narysowane miejsce dla wszystkich.
- [Z] Klip (ocena w ruchu): `dev/videos/tokens/tokens_yard_rigid.webm` (VP9, 1280×720, 30 kl./s, 64 s; pasek
  `…_strip.jpg`), industrial-yard (×2, głębia `_depth.webp`): przejazdy kamery, porównanie wył./wł., token MOVE wchodzi
  z ulicy na żółty kontener i jedzie z nim, klik + cel, przeciąganie z podglądem na kontenery, Piotr (ai-gen) na dachu
  przy przybliżeniu 2 z krążącym kursorem. Token na kontenerze trzyma się tego samego miejsca kontenera podczas przejazdu;
  na ulicy stoi.
- Niezweryfikowane: pomiar przy 165 Hz (zegar filmu 30 kl./s; koszt CPU nie zależy od częstotliwości), GTX 1080, wiele
  poziomów v14, HUD tokenu na przesuniętym tokenie, moinen-maps carry (unoszenie) razem z przesunięciem okiem (w kodzie oba
  się sumują), podglądy ruchu plus-ultra tactics (zostają na gruncie jak linijka), przeciąganie myszą jako gracz. Pochylenie
  ai-gen w klipie widać słabo (Piotr blisko środka ekranu, małe przesunięcie).

### Decyzje tymczasowe (czekają na właściciela)

1. **Sztywno, nie kładzione**: cały token przesuwa się o jedno przesunięcie (powierzchnia pod jego środkiem), nigdy nie
   wygina się po krawędzi dachu.
2. **Gdzie stoi** = mediana wysokości w środkowej połowie pola tokenu (alternatywa: maksimum, jak kafle uniesione; wtedy
   token przy ścianie „wskakiwałby” na dach).
3. **Wejście na dach** wygładzone (70 ms), nie skokowe.
4. **Elevation**: liczy się max(mapa, elevation); 2,2 pola = 1 jednostka wysokości; limit 1,5 jednostki (żeby latający
   token nie odjechał daleko od swojego pola).
5. **Za tokenem idzie**: wszystko, co Foundry rysuje w tokenie (ramka, paski, nazwa, efekty, cel, obszar klikania) + halo
   plus-ultra. **Na gruncie zostaje**: linijka / podświetlenie ruchu, wizja, okluzja dachów, efekty innych modułów
   przypięte do `token.center`, HUD.
6. **Światło z kursora nie oświetla / nie przyciemnia tokenów** i tokeny nie rzucają cieni na mapę: czytelność tokenów,
   brak konfliktu z kolorowaniem tokenów przez inne moduły, a filtr na każdym tokenie kosztowałby jak kafle (przełączenia
   celu renderowania).
7. Jedno ustawienie świata (wł./wył.), bez przełącznika na token / scenę / klienta (klient wyłącza całą paralaksę swoim
   „Wyłącz u mnie paralaksę map”).

### Pliki

- `scripts/tokens.mjs` (nowy, czysty): `footHeight`, `elevHeight`, `tokenHeight`, `rigidShift`, `easeHeight`, `pivotFor`,
  `footKey`, stałe.
- `scripts/main.mjs`: ustawienie `tokens`, `syncTokens` na `prerender` (obok kafli), halo plus-ultra, `resetTokens`
  w `stop` / `setAttached(false)`, `api.tokenShift`, `api.status().tokens`.
- `lang/en.json`, `lang/pl.json`: `MMPX.Settings.Tokens.*`. `dev/test-tokens.mjs`. `dev/videos/tokens/`.

Sprzątanie: sceny testowe usunięte, ZZ-ultra aktywna jak przed testem, moduły parallax + ai-gen wyłączone i ai-image-gen
z powrotem włączony w `core.moduleConfiguration` lane 3, ustawienia świata obu modułów usunięte (7), kopie modułów, map
i głębi Piotra usunięte z lane 3, serwer lane 3 zatrzymany, lock usunięty, przeglądarka zamknięta, slot oddany. Przy
starcie lane 3 `lane-isolate.ps1 -apply` zamienił obcy junction na kopię (`moinens-sound-filters`) i usunął junction
`tabletop-audio-soundpads` (duży, wyłączony w świecie testowym).

## Własna zakładka „Paralaksa” w konfiguracji sceny + podgląd na żywo (2026-11-29, prośba właściciela)

Prośby: „menu paralaksy dla mapy trzeba przebudować we własną zakładkę, a nie w tej pierwszej” oraz „im więcej rzeczy będzie
miało tam podgląd live, tym lepiej”.

- Zakładka po v14: wpis w `SceneConfig.TABS.sheet.tabs` (id `mmpx`, ikona `fa-mountain-sun`, `MMPX.Scene.Tab`) wstawiony zaraz
  po „Różne” (przed zakładkami innych modułów) i część w `SceneConfig.PARTS` (pusty szablon `templates/scene-tab.hbs`) przed
  stopką. Hook `renderSceneConfig` wypełnia ją, gdy jest pusta (częściowy render jej nie rusza, pełny rysuje od nowa). Pola
  bez zmian (`flags.<moduł>.<klucz>`), zapisuje zwykły „Zapisz zmiany”. Gracz-właściciel sceny nie widzi pustej zakładki.
  Gdy klasa arkusza nie ma naszej części: stara droga (koniec pierwszej zakładki).
- Układ: krótki wstęp; „Na tej scenie” (paralaksa, światło z kursora i linia „Teraz: …” z trybem: oba / sama paralaksa /
  samo światło / wyłączone, odświeżana przy klikaniu); „Mapa głębi” (plik, grunt, czyszczenie, dopasowanie + przycisk);
  „Wychylenie” (siła, największe wychylenie); „Wygląd światła” (jasność, zasięg, przyciemnienie, kolor); „Kafle i tokeny”
  (sam opis: kafel wyłącza się w jego oknie, tokeny to ustawienie świata). Stary napis „samo światło” z podpowiedzi
  przeniesiony do linii trybu.
- [Z, lane 8] Rząd zakładek ma 600 px i przewija się w bok; w świecie testowym (Reveal, Lock View) „Paralaksa” jest za
  krawędzią przy otwarciu: tak samo jak zakładki innych modułów. Nie skracałem etykiety do samej ikony (spójność z Foundry).

Podgląd na żywo [Z, lane 8, The Warehouse, głębia DP2]:
- Każda zmiana pola w zakładce (`input` / `change`, najwyżej raz na klatkę) idzie do `setPreview(scene, wartości)` w main.mjs:
  te wartości zastępują zapisane klucze flagi tylko u tego klienta i tylko dla sceny na planszy. Nic się nie zapisuje
  (flagi sceny `null` przez cały podgląd); w trakcie podglądu `writeAuto` (znaleziona głębia, auto-dopasowanie) też nic nie
  zapisuje: wynik działa teraz, a po zapisie zostanie policzony i zapisany jeszcze raz (jedno dodatkowe dopasowanie).
- Zamknięcie okna bez zapisu: wracają zapisane wartości (sprawdzone: widok wrócił do `off:scene`, zasięg 15 → 4, siła 0,2 →
  0,8, bez przeładowania głębi). Po zapisie wartości są te same, więc zamknięcie nic nie zmienia. Pełny render zakładki
  (np. po „Dopasuj ponownie”) rysuje ją z zapisanej sceny i kasuje podgląd.
- Na żywo, bez przeładowania głębi (same uniformy / rampa): przełącznik paralaksy, siła, największe wychylenie, jasność,
  zasięg, przyciemnienie, kolor światła (sprawdzone: `loads` bez zmian).
- Na żywo z restartem widoku (raz na kliknięcie, bo inny program i mapa nachyleń): przełącznik światła.
- Na żywo z ponownym wczytaniem głębi w workerze, 350 ms po ostatniej zmianie (nie na każdy znak): plik mapy głębi, poziom
  gruntu, czyszczenie. Nowy plik głębi jest przy tym dopasowany w pamięci, bez zapisu.
- Bez podglądu: „Dopasuj ponownie” (to akcja, zapisuje od razu jak wcześniej). Ustawienia świata / klienta i opcja kafla są
  w innych oknach.
- Podgląd ma tylko klient, który edytuje; inni gracze widzą zmianę dopiero po zapisie.

Niezweryfikowane: płynność przeciągania suwaków na żywo w widocznym oknie (panel przeglądarki był ukryty, ~1 kl./s; wartości
dochodziły z opóźnieniem); gracz nie-MG z prawem do sceny (zakładka ukryta, logika prosta); inne klasy arkusza sceny.

Pliki: `scripts/scene-config.mjs`, `scripts/main.mjs` (`preview`, `rawFlag`, `setPreview`, `shownFlag`, `writeAuto`),
`templates/scene-tab.hbs` (nowy), `lang/en.json`, `lang/pl.json`. Zrzuty: `dev/videos/scene-tab/` (pierwsza zakładka bez
naszej sekcji i nowa zakładka, en + pl).

Sprzątanie: flagi modułu na The Warehouse usunięte, moduł wyłączony w `core.moduleConfiguration` lane 8, junction modułu
usunięty, serwer lane 8 zatrzymany, lock usunięty, przeglądarki zamknięte, slot oddany.

## Wysokość tokenu: ustawienia na token (2026-11-29, prośba właściciela „ustawienia wysokości tokenu”)

Własna zakładka **„Paralaksa”** w konfiguracji tokenu i w konfiguracji tokenu prototypowego (wpis w `TABS.sheet.tabs`
i pusta część `templates/token-tab.hbs` w `PARTS` obu klas: `TokenConfig` i `PrototypeTokenConfig` mają osobne statyczne
listy). Pola `flags.moinens-map-parallax.heightMode / heightElev / heightOffset`, zapisuje zwykły „Zapisz”; na prototypie
dziedziczą je nowe tokeny aktora. Brak flag = zachowanie sprzed zmiany.

| pole | wartości (domyślnie pierwsza) | co |
|---|---|---|
| **Stoi na** (`heightMode`) | `map` mapie pod sobą · `top` najwyższym miejscu pod sobą · `ground` gruncie sceny · `off` niczym (nie przesuwa się) | map = mediana środkowej połowy pola (jak dotąd, doły i malowana głębia się liczą); top = kwantyl 0,9 z 90 % pola (duży token częściowo na dachu; jeden szumiący teksel nie podnosi); ground = poziom gruntu sceny (token w budynku pod dachem z mapy, pod mostem; doły pomijane); off = przesunięcie 0, wysokość i przesunięcie bez znaczenia (znacznik, token „na UI”) |
| **Wysokość** (`heightElev`) | `higher` unosi, gdy wyższa · `add` dodaje się · `ignore` pomijana | higher = max(podstawa, elevation) jak dotąd; add = podstawa + elevation nad dołem poziomu (latający nad dachem jest wyżej o swoją wysokość); ignore = elevation nie zmienia paralaksy |
| **Przesunięcie** (`heightOffset`) | 0 | w jednostkach siatki (ft), suwak ±⌈1,5 × 2,2 × dystans⌉ (±17 ft przy 5 ft), krok 0,1 pola; dodawane na końcu; wynik zawsze w granicach ±1,5 jednostki wysokości od podstawy (literówka nie wyrzuci tokenu przez ekran) |

- Logika czysta w `tokens.mjs`: `cleanTokenHeight` (śmieci = domyślne), `heightFor(cfg, mapH, elevH, ground, distance)`,
  `offsetRange`, `footHeight(..., quant)` (0,5 = dotychczasowa mediana). Domyślne ustawienia dają dokładnie `tokenHeight`
  (test). Zmiana ustawienia przechodzi płynnie (to samo wygładzanie 70 ms).
- **Na żywo**: okno tokenu Foundry rysuje na planszy klon podglądu (`PlaceableConfig._preview`, w `layer._configPreview`)
  i chowa oryginał; `syncTokens` prowadzi teraz też ten klon i czyta jego flagi. Każda zmiana pola idzie do klonu od razu
  (`_previewChanges`, także `input` przy przeciąganiu suwaka, raz na klatkę). Zamknięcie bez zapisu niszczy klon: wraca
  zapisany token. Widzi to tylko edytujący; inni po zapisie (hook `updateToken`).
- **Wydajność**: bez `settings.get` i bez parsowania flag na klatkę: licznik `heightRev()` (token-config.mjs) rośnie przy
  zmianie w zakładce, zapisie tokenu z naszymi flagami i zamknięciu okna; `syncTokens` czyta ustawienia tokenu tylko, gdy
  licznik się zmienił (jednorazowo dla wszystkich tokenów, kilka pól), a wysokość pod nim liczy ponownie tylko przy zmianie
  trybu. Koszt na klatkę bez zmian (porównanie liczbowe).
- Zakładkę widzi każdy, kto może konfigurować token (gracz-właściciel też: to tylko wygląd jego tokenu u wszystkich).
- Gdy ustawienie świata „Tokeny podążają za paralaksą” jest wył., zakładka mówi to na górze.
- **ai-gen** (własne pochylenie tokenu, pole „Paralaksa tokenu” wł./wył./dziedzicz w zakładce Wygląd) działa bez zmian [Z:
  pole obecne, moduł aktywny obok]. Propozycja dla ai-gen (nie zmieniane tutaj): gdy jest `.tab[data-tab="mmpx"]` w oknie
  tokenu, wstawiać swoje pole tam (jak robi z zakładką sceny), żeby wszystkie ustawienia paralaksy tokenu były w jednym
  miejscu.

### Decyzje tymczasowe (czekają na właściciela)

1. Ustawienia tylko na token (i prototyp), bez domyślnych na scenę / świat.
2. Cztery tryby „Stoi na” (map / top / ground / off), trzy zachowania wysokości (higher / add / ignore), przesunięcie w ft.
3. `top` = kwantyl 0,9 z 90 % pola (nie twarde maksimum).
4. Przesunięcie i wynik ograniczone do ±1,5 jednostki od podstawy (ten sam limit co latanie).
5. Zakładka dostępna dla każdego z prawem konfiguracji tokenu, nie tylko MG.

### Zweryfikowane / niezweryfikowane

- [T] `node dev/run-tests.mjs`: test-tokens 17 (+6: czyszczenie flag, domyślne = `tokenHeight`, tryby, przesunięcie
  i limity, `top` vs mediana), test-lang (klucze zakładki tokenu, tryby i podpowiedzi), wszystkie stare.
- [Z] lane 3 (industrial-yard ×2, głębia `_depth.webp`, kamera poza środkiem) jako MG: zakładka w oknie tokenu
  i prototypu; na żywo na klonie: Roof-ground 7,5/−11,6 px → `ground` 0 → `top` 13,2/−20,6 → `map` + 10 ft (suwak, `input`)
  31,2/−48,6 → −10 ft −16,2/25,3 → `off` 0; oryginał w tym czasie bez zmian; **zamknięcie bez zapisu**: oryginał 7,5/−11,6,
  flagi puste. **Po zapisie**: `ground` → 0, Flyer `ignore` → 0 (było −18,8/0,9), Big `top` + 2 ft 9,9/−13,4 → 19,5/−26,2,
  tak samo jak w podglądzie.
- [Z] **Test Gracz 1**: te same przesunięcia co MG co do 0,01 px przy tej samej kamerze i rozmiarze okna; flagi widoczne.
- [Z] Klip: `dev/videos/token-height/token_height_live.webm` (+ `_strip.jpg`): przełączanie trybów, suwak przesunięcia
  w górę i w dół, `off` z ruchem kamery, zamknięcie bez zapisu i powrót na dach. Tokeny testowe nachodzą na siebie (duży 3×3).
- Niezweryfikowane: zapis zmian przez innego klienta widziany na żywo u gracza (ta sama ścieżka `updateToken`, sprawdzona
  u zapisującego), gracz-właściciel edytujący swój token, pomiar na klatkę przy 165 Hz (logika na klatkę bez zmian poza
  porównaniem licznika), wiele poziomów v14 z `add`, inne klasy arkusza tokenu (wtedy brak naszej części = brak zakładki).

### Pliki

- `scripts/tokens.mjs` (tryby, `cleanTokenHeight`, `heightFor`, `offsetRange`, `quant` w `footHeight`), `scripts/token-config.mjs`
  (nowy: zakładka, podgląd, `heightRev`), `templates/token-tab.hbs` (nowy), `scripts/main.mjs` (importy, klon podglądu
  w `tokenList`, ustawienia w `syncTokens`, `registerTokenConfig`), `styles/depth.css`, `lang/en.json`, `lang/pl.json`
  (`MMPX.Token.*`, dopiski w podpowiedziach), `dev/test-tokens.mjs`, `dev/test-lang.mjs`.

Sprzątanie lane 3: scena testowa usunięta, ZZ-ultra aktywna, parallax + ai-gen wyłączone i ai-image-gen włączony z powrotem
w `core.moduleConfiguration`, ustawienia świata obu modułów usunięte (5), kopie modułów i map usunięte, serwer zatrzymany,
lock usunięty, przeglądarka zamknięta (z profilem), slot oddany.

## NB3 normals: wzmocniona rzeźba (2026-12-09)

Właściciel: normalne NB3 (f68c04b) prawie nie różniły się od starej głębi pod światłem; ma być wyraźnie lepiej, bez nowych
generacji (zostają normalne 1K). Przyczyna: światło kursora wisi wysoko nad plamą (0,6 promienia), więc prawdziwe nachylenia
żeber blachy (~15°) zmieniają Lamberta o 3-20 %, a duże kształty dawała już głębia. Rozwiązanie: `NORMAL_RELIEF` = 3 w
`light.mjs normalSlopes` (nachylenia z normalnych x3, zapieczone w mapie nachyleń). Bez zmiany shadera, bez kosztu na klatkę;
działa jednakowo dla światła kursora, świateł Foundry i nocnego podbicia. Mapy bez normalnych: ta sama ścieżka kodu co wcześniej
(testy `dev/test-normals-light.mjs`: bajty jak stary kod). Cienie i paralaksa nadal z głębi.
- [Z] Lane 1, A/B na "Industrial Yard – stara" / "– NB3" (x1 / x2,5 / x3 / x4): x3 daje żebra kontenerów z odblaskami,
  krawędzie skrzyń, gzymsy dachu, klimatyzator i maszyny dźwigu jako rzeźbę; x4 zaczyna wyglądać jak malowane pasy.
  Pod lampą Foundry (ciemność 0,85) różnica największa: dźwig i kontener wyraźnie trójwymiarowe, stara głębia rozmyta.
- Niezweryfikowane: inne mapy z normalnymi NB3 (jest tylko ta jedna), gracz (ta sama mapa nachyleń co u MG).
