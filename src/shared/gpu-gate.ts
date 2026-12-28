/**
 * Whether choosing other settings should be confirmed first: only a heavier choice that this graphics card is
 * estimated to struggle with (gpu-load.ts). Nothing is saved or built until the choice is confirmed.
 */
import { estimateLoad, referenceCost, type GpuProfile, type LoadEstimate, type LoadInput } from "./gpu-load";
import type { Algorithm, Settings } from "./settings-core";

/** "Don't show again" is kept for each upscaler, and for frame generation, on its own. */
export type GateKey = Algorithm | "frameGen";
export const MUTED_KEY = "webscalyLoadMuted";
/** The graphics card, kept for the browser session so that a page asks the browser for no new adapter. */
export const GPU_PROFILE_KEY = "webscalyGpu";

/** The video an estimate is about. */
export interface VideoFacts {
  source?: readonly [number, number];
  output?: readonly [number, number];
  sourceFps?: number;
  displayHz?: number;
}
/** Without a video to measure: a 720p source shown at 1080p, 30 times a second. */
const REFERENCE = { source: [1280, 720], output: [1920, 1080], fps: 30 } as const;

/** The same facts from a renderer's report. */
export const videoFacts = (d?: {
  source?: [number, number];
  output?: [number, number];
  sourceFps: number;
  frameGen?: { displayHz: number };
}): VideoFacts | undefined => d && { source: d.source, output: d.output, sourceFps: d.sourceFps, displayHz: d.frameGen?.displayHz };

type Picked = Pick<Settings, "algorithm" | "quality" | "maxHeight" | "frameGen" | "frameGenQuality">;
export const GATED_KEYS = ["algorithm", "quality", "maxHeight", "frameGen", "frameGenQuality"] as const;

/** The load inputs for `settings`. `shownUnder` is the size limit the measured output was drawn with. */
export function loadInput(settings: Picked, video?: VideoFacts, shownUnder = settings.maxHeight): LoadInput {
  const source = video?.source ?? REFERENCE.source;
  let output: readonly [number, number] = video?.output ?? REFERENCE.output;
  // A raised limit: a picture the old limit held back grows with it.
  const held = !!video?.output && output[1] >= shownUnder && settings.maxHeight > shownUnder;
  const height = held ? settings.maxHeight : Math.min(output[1], settings.maxHeight);
  if (height !== output[1]) output = [Math.round((output[0] * height) / output[1]), height];
  const fps = video?.sourceFps && video.sourceFps > 0 ? Math.round(video.sourceFps) : REFERENCE.fps;
  const { algorithm, quality, maxHeight, frameGen, frameGenQuality } = settings;
  return {
    algorithm,
    quality,
    maxHeight,
    frameGen,
    frameGenQuality,
    source,
    output,
    fps: Math.min(120, Math.max(10, fps)),
    displayHz: video?.displayHz || undefined,
  };
}

/** More work per video frame than now, on any card. */
export function isHeavier(current: Picked, next: Picked, video?: VideoFacts) {
  const cost = (s: Picked) => referenceCost(loadInput(s, video, current.maxHeight)).total;
  return cost(next) > cost(current) + 0.01;
}

export interface Gate {
  key: GateKey;
  level: "warn" | "danger";
  /** Absent for a software renderer, which has no figures. */
  estimate?: LoadEstimate;
  input: LoadInput;
}
export function gateFor(
  current: Picked,
  next: Picked,
  gpu: GpuProfile,
  video?: VideoFacts,
  muted: readonly string[] = [],
): Gate | null {
  if (gpu.kind === "unknown" || !isHeavier(current, next, video)) return null;
  const generation =
    next.algorithm === current.algorithm &&
    next.frameGen > 1 &&
    (next.frameGen !== current.frameGen || next.frameGenQuality !== current.frameGenQuality);
  const key: GateKey = generation ? "frameGen" : next.algorithm;
  if (muted.includes(key)) return null;
  const input = loadInput(next, video, current.maxHeight);
  if (gpu.kind === "software") return { key, level: "danger", input };
  const estimate = estimateLoad(input, gpu);
  return estimate && estimate.level !== "ok" ? { key, level: estimate.level, estimate, input } : null;
}
