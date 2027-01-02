# Finding the last guard at the hut

Kaeya knocked an archer away from the steps. The archer stood by the cooking pot with four red pixels of HP left. The fence was visible *through* the dark part of the bar. BetterGI lost the bar as the gold damage animation faded and stopped fighting.

The level badge stayed visible. We've trained a 552-byte filter to recognize its lettering. On Kaeya's hut patrol, when a single tiny red tip would otherwise be unidentifiable, check directly above it for that badge. The game still has to verify the result of Kaeya's next attack.

## What it recognizes

![Light strokes learned from the guard nameplates](../../BetterGenshinImpact/User/JsScript/ActOnePilot/assets/hut-level-label.png)

Aligned images of 24 badges from the fight beside the cooking fire made the training set. A white top-hat transform picks out the light strokes on both grass and the dark fence. The deployed OpenCV template searches the same few offsets above a red tip for a normalized correlation of at least 0.65.

| Where we tested | What matched |
| --- | --- |
| Validation fight at the same hut | 13 of 13 readable badges over nearly empty bars |
| Earlier fights held out from development | 9 of 10 level-seven badges at similar size. Neither of two larger badges matched |
| Other enemy levels in those fights | 8 of 20 matched |
| Scenery, effects, arrows and HUD | 0 of 218 red components matched |

Use it as evidence that there's an enemy there. It also matches “Lv. 1,” so don't infer level from a match. These counts include consecutive views of the same enemy. They're a check across encounters. They don't estimate accuracy in new regions.

Offline, BetterGI's engine matched Python's decisions on all 252 held-out crops. In a 354-crop replay the first call cost 42 ms. Subsequent calls took 2 ms median, 3 ms p95 including loading the filter. The pilot runs this check only on an ambiguous red tip at the hut.

## Reproduce it on SIREN

The `guard-study` folder beside the Dec 30 patrol journal has the training and evaluation data, source sessions and frame IDs, labels, crop extraction scripts and contact sheets. Its evaluation file starts with 48 validation crops and ends with the 252 held-out crops. Seven missing archive images were excluded. Their paths are in `missing.json`.

To reproduce the checked-in PNG from the repo root, use the local Python with NumPy, SciPy and Pillow.

```powershell
$data = 'D:\work\genshin-auto\artifacts\live\2026-12-21-continuous\resume-2026-12-30\guard-study'
C:\Programs\Python\Python311\python.exe tools\quest-pilot\fit-hut-badge.py "$data\training.npy" "$data\refitted.png" --reference 11 --evaluate "$data\evaluation.npy"
```

For your own training set, take 80 × 36 RGB crops from native 1920 × 1080 gameplay. Start six pixels left of each bar and 30 above its center row. Choose fully readable badges over 65-pixel bars. Save the array in `.npy` format and choose a sharp example for the initial alignment. Reserve entire fights for evaluation.
