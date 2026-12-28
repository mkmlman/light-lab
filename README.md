# Light Lab

**See what every camera setting does to the photograph.**

Live: **https://mkmlman.github.io/light-lab/**

An interactive full-frame camera simulator. One blue-hour street is rendered live in WebAssembly: change a setting and the photograph is redrawn as you move.

![Light Lab](preview.png)

## Run locally

```sh
bun install
bun run preview   # builds dist/ and serves http://127.0.0.1:4173
```

`bun run build` writes the static site to `dist/`. Serve it over http (not `file://` — the wasm is fetched). There is no backend and no runtime dependency beyond React.

## Controls

**On the photo**

- Drag sideways for focal length (16–200 mm), up/down for aperture. Hold **Shift** for shutter, **Option/Alt** for ISO. Double-click balances exposure.
- Wheel: focal length. **Shift** + wheel: aperture. **Option/Alt** + wheel: ISO. **Ctrl/Cmd** + wheel: shutter.
- Arrow keys do the same as the drags.
- Click a focus ring — her, the lanterns, the skyline — or a plane in the focus strip to rack focus.
- **Lock two** of aperture, shutter and ISO: moving either locked control makes the third compensate to hold exposure. Lock all three and balance disables itself.
- **Shutter** (button or Space) captures the frame into the contact sheet. Click a capture to restore its settings, focus and moment.
- **Time in frame** scrubs her walk from 0 to 8 s. **Live walk** (L) plays from the scrubber position, with rain, lantern flicker and reflection sway on the same clock.
- **Peaking** (P) outlines in-focus edges in red. **Compare** (C) wipes against a balanced 50 mm f/5.6 reference. **Thirds grid** (G), **reset** (R), **balance** (B).
- **Recipes** (1–4): portrait, deep street, slow ghost, missed focus, each with a rendered preview.
- **Tour** (T): eight captioned stops; any click or key stops it. **?** opens the cheat sheet, **Esc** closes it.

The six cards under **What makes a good photo** read the current camera state into a live "this frame" note and carry buttons that act on the scene. Reduced-motion preferences are respected, and the layout works from 360 px up.

## How it works

| Path | What it is |
| --- | --- |
| `app.tsx`, `lab.css`, `index.html` | The page: React 19, no other UI libraries. |
| `build.ts` | Bundles the page with Bun into `dist/`, copies fonts and wasm. |
| `optics/` | Renderer and optics math in Blood (a self-hosting systems language): lens model, depth of field, exposure, blur, grain, motion smear, scene drawing. |
| `wasm/photo.wasm` | Prebuilt 38.7 KiB module; no extra toolchain is needed to run the site. |
| `fonts/` | OpenMono subsets (SIL OFL, see `fonts/OpenMono-OFL.txt`). |

`photo_render(out, len, bg, len, tmp, len, layer, len, focal_mm, fstop, shutter_s, iso, focus_zone, time_s)` draws a 720×480 frame into linear memory and returns the clipped-pixel count. `photo_report(rep, 16, focal_mm, fstop, shutter_s, iso, focus_zone)` fills 16 floats used by the readouts and the focus strip.

### Changing the optics

Only needed if you edit `optics/`. With a Blood compiler on `PATH`:

```sh
cd optics
blood build photo --cdylib --target wasm32-unknown-unknown -o ../wasm/photo.wasm
blood test
cd .. && bun run build
```

## Deploy

Pushes to `main` build `dist/` on GitHub Actions and publish it to GitHub Pages (`.github/workflows/pages.yml`).
