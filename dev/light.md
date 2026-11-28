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
