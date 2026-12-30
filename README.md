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

- **Photo** — drag ↔ for focal length (16–200 mm), ↕ for aperture; the first direction you commit to wins the gesture, and a HUD tracks the value plus how far you've turned from where you started. **Shift**-drag = shutter, **Option/Alt**-drag = ISO. **⌘/Ctrl + scroll** (or trackpad pinch) zooms focal length, **Shift + scroll** = shutter, **Option/Alt + scroll** = ISO; plain scroll always scrolls the page. Arrow keys mirror the drags, double-click balances exposure.
- **Sliders** — every step lands with a detent tick, a tick-mark pulse and a floating value label. Double-click one to reset it; with a slider focused, scroll over it to nudge a stop. The aperture thumb carries a notch.
- **Focus** — click a ring on her, the lanterns or the skyline, or click/drag along the depth strip; the strip shows each plane's distance and blur disc, and the reticle reads the focus distance.
- **Locks** — lock two of aperture, shutter and ISO; a link joins them, and moving either one makes the third glide to hold exposure (`auto`). A third lock is refused: one control always stays free.
- **Meter & histogram** — click the meter (or **B**, or double-click the photo) to balance exposure; the needle overshoots and settles. Click `clip %` or the histogram (or **Z**) for zebra stripes over blown highlights. The meter names whichever control is compensating.
- **Compare** (C) wipes against a balanced 50 mm f/5.6 reference. Drag the grip, double-click it (or the photo) to recentre, or nudge the split with ←/→. Chips show EV and blur against the reference.
- **Shutter** (button or Space) saves the frame to the contact sheet and flies it into its slot. **Click** a print to restore its settings, focus and moment; **hold** it to peek full-frame; **↓** saves a PNG named from its EXIF; **✕** removes it. **Clear** removes all prints with a six-second undo.
- **Time in frame** scrubs her walk (0–8 s, double-click returns to 0). **Live walk** (L) plays from the scrubbed moment and eases out on pause, with rain, flicker and reflection sway.
- **Peaking** (P) outlines sharp edges. **Grid** (G), **reset** (R), **balance** (B), **sound** (M). **Share** copies a link that reopens this exact frame; clicking the EXIF chip copies the EXIF. The last setup is remembered on reload and live state lives in the URL hash.
- **Recipes** (1–4): portrait, deep street, slow ghost, missed focus — click to load, hold to preview first. **Tour** (T): eight stops, any input stops it. **?** opens the cheat sheet (with a sound-volume slider), **Esc** closes it.
- **Sound** — synthesized shutter, detents, latches, paper, thunk, deny and settle; the speaker button or **M** mutes, and the cheat sheet holds the volume. Boot plays a one-time aperture reveal, skipped under reduced motion.

## Files

- `app.tsx`, `lab.css`, `index.html`, `icon.svg` — the page (React 19).
- `build.ts` — Bun bundle → `dist/`; injects the wasm hash into the HTML preload and the service worker cache name.
- `sw.js` — service worker for offline repeat visits (network-first page, stale-while-revalidate assets).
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
