# Light Lab

**See what every camera setting does to the photograph.**

**[mkmlman.github.io/light-lab](https://mkmlman.github.io/light-lab/)**

One blue-hour street rendered live in WebAssembly. Drag, pinch or shoot the photo and every camera setting — focal length, aperture, shutter, ISO, focus — redraws it as you move.

![Light Lab](preview.jpg)

## Run

```sh
bun install
bun run preview   # build dist/ and serve at http://127.0.0.1:4173
```

`bun run build` writes a static `dist/`. Serve it over http, not `file://` (the wasm is fetched).

## Controls

- **Photo** — drag ↔ for focal length (16–200 mm), ↕ for aperture; the first direction you commit to wins the gesture, and a HUD tracks the value plus how far you've turned from where you started. **Shift**-drag = shutter, **Option/Alt**-drag = ISO. **⌘/Ctrl + scroll** (or trackpad pinch) zooms focal length, **Shift + scroll** = shutter, **Option/Alt + scroll** = ISO; plain scroll always scrolls the page. On touch, two fingers pinch for focal length and slide ↕ for aperture. Arrow keys mirror the drags, double-click balances exposure. Where supported, detents, locks and the shutter land with a faint haptic tick.
- **Sliders** — every step lands with a detent tick, a tick-mark pulse and a floating value label; a ghost notch marks the default. Double-click one to reset it; with a slider focused, scroll over it to nudge a stop. Pushing past a limit denies with a short HUD message, and a control currently owned by auto exposure wiggles and says so instead of moving.
- **Focus** — click a ring on her, the lanterns or the skyline, or click/drag along the depth strip; the strip shows each plane's distance and blur disc, and hovering a plane rings its matching hotspot. The reticle micro-hunts when you refocus. **Peaking** (P) outlines sharp edges; **Grid** (G) adds rule-of-thirds.
- **Exposure modes & locks** — choose **M**, **P**, **A** (`f`-stop) or **S** (shutter) in the exposure triangle. P shifts the pair around the control you turn; A holds shutter while aperture and ISO stay yours; S holds aperture while shutter and ISO stay yours — ISO is always settable, and the camera only rescues at the ends of the scale. Lock two of aperture, shutter and ISO; a link joins them and moving either makes the third glide to hold exposure (`auto`). A third lock is refused: one control always stays free.
- **Metering & histogram** — **eval**, **center** or **spot** metering. Hover a mode to preview its reading as a second needle; the spot reticle is sized to match and carries a live local tone swatch and EV readout — drag it, arrow-key it, or double-click to recentre. Switching to center pulses the falloff overlay. Click the meter (or **B**, or double-click the photo) to balance exposure; the needle overshoots and settles. Click `clip %` or the histogram (or **Z**) for zebra stripes over blown highlights, and hover a histogram bar to isolate matching tones on the photo. Hover the readout rows to trace focal length (with a 50 mm reference crop), depth of field, blur discs or motion in the frame.
- **Film looks** — neutral, mono, tungsten or faded; applied live to the rendered frame.
- **Compare** (C) wipes against a balanced 50 mm f/5.6 reference. Drag the grip, double-click it (or the photo) to recentre, or nudge the split with ←/→. Chips show EV and blur against the reference.
- **Shutter, contact sheet & briefs** — **Shutter** (button or Space) saves the frame to the contact sheet and flies it into its slot. **Click** a print to restore its settings, focus and moment; **hold** it (or press **E** on a focused print) to peek full-frame; **↓** saves a PNG named from its EXIF; the share button copies a link to it; **✕** removes it. **Clear** removes all prints, and both single deletes and Clear can be undone (toast action or **⌘/Ctrl+Z**). The sheet survives a refresh in this tab. **Photo briefs** are six live challenges: pick one with the dots, match the hint, and shoot to earn it — the card glows, the shutter nudges, and the print gets a rotated ink stamp.
- **Time in frame** scrubs her walk (0–8 s, double-click returns to 0). **Live walk** (L) plays from the scrubbed moment and eases out on pause, with rain, flicker and reflection sway. The synthesized rain bed and its volume live in the cheat-sheet footer; both persist.
- **Lab notes** (N) show a quiet critique of the current frame. When there's a suggested fix, click the chip to glide the controls to it — locks and auto exposure are respected, hovering previews the change, and an applied fix turns into a checkmark.
- **Sharing & clean frame** — **Share** copies a link to this exact frame; clicking the EXIF chip copies the EXIF; **QR** opens a scannable code for the frame with the URL, copy, native share and save-SVG actions. Copies flash inline on the button instead of raising a toast. **Clean frame**: hold **V** to hide every overlay, or click the eye button to lock the clean frame; **Esc** exits the lock.
- **Own it offline** — the page is a PWA: an **install** button appears when the browser offers one, an offline chip shows while you're disconnected, and a toast offers a reload when a new service worker is waiting. The last setup is remembered on reload and live state lives in the URL hash.
- **Undo / redo** — **⌘/Ctrl+Z** undoes and **⇧⌘Z** (or Ctrl+Y) redoes settings, focus, time and prints, coalescing drags into single steps.
- **Recipes & tour** — **Recipes** (1–4): portrait, deep street, slow ghost, missed focus — click to load, or hold / press **E** on a focused card to preview first. **Tour** (T) runs eight stops with a spotlight on each target, clickable step dots, pause/resume, and pauses whenever you touch anything; completion is remembered and the tour can be replayed from the cheat sheet. **?** opens the cheat sheet generated from one shared shortcut registry, with sound/rain controls and tour replay; **Esc** closes it.

## Files

- `app.tsx`, `lab.css`, `index.html`, `icon.svg`, `manifest.webmanifest` — the page (React 19) and its PWA manifest; `icon-192.png` / `icon-512.png` are the install icons.
- `build.ts` — Bun bundle → `dist/`; injects the wasm hash into the HTML preload and a whole-build hash into the service worker cache name.
- `sw.js` — service worker for offline repeat visits (network-first page, stale-while-revalidate assets) and update notifications.
- `optics/` — the renderer in Blood: lens model, depth of field, exposure, blur, grain, motion, scene.
- `wasm/photo.wasm` — prebuilt 38.7 KiB module; no extra toolchain needed to run.
- `.github/workflows/pages.yml` — typechecks, builds and deploys to GitHub Pages on every push to `main`.
- `fonts/` — OpenMono subsets, SIL OFL (`fonts/OpenMono-OFL.txt`).

### Rebuilding the optics wasm

With a Blood compiler on `PATH`:

```sh
cd optics
blood build photo --cdylib --target wasm32-unknown-unknown -o ../wasm/photo.wasm
blood test
cd .. && bun run build
```
