# TeqStore — store listing asset generator (PWA)

Generates the assets Google Play actually requires for a store listing,
from your own source art. Runs entirely offline — no upload, no account.

## Run it
- **Quick**: open `index.html` in a browser (keep `jszip.min.js` beside it for ZIP export).
- **As an installable PWA**: host the folder over https, open once, then "Install app".

## Tabs

### App Icon
Drop one square master icon (1024×1024 recommended). Generates:
- **Hi-res icon** (512×512) — goes straight into Play Console's store listing
- **Adaptive foreground/background** (432×432 each) — for `res/mipmap-anydpi-v26`
  in Android Studio. If you don't have separate layers, TeqStore auto-builds a
  safe-zone-respecting split (icon content inset to the documented 66% safe
  zone, background color sampled from the source) — functional, but a real
  designed split will usually look better; check the preview before shipping.
- **Legacy launcher sizes** (48–192px), optional, for manual mipmap placement

The preview shows a dashed safe-zone circle — content inside it survives every
launcher mask shape (circle, squircle, rounded square); content outside may
get cropped depending on the device.

### Feature Graphic
Drop any source image, drag to reposition, zoom to fill — exports exactly
**1024×500**, flattened (no alpha), which is Google Play's one fixed
requirement here.

### Screenshots
Drop your existing screenshots. Each gets validated against Google Play's
actual rules — **not** a fixed size, since Play doesn't require one:
- Shorter side: 320–3840px
- Aspect ratio: no more than 2:1 on the long side

Anything that fails gets a plain-language reason. Auto-fix handles all three
failure modes correctly:
- **Ratio too extreme** → pads the short side (letterbox, using a color
  sampled from the image's own edge) so no original content is cropped
- **Too small** → scales up
- **Too large** → scales down

### Text Limits
Title (30 chars), short description (80), full description (4000) with live
character counters. Validates length only — it won't write your copy or check
for policy violations.

## Honest limits
- Covers **Google Play** only for now — Apple's screenshot size matrix is
  much more rigid (exact per-device-class dimensions) and changes more often
  with new device releases, so it's deliberately out of scope here rather
  than risk shipping stale numbers.
- Google's own limits can change — this tool reflects long-stable,
  well-documented values, but double-check Play Console at submission time.
- The auto-adaptive-icon split is a reasonable default, not a substitute for
  a deliberately designed foreground/background pair.
