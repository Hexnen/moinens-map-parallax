# Modele głębi dla moinens-map-parallax (stan 2026-11-28)

Cel: mapy głębi dla map bitewnych widzianych z góry (malowane/AI, do 4320×7680, kafle), pod paralaksę + relighting.
Sprzęt: RTX 3070 Ti 8 GB, 16 GB RAM, Windows 11. **Nic nie zostało pobrane.** Rozmiary z nagłówka `x-linked-size` (HEAD) na huggingface.co.

Legenda: [Z] = zweryfikowane (kod lokalny / model card / HEAD), [N] = niepewne / moje szacowanie.

## Najważniejsze ustalenia o tej instalacji ComfyUI

- `C:\Users\santa\ComfyUI` (start `comfy launch`) nie ma folderu `models` ani `extra_model_paths.yaml`, więc działa domyślna ścieżka `folder_paths.py`: **`C:\Users\santa\ComfyUI\models\<katalog>`** (folder trzeba utworzyć) [Z]. Konfiguracja ComfyUI Desktop (`C:\ComfyUI`) dotyczy innej instalacji, nie tej.
- **Na C: zostało tylko ~29 GB wolnego miejsca**, a na D: ~4,4 TB [Z]. Marigold V2 zajmuje 22,5 GB, więc albo na D: (przez `extra_model_paths.yaml` albo `--models-directory`), albo ryzykujemy zapchanie C:. Plik stronicowania (48 GB) też leży na C:.
- Lokalny ComfyUI to commit z 14.09.2026, **476 commitów za upstreamem**. **MoGe-3 (refiner) wymaga aktualizacji**: wsparcie dodano w commicie `a2f455c9d` z 17.09.2026, a lokalne `comfy/ldm/moge/model.py` zna tylko v1/v2 [Z]. Refiner jest w czystym torchu (`comfy/ldm/trellis2/flexgemm.py`), więc nie potrzebuje Tritona/FlexGEMM i działa na Windows [Z, przeczytany kod]. Uwaga: przy sprawdzaniu wykonałem `git fetch` w repo ComfyUI. To pobrało tylko metadane gita, drzewo robocze zostało nietknięte.
- Wbudowane węzły [Z]:
  - `DA3Inference`: `resolution` 140–2520 (krok 14), tryb mono/multiview; multiview tylko dla Small/Base.
  - `MoGeInference`: `resolution_level` 0–9 (maks. 3600 tokenów, czyli wewnętrznie ok. **840 px**), `fov_x_degrees`, `refine_steps` (po aktualizacji).
  - Marigold V2: Qwen-Image-Edit-2509 int8 + LoRA, **jeden krok** (`ManualSigmas 0.5,0`), działa w natywnej rozdzielczości wejścia (VAEEncode bez skalowania), a osadzenia promptu są gotowe, więc nie potrzeba enkodera tekstu.
  - Lotus: SD2, 1 krok.

## Ranking dla map z góry

| # | Model | Jakość (publikacje) | 8 GB / 16 GB | Czas / kafel 1–2K [N] | Licencja | W ComfyUI |
|---|---|---|---|---|---|---|
| 1 | **MoGe-3 ViT-L** (370M), opcjonalnie ViT-G (1,25B) | NeurIPS 2026. Najlepszy globalnie wśród porównanych, w tym nad MoGe-2 „wyraźnie”. Najlepszy w drobnych detalach (δ0.01). Boundary-F1: 3. miejsce, na poziomie Depth Pro (1. InfiniDepth). ViT-G lepszy od L w większości metryk. Daje też **normalne** (przydatne do relightingu). | Bez problemu. Wagi 0,74 / 2,5 GB fp16, VRAM szac. 2–5 GB | 1–4 s (A100: 121 ms L / 177 ms G przy K=3) | MIT (wagi i kod) | Tak, po aktualizacji ComfyUI |
| 2 | **Depth Anything 3 Mono-Large** (350M) | Najsolidniejszy, dyskryminacyjny, rzadko daje „wysokość z tekstury”. Węzeł przyjmuje do 2520 px, więc krawędzie mogą być ostrzejsze niż w MoGe (840 px wewnętrznie). Liczb do krawędzi dla mono-L nie znalazłem [N]. | Bez problemu. 1,34 GB, VRAM szac. 2–4 GB przy 1512 px | 1–3 s | Apache-2.0 | Tak, działa już teraz |
| 3 | **Marigold V2 (depth Log-stage2)** | SIGGRAPH Asia 2026. Najlepszy wśród modeli trenowanych na podobnych danych (NYU 3.6 AbsRel, ETH3D 2.8). Ogromny prior obrazowy Qwen (ilustracje). Trening tylko na Hypersim + VKITTI (74k obrazów). Dyfuzyjny, więc **ryzyko przenoszenia malowanych cieni i tekstur na wysokość**. | Ciężko. Wagi int8 20,5 GB > 16 GB RAM, więc część pójdzie do pliku stronicowania. Model card: 17 GB VRAM przy 1024² (diffusers), ComfyUI to strumieniuje. Analogia: MiniMax H3 int8 19,5 GB działa na tym PC. | 0,5–2 min / kafel 1024², pierwsze ładowanie kilka minut; cała mapa 4320×7680 to ok. 30–90 min | Apache-2.0 (LoRA i Qwen-Image-Edit-2509) | Tak, blueprint działa już teraz |
| – | Lotus Depth v1.1 (SD2) | Starszy (2024), słabszy od powyższych | OK (1,7 GB) | 3–6 s | Apache-2.0 | Tak |
| – | Depth Pro 2 (Apple, 19.11.2026) | Najnowszy, pełna rozdzielczość, autorzy deklarują Pareto-front ostrość i spójność. **Brak liczb do weryfikacji.** | H+ 3,5 GB, L 1,3 GB | ? | **Wagi tylko „Research Purposes”**: użytek prywatny to szara strefa | Nie. Instrukcja tylko dla Linux/macOS |
| – | InfiniDepth (CVPR 2026) | Najlepszy boundary-F1 w tabeli MoGe-3 | ? | ? | Niejasna (mirror podaje Apache), backbone DINOv3 | Nie |
| – | Pixel-Perfect Depth (NeurIPS 2025) | Dyfuzja w przestrzeni pikseli, bez „latających pikseli” | 500M + DA2-L | ? | Wagi niepodane, DA2-L CC-BY-NC | Nie |

## Rekomendacja

**#1: MoGe-3 ViT-L** (po aktualizacji ComfyUI). Przemawia za nim: najlepiej udokumentowane drobne detale wśród modeli dostępnych w ComfyUI, małe wagi, szybkość, MIT, normalne do relightingu. Jako dyskryminacyjny ma mniejsze ryzyko fałszywej wysokości z malowanego światła niż Marigold i Lotus. ViT-G (+2,5 GB) to tani dodatek, gdy L okaże się za miękki.

**Fallback: Depth Anything 3 Mono-Large.** Działa na obecnej instalacji bez aktualizacji, Apache, można go puścić w wyższej rozdzielczości (1512–2520).

**Ważne:** żaden benchmark nie zawiera map ortogonalnych z góry. To dane spoza rozkładu dla wszystkich modeli, więc o kolejności #1/#2 musi rozstrzygnąć test A/B na 2–3 naszych mapach. Oba modele razem to 2,1 GB, a test trwa minuty. **Marigold V2 tylko jako eksperyment** na pojedynczych kaflach, gdy oba zawiodą na krawędziach, i tylko z modelami na D:.

## Lista do pobrania (nic nie pobrano)

Katalog docelowy: `C:\Users\santa\ComfyUI\models\...` (albo odpowiednik na D: przez `extra_model_paths.yaml`).

| Priorytet | Plik | Źródło (HF) | Rozmiar | Katalog |
|---|---|---|---|---|
| 1 | `moge_3_vitl_fp16.safetensors` | `Comfy-Org/MoGe` → `geometry_estimation/` | 740,7 MB | `models/geometry_estimation/` |
| 1 | `depth_anything_3_mono_large.safetensors` | `Comfy-Org/Depth-Anything-3` → `geometry_estimation/` | 1336,7 MB | `models/geometry_estimation/` |
| 2 (opcja) | `moge_3_vitg_fp16.safetensors` | `Comfy-Org/MoGe` | 2501,6 MB | `models/geometry_estimation/` |
| 3 (eksperyment) | `qwen_image_edit_2509_int8_convrot.safetensors` | `Comfy-Org/marigold-v2-0` → `diffusion_models/` | 20 499,1 MB | `models/diffusion_models/` |
| 3 | `marigold_v2_depth_log_stage2.safetensors` | `Comfy-Org/marigold-v2-0` → `loras/` | 1703,8 MB | `models/loras/` |
| 3 | `marigold_v2_depth_log_stage2_vae.safetensors` | `Comfy-Org/marigold-v2-0` → `vae/` | 253,8 MB | `models/vae/` |
| 3 | `marigold_v2_depth_conditioning.safetensors` | `Comfy-Org/marigold-v2-0` → `embeddings/` | 2,4 MB | `models/embeddings/` |

Pełne URL-e: `https://huggingface.co/<repo>/resolve/main/<ścieżka>` (dokładnie takie, jakich używają blueprinty).
Dodatkowo dla MoGe-3: aktualizacja ComfyUI (`git pull` w `C:\Users\santa\ComfyUI`, to też pobieranie, więc wymaga zgody).
Wariant RAM-oszczędny dla Marigold [N]: `QuantStack/Qwen-Image-Edit-2509-GGUF` → `Qwen-Image-Edit-2509-Q4_K_S.gguf` (12 204,3 MB, Apache-2.0) przez ComfyUI-GGUF (`models/unet/`) zamiast int8. Marigold trenowano na bazie 4-bit, więc jakość powinna wystarczyć. Przy H3 GGUF był jednak 2× wolniejszy od int8, a zgodność LoRA z GGUF jest nieprzetestowana.

## Jak używać (pod paralaksę) [N, do sprawdzenia testem]

- **Kafle i spójność:** wszystkie wyniki są afiniczne (nieznana skala i przesunięcie na kafel). Plan: (a) przebieg globalny całej mapy zmniejszonej do ok. 1500–2500 px, (b) kafle 1024–1536 px z zakładką 20–25%, (c) dla każdego kafla dopasowanie skali i przesunięcia (najmniejsze kwadraty) do przebiegu globalnego plus miękkie wtapianie. Globalny przebieg daje kolejność wysokości, kafle dają krawędzie. Dla MoGe kafel ok. 840–1024 px, bo większy i tak jest skalowany do ok. 840 wewnętrznie. Dla DA3 `resolution` mniej więcej równe bokowi kafla (≤2520).
- **Widok z góry:** modele zakładają perspektywę, więc możliwy pochył lub „misa” na płaskiej podłodze. Usuwać dopasowaniem płaszczyzny lub niskiej częstotliwości do kafla. W MoGe sprawdzić `fov_x_degrees` (mały FOV ≈ orto), ale refiner pracuje na log-z z 256 binami/jednostkę, więc przy bardzo małym FOV różnice wysokości mogą się spłaszczyć. Do testu.
- **DA3 multiview** (Small/Base) na kaflach: teoretycznie spójność między kaflami, ale kafle mapy ortogonalnej to nie widoki z różnych kamer. Eksperymentalne.
- Konwersja: MoGe daje głębię (z) i normalne. Wysokość = odwrócona i znormalizowana głębia. Marigold PostProcess daje już „bliżej = jaśniej”.

## Ryzyka

1. **Fałszywa wysokość z malowanego cienia i światła** dotyczy wszystkich modeli. Najsilniej dyfuzyjnych (Marigold, Lotus), słabiej DA3 i MoGe. Ilustracje z wypalonym AO mogą dawać „wklęsłe” cienie.
2. Dane spoza rozkładu (orto z góry, styl malarski): rankingi z benchmarków nie przenoszą się 1:1. Potrzebny test na naszych mapach.
3. Szwy między kaflami bez wyrównania skali i przesunięcia.
4. Marigold V2: 20,5 GB > RAM, więc stronicowanie na C:, gdzie jest mało miejsca. Długi czas. VRAM przy kaflu >1024² niepewny (model card: 29 GB przy 2048² w diffusers).
5. MoGe-3 wymaga aktualizacji ComfyUI o 476 commitów. Możliwe zmiany w innych workflowach (H3, ACE-Step) i custom nodes, więc warto zrobić kopię lub branch.
6. Depth Pro 2 i InfiniDepth mogą być lepsze, ale nie ma ich w ComfyUI, licencja jest research-only/niejasna, a wyników nie zweryfikowałem. Do obserwacji.

## Źródła

- Lokalnie: `C:\Users\santa\ComfyUI\blueprints\*Depth*.json`, `comfy_extras\nodes_{depth_anything_3,moge,marigold,lotus}.py`, `folder_paths.py`, upstream commit `a2f455c9d`.
- https://huggingface.co/Comfy-Org/MoGe , /Comfy-Org/Depth-Anything-3 , /Comfy-Org/marigold-v2-0 , /Comfy-Org/lotus
- https://huggingface.co/huawei-bayerlab/marigold-v2-0 (benchmarki, VRAM 17/29 GB, licencja)
- https://github.com/microsoft/MoGe , https://huggingface.co/papers/2607.17967 (MoGe-3)
- https://github.com/ByteDance-Seed/Depth-Anything-3 (warianty, licencje: Mono/Metric/Base/Small Apache, Large/Giant 1.1 CC-BY-NC)
- https://github.com/apple-aiml-research/ml-depth-pro-2 , https://arxiv.org/abs/2611.26603
- https://arxiv.org/abs/2601.03252 (InfiniDepth), https://github.com/gangweix/pixel-perfect-depth
