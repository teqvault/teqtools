# TeqFont — SDF font atlas generator (PWA)

Bakes a font into a signed-distance-field atlas that stays crisp at any
render scale — not just the one size it was baked at. Runs entirely
offline. No upload, no account.

## Run it
- **Quick**: open `index.html` in a browser (keep `jszip.min.js` beside it for ZIP export).
- **As an installable PWA**: host the folder over https, open once, then "Install app".

## Why SDF instead of a plain bitmap font
A plain bitmap font atlas is only crisp at the exact pixel size it was
rasterized at — scale it up (a big damage number, a zoomed HUD) and it
blurs or blocks up like any raster image. A signed distance field stores,
per pixel, how far that pixel is from the glyph's actual edge rather than
just "is this pixel on." An engine (or, in TeqFont's own preview, plain
Canvas 2D) can reconstruct a sharp edge from that distance value at any
scale by thresholding it — which is exactly what the sample-text preview
under the atlas demonstrates at 16px, 48px, and 160px from the same texture.

## Workflow
1. **Load a font** — drop a `.ttf`/`.otf`/`.woff` file, or use Load Font File.
2. **Pick a character set** — Basic ASCII covers most UI text; add Latin-1
   accents, or paste an exact custom list for special symbols.
3. **Tune SDF settings**:
   - **Spread** — how many pixels of distance field surround each glyph
     edge. Wider spread survives more extreme scaling before edges soften,
     at the cost of more atlas space per glyph.
   - **Glyph size** — the resolution glyphs are rasterized at before the
     distance field is computed. Higher gives a more accurate field,
     especially for fine serif detail.
4. **Generate** — the atlas renders, and a live sample-text preview appears
   underneath at three sizes so you can see the payoff immediately. Type
   your own UI copy into the preview text box to check real content.
5. **Export** — PNG atlas plus a `.fnt` (BMFont format — Unity and most
   engines already know how to import this) and/or a plain JSON with every
   glyph's rect, advance, and bearing.

## Honest limits
- This is **single-channel SDF**, not MSDF (multi-channel). It's a genuine,
  proven technique — the same one libgdx's Hiero and the original Valve SDF
  paper use — but very sharp corners on serif fonts can round off slightly
  at extreme zoom. Full MSDF fixes that, but needs the font's actual vector
  outline geometry, not just a rasterized image, which is a meaningfully
  bigger lift and out of scope here.
- Font atlases are conventionally single-page. A character set too large
  for the chosen sheet size will warn you rather than silently spill onto
  extra pages you'd have to manually stitch together.

## The math, if you're curious
Distances are computed with Felzenszwalb & Huttenlocher's exact squared
Euclidean distance transform (two separable 1D passes) — not an
approximation. Verified against hand-computed analytical distances on
synthetic test shapes before this was wired into the actual glyph pipeline.
