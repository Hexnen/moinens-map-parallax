# Moinen's Map Parallax × moinen-maps: wszystkie elementy mapy (2026-12-06)

Prośba właściciela: „zintegruj wszystkie elementy moinen maps z paralaksą: pinezki, strefy, dzielnice itd” oraz „sprawdź też czemu
pinezki są niewidoczne”.

Oznaczenia: **[K]** fakt z kodu, **[T]** sprawdzone testem node, **[L]** sprawdzone na żywo (lane), **[W]** mój wniosek, niezmierzony.

## 0. W skrócie

- moinen-maps dostał mały kontrakt tylko do odczytu **`api.parallaxLink` v1** (`moinen-maps/scripts/parallax-link.mjs`), na wzór
  `api.destruction.depthLink` i `api.weather.depthLink`. moinen-maps tylko **mówi**, co rysuje i jak to leży na mapie; całą resztę
  robi ten moduł w `scripts/maps.mjs` (ładowany tylko przy aktywnym moinen-maps). Bez czytelnika rejestracja to jeden wpis w Mapie:
  zero słuchaczy, zero pracy na klatkę.
- Trzy rodzaje wpisów i trzy mechanizmy, wszystkie już istniejące w tym module (żadnego nowego shadera):
  - **drape (kładzenie)** — rzeczy leżące płasko na mapie. Ten sam filtr kafli w trybie kontenera co zniszczenia, ziemia pogody
    (`drape.mjs`) i krew Splattera (`splatter.mjs`), ta sama obsługa slotu (`filter-slot.mjs`). Punkt gruntu jest rysowany tam, gdzie
    mapa pokazuje ten punkt: rzecz na dachu jedzie z dachem, wyższy dach ją zasłania, światło kursora cieniuje ją jak mapę, tilt-shift
    (jeden filtr na `canvas.primary`) rozmywa ją na wysokości powierzchni, na której leży.
  - **stand (billboard)** — rzecz stojąca w jednym punkcie gruntu: przesunięta sztywnie (pivot) o przesunięcie powierzchni mapy w tym
    punkcie, dokładnie wzorem tokenów (`surface.mjs sceneShift` = `tokens.mjs rigidShift`). Wysokość czytana na nowo tylko przy zmianie
    punktu albo głębi.
  - **follow** — rzecz należąca do tokenu: dostaje przesunięcie swojego tokenu z tej klatki (`tokens-live.mjs`, czytane po
    przesunięciu tokenów), przez pivot (`tokens.mjs rideAlong`, wspólne z aureolą plus-ultra).
- **Mieszanie kolorów (blend).** Filtr rysuje kontener do własnej, przezroczystej tekstury, więc dzieci ADD i MULTIPLY nie mają
  pod sobą mapy. Rozwiązane w `filter-slot.mjs` (podmiana czynników blendu na czas renderu kontenera) i `maps-core.mjs SWAPS`:
  - `blend: "add"`: ADD dodaje światło, ale nie rusza alfy; filtr w trybie liniowym kładzie wynik „over” → **dokładnie** obraz płaski
    [T: symulacja blendu w `test-maps.mjs`, kolejność światło-pod i światło-nad].
  - `blend: "multiply"`: kontener samych MULTIPLY (łoże ognia) rysowany do tekstury jako NORMAL, filtr kładzie wynik własnym indeksem
    MULTIPLY → **dokładnie** płaski multiply [T] (tam, gdzie dwa łoża nachodzą, wygrywa górne zamiast mnożyć oba).
  - `glow: true`: rzecz świeci sama (płomienie, okna, efekty) → kładziona bez cieniowania światłem kursora (które ściemnia wszystko
    poza swoim kręgiem).
- **Niewidoczne pinezki**: patrz §3.

## 1. Inwentarz i decyzje

| Element (plik moinen-maps) | Kontener / grupa | Rodzaj | Decyzja i powód |
|---|---|---|---|
| **Pinezki** (`pin.mjs`, `Pin` na Note) | Note w `canvas.notes` (grupa interface, zIndex 800) | **stand** (cały Note) | Pinezka stoi w punkcie jak token: sztywno, bez zniekształceń. Przesuwamy pivot całego Note, więc pinezka, jej podpis (tooltip) i pole klikania jadą razem (jak przy tokenie). Tilt-shift jej nie rozmywa: interface nie jest w `canvas.primary`, pinezka zostaje ostra jak paski i nazwy tokenów. |
| **Dzielnice** (`districts.mjs` `layer`: wypełnienia, tusz, podświetlenie, crop mapy w trybie „map”, **nazwy i atrybuty**) | primary 250 | **drape** | Malowane na mapie. Nazwy dzielnic zostają w warstwie: to napis kartograficzny namalowany na mapie, więc kładzie się na dach jak farba. Rozdzielenie ich na billboardy wymagałoby wyjęcia `labelHost` z widoku (animacja pojawiania się skaluje cały widok) i zmieniłoby kolejność rysowania także bez paralaksy. Crop mapy (hover „map”) czyta niewygiętą teksturę tła, a po położeniu zgina się tak samo jak mapa, więc znów pasuje. |
| **Światła okien** (`lights.mjs` `coreLayer`) | primary 251 | **drape**, `add`, `glow` | Okna leżą na dachach; bokeh jest ADD; świecą same (bez cieniowania kursorem). Aureole (`haloLayer`) są w oświetleniu Foundry (`illumination`), które i tak wygina `scene-lights.mjs` (światła w reliefie), gdy jest włączone. |
| **Drogi** (`roads/display.mjs`) | primary 245 | **drape** | Malowane na gruncie. |
| **Samochody** (`roads/cars.mjs`) | primary 255 | **drape**, `add`, `screen` | Niskie, jadą po drodze (gruncie). Światła tylne i reflektory są ADD. `screen`: ruszają się co klatkę, bez liczenia granic. |
| **Woda** (`water/display.mjs`) | primary 240 | **drape** | Na gruncie. |
| **Odbicia w wodzie** (`water/reflect.mjs`) | primary 248, maska | **drape** | Odbicie leży w wodzie. |
| **Kręgi na wodzie** (`water/ripples.mjs`) | primary 255 | **drape** | Na wodzie. |
| **Zanurzenie** (`water/submerge.mjs`: welon, bąbelki) | primary 705 | **follow** (token) | Należą do tokenu w wodzie. |
| **Ogień: łoże** (MULTIPLY mapy: zwęglenie, żar, cień dymu) | NOWY kontener `beds`, primary 256, sort −1 | **drape**, `multiply` | Multiply w filtrze „over” znikał (mnożył pustą teksturę). Łoża wszystkich obszarów przeniesione do `beds` (wzór dymu w `above`); filtr kładzie je MULTIPLY. Jedyna zmiana bez paralaksy: łoże obszaru B nie przykrywa już płomieni obszaru A, gdy obszary nachodzą (było artefaktem kolejności). |
| **Ogień: płomienie, cząstki** (`root`) | primary 256 | **drape**, `glow`, `screen` | Na powierzchni, świecą same. Ogień czyta niewygiętą mapę (`uMap`) do koloru; po położeniu wygięcie jest wspólne, więc pasuje. |
| **Ogień: dym** (`above`) | primary 800 | **drape**, `screen` | Dym nad płonącą powierzchnią jedzie z nią. |
| **Ogień: front** (języki przed stopami tokenu) | primary 750 | **drape**, `glow`, `screen` | Jak płomienie. |
| **Para** (`weather/steam.mjs`) | primary 801 | **drape**, `screen` | Unosi się z ognia, jedzie z jego powierzchnią. |
| **Strefy** (`zones/display.mjs` `root`: wypełnienie, „wash”, stany, podświetlenie, poświata ADD, linie, przejścia, **numery**) | primary 258 | **drape**, `add` | Malowane na mapie (numery jak nazwy dzielnic). Poświata neonu i wash „add” są ADD (dokładnie). Wash „multiply” (motywy `ink` i `brush`): osobny kontener, patrz §2 pkt 1. |
| **Strefy: pod spodem i wash multiply** (`zones/display.mjs` `under`: wypełnienie + warstwy wash przed multiply; `washMul`: warstwy MULTIPLY; tylko motywy z multiply, `themes.mjs washSplit`) | primary 258, sort −2 / −1 | **drape** / **drape**, `multiply` | Ta sama kolejność rysowania co jeden kontener; multiply kładziony MULTIPLY jak łoże ognia (dokładnie). |
| **Strefy nad światłem** (`zones/unlit.mjs` Host: podświetlenia, przejścia, ich etykiety) | koniec `canvas.effects` | **drape**, `glow`, `screen` | Leżą na mapie, nad oświetleniem (więc bez cieniowania). Host wycina tokeny (ERASE): gdy jest kładziony, wycina token w miejscu, gdzie **stoi** na płaskiej mapie (bez przesunięcia z pivota siatki), bo filtr potem przesuwa wszystko na powierzchnię. |
| **Plansza: pigułki z nazwą** (`zones/board-layer.mjs` `LIFT`) | interface 901 | **follow** (token) | Stoi przy tokenie. Linie i trasa planszy (`root`, interface 900) to narzędzie taktyczne (UI): bez zmian (§2). |
| **Cień, duch upuszczenia** (`token-drop.mjs`), **efekty tokenów** (`tokens/fx.mjs`: cień, poświata, duch, czaszka...), **przenoszenie** (`tokens/carry.mjs`) | primary obok siatki tokenu | **follow** (token) | Należą do tokenu, rysowane w jego punkcie (`sortNextTo`). Dzieci tokenu (siatka, celownik, nakładki) jadą już z tokenem. |
| **Presety** (`presets/accents`, `blast`, `lightning`, `meteor-art`, `rocket`) | primary 819–825 | **drape**, `glow`, `screen` (`accents`: `add`) | Wybuchy, trafienia: w punkcie na powierzchni. Krótkotrwałe: filtr tylko póki coś rysują. Ich światła (MAX_COLOR) są w `illumination` (wygina je `scene-lights.mjs`). |
| **Napisy komiksowe LETR na mapie** (silnik `scripts/letters/`, każde słowo w przestrzeni świata: napisy efektów mapy - ogień, zniszczenia, pogoda, wybuchy, sylaby strumieni broni - i napisy innych modułów, np. reakcje tokenów plus-ultra; rejestruje `moinen-maps/scripts/letters-ride.mjs` przez hak startu słowa silnika) | warstwa słowa (domyślnie interface `overlay`; `ground`/`tokens`/`weather` w primary) | **stand** (słowo i jego poświata `glow`), **follow** dla słowa przy tokenie (`at` = token) | Słowo to billboard stojący w punkcie mapy, nie farba: przesuwane sztywnie (pivot), zostaje ostre, nigdy wygięte na krawędzi dachu ani rozmyte filtrem. Punkt gruntu: **punkt efektu**, który napis opisuje (`letrGround`, mówi go wywołujący: `sfx.mjs`, linie ognia `sfx-fire.mjs`), więc słowo stojące obok wysokiego budynku zostaje przy swoim efekcie; inne słowa: stały punkt `at`, a słowo w ruchu - punkt, w którym się pokazało (bez skoku, gdy jego droga przecina krawędź dachu). Silnik ustawia co klatkę obrót i skalę słowa, więc `maps.mjs` przelicza pivot także przy zmianie obrotu / skali (`poseKey`). Silnik nigdy nie czyta pivota: rozmieszczenie, keep-in-view, kontakty i ślady zostają bez zmian. Światło słowa (glow `light`) jest w `illumination` (wygina je `scene-lights.mjs`). |
| **Orbita** (`zones/orbit-ambience.mjs`, `orbit-clouds.mjs`) | primary 100 | **drape** (`glow` dla nieba) | To „mapa” sceny Orbita. Bez głębi na tej scenie nic się nie dzieje. |
| Zniszczenia, ziemia pogody, padająca pogoda, kałuże | — | już zintegrowane | `drape.mjs`, `api.surface.gpu()` (bez zmian). |
| Chmury (ciało, promienie), burza (światło, mrok, pioruny), mgiełka, soczewka (krople na ekranie) | primary 990–997 / stage | **pominięte** | Niebo albo ekran: nie leżą na mapie. Chmury mają własne skośne uniesienie. Soczewka jest w przestrzeni ekranu. |
| Tornado (`weather/tornado.mjs`: ziemia, ślady, kolumna) | primary 252/252.5/993 | **pominięte (tymczasowo)** | Własny blend pogody (ONE, SRC_ALPHA) wymaga przełącznika pm jak `ground-layer.mjs`; do zrobienia osobno (§2). |
| Wstrząs strefy (`zones/quake.mjs`) | interface | **pominięte** | Kopiuje już wygięty ekran. |
| Edytory (kursory, nakładki, prowadnice dróg/wody/stref/ognia/zniszczeń, celownik presetów), pierścień zaznaczenia (`workspace/tokens.mjs`) | interface | **pominięte** | Narzędzia / UI w płaskich współrzędnych, tam gdzie się maluje. |

Wszystkie rejestracje: `moinen-maps/dev/parallax-link.test.mjs` (WIRING) [T].

## 2. Tymczasowe wybory (do potwierdzenia)

1. ~~Multiply wewnątrz zwykłego kładzenia~~ **naprawione 2026-12-06** [L]. Na żywo (klipy) wash `brush` nie znikał, tylko dawał
   **nieprzezroczystą czarną strefę**: MULTIPLY PIXI w pustej (przezroczystej) teksturze filtra daje rgb = 0 przy alfie 1; w `ink`
   wstążki były za ciemne. Teraz moinen-maps dzieli wash wokół warstw MULTIPLY (`themes.mjs washSplit`): wypełnienie i warstwy przed
   nimi w `under` (sort −2), warstwy MULTIPLY w `washMul` (sort −1, drape `multiply`), reszta w `root`: kolejność rysowania bez
   zmian, więc bez paralaksy obraz ten sam. Średni kolor w strefie z paralaksą = bez (±1 poziom, dzień i noc, `brush` i `ink`).
   Inne motywy: bez podziału (oba kontenery puste i niewidoczne, zero przebiegów filtra). Testy: `moinen-maps/dev/parallax-link.test.mjs` ZONES.
2. **Nazwy dzielnic i numery stref kładzione, nie stojące** (powód w tabeli).
3. **Pinezki bez tilt-shiftu** (zostają ostre jak UI).
4. **Linie i trasa planszy stref** bez przesunięcia (narzędzie taktyczne).
5. **Tornado** pominięte (własny blend).
6. **Napisy LETR stoją w punkcie efektu, nie w swoim miejscu** (napis odsunięty przez układ obok rzeczy dostaje przesunięcie powierzchni w punkcie tej rzeczy). Tilt-shift: słowa w warstwach primary (`ground`, `tokens`, `weather`) rozmywa jak dotąd jeden filtr na `canvas.primary`; domyślna warstwa `overlay` (interface) zostaje ostra.

## 3. Niewidoczne pinezki

**Wynik: nie odtworzyłem niewidocznych pinezek; przyczyny w danych świata ani w kodzie nie znalazłem.** Co sprawdziłem:

- **Dane świata `invincible` (kopia baz bez LOCK, classic-level, dwa razy: 15:51 i ~16:45)** [K]:
  - „map 3d” (aktywna, paralaksa włączona, głębia z mapy sceny ai-gen) ma **jedną** pinezkę (quest, 300,340);
  - „map” (paralaksa wyłączona) ma 17;
  - „The Warehouse” (tokenVision) ma 3, a „IB Test Scene” 1.
  - Wszystkie pinezki moinen-maps mają `author: null`, `entryId: null` i `levels: []`. Dla Foundry v14 to znaczy: widoczne dla każdego (`note.mjs:87-89`, autor null) i na każdym poziomie (`canvas-document.mjs:98`, pusty zbiór = wszędzie).
  - Pinezki są włączone (`config.enabled`) na wszystkich tych scenach.
- **Na żywo, lane 20 (kod z tego commita)** [L]:
  - Wierna kopia „map 3d” z głównego świata: ta sama scena, notatki, regiony, flagi oraz pliki mapy i głębi ai-gen. Pinezka była widoczna dla MG i dla gracza (Test Gracz 1), przy działającej paralaksie (`status live`).
  - Była widoczna przy aktywnej warstwie notatek z otwartym panelem Placeables (`isEntryVisible` true).
  - Była widoczna też w ciemności 1 i w 0.
  - Nowo postawiona pinezka (te same dane co `tools.mjs placePin`) też była widoczna.
  - „map” bez paralaksy: 15/15 pinezek narysowanych.
  - The Warehouse (MG): widoczne.
- **Co może je ukryć, a czego nie widzę z zewnątrz (ustawienia przeglądarki właściciela):**
  - filtr pinezek `moinen-maps.pinFilter` (client; ukryty typ albo pinezka na tej scenie, ustawiany w doku Pins / legendzie);
  - `core.notesDisplayToggle` wyłączony (przycisk „pokaż notatki” w grupie Notatki Foundry: wtedy pinezki są tylko na warstwie notatek).
- **Co jeszcze może je ukryć (już w danych lub w Foundry):**
  - u graczy na scenie z widzeniem tokenów (The Warehouse) Foundry pokazuje notatkę tylko w odkrytym albo widocznym miejscu (`note.mjs:90-92`);
  - napis „GAME PAUSED” zasłania środek ekranu (na lane pinezka na środku była pod nim).
- **[W] do sprawdzenia u właściciela (konsola F12 na jego scenie):**

  ```js
  game.settings.get("moinen-maps", "pinFilter")
  game.settings.get("core", "notesDisplayToggle")
  canvas.notes.placeables.map(n => [n.id, n.isVisible, n.visible])
  ```

Po integracji pinezka jest „stand”: pivot całego Note = −przesunięcie powierzchni w jej punkcie. Na żywo sprawdziłem:

- kamera nad pinezką: pivot 0;
- kamera dalej: pivot (4.6, 1.9), potem (10.4, 5.3);
- powrót kamery: pivot znów 0;
- nieruchoma kamera: 0 zapisów [L].

## 4. Koszt

- CPU: jedno przejście po trzech listach linku w `prerender` (po tokenach). Obszar i test „płasko” liczone tylko przy zmianie kamery
  albo granic wpisu; pivot pisany tylko przy zmianie; pinezka przy nieruchomej kamerze: zero zapisów [T].
- GPU: jeden przebieg filtra kafli na kontener, który coś rysuje i ma pod sobą relief w widoku (albo światło kursora). Bez linku /
  bez wpisów: nic.

## 5. Przełączniki A/B (tylko ta strona)

Napisy LETR osobno (po stronie moinen-maps, nowe słowa): `CONFIG.moinenMaps.letrRide = false`. `CONFIG.moinensMapParallax.maps = { drape: false, stand: false, follow: false }`; stan: `game.modules.get("moinens-map-parallax").api.status().maps`.
