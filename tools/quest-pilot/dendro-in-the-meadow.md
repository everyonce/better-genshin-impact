# Fighting a Dendro enemy in the grass

There's an enemy in the meadow below the road to Mondstadt. When Kaeya turns toward him, a bush can hide so much of his health bar that BetterGI loses him. His Dendro icon is easier to see.

Kaeya can use the icon to face the enemy. He'll call in Amber if she's healthy and her Burst is lit on the party HUD. BetterGI checks her energy before attacking. When it's empty, Kaeya will try to fight the enemy himself.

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

## The next fight under the ledge

Kaeya saw the same Dendro symbol from a few steps farther back. He turned toward it and could still see the symbol, but he wouldn't approach. The red detector expected a rectangular health bar. Leaves hid enough pixels on the top and bottom rows that it rejected the shape.

There's still a rectangle in the middle. On all four views after the turn, three rows of solid red were visible through the leaves. Given that part of the bar, the symbol matched at 0.76 to 0.77. Kaeya can now use this shorter segment if all three rows are intact and the Dendro symbol appears above them on the same image. When he already sees the whole bar, he can skip this check.

## Seeing him through Kaeya

Coming back down the ledge we saw him through Kaeya's translucent head. It's a green slime. He jumped. Here is what we saw in five consecutive images.

| Frame | View | Health bar |
|---|---|---|
| 44 | Slime to the right, approaching | Intact, 146 × 11 px |
| 45 | In front of Kaeya | 39 detected fragments across 151 × 11 px |
| 46–47 | Below the screen | None |
| 48 | Jumped up in front of the camera | 70 detected fragments across 217 × 17 px |

The red dots showed the pattern Genshin uses to draw a transparent character. It repeated almost exactly every 20 pixels. Halfway along each repeat the gaps and painted pixels switched places. This is how BetterGI can test whether the dots all belong to one bar. Join them in a 7 × 5 pixel neighborhood and the whole health bar should be there.

In replay, BetterGI measured both bars and rejected the other 275 images across the walks. There is no extra OCR or screenshot. The extra OpenCV work runs only when we see at least 24 tiny fragments, all in the shape of a single bar. On native R112 the first call took 17 ms and the second took 4 ms. Keep checking new recordings before relying on it in other fights or at other resolutions.

## When he lands at our feet

If the camera collides with the chest, the slime can drop right out of view between seeing its bar and taking a swing. In the game we can still see Genshin's down arrow hovering just above Kaeya's HP. Look down once if the arrow stays there. As at the archer's hut, check that we're still on good ground and can see the enemy before attacking. If he jumps back into the picture, take the fight there.

In the two walks this warning showed up in eight images. The diamond was 12–13 px wide, inside a 34–36 px chevron whose center was 9–9.5 px below the diamond's. We looked for both shapes and the spacing between them in the strip just above Kaeya's HP. BetterGI saw the warning in all eight and in none of the other 82 pictures we tried.

We only check at this ledge. With no enemy present we usually just count pink pixels (median 1 ms). With enough pink we look for both shapes (first reading 16 ms, median 1 ms). Measurements include JavaScript / OpenCV interoperability and exclude loading the image from disk. No OCR or second screenshot.

Kaeya can also swing as soon as the slime closes in on him. In our first encounter turning at that point was what pushed the camera into the back of his head. The warning can be there *at the same time* as the bar and should never hide it.

## Getting there before he jumps

When the slime landed, Kaeya saw the down arrow in two pictures **777 ms apart**. He was standing still at the foot of the ledge both times. He waited for a third picture, and the slime jumped again.

So use the image where we saw him in the first place. Give it the same checks as the new image (including a one-second freshness limit). If he's still under our feet in the new image, look down right away. Then, as usual, see if we have a good view for taking the fight.

On one walk we also saw a brighter bar through Kaeya, with 26% of the pixels painted instead of the 20% we were used to seeing. It was still a single bar with a solid core and the same 20-pixel dither pattern (99.4% agreement across its length).

## Getting his cape out of the way

There's another way to tell he needs a better view. When the camera hits the chest and gets pushed up against Kaeya, we can see right through his cape. The same stippled grid that made the health bar hard to see fills the picture. In a small patch at the bottom center, the edges repeat at 20 pixels across his character. At 19 pixels they don't line up at all.

BetterGI measured this on 30 of 31 such images. It missed the one where Kaeya was staggered and falling out of the picture. It didn't trigger in the 81 ordinary views of the ledge. Check limited to Kaeya within 22 units of the chest. With warm OpenCV this took about 1 ms, including the cases where the pattern was present.

With two such views he can tilt the camera to get his bearings. As usual, require a visible enemy before attacking or measured clear ground before walking.

With the slime very close, the down arrow was out of view and the bar rendered as 188 little red flecks. Yet we could see right through Kaeya's cape. Let him free the camera in that case too. This is a separate decision from counting the enemies. All keys up. You can turn the camera once, then decide what to do based on what you see. Until he can count the bars he can't attack or walk.
