# Malowanie głębi — faza 0: pomiary (2026-11-29)

Do `depth-paint.md` §7 (faza 0). Oznaczenia jak tam: **[Z]** zmierzone, **[W]** wniosek / szacunek. Kod pomiarów:
`dev/bench-paint.mjs` (Node, wątek JS) i `dev/bench-paint-browser.mjs` (chrome-headless-shell 157, ANGLE D3D11, RTX 3070 Ti,
bez Foundry). Część z Foundry (zapis pliku na serwer) jest w §5.

Przypadek duży: mapa 7680×4320, głębia „full” = 3840×2160 teksli, kratka 100 px = 50 teksli. Jądra stempla i spadków to
**prototypy** z projektu (§5.1), nie kod fazy 2: 16-bitowe B, miękki okrągły profil (smoothstep od `(1 − miękkość)·r` do `r`),
potem B → q (8 bit) w brudnym prostokącie z przyrostowym histogramem 256 przedziałów.

## 1. Stempel na wątku głównym [Z, Node 22 / V8, ten sam silnik co Chrome]

| pędzel (kratki) | promień (teksle) | teksli w kole | stempel | B → q + histogram | prostokąt do wysłania |
|---|---|---|---|---|---|
| 0,5 | 25 | 1 961 | 0,009 ms | 0,003 ms | 2,6 kB |
| 1 | 50 | 7 845 | 0,028 ms | 0,011 ms | 10 kB |
| 2 | 100 | 31 417 | 0,105 ms | 0,040 ms | 40 kB |
| 5 | 250 | 196 321 | 0,63 ms | 0,25 ms | 251 kB |
| 10 | 500 | 785 349 | 2,9 ms | 1,0 ms | 1,0 MB |
| 20 | 1000 | 3 141 549 | 10,2 ms | 4,0 ms | 4,0 MB |

- Stempel kosztuje **3,2–4,6 ns na teksel**, B → q dalsze ~1,3 ns. Budżet z projektu (250 000 teksli na klatkę) to więc
  ~0,93 ms stempla + ~0,32 ms B → q ≈ **1,25 ms**, nieco ponad cel 1,0 + 0,2 ms z §5.3. [W] Start fazy 2: **200 000 teksli na
  klatkę** (≈ 1,0 ms razem), strażnik z §5.3 bez zmian.
- Pędzel do ~5 kratek mieści się w jednej klatce w całości; 10 kratek to 4 klatki na jeden „dab”, 20 kratek 16 klatek. Przy
  aerografie co ~16 ms duży pędzel nie nadąży z narastaniem w czasie rzeczywistym; [W] dla promienia > ~250 teksli faza 2
  powinna stemplować rzadziej (co ¼ promienia drogi, nie co 16 ms) albo w workerze (§5.1 p. 7).

## 2. Zadanie „spadki” w workerze [Z, Node 22, ten sam kod co `light.mjs` blur3 + różnice centralne + encodeSlope]

σ = `slopeSigma(3840, 2160)` = 8,64 teksla, zasięg `slopeReach` = 26 teksli. Prostokąt pędzla + zasięg:

| pędzel (kratki) | zadanie |
|---|---|
| 0,5 | 0,9 ms |
| 1 | 1,1 ms |
| 2 | 3,0 ms |
| 5 | 12 ms |
| 10 | 53 ms |
| 20 | 216 ms |

- Przy jednym zadaniu w locie (§5.1 p. 6) światło dogania wysokość: > 60 Hz do 2 kratek, ~80 Hz przy 5, **~19 Hz przy 10**,
  **~5 Hz przy 20** kratkach. Założenie projektu (10–15 Hz) trzyma się do ~10 kratek. [W] Dla większych pędzli plan B z §5.1
  p. 6 (przybliżone spadki pod pędzlem na wątku głównym, dokładne z workera na końcu) albo zadanie tylko na nowym fragmencie
  drogi pędzla, nie na całym brudnym prostokącie.

## 3. `uploadRect` (texSubImage2D prostokąta R8 3840×2160, `UNPACK_ROW_LENGTH` + `SKIP_PIXELS`) [Z, przeglądarka]

| prostokąt | bajty | CPU wywołania | do końca na GPU (finish + odczyt 1 px) |
|---|---|---|---|
| 32×32 | 1 kB | < 0,1 ms | 0,2 ms |
| 128×128 | 16 kB | < 0,1 ms | 0,1 ms |
| 512×512 | 256 kB | < 0,1 ms | 0,2 ms |
| 1024×1024 | 1 MB | 0,1 ms | 0,3 ms |
| 2048×2048 | 4 MB | 0,3 ms | 0,8 ms |

(Zegar przeglądarki ma rozdzielczość 0,1 ms; mediana z 25 prób.) Limit 256 kB na klatkę z §5.1 p. 7 jest bardzo ostrożny;
[W] faza 2 może wysyłać do **1 MB na klatkę** (≤ 0,3 ms). Ten sam koszt dla tekstury spadków RG8 (×2 bajty).

## 4. PNG warstwy edycji (RGBA8, A = 255, §3.3) [Z, przeglądarka]

Warstwa 3840×2160 (R/G = wartość 16-bitowa, B = waga, A = 255). Dekodowanie przez
`createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" })`, odczyt przez 2D `getImageData` i przez
wysłanie do tekstury WebGL + `readPixels`.

| warstwa | koder | rozmiar | kodowanie | dekod. 2D | dekod. WebGL | złych bajtów (2D / WebGL) |
|---|---|---|---|---|---|---|
| pusta | własny (filtr 0) | 37 kB | 97 ms | 74 ms | 93 ms | 0 / 0 |
| pusta | canvas `convertToBlob` | 161 kB | 97 ms | 65 ms | 71 ms | 0 / 0 |
| 10 % malowana | własny | 800 kB | 107 ms | 70 ms | 66 ms | 0 / 0 |
| 10 % malowana | canvas | 499 kB | 54 ms | 67 ms | 62 ms | 0 / 0 |
| szum | własny | 433 kB | 105 ms | 55 ms | 52 ms | 0 / 0 |
| szum | canvas | 1,7 MB | 60 ms | 75 ms | 69 ms | 0 / 0 |

- **Bajty są dokładne** w obu koderach i obu drogach odczytu (0 z 3 × 33 mln bajtów na koder). Ryzyko 7 z §8 (zarządzanie
  barwą, premnożenie) w Chromium nie występuje przy A = 255 i tych opcjach. Inne przeglądarki: niesprawdzone.
- [W] Faza 2: kodowanie w workerze (`OffscreenCanvas.convertToBlob` jest w workerze; ~50–100 ms poza wątkiem głównym), a
  własny koder z filtrem „Up/Paeth” dałby najmniejsze pliki; prosty filtr 0 przegrywa na malowanej mapie. Pusta warstwa nie
  jest w ogóle zapisywana (brak flagi).
- Dekodowanie ~50–90 ms: w workerze przy wczytaniu sceny i w gorącej podmianie (§3.5), poza klatką.

## 5. Zapis do Foundry (`FilePicker.implementation.upload`, `notify: false`, pamięć podręczna) [Z, lane 8]

PNG 3840×2160 ~272 kB: wysyłka 4–10 ms, nadpisanie działa, ponowne pobranie z `?v=` bajt w bajt (0 złych bajtów),
serwer `Cache-Control: no-cache`. Szczegóły: `depth-paint.md` §11.4.

## 6. Klawisze (z kodu rdzenia v14 14.363, `client-keybindings.mjs`) [Z]

Rdzeń zajmuje między innymi: `[` / `]` (sendToBack / bringToFront), `F` (rulerWaypoint), `E` / `Q` (ascend / descend),
`T`, `R`, `U`, `C`, WASD, strzałki, Tab, Spacja, Escape, Delete / Backspace, Alt, Ctrl+Z / X / C / V / A, Shift+C, `` ` ``.
**Projekt §2.4 proponuje `[` `]` (rozmiar pędzla) i `F` (płaska mapa), które kolidują z rdzeniem** — do zmiany w fazie 2
(wolne pojedyncze litery w rdzeniu: B, G, H, I, J, K, L, M, N, O, P, V, Y; trzeba je jeszcze sprawdzić w modułach świata).
Faza 1 bierze tylko `V` (podgląd: mapa ↔ ostatni tryb): wolne w rdzeniu; w modułach w `Data/modules` tylko moinen-pixel-vfx
ma `Shift+Alt+V` (inny skrót, bez kolizji).
