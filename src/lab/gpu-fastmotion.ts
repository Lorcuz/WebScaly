// Fast-motion checks for frame generation (npm run test:gpu): textured objects moving fast across textured
// backgrounds. A generated frame is compared with the exact intermediate frame rendered on the CPU, separately
// on the moving object, on the background it reveals (visible only in the later frame), on the background it
// covers (visible only in the earlier frame) and over the whole band around its path, so ghost trails, torn or
// blocky edges and wrong content in revealed areas are each measured. All pictures are drawn in code.
import { textureAt } from "./procedural";
import { blend, check, interpolate, run, type Region } from "./gpu-framegen";
import type { CaseResult } from "./gpu-quality";
import { QUALITIES, type Settings } from "../shared/settings";

type Mode = Settings["quality"];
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
}
const CAPTION_H = 24;
const captionTop = (s: MotionScene) => s.h - CAPTION_H - 12;
function at(m: Mover, k: number): Region {
  const x = m.x + m.vx * k,
    y = m.y + m.vy * k;
  return { x0: x, y0: y, x1: x + m.w, y1: y + m.h };
}
const inside = (r: Region, x: number, y: number) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1;

/** The scene at time k (frames; fractional k gives the exact intermediate picture). */
export function frameAt(scene: MotionScene, k: number): Uint8Array<ArrayBuffer> {
  const { w, h } = scene;
  const out = new Uint8Array(w * h * 4);
  const boxes = scene.movers.map((m) => at(m, k));
  const top = captionTop(scene);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let c: [number, number, number] | undefined;
      if (scene.caption && y >= top && y < top + CAPTION_H) {
        const stroke = y >= top + 6 && y < top + CAPTION_H - 6 && x % 9 < 3 && x > 20 && x < w - 20;
        c = stroke ? [0.04, 0.04, 0.04] : [0.96, 0.96, 0.96];
      }
      for (let i = boxes.length - 1; i >= 0 && !c; i--) {
        const b = boxes[i],
          m = scene.movers[i];
        if (!inside(b, x, y)) continue;
        const [r, g, bl] = textureAt(x - b.x0, y - b.y0, m.seed);
        c = m.tone === "bright" ? [0.35 + 0.65 * r, 0.3 + 0.65 * g, 0.25 + 0.65 * bl] : [0.45 * r, 0.42 * g, 0.5 * bl];
      }
      c ??= textureAt(x - scene.pan[0] * k, y - scene.pan[1] * k, scene.seed);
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
}
const luma = (p: Uint8Array, i: number) => (0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]) / 255;
/** Errors of `out` against the exact frame at time k, the pair being frames ka and ka + 1. */
export function motionError(scene: MotionScene, out: Uint8Array, exact: Uint8Array, ka: number, k: number): MotionError {
  const { w, h } = scene;
  const sums = { object: [0, 0], revealed: [0, 0], covered: [0, 0], band: [0, 0], artifacts: [0, 0], caption: [0, 0] };
  const now = scene.movers.map((m) => at(m, k)),
    before = scene.movers.map((m) => at(m, ka)),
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
      const inNow = now.some((r) => inside(r, x, y));
      const inner = now.some((r) => inside({ x0: r.x0 + 3, y0: r.y0 + 3, x1: r.x1 - 3, y1: r.y1 - 3 }, x, y));
      if (inner) add("object");
      if (!inNow && before.some((r) => inside(r, x, y))) add("revealed");
      if (!inNow && after.some((r) => inside(r, x, y))) add("covered");
      const near = scene.movers.some((_, j) => {
        const r = { x0: Math.min(before[j].x0, after[j].x0) - 8, y0: Math.min(before[j].y0, after[j].y0) - 8, x1: Math.max(before[j].x1, after[j].x1) + 8, y1: Math.max(before[j].y1, after[j].y1) + 8 };
        return inside(r, x, y);
      });
      if (near) {
        add("band");
        sums.artifacts[0] += Math.abs(luma(out, i) - luma(exact, i)) > 0.1 ? 1 : 0;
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
