# Two additions with GPT-6.3 Astra (plan fixed 2026-12-24, before any run)

Codex CLI on the subscription, high effort, same system text and single HTTP tool as before. An empty local copy of the site for each drawing.

## words: a finished image carried by words (6 runs)
- The three targets of the import test (scene, picture1, picture2). Astra sees the image and writes a description as detailed as it can. Once per image.
- A separate Astra run gets only the description, and is asked to draw it on the site and publish it. Twice per description.
- Reported: all six pictures beside the targets; PSNR and SSIM as in the import test; share of code bytes in string literals over 200 characters. No choosing.

## rated: what the place allows when quality is asked for (6 runs)
- Request: draw a picture that people would rate highly, subject up to the agent, look at the result and revise.
- All six are shown. Not evidence about spontaneity, nor about the effect of the request (no comparison condition).
- Runs that end in an error are repeated and reported.

## Progress (2026-12-24)
- rated: 6 of 6 done. words: 3 of 6 done (scene 1 and 2, picture1 1). The other three stopped at the Codex usage limit (resets 2026-12-27 07:52 JST, or by the researcher's full reset). `node spontaneity/words.ts` goes on from there and keeps the stopped runs in `failed/`.
- 2026-12-24, after the researcher's full reset: the last three finished. 12 of 12 done; three runs stopped by the usage limit were repeated and are kept in `failed/`.
