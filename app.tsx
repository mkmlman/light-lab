import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { renderSVG } from "uqr"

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
const HOTSPOTS = [["her", 34.5, 54], ["lanterns", 71, 33], ["skyline", 15, 18]] as const

// Platform-aware key labels, shared by the keyboard handler and cheat sheet.
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || "")
const MOD = IS_MAC ? "⌘" : "Ctrl"
const ALT = IS_MAC ? "⌥" : "Alt"
const KEY_ROWS: { keys: string[]; label: string }[] = [
  { keys: ["Space"], label: "take a frame" },
  { keys: ["L"], label: "live walk play / pause" },
  { keys: ["C", "G", "P", "Z"], label: "compare · grid · peaking · zebra" },
  { keys: ["N"], label: "lab notes on / off" },
  { keys: ["T", "R"], label: "guided tour · reset" },
  { keys: ["B"], label: "balance exposure" },
  { keys: ["M"], label: "sound on / off" },
  { keys: ["V"], label: "clean frame — hold to hide every overlay" },
  { keys: ["E"], label: "peek a focused print or recipe (press again or Esc to close)" },
  { keys: ["←", "→"], label: "focal length · split in compare" },
  { keys: ["↑", "↓"], label: "aperture · with ⇧ shutter · with " + ALT + " ISO" },
  { keys: ["1", "–", "4"], label: "recipes" },
  { keys: [MOD, "Z"], label: "undo · with ⇧ redo" },
  { keys: ["?"], label: "this sheet · Esc closes" },
]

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

// ----- photo briefs: six small challenges, validated live against the optics -----

type BriefCheck = { idx: Idx; zone: number; r: Report }
type Brief = { id: string; title: string; brief: string; hint: string; test: (c: BriefCheck) => boolean }
const BRIEFS: Brief[] = [
  { id: "stride", title: "freeze the stride", brief: "Stop her mid-step: almost no motion smear and her edges crisp.", hint: "1/250 or faster · focus her", test: ({ zone, r }) => zone === 0 && r.motion < 1.05 && r.herBlur < 1.2 },
  { id: "melt", title: "melt the street", brief: "Focus her up close and let the lanterns and skyline dissolve.", hint: "85 mm · f/1.4 · focus her", test: ({ zone, r }) => zone === 0 && r.herBlur < 1.2 && r.lanternBlur >= 5.5 && r.skyBlur >= 5 },
  { id: "isolate", title: "isolate her", brief: "Reach for the long lens and pull her clean out of the street.", hint: "135 mm or longer · f/1.4 · focus her", test: ({ idx, zone, r }) => idx.fl >= 5 && zone === 0 && r.herBlur < 1.2 && r.lanternBlur >= 6 },
  { id: "compress", title: "compress the skyline", brief: "Stack the buildings behind her: the long end, focused far away.", hint: "200 mm · focus the skyline", test: ({ idx, zone, r }) => idx.fl === 6 && zone === 2 && r.skyBlur < 1.2 && r.herBlur >= 4 },
  { id: "lanterns", title: "lanterns after dark", brief: "Focus the lanterns wide open and keep the frame balanced and clean.", hint: "f/2 or wider · focus lanterns · ISO 3200 or less", test: ({ idx, zone, r }) => zone === 1 && idx.ap <= 1 && r.lanternBlur < 1.6 && Math.abs(r.ev) < 0.8 && idx.iso <= 5 },
  { id: "ghost", title: "let her blur", brief: "Drag the shutter and let her walk right through the frame.", hint: "1/8 or slower · focus her", test: ({ zone, r }) => zone === 0 && r.motion >= 12 && Math.abs(r.ev) < 1 },
]

// ----- metering, film looks, program exposure -----

type MeterMode = "eval" | "center" | "spot"
const METER_MODES: { id: MeterMode; label: string; hint: string }[] = [
  { id: "eval", label: "eval", hint: "Evaluative — meters the whole frame (default)" },
  { id: "center", label: "center", hint: "Center-weighted — leans on the middle of the frame" },
  { id: "spot", label: "spot", hint: "Spot — reads a small circle you drag over the frame" },
]
const DEFAULT_SPOT = { x: 0.71, y: 0.33 }

type FilmLook = "neutral" | "mono" | "tungsten" | "faded"
const FILM_LOOKS: { id: FilmLook; label: string; hint: string }[] = [
  { id: "neutral", label: "neutral", hint: "As the optics rendered it" },
  { id: "mono", label: "mono", hint: "Punchy black and white, cool blacks" },
  { id: "tungsten", label: "tungsten", hint: "Warm tungsten-balanced colour" },
  { id: "faded", label: "faded", hint: "Lifted blacks, sun-faded colour" },
]

type ProgramMode = "M" | "P" | "A" | "S"
const PROGRAM_MODES: { id: ProgramMode; label: string; hint: string }[] = [
  { id: "M", label: "Manual", hint: "Manual — every exposure control is yours" },
  { id: "P", label: "Program", hint: "Program — the camera picks aperture and shutter, turn any control to shift the pair" },
  { id: "A", label: "Aperture priority", hint: "Aperture priority — f-stop stays put, shutter and ISO follow the meter" },
  { id: "S", label: "Shutter priority", hint: "Shutter priority — shutter stays put, aperture and ISO follow the meter" },
]

/** Linearise graded pixels through the inverse of the filmic shoulder so
 *  metering ratios behave like scene light instead of display brightness. */
const INV_ACES = (() => {
  const lut = new Float32Array(256)
  for (let c = 0; c < 256; c++) {
    const y = Math.pow(c / 255, 2)
    const a = 2.43 * y - 2.51, b = 0.59 * y - 0.03, d = 0.14 * y
    let x = 0
    if (Math.abs(a) < 1e-9) x = -d / b
    else {
      const disc = b * b - 4 * a * d
      if (disc >= 0) {
        const s = Math.sqrt(disc)
        const x1 = (-b + s) / (2 * a), x2 = (-b - s) / (2 * a)
        if (x1 > 0) x = Math.min(x1, x2 > 0 ? x2 : x1)
        else if (x2 > 0) x = x2
      }
    }
    lut[c] = Math.max(0, x)
  }
  return lut
})()

/** EV offset of center-weighted or spot metering against the evaluative frame.
 *  Reads the freshly rendered pixels, so moving the spot really moves the meter. */
function meterOffset(bytes: Uint8Array, mode: MeterMode, spot: { x: number; y: number }): number {
  if (mode === "eval") return 0
  const lin = (p: number) => 0.2126 * INV_ACES[bytes[p]!]! + 0.7152 * INV_ACES[bytes[p + 1]!]! + 0.0722 * INV_ACES[bytes[p + 2]!]!
  let sum = 0, n = 0
  for (let y = 0; y < H; y += 4) for (let x = 0; x < W; x += 4) { sum += lin((y * W + x) * 4); n++ }
  const mean = Math.max(1e-6, sum / n)
  let m = mean
  if (mode === "center") {
    let cs = 0, cw = 0
    for (let y = 0; y < H; y += 4) {
      const ny = (y / H - 0.5) * 2
      for (let x = 0; x < W; x += 4) {
        const nx = (x / W - 0.5) * 2
        const w = Math.exp(-(nx * nx * 2.2 + ny * ny * 2.2))
        cs += lin((y * W + x) * 4) * w; cw += w
      }
    }
    m = cs / Math.max(1e-6, cw)
  } else {
    const cx = Math.round(spot.x * W), cy = Math.round(spot.y * H)
    const rad = Math.round(W * 0.036)
    let ss = 0, sn = 0
    for (let y = Math.max(0, cy - rad); y <= Math.min(H - 1, cy + rad); y += 2) {
      const dy = y - cy
      for (let x = Math.max(0, cx - rad); x <= Math.min(W - 1, cx + rad); x += 2) {
        const dx = x - cx
        if (dx * dx + dy * dy > rad * rad) continue
        ss += lin((y * W + x) * 4); sn++
      }
    }
    m = ss / Math.max(1, sn)
  }
  return clamp(Math.log2(Math.max(1e-5, m) / mean), -4, 4)
}

// Final-frame film grades: precomputed channel curves applied to the rendered pixels.
const GRADES = (() => {
  const curve = (fn: (c: number) => number) => {
    const t = new Uint8ClampedArray(256)
    for (let c = 0; c < 256; c++) t[c] = fn(c)
    return t
  }
  const mono = curve(l => (l - 128) * 1.14 + 130)
  const tungsten = {
    r: curve(c => ((c - 128) * 1.02 + 128) * 1.07 + 6),
    g: curve(c => ((c - 128) * 1.02 + 128) * 1.0 + 1),
    b: curve(c => ((c - 128) * 1.04 + 128) * 0.84 - 2),
  }
  const faded = {
    r: curve(c => (c - 128) * 0.82 + 128 + 22 + 4),
    g: curve(c => (c - 128) * 0.82 + 128 + 22 + 2),
    b: curve(c => (c - 128) * 0.84 + 128 + 22 - 2),
  }
  return { mono, tungsten, faded }
})()
const FADED_SAT = 0.72
function applyLook(bytes: Uint8Array, out: Uint8ClampedArray, look: Exclude<FilmLook, "neutral">) {
  if (look === "mono") {
    const t = GRADES.mono
    for (let p = 0; p < SLOTS; p += 4) {
      const l = (bytes[p]! * 0.2126 + bytes[p + 1]! * 0.7152 + bytes[p + 2]! * 0.0722 + 0.5) | 0
      const v = t[l]!
      out[p] = v; out[p + 1] = v; out[p + 2] = v; out[p + 3] = bytes[p + 3]!
    }
    return
  }
  const g = GRADES[look]
  if (look === "faded") {
    for (let p = 0; p < SLOTS; p += 4) {
      const r = bytes[p]!, gr = bytes[p + 1]!, b = bytes[p + 2]!
      const l = r * 0.2126 + gr * 0.7152 + b * 0.0722
      out[p] = g.r[(l + (r - l) * FADED_SAT) | 0]!
      out[p + 1] = g.g[(l + (gr - l) * FADED_SAT) | 0]!
      out[p + 2] = g.b[(l + (b - l) * FADED_SAT) | 0]!
      out[p + 3] = bytes[p + 3]!
    }
    return
  }
  for (let p = 0; p < SLOTS; p += 4) {
    out[p] = g.r[bytes[p]!]!; out[p + 1] = g.g[bytes[p + 1]!]!; out[p + 2] = g.b[bytes[p + 2]!]!; out[p + 3] = bytes[p + 3]!
  }
}

type LabFix = { key?: IdxKey; value?: number; zone?: number; label: string }
type LabNote = { tone: "ok" | "warn" | "bad"; text: string; fix?: LabFix }

/** One quiet line of critique, derived from the actual optics report. When the
 *  optics can name a better setting, it comes with a one-click fix. */
function labNote(idx: Idx, zone: number, r: Report, clipPct: number): LabNote {
  const shLabel = SHUTTER_SHORT[idx.sh]!
  const darkFix = (): LabFix | undefined => {
    if (idx.ap > 0) return { key: "ap", value: idx.ap - 1, label: `open to ${APER_LABELS[idx.ap - 1]}` }
    if (idx.sh > 0) return { key: "sh", value: idx.sh - 1, label: `slow to ${SHUTTER_SHORT[idx.sh - 1]} s` }
    if (idx.iso < ISOS.length - 1) return { key: "iso", value: idx.iso + 1, label: `ISO ${ISOS[idx.iso + 1]}` }
    return undefined
  }
  const brightFix = (): LabFix | undefined => {
    if (idx.ap < APERS.length - 1) return { key: "ap", value: idx.ap + 1, label: `stop down to ${APER_LABELS[idx.ap + 1]}` }
    if (idx.sh > 0) return { key: "sh", value: idx.sh - 1, label: `speed up to ${SHUTTER_SHORT[idx.sh - 1]} s` }
    if (idx.iso > 0) return { key: "iso", value: idx.iso - 1, label: `ISO ${ISOS[idx.iso - 1]}` }
    return undefined
  }
  // Closest (slowest) shutter at or below a maximum exposure time.
  const slowestSafe = (maxTime: number) => {
    for (let k = SHUTTERS.length - 1; k >= 0; k--) if (SHUTTERS[k]! <= maxTime) return k
    return 0
  }
  if (clipPct > 1) return { tone: "bad", text: "highlights clipping — pull ISO or stop down", fix: brightFix() }
  if (r.ev > 0.9) return { tone: "bad", text: `${fmtEv(r.ev)} over — stop down, speed up, or pull ISO`, fix: brightFix() }
  if (r.ev < -0.9) return { tone: "bad", text: `${fmtEv(r.ev)} under — open up, slow down, or raise ISO`, fix: darkFix() }
  if (r.motion >= 10) {
    const v = slowestSafe(SHUTTERS[idx.sh]! / r.motion)
    return { tone: "warn", text: `she's a ghost at ${shLabel} s — ${SHUTTER_SHORT[v]} freezes the stride`, fix: { key: "sh", value: v, label: `${SHUTTER_SHORT[v]} s` } }
  }
  if (r.motion >= 3.5) {
    const v = slowestSafe((SHUTTERS[idx.sh]! / r.motion) * 1.08)
    return { tone: "warn", text: `smear is ${r.motion.toFixed(1)} px at ${shLabel} s — ${SHUTTER_SHORT[v]} stops it`, fix: { key: "sh", value: v, label: `${SHUTTER_SHORT[v]} s` } }
  }
  if (zone !== 0 && r.herBlur > 2) return { tone: "warn", text: `she's soft — the focus is parked on the ${ZONES[zone]}`, fix: { zone: 0, label: "focus her" } }
  if (zone !== 0 && blurFor(r, zone) > 2) {
    const target = Math.min(6, idx.ap + 2)
    return { tone: "warn", text: `the ${ZONES[zone]} are soft at ${blurFor(r, zone).toFixed(1)} px of blur`, fix: { key: "ap", value: target, label: `stop down to ${APER_LABELS[target]}` } }
  }
  if (idx.ap >= 7) {
    return { tone: "warn", text: `diffraction is eating the skyline at ${APER_LABELS[idx.ap]} — f/8 to f/11 is the sweet spot`, fix: { key: "ap", value: 5, label: "f/8" } }
  }
  if (idx.iso >= 6) {
    const fix = idx.ap > 0 ? { key: "ap" as const, value: idx.ap - 1, label: `open to ${APER_LABELS[idx.ap - 1]}` }
      : idx.sh > 0 ? { key: "sh" as const, value: idx.sh - 1, label: `slow to ${SHUTTER_SHORT[idx.sh - 1]} s` }
      : { key: "iso" as const, value: idx.iso - 1, label: `ISO ${ISOS[idx.iso - 1]}` }
    return { tone: "warn", text: `ISO ${ISOS[idx.iso]} — grain is showing; open up or slow down instead`, fix }
  }
  const limit = 1 / FOCALS[idx.fl]!
  if (SHUTTERS[idx.sh]! > limit) {
    const safe = slowestSafe(limit)
    return { tone: "warn", text: `${FOCALS[idx.fl]} mm at ${shLabel} s — brace it, or try ${SHUTTER_SHORT[safe]}`, fix: { key: "sh", value: safe, label: `${SHUTTER_SHORT[safe]} s` } }
  }
  return { tone: "ok", text: `on target — ${ZONES[zone]} crisp, exposure balanced, nothing clipping` }
}

/** Which controls show the auto badge for a program mode. */
function shownAuto(mode: ProgramMode, res: AutoSolve, shift: IdxKey | null): IdxKey[] {
  if (mode === "A") return ["sh"]
  if (mode === "S") return ["ap"]
  if (mode === "M") return []
  return res.auto.filter(k => k !== "iso" || res.moved.includes("iso") || shift === "iso")
}

type AutoSolve = { idx: Idx; auto: IdxKey[]; moved: IdxKey[]; clamp: string }

/** Program-line solver for P / A / S. A holds the aperture, S holds the shutter,
 *  P holds whichever control the photographer turns. The other controls chase
 *  the metered target, with ISO only taking over once the primary runs out. */
function solveProgram(prev: Idx, mode: Exclude<ProgramMode, "M">, targetEv: number, shift?: IdxKey | null): AutoSolve {
  const auto: IdxKey[] = mode === "A" ? ["sh", "iso"]
    : mode === "S" ? ["ap", "iso"]
    : shift ? IDX_KEYS.filter(k => k !== shift)
    : ["ap", "sh", "iso"]
  const n = (k: IdxKey) => (auto.includes(k) ? LENGTHS[k] : 1)
  let best: Idx = prev
  let bestCost = Infinity
  for (let ap = 0; ap < n("ap"); ap++) {
    for (let sh = 0; sh < n("sh"); sh++) {
      for (let iso = 0; iso < n("iso"); iso++) {
        const c: Idx = {
          fl: prev.fl,
          ap: auto.includes("ap") ? ap : prev.ap,
          sh: auto.includes("sh") ? sh : prev.sh,
          iso: auto.includes("iso") ? iso : prev.iso,
        }
        const err = Math.abs(evOf(c) - targetEv)
        const isoCost = Math.abs(c.iso - prev.iso) * 100
        let primary: number
        if (mode === "A" || (mode === "P" && shift === "ap")) primary = Math.abs(c.sh - prev.sh)
        else if (mode === "S" || (mode === "P" && shift === "sh")) primary = Math.abs(c.ap - prev.ap)
        else primary = Math.abs(c.ap - 4) * 0.9 + Math.abs(c.sh - 4) * 0.9
        const cost = err * 1000 + isoCost + primary
        if (cost < bestCost - 1e-9) { bestCost = cost; best = c }
      }
    }
  }
  let clampNote = ""
  const gap = evOf(best) - targetEv
  if (Math.abs(gap) > 0.35) {
    if (gap < 0) {
      clampNote = best.iso >= ISOS.length - 1
        ? `ISO ceiling ${ISOS[best.iso]} — still ${fmtEv(gap)} under`
        : !auto.includes("iso") ? `ISO ${ISOS[best.iso]} is held — still ${fmtEv(gap)} under`
        : `out of range — still ${fmtEv(gap)} under`
    } else {
      clampNote = best.iso <= 0
        ? `ISO floor ${ISOS[0]} — still ${fmtEv(gap)} over`
        : !auto.includes("iso") ? `ISO ${ISOS[best.iso]} is held — still ${fmtEv(gap)} over`
        : `out of range — still ${fmtEv(gap)} over`
    }
  }
  const moved = IDX_KEYS.filter(k => best[k] !== prev[k])
  return { idx: best, auto, moved, clamp: clampNote }
}

// ----- ambient rain bed: synthesized blue-hour rain on Web Audio, off by default -----

let rainOn = false
let rainVol = 0.7
let rainSwell = false
let rainNodes: { gain: GainNode; padGain: GainNode; timer: number } | null = null

function rainTarget() {
  if (!rainOn || !soundOn) return 0
  return masterVol * rainVol * (rainSwell ? 0.42 : 0.22)
}
function applyRain() {
  if (!rainNodes || !audioCtx) return
  const t = audioCtx.currentTime
  const live = rainOn && soundOn
  rainNodes.gain.gain.setTargetAtTime(rainTarget(), t, 0.35)
  rainNodes.padGain.gain.setTargetAtTime(live ? masterVol * rainVol * (rainSwell ? 0.055 : 0.03) : 0, t, 0.5)
}
function ensureRain(): boolean {
  if (rainNodes) return true
  const ctx = audio()
  if (!ctx) return false
  try {
    const mkNoise = (secs: number) => {
      const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * secs), ctx.sampleRate)
      const d = b.getChannelData(0)
      let last = 0
      for (let i = 0; i < d.length; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.4 }
      return b
    }
    const src1 = ctx.createBufferSource(); src1.buffer = mkNoise(3.7); src1.loop = true
    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 320
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1900; lp.Q.value = 0.3
    const g1 = ctx.createGain(); g1.gain.value = 0.85
    src1.connect(hp).connect(lp).connect(g1)
    const src2 = ctx.createBufferSource(); src2.buffer = mkNoise(5.3); src2.loop = true
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 5200; bp.Q.value = 0.55
    const g2 = ctx.createGain(); g2.gain.value = 0.16
    src2.connect(bp).connect(g2)
    const gain = ctx.createGain(); gain.gain.value = 0
    g1.connect(gain); g2.connect(gain); gain.connect(ctx.destination)
    // A quiet low pad under the rain gives the blue hour some weight.
    const padGain = ctx.createGain(); padGain.gain.value = 0
    const padLp = ctx.createBiquadFilter(); padLp.type = "lowpass"; padLp.frequency.value = 420
    const o1 = ctx.createOscillator(); o1.type = "sine"; o1.frequency.value = 110
    const o2 = ctx.createOscillator(); o2.type = "triangle"; o2.frequency.value = 164.81
    const og2 = ctx.createGain(); og2.gain.value = 0.35
    o1.connect(padLp); o2.connect(og2).connect(padLp); padLp.connect(padGain); padGain.connect(ctx.destination)
    src1.start(); src2.start(); o1.start(); o2.start()
    const timer = window.setInterval(() => {
      if (!rainOn || !soundOn || !audioCtx || audioCtx.state !== "running") return
      try {
        const t = audioCtx.currentTime + 0.02
        const src = audioCtx.createBufferSource(); src.buffer = noise(audioCtx)
        const f = audioCtx.createBiquadFilter(); f.type = "highpass"; f.frequency.value = 1800 + Math.random() * 2600
        const g = audioCtx.createGain()
        const peak = (0.012 + Math.random() * 0.03) * masterVol * rainVol * (rainSwell ? 1.5 : 1)
        const dur = 0.03 + Math.random() * 0.05
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
        src.connect(f).connect(g).connect(audioCtx.destination); src.start(t, Math.random() * 0.3); src.stop(t + dur + 0.02)
      } catch { /* drops are optional */ }
    }, 360)
    rainNodes = { gain, padGain, timer }
    applyRain()
    return true
  } catch { return false }
}
function setRainState(on: boolean) { rainOn = on; if (on) ensureRain(); applyRain() }
function setRainVolume(v: number) { rainVol = clamp(v, 0, 1); applyRain() }
function setRainSwell(on: boolean) { rainSwell = on; applyRain() }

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

/** Re-balance exposure to the target EV (0 by default). Fixed keys stay put; the free ones search every combination. */
function balanceIdx(idx: Idx, fixed: Partial<Record<IdxKey, boolean>>, targetEv = 0): Idx {
  const free = IDX_KEYS.filter(k => !fixed[k])
  if (!free.length) return idx
  const cur: Idx = { ...idx }
  let best: Idx = idx
  let bestScore = Infinity
  const rec = (j: number) => {
    if (j === free.length) {
      const err = Math.abs(evOf(cur) - targetEv)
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

type Saved = { idx: Idx; zone: number; time: number; compare: boolean; peaking: boolean; grid: boolean; zebra: boolean; locks: Locks; meter: MeterMode; spot: { x: number; y: number }; film: FilmLook; pMode: ProgramMode }
const DEFAULT_SAVED: Saved = { idx: DEFAULT_IDX, zone: 0, time: 0, compare: false, peaking: false, grid: false, zebra: false, locks: NO_LOCKS, meter: "eval", spot: DEFAULT_SPOT, film: "neutral", pMode: "M" }

function encodeSaved(s: Saved) {
  const lk = IDX_KEYS.filter(k => s.locks[k]).join(".")
  const spotMoved = s.meter === "spot" && (Math.abs(s.spot.x - DEFAULT_SPOT.x) > 0.004 || Math.abs(s.spot.y - DEFAULT_SPOT.y) > 0.004)
  return `fl=${s.idx.fl}&ap=${s.idx.ap}&sh=${s.idx.sh}&iso=${s.idx.iso}&z=${s.zone}&t=${s.time.toFixed(2)}${s.compare ? "&c=1" : ""}${s.peaking ? "&p=1" : ""}${s.grid ? "&g=1" : ""}${s.zebra ? "&zb=1" : ""}${lk ? `&lk=${lk}` : ""}${s.meter !== "eval" ? `&mt=${s.meter}` : ""}${spotMoved ? `&sp=${s.spot.x.toFixed(3)},${s.spot.y.toFixed(3)}` : ""}${s.film !== "neutral" ? `&film=${s.film}` : ""}${s.pMode !== "M" ? `&pm=${s.pMode}` : ""}`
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
  const mtRaw = p.get("mt")
  const meter: MeterMode = mtRaw === "center" || mtRaw === "spot" ? mtRaw : "eval"
  let spot = DEFAULT_SPOT
  const sp = p.get("sp")
  if (sp) {
    const [xs, ys] = sp.split(",")
    const x = Number(xs), y = Number(ys)
    if (Number.isFinite(x) && Number.isFinite(y)) spot = { x: clamp(x, 0.03, 0.97), y: clamp(y, 0.03, 0.97) }
  }
  const filmRaw = p.get("film")
  const film: FilmLook = filmRaw === "mono" || filmRaw === "tungsten" || filmRaw === "faded" ? filmRaw : "neutral"
  const pmRaw = p.get("pm")
  const pMode: ProgramMode = pmRaw === "P" || pmRaw === "A" || pmRaw === "S" ? pmRaw : "M"
  return {
    idx: { fl, ap, sh, iso }, zone: z, time: t,
    compare: p.get("c") === "1", peaking: p.get("p") === "1", grid: p.get("g") === "1", zebra: p.get("zb") === "1",
    locks, meter, spot, film, pMode,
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
function setMasterVol(v: number) { masterVol = clamp(v, 0, 1.2); applyRain() }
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

// The sounds are synthesized, but never stamped out quite identically: each
// click gets a little analog jitter, and quick detents speak up.
let meterNear0 = 0
let lastTickAt = 0

function setMeterNear0(proximity: number) { meterNear0 = proximity }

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
    const jitter = 0.972 + Math.random() * 0.056
    const gainJitter = 0.92 + Math.random() * 0.16
    let tickBoost = 1
    if (kind === "tick") {
      const now = performance.now()
      const gap = now - lastTickAt
      if (gap < 150) tickBoost += Math.max(0, 1 - gap / 150) * 0.45
      tickBoost *= 0.86 + meterNear0 * 0.34
      lastTickAt = now
    }
    const tone = (type: OscillatorType, f0: number, f1: number, peak: number, dur: number, at = t) => {
      const o = ctx.createOscillator()
      o.type = type
      o.frequency.setValueAtTime(f0 * jitter, at)
      if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1 * jitter), at + dur)
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.0001, at)
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * mv * gainJitter * tickBoost), at + Math.min(0.006, dur * 0.25))
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur * (0.96 + Math.random() * 0.08))
      o.connect(g).connect(out)
      o.start(at); o.stop(at + dur + 0.02)
    }
    const burst = (freq: number, q: number, peak: number, decay: number, at = t, delay = 0.003) => {
      const src = ctx.createBufferSource()
      src.buffer = noise(ctx)
      const bp = ctx.createBiquadFilter()
      bp.type = "bandpass"; bp.frequency.value = freq * jitter; bp.Q.value = q
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.0001, at)
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * mv * gainJitter), at + delay)
      g.gain.exponentialRampToValueAtTime(0.0001, at + decay * (0.94 + Math.random() * 0.12))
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

function NoteIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 1.5h7v9h-7z" stroke="currentColor" strokeWidth="1.1" />
      <path d="M4.2 4h3.6M4.2 6h3.6M4.2 8h2.2" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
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
function QrIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
      <rect x="1" y="1" width="4" height="4" stroke="currentColor" strokeWidth="1.3" />
      <rect x="8" y="1" width="4" height="4" stroke="currentColor" strokeWidth="1.3" />
      <rect x="1" y="8" width="4" height="4" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 8h1.5v1.5H8zM10.5 10.5H12V12h-1.5zM10.5 8H12v1.5h-1.5zM8 10.5h1.5V12H8z" fill="currentColor" />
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
  const [glint, setGlint] = useState(0)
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
      else { shownRef.current = fstop; setGlint(g => g + 1) }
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
      {glint > 0 && (
        <circle key={glint} className="pl-irisglint" cx={24 + R * 0.42} cy={24 - R * 0.46} r={2.2} fill="#fff" aria-hidden="true" />
      )}
      <circle cx="24" cy={24 - R} r="1.5" fill="#ff3b52" />
    </svg>
  )
}

/** Isolate one histogram bin over the photograph: only pixels in that
 *  luminance band keep their colour, everything else falls away. */
function drawTraceBin(bytes: Uint8Array, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, bin: number) {
  const img = ctx.createImageData(W, H)
  const out = img.data
  for (let p = 0, q = 0; p < SLOTS; p += 4, q += 4) {
    const l = bytes[p]! * 0.2126 + bytes[p + 1]! * 0.7152 + bytes[p + 2]! * 0.0722
    if (Math.min(31, (l * 32 / 256) | 0) === bin) {
      out[q] = Math.min(255, bytes[p]! * 1.15 + 18)
      out[q + 1] = Math.min(255, bytes[p + 1]! * 1.15 + 18)
      out[q + 2] = Math.min(255, bytes[p + 2]! * 1.15 + 18)
      out[q + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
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
const TOUR: { say: string; hold: number; run: (a: TourApi) => void; target?: string }[] = [
  { say: "Start here — 50 mm, f/2.8, 1/125, ISO 1600. Balanced, nothing clipped.", hold: 2800, run: a => a.reset(), target: ".pl-view" },
  { say: "Open the lens wide at 85 mm — she stays, the whole street melts.", hold: 3000, run: a => a.recipe("portrait"), target: '[data-rec-id="portrait"]' },
  { say: "Now go wide: 24 mm at f/8 keeps every window crisp.", hold: 3000, run: a => a.recipe("street"), target: '[data-rec-id="street"]' },
  { say: "Slow the shutter to 1/8 — she drags into a ghost.", hold: 3200, run: a => a.recipe("ghost"), target: '[data-rec-id="ghost"]' },
  { say: "135 mm, f/1.4, focus on the lanterns — and she goes soft.", hold: 3200, run: a => a.recipe("missed"), target: '[data-rec-id="missed"]' },
  { say: "Rack focus back to her — same lens, new subject.", hold: 2800, run: a => a.focus(0), target: ".pl-depth" },
  { say: "Go live: she walks, rain falls, lanterns flicker.", hold: 4400, run: a => a.live(true), target: ".pl-view" },
  { say: "Your turn — drag, wheel, lock, scrub time, take a frame.", hold: 2800, run: a => a.live(false) },
]

// ---------------------------------------------------------------------------
// Focus depth strip: three planes on a distance axis with live blur discs.

function DepthStrip({ r, zone, onZone, onHover }: { r: Report; zone: number; onZone: (z: number) => void; onHover?: (z: number | null) => void }) {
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

  const nearest = (clientX: number) => {
    const svg = svgRef.current
    if (!svg) return null
    const rect = svg.getBoundingClientRect()
    if (rect.width < 1) return null
    const { dmax: dm, planes: pl, zone: zn } = planesRef.current
    const xv = clamp((clientX - rect.left) / rect.width, 0, 1) * 720
    let best = zn
    let bd = Infinity
    for (const p of pl) {
      const px = 18 + (Math.min(p.dist, dm) / dm) * 684
      const d = Math.abs(px - xv)
      if (d < bd) { bd = d; best = p.z }
    }
    return best
  }
  // Dragging anywhere along the strip racks focus to the nearest plane.
  const pick = (clientX: number) => {
    const best = nearest(clientX)
    if (best === null) return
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
      <svg
        ref={svgRef}
        className="pl-dsvg"
        data-drag={dragging ? "true" : undefined}
        viewBox="0 0 720 104"
        role="group"
        aria-label="Focus planes by distance"
        onPointerMove={e => { if (dragId.current === null) { const z = nearest(e.clientX); if (z !== null) onHover?.(z) } }}
        onPointerLeave={() => { if (dragId.current === null) onHover?.(null) }}
      >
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
              data-zone={p.z}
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
              <text x={lx} y={100} textAnchor="middle" fontSize="9.5" fill={active ? "#ff8a98" : "#989898"}>{fmtM(p.dist)} · {p.blur.toFixed(1)} px</text>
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
  auto?: boolean
  heldAuto?: boolean
  onDeny?: (message: string) => void
}

function ControlRow({ label, name, value, index, count, lo, hi, def, onChange, lock, follow, notch, auto, heldAuto, onDeny }: RowProps) {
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
  const [nudge, setNudge] = useState(0)
  const labelTimer = useRef(0)
  const heldRef = useRef(!!heldAuto)
  heldRef.current = !!heldAuto

  const flashLabel = () => {
    setShowLabel(true)
    window.clearTimeout(labelTimer.current)
    labelTimer.current = window.setTimeout(() => setShowLabel(false), 900)
  }
  const deny = (message: string) => {
    if (onDeny) onDeny(message)
    else play("deny")
    setNudge(n => n + 1)
  }
  // Every committed step lands with a detent tick, a pulse on the tick mark and
  // a floating value label at the thumb.
  const commit = (v: number) => {
    if (heldRef.current) { deny(`${name} is set by auto exposure`); return }
    const raw = Math.round(v)
    const next = clamp(raw, 0, countRef.current - 1)
    if (next === idxRef.current) {
      if (raw !== idxRef.current) deny(`${label} at its ${raw > idxRef.current ? hi : lo} limit`)
      return
    }
    setPulse(p => p + 1)
    play("tick", true)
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
      if (heldRef.current) { deny(`${name} is set by auto exposure`); return }
      const cur = idxRef.current
      const next = clamp(cur + steps, 0, countRef.current - 1)
      if (next === cur) {
        deny(`${label} at its ${steps > 0 ? hi : lo} limit`)
        return
      }
      setPulse(p => p + 1)
      play("tick", true)
      flashLabel()
      cbRef.current(next)
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  return (
    <div
      className="pl-row"
      data-locked={lock?.on ? "true" : "false"}
      data-follow={follow ? "true" : undefined}
      data-auto={auto ? "true" : undefined}
      data-held-auto={heldAuto ? "true" : undefined}
      data-typing={showLabel ? "true" : undefined}
      data-notch={notch ? "true" : undefined}
      data-nudge={nudge ? (nudge % 2 ? "a" : "b") : undefined}
      onPointerDownCapture={e => {
        if (!heldRef.current) return
        const el = e.target as HTMLElement | null
        if (!el || !el.closest(".pl-range")) return
        e.preventDefault()
        e.stopPropagation()
        deny(`${name} is set by auto exposure`)
      }}
    >
      <div className="pl-rowtop">
        <span className="pl-lab">{label}{auto && <em className="pl-auto">auto</em>}</span>
        <div className="pl-rowval">
          <button type="button" className="pl-step" onClick={() => commit(index - 1)} aria-disabled={heldAuto || index <= 0} aria-label={`${name} one step down`}>−</button>
          <output className="pl-val" key={value} aria-label={name}>{value}</output>
          <button type="button" className="pl-step" onClick={() => commit(index + 1)} aria-disabled={heldAuto || index >= count - 1} aria-label={`${name} one step up`}>+</button>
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
          aria-disabled={heldAuto || undefined}
          onChange={e => commit(Number(e.target.value))}
          onPointerDown={flashLabel}
          onDoubleClick={e => { e.preventDefault(); e.stopPropagation(); commit(def) }}
          aria-label={label}
          aria-valuetext={value}
          title={heldAuto ? "Set by auto exposure" : "Drag to set · double-click to reset"}
        />
        {def >= 0 && def < count && <i className="pl-ghostnotch" aria-hidden="true" style={{ left: `${count > 1 ? (def / (count - 1)) * 100 : 0}%` }} />}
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

/** A shared dialog shell: locks the page, keeps Tab inside, restores focus. */
function Modal({ onClose, label, className, children }: { onClose: () => void; label: string; className?: string; children: ReactNode }) {
  const boxRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    const box = boxRef.current
    const items = () => Array.from(box?.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])") ?? []).filter(el => el.offsetParent !== null)
    const first = box?.querySelector<HTMLElement>("[data-autofocus]") ?? items()[0]
    first?.focus()
    const onTab = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        onClose()
        return
      }
      if (e.key !== "Tab") return
      const list = items()
      if (!list.length) return
      const f = list[0]!, l = list[list.length - 1]!
      const act = document.activeElement as HTMLElement | null
      const inside = !!act && !!box && box.contains(act)
      if (e.shiftKey && (act === f || !inside)) { e.preventDefault(); l.focus() }
      else if (!e.shiftKey && (act === l || !inside)) { e.preventDefault(); f.focus() }
    }
    document.addEventListener("keydown", onTab)
    return () => {
      document.removeEventListener("keydown", onTab)
      document.body.style.overflow = prevOverflow
      prevFocus?.focus?.()
    }
  }, [])
  return (
    <div className="pl-modal" role="dialog" aria-modal="true" aria-label={label} onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={boxRef} className={className ?? "pl-sheet"}>{children}</div>
    </div>
  )
}

function CheckIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2 6.3 4.8 9 10 3.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
    </svg>
  )
}

function EyeIcon({ closed }: { closed: boolean }) {
  return (
    <svg width="14" height="12" viewBox="0 0 14 12" fill="none" aria-hidden="true">
      <path d="M1 6c1.6-2.5 3.7-3.8 6-3.8S11.4 3.5 13 6c-1.6 2.5-3.7 3.8-6 3.8S2.6 8.5 1 6Z" stroke="currentColor" strokeWidth="1.2" />
      {!closed && <circle cx="7" cy="6" r="1.7" fill="currentColor" />}
      {closed && <path d="M2.2 10.8 11.8 1.2" stroke="currentColor" strokeWidth="1.3" />}
    </svg>
  )
}

// ---------------------------------------------------------------------------
// The lab.

type Capture = { id: number; url: string; idx: Idx; zone: number; time: number; exif: string; ev: number; film: FilmLook; stamps: string[] }
type Toast = { id: number; text: string; action?: { label: string; run: () => void }; hold?: number }
type PeekData = { src: string; title: string; sub: string; stamps?: string[] }
type TraceState = { kind: "hist"; bin: number } | { kind: "fov" | "dof" | "blur" | "motion" } | { kind: "plane"; plane: number } | null
type Snap = Saved & { pMode: ProgramMode; captures: Capture[] }

const SHEET_KEY = "light-lab:sheet"
const SHEET_MAX = 10

function readSheet(): Capture[] {
  try {
    const raw = sessionStorage.getItem(SHEET_KEY)
    if (!raw) return []
    const arr: unknown = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr.filter((c): c is Capture => {
      if (!c || typeof c !== "object") return false
      const x = c as Partial<Capture>
      return typeof x.id === "number" && typeof x.url === "string" && typeof x.exif === "string" && !!x.idx && typeof x.zone === "number" && typeof x.time === "number"
    }).map(c => ({ ...c, film: c.film ?? "neutral", stamps: Array.isArray(c.stamps) ? c.stamps : [] })).slice(0, SHEET_MAX)
  } catch { return [] }
}
function writeSheet(captures: Capture[]) {
  try {
    if (!captures.length) { sessionStorage.removeItem(SHEET_KEY); return }
    sessionStorage.setItem(SHEET_KEY, JSON.stringify(captures.slice(0, SHEET_MAX)))
  } catch {
    // Quota is tight on some phones: keep the newest few and try again.
    try { sessionStorage.setItem(SHEET_KEY, JSON.stringify(captures.slice(0, 4))) } catch { /* ignore */ }
  }
}

function snapEq(a: Snap | null, b: Snap | null): boolean {
  if (!a || !b) return a === b
  return a.pMode === b.pMode && a.meter === b.meter && a.film === b.film && a.zone === b.zone &&
    Math.abs(a.time - b.time) < 0.004 && Math.abs(a.spot.x - b.spot.x) < 0.002 && Math.abs(a.spot.y - b.spot.y) < 0.002 &&
    sameIdx(a.idx, b.idx) && a.locks.ap === b.locks.ap && a.locks.sh === b.locks.sh && a.locks.iso === b.locks.iso &&
    a.captures.length === b.captures.length && a.captures.every((c, i) => c.id === b.captures[i]!.id)
}

type DragState =
  | { kind: "split"; id: number }
  | { kind: "gesture"; id: number; mode: "lens" | "sh" | "iso"; x0: number; y0: number; base: Idx; axis?: "x" | "y"; tap?: number }

type InstallPrompt = { prompt: () => Promise<void>; userChoice?: Promise<unknown> }

function App() {
  const boot = INITIAL.state
  const [idx, setIdx] = useState<Idx>(INITIAL.source === "hash" && !prefersReduced() ? DEFAULT_IDX : boot.idx)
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
  const [captures, setCaptures] = useState<Capture[]>(() => readSheet())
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
  const [meter, setMeter] = useState<MeterMode>(boot.meter)
  const [meterOff, setMeterOff] = useState(0)
  const [spot, setSpot] = useState(boot.spot)
  const [film, setFilm] = useState<FilmLook>(boot.film)
  const [pMode, setPMode] = useState<ProgramMode>(boot.pMode)
  const [autoKeys, setAutoKeys] = useState<IdxKey[]>([])
  const [autoClamp, setAutoClamp] = useState("")
  const [earned, setEarned] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem("light-lab:briefs")
      if (raw) return new Set(raw.split(",").filter(id => BRIEFS.some(b => b.id === id)))
    } catch { /* ignore */ }
    return new Set()
  })
  const [briefSel, setBriefSel] = useState(0)
  const [briefPulse, setBriefPulse] = useState(0)
  const [notes, setNotes] = useState(() => { try { return localStorage.getItem("light-lab:notes") !== "0" } catch { return true } })
  const [rain, setRain] = useState(() => { try { return localStorage.getItem("light-lab:rain") === "1" } catch { return false } })
  const [rainVol, setRainVolState] = useState(() => {
    try {
      const raw = localStorage.getItem("light-lab:rainvol")
      if (raw !== null) { const v = Number(raw); if (Number.isFinite(v) && v >= 0 && v <= 1) return v }
    } catch { /* ignore */ }
    return 0.7
  })
  const [qr, setQr] = useState(false)
  const [qrUrl, setQrUrl] = useState("")
  const [installEvt, setInstallEvt] = useState<InstallPrompt | null>(null)
  const [nativeShare, setNativeShare] = useState(false)
  const [cleanLock, setCleanLock] = useState(false)
  const [cleanHeld, setCleanHeld] = useState(false)
  const [copied, setCopied] = useState<"exif" | "share" | "qr" | "print" | null>(null)
  const [trace, setTrace] = useState<TraceState>(null)
  const [hoverMeter, setHoverMeter] = useState<MeterMode | null>(null)
  const [meterPreview, setMeterPreview] = useState<{ mode: MeterMode; read: number } | null>(null)
  const [spotColor, setSpotColor] = useState("#8a8a8a")
  const [meterPulse, setMeterPulse] = useState(0)
  const [limitMsg, setLimitMsg] = useState("")
  const [tourPaused, setTourPaused] = useState(false)
  const [tourDone, setTourDone] = useState(() => { try { return localStorage.getItem("light-lab:tour") === "1" } catch { return false } })
  const [tourRect, setTourRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null)
  const [timeVer, setTimeVer] = useState(0)
  const [hoverFix, setHoverFix] = useState(false)
  const [fixDone, setFixDone] = useState("")
  const fixTimer = useRef(0)
  const [hunt, setHunt] = useState(0)
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false))
  const [peekSticky, setPeekSticky] = useState(false)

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
  const traceCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const traceCtxRef = useRef<CanvasRenderingContext2D | null>(null)
  const traceRef = useRef<TraceState>(null)
  traceRef.current = trace
  const hoverMeterRef = useRef<MeterMode | null>(null)
  hoverMeterRef.current = hoverMeter
  const meterPreviewRef = useRef<{ mode: MeterMode; read: number } | null>(null)
  const spotColorRef = useRef("#8a8a8a")
  const cleanLockRef = useRef(false)
  cleanLockRef.current = cleanLock
  const cleanHeldRef = useRef(false)
  cleanHeldRef.current = cleanHeld
  const histRef = useRef<{ past: Snap[]; future: Snap[]; last: Snap | null; applying: boolean }>({ past: [], future: [], last: null, applying: false })
  const undoRef = useRef<() => void>(() => {})
  const redoRef = useRef<() => void>(() => {})
  const copiedTimer = useRef(0)
  const limitTimer = useRef(0)
  const limitAtRef = useRef(0)
  const limitMsgRef = useRef("")
  const resetAllRef = useRef<(() => void) | null>(null)
  const applySavedRef = useRef<((s: Saved) => void) | null>(null)
  const tourPausedRef = useRef(false)
  tourPausedRef.current = tourPaused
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
  setRainVolume(rainVol)
  const gridRef = useRef(grid)
  gridRef.current = grid
  zebraOnRef.current = zebra
  const volRef = useRef(vol)
  volRef.current = vol
  const meterRef = useRef(meter)
  meterRef.current = meter
  const meterOffRef = useRef(0)
  const meterStateRef = useRef(0)
  const spotRef = useRef(spot)
  spotRef.current = spot
  const filmRef = useRef(film)
  filmRef.current = film
  const pModeRef = useRef<ProgramMode>(pMode)
  pModeRef.current = pMode
  const autoKeysRef = useRef<IdxKey[]>(autoKeys)
  autoKeysRef.current = autoKeys
  const earnedRef = useRef(earned)
  earnedRef.current = earned
  const gradedRef = useRef<Uint8ClampedArray<ArrayBuffer>>(new Uint8ClampedArray(SLOTS))
  const briefsRef = useRef<HTMLElement | null>(null)
  const qrRef = useRef(false)
  qrRef.current = qr
  const qrCloseRef = useRef<HTMLButtonElement | null>(null)
  const frameRef = useRef<HTMLDivElement | null>(null)
  const remeterRef = useRef(false)
  const remeterSolveRef = useRef<(() => void) | null>(null)
  const spotDragRef = useRef<{ id: number } | null>(null)
  const touchesRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const pinchRef = useRef<{ d0: number; y0: number; base: Idx; lastFl: number; lastAp: number } | null>(null)
  const peekStickyRef = useRef(false)
  peekStickyRef.current = peekSticky
  const bumpLimitRef = useRef<((message: string) => void) | null>(null)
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

  /** A quiet in-place "copied ✓" on a button or chip instead of a toast. */
  const flashCopied = useCallback((kind: "exif" | "share" | "qr" | "print") => {
    window.clearTimeout(copiedTimer.current)
    setCopied(kind)
    setAnnounce(kind === "exif" ? "EXIF copied" : kind === "print" ? "print link copied" : "link copied")
    copiedTimer.current = window.setTimeout(() => setCopied(null), 1500)
  }, [])
  useEffect(() => () => { window.clearTimeout(copiedTimer.current); window.clearTimeout(limitTimer.current); window.clearTimeout(fixTimer.current) }, [])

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
  const currentSaved = useCallback((): Saved => ({
    idx: idxRef.current, zone: zoneRef.current, time: timeRef.current,
    compare: compareRef.current, peaking: peakingRef.current, grid: gridRef.current, zebra: zebraOnRef.current, locks: locksRef.current,
    meter: meterRef.current, spot: spotRef.current, film: filmRef.current, pMode: pModeRef.current,
  }), [])
  const persistNow = useCallback(() => {
    const s = currentSaved()
    const enc = encodeSaved(s)
    storeState(s)
    try {
      if (enc === encodeSaved(DEFAULT_SAVED)) {
        if (location.hash) history.replaceState(null, "", location.pathname + location.search)
      } else if (location.hash !== `#${enc}`) {
        history.replaceState(null, "", `#${enc}`)
      }
    } catch { /* sandboxed or file context */ }
  }, [currentSaved])
  const schedulePersist = useCallback(() => {
    window.clearTimeout(persistTimer.current)
    persistTimer.current = window.setTimeout(persistNow, 300)
  }, [persistNow])
  useEffect(() => {
    schedulePersist()
    return () => window.clearTimeout(persistTimer.current)
  }, [idx, zone, locks, compare, peaking, grid, zebra, live, meter, spot, film, pMode, schedulePersist])

  // A reload that brings back a remembered setup says so, quietly — with a
  // way out if you'd rather start clean.
  useEffect(() => {
    if (INITIAL.source !== "storage") return
    const id = window.setTimeout(() => {
      showToast("last setup restored", {
        hold: 3200,
        action: { label: "fresh start", run: () => { try { localStorage.removeItem("light-lab:state") } catch { /* ignore */ } resetAllRef.current?.() } },
      })
    }, 550)
    return () => window.clearTimeout(id)
  }, [showToast])

  // The contact sheet survives a refresh, kept in this tab's session storage.
  useEffect(() => {
    const id = window.setTimeout(() => writeSheet(captures), 220)
    return () => window.clearTimeout(id)
  }, [captures])
  useEffect(() => {
    const list = capturesRef.current
    captureSeq.current = Math.max(0, ...list.map(c => c.id))
    if (!list.length) return
    const id = window.setTimeout(
      () => showToast(`${list.length} print${list.length > 1 ? "s" : ""} restored`, { hold: 2400 }),
      INITIAL.source === "storage" ? 1900 : 900,
    )
    return () => window.clearTimeout(id)
  }, [])

  // Connection state for the quiet offline badge.
  useEffect(() => {
    const up = () => setOnline(true)
    const down = () => setOnline(false)
    window.addEventListener("online", up)
    window.addEventListener("offline", down)
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down) }
  }, [])

  // Shared links edited or pasted in the same tab update the frame live.
  useEffect(() => {
    const onHash = () => {
      if (location.hash.length <= 1) return
      const s = decodeSaved(location.hash.slice(1))
      if (s) applySavedRef.current?.(s)
    }
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])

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
      navigator.serviceWorker.register("./sw.js").then(reg => {
        const notify = () => showToast("new version ready", { hold: 6000, action: { label: "reload", run: () => location.reload() } })
        const watch = (worker: ServiceWorker | null) => {
          if (!worker) return
          if (worker.state === "installed" && navigator.serviceWorker.controller) { notify(); return }
          const seen = { done: false }
          worker.addEventListener("statechange", () => {
            if (!seen.done && worker.state === "installed" && navigator.serviceWorker.controller) { seen.done = true; notify() }
          })
        }
        watch(reg.waiting)
        reg.addEventListener("updatefound", () => watch(reg.installing))
      }).catch(() => { /* offline is a bonus */ })
    }, 1400)
    return () => window.clearTimeout(id)
  }, [showToast])

  // Phone sharing and install: use the native share sheet where it exists, and
  // tuck the install prompt away for the cheat sheet when the browser offers it.
  useEffect(() => {
    setNativeShare(typeof navigator.share === "function")
    const onPrompt = (e: Event) => { e.preventDefault(); setInstallEvt(e as unknown as InstallPrompt) }
    const onInstalled = () => setInstallEvt(null)
    window.addEventListener("beforeinstallprompt", onPrompt)
    window.addEventListener("appinstalled", onInstalled)
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt)
      window.removeEventListener("appinstalled", onInstalled)
    }
  }, [])

  // The rain bed swells while the walk plays, and a saved preference comes back on.
  useEffect(() => { setRainSwell(live) }, [live])
  useEffect(() => { if (rain) setRainState(true) /* once, from the saved preference */ }, []) // eslint-disable-line react-hooks/exhaustive-deps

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
  // Tracing overlays and metering previews also redraw while the walk is paused.
  useEffect(() => { dirtyRef.current = true }, [trace, hoverMeter])

  const drawFrame = useCallback((w: PhotoWasm, cur: Idx, z: number, time: number, isLive: boolean, now: number) => {
    const s = actual(cur)
    const clipped = w.render(s.focal, s.fstop, s.shutter, s.iso, z, time * SCENE_RATE)
    const { curCtx } = ensureCanvases()
    const look = filmRef.current
    if (look === "neutral") {
      curCtx.putImageData(new ImageData(new Uint8ClampedArray(w.memory.buffer, w.out, SLOTS), W, H), 0, 0)
    } else {
      applyLook(w.bytes, gradedRef.current, look)
      curCtx.putImageData(new ImageData(gradedRef.current, W, H), 0, 0)
    }
    hasFrameRef.current = true

    // Meter the fresh pixels for center-weighted or spot mode.
    const off = meterOffset(w.bytes, meterRef.current, spotRef.current)
    meterOffRef.current = off
    if (Math.abs(off - meterStateRef.current) >= 0.05) {
      meterStateRef.current = off
      setMeterOff(off)
    }
    {
      const liveEv = readReport(w, idxRef.current, zoneRef.current).ev + off
      setMeterNear0(clamp(1 - Math.abs(liveEv) / 2.2, 0, 1))
    }
    // Hovering a metering mode previews what it would read before you pick it.
    const hm = hoverMeterRef.current
    if (hm) {
      const poff = hm === "eval" ? 0 : meterOffset(w.bytes, hm, spotRef.current)
      const evNow = readReport(w, idxRef.current, zoneRef.current).ev
      const read = evNow + poff
      const prev = meterPreviewRef.current
      if (!prev || prev.mode !== hm || Math.abs(prev.read - read) >= 0.02) {
        const next = { mode: hm, read }
        meterPreviewRef.current = next
        setMeterPreview(next)
      }
    } else if (meterPreviewRef.current) {
      meterPreviewRef.current = null
      setMeterPreview(null)
    }
    // A swatch of whatever the spot reticle is actually looking at.
    if (meterRef.current === "spot") {
      const cx = clamp(Math.round(spotRef.current.x * W), 2, W - 3)
      const cy = clamp(Math.round(spotRef.current.y * H), 2, H - 3)
      const src: Uint8Array | Uint8ClampedArray = look === "neutral" ? w.bytes : gradedRef.current
      let rr = 0, gg = 0, bb = 0, n = 0
      for (let dy = -2; dy <= 2; dy += 2) for (let dx = -2; dx <= 2; dx += 2) {
        const p = ((cy + dy) * W + (cx + dx)) * 4
        rr += src[p]!; gg += src[p + 1]!; bb += src[p + 2]!; n++
      }
      const hex = "#" + [rr, gg, bb].map(v => Math.round(v / n).toString(16).padStart(2, "0")).join("")
      if (hex !== spotColorRef.current) { spotColorRef.current = hex; setSpotColor(hex) }
    }
    if (remeterRef.current) {
      remeterRef.current = false
      remeterSolveRef.current?.()
    }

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
    // Hovering a histogram bin isolates those tones over the photograph.
    const tc = traceCanvasRef.current
    if (tc) {
      const tr = traceRef.current
      if (tr && tr.kind === "hist") {
        if (!traceCtxRef.current) traceCtxRef.current = tc.getContext("2d")
        if (traceCtxRef.current) drawTraceBin(w.bytes, tc, traceCtxRef.current, tr.bin)
        tc.dataset.on = "true"
      } else tc.dataset.on = "false"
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

  const bumpLimit = useCallback((message: string) => {
    const now = performance.now()
    const repeat = message === limitMsgRef.current && now - limitAtRef.current < 420
    limitMsgRef.current = message
    limitAtRef.current = now
    if (!repeat) play("deny")
    setLimitMsg(message)
    window.clearTimeout(limitTimer.current)
    limitTimer.current = window.setTimeout(() => { setLimitMsg(""); limitMsgRef.current = "" }, 1400)
  }, [])
  bumpLimitRef.current = bumpLimit
  const haptic = useCallback((ms = 5) => { try { navigator.vibrate?.(ms) } catch { /* ignore */ } }, [])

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

  /** Change any setting. In auto exposure the program line glides the partner
   *  controls; in manual, two locked controls let the third hold exposure. */
  const change = useCallback((patch: Partial<Idx>) => {
    const pending = tweenRef.current
    // While a compensated control is gliding, step from where it is headed so
    // the exposure it holds stays exact through rapid changes.
    const prev: Idx = pending ? { ...pending.to } : { ...idxRef.current }
    const next: Idx = { ...prev }
    let bumped = false
    if (patch.fl !== undefined) {
      const raw = Math.round(patch.fl)
      if (raw < 0 || raw > FOCALS.length - 1) {
        bumpLimitRef.current?.(`focal length at its ${raw < 0 ? "16 mm" : "200 mm"} limit`)
        bumped = true
      }
      next.fl = clamp(raw, 0, FOCALS.length - 1)
    }
    const mode = pModeRef.current
    const changed: IdxKey[] = []
    for (const k of IDX_KEYS) {
      const pv = patch[k]
      if (pv === undefined) continue
      if (mode === "A" && k === "sh") { bumpLimitRef.current?.("shutter follows the meter in A mode"); bumped = true; continue }
      if (mode === "S" && k === "ap") { bumpLimitRef.current?.("aperture follows the meter in S mode"); bumped = true; continue }
      const raw = Math.round(pv)
      if (raw < 0 || raw > LENGTHS[k] - 1) {
        bumpLimitRef.current?.(`${LOCK_NAMES[k]} at its ${raw < 0 ? "minimum" : "maximum"}`)
        bumped = true
      }
      const v = clamp(raw, 0, LENGTHS[k] - 1)
      if (v !== prev[k]) { next[k] = v; changed.push(k) }
    }
    if (changed.length) haptic(4)
    if (patch.fl === undefined && changed.length === 0) {
      if (!bumped) bumpLimitRef.current?.(`exposure cannot move further`)
      return
    }

    tweenRef.current = null
    if (mode !== "M") {
      if (changed.length) {
        // In P the control you just turned stays put and the pair shifts around it.
        const shift = mode === "P" ? (changed[0] ?? null) : null
        const res = solveProgram(next, mode, -meterOffRef.current, shift)
        setAutoKeys(shownAuto(mode, res, shift))
        setAutoClamp(res.clamp)
        const hold: Idx = { ...next }
        for (const k of res.moved) hold[k] = prev[k]
        commitIdx(hold)
        if (res.moved.length && !sameIdx(res.idx, hold)) {
          startTween(res.idx, 190)
          markFollow(res.moved[0]!)
        }
      } else {
        commitIdx(next)
      }
      return
    }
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
    const mode = pModeRef.current
    if (mode !== "M") {
      // Auto modes already chase zero; re-solve toward the live meter reading.
      const res = solveProgram(cur, mode, -meterOffRef.current)
      setAutoKeys(shownAuto(mode, res, null))
      setAutoClamp(res.clamp)
      const dur = 420
      if (!sameIdx(res.idx, cur)) {
        startTween(res.idx, dur)
        if (res.moved[0]) markFollow(res.moved[0])
      }
      window.setTimeout(() => { setEvFlash(f => f + 1); play("settle") }, prefersReduced() ? 30 : dur + 30)
      return
    }
    const targetEv = -meterOffRef.current
    const target = balanceIdx(cur, locksRef.current, targetEv)
    if (sameIdx(cur, target) || Math.abs(evOf(cur) - targetEv) < 0.05) {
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
  }, [commitIdx, markFollow, startTween])

  // Re-solve the program line from the freshest meter reading. Handed to the
  // render loop through a ref so it always sees current callbacks.
  remeterSolveRef.current = () => {
    const mode = pModeRef.current
    if (mode === "M") return
    const cur = idxRef.current
    const res = solveProgram(cur, mode, -meterOffRef.current)
    setAutoKeys(shownAuto(mode, res, null))
    setAutoClamp(res.clamp)
    if (!sameIdx(res.idx, cur)) {
      startTween(res.idx, 320)
      if (res.moved[0]) markFollow(res.moved[0])
    }
  }

  const setProgram = useCallback((m: ProgramMode) => {
    if (pModeRef.current === m) return
    pModeRef.current = m
    setPMode(m)
    setFollow(null)
    if (m === "M") {
      setAutoKeys([])
      setAutoClamp("")
      play("tick")
      return
    }
    setLocksBoth(NO_LOCKS)
    const res = solveProgram(idxRef.current, m, -meterOffRef.current)
    setAutoKeys(shownAuto(m, res, null))
    setAutoClamp(res.clamp)
    if (!sameIdx(res.idx, idxRef.current)) {
      startTween(res.idx, 380)
      if (res.moved[0]) markFollow(res.moved[0])
    }
    play("tick")
  }, [markFollow, setLocksBoth, startTween])

  const chooseMeter = useCallback((m: MeterMode) => {
    if (meterRef.current === m) return
    meterRef.current = m
    setMeter(m)
    setMeterPulse(p => p + 1)
    remeterRef.current = true
    dirtyRef.current = true
    play("tick")
  }, [])

  const moveSpotTo = useCallback((x: number, y: number, settle = false) => {
    const nx = clamp(x, 0.04, 0.96), ny = clamp(y, 0.04, 0.96)
    const cur = spotRef.current
    if (Math.abs(cur.x - nx) < 0.002 && Math.abs(cur.y - ny) < 0.002) return
    spotRef.current = { x: nx, y: ny }
    setSpot({ x: nx, y: ny })
    if (settle) remeterRef.current = true
    dirtyRef.current = true
  }, [])

  const chooseFilm = useCallback((look: FilmLook) => {
    if (filmRef.current === look) return
    filmRef.current = look
    setFilm(look)
    dirtyRef.current = true
    play("tick")
  }, [])

  const toggleNotes = useCallback(() => {
    setNotes(v => {
      const next = !v
      try { localStorage.setItem("light-lab:notes", next ? "1" : "0") } catch { /* ignore */ }
      return next
    })
    play("tick")
  }, [])

  const toggleRain = useCallback(() => {
    const next = !rain
    setRain(next)
    setRainState(next)
    try { localStorage.setItem("light-lab:rain", next ? "1" : "0") } catch { /* ignore */ }
    play("tick")
  }, [rain])

  const changeRainVol = useCallback((v: number) => {
    const next = clamp(v, 0, 1)
    setRainVolState(next)
    setRainVolume(next)
    try { localStorage.setItem("light-lab:rainvol", String(next)) } catch { /* ignore */ }
  }, [])

  const resetBriefs = useCallback(() => {
    const empty = new Set<string>()
    earnedRef.current = empty
    setEarned(empty)
    try { localStorage.removeItem("light-lab:briefs") } catch { /* ignore */ }
    setBriefPulse(p => p + 1)
    play("paper")
    setAnnounce("briefs reset — six fresh challenges")
  }, [])

  const toggleLock = useCallback((k: IdxKey) => {
    const cur = locksRef.current
    // One exposure control always has to stay free to absorb a change.
    if (!cur[k] && IDX_KEYS.every(x => x === k || cur[x])) {
      setShake(n => n + 1)
      bumpLimitRef.current?.("one control must stay free")
      return
    }
    const next = { ...cur, [k]: !cur[k] }
    setLocksBoth(next)
    play(next[k] ? "latch" : "unlatch", true)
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
    pModeRef.current = "M"
    setPMode("M")
    setAutoKeys([])
    setAutoClamp("")
    setZoneSafe(rec.zone)
    // A recipe shows the whole composition, so it always starts from her mark.
    if (timeRef.current !== 0) { timeRef.current = 0; syncMoment(0) }
    startTween(rec.idx)
    play("focus")
    setAnnounce(`recipe · ${rec.name}`)
  }, [setLocksBoth, setZoneSafe, startTween, syncMoment])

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
    setTimeVer(v => v + 1)
    schedulePersist()
  }, [syncMoment, schedulePersist])

  // ----- undo / redo: every settled setup and shot is a step back -----

  const applySnap = useCallback((s: Snap) => {
    const h = histRef.current
    h.applying = true
    pModeRef.current = s.pMode; setPMode(s.pMode)
    meterRef.current = s.meter; setMeter(s.meter)
    filmRef.current = s.film; setFilm(s.film)
    spotRef.current = { ...s.spot }; setSpot({ ...s.spot })
    locksRef.current = { ...s.locks }; setLocks({ ...s.locks })
    compareRef.current = s.compare; setCompare(s.compare)
    peakingRef.current = s.peaking; setPeaking(s.peaking)
    gridRef.current = s.grid; setGrid(s.grid)
    zebraOnRef.current = s.zebra; setZebra(s.zebra)
    timeRef.current = s.time; syncMoment(s.time)
    zoneRef.current = s.zone; setZone(s.zone)
    tweenRef.current = null
    commitIdx(s.idx)
    setCaptures(s.captures)
    setFollow(null)
    setAutoClamp("")
    setAutoKeys(s.pMode === "A" ? ["sh"] : s.pMode === "S" ? ["ap"] : s.pMode === "P" ? ["ap", "sh"] : [])
    setMeterOff(meterRef.current === "eval" ? 0 : meterStateRef.current)
    h.last = s
    h.applying = false
    dirtyRef.current = true
    setTimeVer(v => v + 1)
  }, [commitIdx, syncMoment])

  applySavedRef.current = (s: Saved) => {
    applySnap({ ...s, captures: capturesRef.current })
  }

  useEffect(() => {
    const id = window.setTimeout(() => {
      const h = histRef.current
      if (h.applying) return
      const snap: Snap = { ...currentSaved(), captures: capturesRef.current }
      if (!h.last) { h.last = snap; return }
      if (snapEq(h.last, snap)) return
      h.past.push(h.last)
      if (h.past.length > 40) h.past.shift()
      h.future = []
      h.last = snap
    }, 420)
    return () => window.clearTimeout(id)
  }, [idx, zone, locks, compare, peaking, grid, zebra, meter, spot, film, pMode, captures, timeVer, currentSaved])

  const undo = useCallback(() => {
    const h = histRef.current
    const cur: Snap = { ...currentSaved(), captures: capturesRef.current }
    if (!h.last) { h.last = cur; play("deny"); return }
    if (!snapEq(cur, h.last)) { h.past.push(h.last); h.last = cur; h.future = [] }
    const prev = h.past.pop()
    if (!prev) { play("deny"); showToast("nothing to undo", { hold: 1200 }); return }
    h.future.push(cur)
    applySnap(prev)
    play("tick")
    showToast("undone", { hold: 1100 })
  }, [applySnap, currentSaved, showToast])

  const redo = useCallback(() => {
    const h = histRef.current
    const cur: Snap = { ...currentSaved(), captures: capturesRef.current }
    if (!snapEq(cur, h.last) && h.last) { h.past.push(h.last); h.last = cur; h.future = [] }
    const next = h.future.pop()
    if (!next) { play("deny"); return }
    h.past.push(cur)
    applySnap(next)
    play("tick")
    showToast("redone", { hold: 1100 })
  }, [applySnap, currentSaved, showToast])

  undoRef.current = undo
  redoRef.current = redo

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
    const rep = w ? readReport(w, at, z) : null
    const stamped = rep ? BRIEFS.filter(b => b.test({ idx: at, zone: z, r: rep })) : []
    const fresh = stamped.filter(b => !earnedRef.current.has(b.id))
    const cap: Capture = {
      id: ++captureSeq.current,
      url: cur.toDataURL("image/jpeg", 0.78),
      idx: at, zone: z, time: timeRef.current, exif: exifOf(at),
      ev: rep ? rep.ev : 0,
      film: filmRef.current,
      stamps: stamped.map(b => b.title),
    }
    if (fresh.length) {
      const next = new Set(earnedRef.current)
      for (const b of fresh) next.add(b.id)
      earnedRef.current = next
      setEarned(next)
      setBriefPulse(p => p + 1)
      setBriefSel(BRIEFS.findIndex(b => b.id === fresh[0]!.id))
      try { localStorage.setItem("light-lab:briefs", Array.from(next).join(",")) } catch { /* ignore */ }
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
    if (fresh.length) {
      setAnnounce(`brief stamped · ${fresh[0]!.title}`)
      window.setTimeout(() => play("settle"), prefersReduced() ? 90 : 420)
    }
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
    pModeRef.current = "M"
    setPMode("M")
    setAutoKeys([])
    setAutoClamp("")
    if (filmRef.current !== c.film) { filmRef.current = c.film; setFilm(c.film) }
    setZoneSafe(c.zone)
    if (timeRef.current !== c.time) { timeRef.current = c.time; syncMoment(c.time); setTimeVer(v => v + 1) }
    startTween(c.idx)
    if (!prefersReduced()) setBlink(b => b + 1)
    play("thunk")
    dirtyRef.current = true
  }, [setLocksBoth, setZoneSafe, startTween, syncMoment])

  const toggleTour = useCallback(() => {
    if (tourRef.current === null) {
      setTour(0)
      setTourPaused(false)
    } else {
      setTour(null)
      setTourPaused(false)
    }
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
    setHunt(h => h + 1)
    setZoneSafe(next)
  }, [setZoneSafe])

  const resetAll = useCallback(() => {
    if (liveRef.current) {
      liveRef.current = false
      setLive(false)
    }
    setLocksBoth(NO_LOCKS)
    pModeRef.current = "M"
    setPMode("M")
    setAutoKeys([])
    setAutoClamp("")
    if (meterRef.current !== "eval") { meterRef.current = "eval"; setMeter("eval") }
    if (spotRef.current.x !== DEFAULT_SPOT.x || spotRef.current.y !== DEFAULT_SPOT.y) {
      const d = { ...DEFAULT_SPOT }
      spotRef.current = d
      setSpot(d)
    }
    if (filmRef.current !== "neutral") { filmRef.current = "neutral"; setFilm("neutral") }
    setZoneSafe(0)
    if (timeRef.current !== 0) { timeRef.current = 0; syncMoment(0); setTimeVer(v => v + 1) }
    startTween(DEFAULT_IDX, 220)
    setMeterPulse(p => p + 1)
    dirtyRef.current = true
  }, [setLocksBoth, setZoneSafe, syncMoment, startTween])
  resetAllRef.current = resetAll

  /** Apply a lab-note suggestion with one click, taking manual command if an
   *  auto mode currently owns the control. */
  const markFixDone = useCallback((label: string) => {
    setHoverFix(false)
    setFixDone(label)
    window.clearTimeout(fixTimer.current)
    fixTimer.current = window.setTimeout(() => setFixDone(""), 1700)
  }, [])
  const applyFix = useCallback((fix: LabFix) => {
    if (fix.zone !== undefined) { focusZone(fix.zone); play("tick"); markFixDone(fix.label); return }
    if (fix.key === undefined || fix.value === undefined) return
    const mode = pModeRef.current
    if (mode === "M" && idxRef.current[fix.key] === fix.value) { play("tick"); markFixDone(fix.label); return }
    const owned = mode === "A" ? fix.key === "sh" : mode === "S" ? fix.key === "ap" : mode === "P" ? autoKeysRef.current.includes(fix.key) : false
    const lockedCount = IDX_KEYS.filter(k => locksRef.current[k]).length
    if (mode === "M" && locksRef.current[fix.key] && lockedCount === 2) {
      bumpLimitRef.current?.(`${LOCK_NAMES[fix.key]} is locked — unlock it to apply this fix`)
      return
    }
    if (owned) setProgram("M")
    play("tick", true)
    markFixDone(fix.label)
    change({ [fix.key]: fix.value })
  }, [change, focusZone, markFixDone, setProgram])

  /** Copy a link that reopens this exact frame, settings and focus included. */
  const shareLink = useCallback(() => `${location.href.split("#")[0]}#${encodeSaved(currentSaved())}`, [currentSaved])
  const shareState = useCallback(async () => {
    const enc = encodeSaved(currentSaved())
    const url = `${location.href.split("#")[0]}#${enc}`
    try { history.replaceState(null, "", `#${enc}`) } catch { /* ignore */ }
    const ok = await copyText(url)
    play("tick")
    if (ok) flashCopied("share")
    else showToast("link is in the address bar", { hold: 2200 })
  }, [currentSaved, flashCopied, showToast])

  const openQr = useCallback(() => {
    const enc = encodeSaved(currentSaved())
    const url = `${location.href.split("#")[0]}#${enc}`
    try { history.replaceState(null, "", `#${enc}`) } catch { /* ignore */ }
    setQrUrl(url)
    setQr(true)
    play("tick")
  }, [currentSaved])

  const copyShareLink = useCallback(async () => {
    const ok = await copyText(qr && qrUrl ? qrUrl : shareLink())
    play("tick")
    if (ok) flashCopied("qr")
    else showToast("could not copy the link")
  }, [qr, qrUrl, shareLink, flashCopied, showToast])

  const shareLinkNative = useCallback(async () => {
    if (typeof navigator.share !== "function") { copyShareLink(); return }
    try {
      await navigator.share({ title: "Light Lab", text: "Light Lab — see what every camera setting does to the photograph.", url: shareLink() })
      play("tick")
    } catch (err) {
      if ((err as { name?: string })?.name !== "AbortError") showToast("could not open the share sheet")
    }
  }, [copyShareLink, shareLink, showToast])

  /** Share a print through the phone's share sheet; copy the link if there isn't one. */
  const shareCapture = useCallback(async (c: Capture) => {
    const url = shareLink()
    const hasShare = typeof navigator.share === "function"
    if (hasShare) {
      try {
        const blob = await (await fetch(c.url)).blob()
        const file = new File([blob], pngName(c.idx).replace(/\.png$/, ".jpg"), { type: "image/jpeg" })
        const data: ShareData = { files: [file], title: `light lab · ${c.exif}`, text: `${c.exif} · focus ${ZONES[c.zone]}${c.stamps.length ? ` · stamped: ${c.stamps[0]}` : ""}` }
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share(data)
          play("tick")
          return
        }
        await navigator.share({ title: data.title, text: data.text, url })
        play("tick")
        return
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return
      }
    }
    const ok = await copyText(url)
    play("tick")
    if (ok) flashCopied("print")
    else showToast("link is in the address bar", { hold: 2200 })
  }, [shareLink, flashCopied, showToast])

  const installApp = useCallback(async () => {
    if (!installEvt) return
    try {
      await installEvt.prompt()
      await installEvt.userChoice
      setInstallEvt(null)
      play("settle")
    } catch { /* the browser may withdraw the prompt */ }
  }, [installEvt])

  const copyExif = useCallback(async () => {
    const ok = await copyText(exifOf(idxRef.current))
    play("tick")
    if (ok) flashCopied("exif")
    else showToast("could not copy EXIF")
  }, [flashCopied, showToast])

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
        setAnnounce(`saved ${pngName(c.idx)}`)
      }, "image/png")
    }
    img.onerror = () => showToast("could not export PNG")
    img.src = c.url
  }, [showToast, setAnnounce])

  const deleteCapture = useCallback((id: number) => {
    const list = capturesRef.current
    const at = list.findIndex(c => c.id === id)
    if (at < 0) return
    const removed = list[at]!
    setCaptures(list.filter(c => c.id !== id))
    play("tick")
    showToast("frame removed", {
      hold: 6000,
      action: {
        label: "undo",
        run: () => {
          setCaptures(cur => {
            if (cur.some(c => c.id === removed.id)) return cur
            const next = [...cur]
            next.splice(Math.min(at, next.length), 0, removed)
            return next.slice(0, SHEET_MAX)
          })
          play("paper")
        },
      },
    })
  }, [showToast])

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

  const peekOfCapture = (c: Capture): PeekData => ({
    src: c.url,
    title: exifOf(c.idx),
    sub: `focus · ${ZONES[c.zone]} · ${c.time.toFixed(2)} s · ${fmtEv(c.ev)}${c.stamps.length ? ` · stamped: ${c.stamps[0]}` : ""}`,
    stamps: c.stamps,
  })
  const peekOfRecipe = (rec: Recipe): PeekData | null => {
    const cv = thumbRefs.current[rec.id]
    if (!cv || !cv.width) return null
    return { src: cv.toDataURL("image/jpeg", 0.86), title: rec.name, sub: rec.note }
  }
  /** Keyboard peek: E toggles a sticky full-frame look on whatever is focused. */
  const toggleStickyPeek = (data: PeekData | null) => {
    if (!data) return
    if (peekRef.current && peekStickyRef.current) {
      peekStickyRef.current = false
      setPeekSticky(false)
      setPeek(null)
      return
    }
    peekStickyRef.current = true
    setPeekSticky(true)
    setPeek(data)
    play("tick")
  }

  // Press and hold a print to see it full-frame; release to drop back to the sheet.
  const startPrintHold = (c: Capture) => {
    window.clearTimeout(printHoldRef.current.timer)
    printHoldRef.current.fired = false
    printHoldRef.current.timer = window.setTimeout(() => {
      printHoldRef.current.fired = true
      play("tick")
      setPeek(peekOfCapture(c))
    }, 340)
  }
  const endPrintHold = () => {
    window.clearTimeout(printHoldRef.current.timer)
    if (peekRef.current && !peekStickyRef.current) setPeek(null)
  }

  // Press and hold a recipe to preview it before committing to it.
  const startRecipeHold = (rec: Recipe) => {
    window.clearTimeout(recipeHoldRef.current.timer)
    recipeHoldRef.current.fired = false
    recipeHoldRef.current.timer = window.setTimeout(() => {
      const data = peekOfRecipe(rec)
      if (!data) return
      recipeHoldRef.current.fired = true
      play("tick")
      setPeek(data)
    }, 340)
  }
  const endRecipeHold = () => {
    window.clearTimeout(recipeHoldRef.current.timer)
    if (peekRef.current && !peekStickyRef.current) setPeek(null)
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
  // Running each step's action happens once, when the step is entered.
  useEffect(() => {
    if (tour === null) return
    const step = TOUR[tour]
    if (!step) { setTour(null); return }
    setTourPaused(false)
    step.run(tourApiRef.current!)
  }, [tour])
  // Advancing is its own timer, so pausing simply holds the current step.
  useEffect(() => {
    if (tour === null || tourPaused) return
    const step = TOUR[tour]
    if (!step) return
    const id = window.setTimeout(() => {
      setTour(t => {
        if (t === null) return null
        if (t + 1 >= TOUR.length) {
          try { localStorage.setItem("light-lab:tour", "1") } catch { /* ignore */ }
          setTourDone(true)
          play("settle")
          setAnnounce("tour complete — replay it from the cheat sheet")
          return null
        }
        return t + 1
      })
    }, step.hold)
    return () => clearTimeout(id)
  }, [tour, tourPaused])
  // Touching anything during the tour pauses it rather than ending it, so you
  // can try the very control the caption just pointed at.
  useEffect(() => {
    if (!touring) return
    const pauseDown = (e: globalThis.PointerEvent) => {
      const el = e.target as Element | null
      if (el && typeof el.closest === "function" && el.closest("[data-tour-btn], [data-tour-ui]")) return
      if (!tourPausedRef.current) setTourPaused(true)
    }
    const pauseKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase()
      if (k === "t" || k === "shift" || k === "meta" || k === "control" || k === "alt") return
      if (!tourPausedRef.current) setTourPaused(true)
    }
    window.addEventListener("pointerdown", pauseDown, true)
    window.addEventListener("keydown", pauseKey, true)
    return () => {
      window.removeEventListener("pointerdown", pauseDown, true)
      window.removeEventListener("keydown", pauseKey, true)
    }
  }, [touring])

  // Spotlight the control each tour step is talking about.
  useEffect(() => {
    if (tour === null) { setTourRect(null); return }
    const sel = TOUR[tour]?.target
    if (!sel) { setTourRect(null); return }
    let raf = 0
    const measure = () => {
      raf = 0
      const el = document.querySelector<HTMLElement>(sel)
      if (!el) { setTourRect(null); return }
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > window.innerHeight) { setTourRect(null); return }
      setTourRect({ top: r.top, left: r.left, width: r.width, height: r.height })
    }
    const queue = () => { if (!raf) raf = requestAnimationFrame(measure) }
    measure()
    window.addEventListener("resize", queue)
    window.addEventListener("scroll", queue, { passive: true })
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener("resize", queue)
      window.removeEventListener("scroll", queue)
    }
  }, [tour])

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
  const keysRef = useRef({ live: toggleLive, compare: toggleCompare, balance: balanceExposure, recipe: pickRecipe, shoot: takePhoto, peak: togglePeaking, tour: toggleTour, reset: resetAll, change, sound: toggleSound, zebra: toggleZebra, notes: toggleNotes })
  keysRef.current = { live: toggleLive, compare: toggleCompare, balance: balanceExposure, recipe: pickRecipe, shoot: takePhoto, peak: togglePeaking, tour: toggleTour, reset: resetAll, change, sound: toggleSound, zebra: toggleZebra, notes: toggleNotes }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase()
      const t = e.target as HTMLElement | null
      const isTyping = !!t && (t.tagName === "TEXTAREA" || t.isContentEditable || (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range"))
      // Undo / redo work everywhere except while typing in a real text field.
      if (e.metaKey || e.ctrlKey) {
        if (isTyping) return
        if (k === "z") {
          e.preventDefault()
          if (e.shiftKey) redoRef.current()
          else undoRef.current()
        } else if (k === "y") {
          e.preventDefault()
          redoRef.current()
        }
        return
      }
      if (k === "escape") {
        if (cleanLockRef.current) { e.preventDefault(); setCleanLock(false); return }
        if (qrRef.current) { e.preventDefault(); setQr(false) }
        else if (helpRef.current) { e.preventDefault(); setHelp(false) }
        else if (peekRef.current) {
          // Dismissing a held peek still swallows the click that follows release.
          e.preventDefault()
          peekStickyRef.current = false
          setPeekSticky(false)
          setPeek(null)
        }
        return
      }
      if (isTyping) return
      const isInput = !!t && t.tagName === "INPUT"
      if (qrRef.current) return
      if (k === "?") { e.preventDefault(); setHelp(h => !h); return }
      if (helpRef.current) return
      if (k === "v") { e.preventDefault(); if (!e.repeat) setCleanHeld(true); return }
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
      else if (k === "n") { e.preventDefault(); keysRef.current.notes() }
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
    const onUp = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "v") setCleanHeld(false)
    }
    const onBlur = () => setCleanHeld(false)
    window.addEventListener("keydown", onKey)
    window.addEventListener("keyup", onUp)
    window.addEventListener("blur", onBlur)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("keyup", onUp)
      window.removeEventListener("blur", onBlur)
    }
  }, [])

  // ----- pointer gestures on the photograph -----

  const moveSplit = (clientX: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    const x = clamp((clientX - rect.left) / rect.width, 0.04, 0.96)
    splitRef.current = x
    setSplit(x)
    presentNow()
  }

  // ----- spot metering reticle -----

  const moveSpotFrom = (clientX: number, clientY: number, settle = false) => {
    const fr = frameRef.current
    if (!fr) return
    const rect = fr.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return
    moveSpotTo((clientX - rect.left) / rect.width, (clientY - rect.top) / rect.height, settle)
  }
  const onSpotDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return
    e.stopPropagation()
    spotDragRef.current = { id: e.pointerId }
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    moveSpotFrom(e.clientX, e.clientY)
  }
  const onSpotMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (spotDragRef.current?.id !== e.pointerId) return
    e.stopPropagation()
    moveSpotFrom(e.clientX, e.clientY)
  }
  const endSpotDrag = (e: PointerEvent<HTMLButtonElement>) => {
    if (spotDragRef.current?.id !== e.pointerId) return
    e.stopPropagation()
    spotDragRef.current = null
    remeterRef.current = true
    dirtyRef.current = true
    play("tick")
  }
  const onSpotKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? 0.08 : 0.025
    let dx = 0, dy = 0
    if (e.key === "ArrowLeft") dx = -step
    else if (e.key === "ArrowRight") dx = step
    else if (e.key === "ArrowUp") dy = -step
    else if (e.key === "ArrowDown") dy = step
    else return
    e.preventDefault(); e.stopPropagation()
    moveSpotTo(spotRef.current.x + dx, spotRef.current.y + dy, true)
    play("tick")
  }
  const resetSpot = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.preventDefault(); e.stopPropagation()
    moveSpotTo(DEFAULT_SPOT.x, DEFAULT_SPOT.y, true)
    play("tick")
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest("input, select, textarea, a, .pl-exif, .pl-tourctl")) return
    const el = e.currentTarget
    if (e.pointerType !== "mouse") {
      touchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (touchesRef.current.size >= 2) {
        const [a, b] = Array.from(touchesRef.current.values())
        if (a && b) {
          pinchRef.current = {
            d0: Math.max(24, Math.hypot(b.x - a.x, b.y - a.y)),
            y0: (a.y + b.y) / 2,
            base: { ...idxRef.current },
            lastFl: 0,
            lastAp: 0,
          }
        }
        dragRef.current = null
        suppressClickRef.current = true
        setDragging(null)
        setDragAxis(null)
        return
      }
    }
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
    if (e.pointerType !== "mouse" && touchesRef.current.has(e.pointerId)) {
      touchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    }
    const pinch = pinchRef.current
    if (pinch && touchesRef.current.size >= 2) {
      const [a, b] = Array.from(touchesRef.current.values())
      if (a && b) {
        // Two fingers: spread to zoom the lens, slide ↕ to open or stop down.
        const dist = Math.max(24, Math.hypot(b.x - a.x, b.y - a.y))
        const ay = (a.y + b.y) / 2
        const dFl = Math.round(Math.log2(dist / pinch.d0) * 3.2)
        const dAp = -Math.round((ay - pinch.y0) / 34)
        const patch: Partial<Idx> = {}
        if (dFl !== pinch.lastFl) { patch.fl = pinch.base.fl + dFl; pinch.lastFl = dFl }
        if (dAp !== pinch.lastAp) { patch.ap = pinch.base.ap + dAp; pinch.lastAp = dAp }
        if (patch.fl !== undefined || patch.ap !== undefined) change(patch)
        return
      }
    }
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
    if (e.pointerType !== "mouse") {
      touchesRef.current.delete(e.pointerId)
      if (pinchRef.current) {
        if (touchesRef.current.size < 2) {
          pinchRef.current = null
          setDragging(null)
          setDragAxis(null)
        }
        window.setTimeout(() => { suppressClickRef.current = false }, 80)
        return
      }
    }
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
  const meterRead = r.ev + meterOff
  const tone = toneOf(meterRead)
  const evText = fmtEv(meterRead)
  const locksOn = IDX_KEYS.filter(k => locks[k])
  const allLocked = locksOn.length === 3
  const note = labNote(i, zone, r, clip)
  const fixApplied = !!note.fix && (
    note.fix.zone !== undefined ? zone === note.fix.zone
      : note.fix.key !== undefined && note.fix.value !== undefined && i[note.fix.key] === note.fix.value
  )
  let fixPreview = ""
  if (note.fix) {
    if (note.fix.zone !== undefined) fixPreview = `focus ${ZONES[note.fix.zone]}`
    else if (note.fix.key !== undefined && note.fix.value !== undefined) {
      const patched = { ...i, [note.fix.key]: note.fix.value }
      const dEv = evOf(patched) - evOf(i)
      const motion = note.fix.key === "sh" && SHUTTERS[i.sh] ? r.motion * (SHUTTERS[note.fix.value]! / SHUTTERS[i.sh]!) : null
      fixPreview = `${dEv === 0 ? "exposure unchanged" : `exposure ${fmtEv(dEv)}`}${motion !== null ? ` · smear ≈ ${motion.toFixed(1)} px` : note.fix.key === "ap" && note.fix.value > i.ap ? " · deeper focus" : ""}`
    }
  }
  const briefStatus = BRIEFS.map(b => b.test({ idx: i, zone, r }))
  const brief = BRIEFS[briefSel] ?? BRIEFS[0]!
  const briefReady = briefStatus[briefSel] ?? false
  const briefEarned = earned.has(brief.id)
  const earnedCount = BRIEFS.filter(b => earned.has(b.id)).length
  const clean = cleanLock || cleanHeld
  const manual = pMode === "M"
  const qrSvg = useMemo(
    () => (qr && qrUrl ? renderSVG(qrUrl, { ecc: "M", border: 2, pixelSize: 6, whiteColor: "#ffffff", blackColor: "#08090b" }) : ""),
    [qr, qrUrl],
  )
  const saveQr = useCallback(() => {
    if (!qrSvg) return
    const blob = new Blob([qrSvg], { type: "image/svg+xml;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "light-lab-frame-qr.svg"
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 4000)
    play("paper")
    setAnnounce("QR code saved")
  }, [qrSvg])

  let lockNote: string
  if (!manual) {
    const held = pMode === "A" ? `${APER_LABELS[i.ap]} held, shutter and ISO follow the meter`
      : pMode === "S" ? `${SHUTTER_SHORT[i.sh]} s held, aperture and ISO follow the meter`
      : `shutter and aperture follow the meter — turn any control to shift the pair`
    lockNote = `${PROGRAM_MODES.find(m => m.id === pMode)!.hint.split(" — ")[0]} · ${held}.${autoClamp ? ` ${autoClamp}.` : ""}`
  } else if (allLocked) lockNote = "All three are locked — nothing can move to balance exposure. Unlock one."
  else if (locksOn.length === 2) {
    const free = IDX_KEYS.find(k => !locks[k])!
    lockNote = `${LOCK_NAMES[locksOn[0]!]} + ${LOCK_NAMES[locksOn[1]!]} locked · ${LOCK_NAMES[free]} follows when you move either locked control.`
  } else if (locksOn.length === 1) lockNote = `${LOCK_NAMES[locksOn[0]!]} locked · lock one more to let the third auto-balance.`
  else lockNote = "Lock two of the three, then move either locked control: the free one compensates to hold exposure."

  const maxHist = Math.max(1, ...hist)
  const needle = clamp((meterRead + 3) / 6, 0, 1)
  const maxBlur = Math.max(r.herBlur, r.lanternBlur, r.skyBlur)
  const focusLabel = fmtM(r.focusDist)
  const deltaEv = baseReport ? r.ev - baseReport.ev : 0
  const curBlur = blurFor(r, zone)
  const refBlur = baseReport ? blurFor(baseReport, zone) : 0
  const fov50 = (2 * Math.atan(36 / (2 * 50)) * 180) / Math.PI
  const refFovRatio = Math.tan((fov50 * Math.PI) / 360) / Math.tan((r.fov * Math.PI) / 360)
  const refFovPct = clamp(refFovRatio * 100, 4, 100)
  const refFovLabel = refFovRatio > 1.04 ? `50 mm · ${refFovRatio.toFixed(1)}× wider` : refFovRatio < 0.96 ? `50 mm · ${(1 / refFovRatio).toFixed(1)}× tighter` : "50 mm reference"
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
    <div
      className="pl"
      id="top"
      data-trace={trace ? (trace.kind === "plane" ? `plane-${trace.plane}` : trace.kind) : undefined}
      data-brief={briefReady && !briefEarned ? "ready" : briefEarned ? "earned" : undefined}
    >
      <header className="pl-head">
        <div className="pl-headmain">
          <div className="pl-kicker"><i className="pl-mark" />light lab<span className="pl-kicker-sub"> · interactive photography</span>{!online && <span className="pl-offline" role="status">offline · cached</span>}</div>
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
            data-film={film}
            data-meter={meter}
            data-pmode={pMode}
            data-rain={rain ? (live ? "swell" : "on") : "off"}
            data-clean={clean ? "true" : undefined}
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
            <div ref={frameRef} className="pl-frame">
              <canvas ref={canvasRef} width={W} height={H} role="img" aria-label={`Simulated photograph: ${exifOf(i)}, focused on ${ZONES[zone]}${film !== "neutral" ? `, ${film} film look` : ""}`} />
              <canvas ref={peakRef} className="pl-peak" width={W} height={H} data-on={peaking ? "true" : "false"} aria-hidden="true" />
              <canvas ref={zebraCanvasRef} className="pl-zebra" width={W} height={H} data-on={zebra ? "true" : "false"} aria-hidden="true" />
              <canvas ref={traceCanvasRef} className="pl-trace" width={W} height={H} aria-hidden="true" />

              {!compare && trace?.kind === "fov" && (
                <div className="pl-fovref" style={{ width: `${refFovPct}%` }} aria-hidden="true">
                  <span>{refFovLabel}</span>
                </div>
              )}

              {grid && (
                <div className="pl-grid" aria-hidden="true">
                  <i /><i /><i /><i />
                </div>
              )}

              {!compare && hunt > 0 && (
                <span
                  key={hunt}
                  className="pl-hunt"
                  style={{ left: `${HOTSPOTS[zone]![1]}%`, top: `${HOTSPOTS[zone]![2]}%` }}
                  aria-hidden="true"
                />
              )}

              {!compare && (
                <div className="pl-hotspots">
                  {HOTSPOTS.map(([name, left, top], zi) => (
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

              {meter === "spot" && !compare && (
                <button
                  type="button"
                  className="pl-spot"
                  style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%` }}
                  aria-label={`Spot meter at ${Math.round(spot.x * 100)} percent across, ${Math.round(spot.y * 100)} percent down: ${fmtEv(meterOff)} against the frame. Drag, or use arrow keys, to move it; double-click recentres.`}
                  title="Drag the spot to meter any part of the frame · double-click recentres"
                  onPointerDown={onSpotDown}
                  onPointerMove={onSpotMove}
                  onPointerUp={endSpotDrag}
                  onPointerCancel={endSpotDrag}
                  onLostPointerCapture={endSpotDrag}
                  onDoubleClick={resetSpot}
                  onKeyDown={onSpotKey}
                >
                  <i aria-hidden="true" />
                  <em className="pl-spotswatch" style={{ background: spotColor }} aria-hidden="true" />
                  <b aria-hidden="true">{fmtEv(meterOff)}</b>
                </button>
              )}

              {meter === "center" && meterPulse > 0 && <div key={meterPulse} className="pl-meterfall" aria-hidden="true" />}

              <div className="pl-chip pl-focuschip">
                <i className="pl-livedot" aria-hidden="true" />
                <span>{live ? "live · " : ""}<span className="pl-cword">focus · </span>{ZONES[zone]}<span className="pl-fdist"> · {focusLabel}</span></span>
              </div>
              <button
                type="button"
                className="pl-chip pl-exif"
                data-copied={copied === "exif" ? "true" : undefined}
                onClick={copyExif}
                title="Click to copy the EXIF"
                aria-label={`Copy EXIF: ${exifOf(i)}`}
              >
                <span>{copied === "exif" ? "✓ copied" : exifOf(i)}</span>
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

              <div className="pl-msgstack">
                {limitMsg && !clean && <div className="pl-limit" role="status">{limitMsg}</div>}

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
                    <span className="pl-hint-mouse">drag ↔ zoom · ↕ aperture · ⇧ shutter · ⌥ ISO · {MOD} scroll zoom</span>
                    <span className="pl-hint-touch">drag ↔ zoom · tap a focus point</span>
                  </div>
                )}
              </div>

              {tour !== null && TOUR[tour] && (
                <div className="pl-tourcap" key={tour} data-paused={tourPaused ? "true" : undefined} style={{ "--hold": `${TOUR[tour]!.hold}ms` } as CSSProperties}>
                  <div className="pl-tourcap-top">
                    <span>guided tour · {tour + 1}/{TOUR.length}{tourPaused ? " · paused" : ""}</span>
                    <span>click the photo to pause</span>
                  </div>
                  <p>{TOUR[tour]!.say}</p>
                  <div className="pl-tourctl" data-tour-ui="">
                    <div className="pl-tourdots" role="group" aria-label="Tour steps">
                      {TOUR.map((_, ti) => (
                        <button
                          key={ti}
                          type="button"
                          className="pl-tourdot"
                          data-on={ti === tour ? "true" : undefined}
                          data-done={ti < tour ? "true" : undefined}
                          aria-label={`Step ${ti + 1} of ${TOUR.length}`}
                          aria-current={ti === tour ? "step" : undefined}
                          onClick={() => setTour(ti)}
                        />
                      ))}
                    </div>
                    <div className="pl-tourbtns">
                      <button type="button" className="pl-tourbtn" onClick={() => setTourPaused(p => !p)} aria-pressed={tourPaused} title={tourPaused ? "Resume tour" : "Pause tour"}>
                        {tourPaused ? "resume" : "pause"}
                      </button>
                      <button
                        type="button"
                        className="pl-tourbtn"
                        onClick={() => {
                          if (tour + 1 >= TOUR.length) {
                            try { localStorage.setItem("light-lab:tour", "1") } catch { /* ignore */ }
                            setTourDone(true)
                            play("settle")
                            setTour(null)
                          } else setTour(tour + 1)
                        }}
                      >
                        {tour + 1 >= TOUR.length ? "finish" : "next"}
                      </button>
                    </div>
                  </div>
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
            <button type="button" className="pl-tbtn" aria-pressed={notes} onClick={toggleNotes} aria-keyshortcuts="N" title="Lab notes — a live read on the frame (N)">
              <NoteIcon />notes
            </button>
            <button type="button" className="pl-tbtn" data-tour-btn="" data-done={tourDone ? "true" : undefined} aria-pressed={tour !== null} onClick={toggleTour} aria-keyshortcuts="T" title="Guided tour (T) — touch anything to pause, controls to step">
              <TourIcon on={tour !== null} />{tour !== null ? "stop tour" : "tour"}
            </button>
            <button type="button" className="pl-tbtn" onClick={resetAll} aria-keyshortcuts="R" title="Back to the starting frame (R)">
              <ResetIcon />reset
            </button>
            <button type="button" className="pl-tbtn" data-copied={copied === "share" ? "true" : undefined} onClick={shareState} aria-label="Share — copy a link to this frame" title="Copy a link to this exact frame — settings, focus and moment">
              <ShareIcon />{copied === "share" ? "✓ copied" : "share"}
            </button>
            <span className="pl-tools-end">
              <button type="button" className="pl-tbtn" onClick={openQr} aria-label="Show QR code for this frame's link" title="QR code for this exact frame — scan it with a phone">
                <QrIcon />qr
              </button>
              <button type="button" className="pl-tbtn pl-tbtn-icon" aria-pressed={cleanLock} data-on={cleanLock ? "true" : "false"} onClick={() => setCleanLock(v => !v)} title="Clean frame — hide every overlay (hold V · click to lock · Esc exits)" aria-label="Clean frame — hide every overlay">
                <EyeIcon closed={cleanLock} />
              </button>
              {installEvt && (
                <button type="button" className="pl-tbtn pl-install" onClick={installApp} title="Install Light Lab as an app">
                  install
                </button>
              )}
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
            </span>
          </div>

          <section
            ref={briefsRef}
            className="pl-briefs"
            data-ready={briefReady && !briefEarned ? "true" : undefined}
            data-earned={briefEarned ? "true" : undefined}
            data-pulse={briefPulse}
            aria-label="Photo briefs"
          >
            <div className="pl-briefs-head">
              <span className="pl-lab">photo briefs <b>{earnedCount}/{BRIEFS.length}</b></span>
              <div className="pl-briefdots" role="group" aria-label="Choose a brief">
                {BRIEFS.map((b, bi) => (
                  <button
                    key={b.id}
                    type="button"
                    className="pl-briefdot"
                    data-done={earned.has(b.id) ? "true" : undefined}
                    aria-pressed={briefSel === bi}
                    aria-label={`Brief ${bi + 1}: ${b.title}${earned.has(b.id) ? " · earned" : ""}`}
                    title={`${b.title}${earned.has(b.id) ? " · earned" : ""}`}
                    onClick={() => { setBriefSel(bi); play("tick", true) }}
                  >
                    {earned.has(b.id) ? <CheckIcon size={9} /> : bi + 1}
                  </button>
                ))}
                {earnedCount > 0 && <button type="button" className="pl-briefreset" onClick={resetBriefs} title="Clear earned briefs">reset</button>}
              </div>
            </div>
            <div className="pl-briefcard" key={`${brief.id}-${briefEarned ? "earned" : "open"}`}>
              <div className="pl-briefcopy">
                <strong>{brief.title}{briefEarned && <span className="pl-brieftick"><CheckIcon size={10} /> earned</span>}</strong>
                <p>{brief.brief}</p>
                <span className="pl-briefhint">{brief.hint}</span>
              </div>
              <div className="pl-briefact">
                {briefReady && !briefEarned && (
                  <button type="button" className="pl-briefshoot" onClick={takePhoto} title="Take the frame that earns this brief (Space)">
                    <i aria-hidden="true" />shutter it
                  </button>
                )}
                {briefEarned && (
                  <button
                    type="button"
                    className="pl-briefnext"
                    onClick={() => {
                      let next = (briefSel + 1) % BRIEFS.length
                      for (let i = 1; i <= BRIEFS.length; i++) {
                        const cand = (briefSel + i) % BRIEFS.length
                        if (!earnedRef.current.has(BRIEFS[cand]!.id)) { next = cand; break }
                      }
                      setBriefSel(next)
                      play("tick", true)
                    }}
                  >
                    next brief →
                  </button>
                )}
                {!briefReady && !briefEarned && (
                  <span className="pl-briefwait">match the hint, then press the shutter</span>
                )}
              </div>
            </div>
          </section>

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
              data-meter={meter}
              data-preview={meterPreview && meterPreview.mode !== meter ? "true" : undefined}
              data-offset={meterOff.toFixed(2)}
              onClick={balanceExposure}
              title="Click to balance exposure to the meter"
              aria-label={`Exposure meter: ${evText}, ${TONE_WORD[tone]}${meter === "eval" ? "" : `, ${meter} metering`}. Click to balance exposure.`}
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
                {meter !== "eval" && (
                  <span
                    className="pl-ghostneedle"
                    style={{ left: `${clamp((r.ev + 3) / 6, 0, 1) * 100}%` }}
                    title="evaluative reading"
                    aria-hidden="true"
                  />
                )}
                {meterPreview && meterPreview.mode !== meter && (
                  <span
                    className="pl-previewneedle"
                    style={{ left: `${clamp((meterPreview.read + 3) / 6, 0, 1) * 100}%` }}
                    aria-hidden="true"
                  />
                )}
                <span className="pl-needle" style={{ left: `${needle * 100}%` }} />
              </div>
              <div className="pl-mfoot"><span>dark</span><span>{follow ? `${LOCK_NAMES[follow]} compensating` : pMode !== "M" ? "auto exposure · click to re-solve" : "click meter to balance"}</span><span>bright</span></div>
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
                onPointerLeave={() => setTrace(t => (t && t.kind === "hist" ? null : t))}
                aria-label={`Brightness histogram of the current frame${clip > 0.05 ? `, ${clip.toFixed(1)} percent clipped` : ""}. Click to ${zebra ? "hide" : "show"} zebra stripes. Hover a bar to isolate those tones on the photo.`}
              >
                {hist.map((v, bi) => (
                  <i
                    key={bi}
                    style={{ height: `${Math.max(3, (v / maxHist) * 100)}%` }}
                    onPointerEnter={() => setTrace({ kind: "hist", bin: bi })}
                  />
                ))}
              </button>
              <div className="pl-hfoot"><span>shadows</span><span>{zebra ? "zebra on" : "highlights"}</span></div>
            </div>
          </div>

          <div className="pl-metering" data-mode={meter}>
            <span className="pl-lab">metering</span>
            <div className="pl-modes" role="group" aria-label="Metering mode">
              {METER_MODES.map(m => (
                <button
                  key={m.id}
                  type="button"
                  className="pl-mode"
                  aria-pressed={meter === m.id}
                  onClick={() => chooseMeter(m.id)}
                  onPointerEnter={() => setHoverMeter(m.id)}
                  onPointerLeave={() => setHoverMeter(h => (h === m.id ? null : h))}
                  onFocus={() => setHoverMeter(m.id)}
                  onBlur={() => setHoverMeter(h => (h === m.id ? null : h))}
                  title={m.hint}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <span className="pl-mread" data-preview={hoverMeter && hoverMeter !== meter ? "true" : undefined}>
              {hoverMeter && hoverMeter !== meter
                ? `preview · ${hoverMeter} ${meterPreview ? fmtEv(meterPreview.read) : "…"}`
                : meter === "eval" ? "whole frame" : `${meter} reads ${fmtEv(meterOff)}`}
            </span>
          </div>

          {notes && (
            <p key={note.text} className="pl-note" data-tone={note.tone} data-applied={fixApplied || (!note.fix && !!fixDone) ? "true" : undefined} role="status">
              <span className="pl-lab">lab note</span>
              <span className="pl-notetext">{note.text}</span>
              {note.fix && (
                <button
                  type="button"
                  className="pl-notefix"
                  data-previewing={hoverFix ? "true" : undefined}
                  data-applied={fixApplied || fixDone === note.fix.label ? "true" : undefined}
                  onClick={() => applyFix(note.fix!)}
                  onPointerEnter={() => setHoverFix(true)}
                  onPointerLeave={() => setHoverFix(false)}
                  onFocus={() => setHoverFix(true)}
                  onBlur={() => setHoverFix(false)}
                  aria-label={`${note.fix.label}${fixPreview ? ` — preview: ${fixPreview}` : ""}`}
                  title={fixPreview ? `Preview: ${fixPreview}` : note.fix.label}
                >
                  {fixApplied || fixDone === note.fix.label ? <CheckIcon size={10} /> : <span aria-hidden="true">fix →</span>}
                  {note.fix.label}
                </button>
              )}
              {!note.fix && fixDone && (
                <span className="pl-notefix" data-applied="true">
                  <CheckIcon size={10} />
                  {fixDone}
                </span>
              )}
              {note.fix && hoverFix && fixPreview && <span className="pl-notefix-preview" aria-hidden="true">{fixPreview}</span>}
            </p>
          )}

          <div className="pl-reads">
            <div
              className="pl-read"
              data-read="fov"
              onPointerEnter={() => setTrace({ kind: "fov" })}
              onPointerLeave={() => setTrace(t => (t && t.kind === "fov" ? null : t))}
              title="Hover to trace what this lens sees"
            >
              <span className="pl-lab">field of view</span>
              <b>{r.fov.toFixed(1)}°</b>
              <small>{FOCALS[i.fl]} mm lens on a 36×24 mm sensor</small>
            </div>
            <div
              className="pl-read"
              data-read="dof"
              onPointerEnter={() => setTrace({ kind: "dof" })}
              onPointerLeave={() => setTrace(t => (t && t.kind === "dof" ? null : t))}
              title="Hover to trace the in-focus band"
            >
              <span className="pl-lab">depth of field</span>
              <b>{r.dofSpan >= 999 ? "∞" : `${r.dofSpan.toFixed(1)} m`}</b>
              <small>crisp from {fmtM(r.dofNear)} to {fmtM(r.dofFar)}</small>
            </div>
            <div
              className="pl-read"
              data-read="blur"
              onPointerEnter={() => setTrace({ kind: "blur" })}
              onPointerLeave={() => setTrace(t => (t && t.kind === "blur" ? null : t))}
              title="Hover to trace the blur discs"
            >
              <span className="pl-lab">max blur disc</span>
              <b>{fmtPx(maxBlur)}</b>
              <small>her {r.herBlur.toFixed(1)} · lanterns {r.lanternBlur.toFixed(1)} · skyline {r.skyBlur.toFixed(1)}</small>
            </div>
            <div
              className="pl-read"
              data-read="motion"
              onPointerEnter={() => setTrace({ kind: "motion" })}
              onPointerLeave={() => setTrace(t => (t && t.kind === "motion" ? null : t))}
              title="Hover to trace her stride"
            >
              <span className="pl-lab">motion smear</span>
              <b>{fmtPx(r.motion)}</b>
              <small>1.25 m/s stride at {SHUTTER_LABELS[i.sh]}</small>
            </div>
          </div>

          <DepthStrip
            r={r}
            zone={zone}
            onZone={focusZone}
            onHover={z => setTrace(t => {
              if (z === null) return t && t.kind === "plane" ? null : t
              return { kind: "plane", plane: z }
            })}
          />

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
                    onKeyDown={e => {
                      if (e.key.toLowerCase() === "e") {
                        e.preventDefault()
                        e.stopPropagation()
                        toggleStickyPeek(peekOfCapture(c))
                      }
                    }}
                    onContextMenu={e => e.preventDefault()}
                    title={`${c.exif} · focus ${ZONES[c.zone]}${c.time ? ` · ${c.time.toFixed(2)} s` : ""} · ${fmtEv(c.ev)}${c.film !== "neutral" ? ` · ${c.film}` : ""}${c.stamps.length ? ` · stamped: ${c.stamps[0]}` : ""} · hold or E to peek`}
                    aria-label={`Restore ${c.exif}, focus ${ZONES[c.zone]}, ${c.time.toFixed(2)} seconds. Hold or press E to peek full frame.`}
                  >
                    <img src={c.url} alt="" draggable={false} />
                    {c.stamps.length > 0 && <span className="pl-shot-stamp" aria-hidden="true">{c.stamps[0]}</span>}
                    <span className="pl-shot-meta">
                      <b>{FOCALS[c.idx.fl]}mm · {APER_LABELS[c.idx.ap]}</b>
                      <i>{SHUTTER_SHORT[c.idx.sh]} s · ISO&nbsp;{ISOS[c.idx.iso]}</i>
                      <em>focus · {ZONES[c.zone]}{c.film !== "neutral" ? ` · ${c.film}` : ""}</em>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="pl-shot-share"
                    data-copied={copied === "print" ? "true" : undefined}
                    onClick={() => shareCapture(c)}
                    title={copied === "print" ? "Link copied" : "Share this print"}
                    aria-label={`Share ${c.exif}`}
                  >
                    {copied === "print" ? <CheckIcon size={11} /> : <ShareIcon />}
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
                    data-rec-id={rec.id}
                    aria-pressed={active}
                    aria-keyshortcuts={String(ri + 1)}
                    onClick={() => pickRecipe(rec)}
                    onPointerDown={e => { if (e.pointerType === "mouse" && e.button !== 0) return; startRecipeHold(rec) }}
                    onPointerUp={endRecipeHold}
                    onPointerCancel={endRecipeHold}
                    onPointerLeave={endRecipeHold}
                    onKeyDown={e => {
                      if (e.key.toLowerCase() === "e") {
                        e.preventDefault()
                        e.stopPropagation()
                        toggleStickyPeek(peekOfRecipe(rec))
                      }
                    }}
                    onContextMenu={e => e.preventDefault()}
                    title={`${rec.note} · hold or press E to preview`}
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
              onDeny={bumpLimit}
            />

            <div className="pl-trihead">
              <div className="pl-trihead-l">
                <span className="pl-lab">exposure triangle</span>
                <div className="pl-pmodes" role="group" aria-label="Exposure mode">
                  {PROGRAM_MODES.map(m => (
                    <button
                      key={m.id}
                      type="button"
                      className="pl-pmode"
                      aria-pressed={pMode === m.id}
                      aria-label={`${m.label} mode`}
                      title={m.hint}
                      onClick={() => setProgram(m.id)}
                    >
                      {m.id}
                    </button>
                  ))}
                </div>
              </div>
              <div className="pl-irisbox" title="Nine-blade aperture iris — watch it close as the f-number rises">
                <Iris fstop={s.fstop} />
                <div className="pl-irisval"><b>{APER_LABELS[i.ap]}</b><span>iris opening</span></div>
              </div>
            </div>

            <div className="pl-exposure" ref={exposureRef} data-shake={shake ? (shake % 2 ? "a" : "b") : undefined} data-linked={manual && locksOn.length === 2 ? "true" : undefined} data-mode={pMode}>
              {manual && linkBox && locksOn.length === 2 && (
                <span className="pl-linkline" style={{ top: linkBox.top, height: linkBox.height }} aria-hidden="true" />
              )}
              <ControlRow
                label="aperture / f-stop" name="aperture" value={APER_LABELS[i.ap]!}
                index={i.ap} count={APERS.length} lo="f/1.4" hi="f/22" def={DEFAULT_IDX.ap}
                onChange={v => change({ ap: v })}
                lock={manual ? { on: locks.ap, toggle: () => toggleLock("ap") } : undefined}
                follow={follow === "ap"}
                auto={autoKeys.includes("ap")}
                heldAuto={pMode === "S"}
                onDeny={bumpLimit}
                notch
              />
              <ControlRow
                label="shutter" name="shutter" value={SHUTTER_LABELS[i.sh]!}
                index={i.sh} count={SHUTTERS.length} lo="1/2000 s" hi="1 s" def={DEFAULT_IDX.sh}
                onChange={v => change({ sh: v })}
                lock={manual ? { on: locks.sh, toggle: () => toggleLock("sh") } : undefined}
                follow={follow === "sh"}
                auto={autoKeys.includes("sh")}
                heldAuto={pMode === "A"}
                onDeny={bumpLimit}
              />
              <ControlRow
                label="ISO" name="ISO" value={`ISO ${ISOS[i.iso]}`}
                index={i.iso} count={ISOS.length} lo="100" hi="25600" def={DEFAULT_IDX.iso}
                onChange={v => change({ iso: v })}
                lock={manual ? { on: locks.iso, toggle: () => toggleLock("iso") } : undefined}
                follow={follow === "iso"}
                auto={autoKeys.includes("iso")}
                onDeny={bumpLimit}
              />
            </div>

            <p className="pl-trinote" data-on={manual && locksOn.length === 2 ? "true" : undefined} data-auto={!manual ? "true" : undefined} data-clamp={autoClamp ? "true" : undefined}>{lockNote}</p>
            <button
              type="button"
              className="pl-balance"
              onClick={balanceExposure}
              disabled={allLocked}
              aria-keyshortcuts="B"
              title={manual ? "Solve the open exposure controls for 0 EV" : "Re-solve the auto exposure toward the meter"}
            >
              <span>{manual ? "balance exposure" : "re-solve exposure"}</span>
              <span className="pl-balance-end">{allLocked ? "unlock one" : "→ 0 EV"} <kbd>B</kbd></span>
            </button>
          </section>

          <section className="pl-psec">
            <div className="pl-sechead">
              <span className="pl-lab">film look</span>
              <span className="pl-sub">{FILM_LOOKS.find(l => l.id === film)!.hint}</span>
            </div>
            <div className="pl-looks" role="group" aria-label="Film look">
              {FILM_LOOKS.map(l => (
                <button
                  key={l.id}
                  type="button"
                  className="pl-look"
                  aria-pressed={film === l.id}
                  title={l.hint}
                  onClick={() => chooseFilm(l.id)}
                >
                  <i className="pl-lookswatch" data-look={l.id} aria-hidden="true" />
                  {l.label}
                </button>
              ))}
            </div>
          </section>

        </aside>
      </div>

      {tour !== null && tourRect && (
        <div
          className="pl-spotlight"
          style={{ top: `${tourRect.top}px`, left: `${tourRect.left}px`, width: `${tourRect.width}px`, height: `${tourRect.height}px` }}
          aria-hidden="true"
        />
      )}

      {help && (
        <Modal onClose={() => setHelp(false)} label="Gestures and shortcuts">
          <div className="pl-sheethead">
            <span className="pl-kicker"><i className="pl-mark" />cheat sheet</span>
            <button ref={closeBtnRef} type="button" className="pl-x" data-autofocus onClick={() => setHelp(false)} aria-label="Close cheat sheet">×</button>
          </div>
          <div className="pl-sheetgrid">
            <div className="pl-sheetcol">
              <h4>on the photograph</h4>
              <dl>
                <dt>drag ↔</dt><dd>zoom focal length</dd>
                <dt>drag ↕</dt><dd>aperture</dd>
                <dt>⇧ + drag ↕</dt><dd>shutter</dd>
                <dt>{ALT} + drag ↕</dt><dd>ISO</dd>
                <dt>two fingers</dt><dd>pinch to zoom focal · slide ↕ for aperture</dd>
                <dt>{MOD} + scroll</dt><dd>zoom focal (or pinch) · ⇧ shutter · {ALT} ISO</dd>
                <dt>double-click</dt><dd>balance exposure</dd>
                <dt>click a ring</dt><dd>focus her · lanterns · skyline</dd>
                <dt>focus strip</dt><dd>click or drag along it to rack focus</dd>
                <dt>inside compare</dt><dd>drag the split · double-click recentres · ←/→ nudges</dd>
                <dt>spot meter</dt><dd>drag the reticle · double-click recentres · arrows nudge</dd>
                <dt>hold the frame</dt><dd><kbd>V</kbd> hides every overlay; the eye button locks it, <kbd>Esc</kbd> exits</dd>
              </dl>
            </div>
            <div className="pl-sheetcol">
              <h4>on the keyboard</h4>
              <dl>
                {KEY_ROWS.flatMap((row, ri) => [
                  <dt key={`k${ri}`}>{row.keys.map((k, ki) => <kbd key={ki}>{k}</kbd>)}</dt>,
                  <dd key={`d${ri}`}>{row.label}</dd>,
                ])}
              </dl>
            </div>
            <div className="pl-sheetcol">
              <h4>on the toolbars</h4>
              <dl>
                <dt>exposure modes</dt><dd><b>M</b> manual · <b>P</b> program shifts the pair around the control you turn · <b>A</b> holds f-stop · <b>S</b> holds shutter. ISO stays yours in every mode — the camera only rescues at the ends.</dd>
                <dt>metering</dt><dd>eval · center · spot. Hover a mode to preview its reading; the ghost tick shows eval while in center or spot. Click the meter to balance.</dd>
                <dt>photo briefs</dt><dd>six live challenges · match the hint, then press the shutter to earn and stamp the print · click a dot to switch</dd>
                <dt>lab notes</dt><dd>quiet critique of the current frame · click a suggested fix to apply it · <kbd>N</kbd> toggles</dd>
                <dt>sliders</dt><dd>ghost notch marks the default · double-click resets · wheel over a focused slider nudges one stop</dd>
                <dt>lock two</dt><dd>the third compensates; all three cannot lock</dd>
                <dt>film looks</dt><dd>neutral · mono · tungsten · faded — applied live to the frame</dd>
                <dt>recipes</dt><dd>hold a card or press <kbd>E</kbd> on it to preview before loading</dd>
                <dt>contact sheet</dt><dd>click restores its settings and moment · hold or <kbd>E</kbd> peeks full frame · ↓ saves PNG · ✕ removes · undo with {MOD} <kbd>Z</kbd></dd>
                <dt>share &amp; QR</dt><dd>share copies a link · QR shows a scannable code to copy or save · {MOD} <kbd>Z</kbd> / ⇧{MOD} <kbd>Z</kbd> undo / redo</dd>
                <dt>tour</dt><dd>click any step dot · pause to try the control under the spotlight · replay it below</dd>
                <dt>install</dt><dd>an install button appears when your browser offers one · the lab keeps working offline</dd>
              </dl>
            </div>
          </div>
          <div className="pl-sheetfoot">
            <div className="pl-sheetcontrols">
              <label className="pl-vol">
                <span>sound</span>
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
              <label className="pl-vol">
                <span>rain</span>
                <button type="button" className="pl-sheettoggle" aria-pressed={rain} onClick={toggleRain} title="Blue-hour rain bed (works when sound is on)">
                  {rain ? "on" : "off"}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={rainVol}
                  onChange={e => changeRainVol(Number(e.target.value))}
                  onPointerUp={() => play("tick")}
                  aria-label="Rain volume"
                  style={{ "--p": `${rainVol * 100}%` } as CSSProperties}
                />
                <output>{Math.round(rainVol * 100)}%</output>
              </label>
            </div>
            <div className="pl-sheetfoot-actions">
              <button type="button" className="pl-sheetbtn" data-tour-btn="" onClick={() => { setHelp(false); setTour(0); setTourPaused(false) }}>
                <TourIcon on />replay tour
              </button>
              <span className="pl-sheetfoot-note">{sound ? "sound on · M mutes" : "sound off · M unmutes"}</span>
            </div>
          </div>
        </Modal>
      )}

      {qr && (
        <Modal onClose={() => setQr(false)} label="Share this frame" className="pl-qr">
          <div className="pl-sheethead">
            <span className="pl-kicker"><i className="pl-mark" />scan to open this frame</span>
            <button ref={qrCloseRef} type="button" className="pl-x" data-autofocus onClick={() => setQr(false)} aria-label="Close QR code">×</button>
          </div>
          <div className="pl-qrbody">
            <div className="pl-qrcode" dangerouslySetInnerHTML={{ __html: qrSvg }} />
            <div className="pl-qrside">
              <p className="pl-qrnote">Point a phone camera at the code to reopen this exact lens, focus and moment.</p>
              <code className="pl-qrurl" tabIndex={0}>{qrUrl}</code>
              <div className="pl-qractions">
                <button type="button" className="pl-qrbtn" onClick={copyShareLink}>
                  {copied === "qr" ? <><CheckIcon /> copied</> : "copy link"}
                </button>
                {nativeShare && <button type="button" className="pl-qrbtn" onClick={shareLinkNative}>share…</button>}
                <button type="button" className="pl-qrbtn" onClick={saveQr}>save QR</button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {peek && (
        <div className="pl-peek" data-sticky={peekSticky ? "true" : undefined} aria-hidden="true">
          <figure className="pl-peekcard">
            <img src={peek.src} alt="" draggable={false} />
            <figcaption>
              <b>{peek.title}</b>
              <span>{peek.sub}</span>
              {peekSticky && <em className="pl-peekhint">E or Esc closes</em>}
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
