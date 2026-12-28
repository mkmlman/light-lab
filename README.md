# Light Lab

**See what every camera setting does to the photograph.**

**[mkmlman.github.io/light-lab](https://mkmlman.github.io/light-lab/)**

One blue-hour street rendered live in WebAssembly. Drag, scroll or shoot the photo and every camera setting — focal length, aperture, shutter, ISO, focus — redraws it as you move.

![Light Lab](preview.jpg)

## Run

```sh
bun install
bun run preview   # build dist/ and serve at http://127.0.0.1:4173
```

`bun run build` writes a static `dist/`. Serve it over http, not `file://` (the wasm is fetched).

## Controls

- **Photo** — drag ↔ for focal length (16–200 mm), ↕ for aperture. **Shift** = shutter, **Option/Alt** = ISO. Wheel does the same (⌃/⌘ = shutter), arrow keys mirror the drags, double-click balances exposure.
- **Focus** — click a ring on her, the lanterns or the skyline, or a plane in the focus strip.
- **Lock two** of aperture, shutter and ISO: moving either locked one makes the third compensate to hold exposure.
- **Shutter** (button or Space) saves the frame to the contact sheet; click a capture to restore its settings, focus and moment.
- **Time in frame** scrubs her walk (0–8 s). **Live walk** (L) plays from there, with rain, flicker and reflection sway.
- **Peaking** (P) outlines sharp edges. **Compare** (C) wipes against a balanced 50 mm f/5.6 reference. **Grid** (G), **reset** (R), **balance** (B).
- **Recipes** (1–4): portrait, deep street, slow ghost, missed focus. **Tour** (T): eight stops, any input stops it. **?** opens the cheat sheet, **Esc** closes it.

The six cards under **What makes a good photo** read the live camera state into a "this frame" note and act on the scene.

## Files

- `app.tsx`, `lab.css`, `index.html` — the page (React 19).
- `build.ts` — Bun bundle → `dist/`.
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
