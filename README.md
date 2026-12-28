# Light Lab

**See what every camera setting does to the photograph.**

Light Lab is a standalone, interactive full-frame camera simulator. One blue-hour street scene is rendered live in WebAssembly; drag, scroll, shoot, scrub or tour through it and every frame is re-rendered as you move.

![Light Lab preview](preview.png)

## Run it

```sh
bun install
bun run preview      # builds dist/ and serves it at http://127.0.0.1:4173
```

`bun run build` writes the static site to `dist/` (open it through any static server; `fetch` of the wasm needs http, not `file://`). There is no backend and no runtime dependency beyond `react` / `react-dom`.

## What you can play with

**The camera**

- **Drag the photo** — sideways zooms focal length (16–200 mm), up/down opens or closes the aperture. Hold **Shift** and drag for shutter, **Option/Alt** for ISO. Double-click balances exposure.
- **Wheel over the photo** — zoom focal length; **Shift** aperture, **Option/Alt** ISO, **Ctrl/Cmd** shutter.
- **Arrow keys** mirror the same gestures.
- **Click a focus ring** on her, the lanterns or the skyline — on the frame or in the focus-plane strip — to rack focus.
- **Lock two** of aperture / shutter / ISO: moving either locked control makes the third compensate to hold exposure. Lock all three and balance disables itself.
- **Iris** next to the exposure triangle closes as the f-number rises; the **meter**, **histogram** and **clip %** update live.

**Shoot, scrub, tour**

- **Shutter button or Space** — a curtain flash snaps, and the frame drops into a **contact sheet**. Click a captured frame to bring back its settings, focus and moment.
- **Time in frame** — drag her walk to any moment (0–8 s). **Live walk (L)** plays from wherever the slider is and wraps at the end; rain, lantern flicker and reflection sway share the same clock. The "her" hotspot rides the walker and hides while she is off-frame.
- **Focus peaking (P)** — outlines crisp in-focus edges in red, so you can watch the plane of focus move.
- **Guided tour (T)** — eight captioned stops (recipes, focus, live walk). Any click, key or the tour button takes control back.
- **Compare (C)** wipes against a balanced 50 mm f/5.6 reference.
- **Recipes (1–4)** — portrait, deep street, slow ghost, missed focus — tween smoothly into place.
- **Thirds grid (G)**, **reset (R)**, **balance (B)**, **cheat sheet (?)**, **Esc** closes the cheat sheet.

**What makes a good photo** — six craft cards (light, subject, focus, composition, moment, colour & tone). Each one reads the live camera state into a "this frame" note and carries buttons that act on the scene.

Everything respects `prefers-reduced-motion`, works from 360 px to widescreen, and has touch targets for phones.

## How it works

- `app.tsx` / `lab.css` / `index.html` — the page (React 19, no framework beyond that).
- `build.ts` — bundles the page with Bun into `dist/` and copies fonts and the wasm module.
- `optics/` — the renderer and optics math, written in Blood (a self-hosting systems language): lens model, depth of field, exposure, blur discs, grain, motion smear, plus the scene renderer itself.
- `wasm/photo.wasm` — the compiled optics module. `photo_render(out, len, bg, len, tmp, len, layer, len, focal_mm, fstop, shutter_s, iso, focus_zone, time_s)` draws a 720×480 frame and returns the clipped-pixel count; `photo_report(rep, 16, focal_mm, fstop, shutter_s, iso, focus_zone)` returns 16 floats used by the readouts and focus strip.

### Rebuilding the wasm

You only need this if you change something under `optics/`. With the Blood compiler on `PATH`:

```sh
cd optics
blood build photo --cdylib --target wasm32-unknown-unknown -o ../wasm/photo.wasm
blood test          # optics unit tests
cd ..
bun run build       # re-bundle with the fresh module
```

## Fonts

The interface uses subsets of OpenMono (Anomaly, built on Iosevka by Renzhi Li) under the SIL Open Font License — see `fonts/OpenMono-OFL.txt`.
