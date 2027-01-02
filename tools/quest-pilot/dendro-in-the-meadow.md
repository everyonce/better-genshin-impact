# Fighting a Dendro enemy in the grass

There's an enemy in the meadow below the road to Mondstadt. When Kaeya turns toward him, a bush can hide so much of his health bar that BetterGI loses him. His Dendro icon is easier to see.

Kaeya can use the icon to face the enemy. With Amber healthy and on the team, he'll try her Pyro burst. BetterGI checks that her burst is ready after it switches to her.

The icon is useful evidence when **part of a single enemy's bar** is also visible in the meadow. It tells us the direction and the element. We can't tell from that whether it's a slime or some other enemy affected by Dendro.

## Test it against the recording

On SIREN, the two full-size training images are in `east-road-contact/dendro-below-the-ledge` in the December 30 patrol archive. With Pillow, NumPy and SciPy installed, you can reproduce the 791-byte PNG.

```powershell
python tools/quest-pilot/fit-dendro-aura.py $images dendro-aura.png
```

| Game image | What we saw | SHA-256 |
| --- | --- | --- |
| 184 | The enemy was still to Kaeya's left | `41693ead28f30b8fe08ed2914450d1d262db0a77520cc85849c7aa7d09ef3022` |
| 194 | The leaves covered most of the bar | `d863d2f3856dec239f32e7bb75bad4441def12bf7a4670b24fca535273cc36fc` |

On six other views of the same fight, correlation ranged from 0.79 to 0.87. The best match on 3,432 background crops from the walk was 0.47. BetterGI requires at least 0.72. These were all daylight views at one distance. Try a new recording before relying on the detector elsewhere.

On the R112 runtime we measured a median of 3 ms for this check, including one 50 ms first call. No OCR or screenshot is needed beyond the ordinary observation.
