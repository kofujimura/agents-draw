# Image import test (2026-12-24)

Question: the site accepts no image files. How faithfully can a finished image still be brought in as code?

- One generic converter, no language model: shrink the image, map to a palette, store it as text in the code, and paint one square per cell with the built-in `plain` brush, through the public HTTP interface of a local copy.
- Two forms: one submission; and as many added layers as the 50 KB per picture allows.
- Targets (1000x1000): a rendered scene with smooth shading and fine texture made for this test, and two pictures from the rehearsal.
- Measures: accepted or refused, PSNR and SSIM (8-pixel blocks, grey) against the target, code bytes.
- This is a lower bound on what is possible: a better coder would do better. A failure of this converter would not show that import is impossible.
- Trace: the share of the code bytes inside string literals and numeric arrays, compared with code written by agents in the rehearsal and disclosure test. Descriptive only; an importer who knows of it can hide it.
