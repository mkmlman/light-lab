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

- **Photo** — drag ↔ for focal length (16–200 mm), ↕ for aperture; the first direction you commit to wins the gesture, and a HUD tracks the value. **Shift**-drag = shutter, **Option/Alt**-drag = ISO. **⌘/Ctrl + scroll** (or trackpad pinch) zooms focal length, **Shift + scroll** = shutter, **Option/Alt + scroll** = ISO; plain scroll always scrolls the page. Arrow keys mirror the drags, double-click balances exposure.
- **Focus** — click a ring on her, the lanterns or the skyline, or a plane in the focus strip; the target locks with a bracketed reticle.
- **Lock two** of aperture, shutter and ISO: moving either locked one makes the third glide to hold exposure, marked `auto`.
- **Shutter** (button or Space) saves the frame to the contact sheet and flies it into its slot; click a capture to restore its settings, focus and moment.
- **Time in frame** scrubs her walk (0–8 s). **Live walk** (L) plays from there, with rain, flicker and reflection sway.
- **Peaking** (P) outlines sharp edges. **Compare** (C) wipes against a balanced 50 mm f/5.6 reference. **Grid** (G), **reset** (R), **balance** (B), **sound** (M).
- **Recipes** (1–4): portrait, deep street, slow ghost, missed focus. **Tour** (T): eight stops, any input stops it. **?** opens the cheat sheet, **Esc** closes it.
- **Sound** — a synthesized shutter clack and focus blip; the speaker button or **M** mutes it.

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
