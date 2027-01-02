"""Fit the Dendro detector using two original 1920x1080 Windrise views."""
from argparse import ArgumentParser
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import white_tophat


def symbol(path, left, bar_y, col, row):
    """Extract the symbol's bright strokes above the visible end of the bar."""
    with Image.open(path) as scene:
        chip = scene.convert('RGB').crop((left, bar_y-74, left+72, bar_y-12))
    r, g, b = np.moveaxis(np.asarray(chip, dtype=int), 2, 0)
    strokes = white_tophat(np.maximum(0, np.minimum(r, g) - b), size=5)
    return strokes[row:row+30, col:col+36]


def main():
    """Save the matched filter as a grayscale PNG for OpenCV."""
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('walk', type=Path, help='Folder with frames 184 and 194.')
    parser.add_argument('model', type=Path, help='Where to write the PNG.')
    args = parser.parse_args()

    before = symbol(args.walk/'frame-0184.png', 507, 511, col=15, row=15)
    turning = symbol(args.walk/'frame-0194.png', 818, 511, col=12, row=18)
    strokes = before + turning
    model = np.rint(255 * strokes / strokes.max()).astype('uint8')
    Image.fromarray(model).save(args.model, 'PNG', optimize=True)


if __name__ == '__main__':
    main()
