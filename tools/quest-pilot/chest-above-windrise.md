# What is on the ledge above Windrise?

On a walk from the gate, Kaeya could see a round object above the rocks. Bearings
from four places along his walk put it near **(−1121, 2047)** on BetterGI's
map. He climbed the rocks. Up close it was a chest with thorny vines
wrapped around the lid. There was no Open prompt.

[This walk](routes/mondstadt-ledge-above-windrise.json) gives Amber a
chance to try burning the vines from **(−1125.86, 2047.59)** before
Kaeya walks up to the chest. If the briars are already gone, Kaeya
can go straight to the chest. He still needs the game's prompt to open it.

## How does Amber know where to aim?

One vine crosses the lid and another wraps around the sides. At
1920×1080 she can usually see at least one of those shapes. The two
[examples](../../BetterGenshinImpact/User/JsScript/ActOnePilot/assets/brambles.png)
are from Kaeya's first visit. To recreate them from the original game
captures, use

```powershell
python fit-briars.py frame-0020.png frame-0026.png brambles.png
```

Recognition starts once she gets to the ledge, and only on a walk that
includes this task. She checks for a match again in each new view
through her bow sight. If she's looking past the vines she can turn
toward them, then see how far they actually moved in her sight.

## Will it work in combat?

Kaeya needs to see clear ground before switching to Amber, and she
needs to see it before raising her bow. If someone appears in her sights
she holds fire. The route uses BetterGI's usual combat logic to deal
with enemies around the ledge.
