/**
 * Estimated GPU load of an upscaler, its level and frame generation on a given graphics card, for the
 * popup's and Settings' warnings. webscaly.com's graphics card checker runs this same file (its port script
 * strips the types), so keep it free of value imports.
 *
 * MEASURED: every millisecond figure below comes from GPU timestamps on a GeForce RTX 4060 Ti, the card
 * `gpu-catalog.ts` scores 100. ESTIMATED: every other card, by dividing that time by its catalog score (with
 * a surcharge for integrated graphics). docs/PERFORMANCE.md lists the measurements.
 */
import type { Algorithm, FrameMultiplier, Quality } from "./settings-core";

/** Scaling and presentation per output megapixel (also the whole of Spatial Detail and FSRCNNX's native path). */
export const PRESENT_MS_PER_MEGAPIXEL = 0.12;
/** The network at the full 720p working size, per shown frame. */
export const NETWORK_MS: Readonly<Record<Algorithm, Readonly<Record<Quality, number>>>> = {
  spatial: { fast: 0, balanced: 0, quality: 0 },
  anime4k: { fast: 0.75, balanced: 1.35, quality: 3.6 },
  fsrcnnx: { fast: 1.8, balanced: 1.8, quality: 1.8 },
};
/** Interpolation per decoded frame at a 720p working size, for 2×, 3× and 4×. */
export const FRAME_GEN_MS: Readonly<Record<Quality, readonly [number, number, number]>> = {
  fast: [1.15, 1.88, 2.25],
  balanced: [1.83, 2.94, 3.5],
  quality: [1.95, 2.7, 3.08],
};
/** The working size neural engines and frame generation stay within (renderer.ts workingSize). */
export const WORKING_PIXELS = 921_600;
/** renderer.ts FSRCNNX_GATE.start: up to this enlargement FSRCNNX runs without its network. */
export const NATIVE_UP_TO = 1.1;
/** Integrated graphics share memory bandwidth with the processor. Not measured: a safety margin. */
export const INTEGRATED_SURCHARGE = 1.25;
/** Shares of the frame time: from the first a slower moment can drop frames, from the second it is expected. */
export const LOAD_WARN = 0.55;
export const LOAD_DANGER = 0.85;
export const MEASURED_SCORE = 100;
/** The one card the timings come from; others share its score without having been measured. */
const MEASURED_CARD = "NVIDIA GeForce RTX 4060 Ti";

export type LoadLevel = "ok" | "warn" | "danger";
/** The part of a graphics card verdict the estimate needs. */
export type GpuProfile =
  | { kind: "known"; name: string; score: number; integrated?: boolean; vendor?: string }
  | { kind: "software" }
  | { kind: "unknown" };
export interface LoadInput {
  algorithm: Algorithm;
  quality: Quality;
  maxHeight: number;
  frameGen: FrameMultiplier;
  frameGenQuality: Quality;
  /** Decoded video and displayed picture, in pixels. */
  source: readonly [number, number];
  output: readonly [number, number];
  fps: number;
  /** When known, frame generation shows no more frames than the display can. */
  displayHz?: number;
}
export type LoadAdvice =
  | { kind: "frameGenOff" }
  | { kind: "frameGen2" }
  | { kind: "frameGenFast" }
  | { kind: "quality"; quality: Quality }
  | { kind: "spatial" }
  | { kind: "size"; height: number };
export interface LoadEstimate {
  level: LoadLevel;
  /** GPU milliseconds per decoded frame, and the time there is for one. */
  ms: number;
  budgetMs: number;
  /** ms ÷ budgetMs. */
  utilization: number;
  /** What uses the time: the upscaler alone, frame generation alone, or the two together. */
  cause: "upscaler" | "frameGen" | "combined";
  /** Frames shown per decoded frame. */
  multiplier: number;
  /** FSRCNNX without its network (the picture is barely enlarged). */
  native: boolean;
  /** Only true for the card the figures were measured on. */
  measured: boolean;
  /** The first change that brings the load to a better level, when one does. */
  advice?: LoadAdvice;
}

function multiplierOf(i: LoadInput) {
  if (i.frameGen < 2) return 1;
  if (!i.displayHz) return i.frameGen;
  const shown = Math.min(i.frameGen, Math.floor((i.displayHz * 1.05) / i.fps));
  return shown < 2 ? 1 : shown;
}

/** Milliseconds on the reference card per decoded frame: `frame` for one shown frame without interpolation. */
export function referenceCost(i: LoadInput) {
  const [sw, sh] = i.source,
    [ow, oh] = i.output;
  const native = i.algorithm === "fsrcnnx" && i.frameGen < 2 && Math.max(ow / sw, oh / sh) <= NATIVE_UP_TO;
  const working = Math.min(1, (sw * sh) / WORKING_PIXELS, ((Math.min(720, i.maxHeight) / sh) * sw * Math.min(720, i.maxHeight)) / WORKING_PIXELS);
  const network = native ? 0 : NETWORK_MS[i.algorithm][i.quality] * Math.max(0.25, working);
  const frame = network + (PRESENT_MS_PER_MEGAPIXEL * ow * oh) / 1e6;
  const multiplier = multiplierOf(i);
  const interpolation = multiplier > 1 ? FRAME_GEN_MS[i.frameGenQuality][multiplier - 2] * Math.max(0.4, working) : 0;
  return { frame, interpolation, total: frame * multiplier + interpolation, multiplier, native };
}

const levelOf = (utilization: number): LoadLevel => (utilization >= LOAD_DANGER ? "danger" : utilization >= LOAD_WARN ? "warn" : "ok");
const RANK: Record<LoadLevel, number> = { ok: 0, warn: 1, danger: 2 };

/** The smallest changes first; each step keeps the earlier ones, so the last tries are the lightest. */
function lighter(i: LoadInput): [LoadAdvice, LoadInput][] {
  const out: [LoadAdvice, LoadInput][] = [];
  if (i.frameGen > 2) out.push([{ kind: "frameGen2" }, { ...i, frameGen: 2 }]);
  if (i.frameGen > 1 && i.frameGenQuality !== "fast") out.push([{ kind: "frameGenFast" }, { ...i, frameGenQuality: "fast" }]);
  if (i.algorithm === "anime4k") {
    if (i.quality === "quality") out.push([{ kind: "quality", quality: "balanced" }, { ...i, quality: "balanced" }]);
    if (i.quality !== "fast") out.push([{ kind: "quality", quality: "fast" }, { ...i, quality: "fast" }]);
  }
  if (i.frameGen > 1) out.push([{ kind: "frameGenOff" }, { ...i, frameGen: 1 }]);
  if (i.algorithm !== "spatial") out.push([{ kind: "spatial" }, { ...i, algorithm: "spatial" }]);
  for (const height of [1440, 1080, 720]) {
    if (i.output[1] <= height) continue;
    const output: [number, number] = [Math.round((i.output[0] * height) / i.output[1]), height];
    out.push([{ kind: "size", height }, { ...i, output, maxHeight: height }]);
  }
  return out;
}

function assess(i: LoadInput, gpu: Extract<GpuProfile, { kind: "known" }>) {
  const cost = referenceCost(i);
  const factor = (MEASURED_SCORE / gpu.score) * (gpu.integrated && gpu.vendor !== "Apple" ? INTEGRATED_SURCHARGE : 1);
  const budgetMs = 1000 / i.fps,
    ms = cost.total * factor;
  return { cost, factor, ms, budgetMs, utilization: ms / budgetMs, level: levelOf(ms / budgetMs) };
}

/**
 * Null when there is nothing to say: an unrecognized card, or no picture size or frame rate. A software
 * renderer has no estimate (the caller shows its own warning).
 */
export function estimateLoad(input: LoadInput, gpu: GpuProfile): LoadEstimate | null {
  if (gpu.kind !== "known" || !(gpu.score > 0) || !(input.fps > 0) || !(input.source[1] > 0) || !(input.output[1] > 0)) return null;
  const a = assess(input, gpu);
  const alone = (ms: number) => (ms * a.factor) / a.budgetMs >= LOAD_WARN;
  const cause = a.cost.multiplier < 2 || alone(a.cost.frame) ? "upscaler" : alone(a.cost.interpolation) ? "frameGen" : "combined";
  let advice: LoadAdvice | undefined;
  if (a.level !== "ok") {
    const options = lighter(input).map(([advice, next]) => ({ advice, level: assess(next, gpu).level }));
    // A change that makes it fine; otherwise one that at least leaves "expected to stutter".
    advice = (options.find((o) => o.level === "ok") ?? options.find((o) => RANK[o.level] < RANK[a.level]))?.advice;
  }
  return {
    level: a.level,
    ms: a.ms,
    budgetMs: a.budgetMs,
    utilization: a.utilization,
    cause,
    multiplier: a.cost.multiplier,
    native: a.cost.native,
    measured: gpu.name === MEASURED_CARD,
    ...(advice && { advice }),
  };
}
