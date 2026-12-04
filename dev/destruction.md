# Moinen's Map Parallax × moinen-maps: warstwa zniszczeń (projekt, 2026-11-28)

To jest sam projekt, bez kodu. Nic w żadnym module nie zostało zmienione.

Wiążąca reguła właściciela: **„Integracja musi być lekka. I tak nikt nie zobaczy subtelnych różnic”.** Dlatego w zakresie
zostaje tylko to, co gracz przy stole faktycznie zauważy. Reszta jest celowo pominięta (§5) i każde pominięcie ma powód.

Oznaczenia jak w `proposal.md`: **[K]** fakt z kodu (podaję plik), **[Z]** zmierzone wcześniej (`light.md`), **[W]** mój wniosek
albo szacunek, niezmierzony.

## 0. W skrócie

- **Problem 1, najbardziej widoczny:** zniszczenia moinen-maps leżą w osobnych kontenerach nad tłem (`canvas.primary`, sortLayer
  247 i 249) i nie przechodzą przez nasz filtr [K: `moinen-maps/scripts/destruction/display.mjs:64-70, 226-230`]. Gdy kamera
  odchyla dach, krater, rysy albo ślady spalenia na tym dachu **zostają w miejscu i pływają po nim**. Rozjazd sięga limitu
  wychylenia, czyli do ~6 % krótszego boku ekranu.
- **Problem 2 (tylko przy świetle z kursora):** poza plamą światła tło i kafle są przyciemnione (`uAmb`, domyślnie o 35 %), a
  zniszczenia nie. Każda szkoda poza plamą świeci więc **jasną łatą** na przyciemnionej mapie i nie łapie cieni od budynków.
- **Rozwiązanie rdzeniowe, „kładzenie” (drape):** na kontener zniszczeń zakładamy **ten sam filtr, który już kładzie kafle na
  głębi sceny** (`tileFilterClass`, tryb kładziony `uTileH = -1`). Jeden przebieg filtra na całą warstwę zamiast filtra na każdy
  obszar. Zniszczenie odchyla się razem z tym, na czym leży, jest oświetlane i zacienione jak mapa, a dach, który przy wychyleniu
  wchodzi przed dół, poprawnie go zasłania. Łatki mapy w warstwie zniszczeń (`MaskedPatch`), które dziś czytają niewysunięte tło
  (`proposal.md` §4), naprawiają się przy okazji.
- **Dodatek do decyzji, „spłaszczanie” dziur:** tam, gdzie leży krater (poziom 3) typu wybuch, zawalenie albo zalanie, głębia
  schodzi do gruntu. Zburzony budynek przestaje się wychylać i rzucać cień od światła z kursora. Koszt ponosimy tylko przy zmianie
  zniszczeń, nie w każdej klatce.
- **Koszt na klatkę [W]:** 0 bez zniszczeń na ekranie. Typowo ~0,05–0,3 ms GPU (RTX 3070 Ti, 1080p, światło wł.). Najgorszy
  przypadek, czyli cały ekran zniszczony, światło wł., 1440p i trwające wejście, to ~0,9 ms, około 15 % z 6,06 ms. CPU poniżej
  0,02 ms na klatkę. Bez nowego programu shadera.
- **Bez twardej zależności:** moinen-maps dokłada malutki kontrakt tylko do odczytu (`api.destruction.depthLink`, v1). Cała
  logika siedzi w naszym module, w pliku ładowanym tylko wtedy, gdy moinen-maps jest aktywny. Każdy moduł działa sam.

## 1. Co gracz zobaczy

| Sytuacja | Dziś | Po integracji |
|---|---|---|
| Krater / rysy / spalenizna na dachu, kamera w ruchu albo budynek z dala od środka ekranu | szkoda stoi, dach odjeżdża spod niej (do limitu wychylenia) | szkoda jedzie z dachem, jak namalowana na nim |
| Szkoda na gruncie | stoi | stoi (grunt ma przesunięcie 0, filtr nic nie zmienia) |
| Światło z kursora wł., szkoda poza plamą | jasna łata na przyciemnionej mapie | przyciemniona jak mapa |
| Światło z kursora nad szkodą | szkoda nieoświetlona, cień budynku urywa się na jej krawędzi | szkoda w plamie się rozjaśnia, cień budynku przechodzi przez nią bez granicy |
| Wejście (wybuch, zawalenie…) na dachu poza środkiem ekranu | błysk, pierścień i odłamki na miejscu niewysuniętym | wycentrowane na kraterze (warstwa efektów kładziona tylko na czas wejścia, §2.3) |
| Krater w dachu, przy wychyleniu | dół rysowany na wierzchu krawędzi dachu | krawędź dachu zasłania brzeg dołu (z flagą spłaszczania, §2.4) |
| **[spłaszczanie]** budynek zawalony kraterem | resztki nadal „sterczą”: wychylają się jak cały dach i rzucają cień od kursora | ruina leży na gruncie: nie wychyla się i nie rzuca cienia |
| **[spłaszczanie]** zalany krater w dachu | woda pływa względem dachu | woda stoi na gruncie, zgodnie z tłem |
| Cofnięcie / gumka na dziurze | | budynek wraca do wychylenia od razu, gdy szkoda zaczyna się rozpuszczać |

Bez zmian: tokeny, ściany, mgła, siatka, nocne poświaty przyczyn i rim light w oświetleniu Foundry, ogień i dym (§5).

## 2. Jak to działa

### 2.1 Gdzie siedzą zniszczenia [K]

- `display.objs` (sortLayer 247): każdy obszar szkody to kontener `[łatka mapy, baza, odłamki]` w kolejności powstania, a do tego
  gumki i woda zalanych dziur (`flood.mjs:295`, dziecko kontenera obszaru). Pod spodem jest statyczny cache w pasmach
  (`static-cache.mjs`). Każdy obszar ma stały `cullArea` (prostokąt z marginesem 48 art px na lecące odłamki,
  `display.mjs:476`).
- `display.fx` (sortLayer 249): jednorazowe efekty wejść, pył, latające kawałki, migotanie gorąca i idle life.
- Bloom przyczyny (`ADD`) siedzi w bazie obszaru, nad jego nieprzezroczystą ruiną (`cause-fx.mjs:347`). Nocne kałuże światła
  i rim light trafiają do `canvas.effects.illumination` (`cause-fx.mjs:331-352`), czyli poza warstwę zniszczeń.
- Złożona maska sceny: 1 bajt na piksel maski (`mpx` px sceny), bity 0–1 to poziom (1 rysy, 2 rozbite, 3 krater), bity 2–4 to typ
  (`blast, collapse, scorch, flood, cracks, gash`). Gumka zeruje bajt [K: `model.mjs:3-6, 166-197`]. To, co jest akurat na
  ekranie, trzyma `shownMask` [K: `destruction.mjs:84, 374`].
- Hook `moinenMapsDestruction` (`"loaded" | "edited" | "params" | "status" | "gone"…`) już istnieje [K: `destruction.mjs:95`].

### 2.2 Kładzenie warstwy zniszczeń (rdzeń)

- Filtr kafla liczy dokładnie tę samą paralaksę i to samo światło co tło, na głębi sceny pod każdym pikselem. Kolor bierze
  z wejścia filtra, czyli z tego, co warstwa narysowała. Tam, gdzie wysoki obiekt mapy zasłania grunt, piksel kafla jest pusty
  [K: `light.md` „Kafle”, `filter.mjs:338-393`]. Dla warstwy zniszczeń chcemy dokładnie tego, więc **jeden filtr na
  `display.objs`** i (na czas wejścia) **jeden na `display.fx`**.
- **Tryb kontenera** filtra kafla (mała zmiana w `filter.mjs`): kontener nie ma własnej tekstury ani meshu, więc:
  - `uScreenMap`, `uS2U`, `uTexPerPx`, środek, `uKZ`, `uCap` i światło idą z tego samego `frameState()` co tło i kafle (jedno pole
    przesunięć na klatkę, więc bez szwów między tłem, kaflami i szkodą);
  - `uAlpha = 0` (źródła spoza wejścia są przezroczyste), `otherMatrix` jednostkowa, `uTileH = -1`;
  - **ten sam program co kafle**, więc nic nowego do linkowania. Gdy scena nie ma kafli, a ma zniszczenia, program kafli rozgrzewa
    się w tle tak samo jak dziś (`warmTiles`, KHR_parallel_shader_compile).
- Brak tekstury zastępczej dla źródeł spoza ekranu nic nie kosztuje. Źródło piksela to `s − L·(h − grunt)`, a L wskazuje od
  środka ekranu, więc dla wszystkiego, co wyżej od gruntu, źródło leży **bliżej środka** [K: `core.mjs:53`, shader
  `filter.mjs:104-135`]. Dla zniszczeń (płaskich, na powierzchni mapy albo spłaszczonych do gruntu) prawie nigdy nie wypada poza
  ekran [W].
- **`filterArea` zamiast liczenia bounds:** PIXI bez `filterArea` w każdej klatce przechodzi bounds wszystkich dzieci (tysiące
  odłamków). Ustawiamy więc `filterArea` = prostokąt ekranowy widocznych obszarów (z kontraktu, §3), poszerzony o padding
  (limit wychylenia + 2 px, jak w kaflach) i przycięty do ekranu. Uwaga: filtr z `filterArea` **obcina** to, co poza nim,
  dlatego kontrakt musi podawać prostokąty obejmujące wszystko w `objs` (`cullArea` obszarów i gumek). Gdy kontrakt nie poda
  prostokątów, bierzemy cały ekran.
- **Kiedy filtra nie ma (koszt 0):**
  - moinen-maps nieaktywny, scena bez zniszczeń albo obszary poza ekranem;
  - paralaksa i światło wyłączone (decyzja `decide()` jak dla tła);
  - sama paralaksa (światło wył.), a wszystkie widoczne obszary leżą na płaskim gruncie z marginesem wychylenia. Używa tej samej
    siatki maksimów co kafle (`flatUnder`, `tiles.mjs`).
- **Wejście bez skoku:** filtr idzie z tym samym `frameState`, więc w fazie fade-in paralaksy (0 → 1 w ~1 s) szkoda wjeżdża razem
  z tłem. Obszar, który pojawia się później, od pierwszej klatki jest już kładziony.
- **Blending:** filtr renderuje warstwę do tekstury i składa ją normalnie. Bloom `ADD` leży nad nieprzezroczystą ruiną w tym samym
  kontenerze, więc wynik się nie zmienia. Jego miękki brzeg nad pustym miejscem minimalnie przyciemni tło pod sobą (o własną
  alfę) [W, do oka przy weryfikacji].
- **Sampler moinen-maps:** `sharpRender` podmienia `render` kontenera i owija oryginał [K: `sharp-batch.mjs:71-81`].
  `Container.render` z filtrem idzie przez `renderAdvanced` wewnątrz tego owinięcia, więc ostry sampler działa też do tekstury
  filtra [W, do sprawdzenia na żywo].

### 2.3 Warstwa efektów (`fx`): tylko na czas wejścia

- Wejście (błysk, pierścień, odłamki, pył) to duży, czytelny efekt. Na dachu poza środkiem ekranu bez kładzenia jest wyraźnie
  przesunięty względem krateru, który już jest kładziony. Dlatego `fx` dostaje filtr **tylko wtedy, gdy trwa wejście** (kontrakt:
  `entering()`), z `filterArea` = **cały ekran**. Pył i pierścienie wychodzą poza prostokąty obszarów, a mniejszy `filterArea` by
  je uciął.
- Poza wejściem `fx` zostaje bez filtra. Drobne idle life (iskry, migotanie) na dachu stoi wtedy niewysunięte. Przy włączaniu
  i wyłączaniu filtra iskry przeskakują o wychylenie, ale włączanie przypada na błysk wejścia, a wyłączanie na jego koniec.
  Jedno i drugie to subtelne, więc tego nie gonimy (§5).

### 2.4 Spłaszczanie dziur (do decyzji, rekomenduję tak)

- **Które bajty maski:** poziom 3 (krater) typów `blast`, `collapse` i `flood`. Rysy, spalenizna, rozdarcia (`gash`) i poziomy
  1–2 to szkody na powierzchni: zostają na wysokości tego, na czym leżą. Tabela należy do naszego modułu (to sprawa głębi);
  moinen-maps podaje tylko bajty.
- **Co się dzieje z głębią:** w komórkach dziur `h = min(h, grunt)`. To, co niżej od gruntu, zostaje jak jest. Komórka maski
  (`mpx` px sceny, ~1/16 pola) przechodzi na teksele głębi (1/2 boku mapy) przez prostokąt sceny, a wyrównanie jest już wliczone
  w wysokości z workera.
- **Kiedy:**
  - przy wejściu na scenę: `shownMask` idzie razem z zadaniem `load` do workera (spłaszczenie przed mapą nachyleń i siatką
    maksimów), więc bez żadnego przeskoku;
  - gdy nowy krater **zaczyna wejście** (moinen-maps pokazuje obszar, `shownMask` się zmienia, kind `"shown"`): zmiana trafia na
    błysk i pył wybuchu, a nie na moment malowania. Malowanie poprzedza wypiek, a spłaszczenie wtedy byłoby widocznym
    „zapadnięciem” budynku jeszcze przed wybuchem;
  - gumka albo cofnięcie: przywrócenie od razu (pierwotne wysokości z kopii).
- **Jak (bez kosztu na klatkę):**
  - różnica starej i nowej maski daje prostokąt;
  - worker liczy dla niego nowy R8 (z nietkniętej kopii), a przy świetle także mapę nachyleń z marginesem rozmycia (~3σ);
  - upload przez `texSubImage2D` samego prostokąta (krater na 2 pola to ~100×100 tekseli, czyli ~10–20 KB);
  - aktualizacja komórek siatki maksimów i reset kluczy kafli w prostokącie (ich `raisedHeight` liczy się wtedy na nowo).
- **Pamięć:** nietknięta kopia R8 wysokości, tylko na scenach z dziurami: do ~8 MB przy ZZ-ultra (2160×3840) [K: rozmiar
  z `proposal.md` §5.5].
- Odrzucona alternatywa: maska dziur jako druga tekstura czytana w shaderze przy każdym `H()`. Byłoby prościej, ale każdy krok
  marszu robiłby dwa odczyty zamiast jednego (do ~40 kroków na piksel tła i kafli), czyli **stały** koszt w każdej klatce za
  rzadką zmianę.

## 3. Jak moduły się porozumiewają

Kierunek danych jest jeden: moinen-maps → paralaksa. moinen-maps niczego od nas nie potrzebuje.

**moinen-maps dokłada (osobna zmiana za zgodą właściciela, `proposal.md` §13.6; ~30–40 linii, tylko odczyt, zero zmian
zachowania):**

```
api.destruction.depthLink = {
  v: 1,
  layers()   -> { objs, fx } | null                  // kontenery display.objs / display.fx (null: brak display)
  bounds()   -> { x, y, w, h, rev } | null           // scena: suma cullArea wszystkiego w objs (obszary, gumki),
                                                     //   liczona przy sync/show, nie co klatkę
  entering() -> boolean                              // trwa jakieś wejście (fx żyje)
  holes()    -> { mask, mw, mh, mpx, ox, oy, rev } | null   // shownMask (to, co na ekranie) + siatka; bajty jak model.mjs
}
```

Do tego jeden nowy kind istniejącego hooka: `Hooks.callAll("moinenMapsDestruction", "shown")`, gdy pokazany zestaw obszarów albo
`shownMask` się zmienia (także przy starcie wejścia).

**Nasz moduł (`scripts/drape.mjs`, ~200 linii + tryb kontenera w `filter.mjs` + zadanie `patch` w workerze):**

- ładowany dynamicznie tylko wtedy, gdy `game.modules.get("moinen-maps")?.active` i `api.destruction.depthLink?.v === 1`. Przy
  innej wersji nie robi nic i zostawia jedną linię w konsoli;
- po fazie `live` widoku: zakłada filtry, w `prerender` (to samo miejsce co `syncTiles`) ustawia `filterArea` z `bounds()`
  przeliczonego przez transformację stage, podpina albo zdejmuje `fx` według `entering()` i robi test `flatUnder`;
- na `"shown" | "loaded" | "gone"` czyta `bounds()` i `holes()` ponownie; na `canvasTearDown` sprząta (jak `detachTiles`);
- `api.setAttached(false)` (A/B pomiarów) zdejmuje też filtry zniszczeń; `api.status().drape = { objs, fx, area, flat, holes }`;
- wyłącznik do testów: `CONFIG.moinensMapParallax.noDrape = true` (jak `CONFIG.moinenMaps.*` w moinen-maps). **Bez nowego
  ustawienia** w UI.

Dlaczego tak, a nie bezpośrednio pola `display.objs`: TH importuje ai-gen po ścieżce i to kruche (`proposal.md` §1). Wersjonowany
kontrakt pozwala moinen-maps zmieniać wnętrze display (cache, batch, shelle) bez psucia nas. Wzorzec jest ten sam co
`api.visual` moinen-pixel-vfx dla carry.

Bez moinen-maps nasz plik się nie ładuje. Bez naszego modułu nikt nie woła `depthLink`, a same gettery nic nie kosztują.

## 4. Koszt

Punkt odniesienia [Z, `light.md`, RTX 3070 Ti, ANGLE D3D11]:
- pełnoekranowy przebieg tła: paralaksa 0,13–0,24 ms med, + światło 0,09–0,16 ms, razem ≤ 0,45 ms p95 (1080p–1440p);
- narzut jednego przebiegu filtra (zmiana celu renderowania) ~0,01 ms (160 kafli = 1,42 ms).

| Co | Kiedy | GPU (3070 Ti) [W] | CPU |
|---|---|---|---|
| filtr na `objs` | widoczna szkoda i (paralaksa poza płaskim gruntem albo światło) | ≈ udział `filterArea` w ekranie × 0,22–0,45 ms + 0,01 ms; typowo 0,05–0,3 ms | < 0,02 ms/klatkę (prostokąt, uniformy ze wspólnego `frameState`) |
| filtr na `fx` | tylko w trakcie wejścia (sekundy) | ≤ 0,22–0,45 ms (cały ekran) | ~0 |
| spłaszczanie | tylko przy zmianie dziur / wejściu na scenę | ~0 na klatkę; upload ~10–20 KB na krater (na tle uploadów samego display to szum) | worker: kilka ms poza wątkiem; przy wejściu na scenę kopia maski ~1 MB do zadania `load` |

- **Najgorszy przypadek:** 1440p, cały ekran zniszczony, światło wł. i trwające wejście: ~0,9 ms, ~15 % z 6,06 ms (165 Hz).
  Bez wejścia ~0,45 ms (~7,5 %). GTX 1080 pewnie 2–3× więcej [W, jak w `light.md`].
- **Zero:** bez moinen-maps, bez zniszczeń na ekranie, przy obu efektach wył. albo (sama paralaksa) gdy cała widoczna szkoda
  leży na płaskim gruncie.
- **Zimne pierwsze wejście:** w `canvasReady` nic. Filtry powstają dopiero po `live` (0,3–0,6 s po wejściu [Z, `light.md`])
  i po pierwszym `show` zniszczeń. Nowego programu nie ma (program kafli), a spłaszczenie pierwszej maski robi worker w ramach
  istniejącego zadania `load`. Spodziewam się 0 nowych długich klatek [W]. Do pomiaru narzędziem z kafli (LoAF, przypisanie
  skryptów) i `arrival-ab` moinen-maps na scenie z dużą liczbą zniszczeń.
- **VRAM:** tekstura filtra wielkości `filterArea` z puli PIXI (dzielona z tłem i kaflami). Bez nowych stałych tekstur.

## 5. Celowo pominięte (i dlaczego)

| Pominięte | Dlaczego |
|---|---|
| Kratery jako prawdziwe doły (głębia poniżej gruntu), światło z kursora cieniujące ściany dołu | namalowana ruina już pokazuje głębię dołu; dodatkowe przesunięcie dna o kilka px i cieniowanie wewnątrz to subtelność, a kosztuje przeliczenie nachyleń |
| Wysokość lecących odłamków (`z0`) w paralaksie | ułamek sekundy w locie, nikt nie porówna |
| Kładzenie `fx` poza wejściem (idle life: iskry, migotanie) | drobne punkty; stały pełnoekranowy przebieg za niewidoczną różnicę |
| Nocne kałuże światła przyczyn i rim light (oświetlenie Foundry) | tylko noc + dach + poza środkiem ekranu; to inna warstwa Foundry i trzeba by ją przepinać |
| Rumowisko rzucające cień / podnoszące głębię | wymaga wysokości szkody, której moinen-maps nie ma; mało widoczne |
| Spłaszczanie rosnące z frontem wejścia (zamiast jednego kroku przy starcie) | krok i tak schowany jest w błysku i pyle; animowanie głębi to upload w każdej klatce |
| Częściowe obniżanie przy poziomach 1–2 | budynek „trochę rozbity” nadal stoi; różnica niezauważalna |
| Ogień, dym, pył moinen-maps (sortLayer 256 / 750 / 800) | to nie warstwa zniszczeń; ten sam mechanizm da się zastosować później jedną linią w kontrakcie (pytanie 2) |
| Hover dzielnic, woda malowana, drogi | poza zniszczeniami; na gruncie i tak się zgadzają |
| Ustawienie w UI („zniszczenia pod efektami”) | nie ma powodu, by ktoś chciał rozjazdu; wystarczy wyłącznik do testów |
| Tekstura zastępcza dla źródeł spoza ekranu | źródła leżą bliżej środka ekranu (§2.2) |

## 6. Ryzyka do sprawdzenia przy budowie

- `filterArea` musi obejmować wszystko w `objs`, inaczej coś zostanie ucięte. Test: obszar z lecącymi odłamkami na brzegu
  `cullArea`, gumka, zalana dziura, shell z kompozytu.
- `sharpRender` + filtr na kontenerze: ostrość pikseli przy zbliżeniu i brak migotania przy oddaleniu (porównanie klatek z filtrem
  przy `uKZ = 0` i bez filtra: różnica powinna wynosić 0, jak test „samo światło” w `light.md`).
- `StaticCache` w trybie VIEW przerysowuje pasma przy zmianie okna. Filtr nie powinien tego ruszać, do potwierdzenia
  licznikiem przerysowań.
- Bloom `ADD` nad pustym miejscem (§2.2), do oka.
- Spłaszczanie: zgodność maski z prostokątem sceny i wyrównaniem (kontur krateru vs kontur płaskiej głębi przy mocnym
  wychyleniu).

Weryfikacja (gdy będzie kod): testy node (prostokąt → `filterArea`, maska → teksele, różnica masek → prostokąt, brak kontraktu /
zła wersja = nic); na żywo na lane: szkoda na dachu jedzie z dachem (różnica kadrów jak test szwu kafli), światło na szkodzie,
koszt `MX.gpu` wł./wył. jak przy kaflach, zimne wejście LoAF. Wszystko jako MG i Test Gracz 1.

## 7. Pytania do właściciela

1. **Spłaszczanie dziur:** tak czy nie? Rekomenduję **tak, tylko kratery (poziom 3) typu wybuch / zawalenie / zalanie**. Bez
   tego zburzony budynek dalej się wychyla i rzuca cień od kursora. Alternatywa: też zawalenie poziomu 2.
2. **Ogień i dym** moinen-maps: płomienie na dachu dziś też nie jadą z dachem. Ten sam mechanizm kosztuje +1 przebieg, gdy ogień
   jest na ekranie. Rekomenduję **nie teraz**; zrobić osobno, jeśli zobaczysz płonące dachy „odklejone” od budynku.
3. **Cofnięcie / gumka na dziurze:** budynek wraca do wychylenia od razu, gdy szkoda zaczyna się rozpuszczać (rekomenduję), czy
   dopiero gdy zniknie?
4. **Nocne poświaty przyczyn** (żar, runy) zostają w miejscu niewysuniętym. Rekomenduję **zaakceptować** (noc + dach + brzeg
   ekranu).
5. **Zmiana w moinen-maps** (kontrakt `depthLink` v1 + kind `"shown"`, ~30–40 linii tylko do odczytu): zgoda na tę osobną zmianę.

## 8. Zbudowane (2026-11-29) — stan po budowie

Decyzje właściciela: 1 tak (tylko poziom 3: wybuch / zawalenie / zalanie), 2 nie teraz, 3 od razu, 4 akceptacja, 5 zgoda.
Nic nie zacommitowane.

### Pliki

- **moinens-map-parallax**: nowe `scripts/drape-core.mjs` (czysta logika: maska → komórki dziur, różnica masek → prostokąt,
  komórki → teksele, łata głębi i spadków w prostokącie, siatka maksimów, prostokąt ekranu filtra, sprawdzenie kontraktu),
  nowe `scripts/drape.mjs` (ładowane dynamicznie tylko gdy moinen-maps jest aktywny i ma `depthLink` v1), `scripts/filter.mjs`
  (`uploadRect` = texSubImage2D prostokąta; filtr kafla w trybie kontenera, shadery bez zmian), `scripts/depth-io.mjs`
  (spłaszczanie przy wczytaniu, zadanie `patch`), `scripts/depth-worker.mjs` (zadanie `patch`), `scripts/main.mjs`
  (podpięcie: prerender → `drape.sync`, wczytanie z dziurami, `api.status().drape`, `setAttached(false)` zdejmuje też drape),
  nowe `dev/test-drape.mjs` (11 testów). Bez nowych ustawień i tekstów (en/pl bez zmian).
- **moinen-maps** (tylko odczyt): `scripts/destruction/display.mjs` (`depthBounds`, `isEntering`, `entryStart`),
  `scripts/destruction/destruction.mjs` (`api.destruction.depthLink` v1, zamrożony: `layers / bounds / entering / holes`;
  hook `moinenMapsDepthLink` "shown" po każdej zmianie tego, co na ekranie), nowe `dev/destruction-depthlink.test.mjs` (19 sprawdzeń).
- Film: `dev/videos/destruction/drape-destruction.webm` (VP9, 54 s, rozdziały w `.chapters.txt`) + `drape-destruction-strip.jpg`.

### Testy

- parallax `node dev/run-tests.mjs`: core 12, drape 11, light 13, prep 7, strip 3, tiles 11 — wszystkie zielone.
- moinen-maps `node dev/run-all.mjs` (drzewo główne): przed zmianą 151/151; po zmianie 152/152 (z nowym testem).

### Wydajność (lane 8, chrome-headless-shell, ANGLE D3D11, 1600×900, DPR 1, światło wł.) [Z]

- GPU samego drape (izolowany pomiar: render `objs` do celu wielkości ekranu z filtrem vs bez, 60+60 prób, obszar filtra
  ~90 % ekranu przy zoomie 1,4): **+0,15 ms** med (0,17 vs 0,03; p95 0,29).
- Cała klatka (timer query na `renderer.render`, ścieżka pan + zoom, ~830 klatek na tryb): drape wł. 2,38 ms med / 4,10 p95,
  drape wył. 2,42 / 3,97, cały filtr parallaxy wył. 2,39 / 3,89 — różnica ginie w szumie. CPU `drape.sync` ok. 0,016 ms/klatkę.
- Łata spłaszczenia: zawalenie budynku (9918 tekseli) 35 ms łącznie z workerem, poza wątkiem głównym oprócz zapisu i wysłania
  prostokąta; cofnięcie 1,4 ms, w ~200 ms od kliknięcia.
- Zimne pierwsze odtworzenie (świeży profil przeglądarki, LoAF): wejście na scenę ma 1 długą klatkę rdzenia Foundry
  (2,8–3,9 s, `foundry.mjs`) w obu trybach, nasz kod nie jest w żadnej długiej klatce. Pierwszy wybuch: drape wł. 1× 60 ms
  bez skryptów w 1. przebiegu, 0 długich klatek w 2. przebiegu; drape wył. 0. Live po 3,5–5,0 s (wł.) vs 3,8 s (wył.).

### §6 sprawdzone

- `filterArea` obejmuje wszystko w `objs` [Z]: co klatkę porównanie granic każdego rysowanego sprite'a (przycięte do ekranu)
  z obszarem filtra: wybuch (z odłamkami), gumka, zalanie, wybuch poziomu 2, wybuch sam na pustej scenie (obszar ~45 % ekranu)
  — 0 klatek z czymkolwiek poza obszarem. Klatki bez filtra = nic nie rysowane (przed startem wejścia).
- Filtr = tożsamość przy `uKZ = 0` [Z]: światło wył., zoom 0,6 / 1,4 / 3,0 — różnice tylko na animowanych iskrach żaru.
- `StaticCache`: tryb VIEW jest domyślnie wyłączony; z wymuszonym `cacheViewMode` ta sama ścieżka daje 3 przerysowania /
  2 okna z drape i bez [Z].
- Bloom ADD nad pustym, kontur spłaszczenia vs krater: oglądane w filmie i na stopklatkach — bez szwu przy konturze [Z, do oka].

### Nie sprawdzone

- Nic jako Test Gracz 1 (tylko MG). GTX 1080 / inne GPU. DPR 2.
- Długie pasy przy mocnym wychyleniu: odłamki na brzegu krateru leżące na pozostałym kawałku dachu rozciągają się na ścianę
  budynku (krawędź wysokości w głębi). To samo zjawisko co ściany „dołu” w kraterze częściowym. Widoczne przy dużym wychyleniu.

### Decyzje tymczasowe (agent)

- Sygnał "shown" idzie osobnym hookiem `moinenMapsDepthLink`, nie nowym rodzajem w `moinenMapsDestruction`: obecni słuchacze
  tego hooka (flood, panele) reagują na każdy rodzaj, więc nowy rodzaj dodałby im pracy.
- Nowy krater spłaszcza się, gdy startuje jego wejście (`holes().start` = najpóźniejszy start wejścia); usunięcia od razu.
- Warstwa efektów (`fx`) ma filtr tylko w czasie wejścia + 600 ms ogona.
- Zamiast kafli trzymana jest pełna kopia nietkniętej głębi i spadków (tylko na scenach z dziurami), do przywracania.
- Łaty liczy worker (zadanie `patch`); wątek główny tylko wpisuje i wysyła prostokąt.

## 9. Gracz (Test Gracz 1) vs MG na żywo (2026-11-29)

- **Błąd znaleziony i poprawiony:** po wczytaniu strony (każdy gracz, MG po przeładowaniu) szkody nie były kładzione, a kratery
  poziomu 3 nie spłaszczone, aż do restartu widoku. Przyczyna: Foundry rysuje scenę (`canvasReady`) PRZED `ready`, a moinen-maps
  wystawia `api.destruction.depthLink` dopiero w `ready`, więc `mmLink()` przy pierwszym starcie widoku = null. Poprawka:
  `main.mjs startDrape(v)` (wołane w `start` i z hooka `ready` przez `setTimeout 0`; widok już żywy dostaje `wentLive()`).
  Test: `dev/test-ready-drape.mjs` (prawdziwy main.mjs na atrapach Foundry; bez poprawki pada).
- [Z, lane 8, The Warehouse z głębią DP2, kafel-wycinek + kafel uniesiony] po poprawce gracz = MG: hash głębi i mapy spadków
  bajt w bajt (stan wyjściowy, po bombie na zbiorniku: łata na żywo u MG = spłaszczenie przy wczytaniu u gracza, po cofnięciu =
  stan wyjściowy), te same uniformy (wychylenie, limit, światło), te same filtry kafli i wysokość kafla uniesionego, drape `objs`.
  Gracz: „Wyłącz u mnie paralaksę” = samo światło bez przeładowania; „Wyłącz u mnie światło” = restart do samej paralaksy.
  Brak błędów konsoli modułu u gracza. Film: `dev/videos/player/gm-vs-player.webm` + `_strip.jpg`.
- Nie sprawdzone: gracz połączony W TRAKCIE wybuchu / cofnięcia MG (limit dwóch instancji: serwer + jedna karta; gracz
  sprawdzony jako dołączający później + lokalny replay wejścia), mgła / wizja tokenów gracza (wizja wyłączona na czas testu).

## Decyzja właściciela 2026-11-29: poziom 2 spłaszcza, poziom 3 to dół

„Niech 2 stopień zniszczeń spłaszcza a trzeci pogłębia bardziej niż zero. Mamy chyba -0.3 możliwe?” Poziom 2 (rozbite) typów wybuch / zawalenie / zalanie spłaszcza do gruntu; poziom 3 (krater) schodzi poniżej gruntu (dolna granica −0,3, jak pędzel, P9 w `depth-paint.md`). Robi to agent fazy 2 malowania (wieża głębi). Zastępuje decyzję 1 (tylko poziom 3 spłaszcza).

### Zbudowane (agent fazy 2 malowania, 2026-11-29)

- **Rodzaje w masce dziur** (`drape-core.mjs`, `HOLE`): 0 brak, 1 PŁASKO (poziom 2 wybuchu / zawalenia / zalania: grunt), 2 WYBUCH, 3 ZAWALENIE, 4 ZALANIE (poziom 3: dół). Głębokość pod gruntem `PIT_DEPTH`: wybuch **0,30** (pełne −0,3, P9), zawalenie **0,20**, zalanie **0,12** (woda zostawia płytszą nieckę).
- **Profil**: miękka krawędź, najgłębiej w środku. Dla każdego teksla dołu odległość do najbliższego teksla spoza dołu (chamfer 3-4, ucięta na `rim`), wysokość = `min(baza, max(0, grunt − głębokość · smoothstep(odl / rim)))`. `rim` = 0,75 kratki w tekselach, 2–32 (`rimTexels`). Dół nigdy nie podnosi terenu (min z bazą), więc malowany wcześniej niższy teren zostaje niższy.
- **Za edycją malowania** (§3.1 `depth-paint.md`): krater liczony od bajtów bazy po edycjach (wieża: G + E → q → kratery). Cofnięcie krateru oddaje edytowaną wysokość (sprawdzone na żywo: dach malowany na 133 → krater 0 → cofnięcie 133).
- **Deterministycznie w kawałkach**: łatka powiększa prostokąt zapisu o `rim` + zasięg spadków, a odczytu o zasięg + `rim`; łatanie w kawałkach = jedna łatka (test w `dev/test-drape.mjs`). Głębszy rodzaj w tym samym miejscu to „dodanie” (czeka na swoje wejście), płytszy — zdjęcie od razu.
- **Zakres**: dół obniża `hMin` (`pitLow`, trzymane do następnego ładowania, respektowane przez kurczenie zakresu po malowaniu i koniec gorącej podmiany). Shader to marsz po polu wysokości od hMax do hMin, więc doły rysują się, gdy hMin do nich sięga.
- **Kafelki**: siatka bloków ma teraz max i min; „płasko pod kafelkiem” odpada także, gdy w bloku jest coś poniżej gruntu, więc kafelek nad dołem się pochyla.
- **Tokeny**: token stojący na gruncie wpada w dół razem z terenem (`tokenHeight(mapH, elevH, ground)`); latający (elewacja nad gruntem) bierze max(mapa, elewacja). Na żywo przesunięcie w dole odwraca kierunek (+7,9 / +3,9 px).
- **Wyścig poprawiony**: zapis bazy (pędzel, gorąca podmiana) w trakcie łatki w locie zleca ponowną łatkę tego prostokąta (`drape.inFlight()`), bo wynik łatki ze starej bazy nadpisuje cały swój prostokąt.
- **Koszt**: łatka tylko przy zmianie maski (worker): 58 ms dla prostokąta 380×764, 9,7 ms dla małego; wysyłka na GPU w kolejnych klatkach.

### Na żywo (lane 8, scena warehouse-interior, grunt 0,2235) [Z]

- Poziom 2 → bajt 57 (= grunt). Poziom 3 wybuch → 0: grunt jest niższy niż 0,3, więc dno jest ucięte na 0 (prawdziwa głębokość = grunt). hMin spada do 0.
- Gracz po przeładowaniu: te same bajty co MG; łatka na żywo = świeże ładowanie bajt w bajt.
- Pochylenie: dół czyta się jak dziura ze ścianami (podgląd szary i rampa pokazują misę).
- **Shader / światło**: problemu funkcjonalnego nie ma. Uwagi: na scenach z gruntem < 0,3 dno jest płaskie na 0 (płytszy dół niż zamówiony), a ściany dołu mają zwykłe rozciągnięcie tekstury pola wysokości przy dużym pochyleniu.
- Niesprawdzone: gracz połączony w trakcie wybuchu (limit instancji), sceny z wysokim gruntem (pełne −0,3 widoczne bez ucięcia).

## Właściciel 2026-12-03: faktura zniszczeń + gruz podnosi głębię

„Faktura do zniszczeń, ich krawędzi i odłamków” oraz „albo żeby te odłamki podnosiły głębię też”. Relief (sam światło) opisany w
`surface-detail.md` (wariant `"self"`, wyciszenie faktury ukrytej mapy pod dziurami). Tu: wysokość gruzu.

- **Rodzaje** (`drape-core.mjs`): nowy `HOLE.PLATE` (7): bit płyty z `shape()` moinen-maps nad dziurą (był PŁASKO). Gruz
  (`isRubble`) = PLATE, LIP (podniesiona płyta w dziurze), RIDGE (płyta na całym gruncie).
- **Kopce**: udział gruzu wokół teksla (`rubbleShare`: rozmyty wskaźnik gruzu, promień `rubbleTexels` = 0,12 pola, 1-32 tekseli)
  podnosi gruz o `RUBBLE_RISE` 0,07 jednostki × min(1, udział / `RUBBLE_FULL` 0,6) ponad grunt (+ `LIP_RISE` dla LIP/RIDGE), do
  góry głębi. Gęsty gruz rośnie w kopiec, pojedyncza płyta prawie płasko. Nic poniżej gruntu nie jest podnoszone (dół zostaje
  dołem, malowany kanał też), RIDGE bierze max z bazą.
- **Deterministycznie**: prostokąty łatki rosną o zasięg rozmycia gruzu; łatanie w kawałkach = jedna łatka (q, g i bajty faktury),
  cofnięcie przywraca bajty bazy (test „rubble heaps” w `dev/test-drape.mjs`). Ładowanie (`depth-io flattenAll`) robi to samo w
  workerze.
- **Na żywo** [Z] (lane 8, ZZ-mpx-debris = ulica + lądowanie): kopiec gruzu przy kraterze +0,1 jednostki ponad grunt, w
  przechyleniu do ~5 px wychylenia na brzegu ekranu przy maks. limicie; kopiec przesuwa się z paralaksą razem z rysunkiem gruzu.
  Klip: `dev/shots/damage-relief/zz-lean-*.webm` / `sbs-lean.webm`.
- **Koszt**: tylko w łatce workera (te same zadania, większy prostokąt o zasięg rozmycia); GPU na klatkę bez zmian. Dodatkowa
  kopia CPU bajtów faktury (`pristine.dt`, ~2 B na teksel, np. 16 MB przy 4096²) na scenach z dziurami i włączoną fakturą.
