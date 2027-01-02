"""Learn a small matched filter over high-contrast strokes.

The thin grey text includes the background in the image. Align
the different observations by their ink before averaging them.
Use only the nameplate, leaving out the Cryo effect and red bar.
"""
import argparse
from pathlib import Path

import numpy as np
from scipy import ndimage
from PIL import Image

W, H = 38, 15


def lettering(patches):
    """Isolate the pale strokes in native RGB image crops."""
    # A white top hat makes the pale strokes stand out against
    # the fence as well as the brightly lit grass.
    gray = patches.min(axis=3)
    background = ndimage.grey_opening(gray, size=(1,5,5), mode="nearest")
    return np.minimum(gray - background, 60).astype('float32')


def normalize(windows):
    """Flatten, center and normalize one or more nameplates."""
    vectors = windows.reshape(*windows.shape[:-2], W*H).copy()
    vectors -= vectors.mean(axis=-1, keepdims=True)
    return vectors / np.maximum(np.linalg.norm(vectors, axis=-1, keepdims=True),1)


def fit(ink, reference):
    """Align clear badges of the same size and average their normalized ink."""
    views = np.lib.stride_tricks.sliding_window_view(ink, (H,W), axis=(1,2))
    samples = normalize(views[:,7:16,15:27]).reshape(len(ink),-1,W*H)
    # Start with a sharply printed label on a dark background.
    template = normalize(ink[reference,11:11+H,19:19+W])
    for _ in range(5):
        best = np.argmax(samples @ template, axis=1)
        template = samples[np.arange(len(samples)),best].mean(axis=0)
        template /= np.linalg.norm(template)
    return template


def score(ink, model):
    """Try the alignments used in-game for a badge above this red tip."""
    views = np.lib.stride_tricks.sliding_window_view(ink, (H,W), axis=(1,2))
    scores = normalize(views[:,7:16,15:27]) @ model
    return scores.max(axis=(1,2))


def quantize(t):
    """Encode the filter for OpenCV to load as a grayscale template."""
    return np.rint((t - t.min())*255/(t.max()-t.min())).astype('uint8').reshape(H,W)


def read_chips(path):
    """Read batches of 80 x 36 native RGB crops around the measured red tip."""
    a = np.load(path, allow_pickle=False)
    if a.shape[1:] != (36, 80, 3) or a.dtype != np.uint8 or not len(a):
        raise ValueError('Expected non-empty uint8[N,36,80,3] array of RGB crops')
    return a


def main():
    """Fit a template, save it and optionally print held-out scores in file order."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('training', type=Path, help='RGB crops of clear badges in a .npy file')
    parser.add_argument('output', type=Path, help='Path for the learned PNG')
    parser.add_argument('--reference', type=int, required=True, help='Sharp example in the training batch')
    parser.add_argument('--evaluate', type=Path, help='Optional held-out crops in the same format')
    args = parser.parse_args()

    ink = lettering(read_chips(args.training))
    weights = quantize(fit(ink, args.reference))
    Image.fromarray(weights).save(args.output)
    if args.evaluate:
        test = lettering(read_chips(args.evaluate))
        model = normalize(weights.astype('float32'))
        for result in score(test, model):
            print(f'{result:.4f}')


if __name__ == '__main__':
    main()
