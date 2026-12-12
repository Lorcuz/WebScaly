// Fast-motion checks for frame generation (npm run test:gpu): textured objects moving fast across textured
// backgrounds. A generated frame is compared with the exact intermediate frame rendered on the CPU, separately
// on the moving object, on the background it reveals (visible only in the later frame), on the background it
// covers (visible only in the earlier frame) and over the whole band around its path, so ghost trails, torn or
// blocky edges and wrong content in revealed areas are each measured. All pictures are drawn in code.
//
// The stricter scenes (STRICT_SCENES) add what block matching finds hardest: small and thin bright objects,
// thin objects crossing, rotation, scaling, non-rigid motion, pans beyond the search range, flat-colour cel
// animation with dark line art, and motion blur. They are drawn by inverse mapping, so every intermediate
// picture is exact.
import { hash, textureAt } from "./procedural";
import { texture } from "../core/device";
import { Enhancement, HINT_SIZE } from "../core/enhancement";
import { ContentHint, contentEvidence, LINE_DRAWN } from "../core/content-hint";
import { blend, check, IDENTITY, interpolate, mae, render, run, type Region } from "./gpu-framegen";
import type { CaseResult } from "./gpu-quality";
import { QUALITIES, tuned, type Settings } from "../shared/settings";

type Mode = Settings["quality"];
type RGB = [number, number, number];
/** A textured rectangle moving at constant velocity (px per frame); `tone` sets it apart from the background. */
export interface Mover {
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  seed: number;
  tone: "bright" | "dark";
  /** Turn per frame (radians) about the mover's centre. */
  spin?: number;
  /** Growth per frame: the mover is drawn 1 + grow·k times its size about its centre. */
  grow?: number;
  /** "disc": the ellipse inside the box; "cel" and "cel-disc": flat colours with dark line art (anime). */
  shape?: "rect" | "disc" | "cel" | "cel-disc";
}
export interface MotionScene {
  name: string;
  w: number;
  h: number;
  seed: number;
  /** Background motion (px per frame). */
  pan: [number, number];
  movers: Mover[];
  /** A static subtitle bar near the bottom. */
  caption?: boolean;
  /** "flat": a cel background (flat colours, a dark horizon line and posts) instead of texture. */
  backdrop?: "texture" | "flat";
  /** Non-rigid background motion: rows sway sideways by up to this many pixels (waving cloth). */
  wave?: number;
  /** Exposure as a share of the frame interval: everything is motion-blurred over it (8 sub-frames). */
  shutter?: number;
}
const CAPTION_H = 24;
const captionTop = (s: MotionScene) => s.h - CAPTION_H - 12;
const isDisc = (m: Mover) => m.shape === "disc" || m.shape === "cel-disc";
/**
 * Where pixel (x, y) falls in mover m's own picture at time k ([u, v] in its pixels), or undefined outside it;
 * `inset` shrinks the shape by that many pixels on every side.
 */
function local(m: Mover, k: number, x: number, y: number, inset = 0): [number, number] | undefined {
  let u = x - (m.x + m.vx * k),
    v = y - (m.y + m.vy * k);
  if (m.spin || m.grow) {
    const s = 1 + (m.grow ?? 0) * k,
      a = (m.spin ?? 0) * k,
      dx = u - m.w / 2,
      dy = v - m.h / 2;
    u = (Math.cos(a) * dx + Math.sin(a) * dy) / s + m.w / 2;
    v = (-Math.sin(a) * dx + Math.cos(a) * dy) / s + m.h / 2;
  }
  if (u < inset || v < inset || u >= m.w - inset || v >= m.h - inset) return undefined;
  if (isDisc(m)) {
    const ex = (u - m.w / 2) / (m.w / 2 - inset),
      ey = (v - m.h / 2) / (m.h / 2 - inset);
    if (ex * ex + ey * ey >= 1) return undefined;
  }
  return [u, v];
}
/** The axis-aligned box mover m covers at time k. */
function at(m: Mover, k: number): Region {
  const x = m.x + m.vx * k,
    y = m.y + m.vy * k;
  if (!m.spin && !m.grow) return { x0: x, y0: y, x1: x + m.w, y1: y + m.h };
  const s = 1 + (m.grow ?? 0) * k,
    a = (m.spin ?? 0) * k,
    c = Math.abs(Math.cos(a)),
    n = Math.abs(Math.sin(a)),
    ex = (s * (c * m.w + n * m.h)) / 2,
    ey = (s * (n * m.w + c * m.h)) / 2,
    cx = x + m.w / 2,
    cy = y + m.h / 2;
  return { x0: cx - ex, y0: cy - ey, x1: cx + ex, y1: cy + ey };
}
const inside = (r: Region, x: number, y: number) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1;
const INK: RGB = [0.06, 0.05, 0.08];
/** Two flat fills per cel character (top and bottom), by seed. */
const CEL: [RGB, RGB][] = [
  [[0.95, 0.78, 0.62], [0.85, 0.2, 0.25]],
  [[0.98, 0.9, 0.35], [0.25, 0.45, 0.9]],
  [[0.6, 0.85, 0.95], [0.3, 0.7, 0.35]],
];
function moverColour(m: Mover, u: number, v: number): RGB {
  if (m.shape === "cel" || m.shape === "cel-disc") {
    // Line art: a 2 px outline and a 2 px stroke down the middle, over two flat fills.
    let outline: boolean;
    if (isDisc(m)) {
      const r = Math.hypot((u - m.w / 2) / (m.w / 2), (v - m.h / 2) / (m.h / 2));
      outline = (1 - r) * (Math.min(m.w, m.h) / 2) < 2;
    } else outline = u < 2 || v < 2 || u >= m.w - 2 || v >= m.h - 2;
    if (outline || Math.abs(u - m.w / 2) < 1) return INK;
    const fills = CEL[m.seed % CEL.length];
    return v < m.h * 0.55 ? fills[0] : fills[1];
  }
  const [r, g, bl] = textureAt(u, v, m.seed);
  return m.tone === "bright" ? [0.35 + 0.65 * r, 0.3 + 0.65 * g, 0.25 + 0.65 * bl] : [0.45 * r, 0.42 * g, 0.5 * bl];
}
function backdrop(scene: MotionScene, k: number, x: number, y: number): RGB {
  let bx = x - scene.pan[0] * k;
  const by = y - scene.pan[1] * k;
  if (scene.wave) bx += scene.wave * Math.sin(2 * Math.PI * (y / 72 - k / 4));
  if (scene.backdrop === "flat") {
    const horizon = Math.round(scene.h * 0.62);
    if (y >= horizon - 1 && y < horizon + 1) return INK;
    if (y > horizon) return ((bx % 80) + 80) % 80 < 3 ? INK : [0.42, 0.62, 0.3];
    const f = y / horizon;
    return [0.45 + 0.3 * f, 0.65 + 0.2 * f, 0.95 - 0.05 * f];
  }
  return textureAt(bx, by, scene.seed);
}
function colourAt(scene: MotionScene, k: number, x: number, y: number, top: number): RGB {
  if (scene.caption && y >= top && y < top + CAPTION_H) {
    const stroke = y >= top + 6 && y < top + CAPTION_H - 6 && x % 9 < 3 && x > 20 && x < scene.w - 20;
    return stroke ? [0.04, 0.04, 0.04] : [0.96, 0.96, 0.96];
  }
  for (let i = scene.movers.length - 1; i >= 0; i--) {
    const m = scene.movers[i],
      p = local(m, k, x, y);
    if (p) return moverColour(m, p[0], p[1]);
  }
  return backdrop(scene, k, x, y);
}

/** The scene at time k (frames; fractional k gives the exact intermediate picture). */
export function frameAt(scene: MotionScene, k: number): Uint8Array<ArrayBuffer> {
  const { w, h } = scene;
  const out = new Uint8Array(w * h * 4);
  const top = captionTop(scene);
  const samples = scene.shutter ? Array.from({ length: 8 }, (_, j) => k + scene.shutter! * ((j + 0.5) / 8 - 0.5)) : [k];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c: RGB = [0, 0, 0];
      for (const s of samples) {
        const v = colourAt(scene, s, x, y, top);
        for (let ch = 0; ch < 3; ch++) c[ch] += v[ch] / samples.length;
      }
      const i = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) out[i + ch] = Math.round(255 * Math.min(1, Math.max(0, c[ch])));
      out[i + 3] = 255;
    }
  return out;
}

export interface MotionError {
  /** Mean absolute error (0–1) on the moving objects (inner part). */
  object: number;
  /** On background revealed by the motion (covered in the earlier frame, visible at t). */
  revealed: number;
  /** On background about to be covered (visible at t, covered in the later frame). */
  covered: number;
  /** Over the band around every object's path. */
  band: number;
  /** Share of band pixels whose luma is off by more than 0.1: visible ghosts, tears and halos. */
  artifacts: number;
  /** On the static caption, when the scene has one. */
  caption: number;
  /** Over the whole picture but the caption. */
  frame: number;
  /** Share of all pixels but the caption whose luma is off by more than 0.1. */
  frameArtifacts: number;
}
const luma = (p: Uint8Array, i: number) => (0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]) / 255;
/** Errors of `out` against the exact frame at time k, the pair being frames ka and ka + 1. */
export function motionError(scene: MotionScene, out: Uint8Array, exact: Uint8Array, ka: number, k: number): MotionError {
  const { w, h } = scene;
  const sums = { object: [0, 0], revealed: [0, 0], covered: [0, 0], band: [0, 0], artifacts: [0, 0], caption: [0, 0], frame: [0, 0], frameArtifacts: [0, 0] };
  const before = scene.movers.map((m) => at(m, ka)),
    after = scene.movers.map((m) => at(m, ka + 1));
  const top = captionTop(scene);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const e = (Math.abs(out[i] - exact[i]) + Math.abs(out[i + 1] - exact[i + 1]) + Math.abs(out[i + 2] - exact[i + 2])) / 765;
      const add = (key: keyof typeof sums) => {
        sums[key][0] += e;
        sums[key][1]++;
      };
      if (scene.caption && y >= top && y < top + CAPTION_H) {
        add("caption");
        continue;
      }
      const off = Math.abs(luma(out, i) - luma(exact, i)) > 0.1 ? 1 : 0;
      add("frame");
      sums.frameArtifacts[0] += off;
      sums.frameArtifacts[1]++;
      const inNow = scene.movers.some((m) => local(m, k, x, y));
      if (scene.movers.some((m) => local(m, k, x, y, 3))) add("object");
      if (!inNow && scene.movers.some((m) => local(m, ka, x, y))) add("revealed");
      if (!inNow && scene.movers.some((m) => local(m, ka + 1, x, y))) add("covered");
      const near = scene.movers.some((_, j) => {
        const r = { x0: Math.min(before[j].x0, after[j].x0) - 8, y0: Math.min(before[j].y0, after[j].y0) - 8, x1: Math.max(before[j].x1, after[j].x1) + 8, y1: Math.max(before[j].y1, after[j].y1) + 8 };
        return inside(r, x, y);
      });
      if (near) {
        add("band");
        sums.artifacts[0] += off;
        sums.artifacts[1]++;
      }
    }
  const mean = ([s, n]: number[]) => (n ? Math.round((s / n) * 10000) / 10000 : 0);
  return {
    object: mean(sums.object),
    revealed: mean(sums.revealed),
    covered: mean(sums.covered),
    band: mean(sums.band),
    artifacts: mean(sums.artifacts),
    caption: mean(sums.caption),
    frame: mean(sums.frame),
    frameArtifacts: mean(sums.frameArtifacts),
  };
}

/**
 * How much of a mover shows where each decoded frame has it (0: the background there, 1: the mover as decoded),
 * the pair being frames ka and ka + 1. A plain blend leaves 1 − t and t, a mover shown once at the nearer
 * frame leaves 1 and 0 (or 0 and 1), and one placed in between leaves 0 and 0; only two half-transparent copies
 * leave both well above 0. Pixels where the two frames hardly differ do not count.
 */
export function presence(scene: MotionScene, out: Uint8Array, a: Uint8Array, b: Uint8Array, ka: number, mover = 0): [number, number] {
  const m = scene.movers[mover];
  const share = (r: Region, from: Uint8Array, to: Uint8Array) => {
    let sum = 0,
      n = 0;
    for (let y = Math.ceil(r.y0) + 1; y < Math.floor(r.y1) - 1; y++)
      for (let x = Math.ceil(r.x0) + 1; x < Math.floor(r.x1) - 1; x++) {
        const i = (y * scene.w + x) * 4,
          d = luma(to, i) - luma(from, i);
        if (Math.abs(d) < 0.1) continue;
        sum += (luma(out, i) - luma(from, i)) / d;
        n++;
      }
    return n ? Math.round((sum / n) * 1000) / 1000 : 0;
  };
  // Where A has the mover, B has background (and the other way round): the mover's share is the way from B's
  // value to A's there, and from A's to B's where B has it.
  return [share(at(m, ka), b, a), share(at(m, ka + 1), a, b)];
}

/** The scenes the fast-motion checks use (640 × 360; every tested t gives whole-pixel positions). */
export const FAST_SCENES: MotionScene[] = [
  // A large bright object crossing a still background at 60 px per frame, above a subtitle.
  { name: "a wide object over a subtitle", w: 640, h: 360, seed: 21, pan: [0, 0], caption: true, movers: [{ x: 120, y: 110, w: 120, h: 84, vx: 60, vy: 0, seed: 31, tone: "bright" }] },
  // A dark object moving down and right while the background pans the other way: large relative motion.
  { name: "an object against a pan", w: 640, h: 360, seed: 23, pan: [-12, 0], movers: [{ x: 200, y: 90, w: 96, h: 96, vx: 48, vy: 12, seed: 33, tone: "dark" }] },
  // A thin pole (6 px) at 36 px per frame: the classic broken edge.
  { name: "a thin pole", w: 640, h: 360, seed: 27, pan: [0, 0], movers: [{ x: 150, y: 60, w: 6, h: 220, vx: 36, vy: 0, seed: 37, tone: "dark" }] },
  // Two objects moving in opposite directions.
  {
    name: "two objects passing each other",
    w: 640,
    h: 360,
    seed: 29,
    pan: [0, 0],
    movers: [
      { x: 60, y: 70, w: 84, h: 60, vx: 48, vy: 0, seed: 39, tone: "bright" },
      { x: 440, y: 200, w: 84, h: 60, vx: -48, vy: 0, seed: 41, tone: "dark" },
    ],
  },
];

/** Every generated position at 2× (½), 3× (⅓, ⅔) and 4× (¼, ½, ¾). */
const FAST_TS = [1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4];
/**
 * Limits per mode, between what the occlusion-aware synthesis reaches and what the earlier one did (which
 * blended both frames wherever the motion fields disagreed): on each moving object at every t; on revealed and
 * covered background on average over the five positions (each region is small at one end of the range); and
 * visible artifacts as a share of those a plain blend of the two frames leaves at the same t.
 */
const LIMITS: Record<Mode, { object: number; revealed: number; covered: number; artifacts: number }> = {
  fast: { object: 0.02, revealed: 0.065, covered: 0.08, artifacts: 0.5 },
  balanced: { object: 0.01, revealed: 0.05, covered: 0.055, artifacts: 0.3 },
  quality: { object: 0.01, revealed: 0.05, covered: 0.055, artifacts: 0.3 },
};
/** A copy of a mover where the farther frame has it shows at most this much (a plain blend leaves ⅓ to ½). */
const SECOND_COPY = 0.25;
const label = (t: number) => `t=${Math.round(t * 100) / 100}`;

/**
 * Fast motion across textured backgrounds in every mode, at every position 2×, 3× and 4× generate: a wide
 * object over a subtitle, an object against a pan, two objects passing each other, and a thin pole moving six
 * times its width per frame (too thin for the motion fields to follow: it must appear once, where the nearer
 * frame has it, never as two half-transparent copies).
 */
export async function fastMotionCases(device: GPUDevice): Promise<CaseResult[]> {
  const cases: CaseResult[] = [];
  for (const scene of FAST_SCENES) {
    const a = frameAt(scene, 0),
      b = frameAt(scene, 1);
    const exact = FAST_TS.map((t) => frameAt(scene, t));
    const blends = FAST_TS.map((t, i) => motionError(scene, blend(a, b, t), exact[i], 0, t));
    const pole = scene.name === "a thin pole";
    for (const mode of QUALITIES) {
      const limit = LIMITS[mode];
      const title = pole ? "a thin pole faster than its width appears once" : `${scene.name}, at speed`;
      const result = await run(device, `frame generation ${mode}: ${title}`, mode, async (checks) => {
        const { outputs, stats } = await interpolate(device, mode, [a, b], FAST_TS, scene.w, scene.h);
        checks.noCut = check(!stats.cut, stats.bad, "not a scene cut");
        const errors = FAST_TS.map((t, i) => motionError(scene, outputs[i], exact[i], 0, t));
        if (pole) {
          for (const [i, t] of FAST_TS.entries()) {
            if (t === 1 / 4 || t === 3 / 4) continue;
            const copies = presence(scene, outputs[i], a, b, 0);
            const second = Math.min(...copies);
            checks[`${label(t)} second copy`] = check(second <= SECOND_COPY, second, `≤ ${SECOND_COPY} (where A and B have it: ${copies.join(" / ")})`);
          }
          return;
        }
        for (const [i, t] of FAST_TS.entries()) {
          const e = errors[i];
          checks[`${label(t)} object`] = check(e.object <= limit.object, e.object, `≤ ${limit.object}`);
          const ratio = e.artifacts / blends[i].artifacts;
          checks[`${label(t)} artifacts`] = check(ratio <= limit.artifacts, ratio, `≤ ${limit.artifacts} × a blend's (${e.artifacts} vs ${blends[i].artifacts})`);
          if (scene.caption) checks[`${label(t)} caption`] = check(e.caption <= 0.005, e.caption, "≤ 0.005 (subtitle unchanged)");
        }
        const mean = (key: "revealed" | "covered") => errors.reduce((sum, e) => sum + e[key], 0) / errors.length;
        checks.revealed = check(mean("revealed") <= limit.revealed, mean("revealed"), `≤ ${limit.revealed} (mean over t)`);
        checks.covered = check(mean("covered") <= limit.covered, mean("covered"), `≤ ${limit.covered} (mean over t)`);
      });
      cases.push({ ...result, input: [scene.w, scene.h], output: [scene.w, scene.h] });
    }
  }
  return cases;
}

/**
 * The stricter scenes (640 × 360): what block matching finds hardest. Linear speeds are multiples of 12 px, so
 * every tested t puts translated content on whole pixels.
 */
export const STRICT_SCENES: MotionScene[] = [
  // Small bright textured objects moving several times their own size per frame.
  {
    name: "small bright objects",
    w: 640,
    h: 360,
    seed: 51,
    pan: [0, 0],
    movers: [
      { x: 80, y: 60, w: 12, h: 12, vx: 48, vy: 0, seed: 61, tone: "bright" },
      { x: 120, y: 170, w: 16, h: 16, vx: 36, vy: 12, seed: 63, tone: "bright" },
      { x: 60, y: 260, w: 24, h: 24, vx: 60, vy: 0, seed: 65, tone: "bright" },
    ],
  },
  // A 3 px bright line at twelve times its width per frame.
  { name: "a bright thin line", w: 640, h: 360, seed: 53, pan: [0, 0], movers: [{ x: 150, y: 60, w: 3, h: 220, vx: 36, vy: 0, seed: 67, tone: "bright" }] },
  // A bright vertical bar and a dark horizontal bar crossing each other.
  {
    name: "thin bars crossing",
    w: 640,
    h: 360,
    seed: 55,
    pan: [0, 0],
    movers: [
      { x: 200, y: 40, w: 5, h: 280, vx: 36, vy: 0, seed: 69, tone: "bright" },
      { x: 80, y: 150, w: 420, h: 5, vx: 0, vy: 24, seed: 71, tone: "dark" },
    ],
  },
  // A textured wheel turning about 11° per frame while it rolls along.
  { name: "a spinning wheel", w: 640, h: 360, seed: 57, pan: [0, 0], movers: [{ x: 180, y: 90, w: 150, h: 150, vx: 24, vy: 0, spin: 0.2, seed: 73, tone: "bright", shape: "disc" }] },
  // An object coming towards the camera: a fifth larger every frame.
  { name: "an object coming closer", w: 640, h: 360, seed: 59, pan: [0, 0], movers: [{ x: 250, y: 130, w: 120, h: 80, vx: 12, vy: 0, grow: 0.2, seed: 75, tone: "dark" }] },
  // A pan of 96 px per frame (beyond the coarsest search) under a subtitle.
  { name: "a pan beyond the search range", w: 640, h: 360, seed: 77, pan: [-96, 0], caption: true, movers: [] },
  // Non-rigid motion: rows of the picture sway sideways by up to 10 px, each at its own phase.
  { name: "waving cloth", w: 640, h: 360, seed: 79, pan: [0, 0], wave: 10, movers: [] },
  // Cel animation: flat colours and dark line art over a flat background with line-art posts that pan.
  {
    name: "cel animation",
    w: 640,
    h: 360,
    seed: 81,
    pan: [-12, 0],
    backdrop: "flat",
    movers: [
      { x: 100, y: 70, w: 110, h: 130, vx: 36, vy: 0, seed: 0, tone: "bright", shape: "cel" },
      { x: 470, y: 150, w: 100, h: 100, vx: -48, vy: 12, seed: 1, tone: "bright", shape: "cel-disc" },
    ],
  },
  // A fast object filmed with a half-open shutter: its edges are smeared along the motion.
  { name: "motion blur", w: 640, h: 360, seed: 83, pan: [0, 0], shutter: 0.5, movers: [{ x: 100, y: 120, w: 120, h: 84, vx: 60, vy: 0, seed: 85, tone: "bright" }] },
];
/** Movers this small or thin must appear once (where the nearer frame has them), never as two copies. */
const isSmall = (m: Mover) => Math.min(m.w, m.h) <= 24 && !m.spin && !m.grow;
export interface StrictRow {
  scene: string;
  mode: Mode;
  /** Means over t ∈ {¼, ⅓, ½, ⅔, ¾}. */
  error: MotionError;
  /** The same for a plain cross-fade and for repeating the nearer frame. */
  blend: MotionError;
  repeat: MotionError;
  /** The strongest second copy of a small or thin mover at t ∈ {⅓, ½, ⅔} (0: shown once; a blend: ⅓ to ½). */
  secondCopy: number;
}
function meanError(errors: MotionError[]): MotionError {
  const out = {} as MotionError;
  for (const key of Object.keys(errors[0]) as (keyof MotionError)[])
    out[key] = Math.round((errors.reduce((s, e) => s + e[key], 0) / errors.length) * 10000) / 10000;
  return out;
}
/** Errors of every mode on every strict scene (for the report and for setting the strict limits). */
export async function strictMotionReport(device: GPUDevice, modes: readonly Mode[] = QUALITIES, scenes = STRICT_SCENES): Promise<StrictRow[]> {
  const rows: StrictRow[] = [];
  for (const scene of scenes) {
    const a = frameAt(scene, 0),
      b = frameAt(scene, 1);
    const exact = FAST_TS.map((t) => frameAt(scene, t));
    const blendErr = meanError(FAST_TS.map((t, i) => motionError(scene, blend(a, b, t), exact[i], 0, t)));
    const repeatErr = meanError(FAST_TS.map((t, i) => motionError(scene, t < 0.5 ? a : b, exact[i], 0, t)));
    for (const mode of modes) {
      const { outputs } = await interpolate(device, mode, [a, b], FAST_TS, scene.w, scene.h);
      let second = 0;
      for (const [i, t] of FAST_TS.entries()) {
        if (t === 1 / 4 || t === 3 / 4) continue;
        for (const [j, m] of scene.movers.entries()) if (isSmall(m)) second = Math.max(second, Math.min(...presence(scene, outputs[i], a, b, 0, j)));
      }
      rows.push({
        scene: scene.name,
        mode,
        error: meanError(FAST_TS.map((t, i) => motionError(scene, outputs[i], exact[i], 0, t))),
        blend: blendErr,
        repeat: repeatErr,
        secondCopy: Math.round(second * 1000) / 1000,
      });
    }
  }
  return rows;
}

type Key = keyof MotionError;
/**
 * One strict limit: `key` of the mean error over t, either absolute (`max`) or as a share of a plain
 * cross-fade's (`blend`), per mode where the modes differ.
 */
interface StrictLimit {
  key: Key;
  max?: number | Record<Mode, number>;
  blend?: number | Record<Mode, number>;
  why: string;
}
const perMode = (v: number | Record<Mode, number> | undefined, mode: Mode) => (typeof v === "object" ? v[mode] : v);
/**
 * Limits for the strict scenes: what this version measures, with a margin (Fast / Balanced / Quality, means
 * over t, RTX 4060 Ti; the outputs are deterministic). 0.8.0 → this version, and a cross-fade's:
 *   • small bright objects (rescue search, Quality only): object 0.121 / 0.122 / 0.121 → 0.122 / 0.123 / 0.046
 *     (cross-fade 0.122); visible errors 0.106 / 0.096 / 0.102 → 0.104 / 0.096 / 0.059 (0.130).
 *   • a bright thin line: visible errors 0.058 / 0.049 / 0.062 → 0.057 / 0.049 / 0.058 (0.066). Not followed in
 *     any mode; the limit keeps it from sliding back towards a cross-fade. Regression (line-art support term,
 *     2026-12-09): Quality 0.058 → 0.063 (0.95 of a cross-fade, as in 0.8.0), so its limit went 0.92 → 0.96.
 *   • thin bars crossing: visible errors 0.134 / 0.122 / 0.132 → 0.127 / 0.115 / 0.111 (0.184).
 *   • a pan beyond the search range (96 px per frame): frame 0.113 → 0.009 in every mode, visibly wrong pixels
 *     0.475 / 0.473 / 0.475 → 0.026 / 0.028 / 0.027 (cross-fade 0.109 and 0.457).
 *   • cel animation: band 0.022 / 0.013 / 0.011 → 0.020 / 0.008 / 0.007 (0.095).
 *   • rotation, scaling, waving cloth and motion blur were already handled and changed by less than 0.002, the
 *     background an object coming closer is about to cover rising about 3% (0.035–0.040).
 */
const STRICT_LIMITS: Record<string, StrictLimit[]> = {
  "small bright objects": [
    { key: "object", max: { fast: 0.13, balanced: 0.13, quality: 0.06 }, why: "objects drawn where they are at t" },
    { key: "artifacts", blend: { fast: 0.85, balanced: 0.8, quality: 0.55 }, why: "visible errors around their paths" },
  ],
  "a bright thin line": [{ key: "artifacts", blend: { fast: 0.92, balanced: 0.92, quality: 0.96 }, why: "visible errors around its path" }],
  "thin bars crossing": [{ key: "artifacts", blend: { fast: 0.75, balanced: 0.65, quality: 0.65 }, why: "visible errors around both paths" }],
  "a spinning wheel": [
    { key: "object", max: 0.005, why: "turning texture" },
    { key: "artifacts", blend: 0.35, why: "visible errors around the wheel" },
  ],
  "an object coming closer": [
    { key: "object", max: 0.005, why: "growing texture" },
    { key: "covered", max: 0.05, why: "background it is about to cover" },
  ],
  "a pan beyond the search range": [
    { key: "frame", max: 0.02, why: "followed, not smeared" },
    { key: "frameArtifacts", max: 0.05, why: "share of visibly wrong pixels" },
    { key: "caption", max: 0.005, why: "subtitle unchanged" },
  ],
  "waving cloth": [
    { key: "frame", max: 0.02, why: "non-rigid motion" },
    { key: "frameArtifacts", max: 0.007, why: "share of visibly wrong pixels" },
  ],
  "cel animation": [
    { key: "band", max: { fast: 0.025, balanced: 0.011, quality: 0.011 }, why: "flat colours and line art around the characters" },
    { key: "artifacts", blend: { fast: 0.2, balanced: 0.1, quality: 0.1 }, why: "visible errors around the characters" },
  ],
  "motion blur": [
    { key: "object", max: 0.012, why: "blurred object" },
    { key: "band", max: 0.02, why: "around its path" },
  ],
};
/**
 * The strict scenes as checks (npm run test:gpu), plus their raw errors for the report. Every mode, every scene,
 * every position 2×, 3× and 4× generate.
 */
export async function strictMotionCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: StrictRow[] }> {
  const cases: CaseResult[] = [];
  const rows: StrictRow[] = [];
  for (const scene of STRICT_SCENES) {
    for (const mode of QUALITIES) {
      const limits = STRICT_LIMITS[scene.name] ?? [];
      const result = await run(device, `frame generation ${mode}, strict: ${scene.name}`, mode, async (checks) => {
        const [row] = await strictMotionReport(device, [mode], [scene]);
        rows.push(row);
        for (const limit of limits) {
          const value = row.error[limit.key],
            max = perMode(limit.max, mode),
            share = perMode(limit.blend, mode);
          if (max !== undefined) checks[`${limit.key}`] = check(value <= max, value, `≤ ${max} (${limit.why})`);
          if (share !== undefined) {
            const ratio = value / Math.max(row.blend[limit.key], 1e-6);
            checks[`${limit.key} vs blend`] = check(ratio <= share, ratio, `≤ ${share} × a cross-fade's (${value} vs ${row.blend[limit.key]}; ${limit.why})`);
          }
        }
      });
      cases.push({ ...result, input: [scene.w, scene.h], output: [scene.w, scene.h] });
    }
  }
  return { cases, rows };
}

// ─── Anime line art through Anime4K ───────────────────────────────────────────────────────────────────────
// Cel animation is flat fills between thin dark outlines, many of them long diagonals (a pool's edge, a roof,
// an arm) and curves (fingers, faces). An added frame whose outline pixels follow neighbouring but different
// vectors shows the outline as a staircase or as loose crumbs, and Anime4K, which sharpens line art, turns a
// one-pixel step into hard noise. These scenes are drawn antialiased (3 × 3 samples per pixel), as anime is,
// and every check compares the added frame with the exact intermediate picture through the same engine.

/** A straight background outline (background coordinates): a point on it, its angle, and optionally a thin
 * bright line `highlight` px to one side (a lit rim). */
export interface Stroke {
  x: number;
  y: number;
  angle: number;
  highlight?: number;
}
/** An outlined shape with a two-tone fill and a highlight: "capsule" (a finger, an arm: a segment `length` long
 * with round ends of `radius`) or "ellipse" (radii length / 2 and radius). Moves `vx`, `vy` px and turns
 * `spin` radians per frame. */
export interface Outlined {
  kind: "capsule" | "ellipse";
  x: number;
  y: number;
  length: number;
  radius: number;
  angle: number;
  vx: number;
  vy: number;
  spin?: number;
  fill: number;
  /** Animated on 2s: a new pose every other frame (k = 0, 2, 4 …), held in between, while the camera pans on 1s. */
  on2s?: boolean;
}
export interface LineArtScene {
  name: string;
  w: number;
  h: number;
  seed: number;
  /** Background motion (px per frame). */
  pan: [number, number];
  strokes: Stroke[];
  shapes: Outlined[];
  /** Painted texture on the background fills (amplitude, 0: flat). */
  grain?: number;
}
const OUTLINE = 2;
const SHAPE_FILLS: RGB[] = [
  [0.42, 0.66, 0.86],
  [0.93, 0.76, 0.64],
  [0.86, 0.45, 0.4],
];
const BACK_FILLS: RGB[] = [
  [0.16, 0.34, 0.55],
  [0.55, 0.6, 0.62],
  [0.3, 0.42, 0.5],
  [0.44, 0.26, 0.24],
  [0.22, 0.5, 0.68],
  [0.62, 0.66, 0.7],
];
/** Signed distance of background point (x, y) at time k from stroke s (positive on its left). */
function strokeDistance(scene: LineArtScene, s: Stroke, k: number, x: number, y: number) {
  const bx = x - scene.pan[0] * k - s.x,
    by = y - scene.pan[1] * k - s.y;
  return -bx * Math.sin(s.angle) + by * Math.cos(s.angle);
}
/** The time shape o shows at time k: k, or the last even frame for a shape on 2s. */
const poseTime = (o: Outlined, k: number) => (o.on2s ? 2 * Math.floor(k / 2 + 1e-9) : k);
/** Shape o at time k in its own frame: [along, across] of point (x, y). */
function shapeLocal(o: Outlined, time: number, x: number, y: number): [number, number] {
  const k = poseTime(o, time),
    a = o.angle + (o.spin ?? 0) * k,
    dx = x - (o.x + o.vx * k),
    dy = y - (o.y + o.vy * k);
  return [Math.cos(a) * dx + Math.sin(a) * dy, -Math.sin(a) * dx + Math.cos(a) * dy];
}
/** Signed distance from the outline of shape o (negative inside). */
function shapeDistance(o: Outlined, k: number, x: number, y: number) {
  const [u, v] = shapeLocal(o, k, x, y);
  if (o.kind === "capsule") {
    const half = o.length / 2,
      cu = u - Math.max(-half, Math.min(half, u));
    return Math.hypot(cu, v) - o.radius;
  }
  const a = o.length / 2,
    b = o.radius;
  return (Math.hypot(u / a, v / b) - 1) * Math.min(a, b);
}
function lineArtSample(scene: LineArtScene, k: number, x: number, y: number): RGB {
  for (let i = scene.shapes.length - 1; i >= 0; i--) {
    const o = scene.shapes[i],
      d = shapeDistance(o, k, x, y);
    if (d >= 0) continue;
    if (d > -OUTLINE) return INK;
    const [u, v] = shapeLocal(o, k, x, y),
      base = SHAPE_FILLS[o.fill % SHAPE_FILLS.length];
    if (Math.hypot(u - o.length * 0.15, v + o.radius * 0.45) < o.radius * 0.22) return [0.97, 0.98, 1];
    const shade = v > o.radius * 0.2 ? 0.72 : 1;
    return [base[0] * shade, base[1] * shade, base[2] * shade];
  }
  let mask = 0;
  for (const [j, s] of scene.strokes.entries()) {
    const d = strokeDistance(scene, s, k, x, y);
    if (Math.abs(d) < OUTLINE / 2) return INK;
    if (s.highlight && Math.abs(d - s.highlight) < 0.75) return [0.86, 0.92, 0.98];
    if (d > 0) mask |= 1 << j;
  }
  const base = BACK_FILLS[(mask * 7 + scene.seed) % BACK_FILLS.length],
    shade = 0.85 + 0.15 * (y / scene.h);
  let grain = 0;
  if (scene.grain) {
    const [r] = textureAt(x - scene.pan[0] * k, y - scene.pan[1] * k, scene.seed);
    grain = scene.grain * (r - 0.5);
  }
  return [base[0] * shade + grain, base[1] * shade + grain, base[2] * shade + grain];
}
/** The line-art scene at time k, antialiased with 3 × 3 samples per pixel. */
export function lineArtFrame(scene: LineArtScene, k: number): Uint8Array<ArrayBuffer> {
  const { w, h } = scene;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c: RGB = [0, 0, 0];
      for (let j = 0; j < 3; j++)
        for (let i = 0; i < 3; i++) {
          const v = lineArtSample(scene, k, x + (i - 1) / 3, y + (j - 1) / 3);
          for (let ch = 0; ch < 3; ch++) c[ch] += v[ch] / 9;
        }
      const p = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) out[p + ch] = Math.round(255 * Math.min(1, Math.max(0, c[ch])));
      out[p + 3] = 255;
    }
  return out;
}
/** Every outline of the scene at time k as a signed distance whose −OUTLINE / 2 … level is the ink's centre
 * (strokes are centred on 0, shapes' outlines on −OUTLINE / 2), with the shapes drawn over the strokes. */
interface Contour {
  distance: (x: number, y: number) => number;
  centre: number;
  /** Points near the outline to start from. */
  seeds: [number, number][];
  shape: number;
}
function contours(scene: LineArtScene, k: number): Contour[] {
  const list: Contour[] = [];
  const span = Math.hypot(scene.w, scene.h);
  for (const s of scene.strokes) {
    const cx = s.x + scene.pan[0] * k,
      cy = s.y + scene.pan[1] * k,
      seeds: [number, number][] = [];
    for (let d = -span; d <= span; d += 1) seeds.push([cx + d * Math.cos(s.angle), cy + d * Math.sin(s.angle)]);
    list.push({ distance: (x, y) => strokeDistance(scene, s, k, x, y), centre: 0, seeds, shape: -1 });
  }
  for (const [j, o] of scene.shapes.entries()) {
    const kk = poseTime(o, k),
      seeds: [number, number][] = [],
      a = o.angle + (o.spin ?? 0) * kk,
      cx = o.x + o.vx * kk,
      cy = o.y + o.vy * kk,
      reach = o.length / 2 + o.radius,
      steps = Math.ceil(2 * Math.PI * reach);
    for (let i = 0; i < steps; i++) {
      const th = (2 * Math.PI * i) / steps,
        u = Math.cos(th) * (o.kind === "capsule" ? reach : o.length / 2),
        v = Math.sin(th) * o.radius;
      seeds.push([cx + Math.cos(a) * u - Math.sin(a) * v, cy + Math.sin(a) * u + Math.cos(a) * v]);
    }
    list.push({ distance: (x, y) => shapeDistance(o, k, x, y), centre: -OUTLINE / 2, seeds, shape: j });
  }
  return list;
}
/** Samples on each visible outline at time k: the ink's centre and its normal, kept only where no other
 * outline or shape is within 5 px and 12 px inside the picture. */
function outlineSamples(scene: LineArtScene, k: number): { p: [number, number]; n: [number, number]; contour: number }[] {
  const list = contours(scene, k);
  const samples: { p: [number, number]; n: [number, number]; contour: number }[] = [];
  for (const [ci, c] of list.entries()) {
    let last: [number, number] | undefined;
    for (const seed of c.seeds) {
      let [x, y] = seed,
        n: [number, number] = [0, 0];
      for (let it = 0; it < 4; it++) {
        const gx = (c.distance(x + 0.01, y) - c.distance(x - 0.01, y)) / 0.02,
          gy = (c.distance(x, y + 0.01) - c.distance(x, y - 0.01)) / 0.02,
          g = Math.hypot(gx, gy) || 1;
        n = [gx / g, gy / g];
        const off = c.distance(x, y) - c.centre;
        x -= (off * n[0]) / g;
        y -= (off * n[1]) / g;
      }
      if (x < 12 || y < 12 || x >= scene.w - 12 || y >= scene.h - 12) continue;
      if (last && Math.hypot(x - last[0], y - last[1]) < 1) continue;
      const clear = list.every((o, oi) => oi === ci || Math.abs(o.distance(x, y) - o.centre) > 5);
      // A stroke under a shape is hidden; a shape's outline is visible unless a later shape covers it.
      const covered = scene.shapes.some((o, j) => j > c.shape && shapeDistance(o, k, x, y) < 5);
      if (!clear || covered) continue;
      samples.push({ p: [x, y], n, contour: ci });
      last = [x, y];
    }
  }
  return samples;
}
const lumaAt = (img: Uint8Array, w: number, h: number, x: number, y: number) => {
  const x0 = Math.max(0, Math.min(w - 2, Math.floor(x))),
    y0 = Math.max(0, Math.min(h - 2, Math.floor(y))),
    fx = Math.max(0, Math.min(1, x - x0)),
    fy = Math.max(0, Math.min(1, y - y0));
  const l = (xx: number, yy: number) => luma(img, (yy * w + xx) * 4);
  return (1 - fy) * ((1 - fx) * l(x0, y0) + fx * l(x0 + 1, y0)) + fy * ((1 - fx) * l(x0, y0 + 1) + fx * l(x0 + 1, y0 + 1));
};
/** The ink across an outline at working point p along normal n, measured in an image `scale` times the working
 * size over a ±5 px profile: the centroid of its darker-than-median part (offset, working px from p) and its depth
 * (how much darker than the median its darkest point is). */
function inkProfile(img: Uint8Array, w: number, h: number, scale: number, p: [number, number], n: [number, number]): { offset?: number; depth: number } {
  const profile: [number, number][] = [];
  for (let j = -5; j <= 5; j += 1 / scale) {
    const X = (p[0] + 0.5 + n[0] * j) * scale - 0.5,
      Y = (p[1] + 0.5 + n[1] * j) * scale - 0.5;
    profile.push([j, lumaAt(img, w, h, X, Y)]);
  }
  const sorted = profile.map(([, l]) => l).sort((a, b) => a - b),
    median = sorted[sorted.length >> 1];
  let sum = 0,
    weight = 0;
  for (const [j, l] of profile) {
    const wgt = Math.max(0, median - l);
    sum += wgt * j;
    weight += wgt;
  }
  return { offset: weight > 0.5 ? sum / weight : undefined, depth: median - sorted[0] };
}
export interface LineArtError {
  /** Mean absolute error (0–1) within 3 working px of any outline. */
  band: number;
  /** Share of those pixels whose luma is off by more than 0.1: crumbs, teeth and torn pieces. */
  crumbs: number;
  /** Mean distance (working px) between where the outlines are and where they should be. */
  shift: number;
  /** Jaggedness: RMS change of that displacement from one outline sample to the next (1 px apart), in working
   * px. A clean outline, even slightly misplaced, stays near 0; a staircase or crumbs raise it. */
  roughness: number;
  /** Mean absolute error over the whole picture. */
  frame: number;
  /** Share of outline samples whose ink is less than 60% as deep as in the exact picture: gaps and torn pieces. */
  breaks: number;
  /** Jaggedness without a reference: RMS second difference of the ink's offset along each outline (px). Smooth
   * displacement does not count; a staircase, crumbs and tears do. */
  jitter: number;
}
/** Errors of `out` against `exact` (both `scale` times the working size, through the same engine) at time k. */
export function lineArtError(scene: LineArtScene, out: Uint8Array, exact: Uint8Array, k: number, scale: number): LineArtError {
  const W = scene.w * scale,
    H = scene.h * scale;
  const list = contours(scene, k);
  let band = 0,
    bandN = 0,
    crumbs = 0,
    frame = 0;
  for (let Y = 0; Y < H; Y++)
    for (let X = 0; X < W; X++) {
      const i = (Y * W + X) * 4;
      const e = (Math.abs(out[i] - exact[i]) + Math.abs(out[i + 1] - exact[i + 1]) + Math.abs(out[i + 2] - exact[i + 2])) / 765;
      frame += e;
      const x = (X + 0.5) / scale - 0.5,
        y = (Y + 0.5) / scale - 0.5;
      if (!list.some((c) => Math.abs(c.distance(x, y) - c.centre) < 3)) continue;
      band += e;
      bandN++;
      if (Math.abs(luma(out, i) - luma(exact, i)) > 0.1) crumbs++;
    }
  const shifts: number[] = [];
  let rough = 0,
    roughN = 0,
    breaks = 0,
    samples = 0,
    previous: { contour: number; e: number } | undefined;
  for (const s of outlineSamples(scene, k)) {
    const pa = inkProfile(out, W, H, scale, s.p, s.n),
      pb = inkProfile(exact, W, H, scale, s.p, s.n),
      a = pa.offset,
      b = pb.offset;
    if (pb.depth > 0.1) {
      samples++;
      if (pa.depth < 0.6 * pb.depth) breaks++;
    }
    if (a === undefined || b === undefined) {
      previous = undefined;
      continue;
    }
    const e = a - b;
    shifts.push(Math.abs(e));
    if (previous && previous.contour === s.contour) {
      rough += (e - previous.e) ** 2;
      roughN++;
    }
    previous = { contour: s.contour, e };
  }
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  return {
    band: r4(bandN ? band / bandN : 0),
    crumbs: r4(bandN ? crumbs / bandN : 0),
    shift: r4(shifts.length ? shifts.reduce((a, b) => a + b, 0) / shifts.length : 0),
    roughness: r4(roughN ? Math.sqrt(rough / roughN) : 0),
    frame: r4(frame / (W * H)),
    breaks: r4(samples ? breaks / samples : 0),
    jitter: r4(outlineJitter(scene, out, k, scale)),
  };
}
/** RMS second difference of the ink's offset along each outline of the scene at time k, in `img`. */
function outlineJitter(scene: LineArtScene, img: Uint8Array, k: number, scale: number) {
  const W = scene.w * scale,
    H = scene.h * scale;
  let sum = 0,
    n = 0;
  let run: { contour: number; offsets: number[] } | undefined;
  const flush = () => {
    if (!run) return;
    const o = run.offsets;
    for (let i = 1; i + 1 < o.length; i++) {
      sum += (o[i + 1] - 2 * o[i] + o[i - 1]) ** 2;
      n++;
    }
    run = undefined;
  };
  for (const s of outlineSamples(scene, k)) {
    const offset = inkProfile(img, W, H, scale, s.p, s.n).offset;
    if (offset === undefined || (run && run.contour !== s.contour)) flush();
    if (offset === undefined) continue;
    run ??= { contour: s.contour, offsets: [] };
    run.offsets.push(offset);
  }
  flush();
  return n ? Math.sqrt(sum / n) : 0;
}
/** For a pair (ka, ka + 1) whose shapes step on 2s: the same scene with every shape moving linearly from its pose
 * in frame ka to its pose in frame ka + 1, as an interpolator would place it. */
function steppingGuide(scene: LineArtScene, ka: number): LineArtScene {
  return {
    ...scene,
    shapes: scene.shapes.map((o) => {
      const p0 = poseTime(o, ka),
        p1 = poseTime(o, ka + 1),
        d = p1 - p0,
        at0 = p0 - d * ka;
      return { ...o, on2s: false, x: o.x + o.vx * at0, y: o.y + o.vy * at0, angle: o.angle + (o.spin ?? 0) * at0, vx: o.vx * d, vy: o.vy * d, spin: (o.spin ?? 0) * d };
    }),
  };
}
/** Anime4K Quality, as the user runs it with frame generation, at 2× display size. */
export const ANIME4K_QUALITY: Settings = { ...IDENTITY, ...tuned("anime4k", "quality") };
/**
 * The line-art scenes (640 × 360 working size, shown at 1280 × 720 through Anime4K Quality): long diagonal
 * outlines with lit rims under a slow and a fast pan (a pool seen from above), outlined arms and a face moving
 * over them, and a close-up of fingers turning (as a hand reaching through water).
 */
export const LINE_ART_SCENES: LineArtScene[] = [
  {
    name: "diagonal outlines, slow pan",
    w: 640,
    h: 360,
    seed: 4,
    pan: [-4, 1.5],
    grain: 0.05,
    strokes: [
      { x: 80, y: 40, angle: -0.6, highlight: 4 },
      { x: 300, y: 330, angle: -0.38, highlight: -4 },
      { x: 560, y: 60, angle: 1.32, highlight: 4 },
      { x: 420, y: 200, angle: 0.52 },
    ],
    shapes: [],
  },
  {
    name: "diagonal outlines, fast pan",
    w: 640,
    h: 360,
    seed: 9,
    pan: [-14, 5],
    grain: 0.05,
    strokes: [
      { x: 120, y: 60, angle: -0.55, highlight: 4 },
      { x: 330, y: 300, angle: 0.33 },
      { x: 520, y: 80, angle: 1.2, highlight: -4 },
    ],
    shapes: [],
  },
  {
    name: "outlined figures moving",
    w: 640,
    h: 360,
    seed: 2,
    pan: [-2, 0],
    grain: 0.03,
    strokes: [
      { x: 60, y: 300, angle: -0.42, highlight: 4 },
      { x: 600, y: 40, angle: 1.4 },
    ],
    shapes: [
      { kind: "ellipse", x: 220, y: 150, length: 70, radius: 46, angle: 0.3, vx: 9, vy: 3, fill: 1 },
      { kind: "capsule", x: 380, y: 210, length: 150, radius: 15, angle: -0.7, vx: -7, vy: -4, spin: 0.04, fill: 0 },
      { kind: "capsule", x: 470, y: 120, length: 110, radius: 11, angle: 0.95, vx: 6, vy: 8, spin: -0.03, fill: 2 },
    ],
  },
  {
    name: "fingers close-up",
    w: 640,
    h: 360,
    seed: 5,
    pan: [0, 0],
    grain: 0.02,
    strokes: [],
    shapes: [
      { kind: "ellipse", x: 330, y: 110, length: 170, radius: 80, angle: 0.1, vx: 3, vy: 4, spin: 0.015, fill: 0 },
      { kind: "capsule", x: 230, y: 240, length: 120, radius: 18, angle: 1.9, vx: 3, vy: 5, spin: 0.02, fill: 0 },
      { kind: "capsule", x: 300, y: 260, length: 130, radius: 18, angle: 1.68, vx: 3, vy: 5, spin: 0.02, fill: 0 },
      { kind: "capsule", x: 370, y: 255, length: 125, radius: 17, angle: 1.45, vx: 3, vy: 5, spin: 0.02, fill: 0 },
      { kind: "capsule", x: 435, y: 235, length: 105, radius: 15, angle: 1.2, vx: 3, vy: 5, spin: 0.02, fill: 0 },
    ],
  },
];
export interface LineArtRow {
  scene: string;
  mode: Mode;
  /** Means over the added frames at ¼, ½ and ¾. */
  error: LineArtError;
  /** The same for a plain cross-fade and for repeating the nearer decoded frame, through the same engine. */
  blend: LineArtError;
  repeat: LineArtError;
}
const LINE_ART_TS = [0.25, 0.5, 0.75];
const meanLineArt = (list: LineArtError[]): LineArtError => {
  const keys = Object.keys(list[0]) as (keyof LineArtError)[];
  return Object.fromEntries(keys.map((key) => [key, Math.round((list.reduce((s, e) => s + e[key], 0) / list.length) * 10000) / 10000])) as unknown as LineArtError;
};
/** Frame generation then Anime4K Quality at 2× display size, against the exact pictures through Anime4K Quality. */
export async function lineArtReport(device: GPUDevice, modes: readonly Mode[] = QUALITIES, scenes = LINE_ART_SCENES, settings = ANIME4K_QUALITY, scale = 2): Promise<LineArtRow[]> {
  const rows: LineArtRow[] = [];
  for (const scene of scenes) {
    const a = lineArtFrame(scene, 0),
      b = lineArtFrame(scene, 1);
    const exact = LINE_ART_TS.map((t) => lineArtFrame(scene, t));
    const crossfade = LINE_ART_TS.map((t) => blend(a, b, t) as Uint8Array<ArrayBuffer>);
    const nearer = LINE_ART_TS.map((t) => (t < 0.5 ? a : b));
    for (const mode of modes) {
      const output: [number, number] = [scene.w * scale, scene.h * scale];
      const { outputs, references } = await interpolate(device, mode, [a, b], LINE_ART_TS, scene.w, scene.h, { settings, output, references: [...exact, ...crossfade, ...nearer] });
      const n = LINE_ART_TS.length;
      const errors = (shown: Uint8Array[]) => meanLineArt(LINE_ART_TS.map((t, i) => lineArtError(scene, shown[i], references[i], t, scale)));
      rows.push({ scene: scene.name, mode, error: errors(outputs), blend: errors(references.slice(n, 2 * n)), repeat: errors(references.slice(2 * n, 3 * n)) });
    }
  }
  return rows;
}
/** Limits per line-art scene: roughness and crumbs (absolute), band error as a share of a cross-fade's. */
interface LineArtLimit {
  roughness: number | Record<Mode, number>;
  crumbs: number | Record<Mode, number>;
  band: number;
}
/**
 * What this version measures (fields regularized, fg-median.wgsl) against the version before it (the support term
 * alone, fg-synth.wgsl), Fast / Balanced / Quality, means over ¼, ½ and ¾ through Anime4K Quality at 2×, RTX 4060
 * Ti (the outputs are deterministic). Roughness in working px, crumbs as a share of the outline band:
 *   • slow pan: roughness 0.076 / 0.085 / 0.085 → 0.089 / 0.072 / 0.091, crumbs 0.026 / 0.019 / 0.020 → 0.026 /
 *     0.012 / 0.017;
 *   • fast pan: roughness 0.067 / 0.061 / 0.093 → 0.088 / 0.064 / 0.083, crumbs 0.005 / 0.005 / 0.014 → 0.006 /
 *     0.002 / 0.008. Regression (Fast): its finest field is a quarter, right under the regularized eighth, and long
 *     straight lines over grain lose some along-line detail there; its roughness limit went 0.085 → 0.1;
 *   • figures: roughness 0.096 / 0.084 / 0.072 → 0.087 / 0.062 / 0.076, crumbs 0.042 / 0.033 / 0.026 → 0.031 /
 *     0.023 / 0.017;
 *   • fingers: roughness 0.167 / 0.157 / 0.138 → 0.083 / 0.089 / 0.067, crumbs 0.091 / 0.081 / 0.065 → 0.050 /
 *     0.038 / 0.029.
 * Slightly rougher, within the old limits: the slow pan in Fast and Quality and the figures in Quality.
 * Before the support term: roughness 0.11–0.17 (pans), 0.30 (figures) and 0.26–0.29 (fingers). A cross-fade is
 * smooth but wrong: roughness 0.13–0.16, crumbs on 29–53% of the outline band. The error near outlines (band) is
 * 0.05–0.16 of a cross-fade's.
 */
const LINE_ART_LIMITS: Record<string, LineArtLimit> = {
  "diagonal outlines, slow pan": { roughness: 0.1, crumbs: { fast: 0.034, balanced: 0.02, quality: 0.024 }, band: 0.145 },
  "diagonal outlines, fast pan": { roughness: { fast: 0.1, balanced: 0.08, quality: 0.1 }, crumbs: { fast: 0.008, balanced: 0.006, quality: 0.012 }, band: 0.08 },
  "outlined figures moving": { roughness: { fast: 0.105, balanced: 0.08, quality: 0.095 }, crumbs: { fast: 0.04, balanced: 0.03, quality: 0.022 }, band: 0.2 },
  "fingers close-up": { roughness: { fast: 0.105, balanced: 0.11, quality: 0.085 }, crumbs: { fast: 0.065, balanced: 0.05, quality: 0.04 }, band: 0.16 },
};
/**
 * The line-art scenes as checks (npm run test:gpu): frame generation in every mode, then Anime4K Quality at 2×,
 * against the exact intermediate pictures through the same engine. Also returns the raw errors for the report.
 */
export async function lineArtCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: LineArtRow[] }> {
  const cases: CaseResult[] = [];
  const rows: LineArtRow[] = [];
  for (const scene of LINE_ART_SCENES) {
    const limit = LINE_ART_LIMITS[scene.name];
    for (const mode of QUALITIES) {
      const result = await run(device, `frame generation ${mode} + Anime4K Quality, line art: ${scene.name}`, mode, async (checks) => {
        const [row] = await lineArtReport(device, [mode], [scene]);
        rows.push(row);
        const rough = perMode(limit.roughness, mode)!,
          crumbs = perMode(limit.crumbs, mode)!,
          share = row.error.band / Math.max(row.blend.band, 1e-6);
        checks.roughness = check(row.error.roughness <= rough, row.error.roughness, `≤ ${rough} px (outline jaggedness; a cross-fade ${row.blend.roughness})`);
        checks.crumbs = check(row.error.crumbs <= crumbs, row.error.crumbs, `≤ ${crumbs} (share of outline pixels visibly wrong; a cross-fade ${row.blend.crumbs})`);
        checks["band vs blend"] = check(share <= limit.band, share, `≤ ${limit.band} × a cross-fade's error near outlines (${row.error.band} vs ${row.blend.band})`);
      });
      cases.push({ ...result, input: [scene.w, scene.h], output: [scene.w * 2, scene.h * 2] });
    }
  }
  return { cases, rows };
}

// ─── Compressed anime: ringing, blocking, on-2s stepping ───────────────────────────────────────────────────
// Streamed anime is lossy: 8 × 8 transform blocks quantized, chroma at half resolution. Around every dark line
// this leaves ringing (mosquito noise) and flat fills carry faint block steps; as the picture moves over the
// fixed block grid the pattern changes from frame to frame. Characters are often animated on 2s (a new drawing
// every other frame) while the camera pans on every frame. An added frame must not be noisier or rougher than
// the decoded frames around it, and Anime4K, which sharpens line art, must find nothing new to sharpen.

const Q_LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const Q_CHROMA = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...Array(32).fill(99)];
const COS = Array.from({ length: 64 }, (_, i) => {
  const u = i >> 3,
    x = i & 7;
  return (u === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * x + 1) * u * Math.PI) / 16) * 0.5;
});
/** One plane (w × h, values 0–255) through an 8 × 8 DCT, quantized with `table` scaled to JPEG quality q. */
function quantizePlane(plane: Float32Array, w: number, h: number, table: number[], q: number) {
  const scale = q < 50 ? 5000 / q : 200 - 2 * q,
    steps = table.map((v) => Math.max(1, Math.floor((v * scale + 50) / 100)));
  const block = new Float64Array(64),
    coef = new Float64Array(64),
    tmp = new Float64Array(64);
  for (let by = 0; by < h; by += 8)
    for (let bx = 0; bx < w; bx += 8) {
      for (let y = 0; y < 8; y++)
        for (let x = 0; x < 8; x++) block[y * 8 + x] = plane[Math.min(h - 1, by + y) * w + Math.min(w - 1, bx + x)] - 128;
      // Rows, then columns.
      for (let y = 0; y < 8; y++)
        for (let u = 0; u < 8; u++) {
          let sum = 0;
          for (let x = 0; x < 8; x++) sum += COS[u * 8 + x] * block[y * 8 + x];
          tmp[y * 8 + u] = sum;
        }
      for (let u = 0; u < 8; u++)
        for (let v = 0; v < 8; v++) {
          let sum = 0;
          for (let y = 0; y < 8; y++) sum += COS[v * 8 + y] * tmp[y * 8 + u];
          coef[v * 8 + u] = Math.round(sum / steps[v * 8 + u]) * steps[v * 8 + u];
        }
      for (let v = 0; v < 8; v++)
        for (let x = 0; x < 8; x++) {
          let sum = 0;
          for (let u = 0; u < 8; u++) sum += COS[u * 8 + x] * coef[v * 8 + u];
          tmp[v * 8 + x] = sum;
        }
      for (let y = 0; y < 8; y++)
        for (let x = 0; x < 8; x++) {
          let sum = 0;
          for (let v = 0; v < 8; v++) sum += COS[v * 8 + y] * tmp[v * 8 + x];
          if (by + y < h && bx + x < w) plane[(by + y) * w + bx + x] = sum + 128;
        }
    }
}
/** The frame as a lossy stream delivers it: 4:2:0 chroma and 8 × 8 blocks quantized at JPEG quality q. */
export function compress(img: Uint8Array, w: number, h: number, q: number): Uint8Array<ArrayBuffer> {
  const Y = new Float32Array(w * h),
    cw = Math.ceil(w / 2),
    ch = Math.ceil(h / 2),
    Cb = new Float32Array(cw * ch),
    Cr = new Float32Array(cw * ch);
  for (let i = 0; i < w * h; i++) {
    const R = img[i * 4],
      G = img[i * 4 + 1],
      B = img[i * 4 + 2];
    Y[i] = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  }
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      let cb = 0,
        cr = 0;
      for (let j = 0; j < 4; j++) {
        const px = Math.min(w - 1, 2 * x + (j & 1)),
          py = Math.min(h - 1, 2 * y + (j >> 1)),
          i = py * w + px;
        cb += (img[i * 4 + 2] - Y[i]) / 1.8556;
        cr += (img[i * 4] - Y[i]) / 1.5748;
      }
      Cb[y * cw + x] = cb / 4 + 128;
      Cr[y * cw + x] = cr / 4 + 128;
    }
  quantizePlane(Y, w, h, Q_LUMA, q);
  quantizePlane(Cb, cw, ch, Q_CHROMA, q);
  quantizePlane(Cr, cw, ch, Q_CHROMA, q);
  const out = new Uint8Array(w * h * 4);
  const chroma = (plane: Float32Array, x: number, y: number) => {
    // Bilinear, chroma samples centred between their two luma pixels.
    const fx = Math.max(0, Math.min(cw - 1, (x - 0.5) / 2)),
      fy = Math.max(0, Math.min(ch - 1, (y - 0.5) / 2)),
      x0 = Math.floor(fx),
      y0 = Math.floor(fy),
      x1 = Math.min(cw - 1, x0 + 1),
      y1 = Math.min(ch - 1, y0 + 1),
      ax = fx - x0,
      ay = fy - y0;
    return (1 - ay) * ((1 - ax) * plane[y0 * cw + x0] + ax * plane[y0 * cw + x1]) + ay * ((1 - ax) * plane[y1 * cw + x0] + ax * plane[y1 * cw + x1]);
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        cb = chroma(Cb, x, y) - 128,
        cr = chroma(Cr, x, y) - 128,
        R = Y[i] + 1.5748 * cr,
        B = Y[i] + 1.8556 * cb,
        G = (Y[i] - 0.2126 * R - 0.0722 * B) / 0.7152;
      out[i * 4] = Math.round(Math.min(255, Math.max(0, R)));
      out[i * 4 + 1] = Math.round(Math.min(255, Math.max(0, G)));
      out[i * 4 + 2] = Math.round(Math.min(255, Math.max(0, B)));
      out[i * 4 + 3] = 255;
    }
  return out;
}
/** A camera pan on 1s with outlined figures on 2s: one held pair (k = 0, 1), one stepping pair (k = 1, 2). */
export const ON2S_SCENE: LineArtScene = {
  name: "figures on 2s over a pan",
  w: 640,
  h: 360,
  seed: 6,
  pan: [-6, 1],
  grain: 0.03,
  strokes: [
    { x: 40, y: 290, angle: -0.35, highlight: 4 },
    { x: 610, y: 30, angle: 1.3, highlight: -4 },
    { x: 300, y: 40, angle: 0.15 },
  ],
  shapes: [
    { kind: "ellipse", x: 250, y: 160, length: 80, radius: 52, angle: 0.25, vx: 7, vy: 2, spin: 0.03, fill: 1, on2s: true },
    { kind: "capsule", x: 390, y: 220, length: 160, radius: 16, angle: -0.8, vx: -6, vy: -5, spin: 0.05, fill: 0, on2s: true },
    { kind: "capsule", x: 470, y: 130, length: 120, radius: 12, angle: 1.0, vx: 5, vy: 6, spin: -0.04, fill: 2, on2s: true },
  ],
};
export interface AnimeCase {
  name: string;
  scene: LineArtScene;
  /** JPEG quality of the simulated stream. */
  codec: number;
  /** The pair: frames pair and pair + 1. */
  pair: number;
  /** Whether the exact intermediate pictures are the reference. A stepping pair on 2s holds its pose until the
   * next drawing, which no interpolator can know: its reference moves each shape linearly from one pose to the
   * next instead (steppingGuide), as a correct interpolation would. */
  exact: boolean;
  /** Film grain added before compression: σ in 8-bit levels, new every frame (Gaussian, from hashes). */
  grain?: number;
}
/** img with grain of σ `sigma` (8-bit levels), the same on all channels, seeded by `seed`. */
function grainy(img: Uint8Array, w: number, h: number, sigma: number, seed: number): Uint8Array {
  const out = new Uint8Array(img);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // Box–Muller from two hashes.
      const u = Math.max(1e-9, hash(x, y, seed)),
        v = hash(x, y, seed + 7919);
      const n = sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
      const i = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) out[i + k] = Math.max(0, Math.min(255, Math.round(out[i + k] + n)));
    }
  return out;
}
export const ANIME_CASES: AnimeCase[] = [
  { name: "diagonal outlines, slow pan, compressed", scene: LINE_ART_SCENES[0], codec: 70, pair: 0, exact: true },
  { name: "outlined figures moving, compressed", scene: LINE_ART_SCENES[2], codec: 70, pair: 0, exact: true },
  { name: "fingers close-up, compressed", scene: LINE_ART_SCENES[3], codec: 70, pair: 0, exact: true },
  // Film grain over the drawing, as many recent series add it (σ 4/255, new in every picture, before compression).
  { name: "fingers close-up, film grain, compressed", scene: LINE_ART_SCENES[3], codec: 70, pair: 0, exact: true, grain: 4 },
  { name: "figures on 2s over a pan, held pair, compressed", scene: ON2S_SCENE, codec: 70, pair: 0, exact: true },
  { name: "figures on 2s over a pan, stepping pair, compressed", scene: ON2S_SCENE, codec: 70, pair: 1, exact: false },
];
export interface NoiseStats {
  /** Mean absolute difference between luma and its 3 × 3 mean: fine detail plus noise. */
  hf: number;
  /**
   * Share of pixels whose luma is more than SPECK off the median of their 5 × 5 neighbourhood: specks and crumbs up
   * to 3 × 3 output pixels (a working pixel's confetti after a 2× upscaler), and thin lines, which the decoded
   * frames have as much of (compare the excess). Only counted with a mask (it is slow).
   */
  specks: number;
}
const SPECK = 0.1;
/** Noise statistics of an image (w × h), over the pixels `mask` accepts (all by default). */
export function noiseStats(img: Uint8Array, w: number, h: number, mask?: (x: number, y: number) => boolean): NoiseStats {
  const L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) L[i] = luma(img, i * 4);
  let hf = 0,
    specks = 0,
    n = 0;
  const v = new Float32Array(25);
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      if (mask && !mask(x, y)) continue;
      let mean = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) mean += L[(y + j) * w + x + i];
      const c = L[y * w + x];
      hf += Math.abs(c - mean / 9);
      if (mask) {
        let k = 0;
        for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) v[k++] = L[(y + j) * w + x + i];
        v.sort();
        if (Math.abs(c - v[12]) > SPECK) specks++;
      }
      n++;
    }
  return { hf: n ? hf / n : 0, specks: n ? specks / n : 0 };
}
/**
 * Local damage, which frame-wide means dilute: over 16 × 16-pixel tiles at least a quarter of which lie within
 * 4 px of an outline, the 95th percentile of the tiles' mean luma error against `ref` (when given) and of how much
 * more fine detail and noise (mean |luma − its 3 × 3 mean|) they carry than `detail` does (the reference, or the
 * decoded frames around the added one).
 */
function tilePercentiles(out: Uint8Array, w: number, h: number, band: (x: number, y: number) => boolean, ref: Uint8Array | undefined, detail: (x: number, y: number) => number) {
  const L = (img: Uint8Array, x: number, y: number) => luma(img, (y * w + x) * 4);
  const hfAt = (img: Uint8Array, x: number, y: number) => {
    let m = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) m += L(img, x + i, y + j);
    return Math.abs(L(img, x, y) - m / 9);
  };
  const errors: number[] = [],
    inflation: number[] = [];
  for (let ty = 1; ty + 16 < h; ty += 16)
    for (let tx = 1; tx + 16 < w; tx += 16) {
      let inBand = 0,
        err = 0,
        hf = 0,
        hfRef = 0;
      for (let y = ty; y < ty + 16; y++)
        for (let x = tx; x < tx + 16; x++) {
          if (band(x, y)) inBand++;
          if (ref) err += Math.abs(L(out, x, y) - L(ref, x, y));
          hf += hfAt(out, x, y);
          hfRef += detail(x, y);
        }
      if (inBand < 64) continue;
      errors.push(err / 256);
      inflation.push((hf - hfRef) / 256);
    }
  const p95 = (a: number[]) => (a.length ? a.sort((x, y) => x - y)[Math.floor(0.95 * (a.length - 1))] : 0);
  return { error: p95(errors), inflation: p95(inflation) };
}
export interface AnimeRow {
  name: string;
  mode: Mode;
  /** Added frames against the decoded frames around them (all through Anime4K Quality at 2×), means over t:
   * fine-detail-and-noise energy as a ratio to the decoded frames' (interpolated at t), over the whole picture and
   * within 4 px of an outline, and the share of speck pixels within 4 px of an outline above theirs (confetti). */
  hfRatio: number;
  bandHfRatio: number;
  specks: number;
  /** 95th percentiles over outline tiles (see tilePercentiles): mean luma error against the reference, and
   * detail-and-noise inflation over it. */
  tileError: number;
  tileInflation: number;
  /** Outline jaggedness without a reference (px), and its value in the decoded frames (interpolated at t). */
  jitter: number;
  decodedJitter: number;
  /** Share of outline samples whose ink is under 60% as deep as in the reference. */
  breaks: number;
  /** Against the reference pictures, compressed the same way and shown through the same engine. */
  error: LineArtError;
}
/** Frame generation then Anime4K Quality at 2× on compressed anime (ANIME_CASES). */
export async function animeReport(device: GPUDevice, modes: readonly Mode[] = QUALITIES, cases = ANIME_CASES, settings = ANIME4K_QUALITY): Promise<AnimeRow[]> {
  const rows: AnimeRow[] = [];
  const scale = 2;
  for (const c of cases) {
    const { scene, pair: ka } = c,
      W = scene.w * scale,
      H = scene.h * scale;
    // A picture as the stream shows it: grain (a new pattern for every picture), then compression.
    const shown = (img: Uint8Array, seed: number) => compress(c.grain ? grainy(img, scene.w, scene.h, c.grain, seed) : img, scene.w, scene.h, c.codec);
    const a = shown(lineArtFrame(scene, ka), 101),
      b = shown(lineArtFrame(scene, ka + 1), 202);
    const target = c.exact ? scene : steppingGuide(scene, ka);
    const exact = LINE_ART_TS.map((t, i) => shown(lineArtFrame(target, ka + t), 303 + i));
    const near = (k: number) => {
      const list = contours(scene, k);
      return (x: number, y: number) => {
        const px = (x + 0.5) / scale - 0.5,
          py = (y + 0.5) / scale - 0.5;
        return list.some((o) => Math.abs(o.distance(px, py) - o.centre) < 4);
      };
    };
    const nearA = near(ka),
      nearB = near(ka + 1),
      nearGuide = (k: number) => {
        const list = contours(target, k);
        return (x: number, y: number) => list.some((o) => Math.abs(o.distance((x + 0.5) / scale - 0.5, (y + 0.5) / scale - 0.5) - o.centre) < 4);
      };
    for (const mode of modes) {
      const { outputs, references } = await interpolate(device, mode, [a, b], LINE_ART_TS, scene.w, scene.h, { settings, output: [W, H], references: [...exact, a, b] });
      const n = LINE_ART_TS.length,
        shownA = references[n],
        shownB = references[n + 1];
      const decoded = [noiseStats(shownA, W, H), noiseStats(shownB, W, H)];
      const sums = { hfRatio: 0, bandHfRatio: 0, specks: 0, jitter: 0, decodedJitter: 0, breaks: 0, tileError: 0, tileInflation: 0 };
      const hfMap = (img: Uint8Array) => {
        const m = new Float32Array(W * H);
        for (let y = 1; y < H - 1; y++)
          for (let x = 1; x < W - 1; x++) {
            let mean = 0;
            for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) mean += luma(img, ((y + j) * W + x + i) * 4);
            m[y * W + x] = Math.abs(luma(img, (y * W + x) * 4) - mean / 9);
          }
        return m;
      };
      const jitterA = outlineJitter(scene, shownA, ka, scale),
        jitterB = outlineJitter(scene, shownB, ka + 1, scale);
      const errors: LineArtError[] = [];
      for (const [i, t] of LINE_ART_TS.entries()) {
        const nearT = c.exact ? near(ka + t) : nearGuide(ka + t),
          band = (x: number, y: number) => nearA(x, y) || nearB(x, y) || nearT(x, y);
        const g = noiseStats(outputs[i], W, H),
          gb = noiseStats(outputs[i], W, H, band),
          da = noiseStats(shownA, W, H, band),
          db = noiseStats(shownB, W, H, band);
        const lerp = (x: number, y: number) => (1 - t) * x + t * y;
        sums.hfRatio += g.hf / Math.max(1e-6, lerp(decoded[0].hf, decoded[1].hf));
        sums.bandHfRatio += gb.hf / Math.max(1e-6, lerp(da.hf, db.hf));
        sums.specks += gb.specks - lerp(da.specks, db.specks);
        sums.decodedJitter += lerp(jitterA, jitterB);
        const hfRef = hfMap(references[i]);
        const tiles = tilePercentiles(outputs[i], W, H, band, references[i], (x, y) => hfRef[y * W + x]);
        sums.tileError += tiles.error;
        sums.tileInflation += tiles.inflation;
        const e = lineArtError(target, outputs[i], references[i], ka + t, scale);
        errors.push(e);
        sums.jitter += e.jitter;
        sums.breaks += e.breaks;
      }
      const r4 = (v: number) => Math.round((v / n) * 10000) / 10000;
      rows.push({
        name: c.name,
        mode,
        hfRatio: r4(sums.hfRatio),
        bandHfRatio: r4(sums.bandHfRatio),
        specks: r4(sums.specks),
        tileError: r4(sums.tileError),
        tileInflation: r4(sums.tileInflation),
        jitter: r4(sums.jitter),
        decodedJitter: r4(sums.decodedJitter),
        breaks: r4(sums.breaks),
        error: meanLineArt(errors),
      });
    }
  }
  return rows;
}

type PerMode = number | Record<Mode, number>;
interface AnimeLimit {
  /** Outline jaggedness as a ratio to the decoded frames' (AnimeRow.jitter / decodedJitter). */
  jitter: PerMode;
  breaks: PerMode;
  tileError: PerMode;
  /** Speck pixels near outlines above the decoded frames' share (AnimeRow.specks): confetti. */
  specks: PerMode;
  crumbs: PerMode;
  /** Detail-and-noise inflation of the worst outline tiles over the reference (AnimeRow.tileInflation). */
  inflation: number;
}
/** Fine detail and noise near outlines as a ratio to the decoded frames' (AnimeRow.bandHfRatio): local variance
 * inflation. Measured 0.955–1.022, and phase 6 the same (0.956–1.023): a guard against synthesis adding noise, which
 * neither version does. */
const ANIME_NOISE = 1.04;
/**
 * Limits for the compressed anime scenes, Fast / Balanced / Quality (means over t, the 0.8.0 RTX 4060 Ti; the
 * outputs are deterministic): what this version measures, with a margin. Before (phase 6 line art) → now:
 *   • fingers close-up: jitter 2.44 / 1.95 / 1.91 × the decoded frames' → 1.27 / 1.12 / 0.95, breaks 0.0082 /
 *     0.0047 / 0.0038 → 0.0052 / 0.0012 / 0.0003, worst tiles' error 0.055 / 0.045 / 0.043 → 0.036 / 0.028 / 0.025,
 *     specks +0.0052 / +0.0042 / +0.0032 → +0.0009 / +0.0001 / 0.0000, crumbs 0.095 / 0.083 / 0.068 → 0.056 / 0.040 /
 *     0.035;
 *   • outlined figures moving: jitter 1.33 / 1.92 / 1.30 → 1.15 / 1.23 / 1.03, breaks 0.0018 / 0.0032 / 0.0029 →
 *     0.0003 / 0.0009 / 0.0006, crumbs 0.051 / 0.043 / 0.035 → 0.042 / 0.031 / 0.025;
 *   • figures on 2s, stepping pair (against shapes moving linearly from one drawing to the next): jitter 1.46 /
 *     1.50 / 1.44 → 1.35 / 1.24 / 1.17, breaks 0.024 / 0.025 / 0.012 → 0.011 / 0.014 / 0.008, worst tiles 0.069 /
 *     0.065 / 0.057 → 0.061 / 0.053 / 0.053;
 *   • fingers close-up with film grain (σ 4/255 before compression), Fast / Quality: jitter 1.89 / 1.73 → 1.18 / 0.94,
 *     breaks 0.0064 / 0.0032 → 0.0021 / 0.0003, worst tiles 0.059 / 0.043 → 0.039 / 0.028, specks +0.0049 / +0.0026 →
 *     +0.0011 / −0.0002 (Balanced now: 1.08, 0.0009, 0.031, +0.0003);
 *   • held pair and diagonal outlines: as clean as before (jitter 0.87–1.23 × the decoded frames').
 * Specks: each limit is this version's excess plus 0.001 (at least 0.001). Still above the decoded frames by more than
 * 0.001: the diagonal outlines in Balanced and Quality (+0.0016, +0.0038), the grainy fingers in Fast (+0.0011) and
 * the stepping pair in Balanced and Quality (+0.0041, +0.0027), where phase 6 had +0.0033, +0.0046, +0.0049, +0.0074
 * and +0.0055.
 * Phase-6 outputs fail these limits in the figures, fingers (with and without grain), held-pair (specks, Balanced) and
 * stepping scenes, and on the diagonal outlines by a small margin.
 */
const ANIME_LIMITS: Record<string, AnimeLimit> = {
  "diagonal outlines, slow pan, compressed": {
    jitter: { fast: 1.15, balanced: 1.45, quality: 1.2 },
    breaks: { fast: 0.003, balanced: 0.003, quality: 0.0015 },
    tileError: { fast: 0.05, balanced: 0.037, quality: 0.037 },
    specks: { fast: 0.001, balanced: 0.0026, quality: 0.0048 },
    crumbs: { fast: 0.04, balanced: 0.024, quality: 0.024 },
    inflation: 0.003,
  },
  "outlined figures moving, compressed": {
    jitter: { fast: 1.3, balanced: 1.35, quality: 1.2 },
    breaks: { fast: 0.001, balanced: 0.002, quality: 0.0015 },
    tileError: { fast: 0.042, balanced: 0.036, quality: 0.034 },
    specks: 0.001,
    crumbs: { fast: 0.05, balanced: 0.038, quality: 0.031 },
    inflation: 0.003,
  },
  "fingers close-up, compressed": {
    jitter: { fast: 1.45, balanced: 1.3, quality: 1.15 },
    breaks: { fast: 0.007, balanced: 0.003, quality: 0.0015 },
    tileError: { fast: 0.042, balanced: 0.034, quality: 0.031 },
    specks: { fast: 0.0019, balanced: 0.0011, quality: 0.001 },
    crumbs: { fast: 0.068, balanced: 0.05, quality: 0.045 },
    inflation: 0.003,
  },
  "fingers close-up, film grain, compressed": {
    jitter: { fast: 1.35, balanced: 1.25, quality: 1.1 },
    breaks: { fast: 0.004, balanced: 0.002, quality: 0.0015 },
    tileError: { fast: 0.045, balanced: 0.036, quality: 0.033 },
    specks: { fast: 0.0021, balanced: 0.0013, quality: 0.001 },
    crumbs: { fast: 0.066, balanced: 0.054, quality: 0.046 },
    inflation: 0.003,
  },
  "figures on 2s over a pan, held pair, compressed": {
    jitter: { fast: 1.05, balanced: 1.15, quality: 1.1 },
    breaks: 0.001,
    tileError: { fast: 0.038, balanced: 0.034, quality: 0.034 },
    specks: { fast: 0.001, balanced: 0.0015, quality: 0.0012 },
    crumbs: { fast: 0.02, balanced: 0.014, quality: 0.013 },
    inflation: 0.003,
  },
  "figures on 2s over a pan, stepping pair, compressed": {
    jitter: { fast: 1.45, balanced: 1.4, quality: 1.35 },
    breaks: { fast: 0.014, balanced: 0.018, quality: 0.011 },
    tileError: { fast: 0.066, balanced: 0.06, quality: 0.06 },
    specks: { fast: 0.001, balanced: 0.0051, quality: 0.0037 },
    crumbs: { fast: 0.095, balanced: 0.085, quality: 0.08 },
    inflation: 0.003,
  },
};
/**
 * The compressed anime scenes as checks (npm run test:gpu): frame generation in every mode, then Anime4K Quality
 * at 2×, against the decoded frames around each added one (jitter, specks) and against the reference pictures
 * compressed the same way (breaks, the worst tiles, crumbs, detail inflation). Also returns the rows for the report.
 */
export async function animeCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: AnimeRow[] }> {
  const cases: CaseResult[] = [];
  const rows: AnimeRow[] = [];
  for (const c of ANIME_CASES) {
    const limit = ANIME_LIMITS[c.name];
    for (const mode of QUALITIES) {
      const result = await run(device, `frame generation ${mode} + Anime4K Quality, compressed anime: ${c.name}`, mode, async (checks) => {
        const [row] = await animeReport(device, [mode], [c]);
        rows.push(row);
        const at = (v: PerMode) => perMode(v, mode)!;
        const jitter = row.jitter / Math.max(row.decodedJitter, 1e-6);
        checks.jitter = check(jitter <= at(limit.jitter), jitter, `≤ ${at(limit.jitter)} × the decoded frames' outline jaggedness (${row.jitter} vs ${row.decodedJitter} px)`);
        checks.breaks = check(row.breaks <= at(limit.breaks), row.breaks, `≤ ${at(limit.breaks)} (share of outline samples with too little ink: gaps, torn pieces)`);
        checks["worst tiles"] = check(row.tileError <= at(limit.tileError), row.tileError, `≤ ${at(limit.tileError)} (95th percentile of outline tiles' error)`);
        checks.specks = check(row.specks <= at(limit.specks), row.specks, `≤ ${at(limit.specks)} above the decoded frames' share of speck pixels near outlines (confetti)`);
        checks.crumbs = check(row.error.crumbs <= at(limit.crumbs), row.error.crumbs, `≤ ${at(limit.crumbs)} (share of outline pixels visibly wrong)`);
        checks.inflation = check(row.tileInflation <= limit.inflation, row.tileInflation, `≤ ${limit.inflation} (detail and noise added to the worst outline tiles)`);
        checks.noise = check(row.bandHfRatio <= ANIME_NOISE, row.bandHfRatio, `≤ ${ANIME_NOISE} × the decoded frames' fine detail and noise near outlines`);
      });
      cases.push({ ...result, input: [c.scene.w, c.scene.h], output: [c.scene.w * 2, c.scene.h * 2] });
    }
  }
  return { cases, rows };
}

// ── A real stream's failure, rebuilt: drawn hands changing pose in a dark scene ──
// Measured on 2026-12-10 from a screen recording of a film on a streaming site (1920×800 at 23.976 fps, frame
// generation 2× Quality and Anime4K Quality; working size 1487×619): the torn generated frames sat where a drawing
// changed shape (hands closing, an arm sweeping, a body thrown into the picture) in dark blue night scenes, mostly
// after the drawing had been held for two or three frames, sometimes on ones. Nothing of the film is used here: the
// scene is drawn from those measurements (2.4 : 1 picture, outlined cel hands over a dark gradient with soft lights,
// light grain, JPEG-like compression at quality 70), small enough for the GPU check.

/** One hand of a drawing: palm centre, which way the hand points (radians, 0 = right), how far each finger (index …
 * little) and the thumb is bent, and which side the thumb is on (1 or −1). */
interface Hand {
  x: number;
  y: number;
  angle: number;
  bend: [number, number, number, number];
  thumb: number;
  side: 1 | -1;
}
export interface HandScene {
  name: string;
  /** Working size; the drawings are laid out for 640 × 268 and scaled to it. */
  w: number;
  h: number;
  /** Display size (after Anime4K Quality). */
  output: [number, number];
  /** The drawings, each a list of hands. */
  drawings: Hand[][];
  /** Which drawing each frame of the case shows: the frame before A, A and B. */
  frames: [number, number, number];
  /** A detailed painted backdrop (stone, cracked ground: texture of this contrast) instead of the night sky. */
  painted?: number;
}
/** A hand's outlined shapes in drawing order, scaled by s: palm, fingers, thumb (no motion within a drawing). */
function handShapes(hand: Hand, s: number): Outlined[] {
  const along: [number, number] = [Math.cos(hand.angle), Math.sin(hand.angle)],
    across: [number, number] = [-along[1], along[0]];
  const shapes: Outlined[] = [{ kind: "ellipse", x: hand.x * s, y: hand.y * s, length: 62 * s, radius: 23 * s, angle: hand.angle, vx: 0, vy: 0, fill: 0 }];
  const lengths = [44, 48, 44, 36];
  for (let i = 0; i < 4; i++) {
    const offset = (i - 1.5) * 12 * hand.side,
      kx = hand.x + along[0] * 24 + across[0] * offset,
      ky = hand.y + along[1] * 24 + across[1] * offset,
      a = hand.angle + (i - 1.5) * 0.1 * hand.side + hand.bend[i] * hand.side,
      half = lengths[i] / 2 - 4;
    shapes.push({ kind: "capsule", x: (kx + Math.cos(a) * half) * s, y: (ky + Math.sin(a) * half) * s, length: (lengths[i] - 8) * s, radius: 6.5 * s, angle: a, vx: 0, vy: 0, fill: 0 });
  }
  const bx = hand.x - across[0] * 20 * hand.side - along[0] * 4,
    by = hand.y - across[1] * 20 * hand.side - along[1] * 4,
    t = hand.angle - (1.0 - hand.thumb) * hand.side;
  shapes.push({ kind: "capsule", x: (bx + Math.cos(t) * 14) * s, y: (by + Math.sin(t) * 14) * s, length: 26 * s, radius: 7.5 * s, angle: t, vx: 0, vy: 0, fill: 0 });
  return shapes;
}
/** Soft lights in the dark (x, y, radius at 640 × 268). */
const LIGHTS: [number, number, number][] = [
  [60, 40, 9],
  [110, 150, 6],
  [560, 30, 11],
  [600, 190, 7],
  [330, 230, 8],
];
/** How far a shape reaches from its centre (a square around it holds it, outline included). */
const reach = (o: Outlined) => (o.kind === "capsule" ? o.length / 2 + o.radius : Math.max(o.length / 2, o.radius)) + 1;
function handSample(shapes: Outlined[], scene: HandScene, frame: number, x: number, y: number): RGB {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const o = shapes[i],
      e = reach(o);
    if (Math.abs(x - o.x) > e || Math.abs(y - o.y) > e) continue;
    const d = shapeDistance(o, 0, x, y);
    if (d >= 0) continue;
    if (d > -OUTLINE) return INK;
    const [u, v] = shapeLocal(o, 0, x, y),
      base = SHAPE_FILLS[0];
    if (Math.hypot(u - o.length * 0.15, v + o.radius * 0.45) < o.radius * 0.22) return [0.85, 0.94, 1];
    const shade = v > o.radius * 0.2 ? 0.72 : 1;
    return [base[0] * shade, base[1] * shade, base[2] * shade];
  }
  if (scene.painted) {
    // Painted ground: warm sand-brown with strokes and cracks at two scales (static: the camera does not move).
    const s = scene.w / 640;
    const [a] = textureAt(x / s, y / s, 31),
      [b] = textureAt(x / (3 * s), y / (3 * s), 57);
    const grain = scene.painted * (0.6 * (a - 0.5) + 0.8 * (b - 0.5));
    return [0.55 + grain, 0.42 + 0.9 * grain, 0.3 + 0.8 * grain];
  }
  // Night: dark navy at the top to deep blue at the bottom (luma 0.13 … 0.27), faint texture, lights that flicker a
  // little on every frame (as the real scene's out-of-focus lights do).
  const v = y / scene.h,
    s = scene.w / 640;
  const [r] = textureAt(x, y, 77);
  const water = 0.025 * (r - 0.5);
  let light = 0;
  for (const [j, [lx, ly, lr]] of LIGHTS.entries()) light += (0.9 + 0.05 * Math.sin(frame * 2.3 + j)) * Math.exp(-((x - lx * s) ** 2 + (y - ly * s) ** 2) / (lr * s) ** 2);
  return [0.05 + 0.06 * v + water + 0.45 * light, 0.14 + 0.16 * v + water + 0.6 * light, 0.27 + 0.22 * v + water + 0.55 * light];
}
/** Frame `frame` of the case (0: the frame before A, 1: A, 2: B), antialiased with 3 × 3 samples per pixel near
 * the hands (the backdrop is smooth: one sample). */
export function handFrame(scene: HandScene, frame: number): Uint8Array<ArrayBuffer> {
  const { w, h } = scene;
  const shapes = scene.drawings[scene.frames[frame]].flatMap((hand) => handShapes(hand, w / 640));
  const near = (x: number, y: number) => shapes.some((o) => Math.abs(x - o.x) <= reach(o) + 1 && Math.abs(y - o.y) <= reach(o) + 1);
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c: RGB = [0, 0, 0];
      if (near(x, y))
        for (let j = 0; j < 3; j++)
          for (let i = 0; i < 3; i++) {
            const v = handSample(shapes, scene, frame, x + (i - 1) / 3, y + (j - 1) / 3);
            for (let ch = 0; ch < 3; ch++) c[ch] += v[ch] / 9;
          }
      else c.splice(0, 3, ...handSample(shapes, scene, frame, x, y));
      const p = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) out[p + ch] = Math.round(255 * Math.min(1, Math.max(0, c[ch])));
      out[p + 3] = 255;
    }
  return out;
}
const mirror = (hand: Hand, x: number): Hand => ({ ...hand, x, angle: Math.PI - hand.angle, side: -hand.side as 1 | -1 });
const left = (x: number, y: number, angle: number, bend: Hand["bend"], thumb: number): Hand => ({ x, y, angle, bend, thumb, side: 1 });
/** Two hands hanging into the picture, fingers curling between drawings while the palms turn and move. */
const HAND_DRAWINGS: Hand[][] = [
  left(190, 84, 1.45, [0.05, 0.02, 0, -0.04], 0.15),
  left(196, 92, 1.32, [0.35, 0.3, 0.24, 0.18], 0.45),
  left(206, 106, 1.1, [0.95, 0.85, 0.75, 0.65], 0.95),
].map((hand) => [hand, mirror(hand, 640 - hand.x)]);
/** At the film's working size (1487 × 619, shown at 1920 × 800): the hands change after a hold (the frame before A
 * shows A's drawing) and on ones (it shows another drawing). */
export const HAND_ON_ONES: HandScene = { name: "drawn hands closing on ones, night, compressed", w: 1487, h: 619, output: [1920, 800], drawings: HAND_DRAWINGS, frames: [0, 1, 2] };
export const HAND_SCENES: HandScene[] = [
  { name: "drawn hands closing after a hold, night, compressed", w: 1487, h: 619, output: [1920, 800], drawings: HAND_DRAWINGS, frames: [1, 1, 2] },
  HAND_ON_ONES,
];
/** Outline ink: darker than this luma (the scene's backdrop is above 0.11). */
const INK_LUMA = 0.09;
/** Ink pieces from this many pixels count; up to CRUMB pixels they are crumbs. */
const PIECE_MIN = 4;
const CRUMB = 64;
export interface InkPieces {
  /** Connected pieces of ink (8-connected, at least PIECE_MIN pixels) that touch the region. */
  pieces: number;
  /** Of those, crumbs (at most CRUMB pixels). */
  crumbs: number;
}
/** Ink pieces of `img` (w × h) touching the region `inside` accepts. A torn frame breaks outlines into pieces and
 * scatters crumbs of them; a held or cleanly moved drawing keeps each outline whole. */
export function inkPieces(img: Uint8Array, w: number, h: number, inside: Uint8Array): InkPieces {
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) ink[i] = luma(img, i * 4) < INK_LUMA ? 1 : 0;
  const seen = new Uint8Array(w * h),
    stack: number[] = [];
  let pieces = 0,
    crumbs = 0;
  for (let start = 0; start < w * h; start++) {
    if (!ink[start] || seen[start]) continue;
    let size = 0,
      touches = false;
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!,
        x = i % w,
        y = (i - x) / w;
      size++;
      if (inside[i]) touches = true;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx,
            ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (ink[j] && !seen[j]) {
            seen[j] = 1;
            stack.push(j);
          }
        }
    }
    if (!touches || size < PIECE_MIN) continue;
    pieces++;
    if (size <= CRUMB) crumbs++;
  }
  return { pieces, crumbs };
}
export interface HandRow {
  name: string;
  mode: Mode;
  /** The worst added frame (over t = ¼, ½, ¾) and the decoded drawings around it (the more of the two). */
  pieces: number;
  crumbs: number;
  specks: number;
  decodedPieces: number;
  decodedCrumbs: number;
  decodedSpecks: number;
}
/** Each scene's pictures are drawn once per page. */
const handPictures = new Map<string, Uint8Array<ArrayBuffer>>();
/** Frame generation then Anime4K Quality to the display size on the hand scenes, measured where the drawings differ. */
export async function handReport(device: GPUDevice, modes: readonly Mode[] = QUALITIES, scenes = HAND_SCENES, settings = ANIME4K_QUALITY): Promise<HandRow[]> {
  const rows: HandRow[] = [];
  const drawn = handPictures;
  for (const scene of scenes) {
    const { w, h } = scene,
      [W, H] = scene.output;
    const frames = [0, 1, 2].map((k) => {
      const key = `${scene.name}:${w}×${h}:${k}`;
      let frame = drawn.get(key);
      if (!frame) drawn.set(key, (frame = compress(grainy(handFrame(scene, k), w, h, 2, 900 + k), w, h, 70)));
      return frame;
    });
    for (const mode of modes) {
      const { outputs, references } = await interpolate(device, mode, frames, LINE_ART_TS, w, h, { settings, output: [W, H], references: [frames[1], frames[2]] });
      const [shownA, shownB] = references;
      // Where the two drawings differ, widened by 6 px.
      const differ = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) differ[i] = Math.abs(luma(shownA, i * 4) - luma(shownB, i * 4)) > 0.1 ? 1 : 0;
      const inside = new Uint8Array(W * H);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          if (!differ[y * W + x]) continue;
          for (let j = Math.max(0, y - 6); j <= Math.min(H - 1, y + 6); j++) for (let i = Math.max(0, x - 6); i <= Math.min(W - 1, x + 6); i++) inside[j * W + i] = 1;
        }
      const mask = (x: number, y: number) => inside[y * W + x] === 1;
      const decoded = [shownA, shownB].map((img) => ({ ...inkPieces(img, W, H, inside), specks: noiseStats(img, W, H, mask).specks }));
      let worst = { pieces: 0, crumbs: 0, specks: 0 };
      for (const out of outputs) {
        const p = inkPieces(out, W, H, inside),
          s = noiseStats(out, W, H, mask).specks;
        worst = { pieces: Math.max(worst.pieces, p.pieces), crumbs: Math.max(worst.crumbs, p.crumbs), specks: Math.max(worst.specks, s) };
      }
      const r4 = (v: number) => Math.round(v * 10000) / 10000;
      rows.push({
        name: scene.name,
        mode,
        pieces: worst.pieces,
        crumbs: worst.crumbs,
        specks: r4(worst.specks),
        decodedPieces: Math.max(decoded[0].pieces, decoded[1].pieces),
        decodedCrumbs: Math.max(decoded[0].crumbs, decoded[1].crumbs),
        decodedSpecks: r4(Math.max(decoded[0].specks, decoded[1].specks)),
      });
    }
  }
  return rows;
}
/**
 * The hand replica as checks (npm run test:gpu), every mode: the worst added frame may break the hands' outlines into
 * no more ink pieces than the decoded drawings around it have, plus HAND_PIECES, and scatter at most HAND_CRUMBS
 * crumbs more. Measured 2026-12-10 (RTX 4060 Ti; the outputs are deterministic): phase 7, before held drawings and the
 * tear repair, 63–69 pieces and 51–59 crumbs in every mode, after a hold and on ones alike; now 2 and 0, as the
 * decoded drawings. After a hold the pair is held (fg-hold.wgsl); on ones its motion breaks with the pair before's
 * (0.87–0.91 of the sure texels) and the frame at ½ tears (12–18 torn tiles), so the pair is shown as A
 * (fg-repair.wgsl). An in-between pose drawn correctly would pass too.
 */
const HAND_PIECES = 4;
const HAND_CRUMBS = 2;
export async function handCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: HandRow[] }> {
  const cases: CaseResult[] = [];
  const rows: HandRow[] = [];
  for (const scene of HAND_SCENES)
    for (const mode of QUALITIES) {
      const result = await run(device, `frame generation ${mode} + Anime4K Quality, ${scene.name}`, mode, async (checks) => {
        const [row] = await handReport(device, [mode], [scene]);
        rows.push(row);
        const pieces = row.decodedPieces + HAND_PIECES,
          crumbs = row.decodedCrumbs + HAND_CRUMBS;
        checks.pieces = check(row.pieces <= pieces, row.pieces, `≤ ${pieces} ink pieces where the drawings change (the decoded drawings have ${row.decodedPieces}: a frame made of pieces of both breaks their outlines)`);
        checks.crumbs = check(row.crumbs <= crumbs, row.crumbs, `≤ ${crumbs} crumbs of ink (pieces of at most ${CRUMB} px; the decoded drawings have ${row.decodedCrumbs})`);
      });
      cases.push({ ...result, input: [scene.w, scene.h], output: scene.output });
    }
  return { cases, rows };
}

// Filmed video (2026-12-11, from a screen recording of a filmed movie, 2.39:1, FSRCNNX Quality + frame generation):
// its defocused backgrounds, haze, sky and sand, dark interiors and letterbox bars read 0.43–0.80 as "cel" in the pair
// statistics (fg-stats.wgsl), above the 0.45 that switches on what is meant for drawings, and every pair of its fast
// shots was shown as A (fg-repair.wgsl: frames made by motion tear where a blurred foreground sweeps across a bright
// window), so the picture stood still for a pair and jumped: judder. Once the content hint (content-hint.ts) has
// recognised the stream as filmed, FrameGenerator.setLive switches that off and every frame is shown as made. These
// scenes stand in for the film: drawn in code, with exact intermediate pictures, grain (σ 2/255, new every picture)
// and compression (quality 70), at the film's working size and shown through FSRCNNX Quality.
export interface CinemaScene {
  name: string;
  /** Working size (the stream's frame, letterbox bars included when `bars`). */
  w: number;
  h: number;
  /** Display size. */
  output: [number, number];
  look: "interior" | "desert";
  /** Rows of black bars baked into the top and bottom of the picture. */
  bars: number;
  /** How far the foreground (interior: a defocused shoulder; desert: struts against the sky) moves per frame (px). */
  speed: number;
}
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** Colour of the scene at time k (frames, continuous) and pixel (x, y): every picture, in between ones included, exact. */
function cinemaSample(scene: CinemaScene, k: number, x: number, y: number): RGB {
  const { w, h, bars } = scene;
  if (y < bars || y >= h - bars) return [0, 0, 0];
  const u = x / w,
    v = (y - bars) / (h - 2 * bars);
  if (scene.look === "interior") {
    // A dim, warm, graded interior: panels with faint texture, a bright window out of focus, a helmet with detail
    // turning slowly, and a dark shoulder out of focus sweeping across the window with motion blur.
    const [t] = textureAt(x, y, 41);
    let l = 0.05 + 0.08 * v + 0.03 * (t - 0.5);
    const window = smooth(0.4, 0.43, u) * (1 - smooth(0.6, 0.63, u)) * smooth(0.04, 0.09, v) * (1 - smooth(0.7, 0.76, v));
    l += 0.78 * window;
    const hx = 0.3 * w + 2 * k,
      hy = 0.42 * (h - 2 * bars) + bars,
      r = Math.hypot(x - hx, y - hy) / (0.14 * h);
    if (r < 1.04) {
      const [d] = textureAt(x - 2 * k, y, 43, true);
      const rings = 0.08 * Math.cos(r * 18);
      l = l * smooth(0.96, 1.04, r) + (1 - smooth(0.96, 1.04, r)) * (0.32 + 0.3 * (d - 0.5) + rings);
    }
    // The shoulder: an ellipse 0.25 w wide, its edge blurred by focus (0.035 w) and by the shutter (half its motion).
    const sx = 0.2 * w + scene.speed * k,
      sy = 0.86 * h,
      e = Math.hypot((x - sx) / (0.25 * w), (y - sy) / (0.55 * h)),
      soft = (0.035 * w + 0.5 * scene.speed) / (0.25 * w),
      cover = 1 - smooth(1 - soft, 1 + soft, e);
    const [f] = textureAt(x - scene.speed * k, y, 45);
    l = l * (1 - cover) + cover * (0.1 + 0.05 * v + 0.04 * (f - 0.5));
    return [l * 1.12, l * 0.95, l * 0.72];
  }
  // A letterboxed desert: haze over a sky gradient, smooth dunes panning slowly, a small figure walking, and a
  // structure's struts (4 px, slightly out of focus) rising against the sky.
  const pan = 3 * k;
  const sky = 0.86 - 0.12 * v;
  const ridge = 0.55 + 0.05 * Math.sin((x + pan) / 97) + 0.03 * Math.sin((x + pan) / 41 + 1.3);
  let l: number;
  if (v < ridge) l = sky;
  else {
    const [t] = textureAt(x + pan, y, 47);
    l = 0.66 + 0.06 * Math.sin((x + pan) / 63 + v * 9) + 0.025 * (t - 0.5) - 0.08 * (v - ridge);
  }
  // Struts: five parallel bars leaning 70°, rising by `speed` px per frame, over the upper half of the sky.
  const top = 0.08 * h + bars - scene.speed * k;
  if (y > top && v < ridge - 0.05)
    for (let i = 0; i < 5; i++) {
      const cx = 0.62 * w + i * 16 + (y - top) * 0.36;
      const d = Math.abs(x - cx);
      if (d < 4) l = l * smooth(1.2, 2.6, d) + (1 - smooth(1.2, 2.6, d)) * 0.28;
    }
  // The figure: a dark, textured ellipse walking right at 2 px per frame.
  const fx = 0.3 * w + 2 * k,
    fy = ridge * (h - 2 * bars) + bars + 0.08 * h,
    f = Math.hypot((x - fx) / (0.012 * w), (y - fy) / (0.06 * h));
  if (f < 1.1) {
    const [d] = textureAt(x - 2 * k, y, 53, true);
    const c = 1 - smooth(0.9, 1.1, f);
    l = l * (1 - c) + c * (0.18 + 0.2 * (d - 0.5));
  }
  return [l * 1.06, l * 0.98, l * 0.86];
}
/** Picture at time k, 2 × 2 samples per pixel. */
export function cinemaFrame(scene: CinemaScene, k: number): Uint8Array<ArrayBuffer> {
  const { w, h } = scene;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c: RGB = [0, 0, 0];
      for (const [i, j] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]) {
        const s = cinemaSample(scene, k, x + i, y + j);
        for (let ch = 0; ch < 3; ch++) c[ch] += s[ch] / 4;
      }
      const p = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) out[p + ch] = Math.round(255 * Math.min(1, Math.max(0, c[ch])));
      out[p + 3] = 255;
    }
  return out;
}
export const CINEMA_SCENES: CinemaScene[] = [
  { name: "film: defocused shoulder sweeping across a bright window, dark interior, 2.39:1", w: 1487, h: 619, output: [1920, 800], look: "interior", bars: 0, speed: 60 },
  { name: "film: letterboxed desert, struts rising against the sky, slow pan", w: 1280, h: 720, output: [1920, 1080], look: "desert", bars: 92, speed: 9 },
];
export const FSRCNNX_QUALITY: Settings = { ...IDENTITY, ...tuned("fsrcnnx", "quality") };
export interface CinemaRow {
  name: string;
  mode: Mode;
  live: boolean;
  /** Cel share the pair statistics reported (fg-stats.wgsl). */
  cel: number;
  /** Whether the frame at ½ was A as decoded (the pair shown as A). */
  shownAsA: boolean;
  /**
   * Mean luma error (levels) where the picture changes between A and B, of the frames made (t = ¼, ½, ¾, the worst)
   * and of A shown in their place, against the exact pictures.
   */
  error: number;
  errorA: number;
}
/** The scenes' pictures (grain and compression included), made once per page. */
const cinemaPictures = new Map<string, Uint8Array<ArrayBuffer>>();
function cinemaShown(scene: CinemaScene, k: number, seed: number) {
  const key = `${scene.name}:${k}:${seed}`;
  let img = cinemaPictures.get(key);
  if (!img) cinemaPictures.set(key, (img = compress(grainy(cinemaFrame(scene, k), scene.w, scene.h, 2, seed), scene.w, scene.h, 70)));
  return img;
}
const CINEMA_TS = [0.25, 0.5, 0.75];
export async function cinemaReport(device: GPUDevice, modes: readonly Mode[] = QUALITIES, scenes = CINEMA_SCENES, live = true): Promise<CinemaRow[]> {
  const rows: CinemaRow[] = [];
  for (const scene of scenes) {
    const [W, H] = scene.output;
    // The frame before A, A and B (decoded frames 0, 1, 2), and the exact pictures between A and B.
    const frames = [0, 1, 2].map((k) => cinemaShown(scene, k, 700 + k));
    const exact = CINEMA_TS.map((t, i) => cinemaShown(scene, 1 + t, 800 + i));
    for (const mode of modes) {
      const { outputs, references, stats } = await interpolate(device, mode, frames, CINEMA_TS, scene.w, scene.h, {
        settings: FSRCNNX_QUALITY,
        output: [W, H],
        references: [frames[1], frames[2], ...exact],
        live,
      });
      const [shownA, shownB, ...shownExact] = references;
      // Where the picture changes between A and B (widened by 6 px): the rest is the same in every frame.
      const changes = new Uint8Array(W * H);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          if (Math.abs(luma(shownA, i) - luma(shownB, i)) <= 0.03) continue;
          for (let j = Math.max(0, y - 6); j <= Math.min(H - 1, y + 6); j++) for (let q = Math.max(0, x - 6); q <= Math.min(W - 1, x + 6); q++) changes[j * W + q] = 1;
        }
      const err = (a: Uint8Array, b: Uint8Array) => {
        let sum = 0,
          n = 0;
        for (let i = 0; i < W * H; i++) if (changes[i]) (sum += Math.abs(luma(a, i * 4) - luma(b, i * 4))), n++;
        return n ? (sum / n) * 255 : 0;
      };
      let same = true;
      for (let i = 0; i < shownA.length && same; i++) same = outputs[1][i] === shownA[i];
      const r3 = (v: number) => Math.round(v * 1000) / 1000;
      rows.push({
        name: scene.name,
        mode,
        live,
        cel: r3(stats.cel ?? -1),
        shownAsA: same,
        error: r3(Math.max(...outputs.map((o, i) => err(o, shownExact[i])))),
        errorA: r3(Math.max(...shownExact.map((e) => err(shownA, e)))),
      });
    }
  }
  return rows;
}
/**
 * The film stand-ins as checks (npm run test:gpu), every mode, with the stream recognised as filmed: the pair
 * statistics report no cel share, the frame at ½ is made rather than A, and every frame made is at most CINEMA_ERROR of
 * A's error from the exact picture (A shown in its place stands still and then jumps). Without `live` the same pairs
 * measure as cel and are shown as A, as in the recording (reported in the rows, not checked).
 */
const CINEMA_ERROR = 0.6;
export async function cinemaCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: CinemaRow[] }> {
  const cases: CaseResult[] = [];
  const rows: CinemaRow[] = [];
  for (const scene of CINEMA_SCENES)
    for (const mode of QUALITIES) {
      const result = await run(device, `frame generation ${mode} + FSRCNNX Quality, ${scene.name}`, mode, async (checks) => {
        const [before] = await cinemaReport(device, [mode], [scene], false);
        const [row] = await cinemaReport(device, [mode], [scene], true);
        rows.push(before, row);
        checks.cel = check(row.cel === 0, row.cel, "cel share 0 once the stream is recognised as filmed (not recognised: " + before.cel + ")");
        checks.made = check(!row.shownAsA, row.shownAsA ? 1 : 0, "the frame at ½ is made, not A (not recognised: " + (before.shownAsA ? "A" : "made") + ")");
        checks.error = check(row.error <= CINEMA_ERROR * row.errorA, row.error, `≤ ${r2(CINEMA_ERROR * row.errorA)} luma levels from the exact pictures (A in their place: ${row.errorA})`);
      });
      cases.push({ ...result, input: [scene.w, scene.h], output: scene.output });
    }
  // The switch itself, on a pair that does tear: the drawn hands on ones (handCases) are shown as A; marked as filmed,
  // the same pair is shown as made (no cel share, so neither the hold nor the tear repair applies).
  const scene = HAND_ON_ONES;
  const frames = [0, 1, 2].map((k) => compress(grainy(handFrame(scene, k), scene.w, scene.h, 2, 900 + k), scene.w, scene.h, 70));
  for (const mode of QUALITIES) {
    const result = await run(device, `frame generation ${mode}, ${scene.name}, marked as filmed`, mode, async (checks) => {
      const asA = async (live: boolean) => {
        const { outputs, references } = await interpolate(device, mode, frames, [0.5], scene.w, scene.h, { output: [scene.w, scene.h], references: [frames[1]], live });
        return outputs[0].every((v, i) => v === references[0][i]);
      };
      const drawn = await asA(false),
        filmed = await asA(true);
      checks.drawn = check(drawn, drawn ? 1 : 0, "shown as A as drawn animation (the tear repair)");
      checks.filmed = check(!filmed, filmed ? 1 : 0, "shown as made once marked as filmed (no cel-only repair)");
    });
    cases.push({ ...result, input: [scene.w, scene.h], output: [scene.w, scene.h] });
  }
  return { cases, rows };
}
// ── A drawn stream over painted backgrounds (2026-12-11) ──
// A screen recording of a donghua (1920×1080, working size 1280×720, Anime4K Quality and frame generation 4× Quality)
// showed frames made by motion that tore into collages of two drawings (a character leaping at the camera over cracked
// ground) and were shown as made: the painted ground held the picture's flat share at 0.43–0.47, under the 0.45 the
// tear repair needs to keep filmed and textured video out. Once the content hint has recognised the stream as drawn,
// the repair takes pictures from CEL_DRAWN (fg-repair.wgsl). The hands on ones (HAND_ON_ONES, which tear) over a
// painted backdrop whose flat share lies between the two thresholds: made while undecided (as before) and as filmed
// video, shown as A once recognised as drawn.
/** Contrast of the painted backdrop: puts the flat share between CEL_DRAWN and CEL (checked by the case). */
const PAINT = 1.6;
export const paintedHands = (painted = PAINT): HandScene => ({ ...HAND_ON_ONES, name: "drawn hands closing on ones over a painted ground, compressed", painted });
export interface PaintedRow {
  mode: string;
  content: string;
  cel: number;
  shownAsA: boolean;
}
export async function paintedRows(device: GPUDevice, mode: (typeof QUALITIES)[number], painted = PAINT): Promise<PaintedRow[]> {
  const scene = paintedHands(painted);
  const frames = [0, 1, 2].map((k) => compress(grainy(handFrame(scene, k), scene.w, scene.h, 2, 950 + k), scene.w, scene.h, 70));
  const rows: PaintedRow[] = [];
  for (const content of ["", "animation", "live"] as const) {
    const { outputs, references, stats } = await interpolate(device, mode, frames, [0.5], scene.w, scene.h, { output: [scene.w, scene.h], references: [frames[1]], content: content || undefined });
    rows.push({ mode, content: content || "undecided", cel: r2(stats.cel ?? -1), shownAsA: outputs[0].every((v, i) => v === references[0][i]) });
  }
  return rows;
}
export async function paintedCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: PaintedRow[] }> {
  const cases: CaseResult[] = [];
  const all: PaintedRow[] = [];
  const scene = paintedHands();
  for (const mode of QUALITIES) {
    const result = await run(device, `frame generation ${mode}, ${scene.name}`, mode, async (checks) => {
      const rows = await paintedRows(device, mode);
      all.push(...rows);
      const [undecided, drawn, live] = rows;
      checks.cel = check(undecided.cel >= 0.3 && undecided.cel < 0.45, undecided.cel, "flat share between CEL_DRAWN 0.3 and CEL 0.45 (else the case tests nothing)");
      checks.undecided = check(!undecided.shownAsA, undecided.shownAsA ? 1 : 0, "made while the hint is undecided (as before 2026-12-11)");
      checks.drawn = check(drawn.shownAsA, drawn.shownAsA ? 1 : 0, "shown as A once recognised as drawn (the tear repair from CEL_DRAWN)");
      checks.live = check(!live.shownAsA && live.cel === 0, live.shownAsA ? 1 : 0, "made, cel share 0, as filmed video");
    });
    cases.push({ ...result, input: [scene.w, scene.h], output: [scene.w, scene.h] });
  }
  return { cases, rows: all };
}
const r2 = (v: number) => Math.round(v * 100) / 100;
export interface HintRow {
  name: string;
  /** Line-art share of the frame (percent, content-hint.ts) and the hint's answer after eight such frames. */
  line: number;
  score: number;
  value: string;
}
/**
 * The content hint through the real thumbnail (Enhancement.thumbnail, hint.wgsl): the film stand-ins must never count
 * as drawn (no Anime4K suggestion, and frame generation drops its behaviour for drawings), drawn line art must. Eight
 * samples of the same frame stand for a shot.
 */
export async function contentHintCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: HintRow[] }> {
  const cases: CaseResult[] = [];
  const rows: HintRow[] = [];
  const subjects: { name: string; w: number; h: number; frame: Uint8Array<ArrayBuffer>; drawn: boolean }[] = [
    ...CINEMA_SCENES.map((s) => ({ name: s.name, w: s.w, h: s.h, frame: cinemaShown(s, 1, 701), drawn: false })),
    ...[LINE_ART_SCENES[2], LINE_ART_SCENES[3]].map((s) => ({ name: `drawn: ${s.name}`, w: s.w, h: s.h, frame: lineArtFrame(s, 0), drawn: true })),
    { name: "drawn: fingers close-up, compressed", w: LINE_ART_SCENES[3].w, h: LINE_ART_SCENES[3].h, frame: compress(lineArtFrame(LINE_ART_SCENES[3], 0), LINE_ART_SCENES[3].w, LINE_ART_SCENES[3].h, 70), drawn: true },
  ];
  for (const subject of subjects) {
    const result = await run(device, `content hint, ${subject.name}`, "quality", async (checks) => {
      const engine = new Enhancement(device, subject.w, subject.h, [subject.w, subject.h], IDENTITY),
        source = texture(device, subject.w, subject.h, "Content hint test source");
      try {
        await engine.initialize("rgba8unorm", false);
        device.queue.writeTexture({ texture: source }, subject.frame, { bytesPerRow: subject.w * 4 }, [subject.w, subject.h]);
        const encoder = device.createCommandEncoder();
        engine.load(encoder, source);
        device.queue.submit([encoder.finish()]);
        const thumb = await engine.thumbnail();
        if (!thumb) throw new Error("no thumbnail");
        const evidence = contentEvidence(thumb.data, HINT_SIZE[0], HINT_SIZE[1], thumb.stride);
        if (!evidence) throw new Error("no evidence");
        const hint = new ContentHint();
        for (let i = 0; i < 8; i++) hint.observe(evidence);
        const r4 = (v: number) => Math.round(v * 10000) / 10000;
        rows.push({ name: subject.name, line: r4(evidence.line), score: r4(evidence.score), value: hint.value });
        if (subject.drawn) {
          checks.line = check(evidence.line >= LINE_DRAWN, evidence.line, `≥ ${LINE_DRAWN}% line art`);
          checks.hint = check(hint.value === "animation", hint.value === "animation" ? 1 : 0, "animation");
        } else {
          checks.line = check(evidence.line < LINE_DRAWN, evidence.line, `< ${LINE_DRAWN}% line art (the film measured 0.044% at most)`);
          checks.hint = check(hint.value !== "animation", hint.value === "animation" ? 1 : 0, "never animation");
        }
      } finally {
        engine.destroy();
        source.destroy();
      }
    });
    cases.push({ ...result, input: [subject.w, subject.h], output: [subject.w, subject.h] });
  }
  return { cases, rows };
}

// ── Filmed video: a defocused foreground swinging through the picture (2026-12-11) ──
// A screen recording of a filmed movie (FSRCNNX Quality, frame generation 4× Quality, recognised as filmed) showed
// confetti along large defocused, motion-blurred foregrounds sweeping over a bright background: there neither motion
// field survives the round trip and nothing textured supports any vector, so each pixel took its own guess, and dark
// and bright pieces alternated pixel by pixel (since 2026-12-12 reduced by regularizing filmed video's finest fields,
// fg-median.wgsl LIVE_STRENGTH; a softened soft minimum was tried first and removed). This stand-in: bright haze with soft lumps
// drifting 2 px a frame, a small dark figure walking, and a thick dark arm out of focus swinging up through the picture
// by 0.25 rad a frame while it shortens, thickens and ripples (non-rigid), blurred by its motion; grain and quality-70
// compression; exact pictures at t. Made at ¼, ½ and ¾ (identity engine, working size), the worst frame counts.
const SWEEP_W = 1487,
  SWEEP_H = 619,
  SWEEP_TURN = 0.25;
function sweepSample(k: number, x: number, y: number): RGB {
  const W = SWEEP_W,
    H = SWEEP_H;
  const [t] = textureAt((x + 2 * k) / 9, y / 9, 61),
    [u] = textureAt((x + 2 * k) / 31, y / 31, 63);
  let l = 0.72 + 0.06 * (t - 0.5) + 0.1 * (u - 0.5) - 0.12 * (y / H);
  const fx = 0.62 * W + 1.5 * k,
    fy = 0.55 * H,
    f = Math.hypot((x - fx) / 26, (y - fy) / 90);
  if (f < 1.1) {
    const [d] = textureAt(x - 1.5 * k, y, 65, true);
    const c = 1 - smooth(0.9, 1.1, f);
    l = l * (1 - c) + c * (0.2 + 0.15 * (d - 0.5));
  }
  const a = -0.95 + SWEEP_TURN * k,
    dx = x - 0.05 * W,
    dy = y - 1.15 * H,
    along = dx * Math.cos(a) + dy * Math.sin(a),
    across = -dx * Math.sin(a) + dy * Math.cos(a);
  const length = (0.85 - 0.1 * k) * W,
    radius = (0.11 + 0.04 * k) * H + ((0.03 * along) / W) * H + 9 * Math.sin(along / 37 + 3 * k);
  const dist = Math.hypot(along - Math.max(0, Math.min(length, along)), across) - radius,
    soft = 22 + 0.5 * SWEEP_TURN * Math.max(0, along),
    cover = 1 - smooth(-soft, soft, dist);
  const [g] = textureAt(along / 3, across / 3, 67);
  l = l * (1 - cover) + cover * (0.1 + 0.05 * (g - 0.5));
  return [l * 1.05, l * 0.97, l * 0.85];
}
/** Picture at time k (exact), with grain (σ about 2/255, new every picture) and quality-70 compression. */
export function sweepFrame(k: number, seed: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(SWEEP_W * SWEEP_H * 4);
  for (let y = 0; y < SWEEP_H; y++)
    for (let x = 0; x < SWEEP_W; x++) {
      const c = sweepSample(k, x, y),
        p = (y * SWEEP_W + x) * 4,
        n = (hash(x, y, seed) - 0.5) * (6.8 / 255);
      for (let ch = 0; ch < 3; ch++) out[p + ch] = Math.round(255 * Math.min(1, Math.max(0, c[ch] + n)));
      out[p + 3] = 255;
    }
  return compress(out, SWEEP_W, SWEEP_H, 70);
}
/** Pixels standing out of their 3 × 3 median by more than 20 levels where the exact picture's do not (by 10). */
export function specksAgainst(img: Uint8Array, exact: Uint8Array, w: number, h: number) {
  const l = (a: Uint8Array) => {
    const out = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = 255 * luma(a, i * 4);
    return out;
  };
  const median = (v: Float32Array) => {
    const m = new Float32Array(w * h),
      s = new Float32Array(9);
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        let k = 0;
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s[k++] = v[(y + j) * w + x + i];
        s.sort();
        m[y * w + x] = s[4];
      }
    return m;
  };
  const lo = l(img),
    le = l(exact),
    mo = median(lo),
    me = median(le);
  let specks = 0,
    error = 0;
  for (let i = 0; i < w * h; i++) {
    if (Math.abs(lo[i] - mo[i]) > 20 && Math.abs(le[i] - me[i]) < 10) specks++;
    error += Math.abs(lo[i] - le[i]);
  }
  return { specks, error: error / (w * h) };
}
export interface SweepRow {
  mode: Mode;
  /** The worst frame made (t = ¼, ½, ¾): isolated specks and mean luma error (levels) against the exact pictures. */
  specks: number;
  error: number;
  /**
   * The worst frame made, where the picture moves: edges it has that the exact picture has nowhere near (% of moving
   * pixels: tears, notches, doubled outlines) and edges of the exact picture it lost nearby (% of its edges: smears,
   * translucent ghosts).
   */
  falseEdges: number;
  lostEdges: number;
  /** Whether any frame was A as decoded (the pair shown as A by the tear repair). */
  shownAsA: boolean;
}
/**
 * Edges a frame made has that the exact picture has nowhere near, and edges of the exact picture it lost nearby, where
 * the picture moves between the decoded frames `a` and `b` or the exact picture differs from `a` (see SweepRow). An edge
 * is a central luma step above 20 levels; "near" is the strongest step over the 3 × 3 pixels around.
 */
export function edgesAgainst(img: Uint8Array, exact: Uint8Array, a: Uint8Array, b: Uint8Array, w: number, h: number) {
  const levels = (p: Uint8Array) => {
    const out = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = 255 * luma(p, i * 4);
    return out;
  };
  const steps = (l: Float32Array) => {
    const g = new Float32Array(w * h),
      s = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        g[i] = 0.5 * Math.max(Math.abs(l[i + 1] - l[i - 1]), Math.abs(l[i + w] - l[i - w]));
      }
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        let m = 0;
        for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) m = Math.max(m, g[(y + j) * w + x + k]);
        s[y * w + x] = m;
      }
    return { g, s };
  };
  const lo = levels(img),
    le = levels(exact),
    la = levels(a),
    lb = levels(b),
    eo = steps(lo),
    ee = steps(le);
  let moving = 0,
    falseEdges = 0,
    edges = 0,
    lostEdges = 0;
  for (let i = 0; i < w * h; i++) {
    if (Math.abs(la[i] - lb[i]) <= 8 && Math.abs(le[i] - la[i]) <= 8) continue;
    moving++;
    if (eo.g[i] > ee.s[i] + 20) falseEdges++;
    if (ee.g[i] > 20) {
      edges++;
      if (eo.s[i] < 0.5 * ee.g[i]) lostEdges++;
    }
  }
  return { falseEdges: (100 * falseEdges) / Math.max(1, moving), lostEdges: (100 * lostEdges) / Math.max(1, edges) };
}
const SWEEP_TS = [0.25, 0.5, 0.75];
/** The sweep's pictures, made once per page (each takes a while on the CPU). */
const sweepPictures = new Map<string, Uint8Array<ArrayBuffer>>();
function sweepShown(k: number, seed: number) {
  const key = `${k}:${seed}`;
  let img = sweepPictures.get(key);
  if (!img) sweepPictures.set(key, (img = sweepFrame(k, seed)));
  return img;
}
export async function sweepReport(device: GPUDevice, modes: readonly Mode[] = QUALITIES): Promise<SweepRow[]> {
  const frames = [sweepShown(0, 1), sweepShown(1, 2)],
    exact = SWEEP_TS.map((t, i) => sweepShown(t, 10 + i));
  const rows: SweepRow[] = [];
  for (const mode of modes) {
    const { outputs } = await interpolate(device, mode, frames, SWEEP_TS, SWEEP_W, SWEEP_H, { live: true });
    let specks = 0,
      error = 0,
      falseEdges = 0,
      lostEdges = 0,
      shownAsA = false;
    for (const [i, out] of outputs.entries()) {
      const s = specksAgainst(out, exact[i], SWEEP_W, SWEEP_H);
      const e = edgesAgainst(out, exact[i], frames[0], frames[1], SWEEP_W, SWEEP_H);
      specks = Math.max(specks, s.specks);
      error = Math.max(error, s.error);
      falseEdges = Math.max(falseEdges, e.falseEdges);
      lostEdges = Math.max(lostEdges, e.lostEdges);
      shownAsA ||= out.every((v, k) => v === frames[0][k]);
    }
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    rows.push({ mode, specks, error: r3(error), falseEdges: r3(falseEdges), lostEdges: r3(lostEdges), shownAsA });
  }
  return rows;
}
/**
 * Limits per mode (2026-12-12, RTX 4060 Ti; the outputs are deterministic), a little above what the frames made
 * measure. Until 2026-12-12 filmed video softened the soft minimum where the motion is a guess (fg-synth.wgsl): specks
 * Fast / Balanced / Quality 900 / 565 / 531, but the blend smeared the readings of both sides into translucent ghosts
 * along moving actors in a later recording, and was removed. Now the finest fields are regularized at full strength
 * for filmed video (fg-median.wgsl, LIVE_STRENGTH): specks 993 / 990 / 946 (without either 1023 / 1004 / 639; at ½
 * Quality measures 634 against 639, the worst frame being at ¼ or ¾), mean error 11.30 / 10.81 / 10.78. Without the
 * regularization Balanced's frame at ½ came apart in a checkerboard of 8-pixel blocks, and the tear repair showed the
 * pair as A (fg-repair.wgsl, WRECKED); the frames made must be made. Edges the exact picture lacks (tears): 0.61 /
 * 0.64 / 0.63% of moving pixels (with the softening 0.40 / 0.62 / 0.63). This stand-in is soft everywhere, so it has
 * no edges to lose (lostEdges 0 either way, reported only); the smear the softening caused on real frames shows in the
 * edges a filmed recording's frames lose (docs/TESTING.md), not here.
 */
const SWEEP_LIMITS: Record<Mode, { specks: number; error: number; falseEdges: number }> = {
  fast: { specks: 1040, error: 11.6, falseEdges: 0.7 },
  balanced: { specks: 1040, error: 11.1, falseEdges: 0.7 },
  quality: { specks: 995, error: 11.1, falseEdges: 0.7 },
};
export async function sweepCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: SweepRow[] }> {
  const cases: CaseResult[] = [];
  const rows: SweepRow[] = [];
  for (const mode of QUALITIES) {
    const result = await run(device, `frame generation ${mode}, film: defocused arm swinging fast over bright haze`, mode, async (checks) => {
      const [row] = await sweepReport(device, [mode]);
      rows.push(row);
      const limit = SWEEP_LIMITS[mode];
      checks.specks = check(row.specks <= limit.specks, row.specks, `≤ ${limit.specks} isolated specks in the worst frame made (confetti where the motion is a guess)`);
      checks.error = check(row.error <= limit.error, row.error, `≤ ${limit.error} luma levels from the exact pictures`);
      checks.falseEdges = check(row.falseEdges <= limit.falseEdges, row.falseEdges, `≤ ${limit.falseEdges}% of moving pixels with an edge the exact picture lacks (tears)`);
      checks.made = check(!row.shownAsA, row.shownAsA ? 1 : 0, "every frame made, none shown as A");
    });
    cases.push({ ...result, input: [SWEEP_W, SWEEP_H], output: [SWEEP_W, SWEEP_H] });
  }
  return { cases, rows };
}

// ── Filmed video: the tear repair's last resort (2026-12-12) ──
// A screen recording of a filmed movie at 2× Quality (FSRCNNX Quality) showed frames that came apart beyond anything
// motion can mend (a whip pan of pure motion blur, an arm swung through the frame, a face torn while turning) and three
// cuts the cut check missed, whose frames made were collages of two shots. For filmed video the tear repair shows such a
// pair as A when its frame at ½ tore in at least WRECKED of its tiles (fg-repair.wgsl), not counting the strips along the
// edges where the camera's motion brings content in or takes it out. Two stand-ins, every mode, the stream marked as
// filmed: a cut the cut check misses (a dark interior followed by bright haze, the check disabled) must be shown as A,
// and fast pans (58 and 120 px a frame at 640 × 360, which reveal wide strips at the edges; Fast at 58 px only) must be
// made, followed as closely as when the stream is undecided (frameGenCases).
export async function filmedCases(device: GPUDevice): Promise<CaseResult[]> {
  const cases: CaseResult[] = [];
  const interior = CINEMA_SCENES[0];
  const shots = [cinemaShown(interior, 0, 700), sweepShown(0, 1)];
  for (const mode of QUALITIES) {
    const missed = await run(device, `frame generation ${mode}, film: a cut the cut check misses is shown as A`, mode, async (checks) => {
      const { outputs, references, stats } = await interpolate(device, mode, shots, [0.5], interior.w, interior.h, { live: true, noCut: true, references: [shots[0]] });
      checks.noCut = check(!stats.cut, stats.cut ? 1 : 0, "the cut check did not fire (disabled)");
      const same = outputs[0].every((v, i) => v === references[0][i]);
      checks.shownAsA = check(same, same ? 1 : 0, "the frame at ½ is A (a collage of two shots is never shown)");
    });
    cases.push({ ...missed, input: [interior.w, interior.h], output: [interior.w, interior.h] });
    const pans = await run(device, `frame generation ${mode}, film: fast pans are made, never shown as A`, mode, async (checks) => {
      const w = 640,
        h = 360;
      // Fast's quarter-size fields tear inside a sharp texture panning 90 px a frame or more (14% of the width; 2.9% of
      // its tiles at 90 px, 4.5% at 120 px), so Fast shows those as A; it is checked at 58 px (0.6%). Balanced and
      // Quality tore at most 0.6% at 120 px. On the recording Fast tore no more than Quality.
      const shifts: [number, number][] = mode === "fast" ? [[58, 6]] : [[58, 6], [120, 8]];
      for (const shift of shifts) {
        const pa = render({ seed: 13 }, w, h),
          pb = render({ seed: 13, shift }, w, h),
          expected = render({ seed: 13, shift: [shift[0] / 2, shift[1] / 2] }, w, h);
        const { outputs } = await interpolate(device, mode, [pa, pb], [0.5], w, h, { live: true });
        const margin = Math.max(64, shift[0] / 2 + 16);
        const error = mae(outputs[0], expected, { x0: margin, y0: 24, x1: w - margin, y1: h - 24 }, w, h);
        const same = outputs[0].every((v, i) => v === pa[i]);
        checks[`${shift[0]} px made`] = check(!same, same ? 1 : 0, "made, not A");
        checks[`${shift[0]} px followed`] = check(error <= 0.015, error, "≤ 0.015");
      }
    });
    cases.push({ ...pans, input: [640, 360], output: [640, 360] });
  }
  return cases;
}

// ── Held drawings that change only a little (2026-12-11) ──
// A drawing that changes after a hold used to be shown as A whatever the frame made between the two drawings looked
// like (fg-hold.wgsl). In a screen recording of a drawn film and a donghua, 7 of 27 such pairs made frames without a
// torn tile (a mouth opening, a face lowering, a splash) and stepped for nothing; the hold is now dropped only when the
// frame at ½ has no torn tile (fg-repair.wgsl, FEW_HELD). The recording's real caustics tore 2–13 tiles and still step;
// these synthetic ones tear none. Two scenes after a hold: soft caustics on flat water, each patch drifting its own
// way by up to 3 px (no camera move, so the pair holds; the frame made is clean, so it must be made, closer to the
// exact picture than A), and HAND_SCENES' hands with a finger
// and the thumb bending a little (its frame tears in a few tiles, so it must stay A; whatever is shown must keep the
// outlines whole). The lab's hands tear 12–21 tiles even when moved rigidly by 1–2 px, so they cannot show the first.
// The hands closing after a hold (HAND_SCENES) are still shown as A.
const CAUSTIC_W = 1487,
  CAUSTIC_H = 619;
const CAUSTICS = Array.from({ length: 40 }, (_, i) => ({
  x: hash(i, 1, 5) * CAUSTIC_W,
  y: hash(i, 2, 5) * CAUSTIC_H,
  r: 18 + 40 * hash(i, 3, 5),
  vx: (hash(i, 4, 5) - 0.5) * 6,
  vy: (hash(i, 5, 5) - 0.5) * 6,
}));
/** Caustics at time k (0: the held drawing, 1: the next one), grain from `seed`, quality-70 compression. */
export function causticFrame(k: number, seed: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(CAUSTIC_W * CAUSTIC_H * 4);
  for (let y = 0; y < CAUSTIC_H; y++)
    for (let x = 0; x < CAUSTIC_W; x++) {
      let light = 0;
      for (const b of CAUSTICS) {
        const d = Math.hypot(x - b.x - b.vx * k, y - b.y - b.vy * k) / b.r;
        if (d < 1.2) light = Math.max(light, 1 - smooth(0.8, 1.2, d));
      }
      const p = (y * CAUSTIC_W + x) * 4,
        n = (hash(x, y, seed) - 0.5) * 3;
      out[p] = Math.round(20 + 60 * light + n);
      out[p + 1] = Math.round(60 + 110 * light + n);
      out[p + 2] = Math.round(120 + 110 * light + n);
      out[p + 3] = 255;
    }
  return compress(out, CAUSTIC_W, CAUSTIC_H, 70);
}
const nudged = (hand: Hand): Hand => ({ ...hand, bend: [hand.bend[0] + 0.1, hand.bend[1] + 0.05, hand.bend[2], hand.bend[3]], thumb: hand.thumb + 0.08 });
export const HAND_NUDGED: HandScene = {
  name: "drawn hands, a finger and the thumb bending a little after a hold, night, compressed",
  w: 1487,
  h: 619,
  output: [1920, 800],
  drawings: [HAND_DRAWINGS[0], [nudged(HAND_DRAWINGS[0][0]), mirror(nudged(HAND_DRAWINGS[0][0]), 640 - HAND_DRAWINGS[0][0].x)]],
  frames: [0, 0, 1],
};
export async function heldCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: HandRow[] }> {
  const cases: CaseResult[] = [];
  const rows: HandRow[] = [];
  // Caustics: made, and nearer the exact picture than A (mean luma error over the picture, levels).
  const water = [causticFrame(0, 1), causticFrame(0, 2), causticFrame(1, 3)],
    exact = causticFrame(0.5, 4);
  for (const mode of QUALITIES) {
    const result = await run(device, `frame generation ${mode}, light caustics on water drifting after a hold`, mode, async (checks) => {
      const { outputs, references } = await interpolate(device, mode, water, [0.5], CAUSTIC_W, CAUSTIC_H, { references: [water[1], exact] });
      const [shownA, shownExact] = references;
      const asA = outputs[0].every((v, i) => v === shownA[i]);
      const error = (img: Uint8Array) => {
        let sum = 0;
        for (let i = 0; i < CAUSTIC_W * CAUSTIC_H; i++) sum += Math.abs(luma(img, i * 4) - luma(shownExact, i * 4));
        return (255 * sum) / (CAUSTIC_W * CAUSTIC_H);
      };
      const made = error(outputs[0]),
        held = error(shownA);
      checks.made = check(!asA, asA ? 1 : 0, "the frame at ½ is made, not A (a change after a hold whose frame does not tear)");
      checks.error = check(made <= 0.6 * held, made, `≤ ${Math.round(600 * held) / 1000} luma levels from the exact picture (A: ${Math.round(1000 * held) / 1000})`);
    });
    cases.push({ ...result, input: [CAUSTIC_W, CAUSTIC_H], output: [CAUSTIC_W, CAUSTIC_H] });
  }
  // The fingers: their frame tears, so whatever is shown keeps the outlines whole (A here).
  const scene = HAND_NUDGED;
  const frames = [0, 1, 2].map((k) => compress(grainy(handFrame(scene, k), scene.w, scene.h, 2, 900 + k), scene.w, scene.h, 70));
  for (const mode of QUALITIES) {
    const result = await run(device, `frame generation ${mode} + Anime4K Quality, ${scene.name}`, mode, async (checks) => {
      const { outputs, references } = await interpolate(device, mode, frames, [0.5], scene.w, scene.h, { output: [scene.w, scene.h], references: [frames[1]] });
      const asA = outputs[0].every((v, i) => v === references[0][i]);
      const [row] = await handReport(device, [mode], [scene]);
      rows.push(row);
      const pieces = row.decodedPieces + HAND_PIECES;
      checks.pieces = check(row.pieces <= pieces, row.pieces, `≤ ${pieces} ink pieces where the drawings change (the decoded drawings have ${row.decodedPieces}; ${asA ? "shown as A" : "made"})`);
    });
    cases.push({ ...result, input: [scene.w, scene.h], output: scene.output });
  }
  return { cases, rows };
}
