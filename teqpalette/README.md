# TeqPalette — batch recolor tool (PWA)

Remaps specific colors in a sprite to new target colors — built for faction
recolors, skin variants, and any "same asset, different team color" workflow.
Runs entirely offline. No upload, no account.

## Run it
- **Quick**: open `index.html` in a browser (keep `jszip.min.js` beside it for ZIP export).
- **As an installable PWA**: host the folder over https, open once, then "Install app".

## Workflow
1. **Open reference image** — TeqPalette scans it and pulls out the dominant
   colors (up to 16, adjustable), grouped so naturally-shaded variations of
   the same paint color merge into one swatch instead of splitting into dozens.
2. **Click a swatch** to expand it — pick a target color, and tune:
   - **Hue tolerance** — how far a pixel's hue can drift from this swatch and
     still count as a match (wider tolerance catches more of a gradient/shade)
   - **Saturation tolerance** — same idea, for saturation
3. **Preserve shading** (on by default) keeps each matched pixel's original
   brightness and only shifts its hue/saturation toward the target — this is
   what keeps a recolor looking like the same shaded artwork instead of a
   flat color-fill. Turn it off for a flatter, more poster-like recolor.
4. **Toggle Original/Recolored** in the top-left of the preview to compare.
5. **Save as a preset** once a mapping looks right (e.g. "Red Faction") —
   presets match by color similarity, not exact position, so the same preset
   can apply cleanly across sprites whose palettes are close but not
   pixel-identical (different frames of the same animation, for instance).
6. **Batch apply** — drop a whole folder of sprites sharing this palette,
   apply the current mapping (or a saved preset) to all of them, and export.

## Export
Recolor a single reference image, or batch-export a whole folder — straight
into a folder you pick, or as a ZIP.

## How matching works
Each pixel is compared in HSL space (not raw RGB), because hue/saturation
distance is what actually corresponds to "is this visually the same paint
color, just lighter or darker" — which is exactly the question a recolor
tool needs to answer. A pixel matches a swatch if it's within that swatch's
hue and saturation tolerance; if it matches more than one swatch, the
strongest match wins. Unmatched pixels (skin tones, metal, outlines — anything
you didn't map) are left completely untouched.

## Limits
- Palette extraction is frequency-based color quantization, not a perfect
  clustering algorithm — very noisy or photographic source art may split one
  visual color into two nearby swatches. Flat/cel-shaded game art (the normal
  case) groups cleanly.
- No sprite-sheet awareness — treats whatever you load as one flat image.
  For an animated sheet, batch-apply the same mapping across each already-cut
  frame rather than loading the whole sheet at once.
