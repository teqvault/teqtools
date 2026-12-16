# TeqPack — sprite atlas packer (PWA)

Packs a folder of loose sprite images into one or more efficient texture atlas
sheets, with trim, edge-bleed, and Unity-ready JSON metadata. Runs entirely
offline in the browser — no upload, no account.

## Run it
- **Quick**: open `index.html` in a browser (keep `jszip.min.js` beside it for ZIP export).
- **As an installable PWA**: host the folder over https (GitHub Pages works),
  open once, then "Install app". The service worker caches everything for offline use.

## Workflow
1. **Add images** — drop a folder's worth of sprites in, or pick files. Any mix of sizes works.
2. **Pack settings**:
   - **Sheet size** — `Auto (tight fit)` estimates the smallest square-ish sheet
     that fits everything and trims it to the actual used area; or pick a fixed
     power-of-2 size (256–4096) if your engine wants one and let extra sprites
     overflow onto additional sheets automatically.
   - **Padding** — space between sprites on the sheet.
   - **Bleed** — extends each sprite's edge pixels outward by N px so bilinear
     texture sampling at runtime doesn't pick up a neighboring sprite's color
     at the seams.
   - **Trim transparent padding** — crops empty space from each sprite before
     packing (denser sheets); the crop offset is recorded in the metadata so
     you can restore correct pivots/anchors in your engine.
3. **Pack atlas** — runs the packer, shows results (sheet count, dimensions,
   utilization %) and renders a live preview. Hover any sprite in the preview
   to see its name and size. Multiple sheets get tabs.
4. **Export** — PNG, JPEG, WebP, BMP, TGA, or TIFF, straight into a folder you
   pick or as a ZIP. `atlas.json` (optional) lists every sprite's rect and
   trim data per sheet.

## atlas.json format
```json
[
  {
    "file": "atlas.png",
    "width": 512, "height": 512,
    "sprites": [
      { "name": "sword", "x": 2, "y": 2, "w": 64, "h": 64,
        "trim": { "x": 4, "y": 6, "sourceWidth": 72, "sourceHeight": 76 } }
    ]
  }
]
```
`trim` is `null` when trimming was off. When present, `sourceWidth`/`sourceHeight`
are the original sprite's untrimmed dimensions and `x`/`y` are where the
trimmed content started inside that original — enough to reconstruct the
original pivot offset in an importer script.

## Packing algorithm
First-fit decreasing height (shelf packing): sprites are sorted tallest-first
and placed left-to-right in rows, wrapping to a new row when one won't fit
and a new sheet when a row won't fit vertically. It's simpler than a full
MaxRects packer but reliable and fast, and gives solid utilization (typically
70–85%) for icon and sprite-sheet style assets. Rotation isn't supported yet —
every sprite packs at its original orientation.

## Limitations
- No sprite rotation (yet) — a 90°-rotated fit sometimes packs tighter, but
  isn't implemented in this version.
- Very large sprite counts (many hundreds+) on `Auto` mode may take a moment
  to compute; fixed sheet sizes are faster since there's no area-estimation step.
