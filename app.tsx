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
// Shareable frame state. Settings, focus and moment live in the URL hash and
// in localStorage, so a link (or a reload) brings back the exact same frame.

type Saved = { idx: Idx; zone: number; time: number; compare: boolean; peaking: boolean; grid: boolean; zebra: boolean; locks: Locks }
const DEFAULT_SAVED: Saved = { idx: DEFAULT_IDX, zone: 0, time: 0, compare: false, peaking: false, grid: false, zebra: false, locks: NO_LOCKS }

function encodeSaved(s: Saved) {
  const lk = IDX_KEYS.filter(k => s.locks[k]).join(".")
  return `fl=${s.idx.fl}&ap=${s.idx.ap}&sh=${s.idx.sh}&iso=${s.idx.iso}&z=${s.zone}&t=${s.time.toFixed(2)}${s.compare ? "&c=1" : ""}${s.peaking ? "&p=1" : ""}${s.grid ? "&g=1" : ""}${s.zebra ? "&zb=1" : ""}${lk ? `&lk=${lk}` : ""}`
}

function decodeSaved(qs: string): Saved | null {
  let p: URLSearchParams
  try { p = new URLSearchParams(qs.replace(/^[#?]/, "")) } catch { return null }
  const int = (k: string, max: number) => {
    const v = p.get(k)
    if (v === null || !/^\d+$/.test(v)) return null
    const n = Number(v)
    return n >= 0 && n < max ? n : null
  }
  const fl = int("fl", FOCALS.length), ap = int("ap", APERS.length), sh = int("sh", SHUTTERS.length), iso = int("iso", ISOS.length), z = int("z", 3)
  if (fl === null || ap === null || sh === null || iso === null || z === null) return null
  const t = clamp(Number(p.get("t") ?? 0) || 0, 0, WALK_CYCLE)
  const lk = (p.get("lk") ?? "").split(".").filter(k => k === "ap" || k === "sh" || k === "iso")
  const locks: Locks = { ap: lk.includes("ap"), sh: lk.includes("sh"), iso: lk.includes("iso") }
  // A link never carries all three locks: the last one gives way to the rule.
  const locked = IDX_KEYS.filter(k => locks[k])
  if (locked.length === 3) locks[locked[2]!] = false
  return {
    idx: { fl, ap, sh, iso }, zone: z, time: t,
    compare: p.get("c") === "1", peaking: p.get("p") === "1", grid: p.get("g") === "1", zebra: p.get("zb") === "1",
    locks,
  }
}

function readInitial(): { state: Saved; source: "hash" | "storage" | "default" } {
  if (typeof location !== "undefined" && location.hash.length > 1) {
    const s = decodeSaved(location.hash.slice(1))
    if (s) return { state: s, source: "hash" }
  }
  try {
    const raw = localStorage.getItem("light-lab:state")
    if (raw) {
      const s = decodeSaved(raw)
      if (s) return { state: s, source: "storage" }
    }
  } catch { /* ignore */ }
  return { state: DEFAULT_SAVED, source: "default" }
}

const INITIAL = readInitial()
const prefersReduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches

function storeState(s: Saved) {
  try { localStorage.setItem("light-lab:state", encodeSaved(s)) } catch { /* ignore */ }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true }
  } catch { /* fall through to the legacy path */ }
  try {
    const ta = document.createElement("textarea")
    ta.value = text
    ta.setAttribute("readonly", "")
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0"
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand("copy")
    ta.remove()
    return ok
  } catch { return false }
}

const blurFor = (r: Report, z: number) => (z === 0 ? r.herBlur : z === 1 ? r.lanternBlur : r.skyBlur)
const pngName = (i: Idx) => `light-lab_${FOCALS[i.fl]}mm_f${APERS[i.ap]}_${SHUTTER_SHORT[i.sh]!.replace("/", "-")}_ISO${ISOS[i.iso]}.png`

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
function retryPhoto() { photoPromise = null }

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

type SoundKind = "shutter" | "focus" | "tick" | "latch" | "unlatch" | "paper" | "thunk" | "deny" | "settle"
let audioCtx: AudioContext | null = null
let noiseBuf: AudioBuffer | null = null
let masterVol = 0.8
let soundOn = true
function setMasterVol(v: number) { masterVol = clamp(v, 0, 1.2) }
/** Respect the mute toggle, and optionally tap a short haptic on devices that have one. */
function play(kind: SoundKind, haptic = false) {
  if (soundOn) sfx(kind)
  if (haptic) { try { navigator.vibrate?.(8) } catch { /* ignore */ } }
}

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
    noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.4), ctx.sampleRate)
    const d = noiseBuf.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
  }
  return noiseBuf
}

/** A small synthesized camera palette: shutter clack, focus blip, slider
 *  detents, lock latches, paper, a soft thunk, deny and settle chimes. */
function sfx(kind: SoundKind) {
  const mv = masterVol
  if (mv <= 0.001) return
  const ctx = audio()
  if (!ctx) return
  try {
    const t = ctx.currentTime + 0.004
    const out = ctx.destination
    const tone = (type: OscillatorType, f0: number, f1: number, peak: number, dur: number, at = t) => {
      const o = ctx.createOscillator()
      o.type = type
      o.frequency.setValueAtTime(f0, at)
      if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), at + dur)
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.0001, at)
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * mv), at + Math.min(0.006, dur * 0.25))
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur)
      o.connect(g).connect(out)
      o.start(at); o.stop(at + dur + 0.02)
    }
    const burst = (freq: number, q: number, peak: number, decay: number, at = t, delay = 0.003) => {
      const src = ctx.createBufferSource()
      src.buffer = noise(ctx)
      const bp = ctx.createBiquadFilter()
      bp.type = "bandpass"; bp.frequency.value = freq; bp.Q.value = q
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.0001, at)
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * mv), at + delay)
      g.gain.exponentialRampToValueAtTime(0.0001, at + decay)
      src.connect(bp).connect(g).connect(out)
      src.start(at); src.stop(at + decay + 0.02)
    }
    if (kind === "shutter") {
      burst(2400, 0.9, 0.24, 0.05)
      burst(1500, 0.9, 0.16, 0.075, t + 0.06, 0.004)
      tone("sine", 150, 68, 0.1, 0.085)
    } else if (kind === "focus") tone("sine", 1568, 1568, 0.045, 0.065)
    else if (kind === "tick") tone("triangle", 1750, 1250, 0.034, 0.026)
    else if (kind === "latch") { burst(3100, 1.4, 0.09, 0.025, t, 0.002); tone("triangle", 240, 150, 0.05, 0.04) }
    else if (kind === "unlatch") burst(2300, 1.2, 0.05, 0.028, t, 0.002)
    else if (kind === "paper") burst(1600, 0.55, 0.055, 0.24, t, 0.022)
    else if (kind === "thunk") tone("sine", 120, 54, 0.1, 0.11)
    else if (kind === "deny") { tone("triangle", 185, 150, 0.055, 0.07, t); tone("triangle", 160, 130, 0.045, 0.075, t + 0.1) }
    else if (kind === "settle") { tone("sine", 880, 880, 0.035, 0.07, t); tone("sine", 1320, 1320, 0.03, 0.09, t + 0.07) }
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

function ShareIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M5 2H2v8h8V7" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6.4 1h4.6v4.6M10.6 1.4 5.6 6.4" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
function SaveIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M6 1.5v6M3.6 5.4 6 7.8l2.4-2.4M2 9.5h8" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" />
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
        {/* Blades twist a little as the opening changes, so stopping down reads as motion. */}
        <g transform={`rotate(${(Math.log2(shown / 1.4) * 4.5).toFixed(2)} 24 24)`}>
          <path d={`M-4 -4H52V52H-4Z ${hole}`} fillRule="evenodd" fill="#0b0d13" />
          <path d={`M-4 -4H52V52H-4Z ${hole}`} fillRule="evenodd" fill="none" stroke="rgba(255,255,255,.08)" strokeWidth="1.4" />
          {seams.map((l, k) => <line key={k} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke="rgba(255,255,255,.22)" strokeWidth=".8" />)}
          <polygon points={verts.map(v => v.join(",")).join(" ")} fill="none" stroke="rgba(255,255,255,.5)" strokeWidth=".9" />
        </g>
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

// Zebra stripes over blown highlights — the warning a camera monitor gives.
function drawZebra(bytes: Uint8Array, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
  if (canvas.width !== W) { canvas.width = W; canvas.height = H }
  const img = ctx.createImageData(W, H)
  const o = img.data
  const T = 232
  for (let y = 0; y < H; y++) {
    let p = y * W * 4
    for (let x = 0; x < W; x++, p += 4) {
      const r = bytes[p]!, g = bytes[p + 1]!, b = bytes[p + 2]!
      if (Math.max(r, g, b) >= T && ((x + y) & 7) < 3) {
        o[p] = 6; o[p + 1] = 6; o[p + 2] = 8; o[p + 3] = 205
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
  const svgRef = useRef<SVGSVGElement | null>(null)
  const dragId = useRef<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dragZone, setDragZone] = useState<number | null>(null)
  const planesRef = useRef({ r, dmax, planes, zone })
  planesRef.current = { r, dmax, planes, zone }

  // Dragging anywhere along the strip racks focus to the nearest plane.
  const pick = (clientX: number) => {
    const svg = svgRef.current
    if (!svg) return
    const rect = svg.getBoundingClientRect()
    if (rect.width < 1) return
    const { dmax: dm, planes: pl, zone: zn } = planesRef.current
    const xv = clamp((clientX - rect.left) / rect.width, 0, 1) * 720
    let best = zn
    let bd = Infinity
    for (const p of pl) {
      const px = 18 + (Math.min(p.dist, dm) / dm) * 684
      const d = Math.abs(px - xv)
      if (d < bd) { bd = d; best = p.z }
    }
    setDragZone(best)
    onZone(best)
  }
  const endDrag = (e: PointerEvent<SVGRectElement>) => {
    if (dragId.current !== e.pointerId) return
    dragId.current = null
    setDragging(false)
    setDragZone(null)
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
  }

  return (
    <div className="pl-depth">
      <div className="pl-sechead">
        <span className="pl-lab">focus planes</span>
        <span className="pl-sub">focus at <b>{fmtM(r.focusDist)}</b> · drag the band to rack focus</span>
      </div>
      <svg ref={svgRef} className="pl-dsvg" data-drag={dragging ? "true" : undefined} viewBox="0 0 720 104" role="group" aria-label="Focus planes by distance">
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
              data-active={active ? "true" : undefined}
              data-dragging={dragging && dragZone === p.z ? "true" : undefined}
              onClick={() => onZone(p.z)}
              onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onZone(p.z) } }}
              role="button"
              tabIndex={0}
              aria-label={`Focus on ${p.name} at ${fmtM(p.dist)}`}
              aria-pressed={active}
            >
              <circle cx={cx} cy={25} r={rad} fill={p.color} fillOpacity={active ? 0.95 : 0.55} stroke={active ? "#fff" : "none"} strokeWidth="1.2" />
              {active && (
                <>
                  <circle className="pl-bdisc" cx={cx} cy={25} r={rad + 4.5} fill="none" stroke={p.color} strokeOpacity=".55" />
                  {p.blur > 0.6 && <circle className="pl-bdisc" cx={cx} cy={25} r={Math.min(19, rad + 7)} fill="none" stroke={p.color} strokeOpacity=".28" strokeDasharray="2 3" />}
                </>
              )}
              <line x1={cx} x2={cx} y1={active ? 44 : 49} y2={active ? 72 : 68} stroke={active ? "#ff4057" : "rgba(255,255,255,.35)"} strokeWidth={active ? 1.6 : 1} />
              <text x={lx} y={87} textAnchor="middle" fontSize="11" letterSpacing=".8" fill={active ? "#fff" : "#b0b0b0"}>{p.name}</text>
              <text x={lx} y={100} textAnchor="middle" fontSize="9.5" fill={active ? "#ff8a98" : "#747474"}>{fmtM(p.dist)} · {p.blur.toFixed(1)} px</text>
            </g>
          )
        })}
        <rect
          className="pl-depthhit"
          x={0}
          y={28}
          width={720}
          height={52}
          fill="transparent"
          role="presentation"
          onPointerDown={e => {
            if (e.pointerType === "mouse" && e.button !== 0) return
            dragId.current = e.pointerId
            setDragging(true)
            try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
            pick(e.clientX)
          }}
          onPointerMove={e => { if (dragId.current === e.pointerId) pick(e.clientX) }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        />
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
  def: number
  onChange: (i: number) => void
  lock?: { on: boolean; toggle: () => void }
  follow?: boolean
  notch?: boolean
}

function ControlRow({ label, name, value, index, count, lo, hi, def, onChange, lock, follow, notch }: RowProps) {
  const pct = count > 1 ? (index / (count - 1)) * 100 : 0
  const style = { "--p": `${pct}%` } as CSSProperties
  const inputRef = useRef<HTMLInputElement | null>(null)
  const cbRef = useRef(onChange)
  cbRef.current = onChange
  const idxRef = useRef(index)
  idxRef.current = index
  const countRef = useRef(count)
  countRef.current = count
  const [pulse, setPulse] = useState(0)
  const [showLabel, setShowLabel] = useState(false)
  const labelTimer = useRef(0)

  const flashLabel = () => {
    setShowLabel(true)
    window.clearTimeout(labelTimer.current)
    labelTimer.current = window.setTimeout(() => setShowLabel(false), 900)
  }
  // Every committed step lands with a detent tick, a pulse on the tick mark and
  // a floating value label at the thumb.
  const commit = (v: number) => {
    const next = clamp(Math.round(v), 0, countRef.current - 1)
    if (next === idxRef.current) return
    setPulse(p => p + 1)
    play("tick")
    flashLabel()
    cbRef.current(next)
  }
  useEffect(() => () => window.clearTimeout(labelTimer.current), [])

  // Wheel over a focused slider nudges one stop; wheel anywhere else scrolls the page.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    let acc = 0
    const onWheel = (e: WheelEvent) => {
      if (document.activeElement !== el) { acc = 0; return }
      e.preventDefault()
      acc += e.deltaY * (e.deltaMode === 1 ? 32 : 1)
      const steps = acc > 0 ? Math.floor(acc / 36) : Math.ceil(acc / 36)
      if (!steps) return
      acc -= steps * 36
      const cur = idxRef.current
      const next = clamp(cur + steps, 0, countRef.current - 1)
      if (next === cur) return
      setPulse(p => p + 1)
      play("tick")
      flashLabel()
      cbRef.current(next)
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  return (
    <div className="pl-row" data-locked={lock?.on ? "true" : "false"} data-follow={follow ? "true" : undefined} data-typing={showLabel ? "true" : undefined} data-notch={notch ? "true" : undefined}>
      <div className="pl-rowtop">
        <span className="pl-lab">{label}{follow && <em className="pl-auto">auto</em>}</span>
        <div className="pl-rowval">
          <button type="button" className="pl-step" onClick={() => commit(index - 1)} disabled={index <= 0} aria-label={`${name} one step down`}>−</button>
          <output className="pl-val" key={value} aria-label={name}>{value}</output>
          <button type="button" className="pl-step" onClick={() => commit(index + 1)} disabled={index >= count - 1} aria-label={`${name} one step up`}>+</button>
          {lock && (
            <button
              type="button"
              className="pl-lock"
              aria-pressed={lock.on}
              aria-label={`${lock.on ? "Unlock" : "Lock"} ${name}`}
              title={`${lock.on ? "Unlock" : "Lock"} ${name} — lock two settings and the third follows`}
              onClick={lock.toggle}
            >
              <span className="pl-lockico" key={lock.on ? "on" : "off"}><LockIcon locked={lock.on} /></span>
            </button>
          )}
        </div>
      </div>
      <div className="pl-rangebox">
        <input
          ref={inputRef}
          className="pl-range"
          type="range"
          min={0}
          max={count - 1}
          step={1}
          value={index}
          style={style}
          onChange={e => commit(Number(e.target.value))}
          onPointerDown={flashLabel}
          onDoubleClick={e => { e.preventDefault(); e.stopPropagation(); commit(def) }}
          aria-label={label}
          aria-valuetext={value}
          title="Drag to set · double-click to reset"
        />
        <span className="pl-ticklabel" aria-hidden="true" style={{ left: `${pct}%` }}>{value}</span>
      </div>
      <div className="pl-ticks" aria-hidden="true">
        {Array.from({ length: count }, (_, k) => k === index
          ? <i key={`on-${pulse}`} data-on="1" data-pulse="1" />
          : <i key={k} data-on="0" />)}
      </div>
      <div className="pl-ends" aria-hidden="true"><span>{lo}</span><span>{hi}</span></div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// The lab.

type Capture = { id: number; url: string; idx: Idx; zone: number; time: number; exif: string; ev: number }
type Toast = { id: number; text: string; action?: { label: string; run: () => void }; hold?: number }
type PeekData = { src: string; title: string; sub: string }

type DragState =
  | { kind: "split"; id: number }
  | { kind: "gesture"; id: number; mode: "lens" | "sh" | "iso"; x0: number; y0: number; base: Idx; axis?: "x" | "y"; tap?: number }

function App() {
  const boot = INITIAL.state
  const [idx, setIdx] = useState<Idx>(INITIAL.source === "hash" ? DEFAULT_IDX : boot.idx)
  const [zone, setZone] = useState(boot.zone)
  const [locks, setLocks] = useState<Locks>(boot.locks)
  const [ready, setReady] = useState(false)
  const [err, setErr] = useState("")
  const [slow, setSlow] = useState(false)
  const [live, setLive] = useState(false)
  const [compare, setCompare] = useState(boot.compare)
  const [grid, setGrid] = useState(boot.grid)
  const [zebra, setZebra] = useState(boot.zebra)
  const [split, setSplit] = useState(0.5)
  const [clip, setClip] = useState(0)
  const [hist, setHist] = useState<number[]>(() => new Array(32).fill(0))
  const [dragging, setDragging] = useState<"split" | "lens" | "sh" | "iso" | null>(null)
  const [peaking, setPeaking] = useState(boot.peaking)
  const [captures, setCaptures] = useState<Capture[]>([])
  const [flash, setFlash] = useState(0)
  const [tour, setTour] = useState<number | null>(null)
  const [help, setHelp] = useState(false)
  const [sound, setSound] = useState(() => { try { return localStorage.getItem("light-lab:sound") !== "0" } catch { return true } })
  const [vol, setVol] = useState(() => {
    try {
      const raw = localStorage.getItem("light-lab:vol")
      if (raw !== null) { const v = Number(raw); if (Number.isFinite(v) && v >= 0 && v <= 1) return v }
    } catch { /* ignore */ }
    return 0.8
  })
  const [played, setPlayed] = useState(false)
  const [follow, setFollow] = useState<IdxKey | null>(null)
  const [blink, setBlink] = useState(0)
  const [dragAxis, setDragAxis] = useState<"x" | "y" | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const [announce, setAnnounce] = useState("")
  const [shake, setShake] = useState(0)
  const [bootKey, setBootKey] = useState(0)
  const [evFlash, setEvFlash] = useState(0)
  const [peek, setPeek] = useState<PeekData | null>(null)
  const [linkBox, setLinkBox] = useState<{ top: number; height: number } | null>(null)

  const idxRef = useRef(idx)
  const zoneRef = useRef(zone)
  const locksRef = useRef(locks)
  const liveRef = useRef(false)
  const compareRef = useRef(compare)
  const splitRef = useRef(0.5)
  const wasmRef = useRef<PhotoWasm | null>(null)
  const dirtyRef = useRef(false)
  const tweenRef = useRef<{ from: Idx; to: Idx; t0: number; dur: number } | null>(null)
  const liveStartRef = useRef(0)
  const lastLiveRef = useRef(0)
  const lastStatsRef = useRef(0)
  const coastRef = useRef<{ base: number; t0: number } | null>(null)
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
  const peakingRef = useRef(peaking)
  const zebraCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const zebraCtxRef = useRef<CanvasRenderingContext2D | null>(null)
  const zebraOnRef = useRef(zebra)
  const timeRef = useRef(boot.time)
  const momentRef = useRef<HTMLDivElement | null>(null)
  const scrubRef = useRef<HTMLInputElement | null>(null)
  const momentOutRef = useRef<HTMLOutputElement | null>(null)
  const tourRef = useRef<number | null>(null)
  const tourApiRef = useRef<TourApi | null>(null)
  const helpRef = useRef(false)
  const captureSeq = useRef(0)
  const soundRef = useRef(sound)
  soundRef.current = sound
  soundOn = sound
  setMasterVol(vol)
  const gridRef = useRef(grid)
  gridRef.current = grid
  zebraOnRef.current = zebra
  const volRef = useRef(vol)
  volRef.current = vol
  const followTimer = useRef(0)
  const pendingFlyRef = useRef<{ url: string; rect: DOMRect } | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const helpBtnRef = useRef<HTMLButtonElement | null>(null)
  const sheetRef = useRef<HTMLDivElement | null>(null)
  const exposureRef = useRef<HTMLDivElement | null>(null)
  const toastIdRef = useRef(0)
  const toastTimer = useRef(0)
  const persistTimer = useRef(0)
  const slowTimer = useRef(0)
  const bootTimer = useRef(0)
  const bootDoneRef = useRef(false)
  const recipeHoldRef = useRef({ timer: 0, fired: false })
  const printHoldRef = useRef({ timer: 0, fired: false })
  const peekRef = useRef<PeekData | null>(null)
  peekRef.current = peek
  const capturesRef = useRef(captures)
  capturesRef.current = captures

  const dismissToast = useCallback(() => {
    window.clearTimeout(toastTimer.current)
    setToast(null)
  }, [])
  const showToast = useCallback((text: string, opts?: { action?: Toast["action"]; hold?: number }) => {
    window.clearTimeout(toastTimer.current)
    const id = ++toastIdRef.current
    setToast({ id, text, action: opts?.action, hold: opts?.hold })
    setAnnounce(text)
    toastTimer.current = window.setTimeout(() => { setToast(t => (t && t.id === id ? null : t)) }, opts?.hold ?? 2600)
  }, [])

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

  // Hold the background still while the cheat sheet is open, and keep Tab inside it.
  useEffect(() => {
    if (!help) return
    const prev = document.body.style.overflow
    document.body.style.overflow = "hidden"
    closeBtnRef.current?.focus()
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return
      const sheet = sheetRef.current
      if (!sheet) return
      const items = Array.from(sheet.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), a[href]"))
        .filter(el => el.offsetParent !== null)
      if (!items.length) return
      const first = items[0]!
      const last = items[items.length - 1]!
      const active = document.activeElement as HTMLElement | null
      const inside = !!active && sheet.contains(active)
      if (e.shiftKey && (active === first || !inside)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && (active === last || !inside)) { e.preventDefault(); first.focus() }
    }
    document.addEventListener("keydown", onTab)
    return () => {
      document.removeEventListener("keydown", onTab)
      document.body.style.overflow = prev
      helpBtnRef.current?.focus()
    }
  }, [help])

  const finishLoad = useCallback((w: PhotoWasm) => {
    wasmRef.current = w
    dirtyRef.current = true
    window.clearTimeout(slowTimer.current)
    setSlow(false)
    setErr("")
    setReady(true)
    // Opening a shared link: glide from the default frame to the shared setup.
    if (INITIAL.source === "hash" && !sameIdx(DEFAULT_IDX, INITIAL.state.idx) && !prefersReduced()) {
      tweenRef.current = { from: { ...DEFAULT_IDX }, to: { ...INITIAL.state.idx }, t0: performance.now() + 200, dur: 640 }
    }
    if (!bootDoneRef.current && !prefersReduced()) {
      bootDoneRef.current = true
      setBootKey(k => k + 1)
      window.clearTimeout(bootTimer.current)
      bootTimer.current = window.setTimeout(() => setBootKey(0), 860)
    }
  }, [])

  const retryLoad = useCallback(() => {
    retryPhoto()
    setErr("")
    setSlow(false)
    window.clearTimeout(slowTimer.current)
    slowTimer.current = window.setTimeout(() => setSlow(true), 2500)
    setReady(false)
    loadPhoto()
      .then(finishLoad)
      .catch(() => { window.clearTimeout(slowTimer.current); setSlow(false); setErr("photo.wasm could not be loaded.") })
  }, [finishLoad])

  // Load the optics module once.
  useEffect(() => {
    let alive = true
    window.clearTimeout(slowTimer.current)
    slowTimer.current = window.setTimeout(() => { if (alive) setSlow(true) }, 2500)
    loadPhoto()
      .then(w => { if (alive) finishLoad(w) })
      .catch(() => {
        if (!alive) return
        window.clearTimeout(slowTimer.current)
        setSlow(false)
        setErr("photo.wasm could not be loaded.")
      })
    return () => { alive = false; window.clearTimeout(slowTimer.current); window.clearTimeout(bootTimer.current) }
  }, [finishLoad])

  // Remember the last setup, and keep the address bar in step so it can be shared.
  const persistNow = useCallback(() => {
    const s: Saved = { idx: idxRef.current, zone: zoneRef.current, time: timeRef.current, compare: compareRef.current, peaking: peakingRef.current, grid: gridRef.current, zebra: zebraOnRef.current, locks: locksRef.current }
    const enc = encodeSaved(s)
    storeState(s)
    try {
      if (enc === encodeSaved(DEFAULT_SAVED)) {
        if (location.hash) history.replaceState(null, "", location.pathname + location.search)
      } else if (location.hash !== `#${enc}`) {
        history.replaceState(null, "", `#${enc}`)
      }
    } catch { /* sandboxed or file context */ }
  }, [])
  const schedulePersist = useCallback(() => {
    window.clearTimeout(persistTimer.current)
    persistTimer.current = window.setTimeout(persistNow, 300)
  }, [persistNow])
  useEffect(() => {
    schedulePersist()
    return () => window.clearTimeout(persistTimer.current)
  }, [idx, zone, locks, compare, peaking, grid, zebra, live, schedulePersist])

  // A reload that brings back a remembered setup says so, quietly.
  useEffect(() => {
    if (INITIAL.source !== "storage") return
    const id = window.setTimeout(() => showToast("last setup restored", { hold: 2200 }), 550)
    return () => window.clearTimeout(id)
  }, [showToast])

  // Throttled screen-reader summary of the frame as settings change.
  useEffect(() => {
    if (!ready) return
    const id = window.setTimeout(() => {
      const rr = wasmRef.current ? readReport(wasmRef.current, idx, zone) : null
      const ev = rr ? rr.ev : 0
      setAnnounce(`${exifOf(idx)}, focus ${ZONES[zone]}, ${fmtEv(ev)} ${TONE_WORD[toneOf(ev)]}`)
    }, 340)
    return () => window.clearTimeout(id)
  }, [ready, idx, zone])

  // A small service worker keeps the lab usable offline after the first visit.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return
    const ok = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1"
    if (!ok) return
    const id = window.setTimeout(() => {
      navigator.serviceWorker.register("./sw.js").catch(() => { /* offline is a bonus */ })
    }, 1400)
    return () => window.clearTimeout(id)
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
    const p = `${clamp((t / WALK_CYCLE) * 100, 0, 100)}%`
    const el = scrubRef.current
    if (el) {
      el.value = String(t)
      el.style.setProperty("--p", p)
      el.setAttribute("aria-valuetext", `${t.toFixed(2)} seconds`)
    }
    if (momentRef.current) {
      momentRef.current.style.setProperty("--p", p)
      momentRef.current.style.setProperty("--pf", String(clamp(t / WALK_CYCLE, 0, 1)))
    }
    if (momentOutRef.current) momentOutRef.current.textContent = `${t.toFixed(2)} s`
  }, [])
  useEffect(() => { syncMoment(timeRef.current) }, [syncMoment])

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
    // Zebra warning stripes read the same fresh pixels.
    const zc = zebraCanvasRef.current
    if (zebraOnRef.current && zc) {
      if (!zebraCtxRef.current) zebraCtxRef.current = zc.getContext("2d")
      if (zebraCtxRef.current) drawZebra(w.bytes, zc, zebraCtxRef.current)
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
      } else {
        // Pausing the walk eases out over a few frames instead of stopping dead.
        const c = coastRef.current
        if (c) {
          const p = (now - c.t0) / 420
          if (p >= 1) coastRef.current = null
          else {
            const t = clamp(c.base + 0.16 * (1 - Math.pow(1 - p, 2)), 0, WALK_CYCLE)
            timeRef.current = t
            syncMoment(t)
            dirtyRef.current = true
          }
        }
        if (!dirtyRef.current) return
      }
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
  const baseReport = useMemo<Report | null>(() => {
    const w = wasmRef.current
    return ready && w ? readReport(w, BASE_IDX, 0) : null
  }, [ready])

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
    const cur = idxRef.current
    const target = balanceIdx(cur, locksRef.current)
    if (sameIdx(cur, target) || Math.abs(evOf(cur)) < 0.05) {
      // Already on zero: nothing to move, just acknowledge it.
      setEvFlash(f => f + 1)
      play("tick")
      return
    }
    const stops = Math.abs(target.fl - cur.fl) + Math.abs(target.ap - cur.ap) + Math.abs(target.sh - cur.sh) + Math.abs(target.iso - cur.iso)
    const dur = Math.min(540, clamp(260 + stops * 42, 300, 620))
    startTween(target, 540)
    window.setTimeout(() => {
      setEvFlash(f => f + 1)
      play("settle")
    }, prefersReduced() ? 30 : dur + 30)
  }, [startTween])

  const toggleLock = useCallback((k: IdxKey) => {
    const cur = locksRef.current
    // One exposure control always has to stay free to absorb a change.
    if (!cur[k] && IDX_KEYS.every(x => x === k || cur[x])) {
      setShake(n => n + 1)
      play("deny", true)
      showToast("one control must stay free")
      return
    }
    const next = { ...cur, [k]: !cur[k] }
    setLocksBoth(next)
    play(next[k] ? "latch" : "unlatch", next[k])
  }, [setLocksBoth, showToast])

  const toggleSound = useCallback(() => {
    const next = !soundRef.current
    soundRef.current = next
    soundOn = next
    setSound(next)
    try { localStorage.setItem("light-lab:sound", next ? "1" : "0") } catch { /* ignore */ }
    if (next) sfx("focus")
  }, [])

  const setVolume = useCallback((v: number) => {
    const next = clamp(v, 0, 1)
    volRef.current = next
    setVol(next)
    setMasterVol(next)
    try { localStorage.setItem("light-lab:vol", String(next)) } catch { /* ignore */ }
  }, [])

  const toggleZebra = useCallback(() => {
    zebraOnRef.current = !zebraOnRef.current
    setZebra(zebraOnRef.current)
    dirtyRef.current = true
    play("tick")
  }, [])

  const loadRecipe = useCallback((rec: Recipe) => {
    setLocksBoth(NO_LOCKS)
    setZoneSafe(rec.zone)
    // A recipe shows the whole composition, so it always starts from her mark.
    if (timeRef.current !== 0) { timeRef.current = 0; syncMoment(0) }
    startTween(rec.idx)
    play("focus")
    showToast(`recipe · ${rec.name}`)
  }, [setLocksBoth, setZoneSafe, startTween, syncMoment, showToast])

  const toggleLive = useCallback(() => {
    if (liveRef.current) {
      liveRef.current = false
      coastRef.current = prefersReduced() ? null : { base: timeRef.current, t0: performance.now() }
      setLive(false)
      dirtyRef.current = true
      schedulePersist()
    } else {
      if (timeRef.current >= WALK_CYCLE - 0.04) {
        timeRef.current = 0
        syncMoment(0)
      }
      coastRef.current = null
      liveRef.current = true
      liveStartRef.current = performance.now() - timeRef.current * 1000
      lastLiveRef.current = 0
      dirtyRef.current = true
      setLive(true)
      play("tick")
    }
  }, [syncMoment, schedulePersist])

  /** Scrubbing time freezes the walk wherever the thumb lands. */
  const onScrub = useCallback((v: number) => {
    if (liveRef.current) {
      liveRef.current = false
      setLive(false)
    }
    coastRef.current = null
    const t = clamp(v, 0, WALK_CYCLE)
    timeRef.current = t
    syncMoment(t)
    dirtyRef.current = true
    schedulePersist()
  }, [syncMoment, schedulePersist])

  const togglePeaking = useCallback(() => {
    peakingRef.current = !peakingRef.current
    setPeaking(peakingRef.current)
    dirtyRef.current = true
    play("tick")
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
    play("shutter", true)
    setFlash(f => f + 1)
    const snap = () => {
      const rect = canvasRef.current?.getBoundingClientRect()
      if (rect) pendingFlyRef.current = { url: cap.url, rect }
      setCaptures(list => [cap, ...list].slice(0, 10))
      play("paper")
    }
    if (prefersReduced()) snap()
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
    if (!prefersReduced()) setBlink(b => b + 1)
    play("thunk")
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
    play("focus")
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

  /** Copy a link that reopens this exact frame, settings and focus included. */
  const shareState = useCallback(async () => {
    const s: Saved = { idx: idxRef.current, zone: zoneRef.current, time: timeRef.current, compare: compareRef.current, peaking: peakingRef.current, grid: gridRef.current, zebra: zebraOnRef.current, locks: locksRef.current }
    const enc = encodeSaved(s)
    const url = `${location.href.split("#")[0]}#${enc}`
    try { history.replaceState(null, "", `#${enc}`) } catch { /* ignore */ }
    const ok = await copyText(url)
    play("tick")
    showToast(ok ? "link copied" : "link is in the address bar")
  }, [showToast])

  const copyExif = useCallback(async () => {
    const ok = await copyText(exifOf(idxRef.current))
    play("tick")
    showToast(ok ? "EXIF copied" : "could not copy EXIF")
  }, [showToast])

  /** Export one contact-sheet frame as a PNG named after its EXIF. */
  const savePng = useCallback((c: Capture) => {
    const img = new Image()
    img.onload = () => {
      const cv = document.createElement("canvas")
      cv.width = W; cv.height = H
      const cx = cv.getContext("2d")
      if (!cx) return
      cx.drawImage(img, 0, 0)
      cv.toBlob(blob => {
        if (!blob) { showToast("could not export PNG"); return }
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = pngName(c.idx)
        document.body.appendChild(a)
        a.click()
        a.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 4000)
        play("paper")
        showToast(`saved ${pngName(c.idx)}`, { hold: 3200 })
      }, "image/png")
    }
    img.onerror = () => showToast("could not export PNG")
    img.src = c.url
  }, [showToast])

  const deleteCapture = useCallback((id: number) => {
    setCaptures(list => list.filter(c => c.id !== id))
    play("tick")
  }, [])

  const clearCaptures = useCallback(() => {
    const cleared = capturesRef.current
    if (!cleared.length) return
    setCaptures([])
    play("paper")
    showToast("contact sheet cleared", {
      hold: 6500,
      action: { label: "undo", run: () => { setCaptures(cleared); play("paper") } },
    })
  }, [showToast])

  // Press and hold a print to see it full-frame; release to drop back to the sheet.
  const startPrintHold = (c: Capture) => {
    window.clearTimeout(printHoldRef.current.timer)
    printHoldRef.current.fired = false
    printHoldRef.current.timer = window.setTimeout(() => {
      printHoldRef.current.fired = true
      play("tick")
      setPeek({ src: c.url, title: exifOf(c.idx), sub: `focus · ${ZONES[c.zone]} · ${c.time.toFixed(2)} s · ${fmtEv(c.ev)}` })
    }, 340)
  }
  const endPrintHold = () => {
    window.clearTimeout(printHoldRef.current.timer)
    if (peekRef.current) setPeek(null)
  }

  // Press and hold a recipe to preview it before committing to it.
  const startRecipeHold = (rec: Recipe) => {
    window.clearTimeout(recipeHoldRef.current.timer)
    recipeHoldRef.current.fired = false
    recipeHoldRef.current.timer = window.setTimeout(() => {
      const cv = thumbRefs.current[rec.id]
      if (!cv || !cv.width) return
      recipeHoldRef.current.fired = true
      play("tick")
      setPeek({ src: cv.toDataURL("image/jpeg", 0.86), title: rec.name, sub: rec.note })
    }, 340)
  }
  const endRecipeHold = () => {
    window.clearTimeout(recipeHoldRef.current.timer)
    if (peekRef.current) setPeek(null)
  }
  const pickRecipe = (rec: Recipe) => {
    if (recipeHoldRef.current.fired) { recipeHoldRef.current.fired = false; return }
    loadRecipe(rec)
  }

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
  const keysRef = useRef({ live: toggleLive, compare: toggleCompare, balance: balanceExposure, recipe: pickRecipe, shoot: takePhoto, peak: togglePeaking, tour: toggleTour, reset: resetAll, change, sound: toggleSound, zebra: toggleZebra })
  keysRef.current = { live: toggleLive, compare: toggleCompare, balance: balanceExposure, recipe: pickRecipe, shoot: takePhoto, peak: togglePeaking, tour: toggleTour, reset: resetAll, change, sound: toggleSound, zebra: toggleZebra }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase()
      if (k === "escape") {
        if (helpRef.current) { e.preventDefault(); setHelp(false) }
        else if (peekRef.current) {
          // Dismissing a held peek still swallows the click that follows release.
          e.preventDefault()
          setPeek(null)
        }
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
        // While comparing, ←/→ nudge the split instead of the lens.
        if (compareRef.current && (k === "arrowleft" || k === "arrowright") && !e.shiftKey) {
          const x = clamp(splitRef.current + (k === "arrowright" ? 0.04 : -0.04), 0.04, 0.96)
          splitRef.current = x
          setSplit(x)
          presentNow()
          play("tick")
          return
        }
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
      else if (k === "g") { e.preventDefault(); setGrid(g => !g); play("tick") }
      else if (k === "z") { e.preventDefault(); keysRef.current.zebra() }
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
    if (target.closest("input, select, textarea, a, .pl-exif")) return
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
    if (target.closest("button, a, input")) return
    if (compareRef.current) {
      splitRef.current = 0.5
      setSplit(0.5)
      presentNow()
      play("tick")
      return
    }
    balanceExposure()
  }

  // Thin line linking two locked exposure controls, measured from the real buttons.
  useLayoutEffect(() => {
    const host = exposureRef.current
    if (!host) return
    const locked = Array.from(host.querySelectorAll<HTMLElement>(".pl-row[data-locked='true'] .pl-lock"))
    if (locked.length !== 2) {
      setLinkBox(prev => (prev ? null : prev))
      return
    }
    const hr = host.getBoundingClientRect()
    const a = locked[0]!.getBoundingClientRect()
    const b = locked[1]!.getBoundingClientRect()
    const top = a.top + a.height / 2 - hr.top
    const height = Math.max(0, b.top + b.height / 2 - (a.top + a.height / 2))
    setLinkBox(prev => (prev && Math.abs(prev.top - top) < 0.5 && Math.abs(prev.height - height) < 0.5 ? prev : { top, height }))
  })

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
  const focusLabel = fmtM(r.focusDist)
  const deltaEv = baseReport ? r.ev - baseReport.ev : 0
  const curBlur = blurFor(r, zone)
  const refBlur = baseReport ? blurFor(baseReport, zone) : 0
  const showBoot = bootKey > 0

  const hudMode: IdxKey | "fl" | "split" | null = dragging === "split" ? "split" : dragging === "lens" ? (dragAxis === "y" ? "ap" : "fl") : dragging
  let hud: { label: string; value: string; ticks: number; on: number; alt: string } | null = null
  if (hudMode === "fl") hud = { label: "focal length", value: `${FOCALS[i.fl]} mm`, ticks: FOCALS.length, on: i.fl, alt: "drag ↕ for aperture" }
  else if (hudMode === "ap") hud = { label: "aperture", value: APER_LABELS[i.ap]!, ticks: APERS.length, on: i.ap, alt: "drag ↔ for focal length" }
  else if (hudMode === "sh") hud = { label: "shutter", value: SHUTTER_LABELS[i.sh]!, ticks: SHUTTERS.length, on: i.sh, alt: "drag ↕" }
  else if (hudMode === "iso") hud = { label: "ISO", value: `ISO ${ISOS[i.iso]}`, ticks: ISOS.length, on: i.iso, alt: "drag ↕" }
  else if (hudMode === "split") hud = { label: "compare", value: "⇄ wipe", ticks: 0, on: 0, alt: "drag the split" }

  // How far the current drag has travelled from where it started.
  let hudDelta = ""
  const gd = dragRef.current
  if (gd && gd.kind === "gesture" && hudMode && hudMode !== "split") {
    const b = gd.base
    const delta = hudMode === "fl" ? i.fl - b.fl : hudMode === "ap" ? i.ap - b.ap : hudMode === "sh" ? i.sh - b.sh : i.iso - b.iso
    if (delta !== 0) hudDelta = `${delta > 0 ? "+" : "−"}${Math.abs(delta)} stop${Math.abs(delta) > 1 ? "s" : ""} from where you started`
  }
  const hasCap = captures.length > 0
  const capCount = captures.length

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
            data-zebra={zebra ? "true" : "false"}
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
              <canvas ref={zebraCanvasRef} className="pl-zebra" width={W} height={H} data-on={zebra ? "true" : "false"} aria-hidden="true" />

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
                <span>{live ? "live · " : ""}<span className="pl-cword">focus · </span>{ZONES[zone]}<span className="pl-fdist"> · {focusLabel}</span></span>
              </div>
              <button
                type="button"
                className="pl-chip pl-exif"
                onClick={copyExif}
                title="Click to copy the EXIF"
                aria-label={`Copy EXIF: ${exifOf(i)}`}
              >
                <span>{exifOf(i)}</span>
              </button>

              {compare && (
                <>
                  <div
                    className="pl-split"
                    style={{ left: `${split * 100}%` }}
                    role="slider"
                    tabIndex={0}
                    aria-label="Compare split"
                    aria-valuemin={4}
                    aria-valuemax={96}
                    aria-valuenow={Math.round(split * 100)}
                    title="Drag to wipe · double-click to recentre · ←/→ to nudge"
                  >
                    <b aria-hidden="true">⇄</b>
                  </div>
                  <div className="pl-splitlab pl-splitlab-left">reference · 50mm f/5.6</div>
                  <div className="pl-splitlab pl-splitlab-right">yours</div>
                  <div className="pl-deltas" aria-hidden="true">
                    <span className="pl-chip pl-delta">{Math.abs(deltaEv) < 0.05 ? "0.0 EV" : fmtEv(deltaEv)} vs reference</span>
                    <span className="pl-chip pl-delta">blur {curBlur.toFixed(1)} px vs {refBlur.toFixed(1)}</span>
                  </div>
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
                  {hudDelta && <span className="pl-hud-delta">{hudDelta}</span>}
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

              {showBoot && (
                <svg key={bootKey} className="pl-boot" viewBox="0 0 720 480" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
                  <defs>
                    <linearGradient id="pl-bootg" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#2a3550" />
                      <stop offset="12%" stopColor="#161d2d" />
                      <stop offset="100%" stopColor="#07080d" />
                    </linearGradient>
                  </defs>
                  <g transform="translate(360 240)">
                    <g className="pl-bootspin">
                      {Array.from({ length: 9 }, (_, k) => (
                        <g key={k} transform={`rotate(${k * 40})`}>
                          <path
                            className="pl-blade"
                            d="M-20 -190 L1420 -190 L1420 190 L-20 190 Z"
                            fill="url(#pl-bootg)"
                            stroke="rgba(255,255,255,.13)"
                            strokeWidth="1.4"
                            style={{ animationDelay: `${k * 16}ms` }}
                          />
                          <line x1="0" y1="-190" x2="1420" y2="-190" stroke="rgba(255,255,255,.18)" strokeWidth="1.2" />
                        </g>
                      ))}
                    </g>
                  </g>
                </svg>
              )}

              <div className="pl-veil" data-err={err ? "true" : undefined} data-slow={slow && !err ? "true" : undefined}>
                {err ? (
                  <div className="pl-errcard" role="alert">
                    <strong>optics didn&rsquo;t load</strong>
                    <span>photo.wasm could not be fetched. Check your connection, then try again.</span>
                    <button type="button" className="pl-retry" onClick={retryLoad}>retry</button>
                  </div>
                ) : slow ? "still loading optics…" : "loading optics"}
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
            <button type="button" className="pl-tbtn" onClick={shareState} aria-label="Share — copy a link to this frame" title="Copy a link to this exact frame — settings, focus and moment">
              <ShareIcon />share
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

          <div ref={momentRef} className="pl-moment" data-live={live ? "true" : "false"} data-playing={live ? "true" : undefined}>
            <span className="pl-lab">time in frame</span>
            <div className="pl-scrubwrap">
              <input
                ref={scrubRef}
                className="pl-range pl-scrub"
                type="range"
                min={0}
                max={WALK_CYCLE}
                step={0.01}
                defaultValue={INITIAL.state.time}
                style={{ "--p": `${clamp((INITIAL.state.time / WALK_CYCLE) * 100, 0, 100)}%` } as CSSProperties}
                onChange={e => onScrub(Number(e.target.value))}
                onDoubleClick={() => onScrub(0)}
                aria-label="Scrub the walker through time"
                aria-valuetext={`${INITIAL.state.time.toFixed(2)} seconds`}
                title="Scrub the moment she walks past — or play and pause with live walk"
              />
              <i className="pl-scrubticks" aria-hidden="true">
                {Array.from({ length: Math.floor(WALK_CYCLE) + 1 }, (_, sec) => (
                  <b key={sec} style={{ left: `${(sec / WALK_CYCLE) * 100}%` }} data-major={sec % 2 === 0 ? "1" : undefined} />
                ))}
              </i>
              <i className="pl-halo" aria-hidden="true" />
            </div>
            <output ref={momentOutRef} className="pl-mtime">{INITIAL.state.time.toFixed(2)} s</output>
          </div>

          <div className="pl-meters">
            <button
              type="button"
              className="pl-meter"
              data-tone={tone}
              data-follow={follow ? "true" : undefined}
              onClick={balanceExposure}
              title="Click to balance exposure"
              aria-label={`Exposure meter: ${evText}, ${TONE_WORD[tone]}. Click to balance exposure.`}
            >
              <div className="pl-mhead">
                <span className="pl-lab">exposure meter</span>
                <span key={evFlash} className="pl-mval" data-flash={evFlash > 0 ? "true" : undefined}>{evText} · <b>{TONE_WORD[tone]}</b></span>
              </div>
              <div className="pl-mbar">
                <div className="pl-mscale" />
                {[-3, -2, -1, 0, 1, 2, 3].map(t => (
                  <i key={t} className="pl-mtick" style={{ left: `${((t + 3) / 6) * 100}%` }}><em>{t > 0 ? `+${t}` : t}</em></i>
                ))}
                <span className="pl-needle" style={{ left: `${needle * 100}%` }} />
              </div>
              <div className="pl-mfoot"><span>dark</span><span>{follow ? `${LOCK_NAMES[follow]} compensating` : "click meter to balance"}</span><span>bright</span></div>
            </button>

            <div className="pl-hist" data-zebra={zebra ? "true" : "false"} data-clip={clip > 0.05 ? "true" : undefined}>
              <div className="pl-mhead">
                <span className="pl-lab">luma histogram</span>
                <button
                  type="button"
                  className="pl-clipbtn"
                  aria-pressed={zebra}
                  onClick={toggleZebra}
                  aria-keyshortcuts="Z"
                  title={`${zebra ? "Hide" : "Show"} clipped highlights as zebra stripes (Z)`}
                >
                  clip <b>{clip.toFixed(1)}%</b>
                </button>
              </div>
              <button
                type="button"
                className="pl-hbars"
                onClick={toggleZebra}
                aria-label={`Brightness histogram of the current frame${clip > 0.05 ? `, ${clip.toFixed(1)} percent clipped` : ""}. Click to ${zebra ? "hide" : "show"} zebra stripes.`}
              >
                {hist.map((v, bi) => <i key={bi} style={{ height: `${Math.max(3, (v / maxHist) * 100)}%` }} />)}
              </button>
              <div className="pl-hfoot"><span>shadows</span><span>{zebra ? "zebra on" : "highlights"}</span></div>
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
                <span className="pl-sub">{hasCap ? `${capCount} frame${capCount > 1 ? "s" : ""} · click restores · hold peeks · ↓ saves PNG` : "press Space or the shutter to freeze this frame"}</span>
                {hasCap && <button type="button" className="pl-filmclear" onClick={clearCaptures}>clear</button>}
              </span>
            </div>
            <div className="pl-strip" data-empty={hasCap ? undefined : "true"}>
              {!hasCap ? (
                <button type="button" className="pl-strip-empty" onClick={takePhoto}>
                  <i aria-hidden="true" />take your first frame
                </button>
              ) : captures.map(c => (
                <div key={c.id} className="pl-shot">
                  <button
                    type="button"
                    className="pl-shot-main"
                    onClick={() => {
                      if (printHoldRef.current.fired) { printHoldRef.current.fired = false; return }
                      restoreCapture(c)
                    }}
                    onPointerDown={e => { if (e.pointerType === "mouse" && e.button !== 0) return; startPrintHold(c) }}
                    onPointerUp={endPrintHold}
                    onPointerCancel={endPrintHold}
                    onPointerLeave={endPrintHold}
                    onContextMenu={e => e.preventDefault()}
                    title={`${c.exif} · focus ${ZONES[c.zone]}${c.time ? ` · ${c.time.toFixed(2)} s` : ""} · ${fmtEv(c.ev)} · hold to peek`}
                    aria-label={`Restore ${c.exif}, focus ${ZONES[c.zone]}, ${c.time.toFixed(2)} seconds. Hold to peek full frame.`}
                  >
                    <img src={c.url} alt="" draggable={false} />
                    <span className="pl-shot-meta">
                      <b>{FOCALS[c.idx.fl]}mm · {APER_LABELS[c.idx.ap]}</b>
                      <i>{SHUTTER_SHORT[c.idx.sh]} s · ISO&nbsp;{ISOS[c.idx.iso]}</i>
                      <em>focus · {ZONES[c.zone]}</em>
                    </span>
                  </button>
                  <button type="button" className="pl-shot-save" onClick={() => savePng(c)} title={`Save PNG · ${pngName(c.idx)}`} aria-label={`Save ${c.exif} as PNG`}>
                    <SaveIcon />
                  </button>
                  <button type="button" className="pl-shot-del" onClick={() => deleteCapture(c.id)} title="Remove this frame" aria-label={`Remove ${c.exif}`}>×</button>
                </div>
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
                    onClick={() => pickRecipe(rec)}
                    onPointerDown={e => { if (e.pointerType === "mouse" && e.button !== 0) return; startRecipeHold(rec) }}
                    onPointerUp={endRecipeHold}
                    onPointerCancel={endRecipeHold}
                    onPointerLeave={endRecipeHold}
                    onContextMenu={e => e.preventDefault()}
                    title={`${rec.note} · hold to preview`}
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
              index={i.fl} count={FOCALS.length} lo="16 mm" hi="200 mm" def={DEFAULT_IDX.fl}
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

            <div className="pl-exposure" ref={exposureRef} data-shake={shake ? (shake % 2 ? "a" : "b") : undefined} data-linked={locksOn.length === 2 ? "true" : undefined}>
              {linkBox && locksOn.length === 2 && (
                <span className="pl-linkline" style={{ top: linkBox.top, height: linkBox.height }} aria-hidden="true" />
              )}
              <ControlRow
                label="aperture / f-stop" name="aperture" value={APER_LABELS[i.ap]!}
                index={i.ap} count={APERS.length} lo="f/1.4" hi="f/22" def={DEFAULT_IDX.ap}
                onChange={v => change({ ap: v })}
                lock={{ on: locks.ap, toggle: () => toggleLock("ap") }}
                follow={follow === "ap"}
                notch
              />
              <ControlRow
                label="shutter" name="shutter" value={SHUTTER_LABELS[i.sh]!}
                index={i.sh} count={SHUTTERS.length} lo="1/2000 s" hi="1 s" def={DEFAULT_IDX.sh}
                onChange={v => change({ sh: v })}
                lock={{ on: locks.sh, toggle: () => toggleLock("sh") }}
                follow={follow === "sh"}
              />
              <ControlRow
                label="ISO" name="ISO" value={`ISO ${ISOS[i.iso]}`}
                index={i.iso} count={ISOS.length} lo="100" hi="25600" def={DEFAULT_IDX.iso}
                onChange={v => change({ iso: v })}
                lock={{ on: locks.iso, toggle: () => toggleLock("iso") }}
                follow={follow === "iso"}
              />
            </div>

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
          <div ref={sheetRef} className="pl-sheet">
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
                  <dt>inside compare</dt><dd>drag the split · double-click recentres · ←/→ nudges</dd>
                  <dt>focus strip</dt><dd>click or drag along it to rack focus</dd>
                </dl>
              </div>
              <div className="pl-sheetcol">
                <h4>on the keyboard</h4>
                <dl>
                  <dt><kbd>Space</kbd></dt><dd>take a frame</dd>
                  <dt><kbd>L</kbd></dt><dd>live walk play / pause</dd>
                  <dt><kbd>C</kbd> <kbd>G</kbd> <kbd>P</kbd> <kbd>Z</kbd></dt><dd>compare · grid · peaking · zebra</dd>
                  <dt><kbd>T</kbd> <kbd>R</kbd></dt><dd>guided tour · reset</dd>
                  <dt><kbd>B</kbd></dt><dd>balance exposure</dd>
                  <dt><kbd>M</kbd></dt><dd>sound on / off</dd>
                  <dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>focal length · split in compare</dd>
                  <dt><kbd>↑</kbd> <kbd>↓</kbd></dt><dd>aperture · with ⇧ shutter · with ⌥ ISO</dd>
                  <dt><kbd>1</kbd>–<kbd>4</kbd></dt><dd>recipes</dd>
                  <dt><kbd>?</kbd></dt><dd>this sheet · <kbd>Esc</kbd> closes</dd>
                </dl>
              </div>
              <div className="pl-sheetcol">
                <h4>on the toolbars</h4>
                <dl>
                  <dt>time in frame</dt><dd>scrub her walk; double-click returns to 0; live plays from there</dd>
                  <dt>contact sheet</dt><dd>click restores its settings and moment · hold peeks full frame · ↓ saves PNG · ✕ removes</dd>
                  <dt>sliders</dt><dd>double-click resets one · wheel over a focused slider nudges one stop</dd>
                  <dt>lock two</dt><dd>the third compensates; all three cannot lock</dd>
                  <dt>recipes</dt><dd>hold one to preview before loading</dd>
                  <dt>meter</dt><dd>click to balance · clip % or histogram for zebra stripes</dd>
                  <dt>share</dt><dd>copies a link to this exact frame</dd>
                </dl>
              </div>
            </div>
            <div className="pl-sheetfoot">
              <label className="pl-vol">
                <span>sound volume</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={vol}
                  onChange={e => setVolume(Number(e.target.value))}
                  onPointerUp={() => play("tick")}
                  onKeyUp={() => play("tick")}
                  aria-label="Sound volume"
                  style={{ "--p": `${vol * 100}%` } as CSSProperties}
                />
                <output>{Math.round(vol * 100)}%</output>
              </label>
              <span className="pl-sheetfoot-note">{sound ? "sound on · M mutes" : "sound off · M unmutes"}</span>
            </div>
          </div>
        </div>
      )}

      {peek && (
        <div className="pl-peek" aria-hidden="true">
          <figure className="pl-peekcard">
            <img src={peek.src} alt="" draggable={false} />
            <figcaption>
              <b>{peek.title}</b>
              <span>{peek.sub}</span>
            </figcaption>
          </figure>
        </div>
      )}

      {toast && (
        <div key={toast.id} className="pl-toast" data-undo={toast.action ? "true" : undefined} style={{ "--hold": `${toast.hold ?? 2600}ms` } as CSSProperties}>
          <span>{toast.text}</span>
          {toast.action && (
            <button type="button" className="pl-toast-act" onClick={() => { const act = toast.action; dismissToast(); act?.run() }}>
              {toast.action.label}
            </button>
          )}
          <i className="pl-toastbar" aria-hidden="true" />
        </div>
      )}
      <div className="pl-sr" aria-live="polite" aria-atomic="true">{announce}</div>
    </div>
  )
}

createRoot(document.getElementById("root")!).render(<App />)
