import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent } from "react"
import { createRoot } from "react-dom/client"

declare const __PHOTO_REV__: string

// ---------------------------------------------------------------------------
// Camera settings. One index step is one stop (or one listed setting).

const W = 720
const H = 480
const PIXELS = W * H
const SLOTS = PIXELS * 4
const SCENE_EV = 64 // 2^6: a blue-hour street exposed to taste

const FOCALS = [16, 24, 35, 50, 85, 135, 200] as const
const APERS = [1.4, 2, 2.8, 4, 5.6, 8, 11, 16, 22] as const
const SHUTTERS = [1 / 2000, 1 / 1000, 1 / 500, 1 / 250, 1 / 125, 1 / 60, 1 / 30, 1 / 15, 1 / 8, 1 / 4, 1 / 2, 1] as const
const ISOS = [100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600] as const

const SHUTTER_LABELS = ["1/2000 s", "1/1000 s", "1/500 s", "1/250 s", "1/125 s", "1/60 s", "1/30 s", "1/15 s", "1/8 s", "1/4 s", "1/2 s", "1 s"]
const SHUTTER_SHORT = ["1/2000", "1/1000", "1/500", "1/250", "1/125", "1/60", "1/30", "1/15", "1/8", "1/4", "1/2", "1"]
const APER_LABELS = ["f/1.4", "f/2", "f/2.8", "f/4", "f/5.6", "f/8", "f/11", "f/16", "f/22"]
const ZONES = ["her", "lanterns", "skyline"] as const

type Idx = { fl: number; ap: number; sh: number; iso: number }
type IdxKey = "ap" | "sh" | "iso"
type Locks = Record<IdxKey, boolean>
const IDX_KEYS: IdxKey[] = ["ap", "sh", "iso"]
const LENGTHS: Record<IdxKey, number> = { ap: APERS.length, sh: SHUTTERS.length, iso: ISOS.length }
const LOCK_NAMES: Record<IdxKey, string> = { ap: "aperture", sh: "shutter", iso: "ISO" }
const NO_LOCKS: Locks = { ap: false, sh: false, iso: false }

const DEFAULT_IDX: Idx = { fl: 3, ap: 2, sh: 4, iso: 4 } // 50mm · f/2.8 · 1/125 · ISO 1600

type Recipe = { id: string; name: string; note: string; idx: Idx; zone: number }
const RECIPES: Recipe[] = [
  { id: "portrait", name: "portrait", note: "85mm · f/1.4 · 1/250 · ISO\u00A0800", idx: { fl: 4, ap: 0, sh: 3, iso: 3 }, zone: 0 },
  { id: "street", name: "deep street", note: "24mm · f/8 · 1/60 · ISO\u00A06400", idx: { fl: 1, ap: 5, sh: 5, iso: 6 }, zone: 0 },
  { id: "ghost", name: "slow ghost", note: "50mm · f/2.8 · 1/8 · ISO\u00A0100", idx: { fl: 3, ap: 2, sh: 8, iso: 0 }, zone: 0 },
  { id: "missed", name: "missed focus", note: "135mm · f/1.4 · 1/250 · ISO\u00A0800", idx: { fl: 5, ap: 0, sh: 3, iso: 3 }, zone: 1 },
]

const HER_LEFT = 34.5 // percent of frame width, where she starts each walk
const SCENE_RATE = 0.6 // scene time runs at 60%: a strolling walk, a longer timeline
const WALK_PX_PER_S = 1.25 * SCENE_RATE * (480 * 0.62 / 1.7) // her stride across the frame, px/s
const WALK_CYCLE = 1060 / WALK_PX_PER_S // seconds for one full crossing
const walkerX = (time: number) => (((0.345 * W + time * WALK_PX_PER_S + 170) % 1060) + 1060) % 1060 - 170
const BASE_IDX: Idx = { fl: 3, ap: 4, sh: 5, iso: 5 } // reference: 50mm · f/5.6 · 1/60 · ISO 3200
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x))

function actual(i: Idx) {
  return { focal: FOCALS[i.fl]!, fstop: APERS[i.ap]!, shutter: SHUTTERS[i.sh]!, iso: ISOS[i.iso]! }
}
function evOf(i: Idx) {
  const s = actual(i)
  return Math.log2((s.iso / 100) * s.shutter * SCENE_EV / (s.fstop * s.fstop))
}
const sameIdx = (a: Idx, b: Idx) => a.fl === b.fl && a.ap === b.ap && a.sh === b.sh && a.iso === b.iso

/** Re-balance exposure to 0 EV. Fixed keys stay put; the free ones search every combination. */
function balanceIdx(idx: Idx, fixed: Partial<Record<IdxKey, boolean>>): Idx {
  const free = IDX_KEYS.filter(k => !fixed[k])
  if (!free.length) return idx
  const cur: Idx = { ...idx }
  let best: Idx = idx
  let bestScore = Infinity
  const rec = (j: number) => {
    if (j === free.length) {
      const err = Math.abs(evOf(cur))
      const steps = Math.abs(cur.ap - idx.ap) + Math.abs(cur.sh - idx.sh) + Math.abs(cur.iso - idx.iso)
      const score = err + steps * 0.0015
      if (score < bestScore - 1e-9) {
        bestScore = score
        best = { ...cur }
      }
      return
    }
    const k = free[j]!
    for (let v = 0; v < LENGTHS[k]; v++) {
      cur[k] = v
      rec(j + 1)
    }
  }
  rec(0)
  return best
}

const fmtEv = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)} EV`
const fmtM = (d: number) => (d >= 900 ? "∞" : d >= 20 ? `${Math.round(d)} m` : `${d.toFixed(1)} m`)
const fmtPx = (p: number) => `${p.toFixed(1)} px`
const exifOf = (i: Idx) => `${FOCALS[i.fl]}mm · ${APER_LABELS[i.ap]} · ${SHUTTER_SHORT[i.sh]} · ISO ${ISOS[i.iso]}`
const toneOf = (ev: number) => (ev > 0.9 ? "over" : ev < -0.9 ? "under" : "ok") as "ok" | "over" | "under"
const TONE_WORD = { ok: "balanced", over: "too bright", under: "too dark" } as const

// ---------------------------------------------------------------------------
// Wasm optics module.

type Report = {
  fov: number; dist: number; focusDist: number; dofNear: number; dofFar: number
  herBlur: number; lanternBlur: number; skyBlur: number; ev: number
  motion: number; grain: number; dofSpan: number; skyDist: number
}

type PhotoWasm = {
  memory: WebAssembly.Memory
  bytes: Uint8Array
  out: number
  rep: number
  render: (focal: number, fstop: number, shutter: number, iso: number, zone: number, time: number) => number
  report: (focal: number, fstop: number, shutter: number, iso: number, zone: number) => number
}

let photoPromise: Promise<PhotoWasm> | null = null
function loadPhoto(): Promise<PhotoWasm> {
  if (!photoPromise) {
    photoPromise = (async () => {
      const res = await fetch(`./photo.wasm?v=${__PHOTO_REV__}`)
      if (!res.ok) throw new Error("photo.wasm is missing")
      const { instance } = await WebAssembly.instantiate(await res.arrayBuffer(), {})
      const e = instance.exports as unknown as {
        memory: WebAssembly.Memory
        blood_alloc: (bytes: number, align: number) => number
        photo_render: (o: number, ol: number, bg: number, bl: number, tmp: number, tl: number, layer: number, ll: number, fl: number, fs: number, t: number, iso: number, zone: number, time: number) => number
        photo_report: (rep: number, len: number, fl: number, fs: number, t: number, iso: number, zone: number) => number
      }
      const alloc = (bytes: number) => e.blood_alloc(bytes, 16) >>> 0
      const out = alloc(SLOTS)
      const bg = alloc(SLOTS * 4)
      const tmp = alloc(SLOTS * 4)
      const layer = alloc(SLOTS * 4)
      const rep = alloc(64)
      const mem = e.memory
      return {
        memory: mem,
        bytes: new Uint8Array(mem.buffer, out, SLOTS),
        out,
        rep,
        render: (focal, fstop, shutter, iso, zone, time) =>
          e.photo_render(out, SLOTS, bg, SLOTS, tmp, SLOTS, layer, SLOTS, focal, fstop, shutter, iso, zone, time),
        report: (focal, fstop, shutter, iso, zone) => e.photo_report(rep, 16, focal, fstop, shutter, iso, zone),
      }
    })()
  }
  return photoPromise
}

function readReport(w: PhotoWasm, idx: Idx, zone: number): Report {
  const s = actual(idx)
  w.report(s.focal, s.fstop, s.shutter, s.iso, zone)
  const f = new Float32Array(w.memory.buffer, w.rep, 16)
  return {
    fov: f[0]!, dist: f[1]!, focusDist: f[2]!, dofNear: f[3]!, dofFar: f[4]!,
    herBlur: f[6]!, lanternBlur: f[7]!, skyBlur: f[8]!, ev: f[10]!,
    motion: f[11]!, grain: f[12]!, dofSpan: f[13]!, skyDist: f[15]!,
  }
}

const PLACEHOLDER: Report = {
  fov: 39.6, dist: 5.712, focusDist: 5.712, dofNear: 4.8, dofFar: 7.1,
  herBlur: 0, lanternBlur: 2.8, skyBlur: 2.3, ev: 0.08,
  motion: 1.75, grain: 0.042, dofSpan: 2.3, skyDist: 55.712,
}

// ---------------------------------------------------------------------------
// Tiny synthesized camera sounds (Web Audio; created only after a gesture).

type SoundKind = "shutter" | "focus"
let audioCtx: AudioContext | null = null
let noiseBuf: AudioBuffer | null = null

function audio(): AudioContext | null {
  try {
    if (!audioCtx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctor) return null
      audioCtx = new Ctor()
    }
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {})
    return audioCtx
  } catch { return null }
}

function noise(ctx: AudioContext) {
  if (!noiseBuf || noiseBuf.sampleRate !== ctx.sampleRate) {
    noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.25), ctx.sampleRate)
    const d = noiseBuf.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
  }
  return noiseBuf
}

/** A mechanical two-burst shutter clack and a soft autofocus blip. */
function sfx(kind: SoundKind) {
  const ctx = audio()
  if (!ctx) return
  try {
    const t = ctx.currentTime + 0.005
    const out = ctx.destination
    if (kind === "shutter") {
      const burst = (at: number, freq: number, peak: number, decay: number) => {
        const src = ctx.createBufferSource()
        src.buffer = noise(ctx)
        const bp = ctx.createBiquadFilter()
        bp.type = "bandpass"; bp.frequency.value = freq; bp.Q.value = 0.9
        const g = ctx.createGain()
        g.gain.setValueAtTime(0.0001, at)
        g.gain.exponentialRampToValueAtTime(peak, at + 0.004)
        g.gain.exponentialRampToValueAtTime(0.0001, at + decay)
        src.connect(bp).connect(g).connect(out)
        src.start(at); src.stop(at + decay + 0.02)
      }
      burst(t, 2400, 0.24, 0.05)
      burst(t + 0.06, 1500, 0.16, 0.075)
      const o = ctx.createOscillator()
      o.type = "sine"
      o.frequency.setValueAtTime(150, t)
      o.frequency.exponentialRampToValueAtTime(68, t + 0.06)
      const og = ctx.createGain()
      og.gain.setValueAtTime(0.0001, t)
      og.gain.exponentialRampToValueAtTime(0.1, t + 0.006)
      og.gain.exponentialRampToValueAtTime(0.0001, t + 0.085)
      o.connect(og).connect(out)
      o.start(t); o.stop(t + 0.11)
    } else {
      const o = ctx.createOscillator()
      o.type = "sine"; o.frequency.setValueAtTime(1568, t)
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.0001, t)
      g.gain.exponentialRampToValueAtTime(0.045, t + 0.008)
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.065)
      o.connect(g).connect(out)
      o.start(t); o.stop(t + 0.09)
    }
  } catch { /* sound is optional */ }
}

// ---------------------------------------------------------------------------
// Small icons.

function LockIcon({ locked }: { locked: boolean }) {
  return (
    <svg width="12" height="13" viewBox="0 0 12 13" fill="none" aria-hidden="true">
      <rect x="2" y="5.6" width="8" height="6.2" rx="0.8" stroke="currentColor" strokeWidth="1.1" />
      <path d={locked ? "M4 5.6V4a2 2 0 0 1 4 0v1.6" : "M4 5.6V4a2 2 0 0 1 3.9-.5"} stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
    </svg>
  )
}
function PlayIcon({ on }: { on: boolean }) {
  return on
    ? <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="2" y="1.5" width="3" height="9" fill="currentColor" /><rect x="7" y="1.5" width="3" height="9" fill="currentColor" /></svg>
    : <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 1.5 10.5 6 3 10.5Z" fill="currentColor" /></svg>
}
function CompareIcon() {
  return (
    <svg width="13" height="12" viewBox="0 0 13 12" aria-hidden="true">
      <rect x="1" y="1" width="11" height="10" stroke="currentColor" fill="none" />
      <path d="M6.5 0v12" stroke="currentColor" />
      <path d="M3 6h1.6M4.2 4.8 5.4 6 4.2 7.2M10 6H8.4M8.8 4.8 7.6 6l1.2 1.2" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
function GridIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <rect x="1" y="1" width="10" height="10" stroke="currentColor" fill="none" />
      <path d="M4.33 1v10M7.67 1v10M1 4.33h10M1 7.67h10" stroke="currentColor" />
    </svg>
  )
}
function ResetIcon() {
  return (
    <svg width="13" height="12" viewBox="0 0 13 12" aria-hidden="true">
      <path d="M2.2 6a4.4 4.4 0 1 0 1.4-3.2" stroke="currentColor" fill="none" strokeLinecap="round" />
      <path d="M1.2 1.4v3.2h3.2" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function PeakIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2 10 6 2l4 8" stroke="currentColor" fill="none" strokeWidth="1.2" strokeLinejoin="round" />
      <circle cx="6" cy="2" r="1.6" fill="currentColor" />
      <circle cx="2" cy="10" r="1.3" fill="currentColor" />
      <circle cx="10" cy="10" r="1.3" fill="currentColor" />
    </svg>
  )
}
function TourIcon({ on }: { on: boolean }) {
  return on
    ? <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="2" y="2" width="8" height="8" fill="currentColor" /></svg>
    : <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2h8v8H2z" fill="none" stroke="currentColor" /><path d="M4.6 3.6 8.4 6l-3.8 2.4Z" fill="currentColor" /></svg>
}
function HelpIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <circle cx="6" cy="6" r="5" stroke="currentColor" fill="none" />
      <path d="M4.4 4.6a1.7 1.7 0 1 1 2.4 1.5c-.5.3-.8.6-.8 1.2" stroke="currentColor" fill="none" strokeLinecap="round" />
      <circle cx="6" cy="8.9" r=".8" fill="currentColor" />
    </svg>
  )
}

function SoundIcon({ on }: { on: boolean }) {
  return (
    <svg width="13" height="12" viewBox="0 0 13 12" aria-hidden="true">
      <path d="M1.2 4.3h2.3L6.4 1.6v8.8L3.5 7.7H1.2Z" fill="currentColor" />
      {on
        ? <><path d="M8.3 3.9a3 3 0 0 1 0 4.2" stroke="currentColor" fill="none" strokeLinecap="round" /><path d="M10 2.3a5.3 5.3 0 0 1 0 7.4" stroke="currentColor" fill="none" strokeLinecap="round" /></>
        : <path d="M8.4 4.3 11.7 7.7M11.7 4.3 8.4 7.7" stroke="currentColor" fill="none" strokeLinecap="round" />}
    </svg>
  )
}

// The aperture iris: nine blades closing as the f-number rises. The blades
// ease to each new stop instead of snapping, stepping in log2 stops.
function Iris({ fstop }: { fstop: number }) {
  const [shown, setShown] = useState(fstop)
  const shownRef = useRef(fstop)
  useEffect(() => {
    const from = shownRef.current
    if (from === fstop) return
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) {
      shownRef.current = fstop
      setShown(fstop)
      return
    }
    let raf = 0
    const t0 = performance.now()
    const dur = 420
    const a = Math.log2(from), b = Math.log2(fstop)
    const step = (now: number) => {
      const p = clamp((now - t0) / dur, 0, 1)
      const e = 1 - Math.pow(1 - p, 3)
      const v = Math.pow(2, a + (b - a) * e)
      shownRef.current = v
      setShown(v)
      if (p < 1) raf = requestAnimationFrame(step)
      else shownRef.current = fstop
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [fstop])

  const R = 22
  const n = 9
  const holeR = R * Math.max(0.07, Math.pow(1.4 / shown, 0.66))
  const Rc = holeR / Math.cos(Math.PI / n)
  const spin = Math.PI / n - Math.PI / 2
  const verts = Array.from({ length: n }, (_, k) => {
    const a = spin + (k / n) * Math.PI * 2
    return [24 + Rc * Math.cos(a), 24 + Rc * Math.sin(a)] as const
  })
  const hole = "M" + verts.map(v => `${v[0].toFixed(2)} ${v[1].toFixed(2)}`).join(" L") + " Z"
  const seams = verts.map((v, k) => {
    const nx = verts[(k + 1) % n]!
    const dx = nx[0] - v[0], dy = nx[1] - v[1]
    const len = Math.hypot(dx, dy) || 1
    return { x1: nx[0], y1: nx[1], x2: nx[0] + (dx / len) * (R + 6), y2: nx[1] + (dy / len) * (R + 6) }
  })
  return (
    <svg className="pl-iris" viewBox="0 0 48 48" width="48" height="48" aria-hidden="true">
      <defs>
        <radialGradient id="pl-iris-glass" cx="36%" cy="30%" r="82%">
          <stop offset="0%" stopColor="#5c74a8" />
          <stop offset="45%" stopColor="#1f2a44" />
          <stop offset="100%" stopColor="#080a10" />
        </radialGradient>
        <clipPath id="pl-iris-clip"><circle cx="24" cy="24" r={R} /></clipPath>
      </defs>
      <circle cx="24" cy="24" r={R} fill="url(#pl-iris-glass)" />
      <g clipPath="url(#pl-iris-clip)">
        <path d={`M-4 -4H52V52H-4Z ${hole}`} fillRule="evenodd" fill="#0b0d13" />
        <path d={`M-4 -4H52V52H-4Z ${hole}`} fillRule="evenodd" fill="none" stroke="rgba(255,255,255,.08)" strokeWidth="1.4" />
        {seams.map((l, k) => <line key={k} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke="rgba(255,255,255,.22)" strokeWidth=".8" />)}
        <polygon points={verts.map(v => v.join(",")).join(" ")} fill="none" stroke="rgba(255,255,255,.5)" strokeWidth=".9" />
      </g>
      <circle cx="24" cy="24" r={R} fill="none" stroke="rgba(255,255,255,.28)" strokeWidth="1.2" />
      <circle cx="24" cy={24 - R} r="1.5" fill="#ff3b52" />
    </svg>
  )
}

// Focus peaking: highlight pixels whose neighbours jump in brightness.
// Sharp, in-focus edges light up; blurred planes stay mostly dark.
function drawPeaking(bytes: Uint8Array, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
  if (canvas.width !== W) { canvas.width = W; canvas.height = H }
  const img = ctx.createImageData(W, H)
  const o = img.data
  const lum = (p: number) => bytes[p]! * 0.2126 + bytes[p + 1]! * 0.7152 + bytes[p + 2]! * 0.0722
  const T = 46
  for (let y = 1; y < H - 1; y++) {
    let p = (y * W + 1) * 4
    for (let x = 1; x < W - 1; x++, p += 4) {
      const gx = lum(p + 4) - lum(p - 4)
      const gy = lum(p + W * 4) - lum(p - W * 4)
      const m = Math.abs(gx) + Math.abs(gy)
      if (m > T) {
        const a = Math.min(235, (m - T) * 4.2 + 60)
        o[p] = 255; o[p + 1] = 86; o[p + 2] = 104; o[p + 3] = a
      }
    }
  }
  ctx.putImageData(img, 0, 0)
}

type TourApi = { reset: () => void; recipe: (id: string) => void; focus: (z: number) => void; live: (on: boolean) => void }
const TOUR: { say: string; hold: number; run: (a: TourApi) => void }[] = [
  { say: "Start here — 50 mm, f/2.8, 1/125, ISO 1600. Balanced, nothing clipped.", hold: 2800, run: a => a.reset() },
  { say: "Open the lens wide at 85 mm — she stays, the whole street melts.", hold: 3000, run: a => a.recipe("portrait") },
  { say: "Now go wide: 24 mm at f/8 keeps every window crisp.", hold: 3000, run: a => a.recipe("street") },
  { say: "Slow the shutter to 1/8 — she drags into a ghost.", hold: 3200, run: a => a.recipe("ghost") },
  { say: "135 mm, f/1.4, focus on the lanterns — and she goes soft.", hold: 3200, run: a => a.recipe("missed") },
  { say: "Rack focus back to her — same lens, new subject.", hold: 2800, run: a => a.focus(0) },
  { say: "Go live: she walks, rain falls, lanterns flicker.", hold: 4400, run: a => a.live(true) },
  { say: "Your turn — drag, wheel, lock, scrub time, take a frame.", hold: 2800, run: a => a.live(false) },
]

// ---------------------------------------------------------------------------
// Focus depth strip: three planes on a distance axis with live blur discs.

function DepthStrip({ r, zone, onZone }: { r: Report; zone: number; onZone: (z: number) => void }) {
  const dmax = Math.max(60, r.skyDist + 8)
  const X = (d: number) => 18 + (Math.min(d, dmax) / dmax) * 684
  const planes = [
    { z: 0, name: "her", dist: r.dist, blur: r.herBlur, color: "#ff5b6e" },
    { z: 1, name: "lanterns", dist: r.dist + 18, blur: r.lanternBlur, color: "#f2b25c" },
    { z: 2, name: "skyline", dist: r.skyDist, blur: r.skyBlur, color: "#7fb4ff" },
  ]
  const x0 = X(r.dofNear)
  const x1 = X(r.dofSpan >= 999 ? dmax : Math.min(r.dofFar, dmax))
  const bw = Math.max(3, x1 - x0)
  return (
    <div className="pl-depth">
      <div className="pl-sechead">
        <span className="pl-lab">focus planes</span>
        <span className="pl-sub">distance from the camera</span>
      </div>
      <svg className="pl-dsvg" viewBox="0 0 720 104" role="group" aria-label="Focus planes by distance">
        <line x1={X(0)} x2={706} y1={62} y2={62} stroke="rgba(255,255,255,.16)" />
        {Array.from({ length: 25 }, (_, i) => {
          const x = X((dmax * i) / 24)
          const major = i % 4 === 0
          return <line key={i} x1={x} x2={x} y1={62} y2={major ? 68 : 65} stroke="rgba(255,255,255,.16)" />
        })}
        <rect x={x0} y={54} width={bw} height={16} fill="rgba(255,59,82,.2)" stroke="rgba(255,59,82,.8)" />
        {bw > 74 && (
          <text x={(x0 + x1) / 2} y={65.2} textAnchor="middle" fontSize="8.5" letterSpacing="1.4" fill="#ffd9de">IN FOCUS</text>
        )}
        {planes.map(p => {
          const cx = X(p.dist)
          const rad = Math.max(2.2, Math.min(15, 1.6 + p.blur * 0.9))
          const active = zone === p.z
          const lx = clamp(cx, 48, 666)
          return (
            <g
              key={p.z}
              className="pl-plane"
              onClick={() => onZone(p.z)}
              onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onZone(p.z) } }}
              role="button"
              tabIndex={0}
              aria-label={`Focus on ${p.name} at ${fmtM(p.dist)}`}
              aria-pressed={active}
            >
              <rect x={Math.max(0, cx - 44)} y={0} width={88} height={104} fill="transparent" />
              <circle cx={cx} cy={25} r={rad} fill={p.color} fillOpacity={active ? 0.95 : 0.55} stroke={active ? "#fff" : "none"} strokeWidth="1.2" />
              {active && <circle cx={cx} cy={25} r={rad + 4.5} fill="none" stroke={p.color} strokeOpacity=".55" />}
              <line x1={cx} x2={cx} y1={active ? 44 : 49} y2={active ? 72 : 68} stroke={active ? "#ff4057" : "rgba(255,255,255,.35)"} strokeWidth={active ? 1.6 : 1} />
              <text x={lx} y={87} textAnchor="middle" fontSize="11" letterSpacing=".8" fill={active ? "#fff" : "#b0b0b0"}>{p.name}</text>
              <text x={lx} y={100} textAnchor="middle" fontSize="9.5" fill={active ? "#ff8a98" : "#747474"}>{fmtM(p.dist)} · {p.blur.toFixed(1)} px</text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

// ---------------------------------------------------------------------------
// A slider row with value, steppers and optional exposure lock.

type RowProps = {
  label: string
  name: string
  value: string
  index: number
  count: number
  lo: string
  hi: string
  onChange: (i: number) => void
  lock?: { on: boolean; toggle: () => void }
  follow?: boolean
}

function ControlRow({ label, name, value, index, count, lo, hi, onChange, lock, follow }: RowProps) {
  const pct = count > 1 ? (index / (count - 1)) * 100 : 0
  const style = { "--p": `${pct}%` } as CSSProperties
  return (
    <div className="pl-row" data-locked={lock?.on ? "true" : "false"} data-follow={follow ? "true" : undefined}>
      <div className="pl-rowtop">
        <span className="pl-lab">{label}{follow && <em className="pl-auto">auto</em>}</span>
        <div className="pl-rowval">
          <button type="button" className="pl-step" onClick={() => onChange(index - 1)} disabled={index <= 0} aria-label={`${name} one step down`}>−</button>
          <output className="pl-val" key={value} aria-label={name}>{value}</output>
          <button type="button" className="pl-step" onClick={() => onChange(index + 1)} disabled={index >= count - 1} aria-label={`${name} one step up`}>+</button>
          {lock && (
            <button
              type="button"
              className="pl-lock"
              aria-pressed={lock.on}
              aria-label={`${lock.on ? "Unlock" : "Lock"} ${name}`}
              title={`${lock.on ? "Unlock" : "Lock"} ${name} — lock two settings and the third follows`}
              onClick={lock.toggle}
            >
              <LockIcon locked={lock.on} />
            </button>
          )}
        </div>
      </div>
      <input
        className="pl-range"
        type="range"
        min={0}
        max={count - 1}
        step={1}
        value={index}
        style={style}
        onChange={e => onChange(Number(e.target.value))}
        aria-label={label}
        aria-valuetext={value}
      />
      <div className="pl-ticks" aria-hidden="true">
        {Array.from({ length: count }, (_, i) => <i key={i} data-on={i === index ? "1" : "0"} />)}
      </div>
      <div className="pl-ends" aria-hidden="true"><span>{lo}</span><span>{hi}</span></div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// The lab.

type Capture = { id: number; url: string; idx: Idx; zone: number; time: number; exif: string; ev: number }

type DragState =
  | { kind: "split"; id: number }
  | { kind: "gesture"; id: number; mode: "lens" | "sh" | "iso"; x0: number; y0: number; base: Idx; axis?: "x" | "y"; tap?: number }

function App() {
  const [idx, setIdx] = useState<Idx>(DEFAULT_IDX)
  const [zone, setZone] = useState(0)
  const [locks, setLocks] = useState<Locks>(NO_LOCKS)
  const [ready, setReady] = useState(false)
  const [err, setErr] = useState("")
  const [live, setLive] = useState(false)
  const [compare, setCompare] = useState(false)
  const [grid, setGrid] = useState(false)
  const [split, setSplit] = useState(0.5)
  const [clip, setClip] = useState(0)
  const [hist, setHist] = useState<number[]>(() => new Array(32).fill(0))
  const [dragging, setDragging] = useState<"split" | "lens" | "sh" | "iso" | null>(null)
  const [peaking, setPeaking] = useState(false)
  const [captures, setCaptures] = useState<Capture[]>([])
  const [flash, setFlash] = useState(0)
  const [tour, setTour] = useState<number | null>(null)
  const [help, setHelp] = useState(false)
  const [sound, setSound] = useState(() => { try { return localStorage.getItem("light-lab:sound") !== "0" } catch { return true } })
  const [played, setPlayed] = useState(false)
  const [follow, setFollow] = useState<IdxKey | null>(null)
  const [blink, setBlink] = useState(0)
  const [dragAxis, setDragAxis] = useState<"x" | "y" | null>(null)

  const idxRef = useRef(idx)
  const zoneRef = useRef(zone)
  const locksRef = useRef(locks)
  const liveRef = useRef(false)
  const compareRef = useRef(false)
  const splitRef = useRef(0.5)
  const wasmRef = useRef<PhotoWasm | null>(null)
  const dirtyRef = useRef(false)
  const tweenRef = useRef<{ from: Idx; to: Idx; t0: number; dur: number } | null>(null)
  const liveStartRef = useRef(0)
  const lastLiveRef = useRef(0)
  const lastStatsRef = useRef(0)
  const dragRef = useRef<DragState | null>(null)
  const suppressClickRef = useRef(false)
  const clipRef = useRef(0)
  const hasFrameRef = useRef(false)
  const baseReadyRef = useRef(false)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const curRef = useRef<HTMLCanvasElement | null>(null)
  const baseRef = useRef<HTMLCanvasElement | null>(null)
  const curCtxRef = useRef<CanvasRenderingContext2D | null>(null)
  const baseCtxRef = useRef<CanvasRenderingContext2D | null>(null)
  const thumbRefs = useRef<Record<string, HTMLCanvasElement | null>>({})
  const herHotRef = useRef<HTMLButtonElement | null>(null)
  const viewRef = useRef<HTMLDivElement | null>(null)
  const peakRef = useRef<HTMLCanvasElement | null>(null)
  const peakCtxRef = useRef<CanvasRenderingContext2D | null>(null)
  const peakingRef = useRef(false)
  const timeRef = useRef(0)
  const scrubRef = useRef<HTMLInputElement | null>(null)
  const momentOutRef = useRef<HTMLOutputElement | null>(null)
  const tourRef = useRef<number | null>(null)
  const tourApiRef = useRef<TourApi | null>(null)
  const helpRef = useRef(false)
  const captureSeq = useRef(0)
  const soundRef = useRef(sound)
  soundRef.current = sound
  const followTimer = useRef(0)
  const pendingFlyRef = useRef<{ url: string; rect: DOMRect } | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const helpBtnRef = useRef<HTMLButtonElement | null>(null)

  // The on-photo hint retires after the first real interaction.
  useEffect(() => {
    if (played) return
    const off = () => setPlayed(true)
    window.addEventListener("pointerdown", off, { once: true, capture: true })
    window.addEventListener("keydown", off, { once: true, capture: true })
    window.addEventListener("wheel", off, { once: true, capture: true, passive: true })
    return () => {
      window.removeEventListener("pointerdown", off, { capture: true })
      window.removeEventListener("keydown", off, { capture: true })
      window.removeEventListener("wheel", off, { capture: true })
    }
  }, [played])

  // Hold the background still while the cheat sheet is open.
  useEffect(() => {
    if (!help) return
    const prev = document.body.style.overflow
    document.body.style.overflow = "hidden"
    closeBtnRef.current?.focus()
    return () => {
      document.body.style.overflow = prev
      helpBtnRef.current?.focus()
    }
  }, [help])

  // Load the optics module once.
  useEffect(() => {
    let alive = true
    loadPhoto()
      .then(w => {
        if (!alive) return
        wasmRef.current = w
        dirtyRef.current = true
        setReady(true)
      })
      .catch(() => { if (alive) setErr("could not load photo.wasm") })
    return () => { alive = false }
  }, [])

  const ensureCanvases = useCallback(() => {
    if (!curRef.current) {
      const c = document.createElement("canvas")
      c.width = W; c.height = H
      curRef.current = c
      curCtxRef.current = c.getContext("2d")
    }
    if (!baseRef.current) {
      const c = document.createElement("canvas")
      c.width = W; c.height = H
      baseRef.current = c
      baseCtxRef.current = c.getContext("2d")
    }
    return { cur: curRef.current!, base: baseRef.current!, curCtx: curCtxRef.current!, baseCtx: baseCtxRef.current! }
  }, [])

  const presentNow = useCallback(() => {
    const cv = canvasRef.current
    if (!cv || !hasFrameRef.current || !curRef.current) return
    const ctx = cv.getContext("2d")
    if (!ctx) return
    ctx.drawImage(curRef.current, 0, 0)
    if (compareRef.current && baseReadyRef.current && baseRef.current) {
      const sx = Math.round(splitRef.current * W)
      if (sx > 0) {
        ctx.save()
        ctx.beginPath()
        ctx.rect(0, 0, sx, H)
        ctx.clip()
        ctx.drawImage(baseRef.current, 0, 0)
        ctx.restore()
      }
    }
  }, [])

  const ensureBaseline = useCallback((w: PhotoWasm) => {
    if (baseReadyRef.current) return
    const { baseCtx } = ensureCanvases()
    const s = actual(BASE_IDX)
    w.render(s.focal, s.fstop, s.shutter, s.iso, 0, 0)
    baseCtx.putImageData(new ImageData(new Uint8ClampedArray(w.memory.buffer, w.out, SLOTS), W, H), 0, 0)
    baseReadyRef.current = true
  }, [ensureCanvases])

  const syncMoment = useCallback((t: number) => {
    const el = scrubRef.current
    if (el) {
      el.value = String(t)
      el.style.setProperty("--p", `${clamp((t / WALK_CYCLE) * 100, 0, 100)}%`)
    }
    if (momentOutRef.current) momentOutRef.current.textContent = `${t.toFixed(2)} s`
  }, [])

  const drawFrame = useCallback((w: PhotoWasm, cur: Idx, z: number, time: number, isLive: boolean, now: number) => {
    const s = actual(cur)
    const clipped = w.render(s.focal, s.fstop, s.shutter, s.iso, z, time * SCENE_RATE)
    const { curCtx } = ensureCanvases()
    curCtx.putImageData(new ImageData(new Uint8ClampedArray(w.memory.buffer, w.out, SLOTS), W, H), 0, 0)
    hasFrameRef.current = true
    if (compareRef.current) ensureBaseline(w)
    presentNow()

    // Focus peaking reads the fresh pixels and lights up crisp edges.
    if (peakingRef.current && peakRef.current) {
      if (!peakCtxRef.current) peakCtxRef.current = peakRef.current.getContext("2d")
      if (peakCtxRef.current) drawPeaking(w.bytes, peakRef.current, peakCtxRef.current)
    }

    // The "her" focus hotspot rides with the walker at any moment in time.
    const hot = herHotRef.current
    if (hot) {
      const sx = walkerX(time)
      hot.style.left = `${(sx / W) * 100}%`
      const off = sx < -50 || sx > W + 50
      hot.style.opacity = off ? "0" : ""
      hot.style.pointerEvents = off ? "none" : ""
    }

    const clipPct = (clipped / PIXELS) * 100
    if (Math.abs(clipPct - clipRef.current) >= 0.05) {
      clipRef.current = clipPct
      setClip(clipPct)
    }
    if (!isLive || now - lastStatsRef.current > 400) {
      lastStatsRef.current = now
      const b = w.bytes
      const bins = new Float64Array(32)
      for (let p = 0; p < SLOTS; p += 28) {
        const l = b[p]! * 0.2126 + b[p + 1]! * 0.7152 + b[p + 2]! * 0.0722
        bins[Math.min(31, (l * 32 / 256) | 0)]! += 1
      }
      setHist(Array.from(bins))
    }
  }, [ensureBaseline, ensureCanvases, presentNow])

  // One animation loop: coalesces slider and pointer moves into one render per
  // frame, plays preset tweens, and keeps the walker moving while live.
  useEffect(() => {
    if (!ready) return
    let raf = 0
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      const w = wasmRef.current
      if (!w || document.hidden) return

      const tw = tweenRef.current
      if (tw) {
        const p = clamp((now - tw.t0) / tw.dur, 0, 1)
        const e = 1 - Math.pow(1 - p, 3)
        const target: Idx = p >= 1 ? { ...tw.to } : {
          fl: Math.round(tw.from.fl + (tw.to.fl - tw.from.fl) * e),
          ap: Math.round(tw.from.ap + (tw.to.ap - tw.from.ap) * e),
          sh: Math.round(tw.from.sh + (tw.to.sh - tw.from.sh) * e),
          iso: Math.round(tw.from.iso + (tw.to.iso - tw.from.iso) * e),
        }
        if (p >= 1) tweenRef.current = null
        if (!sameIdx(target, idxRef.current)) {
          idxRef.current = target
          setIdx(target)
          dirtyRef.current = true
        }
      }

      const isLive = liveRef.current
      if (isLive) {
        if (now - lastLiveRef.current < 28) return
        lastLiveRef.current = now
        timeRef.current = Math.max(0, (now - liveStartRef.current) / 1000)
        syncMoment(timeRef.current)
      } else if (!dirtyRef.current) return
      dirtyRef.current = false

      drawFrame(w, idxRef.current, zoneRef.current, timeRef.current, isLive, now)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [ready, drawFrame, syncMoment])

  // Render recipe thumbnails once the module is loaded, one per frame so the
  // page stays responsive while the first paint settles.
  useEffect(() => {
    if (!ready) return
    const w = wasmRef.current
    if (!w) return
    let cancelled = false
    let i = 0
    let timer = 0
    const step = () => {
      if (cancelled || i >= RECIPES.length) return
      const rec = RECIPES[i++]!
      const s = actual(rec.idx)
      w.render(s.focal, s.fstop, s.shutter, s.iso, rec.zone, 0)
      const c = thumbRefs.current[rec.id]
      if (c) {
        c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(w.memory.buffer, w.out, SLOTS), W, H), 0, 0)
        const host = c.parentElement
        if (host) host.dataset.loaded = "true"
      }
      timer = window.setTimeout(step, 0)
    }
    timer = window.setTimeout(step, 80)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [ready])

  const report = useMemo<Report | null>(() => {
    const w = wasmRef.current
    return ready && w ? readReport(w, idx, zone) : null
  }, [ready, idx, zone])
  const r = report ?? PLACEHOLDER

  // ----- actions -----

  const commitIdx = useCallback((next: Idx) => {
    if (sameIdx(next, idxRef.current)) return
    idxRef.current = next
    setIdx(next)
    dirtyRef.current = true
  }, [])

  const setZoneSafe = useCallback((z: number) => {
    if (zoneRef.current === z) return
    zoneRef.current = z
    setZone(z)
    dirtyRef.current = true
  }, [])

  const setLocksBoth = useCallback((next: Locks) => {
    locksRef.current = next
    setLocks(next)
  }, [])

  const markFollow = useCallback((k: IdxKey) => {
    setFollow(k)
    window.clearTimeout(followTimer.current)
    followTimer.current = window.setTimeout(() => setFollow(null), 700)
  }, [])

  const startTween = useCallback((to: Idx, maxDur?: number) => {
    const from = { ...idxRef.current }
    if (sameIdx(from, to)) { tweenRef.current = null; return }
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) {
      tweenRef.current = null
      commitIdx(to)
      return
    }
    const stops = Math.abs(to.fl - from.fl) + Math.abs(to.ap - from.ap) + Math.abs(to.sh - from.sh) + Math.abs(to.iso - from.iso)
    const dur = clamp(260 + stops * 42, 300, 620)
    tweenRef.current = { from, to: { ...to }, t0: performance.now(), dur: maxDur !== undefined ? Math.min(dur, maxDur) : dur }
  }, [commitIdx])

  /** Change any setting. If two exposure controls are locked, moving either one
   *  lets the third glide to hold the same exposure. */
  const change = useCallback((patch: Partial<Idx>) => {
    const pending = tweenRef.current
    // While a compensated control is gliding, step from where it is headed so
    // the exposure it holds stays exact through rapid changes.
    const prev: Idx = pending ? { ...pending.to } : { ...idxRef.current }
    const next: Idx = { ...prev }
    if (patch.fl !== undefined) next.fl = clamp(Math.round(patch.fl), 0, FOCALS.length - 1)
    const changed: IdxKey[] = []
    for (const k of IDX_KEYS) {
      const pv = patch[k]
      if (pv === undefined) continue
      const v = clamp(Math.round(pv), 0, LENGTHS[k] - 1)
      if (v !== prev[k]) { next[k] = v; changed.push(k) }
    }
    if (patch.fl === undefined && changed.length === 0) return

    tweenRef.current = null
    let followKey: IdxKey | null = null
    if (changed.length) {
      const lk = locksRef.current
      const lockedKeys = IDX_KEYS.filter(k => lk[k])
      if (lockedKeys.length === 2 && changed.length === 1 && lk[changed[0]!]) {
        const free = IDX_KEYS.find(k => !lk[k])!
        const targetEv = evOf(prev)
        let bestV = next[free]
        let bestD = Infinity
        for (let v = 0; v < LENGTHS[free]; v++) {
          const d = Math.abs(evOf({ ...next, [free]: v }) - targetEv) + Math.abs(v - next[free]) * 0.001
          if (d < bestD) { bestD = d; bestV = v }
        }
        if (bestV !== prev[free]) { next[free] = bestV; followKey = free }
      }
    }
    if (followKey) {
      // Move the locked control now; let the free one glide to its new stop.
      commitIdx({ ...next, [followKey]: idxRef.current[followKey] })
      markFollow(followKey)
      startTween(next, 170)
    } else {
      commitIdx(next)
    }
  }, [commitIdx, markFollow, startTween])

  const balanceExposure = useCallback(() => {
    startTween(balanceIdx(idxRef.current, locksRef.current), 520)
  }, [startTween])

  const toggleLock = useCallback((k: IdxKey) => {
    setLocksBoth({ ...locksRef.current, [k]: !locksRef.current[k] })
  }, [setLocksBoth])

  const toggleSound = useCallback(() => {
    const next = !soundRef.current
    soundRef.current = next
    setSound(next)
    try { localStorage.setItem("light-lab:sound", next ? "1" : "0") } catch { /* ignore */ }
    if (next) sfx("focus")
  }, [])

  const loadRecipe = useCallback((rec: Recipe) => {
    setLocksBoth(NO_LOCKS)
    setZoneSafe(rec.zone)
    // A recipe shows the whole composition, so it always starts from her mark.
    if (timeRef.current !== 0) { timeRef.current = 0; syncMoment(0) }
    startTween(rec.idx)
  }, [setLocksBoth, setZoneSafe, startTween, syncMoment])

  const toggleLive = useCallback(() => {
    if (liveRef.current) {
      liveRef.current = false
      setLive(false)
      dirtyRef.current = true
    } else {
      if (timeRef.current >= WALK_CYCLE - 0.04) {
        timeRef.current = 0
        syncMoment(0)
      }
      liveRef.current = true
      liveStartRef.current = performance.now() - timeRef.current * 1000
      lastLiveRef.current = 0
      dirtyRef.current = true
      setLive(true)
    }
  }, [syncMoment])

  /** Scrubbing time freezes the walk wherever the thumb lands. */
  const onScrub = useCallback((v: number) => {
    if (liveRef.current) {
      liveRef.current = false
      setLive(false)
    }
    const t = clamp(v, 0, WALK_CYCLE)
    timeRef.current = t
    syncMoment(t)
    dirtyRef.current = true
  }, [syncMoment])

  const togglePeaking = useCallback(() => {
    peakingRef.current = !peakingRef.current
    setPeaking(peakingRef.current)
    dirtyRef.current = true
  }, [])

  /** Freeze the pixels into the contact sheet, then fly the print to its slot. */
  const takePhoto = useCallback(() => {
    const cur = curRef.current
    if (!cur || !hasFrameRef.current) return
    const w = wasmRef.current
    const at = { ...idxRef.current }
    const z = zoneRef.current
    const cap: Capture = {
      id: ++captureSeq.current,
      url: cur.toDataURL("image/jpeg", 0.78),
      idx: at, zone: z, time: timeRef.current, exif: exifOf(at),
      ev: w ? readReport(w, at, z).ev : 0,
    }
    if (soundRef.current) sfx("shutter")
    setFlash(f => f + 1)
    const snap = () => {
      const rect = canvasRef.current?.getBoundingClientRect()
      if (rect) pendingFlyRef.current = { url: cap.url, rect }
      setCaptures(list => [cap, ...list].slice(0, 10))
    }
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) snap()
    else window.setTimeout(snap, 170)
  }, [])

  // Once the contact sheet updates, a copy of the new print glides from the
  // viewfinder down into its thumbnail slot.
  useLayoutEffect(() => {
    const fly = pendingFlyRef.current
    pendingFlyRef.current = null
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
    if (!fly || reduced || typeof document === "undefined") return
    const img = document.querySelector<HTMLImageElement>(".pl-strip .pl-shot img")
    if (!img) return
    const from = fly.rect
    const to = img.getBoundingClientRect()
    if (to.width < 1 || from.width < 1) return
    const clone = document.createElement("img")
    clone.src = fly.url
    clone.alt = ""
    clone.style.cssText = `position:fixed;left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px;object-fit:cover;z-index:90;pointer-events:none;box-shadow:0 22px 60px -14px rgba(0,0,0,.8),0 0 0 1px rgba(255,255,255,.22);will-change:left,top,width,height;`
    document.body.appendChild(clone)
    const shot = img.closest<HTMLElement>(".pl-shot")
    if (shot) shot.style.opacity = "0"
    const done = () => { clone.remove(); if (shot) shot.style.opacity = "" }
    try {
      const anim = clone.animate(
        [
          { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` },
          { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px` },
        ],
        { duration: 460, easing: "cubic-bezier(.2,.85,.25,1)" },
      )
      anim.addEventListener("finish", done)
      anim.addEventListener("cancel", done)
    } catch { done() }
  }, [captures])

  /** Click a contact-sheet frame to travel back to its settings and moment. */
  const restoreCapture = useCallback((c: Capture) => {
    if (liveRef.current) {
      liveRef.current = false
      setLive(false)
    }
    setLocksBoth(NO_LOCKS)
    setZoneSafe(c.zone)
    if (timeRef.current !== c.time) { timeRef.current = c.time; syncMoment(c.time) }
    startTween(c.idx)
    if (!(typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches)) setBlink(b => b + 1)
    dirtyRef.current = true
  }, [setLocksBoth, setZoneSafe, startTween, syncMoment])

  const toggleTour = useCallback(() => {
    setTour(tourRef.current === null ? 0 : null)
  }, [])

  const toggleCompare = useCallback(() => {
    compareRef.current = !compareRef.current
    setCompare(compareRef.current)
    dirtyRef.current = true
  }, [])

  const focusZone = useCallback((z: number) => {
    const next = ((z % 3) + 3) % 3
    if (next === zoneRef.current) return
    if (soundRef.current) sfx("focus")
    setZoneSafe(next)
  }, [setZoneSafe])

  const resetAll = useCallback(() => {
    if (liveRef.current) {
      liveRef.current = false
      setLive(false)
    }
    setLocksBoth(NO_LOCKS)
    setZoneSafe(0)
    if (timeRef.current !== 0) { timeRef.current = 0; syncMoment(0) }
    startTween(DEFAULT_IDX, 220)
    dirtyRef.current = true
  }, [setLocksBoth, setZoneSafe, syncMoment, startTween])

  // Guided tour plumbing: the current step runs once, then advances on a timer.
  tourRef.current = tour
  helpRef.current = help
  tourApiRef.current = {
    reset: () => { if (compareRef.current) toggleCompare(); resetAll() },
    recipe: id => { const rec = RECIPES.find(x => x.id === id); if (rec) loadRecipe(rec) },
    focus: z => focusZone(z),
    live: on => { if (liveRef.current !== on) toggleLive() },
  }
  const touring = tour !== null
  useEffect(() => {
    if (tour === null) return
    const step = TOUR[tour]
    if (!step) { setTour(null); return }
    step.run(tourApiRef.current!)
    const id = window.setTimeout(() => {
      setTour(t => (t === null ? null : t + 1 >= TOUR.length ? null : t + 1))
    }, step.hold)
    return () => clearTimeout(id)
  }, [tour])
  // Any touch, click or key press hands control back to the visitor.
  useEffect(() => {
    if (!touring) return
    const cancelDown = (e: globalThis.PointerEvent) => {
      const el = e.target as Element | null
      if (el && typeof el.closest === "function" && el.closest("[data-tour-btn]")) return
      setTour(null)
    }
    const cancelKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "t" && !e.metaKey && !e.ctrlKey && !e.altKey) return
      setTour(null)
    }
    window.addEventListener("pointerdown", cancelDown, true)
    window.addEventListener("keydown", cancelKey, true)
    return () => {
      window.removeEventListener("pointerdown", cancelDown, true)
      window.removeEventListener("keydown", cancelKey, true)
    }
  }, [touring])

  // Modified scroll over the photo drives the lens; plain scroll always belongs
  // to the page, so the photo never traps someone trying to read on.
  // Pinch-to-zoom arrives as ctrlKey + wheel, which maps straight to focal length.
  useEffect(() => {
    const el = viewRef.current
    if (!el) return
    let acc = 0
    let last = 0
    const onWheel = (e: WheelEvent) => {
      if (compareRef.current || helpRef.current) return
      if (!(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)) { acc = 0; return }
      e.preventDefault()
      const now = performance.now()
      if (now - last > 260) acc = 0
      last = now
      const raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      // Trackpad pinch reports tiny deltas; give it a finer step so it feels direct.
      const fine = e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
      acc += raw * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 240 : 1)
      const STEP = fine ? 36 : 80
      const steps = acc > 0 ? Math.floor(acc / STEP) : Math.ceil(acc / STEP)
      if (!steps) return
      acc -= steps * STEP
      const cur = idxRef.current
      if (e.altKey) change({ iso: cur.iso - steps })
      else if (e.shiftKey) change({ sh: cur.sh + steps })
      else change({ fl: cur.fl - steps })
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [change])

  // Keyboard shortcuts.
  const keysRef = useRef({ live: toggleLive, compare: toggleCompare, balance: balanceExposure, recipe: loadRecipe, shoot: takePhoto, peak: togglePeaking, tour: toggleTour, reset: resetAll, change, sound: toggleSound })
  keysRef.current = { live: toggleLive, compare: toggleCompare, balance: balanceExposure, recipe: loadRecipe, shoot: takePhoto, peak: togglePeaking, tour: toggleTour, reset: resetAll, change, sound: toggleSound }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase()
      if (k === "escape") {
        if (helpRef.current) { e.preventDefault(); setHelp(false) }
        return
      }
      if (e.metaKey || e.ctrlKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "TEXTAREA" || t.isContentEditable)) return
      const isInput = !!t && t.tagName === "INPUT"
      if (isInput && (t as HTMLInputElement).type !== "range") return
      if (k === "?") { e.preventDefault(); setHelp(h => !h); return }
      if (helpRef.current) return
      const onButton = !!t && !!t.closest("button, a, select, summary")
      if ((k === " " || k === "spacebar") && onButton) return

      // Arrow keys mirror the drag gestures.
      if (k === "arrowleft" || k === "arrowright" || k === "arrowup" || k === "arrowdown") {
        if (isInput) return
        if (e.altKey && (k === "arrowleft" || k === "arrowright")) return
        e.preventDefault()
        const dir = k === "arrowright" || k === "arrowup" ? 1 : -1
        const cur = idxRef.current
        if (k === "arrowleft" || k === "arrowright") keysRef.current.change({ fl: cur.fl + dir })
        else if (e.shiftKey) keysRef.current.change({ sh: cur.sh + dir })
        else if (e.altKey) keysRef.current.change({ iso: cur.iso + dir })
        else keysRef.current.change({ ap: cur.ap - dir })
        return
      }
      if (e.altKey) return
      if (k === " " || k === "spacebar") { e.preventDefault(); keysRef.current.shoot() }
      else if (k === "l") { e.preventDefault(); keysRef.current.live() }
      else if (k === "c") { e.preventDefault(); keysRef.current.compare() }
      else if (k === "g") { e.preventDefault(); setGrid(g => !g) }
      else if (k === "p") { e.preventDefault(); keysRef.current.peak() }
      else if (k === "t") { e.preventDefault(); keysRef.current.tour() }
      else if (k === "r") { e.preventDefault(); keysRef.current.reset() }
      else if (k === "b") { e.preventDefault(); keysRef.current.balance() }
      else if (k === "m") { e.preventDefault(); keysRef.current.sound() }
      else if (k >= "1" && k <= "4") {
        e.preventDefault()
        const rec = RECIPES[Number(k) - 1]
        if (rec) keysRef.current.recipe(rec)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  // ----- pointer gestures on the photograph -----

  const moveSplit = (clientX: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    const x = clamp((clientX - rect.left) / rect.width, 0.04, 0.96)
    splitRef.current = x
    setSplit(x)
    presentNow()
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest("input, select, textarea, a")) return
    const el = e.currentTarget
    if (compareRef.current) {
      if (target.closest("button")) return
      dragRef.current = { kind: "split", id: e.pointerId }
      setDragAxis(null)
      setDragging("split")
      try { el.setPointerCapture(e.pointerId) } catch { /* ignore */ }
      moveSplit(e.clientX, el)
      return
    }
    const mode: "lens" | "sh" | "iso" = e.shiftKey ? "sh" : e.altKey ? "iso" : "lens"
    const ring = target.closest<HTMLElement>(".pl-hot")
    const touch = e.pointerType !== "mouse"
    dragRef.current = { kind: "gesture", id: e.pointerId, mode, x0: e.clientX, y0: e.clientY, base: { ...idxRef.current }, tap: ring ? Number(ring.dataset.zone) : undefined }
    tweenRef.current = null
    if (mode !== "lens") {
      // Modified drags have no click meaning: grab straight away.
      suppressClickRef.current = true
      setDragAxis("y")
      setDragging(mode)
      try { el.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    } else if (touch) {
      // Touch browsers only stream pointermove reliably once captured, so a
      // finger grabs immediately; a tap on a focus ring is resolved on release.
      try { el.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    }
    // Mouse drags wait for a committed direction. That keeps clicks on the
    // focus rings native while a drag can still start anywhere, rings included.
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || d.id !== e.pointerId) return
    if (d.kind === "split") {
      moveSplit(e.clientX, e.currentTarget)
      return
    }
    const dx = e.clientX - d.x0
    const dy = e.clientY - d.y0
    const b = d.base
    if (d.mode === "sh") {
      if (Math.abs(dy) >= 3) change({ sh: b.sh - Math.round(dy / 28) })
      return
    }
    if (d.mode === "iso") {
      if (Math.abs(dy) >= 3) change({ iso: b.iso - Math.round(dy / 28) })
      return
    }
    // The first direction you commit to wins the gesture; no accidental drift.
    if (!d.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return
      const horizontal = Math.abs(dx) >= Math.abs(dy)
      if (e.pointerType !== "mouse" && !horizontal) {
        // A finger moving vertically is scrolling the page, not stopping down.
        dragRef.current = null
        setDragging(null)
        setDragAxis(null)
        try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
        return
      }
      d.axis = horizontal ? "x" : "y"
      suppressClickRef.current = true
      setDragAxis(d.axis)
      setDragging("lens")
      try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    }
    if (d.axis === "x") change({ fl: b.fl + Math.round(dx / 48) })
    else change({ ap: b.ap - Math.round(dy / 34) })
  }

  const endPointer = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (d?.id === e.pointerId) {
      dragRef.current = null
      setDragging(null)
      setDragAxis(null)
      if (d.kind === "gesture" && d.mode === "lens" && !d.axis && d.tap !== undefined && e.type === "pointerup") focusZone(d.tap)
    }
    if (suppressClickRef.current) {
      // Let the post-drag click (if any) see the flag, then re-arm the rings.
      window.setTimeout(() => { suppressClickRef.current = false }, 80)
    }
  }

  const onDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    if (target.closest("button, a, input") || compareRef.current) return
    balanceExposure()
  }

  // ----- derived display data -----

  const i = idx
  const s = actual(i)
  const tone = toneOf(r.ev)
  const evText = fmtEv(r.ev)
  const locksOn = IDX_KEYS.filter(k => locks[k])
  const allLocked = locksOn.length === 3

  let lockNote: string
  if (allLocked) lockNote = "All three are locked — nothing can move to balance exposure. Unlock one."
  else if (locksOn.length === 2) {
    const free = IDX_KEYS.find(k => !locks[k])!
    lockNote = `${LOCK_NAMES[locksOn[0]!]} + ${LOCK_NAMES[locksOn[1]!]} locked · ${LOCK_NAMES[free]} follows when you move either locked control.`
  } else if (locksOn.length === 1) lockNote = `${LOCK_NAMES[locksOn[0]!]} locked · lock one more to let the third auto-balance.`
  else lockNote = "Lock two of the three, then move either locked control: the free one compensates to hold exposure."

  const maxHist = Math.max(1, ...hist)
  const needle = clamp((r.ev + 3) / 6, 0, 1)
  const maxBlur = Math.max(r.herBlur, r.lanternBlur, r.skyBlur)

  const hudMode: IdxKey | "fl" | "split" | null = dragging === "split" ? "split" : dragging === "lens" ? (dragAxis === "y" ? "ap" : "fl") : dragging
  let hud: { label: string; value: string; ticks: number; on: number; alt: string } | null = null
  if (hudMode === "fl") hud = { label: "focal length", value: `${FOCALS[i.fl]} mm`, ticks: FOCALS.length, on: i.fl, alt: "drag ↕ for aperture" }
  else if (hudMode === "ap") hud = { label: "aperture", value: APER_LABELS[i.ap]!, ticks: APERS.length, on: i.ap, alt: "drag ↔ for focal length" }
  else if (hudMode === "sh") hud = { label: "shutter", value: SHUTTER_LABELS[i.sh]!, ticks: SHUTTERS.length, on: i.sh, alt: "drag ↕" }
  else if (hudMode === "iso") hud = { label: "ISO", value: `ISO ${ISOS[i.iso]}`, ticks: ISOS.length, on: i.iso, alt: "drag ↕" }
  else if (hudMode === "split") hud = { label: "compare", value: "⇄ wipe", ticks: 0, on: 0, alt: "drag the split" }

  return (
    <div className="pl" id="top">
      <header className="pl-head">
        <div className="pl-headmain">
          <div className="pl-kicker"><i className="pl-mark" />light lab<span className="pl-kicker-sub"> · interactive photography</span></div>
          <h1>See what every camera setting <br />does to the photograph.</h1>
        </div>
        <p className="pl-lede">
          One blue-hour street, one full-frame camera. <strong>Drag the photo</strong>, pinch or ⌘-scroll to zoom, click a focus ring, scrub time or start the tour. Lock two exposure settings and let the third follow — every frame renders live.
        </p>
      </header>

      <div className="pl-studio">
        <div className="pl-stage">
          <div
            ref={viewRef}
            className="pl-view"
            data-ready={ready ? "true" : "false"}
            data-live={live ? "true" : "false"}
            data-compare={compare ? "true" : "false"}
            data-peaking={peaking ? "true" : "false"}
            data-tour={tour !== null ? "true" : undefined}
            data-drag={dragging ?? undefined}
            data-axis={dragAxis ?? undefined}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endPointer}
            onPointerCancel={endPointer}
            onLostPointerCapture={endPointer}
            onDoubleClick={onDoubleClick}
          >
            <div className="pl-frame">
              <canvas ref={canvasRef} width={W} height={H} role="img" aria-label={`Simulated photograph: ${exifOf(i)}, focused on ${ZONES[zone]}`} />
              <canvas ref={peakRef} className="pl-peak" width={W} height={H} data-on={peaking ? "true" : "false"} aria-hidden="true" />

              {grid && (
                <div className="pl-grid" aria-hidden="true">
                  <i /><i /><i /><i />
                </div>
              )}

              {!compare && (
                <div className="pl-hotspots">
                  {([["her", HER_LEFT, 54], ["lanterns", 71, 33], ["skyline", 15, 18]] as const).map(([name, left, top], zi) => (
                    <button
                      key={name}
                      ref={name === "her" ? herHotRef : undefined}
                      type="button"
                      className="pl-hot"
                      data-zone={zi}
                      style={{ left: `${left}%`, top: `${top}%` }}
                      aria-pressed={zone === zi}
                      aria-label={`Focus on ${name}`}
                      title={`Focus on ${name}`}
                      onClick={() => {
                        if (suppressClickRef.current) return
                        focusZone(zi)
                      }}
                    >
                      <i aria-hidden="true" />
                      <b className="pl-hotbr" aria-hidden="true" />
                      <span>{name}</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="pl-chip pl-focuschip">
                <i className="pl-livedot" aria-hidden="true" />
                <span>{live ? "live · " : ""}<span className="pl-cword">focus · </span>{ZONES[zone]}</span>
              </div>
              <div className="pl-chip pl-exif"><span>{exifOf(i)}</span></div>

              {compare && (
                <>
                  <div className="pl-split" style={{ left: `${split * 100}%` }} aria-hidden="true"><b>⇄</b></div>
                  <div className="pl-splitlab pl-splitlab-left">reference · 50mm f/5.6</div>
                  <div className="pl-splitlab pl-splitlab-right">yours</div>
                </>
              )}

              {hud && (
                <div className="pl-hud" key={hudMode} aria-hidden="true">
                  <span className="pl-hud-label">{hud.label}</span>
                  <b className="pl-hud-val" key={hud.value}>{hud.value}</b>
                  {hud.ticks > 0 && (
                    <span className="pl-hud-ticks">
                      {Array.from({ length: hud.ticks }, (_, k) => <i key={k} data-on={k === hud.on ? "1" : "0"} />)}
                    </span>
                  )}
                  <span className="pl-hud-alt">{hud.alt}</span>
                </div>
              )}

              {!compare && !dragging && tour === null && (
                <div className="pl-hint" data-off={played ? "true" : "false"} aria-hidden="true">
                  <span className="pl-hint-mouse">drag ↔ zoom · ↕ aperture · ⇧ shutter · ⌥ ISO · ⌘ scroll zoom</span>
                  <span className="pl-hint-touch">drag ↔ zoom · tap a focus point</span>
                </div>
              )}

              {tour !== null && TOUR[tour] && (
                <div className="pl-tourcap" key={tour} style={{ "--hold": `${TOUR[tour]!.hold}ms` } as CSSProperties}>
                  <div className="pl-tourcap-top">
                    <span>guided tour · {tour + 1}/{TOUR.length}</span>
                    <span>click anywhere to stop</span>
                  </div>
                  <p>{TOUR[tour]!.say}</p>
                  <i aria-hidden="true" />
                </div>
              )}

              {flash > 0 && <div key={flash} className="pl-curtain" aria-hidden="true" onAnimationEnd={() => setFlash(0)} />}
              {blink > 0 && <div key={blink} className="pl-blink" aria-hidden="true" onAnimationEnd={() => setBlink(0)} />}

              <div className="pl-veil" data-err={err ? "true" : undefined}>
                {err ? err : "loading optics"}
              </div>
            </div>
          </div>

          <div className="pl-tools">
            <button type="button" className="pl-shutter" onClick={takePhoto} aria-keyshortcuts="Space" title="Take a frame into the contact sheet (Space)">
              <i aria-hidden="true" />shutter<kbd>Space</kbd>
            </button>
            <button type="button" className="pl-tbtn" aria-pressed={live} onClick={toggleLive} aria-keyshortcuts="L" title="Play or pause her walk through the scene (L)">
              <PlayIcon on={live} />{live ? "pause walk" : "live walk"}
            </button>
            <button type="button" className="pl-tbtn" aria-pressed={compare} onClick={toggleCompare} aria-keyshortcuts="C" title="Wipe against a balanced 50mm f/5.6 reference (C)">
              <CompareIcon />compare
            </button>
            <button type="button" className="pl-tbtn" aria-pressed={peaking} onClick={togglePeaking} aria-keyshortcuts="P" title="Focus peaking — draw the crisp edges in red (P)">
              <PeakIcon />peaking
            </button>
            <button type="button" className="pl-tbtn" aria-pressed={grid} onClick={() => setGrid(g => !g)} aria-keyshortcuts="G" title="Rule-of-thirds grid (G)">
              <GridIcon />grid
            </button>
            <button type="button" className="pl-tbtn" data-tour-btn="" aria-pressed={tour !== null} onClick={toggleTour} aria-keyshortcuts="T" title="Guided tour (T) — any click or key stops it">
              <TourIcon on={tour !== null} />{tour !== null ? "stop tour" : "tour"}
            </button>
            <button type="button" className="pl-tbtn" onClick={resetAll} aria-keyshortcuts="R" title="Back to the starting frame (R)">
              <ResetIcon />reset
            </button>
            <span className="pl-spacer" />
            <button
              type="button"
              className="pl-tbtn pl-tbtn-icon"
              data-on={sound ? "true" : "false"}
              onClick={toggleSound}
              aria-keyshortcuts="M"
              title={`Sound ${sound ? "on" : "off"} (M)`}
              aria-label={`Sound ${sound ? "on" : "off"}`}
            >
              <SoundIcon on={sound} />
            </button>
            <button ref={helpBtnRef} type="button" className="pl-tbtn pl-tbtn-icon" onClick={() => setHelp(h => !h)} aria-keyshortcuts="?" title="Every gesture and shortcut (?)" aria-label="Every gesture and shortcut">
              <HelpIcon />
            </button>
          </div>

          <div className="pl-moment" data-live={live ? "true" : "false"}>
            <span className="pl-lab">time in frame</span>
            <input
              ref={scrubRef}
              className="pl-range pl-scrub"
              type="range"
              min={0}
              max={WALK_CYCLE}
              step={0.01}
              defaultValue={0}
              style={{ "--p": "0%" } as CSSProperties}
              onChange={e => onScrub(Number(e.target.value))}
              aria-label="Scrub the walker through time"
              title="Scrub the moment she walks past — or play and pause with live walk"
            />
            <output ref={momentOutRef} className="pl-mtime">0.00 s</output>
          </div>

          <div className="pl-meters">
            <button
              type="button"
              className="pl-meter"
              data-tone={tone}
              onClick={balanceExposure}
              title="Click to balance exposure"
              aria-label={`Exposure meter: ${evText}, ${TONE_WORD[tone]}. Click to balance exposure.`}
            >
              <div className="pl-mhead">
                <span className="pl-lab">exposure meter</span>
                <span className="pl-mval">{evText} · <b>{TONE_WORD[tone]}</b></span>
              </div>
              <div className="pl-mbar">
                <div className="pl-mscale" />
                {[-3, -2, -1, 0, 1, 2, 3].map(t => (
                  <i key={t} className="pl-mtick" style={{ left: `${((t + 3) / 6) * 100}%` }}><em>{t > 0 ? `+${t}` : t}</em></i>
                ))}
                <span className="pl-needle" style={{ left: `${needle * 100}%` }} />
              </div>
              <div className="pl-mfoot"><span>dark</span><span>click meter to balance</span><span>bright</span></div>
            </button>

            <div className="pl-hist">
              <div className="pl-mhead">
                <span className="pl-lab">luma histogram</span>
                <span className="pl-mval">clip <b>{clip.toFixed(1)}%</b></span>
              </div>
              <div className="pl-hbars" role="img" aria-label="Brightness histogram of the current frame">
                {hist.map((v, bi) => <i key={bi} style={{ height: `${Math.max(3, (v / maxHist) * 100)}%` }} />)}
              </div>
              <div className="pl-hfoot"><span>shadows</span><span>highlights</span></div>
            </div>
          </div>

          <div className="pl-reads">
            <div className="pl-read">
              <span className="pl-lab">field of view</span>
              <b>{r.fov.toFixed(1)}°</b>
              <small>{FOCALS[i.fl]} mm lens on a 36×24 mm sensor</small>
            </div>
            <div className="pl-read">
              <span className="pl-lab">depth of field</span>
              <b>{r.dofSpan >= 999 ? "∞" : `${r.dofSpan.toFixed(1)} m`}</b>
              <small>crisp from {fmtM(r.dofNear)} to {fmtM(r.dofFar)}</small>
            </div>
            <div className="pl-read">
              <span className="pl-lab">max blur disc</span>
              <b>{fmtPx(maxBlur)}</b>
              <small>her {r.herBlur.toFixed(1)} · lanterns {r.lanternBlur.toFixed(1)} · skyline {r.skyBlur.toFixed(1)}</small>
            </div>
            <div className="pl-read">
              <span className="pl-lab">motion smear</span>
              <b>{fmtPx(r.motion)}</b>
              <small>1.25 m/s stride at {SHUTTER_LABELS[i.sh]}</small>
            </div>
          </div>

          <DepthStrip r={r} zone={zone} onZone={focusZone} />

          <div className="pl-film">
            <div className="pl-sechead">
              <span className="pl-lab">contact sheet</span>
              <span className="pl-film-right">
                <span className="pl-sub">{captures.length ? `${captures.length} frame${captures.length > 1 ? "s" : ""} · click one to restore its settings and moment` : "press Space or the shutter to freeze this frame"}</span>
                {captures.length > 0 && <button type="button" className="pl-filmclear" onClick={() => setCaptures([])}>clear</button>}
              </span>
            </div>
            <div className="pl-strip" data-empty={captures.length ? undefined : "true"}>
              {captures.length === 0 ? (
                <button type="button" className="pl-strip-empty" onClick={takePhoto}>
                  <i aria-hidden="true" />take your first frame
                </button>
              ) : captures.map(c => (
                <button key={c.id} type="button" className="pl-shot" onClick={() => restoreCapture(c)} title={`Bring back ${c.exif}`}>
                  <img src={c.url} alt="" draggable={false} />
                  <span className="pl-shot-meta">
                    <b>{FOCALS[c.idx.fl]}mm · {APER_LABELS[c.idx.ap]}</b>
                    <i>{SHUTTER_SHORT[c.idx.sh]} s · ISO&nbsp;{ISOS[c.idx.iso]}</i>
                    <em>focus · {ZONES[c.zone]}</em>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <aside className="pl-panel" aria-label="Camera controls">
          <section className="pl-psec">
            <div className="pl-sechead">
              <span className="pl-lab">recipes</span>
            </div>
            <div className="pl-recipes">
              {RECIPES.map((rec, ri) => {
                const active = sameIdx(rec.idx, idx) && rec.zone === zone
                return (
                  <button
                    key={rec.id}
                    type="button"
                    className="pl-recipe"
                    aria-pressed={active}
                    aria-keyshortcuts={String(ri + 1)}
                    onClick={() => loadRecipe(rec)}
                  >
                    <span className="pl-thumb">
                      <canvas ref={el => { thumbRefs.current[rec.id] = el }} width={W} height={H} aria-hidden="true" />
                      <kbd className="pl-rkey" aria-hidden="true">{ri + 1}</kbd>
                    </span>
                    <span className="pl-rtext">
                      <span className="pl-rname">{rec.name}<i aria-hidden="true" /></span>
                      <span className="pl-rnote">{rec.note}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </section>

          <section className="pl-psec">
            <div className="pl-sechead">
              <span className="pl-lab">the camera</span>
            </div>

            <ControlRow
              label="focal length" name="focal length" value={`${FOCALS[i.fl]} mm`}
              index={i.fl} count={FOCALS.length} lo="16 mm" hi="200 mm"
              onChange={v => change({ fl: v })}
            />

            <div className="pl-trihead">
              <div className="pl-trihead-l">
                <span className="pl-lab">exposure triangle</span>
              </div>
              <div className="pl-irisbox" title="Nine-blade aperture iris — watch it close as the f-number rises">
                <Iris fstop={s.fstop} />
                <div className="pl-irisval"><b>{APER_LABELS[i.ap]}</b><span>iris opening</span></div>
              </div>
            </div>

            <ControlRow
              label="aperture / f-stop" name="aperture" value={APER_LABELS[i.ap]!}
              index={i.ap} count={APERS.length} lo="f/1.4" hi="f/22"
              onChange={v => change({ ap: v })}
              lock={{ on: locks.ap, toggle: () => toggleLock("ap") }}
              follow={follow === "ap"}
            />
            <ControlRow
              label="shutter" name="shutter" value={SHUTTER_LABELS[i.sh]!}
              index={i.sh} count={SHUTTERS.length} lo="1/2000 s" hi="1 s"
              onChange={v => change({ sh: v })}
              lock={{ on: locks.sh, toggle: () => toggleLock("sh") }}
              follow={follow === "sh"}
            />
            <ControlRow
              label="ISO" name="ISO" value={`ISO ${ISOS[i.iso]}`}
              index={i.iso} count={ISOS.length} lo="100" hi="25600"
              onChange={v => change({ iso: v })}
              lock={{ on: locks.iso, toggle: () => toggleLock("iso") }}
              follow={follow === "iso"}
            />

            <p className="pl-trinote" data-on={locksOn.length === 2 ? "true" : undefined}>{lockNote}</p>
            <button
              type="button"
              className="pl-balance"
              onClick={balanceExposure}
              disabled={allLocked}
              aria-keyshortcuts="B"
              title="Solve the open exposure controls for 0 EV"
            >
              <span>balance exposure</span>
              <span className="pl-balance-end">{allLocked ? "unlock one" : "→ 0 EV"} <kbd>B</kbd></span>
            </button>
          </section>

        </aside>
      </div>

      {help && (
        <div className="pl-modal" role="dialog" aria-modal="true" aria-label="Gestures and shortcuts" onClick={e => { if (e.target === e.currentTarget) setHelp(false) }}>
          <div className="pl-sheet">
            <div className="pl-sheethead">
              <span className="pl-kicker"><i className="pl-mark" />cheat sheet</span>
              <button ref={closeBtnRef} type="button" className="pl-x" onClick={() => setHelp(false)} aria-label="Close cheat sheet">×</button>
            </div>
            <div className="pl-sheetgrid">
              <div className="pl-sheetcol">
                <h4>on the photograph</h4>
                <dl>
                  <dt>drag ↔</dt><dd>zoom focal length</dd>
                  <dt>drag ↕</dt><dd>aperture</dd>
                  <dt>⇧ + drag ↕</dt><dd>shutter</dd>
                  <dt>⌥ + drag ↕</dt><dd>ISO</dd>
                  <dt>⌘ + scroll</dt><dd>zoom focal (or pinch) · ⇧ shutter · ⌥ ISO</dd>
                  <dt>double-click</dt><dd>balance exposure</dd>
                  <dt>click a ring</dt><dd>focus her · lanterns · skyline</dd>
                  <dt>inside compare</dt><dd>drag the split to wipe</dd>
                </dl>
              </div>
              <div className="pl-sheetcol">
                <h4>on the keyboard</h4>
                <dl>
                  <dt><kbd>Space</kbd></dt><dd>take a frame</dd>
                  <dt><kbd>L</kbd></dt><dd>live walk play / pause</dd>
                  <dt><kbd>C</kbd> <kbd>G</kbd> <kbd>P</kbd></dt><dd>compare · grid · peaking</dd>
                  <dt><kbd>T</kbd> <kbd>R</kbd></dt><dd>guided tour · reset</dd>
                  <dt><kbd>B</kbd></dt><dd>balance exposure</dd>
                  <dt><kbd>M</kbd></dt><dd>sound on / off</dd>
                  <dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>focal length</dd>
                  <dt><kbd>↑</kbd> <kbd>↓</kbd></dt><dd>aperture · with ⇧ shutter · with ⌥ ISO</dd>
                  <dt><kbd>1</kbd>–<kbd>4</kbd></dt><dd>recipes</dd>
                  <dt><kbd>?</kbd></dt><dd>this sheet · <kbd>Esc</kbd> closes</dd>
                </dl>
              </div>
              <div className="pl-sheetcol">
                <h4>on the toolbars</h4>
                <dl>
                  <dt>time in frame</dt><dd>scrub her walk to any moment; live plays it from there</dd>
                  <dt>contact sheet</dt><dd>click a captured frame to restore its settings and moment</dd>
                  <dt>lock two</dt><dd>the third exposure control compensates when you move either locked one</dd>
                  <dt>depth strip</dt><dd>click a plane to rack focus</dd>
                  <dt>meter</dt><dd>click to balance; the histogram shows clipping</dd>
                </dl>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

createRoot(document.getElementById("root")!).render(<App />)
