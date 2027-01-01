# Comparing bow-control reads

The trial can save an enlarged OCR pass when the pilot already sees
Amber's R control. Add `--compare-bow-controls` to an existing
GPU-advised combat patrol. Omit it to keep the usual behavior. It adds no
combat actions.

Only captures requested inside an aimed tower volley are eligible. The
full screen must identify the patrol account and a single R hint below
the bow-exit icon, with no conflicting controls. BetterGI checks that
both the cyan exit icon and the central reticle are visible in that same
image. Currently this check supports only 1920 × 1080.

On the first eligible capture the pilot reads the enlarged crop as well.
On the next it uses the R hint from the screen read alone. It alternates
for the rest of the run. If the merged crop ever contradicts the original
reading on a comparison frame, the pilot uses normal OCR for the rest
of that run. An older BetterGI host also keeps normal OCR.

## Measuring a live improvement

First get through consecutive laps with the trial off. Keep the same build,
model, shot timing and other trial flags when turning it on.

Within each fight, compare `screen` and `comparison` samples in
`timings.bowControlSource`. A `crop` sample had too little evidence to join
the comparison. A `mismatch` disables the fast path. Review its recorded
frame before any further trial.

Compare both `controlOcrMs` and elapsed time from capture to the next
actual input. An improvement should still be visible at the controller.
Check hits, enemy defeat, arrival at Katheryne, return to the gate and
an uninterrupted start to the next lap.
