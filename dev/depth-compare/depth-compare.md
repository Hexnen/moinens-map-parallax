# Porównanie modeli głębi: MoGe-3 ViT-L, Depth Anything 3 Mono-Large, Depth Pro 2 H+ (2026-11-28)

Sprzęt: RTX 3070 Ti 8 GB, 16 GB RAM. Wszystkie przebiegi GPU wykonano na slocie `depth-models` (lane 1), ComfyUI zatrzymany po pracy.
[Z] = zmierzone/obejrzane, [N] = wniosek/niepewne.

## Co porównano

| Mapa | Rozmiar | Uwagi |
|---|---|---|
| industrial-yard | 561×1000 | ref właściciela (wyrównany afinicznie przez proto: `proto/yard_real16.png`) |
| warehouse-interior | 736×1308 | ref właściciela (`proto/interior_real16.png`), plamy światła z okien |
| street (scena „street”, `assets/qcjm17wx4u7c1.webp`) | 4320×7680 | duża mapa: przebieg globalny + test kafli 8×2400 px |
| street-crop | 2160×2160 | wycinek proto (0,4480) jako „kafel” |
| the-warehouse (scena „The Warehouse”, `systems/invincible/assets/maps/the-clone-job.webp`) | 5102×6650 | |
| the-warehouse-crop | 2400×2400 | wycinek proto (2400,2000) |

Ustawienia „najlepsze” (te są w `<mapa>/<model>.png`):
- **MoGe-3**: `resolution_level 9` (maks. 3600 tokenów ≈ 840 px wewnętrznie), `refine_steps 3`, FOV auto, `apply_mask` off. Mapy >16,7 Mpx podawane w połowie rozdzielczości (patrz błędy) – bez straty, bo model i tak liczy ~840 px.
- **DA3**: `weight_dtype fp32` (!), `resolution` 1008 dla małych map, 2016 dla dużych/wycinków, `upper_bound_resize`, mono.
- **Depth Pro 2 H+**: bf16 (domyślne), wejście skalowane do ≤ ~2,2 Mpx (więcej nie mieści się w 8 GB): yard ×2, interior ×1,5, wycinki ×0,6–0,66, całe mapy ×0,25.

Warianty testowane dodatkowo: MoGe refine 0 i FOV 10°; DA3 504/1008/1512/2016/2520 fp16; DP2 ×0,5–×2. Wszystkie liczby w `metrics.json`, czasy w `tools/gpu_run_log.txt`.

Konwencja plików: `<model>.png` = 16-bit, wysokość = znormalizowana odwrotność głębi (1/z, percentyle 0,5–99,5), **jasne = wysoko**; `<model>_preview.png` = 8-bit. Arkusze: `sheet.png` (obraz | ref | MoGe-3 | DA3 | DP2), `sheet_relief.png` (cieniowanie wzgórzowe – pokazuje schodkowanie, krawędzie, pochył podłogi), `street/sheet_tiling.png` (globalnie vs 8 kafli).

## Ranking per kryterium

**1. Kolejność wysokości (dach > kontener > skrzynia > podłoga; antresola nad podłogą)**
- Małe mapy: remis. Wszystkie trzy: 100% kształtów nad podłogą, antresola wyraźnie nad podłogą, budynki > kontenery > skrzynie [Z, arkusze]. Zgodność rang z refem właściciela (Spearman): yard DP2 0,60 / MoGe 0,59 / DA3 0,57; interior DA3 0,56–0,57 / DP2 0,54 / MoGe 0,51. Ref właściciela jest sam „oświetlony” (cieniowanie, gradienty), więc ~0,6 to praktyczny sufit [N].
- Wycinki dużych map (małe obiekty): **DP2 > MoGe ≈ DA3**. Udział kształtów z proto wyraźnie nad podłogą: street-crop DP2 0,79–0,83 / MoGe 0,71 / DA3 0,63; warehouse-crop DP2 0,90 / MoGe 0,50 / DA3 0,30–0,60. Drobne skrzynki/beczki na dużych mapach są ledwo widoczne u wszystkich (najsłabiej DA3) [Z].
- Na całej „street” wszystkie modele czytają mapę jako perspektywę: wysokie budynki z widocznymi fasadami (narysowane perspektywicznie) dominują zakres i są „pochylone” [Z, sheet_tiling].

**2. Ostrość i dopasowanie krawędzi**
- **DP2 > DA3 > MoGe** [Z, sheet_relief]. DP2 ma najczystsze kanty skrzyń, schody antresoli, kable, latarnie; ale łapie też znak wodny „PATREON/Mimosa20” i drobne malowane linie. MoGe jest wyraźnie najbardziej miękki (wewn. ~840 px). Korelacja gradientu z krawędziami obrazu: interior DP2 0,27 / DA3 0,23–0,25 / MoGe 0,20; ref właściciela: wszystkie 0,25–0,45 (yard najlepiej MoGe 0,45).

**3. Fałszywa wysokość z malowanego światła/cienia**
- **Remis, wszystkie dobrze.** Plamy światła z okien w warehouse-interior nie dają wysokości w żadnym modelu (różnica plama vs podłoga ≈ 0,00–0,01 kontrastu obiektów) [Z, sheet_relief]. Ciemne plamy oleju: lekkie +0,04–0,07 kontrastu u wszystkich (nieistotne wizualnie). Rzucone cienie budynków na „street” też nie robią dziur.

**4. Płaskość podłogi (pochył / misa)**
- **DA3 > DP2 > MoGe.** Pochył podłogi względem kontrastu obiektów (wycinki): DA3 0,16–0,30 (warehouse-crop 0,06), DP2 0,19–0,29, MoGe 0,74–0,98. MoGe ma widoczny gradient podłogi (np. the-warehouse: jaśniej u dołu) niezależnie od FOV (FOV 10° nic nie zmienia). Misa: DA3 najmniejsza na interior (0,19 vs MoGe 0,42, DP2 0,27–0,34).

**5. Kafle na dużej mapie (street, 8 kafli 2400 px, każdy kafel dopasowany afinicznie do przebiegu globalnego, wtapianie)**
- **DA3 najlepszy**: szew 0,018 (maks. 0,059) zakresu, dryf 0,02. MoGe 0,071 (maks. 0,26), DP2 0,070 (maks. 0,16) [Z, `tiles_metrics.json`]. Bez dopasowania (każdy kafel normalizowany osobno) szwy są bardzo widoczne u wszystkich – dopasowanie do przebiegu globalnego jest obowiązkowe.
- MoGe zyskuje na kaflach najwięcej detalu (korelacja krawędzi 0,11 → 0,17), DA3 nic (ma już 2016–2520 px globalnie).
- W praktyce DA3 przy 2016–2520 px globalnie daje dość ostre krawędzie, więc dla map do ~8K kafle mogą być niepotrzebne [N].

## Czasy i VRAM (rozgrzany model; VRAM: MoGe/DA3 = nvidia-smi całej karty, tło ~0,6–0,9 GB; DP2 = szczyt torcha procesu)

| Model | Mała mapa (≤1,3K) | Wycinek 2,2–2,4K | Cała mapa 4,3K×7,7K | VRAM | Ładowanie |
|---|---|---|---|---|---|
| MoGe-3 ViT-L (refine 3) | 1,4–1,9 s | 2,1–2,3 s | 3,1–4,0 s (wejście ½) | 3,7–4,1 GB (refine 0: 1,6–2,9 GB, 0,4–1,8 s) | szybkie |
| DA3 Mono-L fp16 | 0,4–0,6 s | 1,7–2,7 s @1008–2016; 4,9–6,3 s @2520 | 6–8 s @2016–2520 | do 7,9 GB @2520 | ~1 s |
| DA3 Mono-L **fp32** | 0,8–1,7 s @1008 | 11,6–12,3 s @2016 | 11–14 s @2016 | 6,8–7,7 GB @2016; **@2394 serwer ComfyUI padł** (Fatal abort) | |
| Depth Pro 2 H+ bf16 | 0,6–3,2 s (pierwszy 6,4 s) | 0,6–1,6 s @1,0–1,4K | 1,5–1,6 s @×0,25 | 5,3–7,4 GB; >2,2 Mpx = OOM | 12–26 s (3,5 GB z D:) |

## Problemy znalezione po drodze

1. **DA3 w domyślnym fp16 daje schodki** (terasowanie): 60–74% sąsiednich pikseli na podłodze ma identyczną wartość; w `sheet_relief` widać poziomice. `weight_dtype = fp32` usuwa to całkowicie (0–0,4%), metryki globalne bez zmian. Koszt: ~2× czasu i więcej VRAM (max ~2016 px na 8 GB). MoGe ma lżejsze schodki (20–27%, model liczy w fp16, węzeł nie ma opcji dtype); DP2 brak (<1%).
2. **Błąd ComfyUI `MoGeRender`** (upstream, nowy kod): `torch.quantile() input tensor is too large` dla obrazów >16,7 Mpx (street 33 Mpx, the-warehouse 34 Mpx). Obejście: podać MoGe obraz w ½ rozdzielczości (model i tak liczy ~840 px).
3. Wywoływanie kodu ComfyUI bez serwera (import `comfy.*` w skrypcie) daje OOM przy MoGe-3 – dynamiczne VRAM (comfy-aimdo) wymaga inicjalizacji z `main.py`. Dlatego wszystko szło przez API serwera (`tools/run_comfy_api.py`, zapis EXR 32-bit przez `SaveImageAdvanced`).
4. DP2 nie mieści pełnej rozdzielczości mapy: limit ~2,2 Mpx na 8 GB (H+). Dla dużych map tylko kafle ~1,2–1,4K lub skalowanie w dół.

## Rekomendacja

**Główny: Depth Anything 3 Mono-Large w fp32** (2016 px dla dużych map, ~1008 dla małych; kafle tylko gdy mapa > ~8K lub potrzeba drobnych obiektów, z dopasowaniem do przebiegu globalnego). Za: najpłaskiejsza podłoga, najlepsze kafle (szwy 4× mniejsze), zero fałszywej wysokości ze światła, Apache-2.0, działa w ComfyUI. Przeciw: najsłabiej łapie drobne obiekty na dużych mapach, krawędzie mniej ostre niż DP2; **koniecznie fp32** (fp16 = schodki).

**Opcja „detal”: Depth Pro 2 H+** – najostrzejsze krawędzie i najlepsza kolejność drobnych obiektów; dobry jako dawca wysokich częstotliwości (np. detal DP2 na kaflach ~1,2K wpasowany w niskie częstotliwości DA3) [N, nie testowane jako fuzja]. Przeciw: licencja wag „Apple Machine Learning Research Model License” – wyłącznie „Research Purposes” (niekomercyjne badania); użytek prywatny to szara strefa, do decyzji właściciela. Łapie znaki wodne. Osobny venv na D:.

**MoGe-3 ViT-L: trzecie miejsce** dla map z góry: najbardziej miękki, wyraźny pochył podłogi (×3–5 względem DA3), szwy kafli jak DP2, błąd `MoGeRender` na dużych obrazach. Plus: normalne w pakiecie, szybki, MIT. ViT-G niepobrany (poza zakresem zgody).

## Instalacja i stan

- **ComfyUI** `C:\Users\santa\ComfyUI`: zaktualizowany z `36da3ff76` (14.09.2026) do `5f0d863aa` (upstream master 27.11.2026), fast-forward. Python: systemowy `C:\Users\santa\AppData\Local\Programs\Python\Python311\python.exe` (bez venv). Zaktualizowane pakiety pip (tylko te, których wymagał nowy `requirements.txt`): `comfyui-frontend-package 1.59.15`, `comfyui-workflow-templates 0.11.121` (+ jego podpakiety), `comfyui-embedded-docs 0.5.17`, `comfy-aimdo 0.5.3→0.6.0`, `comfy-kitchen 0.2.34→0.2.42`. Torch bez zmian (2.13.0+cu130). Pełny `pip freeze` sprzed aktualizacji: `ComfyUI\user\pip-freeze-before-update-2026-11-28.txt`.
- **Start po aktualizacji** [Z]: ComfyUI startuje, wszystkie custom nodes importują się (CRT-Nodes, FlashVSR, GGUF, H3-Motion-Context, SolAttn_triton, kjnodes, mnemic, rmbg, spectrum-minimax-h3, heartmula, egregora-audio-SR, qwen3-tts, seedvr2). Jedyny „IMPORT FAILED” to `custom_nodes\deps` – to nie jest węzeł (brak `__init__.py`) i failował tak samo przed aktualizacją (logi z 08–09.2026). **Nic się nie zepsuło.** Nie testowałem samych workflowów H3/ACE-Step/FlashVSR (tylko import).
- Wagi: `ComfyUI\models\geometry_estimation\moge_3_vitl_fp16.safetensors` (740,7 MB), `depth_anything_3_mono_large.safetensors` (1336,7 MB) – rozmiary zgodne z HF.
- **Depth Pro 2** (wyszło 19.11.2026, oficjalne wagi publiczne, więc użyty zamiast v1): kod `D:\Claude\depth-pro\src` (git `apple-aiml-research/ml-depth-pro-2` @ `aa389cb`), venv `D:\Claude\depth-pro\venv` (Python 3.11, torch 2.11.0+cu128), wagi `D:\Claude\depth-pro\torch_home\hub\checkpoints\depthpro2-h-eivtm5w7m5.pt` (3,49 GB) + `depthpro2-fov-ew55zg4kq7.pt` (94 MB). Uruchamiać z `TORCH_HOME=D:\Claude\depth-pro\torch_home` (inaczej pobierze wagi na C:). Licencja: kod – Apple (plik `LICENSE`), wagi – `LICENSE_MODEL` „Apple Machine Learning Research Model License”, tylko „Research Purposes”.

## Jak wycofać aktualizację ComfyUI

Stan sprzed aktualizacji jest zachowany:
- tag `backup-2026-11-28` = dokładnie stary commit `36da3ff76`;
- gałąź `backup-2026-11-28-local` (`c58cacc71`) = stary commit + ówczesny stan drzewa roboczego (usunięte pliki-zaślepki `models/...`, bo folderu `models` wtedy nie było); `stash@{0}` (łatka MUSIC3_MIN_SECONDS) nietknięty.

Wycofanie (w `C:\Users\santa\ComfyUI`, ComfyUI zatrzymany):
1. `git checkout master` i `git reset --hard backup-2026-11-28` (cofa kod; folder `models\geometry_estimation` z wagami jest ignorowany przez git i zostaje). Uwaga: MoGe-3 przestanie działać, DA3 zostanie.
2. `python -m pip install comfyui-frontend-package==1.52.7 comfyui-workflow-templates==0.11.60 comfyui-embedded-docs==0.5.11 comfy-kitchen==0.2.34 comfy-aimdo==0.5.3` (dokładne wersje podpakietów szablonów w `user\pip-freeze-before-update-2026-11-28.txt`).
3. Depth Pro 2 usuwa się, kasując `D:\Claude\depth-pro`.

## Pliki

- `tools/` – skrypty: `prep_maps.py` (źródła + ustawienia), `run_comfy_api.py` (MoGe/DA3 przez API ComfyUI), `run_depthpro2.py` (venv D:), `run_all.sh`, `analyze.py` (metryki), `make_outputs.py`, `tiles.py`, `tiles_sheet.py`, `relief_sheet.py`, `gpu_run_log.txt`.
- `metrics.json` (wszystkie warianty), `tiles_metrics.json`.
- Surowe float `.npy` wszystkich wariantów (3,3 GB) leżą tylko w scratchpadzie sesji (tymczasowe).
- Metryki „kolejność” i „podłoga” na wycinkach liczone względem ręcznych kształtów z `proto/depthmaps.py` (zgrubne wysokości agenta proto, nie właściciela) – traktować jako wskaźnik, decydują arkusze.
