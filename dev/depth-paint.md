# Moinen's Map Parallax: podgląd i ręczne malowanie mapy głębi (projekt, 2026-11-29)

Prośba właściciela: „Dodajmy też podgląd mapy głębi razem z rysowaniem mapy głębi ręcznie. To skomplikowany temat.”
Decyzja właściciela (2026-11-29): **„Bezpośrednio na mapie”**. Podgląd i pędzel działają na mapie sceny na planszy, a nie
w osobnym oknie czy edytorze. Panele narzędzi mogą być małymi nakładkami albo dokiem, ale pędzel maluje po samej mapie.

To tylko projekt, bez kodu. Oznaczenia jak w `proposal.md`: **[K]** to fakt odczytany z kodu (podaję plik), **[W]** to
moja interpretacja albo szacunek, **[Z]** to wartość zmierzona wcześniej (podaję dokument). Nic tu nie jest jeszcze zmierzone
dla samego malowania.

## 0. W skrócie

- **Po co:** mapy z MoGe-3 / Depth Anything / Depth Pro są miejscami złe, np. wysoki budynek na ulicy wychodzi nisko,
  kontenery wychodzą wyżej niż dachy hal, ściany leżą na poziomie podłogi (`proposal.md` §5.4 [Z]). MG ma szybko poprawić takie
  miejsce i od razu widzieć, jak reagują paralaksa, światło, kafle i tokeny.
- **Gdzie:** własna warstwa planszy „Głębia” w kontrolkach sceny (tylko MG). Pędzel, kształty i podgląd działają na mapie.
  Opcje są w małym pasku-nakładce nad planszą. Do warstwy prowadzi też przycisk „Edytuj głębię na mapie” w zakładce
  „Paralaksa”.
- **Dane:** poprawki to **osobna warstwa edycji** w 16 bitach, nałożona na wygenerowaną głębię po czyszczeniu i przed
  spłaszczaniem kraterów moinen-maps. Leży w pliku PNG w folderze świata, a flaga sceny trzyma tylko ścieżkę i rewizję.
  Wygenerowany plik zostaje nietknięty. „Wypal do pliku” to osobna akcja na później.
- **Na żywo:** pociągnięcie zmienia tylko prostokąt pod pędzlem. Na wątku głównym liczy wysokości w budżecie tekseli na
  klatkę i wysyła je `texSubImage2D` (to istniejące `uploadRect` [K `filter.mjs`]). Mapę spadków dla światła liczy worker,
  najwyżej ~10–15 razy na sekundę i raz na końcu pociągnięcia (wzorzec łat zniszczeń [K `drape.mjs`]). Cel: **≤ 1,5 ms
  dodatkowo na klatkę z 6,06 ms** (165 Hz) podczas malowania i 0 ms, gdy narzędzie jest zamknięte.
- **Gracze:** domyślnie widzą poprawki po zapisie. Zapis jest automatyczny (kilka sekund po ostatnim pociągnięciu i przy
  zamknięciu narzędzia) albo ręczny. U graczy działa wtedy „gorąca podmiana”, czyli łata tylko zmienionych prostokątów, bez
  wygaszania efektu. Malowanie widoczne dla graczy na żywo to opcja z fazy 4.
- **MVP:** podgląd (szarość, rampa barw, warstwice, pas gruntu, różnica od wygenerowanej, suwak przenikania) plus pędzel
  (podnieś/opuść, ustaw wysokość z pipetą, wyrównaj, wygładź, gumka „do wygenerowanej”), rozmiar/siła/miękkość, cofnij/ponów,
  zapis warstwy i jej podmiana u graczy. Kształty (prostokąt/wielokąt na wysokości, czyli dachy), gradient (rampy), blokada
  wielu MG, wersje i wypalanie przychodzą w fazie 3.

## 1. Co już jest (czytane z kodu)

- Głębia na GPU to **R8**, czyli 8 bitów, liniowa, bez mipmap. Wysyłana jest paskami (`stripResource`, `uploadStep`), a
  zmiana prostokąta to `uploadRect` (WebGL2: `UNPACK_ROW_LENGTH` + `SKIP_PIXELS`, jedno `texSubImage2D`) [K `filter.mjs`].
- Światło ma drugą teksturę **RG8 spadków** (`slopeMap`: rozmycie `blur3` σ = `slopeSigma`, różnice centralne, kompresja
  sqrt) [K `light.mjs`]. Zasięg zmiany wysokości w spadkach to `slopeReach(σ) = 3·r + 2` teksele [K `drape-core.mjs`].
- Worker (`depth-worker.mjs`) wykonuje zadania `load` (dekodowanie, wyrównanie, `prepareHeights`, czyli czyszczenie, spadki,
  `blockMax`), `align` i `patch` [K]. Dekodowanie idzie przez canvas 2D (`getImageData`), więc **czyta tylko 8 bitów kanału
  R**. PNG16 i png-rg16 z ai-gen tracą przy tym młodszy bajt, a skalowanie z wygładzaniem miesza bajty [K `depth-io.mjs`,
  `depth-prep.mjs`].
- `prepareHeights`: grunt (dominanta albo flaga), `flattenFloor` (dopasowana lokalna podłoga, nic poniżej gruntu),
  `snapFloor` (pas 0,03–0,10 nad gruntem ściągany na grunt), zamknięcie szare, mediana 3×3, kwantyzacja do 8 bitów, `hMin` /
  `hMax` [K]. Shader marszuje tylko po `[hMin, hMax]`, więc **podniesienie czegoś ponad `hMax` wymaga nowego uniformu**,
  inaczej szczyt zostanie ucięty [K `filter.mjs` `lean()`].
- Zniszczenia: `drape.mjs` trzyma kopię **nietkniętych** bajtów (`pristine`) i z niej liczy łaty kraterów
  (`h = min(h, grunt)`, spadki liniowo: `slope(blur(S + D)) = slope(blur S) + slope(blur D)`). Kopia nietkniętych bajtów to
  ta sama rola, którą musi dostać „wygenerowana + poprawki”, inaczej cofnięcie krateru przywróci stan sprzed malowania
  [K `drape.mjs`, `drape-core.mjs`].
- Kafle podniesione trzymają `tileH` z `raisedHeight(q, …)` w pamięci podręcznej pod kluczem prostokąta. Drape po łacie
  czyści `e.key` [K `main.mjs`, `drape.mjs`]. Tokeny trzymają `mapH` z `footHeight(q, …)` pod kluczem `footKey`, czyli
  pozycji, i **nie wiedzą o zmianie głębi** [K `main.mjs` `syncTokens`]. `blockMax` (pomijanie kafli na płaskim) ma
  `updateBlocks(rect)` [K `drape-core.mjs`].
- Zakładka „Paralaksa” ma podgląd na żywo: niezapisane wartości działają tylko u tego klienta (`setPreview`), a grunt, plik i
  czyszczenie przeładowują głębię 350 ms po ostatniej zmianie [K `main.mjs`, `light.md`].
- Jednostka wysokości: 1 jednostka głębi = `RELIEF_SQUARES` = 2,2 kratki. Elewacja tokenu przechodzi na wysokość przez
  `elevHeight` [K `light.mjs`, `tokens.mjs`]. Pozwala to pokazać MG wysokość w metrach/stopach sceny, spójnie z elewacją
  tokenów.
- moinen-maps: edytor zniszczeń to dobry wzór pędzla. Ma kursor-pierścień (`PIXI.Graphics`, grubość linii / zoom),
  półprzezroczystą nakładkę maski podczas pracy, `[` `]` do rozmiaru, Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y tylko przy aktywnym
  narzędziu (nasłuch `keydown` w fazie capture), Escape anuluje pociągnięcie, a zapis idzie chwilę po ostatnim pociągnięciu
  [K `moinen-maps/scripts/destruction/editor.mjs`]. Jego dok i pasek (`workspace/registry.mjs` `registerSection`) **nie są
  publicznym API** (brak w `api`), więc nie możemy się tam wpiąć bez zmiany w moinen-maps [K].
- ai-gen zapisuje głębię jako `png16` / `png-rg16` / `gray8` z plikiem `_depth.json` obok i rewizją w nazwie. Ma też własny
  minimalny zapis PNG, 16-bitowy szary i RG16 [K `moinens-ai-gen/scripts/depth/post.mjs`, `depth-index.mjs`].

## 2. Co MG widzi i robi

### 2.1 Wejście

- **Kontrolki sceny → „Głębia (paralaksa)”** (ikona `fa-mountain-sun`, tylko MG): nowa warstwa planszy `mmpxDepth`
  (`InteractionLayer` zarejestrowana w `CONFIG.Canvas.layers`, grupa interfejsu) z własnymi narzędziami w
  `getSceneControlButtons`. Gdy warstwa jest aktywna, kliknięcia na mapie trafiają do niej, a tokeny i ściany się nie
  zaznaczają. Tak samo działa każda warstwa Foundry. [W]
- **Zakładka „Paralaksa”** dostaje sekcję „Podgląd i poprawki” z przyciskiem „Edytuj głębię na mapie”. Przycisk zamyka okno
  (bez zapisu niezapisanych pól? patrz pytanie P7) i aktywuje warstwę. Do tego wybór „Podgląd głębi” (wył. / szarość / …) z
  podglądem na żywo, jak reszta zakładki.
- Jeśli scena nie ma jeszcze głębi, warstwa pokazuje komunikat „Brak mapy głębi: wygeneruj w AI Gen albo zacznij od płaskiej”.
  „Zacznij od płaskiej” tworzy warstwę edycji nad płaską mapą (grunt = 0,1), więc MG może zbudować relief od zera ręcznie,
  kształtami. [W, pytanie P5]

### 2.2 Pasek-nakładka (zamiast osobnego okna)

Cienki pasek u góry planszy (jedna bezramkowa `ApplicationV2` w `#interface`, styl jak pasek moinen-maps), widoczny tylko przy
aktywnej warstwie:

`[narzędzia] | rozmiar ◯ siła ◯ miękkość ◯ wysokość [__ m] 💧 | podgląd [tryb ▾] przenikanie ◯ | ↶ ↷ | 💾 stan`

- **Narzędzia** (MVP pogrubione):
  - **Podnieś / Opuść** (jedno narzędzie, Shift odwraca): dodaje lub odejmuje wysokość z siłą × miękki profil pędzla,
    narastająco w czasie trzymania (jak aerograf, z krokiem co ~16 ms, niezależnie od FPS).
  - **Ustaw wysokość**: ciągnie teksele do wysokości docelowej (siła = jak szybko). Docelową wysokość wpisuje się w polu
    (jednostki sceny, np. „12 m”, albo „% zakresu”) albo bierze **pipetą**.
  - **Pipeta**: klik bierze wysokość spod kursora (medianę z małego koła, a nie jeden teksel). To też przytrzymany modyfikator
    w innych narzędziach (§2.4).
  - **Wyrównaj**: przy pierwszym kliknięciu pociągnięcia zapamiętuje wysokość (mediana pod pędzlem) i ciągnie do niej resztę
    pociągnięcia. To szybkie „zrób z tego płaski dach”.
  - **Wygładź**: rozmycie Gaussa o promieniu ~¼ pędzla, mieszane z siłą. Usuwa schodki i szum modeli.
  - **Gumka „do wygenerowanej”**: przywraca wygenerowaną głębię (po czyszczeniu) z siłą i miękkością, czyli zdejmuje poprawki.
  - Faza 3: **Prostokąt / Wielokąt na wysokości** (dach płaski; opcje: dwuspadowy i kopertowy z kalenicą wzdłuż dłuższego
    boku, wysokość okapu i kalenicy, miękkość krawędzi w px), **Gradient / Rampa** (dwa punkty z wysokościami, pas o
    szerokości pędzla, liniowo albo z wygładzeniem; schody, rampy, skarpy), **Zaznacz po kolorze mapy** (różdżka po
    obrazie mapy, ograniczona do pędzla: obrys dachu z kolorów, a potem „ustaw wysokość” w zaznaczeniu).
- **Rozmiar** w kratkach (0,1–20, `[` `]`), **siła** 0–1 (Shift+`[` `]`), **miękkość** 0–1 (twardy dysk do Gaussa).
  Wartości są per klient, jak `destrBrush` w moinen-maps.
- **Wysokość** pokazywana podwójnie: w jednostkach sceny (`(h − grunt) × 2,2 kratki × distance`, ta sama skala co elewacja
  tokenów) i jako % zakresu głębi. Pod kursorem stale widać tooltip „tu: 7,4 m (wygenerowane 2,1 m)”.
- **Podgląd** (§4): tryb i suwak przenikania. Skrót przełącza „mapa ↔ ostatni tryb”.
- **↶ ↷** cofnij / ponów (Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y tylko przy aktywnej warstwie). **💾** zapisz teraz. **Stan**:
  „zapisane”, „niezapisane (gracze widzą starą wersję)”, „zapisywanie…”.
- Menu „⋯”: „Wyczyść wszystkie poprawki tej mapy” (z potwierdzeniem; w historii wersji da się cofnąć), „Wersje…” (faza 3),
  „Wypal do pliku głębi…” (faza 3), „Pokaż graczom na żywo” (faza 4).

### 2.3 Kursor i pędzel na mapie odchylonej przez paralaksę

To najtrudniejsza część UX. Przy włączonej paralaksie wysoki dach jest narysowany przesunięty względem miejsca, w którym
leży na płaskiej mapie, a pędzel musi trafić w dach, który MG widzi.

- **Trafienie:** przy wciśnięciu pędzla liczę na CPU, jaką powierzchnię pokazuje piksel pod kursorem. Robi to ten sam
  ray-march co shader (`marchHeight` w `core.mjs` jest czysty [K]), po bajtach `q` i z uniformami tej klatki. Wynik to
  przesunięcie `d` do płaskiej pozycji. [W]
- **Kotwica pociągnięcia:** `d` z chwili wciśnięcia zostaje stałe przez całe pociągnięcie. Bez tego podnoszony dach
  „uciekałby” spod pędzla (wyższy = mocniej odchylony), a pędzel goniłby go w pętli. Po puszczeniu następne pociągnięcie
  bierze świeże `d`. [W]
- **Kursor:** pierścień rysowany tam, gdzie MG patrzy (ekran), oraz cienki „odcisk” w miejscu, które naprawdę jest malowane
  (płaska mapa), gdy oba się różnią o więcej niż 2 px.
- **„Płaska mapa na czas pracy”** (przełącznik + przytrzymany klawisz): odchylenie płynnie idzie do 0 (istniejąca rampa
  `rampParallax` [K], bez przeładowania), światło zostaje. Wtedy pędzel trafia dokładnie i wynik widać światłem i
  podglądem. Puszczenie przywraca odchylenie, więc MG od razu widzi efekt w paralaksie. Domyślnie **wyłączone** (właściciel
  chce widzieć reakcję na żywo); pytanie P2.
- Kamera nie rusza się sama, więc gdy MG nie przesuwa widoku, obraz przy malowaniu jest stabilny poza tym, co właśnie
  zmienia.

### 2.4 Klawisze (propozycja; wszystkie jako `game.keybindings`, do zmiany przez użytkownika)

Zasada właściciela: żadnych konfliktów z rdzeniem Foundry ani między modułami (przeszłe kłopoty: Spacja / pauza). Dlatego:
bez cyfr (pasek makr 1–0), bez WASD i strzałek (przesuwanie), bez Spacji, Tab, Delete, Escape poza anulowaniem własnego
pociągnięcia, bez Alt (podświetlanie obiektów). Klawisze działają **tylko przy aktywnej warstwie i kursorze nad planszą**,
poza polami tekstowymi.

| klawisz | działanie |
|---|---|
| `[` / `]` | rozmiar pędzla (jak w moinen-maps) |
| Shift + `[` / `]` | siła |
| Shift (trzymany) | odwrotność narzędzia: opuść zamiast podnieś |
| `I` (trzymany) + klik | pipeta w dowolnym narzędziu |
| `F` (trzymany) | płaska mapa na czas trzymania |
| `V` | podgląd: mapa ↔ ostatni tryb |
| Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y | cofnij / ponów (capture, tylko na warstwie; poza nią działa cofanie Foundry) |
| Escape | przerwij bieżące pociągnięcie (zostaje cofnięte) |

Przy budowie test sprawdzi `game.keybindings.actions` pod kątem tych samych klawiszy w rdzeniu i w aktywnych modułach świata
(lekcja Tactics/Spacja). [W]

## 3. Model danych

### 3.1 Kolejność składania (jedna „wieża” głębi)

```
plik wygenerowany ──dekod, wyrównanie──► prepareHeights (grunt, czyszczenie)   = G  (wygenerowana, po czyszczeniu)
                                          + warstwa edycji E                     = B  (baza: to, co MG namalował)
                                          + kratery moinen-maps (min z gruntem)  = Q  (to, co idzie na GPU)
                                          → spadki (światło) z B∘kratery
```

- Edycje są **po czyszczeniu**. MG poprawia to, co widzi. Czyszczenie nie zjada namalowanych niskich rzeczy (`snapFloor`
  ściągnąłby krawężnik 0,03–0,10 nad gruntem, a `flattenFloor` dno dołu). [K/W]
- Kratery są **po edycjach**. Zawalony budynek, który MG wcześniej podniósł, i tak spada do gruntu, a cofnięcie krateru
  przywraca wysokość z edycją. Wymaga to małej zmiany w `drape.mjs`: zamiast własnej kopii `pristine` drape czyta bazę B z
  „wieży” (nowy `depth-stack.mjs`). Po edycji w prostokącie, w którym są dziury, wieża przelicza w nim łatę dziur. Kontrakt
  `depthLink v1` z moinen-maps **nie zmienia się** (czytamy tylko maskę). [W]
- Spłaszczenie gruntu (grunt z flagi lub dominanty) nadal ustala `uGround`. Edycje nie zmieniają gruntu. Zmiana gruntu w
  zakładce przelicza G, a edycje jadą razem z nim (§3.2).

### 3.2 Warstwa edycji E

- **Siatka:** w przestrzeni mapy (po wyrównaniu), w **rozmiarze kanonicznym** = `depthSize(mapW, mapH, "full")`, czyli 1/2
  boku, max 4096 [K `core.mjs`]. Klient z jakością „lekka” zmniejsza E w workerze (pudełkowo) do swojego rozmiaru. Edycje
  nie zależą więc od jakości klienta ani od pliku wygenerowanego: nowy przebieg modelu albo nowe wyrównanie nie przesuwają
  ich po mapie. [W]
- **Na teksel jedna z dwóch postaci** (jedna wartość 16-bitowa + waga 8-bitowa):
  - **przesunięcie** (`W = 0`): `B = G + D`, gdzie D to liczba ze znakiem w jednostkach głębi z krokiem 1/16384. Robią je
    podnieś/opuść i wygładź na nietkniętym terenie.
  - **wysokość docelowa** (`W > 0`): `B = lerp(G, T, W/255)`, gdzie T to wysokość **nad gruntem**, więc po zmianie gruntu dach
    zostaje dachem. Robią je ustaw wysokość, wyrównaj, kształty i gradient. Miękka krawędź to ułamkowe W.
  - Podnieś/opuść na tekselu „docelowym” zmienia T. Gumka zmniejsza W (albo |D|) do 0.
  - Dlaczego nie samo przesunięcie: po ponownym wygenerowaniu mapy „dach na 12 m” zapisany jako różnica dałby śmieci. Dach
    zapisany jako cel zostaje poprawny. Dlaczego nie sam cel: „podnieś trochę tę skarpę” musi iść za kształtem z modelu.
- **Rzadko:** E żyje w kafelkach 64×64 tworzonych przy pierwszym dotknięciu. Zwykle poprawia się kilka procent mapy, więc
  pamięć, cofanie i zapis rosną z namalowanym obszarem, a nie z mapą.
- **Precyzja:** E i B w 16 bitach (Uint16 / Int16), bo wielokrotne wygładzanie i małe kroki pędzla w 8 bitach dawałyby tarasy.
  Na GPU **zostaje R8**: krok 1/255 wysokości to przy limicie 6 % ekranu ~0,25 px odchylenia w 1080p, czyli niewidoczny [W].
  Spadki dla światła liczymy z 16-bitowego B, więc ani światło, ani rampy nie pokazują schodków (8-bitowe spadki z tarasów
  byłyby widoczne w świetle). [W]
- Opcjonalnie (faza 4): czytać `png16` / `png-rg16` z ai-gen w pełnych 16 bitach (własne dekodowanie zamiast canvas 2D), żeby
  także G nie miało tarasów na długich rampach z modelu.

### 3.3 Plik, flaga, wersje

- **Plik warstwy:** `worlds/<świat>/moinens-map-parallax/edits/<sceneId>-<mapKey>.<rev>.png`, PNG RGBA8 w rozmiarze
  kanonicznym: R = starszy, G = młodszy bajt wartości (D z przesunięciem 32768 albo T), B = W, A = 255 zawsze (żadnego
  premnożenia; dekodowanie 1:1 przez `createImageBitmap` z `premultiplyAlpha: "none"` bez skalowania, więc bajty są
  dokładne). Pusta mapa kompresuje się do kilku–kilkudziesięciu kB. Zapis koduje worker (PNG writer jak w ai-gen `post.mjs`),
  a wysyła `FilePicker.implementation.upload(…, { notify: false })`. PNG jest na liście dozwolonych rozszerzeń; własny `.bin`
  mógłby nie być. [W, do sprawdzenia przy budowie]
- **Flaga sceny** (per mapa, jak wpisy `auto` [K `core.mjs` `mapKey`], bo poziomy i podmienione tła mają osobne mapy):
  `flags.moinens-map-parallax.edits.<mapKey> = { path, rev, w, h, v: 1, gen: { path, rev }, by, at, history: [ {path, rev, at, by} ×≤5 ] }`.
  `gen` zapamiętuje, nad którą wygenerowaną głębią malowano. Gdy jest inna, MG dostaje pasek „Mapa głębi została
  wygenerowana na nowo; poprawki docelowe pasują, przesunięcia mogą nie pasować” z opcjami „Zostaw” / „Usuń przesunięcia” /
  „Usuń wszystko”.
- **Wersje:** każdy zapis to nowy plik z nową rewizją, więc gracze nigdy nie czytają pliku w połowie zapisu, a pamięć
  podręczna przeglądarki nie podaje starego. Flaga trzyma 5 ostatnich, starsze pliki MG usuwa przy zapisie (tylko nasz
  folder). „Wersje…” pozwala wrócić do jednej z nich. [W]
- **Wypalenie (faza 3):** B zapisany jako 16-bitowy PNG obok mapy (`<mapa>.mmpx-<rev>_depth.png` + mały sidecar), wpisany
  jako `depth` sceny. Ponieważ B jest już po czyszczeniu, wypalenie ustawia `clean = false` i dokładny `ground`; inaczej
  czyszczenie przeszłoby po nim drugi raz i zjadło niskie poprawki. Warstwa edycji zaczyna się wtedy od zera. [W]

### 3.4 Cofanie / ponawianie

- Na pociągnięcie: kopie kafelków E (64×64) sprzed zmiany, kopiowane przy pierwszym dotknięciu w tym pociągnięciu
  (copy-on-write). Cofnięcie przywraca kafelki i przelicza ich prostokąt jak zwykłe pociągnięcie.
- Limit 100 kroków albo 64 MB (wcześniejszy z nich). Historia żyje w pamięci, per klient MG, i znika po przeładowaniu
  strony; wersje plików z §3.3 są „cofaniem” między sesjami. Escape w trakcie = cofnij bieżące.
- Ctrl+Z działa tylko przy aktywnej warstwie (jak w moinen-maps), więc nie koliduje z cofaniem Foundry.

### 3.5 Kto widzi co i kiedy

| kto | podgląd głębi | malowanie | poprawki |
|---|---|---|---|
| MG malujący | tak (per klient) | tak | od razu, każda klatka |
| inny MG | tak, własny | nie, gdy ktoś trzyma blokadę (faza 3; MVP: ostrzeżenie) | po zapisie |
| gracze | nie | nie | po zapisie (gorąca podmiana); faza 4: na żywo |

- **Zapis:** automatyczny 5 s po ostatnim pociągnięciu, przy zamknięciu warstwy, przy zmianie sceny i ręcznie (💾).
  Przełącznik „Zapisuj automatycznie” wyłączony = MG maluje „po cichu” i publikuje ręcznie (pytanie P3).
- **Gorąca podmiana u graczy** (i u innych MG): `updateScene` z nową rewizją `edits` **nie** robi dziś `refresh()` (to
  zgasiłoby efekt i włączyło go z wygaszeniem). Zamiast tego worker dostaje zadanie `reedit`: wczytuje nowy plik E, składa B,
  porównuje z obecnym `q` / `g` i zwraca listę zmienionych prostokątów (scalanych do ≤ 16). Wątek główny wysyła je przez
  `uploadRect` w paskach ≤ 256 kB na klatkę z zapasem. Gracz potrzebuje do tego G w workerze; worker trzyma G (Uint16) po
  wczytaniu sceny, tylko gdy scena ma flagę `edits` (pamięć: 2160×3840 → 16,6 MB). [W]
- **Wielu MG (faza 3):** miękka blokada w fladze `editLock = { user, at }`, odświeżana co 30 s. Drugi MG widzi „Maluje:
  <nazwa>” i może tylko oglądać, chyba że kliknie „Przejmij” (z potwierdzeniem; tamten dostaje komunikat i zapisuje swoje).
  W MVP jest tylko ostrzeżenie przy wejściu, gdy flaga `edits` zmieniła się w ostatnich 60 s od innego użytkownika.
- **Na żywo dla graczy (faza 4):** gniazdo modułu (`"socket": true`) rozsyła pociągnięcia jako operacje (narzędzie,
  parametry, punkty w współrzędnych sceny, ~100 B na 50 ms). Klienci odtwarzają je deterministycznie na swoim G, a zapis
  pliku i tak je potem zatwierdza. Koszt u gracza jest taki sam jak u MG (§5).

## 4. Podgląd głębi (bezpośrednio na mapie)

### 4.1 Tryby

| tryb | co pokazuje | po co |
|---|---|---|
| **Szarość** | grunt czarny, `hMax` biały (rozciągnięte do zakresu mapy) | ogólny obraz |
| **Rampa barw** | perceptualna (np. „turbo” albo „viridis”, do wyboru), grunt w kolorze tła rampy | małe różnice wysokości, kolejność dachów |
| **Warstwice** | linie co N m (jednostki sceny), co piąta grubsza; nad mapą lub nad szarością | czy dachy są płaskie, czy rampa jest równa |
| **Pas gruntu** | teksele równe gruntowi na zielono, poniżej na niebiesko, w pasie `snapFloor` (0,03–0,10) na żółto | skutek poziomu gruntu i czyszczenia; suwak gruntu w zakładce zmienia to na żywo |
| **Różnica** | czerwony = MG podniósł, niebieski = opuścił, intensywność = ile; obrys kafelków E | gdzie są poprawki, co zdejmie gumka |
| **Czyszczenie** | różnica „przed czyszczeniem − po” (faza 3; worker oddaje surowe wysokości tylko na żądanie) | czy czyszczenie czegoś nie zjada |
| **Cieniowanie** | szary relief z mapy spadków (światło z ustalonego kierunku, bez kursora) | widać kształt dachów bez koloru mapy |

- **Przenikanie** 0–100 %: mieszanie z mapą. 100 % = sama głębia zamiast mapy, 30–50 % = głębia nad mapą (domyślnie 60 %).
- **Kursor-sonda:** pod kursorem wysokość tekstem (§2.2), a w trybach barwnych mały pasek legendy w rogu (grunt … `hMax` w m).

### 4.2 Jak to jest rysowane

- **Osobny przebieg**, a nie nowy wariant głównego programu. Kolejny wariant `fragmentSource` to nowe linkowanie i nowe
  ryzyko w gorącej ścieżce; podgląd jest rzadki i tylko u MG. [W]
- Mesh nakładki = prostokąt mapy (`mapRect` [K]) z małym własnym shaderem: czyta `uDepth` (ta sama tekstura R8, bez kopii),
  przy cieniowaniu `uSlope`, a dla trybu różnicy małą teksturę E w R8. Tę ostatnią tworzymy tylko przy tym trybie: rzadkie
  kafelki, upload prostokątami. Warstwice: `fract(h / krok)` z `fwidth`, więc linie mają stałą grubość w px przy każdym
  zoomie.
- **Gdzie wisi:** nad tłem i kaflami podłogi, pod tokenami. Domyślnie płasko (w przestrzeni mapy, bez odchylenia), bo
  podgląd ma pokazać dokładnie teksele, w które trafia pędzel. Gdy paralaksa jest włączona, nakładka **dostaje filtr kafla
  w trybie pojemnika** (jak warstwa zniszczeń w `drape.mjs` [K]) i odchyla się razem z mapą, więc kolory leżą na dachach.
  Przełącznik „Podgląd płasko / z paralaksą”; domyślnie z paralaksą, gdy paralaksa jest włączona. [W]
- Koszt: jeden odczyt tekstury i kilka działań na piksel mapy na ekranie, plus (z paralaksą) jeden przebieg filtra kafla,
  który zmierzył się jako ~0,15 ms przy 1600×900 dla warstwy zniszczeń [Z `destruction.md`]. Szacunek ≤ 0,3 ms przy 1440p.
  Podgląd wyłączony = mesh usunięty, 0 ms. [W]
- Podgląd jest **per klient i niezapisywany**, jak reszta zakładki. W zakładce działa także bez warstwy (na przykład podczas
  przesuwania suwaka gruntu).

## 5. Jak malowanie aktualizuje GPU tanio

### 5.1 Przepływ jednej klatki podczas pociągnięcia

1. **pointermove** (wątek główny): punkty pociągnięcia → teksele (scena → `mapRect` → kanoniczna siatka × skala klienta),
   kotwica z §2.3. Punkty są gęstsze co ~¼ promienia (jak w moinen-maps). Nic tu nie jest liczone.
2. **prerender** (ten sam hak co kafle i tokeny [K `main.mjs` `onPre`]): stempluje zaległe „dabsy” do E i B **w budżecie
   tekseli na klatkę** (start 250 000 tekseli ≈ promień ~280 tekseli; [W] ~0,6–1 ms JS, do zmierzenia w fazie 0). Co nie
   zmieści się, przechodzi na następną klatkę. Brudny prostokąt rośnie.
3. Z B (16 bit) → `q` (8 bit) tylko w brudnym prostokącie, kratery (min z gruntem) w nim, `uploadRect(q)` jednym
   `texSubImage2D`. Pędzel 1 kratki przy głębi 1/2 i kratce 100 px to ~50×50 tekseli = 2,5 kB, czyli pomijalne.
4. `hMin` / `hMax`: histogram 256 przedziałów `q` utrzymywany przyrostowo (odejmij stare bajty prostokąta, dodaj nowe).
   Zmiana zakresu = 2 uniformy w filtrze tła i we wszystkich filtrach kafli i drape. **Bez tego podniesienie ponad
   dotychczasowy szczyt byłoby ucięte w shaderze.** Zakres rośnie od razu, a kurczy się dopiero na końcu pociągnięcia (bez
   migotania liczby kroków).
5. `updateBlocks(rect)` [K]. Kafle przecinające prostokąt: `e.key = ""` (podniesione przeliczą `tileH`). Tokeny przecinające
   prostokąt: wyzerować klucz `footKey`, czyli nowa zmienna `depthRev` w kluczu. To potrzebna drobna zmiana w `syncTokens`,
   bo dziś token stojący w miejscu nie zauważy zmiany pod sobą [K]. Token zmienia wysokość z wygładzeniem `easeHeight`
   (70 ms [K]), więc nie skacze.
6. **Spadki (tylko gdy światło jest włączone):** brudny prostokąt + `slopeReach` jedzie do workera jako zadanie `slope` z
   wyciętym B (Uint16 → float w workerze, `blur3`, różnice centralne, `encodeSlope`). Najwyżej **1 zadanie w locie**;
   następne zbiera się do sumy prostokątów, więc wychodzi ~10–15 Hz przy ciągłym malowaniu, a ostatnie na koniec
   pociągnięcia. Wynik → `writeRect` + `uploadRect(g)`. Światło spóźnia się więc o 1–3 klatki za wysokością; przy 165 Hz to
   oka nie razi [W]. Jeśli jednak razi, w trakcie pociągnięcia można liczyć przybliżone spadki od razu na wątku głównym
   (różnice centralne bez rozmycia, tylko pod pędzlem), a dokładne z workera je nadpiszą.
7. Duże operacje (wielokąt 1000×1000 tekseli, wygładzenie dużym pędzlem, „wyczyść wszystko”, cofnięcie dużego kroku) idą w
   całości do workera. Wynik wraca prostokątem, a upload idzie paskami ≤ 256 kB na klatkę (wzorzec `uploadStep` [K]).

### 5.2 Kto trzyma dane (u MG podczas malowania)

- Wątek główny: E (rzadkie kafelki), B (Uint16, pełne), `q` (już jest, `base.resource.data`), `g` (już jest). G trzyma
  worker; wątek główny potrzebuje go tylko w prostokącie pędzla i dostaje go w kafelkach na żądanie przy pierwszym dotknięciu
  obszaru. Inaczej trzeba by trzymać dwie pełne kopie po 16–33 MB. [W]
- Wejście w warstwę: worker oddaje B (Uint16) raz, w tle (~16,6 MB przy 2160×3840, transfer bez kopii). Do tego czasu pasek
  pokazuje „przygotowuję…” i pędzel czeka (dziesiątki do kilkuset ms [W]).
- `SharedArrayBuffer` nie wchodzi w grę: Foundry nie jest cross-origin isolated. Stąd transfery prostokątów, jak przy łatach
  zniszczeń. [W]

### 5.3 Budżet 6,06 ms na klatkę (165 Hz)

Dziś cała klatka na ZZ-ultra i The Warehouse to ~2,4 ms med / ~4 ms p95 z paralaksą, światłem i drape [Z `destruction.md`];
paralaksa + światło ≤ 0,45 ms p95 [Z `light.md`]. Malowanie dokłada:

| pozycja | cel | uwagi |
|---|---|---|
| stemplowanie dabsów (JS) | ≤ 1,0 ms | budżet tekseli na klatkę, reszta w następnej |
| B → q, kratery, histogram, bloki | ≤ 0,2 ms | tylko brudny prostokąt |
| `texSubImage2D` q (+ g) | ≤ 0,2 ms | ≤ 256 kB na klatkę |
| kafle, tokeny (klucze) | ≤ 0,05 ms | tylko przecinające |
| kursor + pasek | ≤ 0,05 ms | `Graphics`, przerysowany tylko przy ruchu |
| podgląd (GPU) | ≤ 0,3 ms | tylko gdy włączony |
| **razem** | **≤ 1,5–1,8 ms** | ~25–30 % budżetu, poza tym, co już jest |

- Spadki, kodowanie PNG, gorąca podmiana i duże operacje są w workerze, więc 0 ms na wątku głównym poza wpisem i
  uploadem.
- Strażnik: jeśli poprzednia klatka przekroczyła 6 ms, budżet tekseli spada o połowę (min 30 000) i odbija o 25 % na klatkę
  z zapasem (jak `ROOM_MS` przy uploadzie [K]). Malowanie zwalnia, ale nie zacina.
- Narzędzie zamknięte: 0 ms. Moduł nie ładuje kodu malowania (`import()` dopiero przy aktywacji warstwy, jak `drape.mjs`).
  Gracze bez flagi `edits` nie płacą nic. Gracze z flagą płacą jednorazowo przy wczytaniu sceny: złożenie E w workerze,
  przed uploadem, zero kosztu na klatkę.

## 6. Współpraca z resztą

- **Paralaksa tła:** czyta tę samą teksturę, więc zmienia się od pierwszej klatki po `uploadRect`. Jedyny nowy obowiązek to
  `uHMin` / `uHMax` (§5.1 p. 4).
- **Światło:** po zadaniu `slope` (§5.1 p. 6). Bez światła worker nie dostaje zadań spadków.
- **Kafle:** zwykłe (przyklejone do mapy) od razu, bo czytają `uDepth`. Podniesione: nowy `tileH` po wyzerowaniu klucza.
  Pomijanie „na płaskim” (`flatUnder`): `updateBlocks`. Kafel nad świeżo podniesionym terenem dostaje filtr w następnym
  `syncTiles`.
- **Tokeny:** nowa wysokość pod stopą przez `depthRev` w kluczu (§5.1 p. 5), wygładzona `easeHeight`. Token, który stoi na
  budynku podniesionym przez MG, „wjeżdża” na dach w ~70 ms.
- **Zniszczenia moinen-maps:** wieża z §3.1. Krater na budynku, który MG podniósł, spłaszcza się do gruntu; jego cofnięcie
  przywraca wysokość MG. Malowanie w miejscu z kraterem zmienia B, ale `q` dalej pokazuje dziurę; podgląd „Różnica” pokazuje
  wtedy edycję przyciemnioną z napisem „pod kraterem”. `drape.mjs` traci własną kopię `pristine` na rzecz wieży.
  `depthLink v1` bez zmian.
- **Podgląd zakładki** (`setPreview`): zmiana gruntu, czyszczenia lub pliku przelicza G w workerze, a E nakłada się na nowo
  (bez utraty edycji i historii cofania). Gdy MG maluje, a w zakładce zmienia się plik głębi, pojawia się ostrzeżenie z §3.3.
- **Poziomy (v14 levels) / podmienione tło:** E jest per mapa (`mapKey`); zmiana poziomu = inna warstwa, a historia cofania
  jest osobna per mapa.
- **ai-gen:** bez zmian w MVP. Faza 4: przycisk „Wygeneruj ten obszar ponownie” (wycinek mapy → model → wstawiony do G w
  zaznaczeniu, wyrównany na krawędziach) przez publiczne API ai-gen, jeśli je wystawi. To osobna zmiana w ai-gen, za zgodą.
- **moinen-maps dok:** opcjonalnie w fazie 4, sekcja „Głębia” w jego pasku, jeśli moinen-maps wystawi `registerSection` w
  `api` (zmiana w moinen-maps, za zgodą; pytanie P6). Do tego czasu mamy własny pasek w tym samym stylu.

## 7. Fazy

Szacunki pracy agenta [W], z testami Node dla czystych części (jak `dev/test-*.mjs`) i weryfikacją na żywo na lane (zasada
właściciela: najwyżej 2 instancje Foundry naraz).

| faza | zakres | wysiłek |
|---|---|---|
| **0. Pomiary** | koszt JS stempla (promienie 0,5–20 kratek), `uploadRect` 1 kB–1 MB, zadanie `slope` dla prostokątów, zapis/odczyt PNG RGBA w Foundry (`upload`, `notify:false`, cache przeglądarki), dokładność bajtów po `createImageBitmap` | 0,5 dnia |
| **1. Podgląd (MVP-a)** | warstwa „Głębia” z samym podglądem: szarość, rampa, warstwice, pas gruntu, przenikanie, sonda pod kursorem, płasko / z paralaksą; wybór w zakładce z podglądem na żywo | 1,5–2 dni |
| **2. Malowanie (MVP-b)** | `depth-stack.mjs` (G/E/B/Q, rzadkie kafelki, 16 bit), pędzel: podnieś/opuść, ustaw wysokość + pipeta, wyrównaj, wygładź, gumka; rozmiar/siła/miękkość; kotwica pociągnięcia + „płaska mapa”; cofnij/ponów; zapis E (plik + flaga + autozapis); gorąca podmiana u graczy; `hMin`/`hMax`, spadki w workerze, kafle/tokeny/drape (wieża zamiast `pristine`); tryb podglądu „Różnica”; klawisze z testem konfliktów | 5–7 dni |
| **3. Kształty i porządek** | prostokąt / wielokąt na wysokości (płaski, dwuspadowy, kopertowy), gradient/rampa, blokada wielu MG, wersje (lista, powrót), „Wyczyść wszystko”, ostrzeżenie o nowej generacji, wypalenie do pliku, tryby „Czyszczenie” i „Cieniowanie” | 3–4 dni |
| **4. Dodatki** | malowanie na żywo dla graczy (socket), różdżka po kolorze mapy, 16-bitowy odczyt G z ai-gen, „wygeneruj obszar ponownie” (ai-gen), sekcja w doku moinen-maps | 4–6 dni, każda pozycja osobno |

MVP = fazy 0–2 (~7–10 dni pracy agenta). Już po fazie 1 MG widzi, gdzie mapa jest zła, i może to ocenić z właścicielem,
zanim powstanie pędzel.

## 8. Ryzyka

1. **Pędzel na odchylonej mapie** (§2.3): kotwica może dawać zaskoczenia przy długich pociągnięciach przez krawędzie
   budynków (początek na dachu, koniec na ulicy). Plan awaryjny: przy dużej różnicy wysokości pod kursorem kotwica się
   odświeża, albo domyślna „płaska mapa” (P2).
2. **Pamięć na dużych mapach:** B (Uint16) 16,6 MB + G w workerze 16,6 MB + kafelki cofania ≤ 64 MB, tylko u MG malującego.
   Gracze z edycjami trzymają G w workerze (16,6 MB). Słabsze PC: tryb „lekka” dzieli wszystko na 4.
3. **Opóźnienie światła** (spadki z workera) może być widoczne przy bardzo szybkim pędzlu (§5.1 p. 6 ma plan B).
4. **Rosnące `hMax`** = więcej kroków ray-marchu w całym kadrze; mapa z jedną namalowaną wieżą płaci za cały zakres. Koszt
   filtra był 0,14–0,51 ms [Z `phase1.md`], więc zapas jest, ale trzeba to zmierzyć z wysokim `hMax`.
5. **Pliki w świecie:** autozapis tworzy pliki; limit 5 wersji ich nie mnoży. Uprawnienia: zapis tylko MG (ma `FILES_UPLOAD`).
   Zablokowane lub zdalne źródła plików (S3) mogą zachowywać się inaczej, co trzeba sprawdzić.
6. **Gorąca podmiana a jednoczesne kratery:** zmiana E i dziury w tym samym prostokącie w tej samej chwili. Wieża musi być
   jedynym miejscem, które pisze `q` / `g`; drape i edytor wołają wieżę, nigdy wprost `writeRect` (dziś drape pisze sam [K]).
7. **Dekodowanie PNG E bez zniekształceń:** alfa 255 i brak skalowania są konieczne; inne przeglądarki lub zarządzanie barwą
   mogą ruszać bajty. Faza 0 to sprawdza; awaryjnie własny inflate w workerze, jak `decodePng` w ai-gen.
8. **Klawisze:** `I`, `F`, `V` mogą być zajęte przez inne moduły świata. Test konfliktów przy starcie warstwy i zmiana w
   ustawieniach skrótów.
9. **Czyszczenie przed edycją:** jeśli właściciel woli edycje przed czyszczeniem (P4), niskie poprawki będą zjadane, a zmiana
   gruntu przesunie je inaczej.

## 9. Pytania do właściciela

- **P1. Gracze widzą poprawki:** po zapisie (autozapis 5 s po pociągnięciu; **rekomenduję**) czy na żywo od pierwszego dnia
  (faza 4 przesunięta wcześniej, więcej pracy)?
- **P2. Pędzel na odchylonej mapie:** paralaksa zostaje podczas malowania z kotwicą pociągnięcia i klawiszem `F` do chwilowego
  spłaszczenia (**rekomenduję**) czy mapa automatycznie płaska, dopóki warstwa jest aktywna?
- **P3. Malowanie „po cichu”:** potrzebny przełącznik „Zapisuj automatycznie” (wyłączony = gracze widzą dopiero po 💾)?
  **Rekomenduję tak**, domyślnie włączony.
- **P4. Kolejność:** poprawki po czyszczeniu (**rekomenduję**: MG poprawia to, co widzi) czy przed?
- **P5. Głębia od zera:** czy warstwa ma działać na scenie bez wygenerowanej głębi (płaski start + kształty)? **Rekomenduję
  tak**, to mały koszt.
- **P6. Dom narzędzia:** własna warstwa w kontrolkach sceny z własnym paskiem (**rekomenduję na MVP**), a później opcjonalnie
  sekcja w doku moinen-maps (wymaga publicznego `registerSection` w moinen-maps)?
- **P7. Zakładka → warstwa:** przycisk „Edytuj głębię na mapie” ma zapisać niezapisane pola zakładki, czy je porzucić?
  **Rekomenduję zapisać** (jak „Zapisz zmiany”), żeby malowanie szło na tym, co MG widzi.
- **P8. Jednostki wysokości:** pokazywać w jednostkach sceny (m/ft, ta sama skala co elewacja tokenów: 1 jednostka głębi =
  2,2 kratki) i w %? Czy ta skala pasuje do Twoich map (budynek 4 piętra ≈ ile kratek)?
- **P9. Doły:** czy pędzel może schodzić **poniżej gruntu** (kanały, piwnice, kratery)? Shader to obsługuje, ale czyszczenie
  dziś nie robi dołów („no pits in phase 1” [K `depth-prep.mjs`]). **Rekomenduję tak**, z ograniczeniem do −0,3.
- **P10. Wersje:** 5 ostatnich zapisów na mapę wystarczy?
- **P11. Wypalanie:** potrzebne w ogóle, czy warstwa edycji na zawsze wystarczy? (Wypalenie przydaje się, gdy ta sama mapa
  idzie na wiele scen.)

## 10. Odpowiedzi właściciela (2026-11-29)

- **Powrót do wygenerowanej:** potwierdzone pytanie właściciela „czy możemy cofnąć do wygenerowanej”. Projekt to już daje:
  gumka „do wygenerowanej” (miejscowo), „Wyczyść wszystkie poprawki tej mapy” (całość) i wersje zapisów. Wygenerowany plik
  nigdy nie jest nadpisywany.
- **Własne kształty:** użytkownik może **wgrać własne kształty** (obraz w skali szarości jako stempel wysokości / kształt
  pędzla), obok wbudowanych prostokąta i wielokąta. [interpretacja orkiestratora: wgrywa MG; czy także gracze — do ustalenia
  przy fazie 3]
- **Zgoda na budowę MVP (fazy 0–2) padła 2026-11-29** („Tak”), z rekomendacjami z §9 (P1–P9). P10, P11 bez decyzji (dotyczą fazy 3).

## 11. Budowa: faza 0 i faza 1 (podgląd, „MVP-a”), 2026-11-29

### 11.1 Faza 0 — pomiary

Pełne liczby: `dev/depth-paint-phase0.md`. W skrócie [Z]:
- Stempel (prototyp, 16 bit): 3,2–4,6 ns/teksel + B → q ~1,3 ns; budżet 250 000 teksli = ~1,25 ms, więc start fazy 2 przy
  **200 000 teksli/klatkę**.
- Zadanie „spadki” (worker): 1 ms (1 kratka) … 12 ms (5) … 53 ms (10) … 216 ms (20 kratek). 10–15 Hz światła trzyma się do
  ~10 kratek; większe pędzle potrzebują planu B z §5.1 p. 6.
- `uploadRect`: ≤ 0,1 ms CPU i ≤ 0,3 ms do końca na GPU do 1 MB; limit 256 kB/klatkę można podnieść do 1 MB.
- PNG RGBA8 warstwy edycji: **bajty dokładne** po `createImageBitmap` (`premultiplyAlpha: "none"`,
  `colorSpaceConversion: "none"`), oba kodery; kodowanie 50–110 ms, dekodowanie 50–90 ms (do workera).
- **Klawisze z §2.4 kolidują z rdzeniem:** `[` `]` (sendToBack / bringToFront) i `F` (rulerWaypoint). Do zmiany w fazie 2.

### 11.2 Faza 1 — co zbudowano

- `scripts/depth-view-core.mjs` (czysta logika, testy Node): tryby, opcje podglądu (`cleanView`), jednostki wysokości
  (1 jednostka głębi = 2,2 kratki × odległość kratki), krok poziomic, rampy turbo / viridis (GLSL + bliźniaki JS), próbnik
  (mediana dysku r = 2, `hitSurface` z tym samym szukaniem promienia co shader), wykrywanie kolizji klawiszy.
- `scripts/depth-view.mjs` (ładowany leniwie): siatka podglądu w grupie głównej (sortLayer 550: nad mapą i kafelkami, pod
  rysunkami i żetonami), shader trybów szary / rampa / poziomice / pas gruntu, „pochylanie z paralaksą” przez istniejący filtr
  kafelków (tryb kontenera, program bez światła).
- `scripts/depth-layer.mjs`: warstwa „Głębia” (InteractionLayer, przycisk sterowania tylko dla MG), klawisz `V`, ustawienie
  klienta `depthView` (ukryte), widok „tylko głębia” dla scen z wyłączonym efektem.
- `scripts/depth-bar.mjs` (leniwie): pasek nad planszą (tryb, rampa, krok poziomic, krycie, pochylanie, legenda, stan) i
  dymek z wysokością pod kursorem.
- `styles/depth.css`, `module.json` (`styles`), zakładka sceny (`scene-config.mjs`): sekcja „Podgląd głębi i poprawki”
  (wybór podglądu, przycisk „Edytuj głębię na mapie”), `main.mjs` (podpięcie, `api.depthView`), 33 nowe klucze en + pl.
- Testy: `dev/test-depth-view.mjs` (11), `dev/test-lang.mjs` (3; m.in. klucz, który jest napisem i rodzicem innych kluczy —
  Foundry odrzuca wtedy cały plik), rozszerzony `dev/test-ready-drape.mjs`. Sprawdzenia w przeglądarce bez Foundry:
  `dev/check-preview-shader.mjs` (WebGL2) i `dev/check-preview-pixi.mjs` (prawdziwe PIXI 7.4.3, 11 sprawdzeń).

### 11.3 Decyzje tymczasowe (do potwierdzenia przez właściciela)

1. Pasek to zwykły DOM w `#interface`, nie okno AppV2 (nie zasłania mapy ramką; faza 2 dokłada narzędzia pędzla).
2. Podgląd leży w grupie głównej (sortLayer 550). **Skutek: oświetlenie i ciemność sceny barwią podgląd** (na lane 8 czerwone
   światło zabarwiło pas gruntu). Alternatywa: grupa interfejsu (bez światła, ale nad żetonami). Zostawione do decyzji.
3. Pochylanie podglądu używa programu kafelków bez światła; podgląd nie jest cieniowany.
4. Scena z efektem wyłączonym przełącznikami (świat / scena / klient / ograniczony ruch / siła 0): MG z podglądem ładuje samą
   głębię bez filtrów („tylko głębia”); po wyjściu z podglądu widok jest oddawany. Wideo i brak mapy — tylko komunikat.
5. Wejście na warstwę pokazuje ostatni tryb (domyślnie szary); `V` przełącza mapa ↔ ostatni tryb, tylko gdy kursor jest nad
   planszą i warstwa jest aktywna. Faza 1 nie bierze żadnego innego klawisza.
6. Podgląd wybrany w zakładce sceny działa, dopóki okno jest otwarte, i ma pierwszeństwo przed trybem warstwy. Przycisk
   „Edytuj głębię na mapie” najpierw zapisuje zakładkę (P7), zamyka okno i otwiera warstwę w wybranym trybie; nieaktywny, gdy
   scena nie jest na płótnie.
7. Poziomice: krok automatyczny „ładny” (1/2/5 × 10^k) na ~12 linii, poziomy przesunięte o pół kroku 8-bitowego (płaski grunt
   i płaskie dachy bez linii), co piąta linia pomarańczowa. Pas gruntu: grunt zielony, poniżej niebieski, do +0,10 żółty,
   wyżej szary.
8. Program podglądu jest linkowany w tle przed pokazaniem (bez zacięcia przy pierwszym włączeniu).
9. Opcje podglądu zapisywane 600 ms po zmianie (ustawienie klienta, nie co klatkę).
10. Tryby „różnica / czyszczenie / cieniowanie” z §4 nie weszły do fazy 1.

### 11.4 Na żywo (lane 8, Foundry 14.363, świat invincible, scena The Warehouse, głębia dp2, 1600×900, RTX 3070 Ti) [Z]

- MG: przycisk warstwy, pasek, wszystkie tryby, rampy, krycie, pochylanie wł./wył., próbnik (kopuła 2,0 m = 100 %, grunt
  0,0 m), `V` (gray ↔ off), zakładka sceny (podgląd z zakładki, przycisk Edytuj), scena z wyłączonym efektem („tylko
  głębia”, ładowanie ~2,5 s) — działa. Kolizje `V` w `game.keybindings.bindings` tego świata: brak.
- Gracz (Test Gracz 1): brak przycisku, brak paska i siatki, `V` nic nie robi, brak błędów modułu w konsoli.
- **Koszt klatki** (pompowany ticker + `gl.finish`, 3 × 60 klatek na tryb, przeplatane): cała klatka mediana 0,4–0,5 ms,
  p95 ≤ 0,9 ms, max ≤ 1,9 ms we wszystkich trybach i przy wyłączonym. Sam podgląd na GPU (zapytania czasu wokół siatki):
  **0,11 ms** z pochylaniem (p95 0,16), **0,018 ms** płasko; wyłączony = siatki nie ma (koszt 0).
- **Zimne pierwsze włączenie** (po przeładowaniu, klik w przycisk warstwy): podgląd gotowy po 4–6 klatkach, najgorsza
  klatka 1,8 ms, 0 długich zadań (> 50 ms), 0 klatek ponad 6,06 ms.
- **Zapis do Foundry** (§5 fazy 0): PNG RGBA8 3840×2160 (~272 kB, kodowanie 83–102 ms) przez
  `FilePicker.implementation.upload(..., {notify: false})`: wysyłka 4–10 ms, nadpisanie tego samego pliku działa, ponowne
  pobranie `?v=` + dekodowanie: **0 złych bajtów**. Serwer daje `Cache-Control: no-cache`; `?v=` i tak potrzebne dla
  pamięci tekstur PIXI.
- Znaleziony i poprawiony błąd: z niezapisaną zmianą w zakładce przycisk Edytuj zapisywał, ale okno zostawało otwarte
  (zapis przerysowuje okno, `app.rendered` jest wtedy fałszem); teraz `close()` bez tego warunku — sprawdzone na żywo.
- Nagrania: `dev/videos/depth-preview/gm-modes.webm` (cykl trybów z ruchem kamery), `gm-*.jpg`, `player.jpg`.

### 11.5 Niesprawdzone / uwagi

- Polskie napisy na żywo (klient testowy miał język en; klucze pl sprawdza `test-lang`).
- Inne przeglądarki niż Chromium; kompozycja DOM paska w widocznym oknie (pomiar w headless).
- Dymek próbnika nie odświeża się przy przesuwaniu kamery bez ruchu myszy (pokazuje ostatni odczyt), a raz pojawił się w
  rogu ekranu po przeładowaniu (zdarzenie wskaźnika z 0,0). Drobne, do fazy 2.
- Wpływ oświetlenia sceny na kolory podglądu — decyzja 2 wyżej.

- **Podgląd a oświetlenie (2026-11-29):** właściciel: „Daj przełącznik”: przełącznik per klient „pod tokenami (oświetlony przez scenę)” / „nad wszystkim (czyste kolory, zakrywa tokeny)”. Robi go agent fazy 2.
- **Rozstrzygnięte (faza 2):** pole „Na wierzchu” w pasku głębi (`top`, zapamiętane per klient razem z resztą opcji podglądu). Domyślnie **wyłączone = pod tokenami** (podgląd przy mapie w grupie głównej, sortLayer 550, oświetlony przez scenę; tak jak w fazie 1). Włączone: siatka podglądu idzie do grupy interfejsu z zIndex 250 (nad TokenLayer 200, pod kafelkami 300), a sama warstwa Głębia ma zIndex 260, więc pierścień pędzla zostaje nad podglądem. Na żywo: pod zIndex −1e6 obrazki tokenów nadal prześwitywały (v14 rysuje je jeszcze raz w TokenLayer), stąd 250. Przy włączonym podglądzie przykrywa też siatkę sceny. Wyłączony podgląd = brak siatki w obu grupach (koszt 0).

## 12. Budowa: faza 2 (malowanie, „MVP-b”), 2026-11-29

### 12.1 Co zbudowano

- **Wieża głębi** (§3.1): G (wygenerowana, Uint16) + E (rzadkie kafelki 64×64: `v` Uint16 z BIAS 32768 / DSCALE 16384, waga `w` Uint8) = B16, potem q = LUT[B16] (tekstura R8), na końcu kratery (drape). Czysty rdzeń w `scripts/depth-edit-core.mjs` (bez PIXI, testy w Node).
- **Narzędzia**: podnieś/obniż (Shift = obniż, także pod grunt do −0,3), ustaw wysokość + próbnik (przytrzymany `I` + klik), wyrównaj, wygładź, zmaż do wygenerowanej. Rozmiar (w polach, 0,1–20), siła, miękkość; kotwica pociągnięcia i „płaska mapa” (przytrzymany `H` = podgląd bez paralaksy na czas malowania).
- **Cofnij / ponów** (100 kroków, ≤ 64 MB): Ctrl+Z (klawisz cofania rdzenia, na tej warstwie cofa pociągnięcie), Ctrl+Shift+Z i Ctrl+Y.
- **Zapis E**: PNG kafelków + flaga sceny, automatycznie 5 s po ostatnim pociągnięciu (domyślnie wł.), przycisk w pasku, przy wyjściu z warstwy / sceny. Rotacja 7 plików (`KEEP` 5 + 2: zapis nigdy nie nadpisuje pliku, który flaga jeszcze wskazuje). Gracze dostają **gorącą podmianę** po zmianie flagi (bez przeładowania).
- **hMin / hMax** liczone z E na bieżąco (kurczenie po zapisie), **spadki w workerze** (zadanie `slope` na prostokąt), kafelki, tokeny i drape idą za edycją.
- **Podgląd „Różnica”** (czerwone = podniesione, niebieskie = obniżone, z tekstury R8 sesji malowania).
- **Klawisze** przez `game.keybindings` (restricted): `V`, `-`/`=` (rozmiar), `Shift+-`/`Shift+=` (siła), `I` (próbnik), `H` (płaska mapa), `Ctrl+Shift+Z`, `Ctrl+Y`. Kontrola kolizji `keyClashes` z rdzeniem i innymi modułami świata przy starcie (ostrzeżenie w konsoli); na lane 8: brak kolizji.
- Miejsce na fazę 3: narzędzia to lista `BRUSHES` + funkcja stempla w rdzeniu; nowe narzędzie = nowy przypadek w `stampRows` + przycisk w pasku.

### 12.2 Decyzje tymczasowe (do potwierdzenia)

1. Klawisze jak wyżej; `Ctrl+Z` to klawisz cofania rdzenia Foundry: na warstwie Głębia jej `_onUndoKey` cofa pociągnięcie, na innych warstwach działa po staremu.
2. 7 rotowanych plików na scenę i głębię (`edits/<scena>-<klucz>.<slot>.png`).
3. Worker trzyma kopię G (bez przesyłania jej co pociągnięcie); pełne złożenie (`paintFull`) jest kanoniczne — ładowanie, gorąca podmiana i pędzel dają te same bajty.
4. Spójność 16-bit: B jest wszędzie kwantowane do kroków 1/65535 (`applyEdits` z G16, `composeRect`), inaczej podmiana różniła się od świeżego ładowania o 1 na kilkunastu tekselach.
5. U lekkich klientów (gracze) E jest próbkowane najbliższym sąsiadem do rozmiaru ich głębi.
6. „Ustaw wysokość” trafia dokładnie w cel (bajt 133 = grunt 57 + 0,3 sprawdzone), siła steruje tylko tempem dochodzenia.
7. Obcy zapis (inny MG zapisał w międzyczasie): bez własnych niezapisanych pociągnięć — gorąca podmiana jak u gracza; z niezapisanymi — ostrzeżenie i ponowne wczytanie widoku z nowym zapisem (dwóch warstw E nie da się scalić; komunikat mówi, że własne pociągnięcia zapisano wcześniej — kolejność zapisów przy prawdziwych dwóch MG niesprawdzona).
8. Różnica bez obrysów kafelków E.
9. Autozapis przy wyjściu z warstwy i domyślnie włączony.
10. „Płaska mapa” tylko jako przytrzymany `H` (bez pola w pasku).
11. Budżet pracy: start 15 000 teksli na klatkę, adaptacyjnie do 300 000 (cel 2–3 ms pracy CPU na klatkę), stempel tylko po wierszach w kole.
12. Wygładzanie dużym pędzlem: rozmycie raz na stempel, na siatce `rb/3` razy rzadszej (średnie bloków, rozmycie, dwuliniowo z powrotem) — inaczej > 6 ms na klatkę.
13. Podgląd „Na wierzchu” — patrz koniec §11.3 (domyślnie pod tokenami).

### 12.3 Na żywo (lane 8, Foundry 14.363, świat invincible, scena warehouse-interior 736×1308, 1600×900, chrome-headless-shell, czas klatki z `gl.finish`) [Z]

- Sesja malowania gotowa ~27 ms po wejściu na warstwę (przygotowanie 1,6–24 ms).
- **Podnieś, duży pędzel (promień 300 teksli)**: zimne pierwsze pociągnięcie po przeładowaniu mediana 2,6–2,8 ms, max 4,4–5,0 ms, **0 klatek ponad 6,06 ms**; ciepłe max 3,9 ms.
- **Wygładź, duży pędzel**: ciepłe max 3,8–5,0 ms, 0 ponad; **zimne pierwsze: 2 klatki 6,1 ms** (tuż ponad budżetem).
- Wyrównaj / zmaż: max 4,2–4,4 ms.
- Ustaw wysokość, obniżanie pod grunt (hMin 0,129), próbnik, cofnij / ponów — działają.
- Zapis: 3 rotowane sloty przy autozapisie; 215 kafelków = 636 kB PNG w 35 ms. Po przeładowaniu hash q identyczny.
- Gracz (Test Gracz 1): po przeładowaniu ten sam hash q i g co MG. Gorąca podmiana (symulowana w karcie gracza: `updateSource` + hook `updateScene`) na starą wersję i z powrotem = dokładnie te same bajty; klatki podmiany p95 0,8 ms, pierwsza (zimna) max 6,3 ms. Brak paska i przycisku, 0 błędów w konsoli.
- Token w malowanym / obniżonym terenie przesuwa się z powierzchnią; kafelki idą za edycją.
- Wyjście z warstwy: podgląd null, sesja malowania null (koszt 0).
- Na wierzchu: obrazek tokena zakryty, pierścień pędzla widoczny; pod tokenami: token nad podglądem.
- **Znaleziony i poprawiony błąd (wyścig z łatką kraterów):** pociągnięcie obok krateru, gdy łatka kraterów liczyła się w workerze, zostawiało ostatnie wiersze stempla o 1–5 bajtów nieaktualne do następnego ładowania (wynik łatki, liczony ze starej bazy, nadpisywał cały swój powiększony prostokąt). Teraz `writeBase` / `writeSlope` przy łatce w locie zlecają ponowne łatanie zapisanego prostokąta (`drape.inFlight()` → `repatch`). Cykl „maluj → autozapis → przeładuj → porównaj bajty” przez oba kratery: przed poprawką 2 z 9 prób z różnicami (film i „ustaw”; podnieś, obniż, wyrównaj, wygładź, zmaż czysto), po poprawce 0 różnych bajtów w 5 cyklach (ustaw ×3, podnieś, wygładź). Wyścig zależy od czasu, więc to dowód statystyczny, nie pewność. Koszt przy malowaniu przez kratery: mediana 2,7 ms, p95 3,5, max 4,2 ms, 0 klatek ponad 6,06 ms.
- Film: `dev/videos/depth-paint/paint-raise-lower.webm` (podnieś, obniż Shiftem, potem mapa z paralaksą w ruchu kamery).

### 12.4 Niesprawdzone

- GTX 1080 i DPR 2 (pomiary tylko na RTX 3070 Ti, DPR 1).
- Prawdziwa gorąca podmiana z dwoma klientami naraz (limit instancji; sprawdzona symulacja w karcie gracza).
- Zimne pierwsze wygładzanie (6,1 ms) i pierwsza zimna podmiana u gracza (6,3 ms) są tuż ponad 6,06 ms.
- Polskie napisy na żywo (klient en; klucze sprawdza `test-lang`).

- **Widoczność zniszczeń przy malowaniu (2026-11-29):** właściciel: „Przełącznik widoczności zniszczeń przy malowaniu”. Przełącznik per klient w pasku warstwy; robi go agent fazy 3.

## 13. Budowa: faza 3 (kształty i porządek), 2026-11-29

P10 i P11 bez odpowiedzi właściciela: rotacja wersji z fazy 2 zostaje (KEEP 5, SLOTS 7), wypalanie jest zrobione jako
osobna, jawna akcja (da się je cofnąć). Resztę zdecydowałem sam [decyzje tymczasowe, do potwierdzenia].

### 13.1 Co zbudowano

- **Nowe narzędzia warstwy** (pasek + przyciski sceny, ikony: prostokąt, wielokąt, schody, stempel):
  - **Prostokąt / wielokąt na wysokości.** Pole „Wysokość” to okap (nad gruntem). Dach: płaski, dwuspadowy (kalenica wzdłuż
    głównej osi, dla prostokąta wzdłuż dłuższego boku) albo kopertowy (rośnie z odległością od obrysu do najgłębszego
    punktu; dla prostokąta to połowa krótszego boku). „Wzniesienie” = kalenica nad okapem. „Krawędź” = miękka krawędź
    wewnątrz obrysu w kratkach (0–5); obrys zawsze jest granicą zewnętrzną.
  - Prostokąt: przeciągnij. Wielokąt: klikaj narożniki; zamyka klik w pierwszy (10 px) albo dwuklik; Esc anuluje. Szkic jest
    rysowany w trakcie.
  - **Rampa:** przeciągnij od A do B. Pas o promieniu pędzla (miękkość = miękkość pędzla). Końce biorą wysokość mapy pod A i B
    (mediana w małym kole, 16 bit), więc rampa łączy np. grunt z dachem. Profil: liniowy, gładki albo schody (jeden stopień
    na kratkę długości).
  - **Stempel:** klik. Obraz w skali szarości: biel = wysokość + wzniesienie, czerń = wysokość, przezroczystość = bez zmian.
    Rozmiar = połowa dłuższego boku w kratkach, obrót co stopień. Wbudowane: kopuła, stożek, piramida.
    **Własne stemple wgrywa MG** przyciskiem w pasku (FilePicker otwarty w `worlds/<świat>/moinens-map-parallax/stamps`).
    Lista ścieżek jest ustawieniem świata `depthStamps` (najnowsze pierwsze, max 24). Obraz jest zmniejszany do 256 px dłuższego
    boku i trzymany w pamięci.
  - Każdy kształt to jedno pole (pokrycie f + cel t na teksel) wpisywane jak „ustaw wysokość” (`texelEdit` set, a = f).
    Liczy się po wierszach w budżecie klatki, jest jednym krokiem cofania i trafia do autozapisu.
- **Blokada wielu MG:** flaga sceny `editLock = {user, at}`.
  - Pierwsza zmiana bierze blokadę; odświeżana co 30 s, póki warstwa jest otwarta. Wyjście z warstwy zapisuje i zwalnia.
  - Nieaktualna po 90 s albo gdy właściciel jest wylogowany.
  - Inny MG może tylko oglądać (ostrzeżenie przy próbie malowania). W pasku widzi „Maluje: X” i przycisk „Przejmij” (z pytaniem).
  - Przejęty klient zapisuje swoje zmiany, przerywa pociągnięcie i dostaje komunikat.
  - `api.depthPaint.shape()` też respektuje blokadę.
- **Wersje:** okno „Wersje…” (bieżąca, 5 starszych z datą i autorem, „bez poprawek”, „Wygenerowana głębia”).
  Przywrócenie robi z wersji nową bieżącą (zapis) i da się je cofnąć Ctrl+Z (zmiana całych kafelków jako jeden krok).
- **Wyczyść wszystko:** z pytaniem. Zapisuje **pusty wpis** (`path: ""`, `empty: true`), więc historia zostaje i „Wersje”
  albo Ctrl+Z przywracają poprawki. Pusty wpis nie zajmuje nowego slotu pliku.
- **Ostrzeżenie „mapa głębi została wygenerowana na nowo”:** gdy `gen` zapisanego wpisu ≠ obecny plik głębi.
  Pasek oferuje trzy wyjścia: „Zostaw” (zapis z nowym `gen`), „Usuń przesunięcia” (zostają tylko wysokości docelowe, waga 255)
  i „Usuń wszystko”.
- **Wypalenie do pliku:** osobny przycisk, z pytaniem.
  - Zapisuje głębię tej mapy ze wszystkimi poprawkami jako 16-bitowy PNG w skali szarości (własny koder, `png16.mjs`) do
    `worlds/<świat>/moinens-map-parallax/baked/<scena>-<mapa>-<tag>.png`.
  - Wpis jest **per mapa**: `flags.<moduł>.auto.<klucz mapy>.baked = {path, ground, w, h, at, by, tag, prev}`.
  - Warstwa poprawek tej mapy zaczyna od zera. Wygenerowany plik zostaje nietknięty.
  - `findDepth` bierze wypalony plik pierwszy. Ładuje go dokładnie: dekoder 16 bit, bez dopasowania i bez czyszczenia; grunt to
    ten z chwili wypalenia.
  - „Cofnij wypalenie” przywraca `prev` (poprzedni wpis poprawek i ewentualne wcześniejsze wypalenie).
  - Poprawki na wypalonej głębi mają własne pliki (`<mapa>-b<tag>`), więc nie nadpisują plików sprzed wypalenia.
- **Podgląd „Czyszczenie”:** co zmieniło czyszczenie z fazy 1. Czerwony = odjęło wysokość, niebieski = dosypało.
  - Pełny kolor przy ±0,1; te same barwy co „Różnica”.
  - Tekstura R8 z zadania workera `cleanDiff`: plik dekodowany jeszcze raz, przed minus po czyszczeniu. Wysyłana paskami 512 kB na klatkę.
- **Podgląd „Cieniowanie”:** szara płaskorzeźba z własnych spadków głębi (różnice centralne), światło z północnego zachodu.
  Doły lekko podbarwione.
- **Przełącznik „Ukryj zniszczenia”** (prośba właściciela 2026-11-29). Ustawienie w pasku, per klient, zapamiętane jak inne
  opcje paska; działa tylko na warstwie Głębia i tylko u tego MG.
  - Ukrywa kontenery `objs` i `fx` z `depthLink.layers()` (rysunek zniszczeń i efekty wejścia) przez `visible = false`.
    moinen-maps nigdy nie dotyka ich `visible`.
  - Drape przestaje wycinać kratery i doły: cel łatki = null, łata wraca do bazy, `holesForLoad` = null. MG maluje więc
    poprawioną bazę bez dziur.
  - Wyjście z warstwy, odznaczenie albo zniszczenie drape przywraca oba.
  - Koszt przy wyłączonym = 0 (jedno porównanie w `sync()` drape'a, który i tak działa).
  - Nie zmienia sceny, zapisu ani tego, co widzą inni.
  - Ogień, dym i pogoda moinen-maps to inne systemy i zostają widoczne.
- Pliki: nowe `scripts/depth-shape-core.mjs` (czyste: pola kształtów, stemple, blokada, wersje, wpis wypalenia), `scripts/png16.mjs`,
  `dev/test-depth-shape.mjs`; zmienione `depth-edit-core`, `depth-io` (zadania `cleanDiff`, `readEdits`, `encodePng16`, ładowanie
  16 bit), `depth-paint`, `depth-layer`, `depth-bar`, `depth-view(-core)`, `drape`, `main`, `styles/depth.css`, `lang/en|pl.json`
  (59 kluczy), testy `test-depth-edit`, `test-depth-view`, `test-lang`.

### 13.2 Decyzje tymczasowe (do potwierdzenia)

1. Wersje: KEEP 5 / SLOTS 7 bez zmian (P10 bez odpowiedzi).
2. Wypalanie jest, ale tylko jako jawna akcja z pytaniem i z „Cofnij wypalenie” (P11 bez odpowiedzi). Jest per mapa, nie per
   scena: inne sceny z tą samą mapą też dostają wypaloną głębię. Ustawienia zakładki Paralaksa „grunt” i „czyszczenie” nie
   dotyczą wypalonej mapy (ma własny grunt, czyszczenia nie robi się drugi raz).
3. Wysokość prostokąta/wielokąta = okap nad gruntem; wzniesienie dachu osobno (0–1 jednostki, w pasku w m/ft).
4. Końce rampy z mapy (nie z pola wysokości); schody = 1 stopień na kratkę.
5. Stemple wgrywa tylko MG (interpretacja orkiestratora z §10 utrzymana), lista wspólna dla świata.
6. Blokada miękka (flaga sceny), 30 s / 90 s; przejęcie zawsze z pytaniem.
7. „Wyczyść wszystko” i przywrócenie wersji zapisują od razu (gracze widzą wynik po zapisie, jak w fazie 2).
8. Kształty i operacje na całych kafelkach mają w `sync()` dodatkowy zegar: przerwa po 2 ms pracy (pole w ósemkach wierszy).
   Powód: budżet teksli rośnie na tanim kopiowaniu kafelków, a potem duży dach kopertowy zrobił 10 ms w jednej klatce
   (zmierzone, poprawione).
9. „Ukryj zniszczenia” ukrywa też kratery w głębi (nie tylko rysunek), bo inaczej MG malowałby dno dołów zamiast bazy.

### 13.3 Prośba do moinen-maps (nie zmieniałem moinen-maps)

Teraz przełącznik używa publicznego `depthLink.layers()` (v1) i ustawia `visible` na jego kontenerach. To działa, bo
moinen-maps nie steruje `visible` tych kontenerów. Kruche miejsca: jeśli moinen-maps zacznie przełączać `visible` (np.
tryb kinowy) albo odtworzy kontenery, nasze ukrycie przepadnie albo się pokłóci. Proponowane API (v2):
`depthLink.setLocalHidden(on: boolean, owner: string)`. Tylko ten klient: moinen-maps sam ukrywa rysunek i efekty
zniszczeń, ignoruje ukrycie przy własnych zmianach widoczności i przywraca je przy odtworzeniu kontenerów. Do tego hook
`moinenMapsDepthLink` z powodem `"localHidden"`.

### 13.4 Testy

- `node dev/run-tests.mjs`: wszystko zielone. Nowy `test-depth-shape` ma 15 testów:
  - dachy (płaski, dwuspadowy, kopertowy), wielokąt even-odd, rampa (liniowa, gładka, schody, miękkie boki);
  - stemple (wbudowane, RGBA, obrót); pole w wieży (cel dokładny do kroku 1/16384, miękka krawędź, histogram, doły do −0,3);
  - blokada, wersje z pustym wpisem, „wygenerowana na nowo”, usuwanie przesunięć, wpis wypalenia i klucz pliku, lista stempli;
  - PNG16 w obie strony (inflate Node'a, CRC, wszystkie 5 filtrów, odrzucenie 8 bit), `resample16`;
  - zadania workera `encodePng16` i `cleanBytes`.
- `test-depth-edit` (17, w tym rotacja z pustym wpisem), `test-depth-view` (11), `test-lang` (3, nowe klucze trybów, dachów,
  profili, stempli oraz `ask()` / `L()` warstwy).

### 13.5 Na żywo (lane 8, Foundry 14.363, świat invincible, scena The Warehouse, głębia dp2 2551×3325, 1600×900, chrome-headless-shell, RTX 3070 Ti, czas klatki z `gl.finish`) [Z]

moinen-maps na lane: eksport HEAD głównego repo (0.7.12, z `depthLink`), bo drzewo bazowe lane'ów go nie ma.

- **Ukryj zniszczenia:**
  - Hash bajtów głębi przed włączeniem `d1f2beb4`, z ukryciem `e2460c33` (0 dziur, łata przywróciła bazę), po wyłączeniu znów
    `d1f2beb4`.
  - Na zrzucie gruz zniknął, a mapa pod nim jest widoczna; dym i ogień moinen-maps zostały.
  - Wyjście z warstwy: drape `hidden` false, 19 878 dziur z powrotem.
- **Kształty myszą** (zimne pierwsze użycie po przeładowaniu, maks. klatka):
  - prostokąt dwuspadowy 4,4 ms; wielokąt L kopertowy (klikanie) 2,9 ms; rampa schodkowa 2,5–2,8 ms;
  - kopuła 4,8 ms; wgrany stempel (gwiazda) 2,5 ms;
  - 0 klatek ponad 6,06 ms.
  - Profile sprawdzone odczytem bajtów: kalenica wzdłuż dłuższego boku, okap → kalenica 61 → 92, rampa grunt → dach w 3
    stopniach (siatka 350 px), kopuła symetryczna.
- **Duże kształty przez API po przywróceniu 222 kafelków** (najgorszy przypadek budżetu):
  - przed poprawką dach kopertowy 800×700 teksli dał 10,4 ms;
  - po poprawce (§13.2 p. 8): przywróć 3,9 / cofnij 3,9 / wyczyść 4,7 / prostokąt kopertowy 4,3 / wielokąt dwuspadowy 4,4 /
    długa rampa 3,8 / kopuła rozmiar 6 4,5 / gwiazda rozmiar 6 4,0 ms;
  - praca na klatkę ≤ 3,4 ms, 0 klatek ponad.
- **Wersje:**
  - przywrócenie starszej wersji 5,6 ms maks.; cofnięcie daje dokładnie poprzedni hash;
  - „Wygenerowana głębia” daje dokładnie hash bez poprawek (`e2460c33`);
  - sloty plików bez kolizji, wszystkie pliki historii istnieją; okno „Wersje…” na zrzucie.
- **Wyczyść wszystko** (z oknem pytania): hash = wygenerowana, w historii pusty wpis; Ctrl+Z przywraca dokładnie, autozapis
  robi nowy plik.
- **Wypalenie** (z oknem): 0,75 s.
  - Hash po przeładowaniu głębi z pliku 16 bit = hash przed wypaleniem.
  - Po przeładowaniu strony dalej identyczny (`a500330d` z kraterami); ładowanie szybsze (bez dopasowania).
  - Malowanie na wypalonej głębi zapisuje do `…-b<tag>.0.png`.
  - „Cofnij wypalenie”: hash = stan sprzed wypalenia.
- **Ostrzeżenie o nowej generacji:**
  - podmiana pliku głębi na moge3 → pasek z ostrzeżeniem;
  - „Usuń przesunięcia”: dab „podnieś” znika, kształty zostają, ostrzeżenie znika;
  - powrót do dp2 → „Zostaw” → hash dokładnie jak przed dabem.
- **Blokada** (symulowana w jednej karcie, bo dwie przeglądarki naraz łamią zasadę jednej karty: drugi użytkownik
  „aktywny” na niby, jego blokada wpisana do flagi):
  - komunikat „przejął… zapisano”, pasek „Maluje: Test Gracz 1”;
  - mysz i `shape()` nic nie malują (ostrzeżenie);
  - „Przejmij” z oknem → blokada moja; wyjście z warstwy zwalnia flagę.
- **Podglądy:** „Cieniowanie” czytelne (zrzut). „Czyszczenie” gotowe w 2,1 s; przełączenie przed poprawką paska wysyłki
  6,1 ms (1 klatka), po zmianie na 512 kB 2,2 ms. Podłoga jest jasnoniebieska, bo czyszczenie dociąga ją do gruntu.
- **Gracz (Test Gracz 1)** po zapisie i przeładowaniu, osobno dla trzech stanów:
  - poprawki: `a500330d` = MG;
  - pusty wpis po „Wyczyść wszystko”: `d1f2beb4` = MG;
  - wypalona mapa: `5c45e699` = MG.
  - Brak paska i przycisku, 0 błędów w konsoli; bezczynna klatka maks. 3,3 ms.
- MG z zamkniętą warstwą: bezczynna klatka maks. 2,0 ms.
- Film: `dev/videos/depth-paint/shapes-stamps-hide.webm` (dach dwuspadowy, wielokąt kopertowy, rampa, kopuła, wgrany stempel,
  przełącznik zniszczeń, mapa z paralaksą).
- Sprzątanie lane 8:
  - flagi sceny i ustawienia modułu usunięte (`depthStamps`, `worldLight`), moduł wyłączony;
  - pliki testowe świata usunięte; junction modułu usunięty, junction moinen-maps z powrotem na bazie;
  - serwer zatrzymany, lock usunięty, sloty oddane.
  - Folder `C:\mmwt-p3depth` (eksport moinen-maps dla lane'a) został: blokada bezpieczeństwa nie pozwoliła mi go usunąć.

### 13.6 Niesprawdzone

- Dwóch MG naprawdę naraz (blokada sprawdzona symulacją w jednej karcie) i gorąca podmiana u gracza po kształtach / wypaleniu
  (sprawdzone ładowanie po przeładowaniu; mechanizm podmiany ten sam co w fazie 2).
- Wybór pliku w samym oknie FilePicker (okno otwiera się w folderze stempli; wybór zasymulowany wywołaniem jego callbacku po
  wgraniu pliku).
- Koszt klatki w chwili przełączenia „Ukryj zniszczenia” (łata 35–82 ms w workerze; klatki wtedy niemierzone).
- GTX 1080, DPR 2, polskie napisy na żywo (klient en; klucze sprawdza `test-lang`).
- Wypalanie bardzo dużych map (zmierzone tylko 2551×3325: 0,75 s).

## 14. Wypalanie w 12 bitach (decyzja właściciela 2026-12-02, jak ai-gen D230/D231)

- **D270** Wypalona mapa (`encodePng16`, `scripts/png16.mjs`) zapisuje 12 bitów w niezmienionym 16-bitowym PNG szarym
  (zaokrąglenie z powtórzeniem bitów: 0 → 0, 4095 → 65535), wiersze z filtrem „Up”. Czytnik (`decodePng16`, wszystkie filtry)
  i `d = v / 65535` bez zmian, więc stare wypalenia (16 bitów, filtr „Sub”) wczytują się dokładnie jak dotąd; ponowne wypalenie
  12-bitowej mapy nic w niej nie zmienia. Istniejących plików nie przepisujemy.
- **D271** Zapis idzie przez wendorowany `encodePng` z ai-gen (`scripts/vendor/aigen-img/png.mjs`), własny zapisywacz „Sub”
  usunięty. `quantizeDepth16` / `DEPTH_BITS` / `DEPTH_PNG_FILTER` to kopia z `moinens-ai-gen/scripts/depth/post.mjs` (tego pliku
  nie da się wendorować: importuje stałe ai-gen); `dev/test-depth-shape.mjs` porównuje ją z ai-gen na wszystkich 65536
  wartościach, gdy checkout ai-gen leży obok.
- **D272** Pomiar (tylko odczyt; w żadnym świecie nie ma jeszcze wypalonej mapy, więc na prawdziwych głębiach map świata
  invincible przeskalowanych do siatki wypalania, `depthSize(..., "full")`):
  - treść 16-bitowa (moge3 PNG16, jak rampy i kształty z edycji): 18 346 → 7 949 KiB (−36 … −61 %, większe mapy więcej);
  - treść z 8-bitowej ścieżki canvas (dziś każda niewypalona głębia tak wchodzi): 3 077 → 2 669 KiB (−10 … −20 %); tu sam filtr
    „Up” przy 16 bitach byłby o ~3–5 % mniejszy niż 12 bitów + „Up” (wartości n·257 pakują się lepiej niż po zaokrągleniu).
  - Błąd: maks. 8/65535 (pół kroku 12 bitów), średnio ~4. Bajt dla GPU (`LUT`, 8 bitów): przy treści 8-bitowej 0 zmian; przy
    16-bitowej 1,3–1,6 % pikseli o 1/255 (maks. 1). Mapa nachyleń światła: maks. różnica 1–3 przy zakresie ~170–255.
