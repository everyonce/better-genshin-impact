"""Prepare day and night views of the briars on the ledge above Windrise.

Use 1920×1080 images from the day and night walks and Amber's bow sight.
From the front he sees a vine crossing the lid. The chest is sunlit
when he looks back down the hill.
"""

import argparse
from pathlib import Path
from PIL import Image


def briars(approach, looking_back, night, bow, looking_down, aimed):
    """Store each view at 1/6 scale. Store the crown at 1/12 since the bow magnifies it."""
    result = Image.new("L", (40, 216))
    poses = [(approach, 1104, 624, 6), (looking_back, 636, 528, 6),
             (night, 1092, 552, 6), (bow, 900, 480, 12),
             (looking_down, 1080, 462, 6), (aimed, 900, 396, 12)]
    for i, (source, x, y, scale) in enumerate(poses):
        with Image.open(source) as image:
            if image.size != (1920, 1080):
                raise ValueError("Use original captures at the game's native resolution.")
            chip = image.crop((x, y, x+40*scale, y+36*scale)).convert("L")
        result.paste(chip.resize((40, 36), Image.Resampling.BOX), (0, i * 36))
    # Reduce luminance to 64 levels.
    return result.point(lambda p: (p//4)*4)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("approach", type=Path)
    parser.add_argument("looking_back", type=Path)
    parser.add_argument("night", type=Path)
    parser.add_argument("bow", type=Path)
    parser.add_argument("looking_down", type=Path)
    parser.add_argument("aimed", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    briars(args.approach, args.looking_back, args.night, args.bow, args.looking_down, args.aimed).save(args.output)
