"""Prepare two views of the briars on the ledge above Windrise.

Both inputs are 1920×1080 captures from Kaeya's first trip.
From the front he sees a vine crossing the lid. The chest is sunlit
when he looks back down the hill.
"""

import argparse
from pathlib import Path
from PIL import Image


def briars(approach, looking_back):
    """Store both crops at 1/6 scale in the order Kaeya sees them."""
    result = Image.new("L", (40, 72))
    for i, (source, x, y) in enumerate(((approach, 1104, 624), (looking_back, 636, 528))):
        with Image.open(source) as image:
            if image.size != (1920, 1080):
                raise ValueError("Use original captures at the game's native resolution.")
            chip = image.crop((x, y, x+240, y+216)).convert("L")
        result.paste(chip.resize((40, 36), Image.Resampling.BOX), (0, i * 36))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("approach", type=Path)
    parser.add_argument("looking_back", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    briars(args.approach, args.looking_back).save(args.output)
