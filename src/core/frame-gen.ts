import { checkedShader, texture } from "./device";
import { cachedPipeline } from "./pipeline-cache";
import { scoped } from "./enhancement";
import { CUT_THRESHOLDS, type CutStats } from "./frame-pacing";
import type { Quality } from "../shared/settings-core";
import pyramidWGSL from "./shaders/fg-pyramid.wgsl?raw";
import motionWGSL from "./shaders/fg-motion.wgsl?raw";
import medianWGSL from "./shaders/fg-median.wgsl?raw";
import statsWGSL from "./shaders/fg-stats.wgsl?raw";
import holdWGSL from "./shaders/fg-hold.wgsl?raw";
import projectWGSL from "./shaders/fg-project.wgsl?raw";
import synthWGSL from "./shaders/fg-synth.wgsl?raw";
import repairWGSL from "./shaders/fg-repair.wgsl?raw";

/**
 * One motion step at a pyramid level (1 = half the working size, 5 = a thirty-second): "search" is exhaustive
 * within ±radius texels, "seek" searches again and also tries the coarser vector, "refine" tries the coarser
 * vectors and zero, then ±1 texel.
 */
interface Step {
  level: number;
  op: "search" | "seek" | "refine";
  /** Patch radius (1 = 3×3, 2 = 5×5 texels). */
  patch: number;
  radius: number;
  subpixel?: boolean;
  /** Refine only: rescue radius in texels for content the coarser levels missed (see fg-motion.wgsl). */
  rescue?: number;
}
interface ModePlan {
  /** Coarsest first. */
  steps: Step[];
  coarsest: number;
  finest: number;
  synth: number;
  /**
   * Steps of the fields' edge-aware regularization (fg-median.wgsl): what is known spreads this many texels. At an
   * eighth (REGULAR_LEVEL, after the last search there and before the finer levels refine its vectors) it carries
   * the motion of corners, curves and texture along outlines and into fills, which the finer levels then keep; at
   * the finest level it settles what refinement left, as strongly as the picture is cel (fg-stats.wgsl).
   * Counted for a working height of 360 lines and scaled with it (regularSteps), so they reach as far relative to
   * the picture: at 1280×720, twice as many.
   */
  regularize: { coarse: number; finest: number };
}
const plan = (steps: Step[], synth: number, regularize: ModePlan["regularize"]): ModePlan => ({
  steps,
  coarsest: steps[0].level,
  finest: steps[steps.length - 1].level,
  synth,
  regularize,
});
export const FRAME_GEN_MODES: Record<Quality, ModePlan> = {
  // Every mode estimates both directions (synthesis needs both to tell what an object uncovers from what it
  // covers), regularizes them (fg-median.wgsl) and checks each against the other.
  // Every mode starts at a thirty-second (±6 texels, about ±190 working pixels) and searches again at a
  // sixteenth around it. With the dominant-motion estimate's ±128 px, pans up to 128 working pixels per frame
  // are followed (measured at 640×360; 150 px only in part, 180 px not).
  // Fast: then an eighth for smaller objects and a quarter with sub-pixel vectors: the cheapest motion that
  // still keeps moving objects in place and captions sharp.
  fast: plan(
    [
      { level: 5, op: "search", patch: 1, radius: 6 },
      { level: 4, op: "seek", patch: 1, radius: 4 },
      { level: 3, op: "seek", patch: 2, radius: 6 },
      { level: 2, op: "refine", patch: 1, radius: 1, subpixel: true },
    ],
    0,
    // Its finest level is a quarter, right under the eighth: fewer steps keep a fast pan of long straight lines as
    // smooth (measured: roughness 0.103 with 10 and 6, 0.088 with 6 and 4) and compressed anime as clean.
    { coarse: 6, finest: 4 },
  ),
  // Balanced: refined down to half size with sub-pixel vectors.
  balanced: plan(
    [
      { level: 5, op: "search", patch: 1, radius: 6 },
      { level: 4, op: "seek", patch: 1, radius: 4 },
      { level: 3, op: "seek", patch: 2, radius: 6 },
      { level: 2, op: "refine", patch: 1, radius: 1 },
      { level: 1, op: "refine", patch: 1, radius: 1, subpixel: true },
    ],
    1,
    { coarse: 10, finest: 6 },
  ),
  // Quality: 5×5 patches at a quarter and a half, a larger synthesis patch and a hold on static edges. At a
  // quarter, texels that still match nothing get a wide search of their own (rescue, ±16 texels): small and thin
  // objects moving further than their own size. Balanced skips it: with its smaller patches the rescue also
  // moves thin lines off their own motion, and it would cost Balanced more than Quality.
  quality: plan(
    [
      { level: 5, op: "search", patch: 1, radius: 6 },
      { level: 4, op: "seek", patch: 1, radius: 4 },
      { level: 3, op: "seek", patch: 2, radius: 5 },
      { level: 2, op: "refine", patch: 2, radius: 1, rescue: 16 },
      { level: 1, op: "refine", patch: 2, radius: 1, subpixel: true },
    ],
    2,
    { coarse: 10, finest: 6 },
  ),
};
/** Frames kept for interpolation (the pacer keeps the same number). */
export const HISTORY = 3;
/** Pyramid level the scene-cut statistics read (1/8 size; every mode estimates motion there). */
const STATS_LEVEL = 3;
/** The pyramid levels built with the 6×6 Gaussian filter (fg-pyramid.wgsl, WIDE): a sixteenth and a thirty-second. */
export const WIDE_FROM = 4;
const LAMBDA = { search: 0.0015, refine: 0.004 };
/** The pyramid level whose flat share tells how much of the picture is cel (fg-stats.wgsl): a quarter. */
const CEL_LEVEL = 2;
/**
 * Regularization steps at a working height (the plan counts them for 360 lines): what is known must spread as far
 * relative to the picture at 720 lines as at 360. Measured on compressed anime drawn at 1280×720, phase 6 → plan
 * steps → twice them, Quality: fingers jitter 1.92 → 1.32 → 1.18 times the decoded frames', gaps 0.49% → 0.17% →
 * 0.08% of outline samples; figures jitter 1.88 → 1.49 → 1.35.
 */
export const regularSteps = (steps: number, height: number) => Math.round(steps * Math.max(1, height / 360));
/** The level regularized before refinement (fg-median.wgsl; every mode searches there, and it is STATS_LEVEL). */
export const REGULAR_LEVEL = 3;
type Direction = "forward" | "backward";
/** What the content hint has recognised a stream as (ContentHint.value). */
export type ContentKind = "" | "live" | "animation";
/** Thresholds.content in fg-stats.wgsl. */
export const CONTENT_CODE: Record<ContentKind, number> = { "": 0, live: 1, animation: 2 };
const DIRECTIONS: Direction[] = ["forward", "backward"];
export interface PairStats extends CutStats {
  cut: boolean;
  /** Mean motion-compensated cost (diagnostics). */
  cost: number;
  /** Share of cel texels (fg-stats.wgsl; 0 once the stream is recognised as filmed). Only from readStats. */
  cel?: number;
}

/** One 8×8-workgroup dispatch inside an open compute pass (later dispatches see its writes). */
function dispatch(pass: GPUComputePassEncoder, pipeline: GPUComputePipeline, group: GPUBindGroup, x: number, y: number) {
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(Math.ceil(x / 8), Math.ceil(y / 8));
}

/**
 * Real-time frame interpolation at working resolution (src/core/shaders/fg-*.wgsl, written for WebScaly).
 *
 * Every decoded frame is ingested once: its cleaned picture and its original are copied into a three-frame
 * history, a luma pyramid is built, and motion between it and the previous frame is estimated in both
 * directions (regularized edge-aware at an eighth and at the finest level, median-filtered and checked against
 * each other; fg-median.wgsl) together with scene-cut statistics, the dominant motion and how much of the
 * picture is cel (fg-stats.wgsl), all in one compute pass. For a frame between two history frames at time t, both fields
 * are first projected to t (fg-project.wgsl: where moving content is then, foreground first), and the frame
 * is synthesized into the engine's input texture, so the engine, scaling and presentation run on it exactly
 * as on a decoded frame. Motion is estimated once per pair; 3× and 4× repeat only projection and synthesis.
 * Nothing is read back on the frame path; scene-cut counts arrive asynchronously for diagnostics.
 */
export class FrameGenerator {
  private images: GPUTexture[] = [];
  private originals: GPUTexture[] = [];
  /** pyramids[slot][level] (index 0 unused). */
  private pyramids: GPUTexture[][] = [];
  /**
   * fields[set][direction][level]; index 0 holds the regularized finest field, and the checked final field
   * (vector, round trip, energy) is written back over the finest level.
   */
  private fields: Record<Direction, GPUTexture[]>[] = [];
  /**
   * Regularization (fg-median.wgsl) by level (REGULAR_LEVEL and the finest), per direction: each texel's
   * constants and the estimate, read and written by turns. Used only within an ingest, so shared by both sets.
   */
  private regular: Record<Direction, { data: GPUTexture; states: [GPUTexture, GPUTexture] }>[] = [];
  private stats: GPUBuffer[] = [];
  /**
   * What changes in the pair being analysed (fg-hold.wgsl, which decides whether the pair is a held drawing that
   * changes and whether its motion breaks with the pair before's): counts and weights, 8 words.
   */
  private holdCounts!: GPUBuffer;
  /**
   * The tear check (fg-repair.wgsl): each history frame's strongest luma steps, the synthesized pixels' readings
   * (written by synthesis, read right after it) and the count of torn tiles of the frame being made.
   */
  private steps: GPUTexture[] = [];
  private readings!: GPUTexture;
  private torn!: GPUBuffer;
  /**
   * Per set (cleared when the pair is analysed): [0] the pair is shown as A (fg-repair.wgsl: torn, or a held
   * drawing whose change tears); [1] its motion breaks with the pair before's, so a smaller tear shows it; [2] it is a
   * held drawing that changes (fg-hold.wgsl), confirmed or dropped at ½.
   */
  private repaired: GPUBuffer[] = [];
  /**
   * Per set: whether each finest field texel's vectors continue the pair before's motion (fg-hold.wgsl, CONTINUES), for
   * synthesis; written with the hold passes, valid when they ran for the pair ([3] of `repaired`).
   */
  private continues: GPUTexture[] = [];
  /** Per set: the pair whose decision is made (judged at ½ before its first frame; −1 after the set is analysed). */
  private judged = [-1, -1];
  /** The repair's workgroups for the frame being made (an indirect dispatch: the whole frame or none). */
  private repairSize!: GPUBuffer;
  private edgesGroups: GPUBindGroup[] = [];
  /** Tear check bindings, by the same key as the synthesis bindings. */
  private repairGroups = new Map<string, { detect: GPUBindGroup; decide: GPUBindGroup; repair: GPUBindGroup }>();
  /** What the content hint has recognised the stream as (setContent): "" not yet. */
  private content: ContentKind = "";
  private levels: GPUBuffer[] = [];
  private thresholds: GPUBuffer;
  private params: GPUBuffer[] = [];
  /** The time each parameter buffer last received (keyed by the buffer, so a new buffer is always written). */
  private readonly paramTimes = new WeakMap<GPUBuffer, number>();
  /** Reused for every parameter write (no allocation per generated frame). */
  private readonly paramData = new Float32Array(4);
  private paramIndex = 0;
  private sampler: GPUSampler;
  private readback: GPUBuffer;
  private readbackBusy = false;
  /** Where moving content lands at time t (fg-project.wgsl), one packed vector per finest field texel. */
  private landed!: GPUBuffer;
  private pendingRead = false;
  private owned: (GPUTexture | GPUBuffer)[] = [];
  private pipelines!: {
    downImage: GPUComputePipeline;
    downLevel: GPUComputePipeline;
    /** The levels from WIDE_FROM (fg-pyramid.wgsl, WIDE). */
    downWide: GPUComputePipeline;
    /** By `${op}:${patch}`. */
    motion: Map<string, GPUComputePipeline>;
    /** By level. */
    median: GPUComputePipeline[];
    diffuse: GPUComputePipeline[];
    settle: GPUComputePipeline[];
    check: GPUComputePipeline;
    stats: GPUComputePipeline;
    mark: GPUComputePipeline;
    holdDecide: GPUComputePipeline;
    project: GPUComputePipeline;
    synth: GPUComputePipeline;
    edges: GPUComputePipeline;
    detect: GPUComputePipeline;
    decide: GPUComputePipeline;
    repair: GPUComputePipeline;
  };
  private pyramidGroups: GPUBindGroup[][] = [];
  /** Synthesis bindings by history position (b mod 6 fixes both slots and the field set) and time buffer. */
  private synthGroups = new Map<string, GPUBindGroup>();
  private synthTarget?: GPUTexture;
  /** Projection bindings by history position and time buffer (like the synthesis bindings, minus the target). */
  private projectGroups = new Map<string, GPUBindGroup>();
  private motionGroups = new Map<string, { pipeline: GPUComputePipeline; group: GPUBindGroup; width: number; height: number }[]>();
  /** Pair end (seq of B) → analysed. */
  private analysed = new Set<number>();
  private last = -1;
  private destroyed = false;
  /** Scene cuts reported by the asynchronous readback. */
  cuts = 0;
  /** Pairs whose statistics were read back. */
  pairsRead = 0;
  lastStats?: PairStats;
  readonly plan: ModePlan;
  private sizes: [number, number][] = [];
  private constructor(
    private device: GPUDevice,
    readonly width: number,
    readonly height: number,
    readonly mode: Quality,
  ) {
    this.plan = FRAME_GEN_MODES[mode];
    // Level sizes: each the ceiling half of the one below.
    this.sizes = [[width, height]];
    for (let l = 1; l <= this.plan.coarsest; l++) {
      const [w, h] = this.sizes[l - 1];
      this.sizes.push([Math.max(1, Math.ceil(w / 2)), Math.max(1, Math.ceil(h / 2))]);
    }
    this.thresholds = device.createBuffer({ label: "Frame generation thresholds", size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.readback = device.createBuffer({ label: "Frame generation statistics readback", size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
    this.owned.push(this.thresholds, this.readback);
  }
  /** Compiles (or reuses) the pipelines and allocates history, pyramids and fields inside error scopes. */
  static async create(device: GPUDevice, width: number, height: number, mode: Quality): Promise<FrameGenerator> {
    const g = new FrameGenerator(device, width, height, mode);
    try {
      const [, allocated] = scoped(device, "Frame generation surfaces", () => g.allocate());
      await Promise.all([allocated, g.compile()]);
      if (g.destroyed) return g;
      const [, bound] = scoped(device, "Frame generation bindings", () => g.bindPyramids());
      await bound;
      return g;
    } catch (e) {
      g.destroy();
      throw e;
    }
  }
  private allocate() {
    const d = this.device,
      p = this.plan;
    const make = (w: number, h: number, label: string, format: GPUTextureFormat = "rgba16float") => {
      const t = texture(d, w, h, label, format);
      this.owned.push(t);
      return t;
    };
    for (let s = 0; s < HISTORY; s++) {
      this.images.push(make(this.width, this.height, `Frame generation history ${s}`));
      this.originals.push(make(this.width, this.height, `Frame generation original ${s}`, "rgba8unorm"));
      this.steps.push(make(this.width, this.height, `Frame generation luma steps ${s}`, "rgba8unorm"));
      const levels: GPUTexture[] = [];
      for (let l = 1; l <= p.coarsest; l++) levels[l] = make(...this.sizes[l], `Frame generation pyramid ${s}:${l}`);
      this.pyramids.push(levels);
    }
    for (let set = 0; set < 2; set++) {
      const fields = {} as Record<Direction, GPUTexture[]>;
      for (const dir of DIRECTIONS) {
        const levels: GPUTexture[] = [];
        for (let l = p.finest; l <= p.coarsest; l++) levels[l] = make(...this.sizes[l], `Frame generation ${dir} field ${set}:${l}`);
        levels[0] = make(...this.sizes[p.finest], `Frame generation ${dir} field ${set}`);
        fields[dir] = levels;
      }
      this.fields.push(fields);
      const stats = d.createBuffer({ label: `Frame generation statistics ${set}`, size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      this.stats.push(stats);
      this.owned.push(stats);
      const repaired = d.createBuffer({ label: `Frame generation repaired ${set}`, size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.repaired.push(repaired);
      this.owned.push(repaired);
      this.continues.push(make(...this.sizes[p.finest], `Frame generation motion continuity ${set}`, "rgba8unorm"));
    }
    this.readings = make(this.width, this.height, "Frame generation readings");
    this.torn = d.createBuffer({ label: "Frame generation torn tiles", size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.holdCounts = d.createBuffer({ label: "Frame generation held drawing counts", size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.repairSize = d.createBuffer({ label: "Frame generation repair size", size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT });
    this.owned.push(this.torn, this.holdCounts, this.repairSize);
    const [fw, fh] = this.sizes[p.finest];
    for (const l of [REGULAR_LEVEL, p.finest]) {
      const [w, h] = this.sizes[l];
      this.regular[l] = {} as Record<Direction, { data: GPUTexture; states: [GPUTexture, GPUTexture] }>;
      for (const dir of DIRECTIONS)
        this.regular[l][dir] = {
          data: make(w, h, `Frame generation ${dir} regularization data:${l}`, "rgba32uint"),
          states: [make(w, h, `Frame generation ${dir} regularization ${l}:0`, "rgba32uint"), make(w, h, `Frame generation ${dir} regularization ${l}:1`, "rgba32uint")],
        };
    }
    this.landed = d.createBuffer({ label: "Frame generation landing vectors", size: Math.max(16, fw * fh * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.owned.push(this.landed);
    for (const step of p.steps) {
      const buffer = d.createBuffer({ label: `Frame generation level ${step.level}`, size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const data = new ArrayBuffer(16);
      new Float32Array(data, 0, 1)[0] = 2 ** step.level;
      new Int32Array(data, 4, 1)[0] = step.op === "refine" ? (step.rescue ?? 0) : step.radius;
      new Float32Array(data, 8, 1)[0] = step.op === "refine" ? LAMBDA.refine : LAMBDA.search;
      new Uint32Array(data, 12, 1)[0] = step.subpixel ? 1 : 0;
      d.queue.writeBuffer(buffer, 0, data);
      this.levels[step.level] = buffer;
      this.owned.push(buffer);
    }
    const t = CUT_THRESHOLDS;
    d.queue.writeBuffer(this.thresholds, 0, new Float32Array([t.costRatio, t.costFloor, t.lumaStep, t.certain, t.bad, t.histogram, 2 ** STATS_LEVEL, CONTENT_CODE[this.content]]));
    for (let i = 0; i < 4; i++) {
      const buffer = d.createBuffer({ label: `Frame generation time ${i}`, size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.params.push(buffer);
      this.owned.push(buffer);
    }
  }
  private async compile() {
    const d = this.device,
      p = this.plan;
    const compute = (key: string, code: string, label: string, entryPoint: string, constants?: Record<string, number>) =>
      cachedPipeline(
        d,
        key,
        () => checkedShader(d, code, label),
        (module) => d.createComputePipelineAsync({ label, layout: "auto", compute: { module, entryPoint, constants } }),
      );
    const motion = new Map<string, GPUComputePipeline>();
    const kinds = new Set(p.steps.map((s) => `${s.op}:${s.patch}`));
    const scale = 2 ** p.finest;
    const [downImage, downLevel, downWide, medianCoarse, median, diffuseCoarse, diffuse, settleCoarse, settle, check, stats, mark, holdDecide, project, synth, edges, detect, decide, repair] = await Promise.all([
      compute("fg:down:image", pyramidWGSL, "Frame generation pyramid (image)", "down", { FROM_IMAGE: 1 }),
      compute("fg:down:level", pyramidWGSL, "Frame generation pyramid", "down", { FROM_IMAGE: 0, WIDE: 0 }),
      compute("fg:down:wide", pyramidWGSL, "Frame generation pyramid (wide)", "down", { FROM_IMAGE: 0, WIDE: 1 }),
      compute(`fg:median:${2 ** REGULAR_LEVEL}:raw`, medianWGSL, "Frame generation regularization data", "median", { SCALE: 2 ** REGULAR_LEVEL, MEDIAN: 0 }),
      compute(`fg:median:${scale}`, medianWGSL, "Frame generation vector median", "median", { SCALE: scale }),
      compute("fg:diffuse:coarse", medianWGSL, "Frame generation regularization", "diffuse", { ADAPTIVE: 0 }),
      compute("fg:diffuse:finest", medianWGSL, "Frame generation regularization", "diffuse", { ADAPTIVE: 1 }),
      compute("fg:settle:coarse", medianWGSL, "Frame generation regularization (last step)", "settle", { ADAPTIVE: 0 }),
      compute("fg:settle:finest", medianWGSL, "Frame generation regularization (last step)", "settle", { ADAPTIVE: 1 }),
      compute(`fg:check:${scale}`, medianWGSL, "Frame generation round trip", "check", { SCALE: scale }),
      compute("fg:stats", statsWGSL, "Frame generation scene statistics", "main"),
      compute(`fg:hold:mark:${scale}`, holdWGSL, "Frame generation held drawings", "mark", { SCALE: scale }),
      compute(`fg:hold:decide:${scale}`, holdWGSL, "Frame generation held drawing decision", "decide", { SCALE: scale }),
      compute(`fg:project:${scale}`, projectWGSL, "Frame generation projection", "main", { SCALE: scale }),
      compute(`fg:synth:${p.synth}:${scale}`, synthWGSL, "Frame generation synthesis", "main", { MODE: p.synth, SCALE: scale }),
      compute("fg:repair:edges", repairWGSL, "Frame generation luma steps", "edges"),
      compute("fg:repair:detect", repairWGSL, "Frame generation tear check", "detect"),
      compute("fg:repair:decide", repairWGSL, "Frame generation tear decision", "decide"),
      compute("fg:repair:repair", repairWGSL, "Frame generation tear repair", "repair"),
      ...[...kinds].map(async (kind) => {
        const [op, patch] = kind.split(":");
        motion.set(kind, await compute(`fg:${kind}`, motionWGSL, `Frame generation motion ${op}`, op, { PATCH: Number(patch), CENSUS_ON: kind === "search:1" || kind === "seek:1" ? 1 : 0 }));
      }),
    ]);
    this.pipelines = {
      downImage: downImage as GPUComputePipeline,
      downLevel: downLevel as GPUComputePipeline,
      downWide: downWide as GPUComputePipeline,
      motion,
      median: Object.assign([], { [REGULAR_LEVEL]: medianCoarse as GPUComputePipeline, [p.finest]: median as GPUComputePipeline }),
      diffuse: Object.assign([], { [REGULAR_LEVEL]: diffuseCoarse as GPUComputePipeline, [p.finest]: diffuse as GPUComputePipeline }),
      settle: Object.assign([], { [REGULAR_LEVEL]: settleCoarse as GPUComputePipeline, [p.finest]: settle as GPUComputePipeline }),
      check: check as GPUComputePipeline,
      stats: stats as GPUComputePipeline,
      mark: mark as GPUComputePipeline,
      holdDecide: holdDecide as GPUComputePipeline,
      project: project as GPUComputePipeline,
      synth: synth as GPUComputePipeline,
      edges: edges as GPUComputePipeline,
      detect: detect as GPUComputePipeline,
      decide: decide as GPUComputePipeline,
      repair: repair as GPUComputePipeline,
    };
  }
  /** The pipeline that builds pyramid level l from the one below (the image for level 1). */
  private downPipeline(l: number) {
    return l === 1 ? this.pipelines.downImage : l >= WIDE_FROM ? this.pipelines.downWide : this.pipelines.downLevel;
  }
  private bindPyramids() {
    const d = this.device;
    for (let s = 0; s < HISTORY; s++) {
      const groups: GPUBindGroup[] = [];
      for (let l = 1; l <= this.plan.coarsest; l++) {
        const pipeline = this.downPipeline(l);
        groups[l] = d.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: (l === 1 ? this.images[s] : this.pyramids[s][l - 1]).createView() },
            { binding: 1, resource: this.pyramids[s][l].createView() },
          ],
        });
      }
      this.pyramidGroups.push(groups);
      this.edgesGroups.push(
        d.createBindGroup({
          layout: this.pipelines.edges.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: this.images[s].createView() },
            { binding: 1, resource: this.steps[s].createView() },
          ],
        }),
      );
    }
  }
  /**
   * Motion passes for the pair ending in history slot `b` (A in the slot before), writing field set `set`; `prev`:
   * whether the frame before A is in the slot before that (for held drawings, fg-hold.wgsl).
   */
  private motionPasses(b: number, set: number, prev: boolean) {
    const key = `${b}:${set}:${prev}`;
    let passes = this.motionGroups.get(key);
    if (passes) return passes;
    const d = this.device,
      p = this.plan,
      a = (b + HISTORY - 1) % HISTORY;
    passes = [];
    const add = (pipeline: GPUComputePipeline, entries: [number, GPUTexture | GPUSampler | GPUBuffer][], l: number) =>
      passes!.push({
        pipeline,
        group: d.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: entries.map(([binding, r]) => ({ binding, resource: "createView" in r ? r.createView() : "mapState" in r ? { buffer: r } : r })),
        }),
        width: this.sizes[l][0],
        height: this.sizes[l][1],
      });
    const { forward, backward } = this.fields[set];
    // Regularization of level l: median and each texel's constants (field → data), the steps (data → states by
    // turns), the last one written to `out`.
    const regularize = (l: number, steps: number, out: Record<Direction, GPUTexture>) => {
      const reg = this.regular[l];
      add(
        this.pipelines.median[l],
        [
          [0, forward[l]],
          [1, backward[l]],
          [4, reg.forward.data],
          [5, reg.backward.data],
          [6, this.pyramids[a][l]],
          [7, this.pyramids[b][l]],
          [8, this.images[a]],
          [9, this.images[b]],
          [10, this.sampler],
        ],
        l,
      );
      let from: Record<Direction, GPUTexture> = { forward: reg.forward.data, backward: reg.backward.data };
      for (let i = 0; i < steps - 1; i++) {
        const to = { forward: reg.forward.states[i % 2], backward: reg.backward.states[i % 2] };
        add(
          this.pipelines.diffuse[l],
          [
            [11, reg.forward.data],
            [12, reg.backward.data],
            [13, from.forward],
            [14, from.backward],
            [15, to.forward],
            [16, to.backward],
            [17, this.stats[set]],
          ],
          l,
        );
        from = to;
      }
      add(
        this.pipelines.settle[l],
        [
          [2, out.forward],
          [3, out.backward],
          [11, reg.forward.data],
          [12, reg.backward.data],
          [13, from.forward],
          [14, from.backward],
          [17, this.stats[set]],
        ],
        l,
      );
    };
    // Scene statistics and the dominant motion (fg-stats.wgsl) from the eighth level as searched, before it is
    // regularized: a single workgroup of 256 invocations.
    const statsPass = () =>
      passes!.push({
        pipeline: this.pipelines.stats,
        group: d.createBindGroup({
          layout: this.pipelines.stats.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: this.fields[set].forward[STATS_LEVEL].createView() },
            { binding: 1, resource: this.pyramids[a][STATS_LEVEL].createView() },
            { binding: 2, resource: this.pyramids[b][STATS_LEVEL].createView() },
            { binding: 3, resource: { buffer: this.thresholds } },
            { binding: 4, resource: { buffer: this.stats[set] } },
            { binding: 5, resource: this.pyramids[a][CEL_LEVEL].createView() },
          ],
        }),
        width: 8,
        height: 8,
      });
    // Level by level, both directions: the regularization needs both of a level before the next finer one.
    for (const step of p.steps) {
      const l = step.level;
      for (const dir of DIRECTIONS) {
        const [from, to] = dir === "forward" ? [a, b] : [b, a];
        const fields = this.fields[set][dir];
        const pipeline = this.pipelines.motion.get(`${step.op}:${step.patch}`)!;
        const entries: GPUBindGroupEntry[] = [
          { binding: 0, resource: this.pyramids[from][l].createView() },
          { binding: 1, resource: this.pyramids[to][l].createView() },
          { binding: 2, resource: { buffer: this.levels[l] } },
          { binding: 3, resource: fields[l].createView() },
        ];
        if (step.op !== "search") entries.push({ binding: 4, resource: fields[l + 1].createView() });
        passes.push({ pipeline, group: d.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }), width: this.sizes[l][0], height: this.sizes[l][1] });
      }
      if (l === STATS_LEVEL) statsPass();
      if (l === REGULAR_LEVEL && l !== p.finest) regularize(l, regularSteps(p.regularize.coarse, this.height), { forward: forward[l], backward: backward[l] });
    }
    // The finest level into index 0, then the round trip (index 0 → back over the raw finest level).
    regularize(p.finest, regularSteps(p.regularize.finest, this.height), { forward: forward[0], backward: backward[0] });
    add(
      this.pipelines.check,
      [
        [0, forward[0]],
        [1, backward[0]],
        [2, forward[p.finest]],
        [3, backward[p.finest]],
      ],
      p.finest,
    );
    // Whether this pair is a drawing held on twos or threes that changes, and whether its motion breaks with the pair
    // before's (fg-hold.wgsl), judged with the frame before A and the pair before's fields: without them (the first
    // pair after a seek, a pause or a rebuild) neither can be judged, and the pair is made as usual.
    if (prev) this.holdPasses(add, a, b, set);
    this.motionGroups.set(key, passes);
    return passes;
  }
  /** The held-drawing and motion-continuity passes of a pair whose frame before A is in history (fg-hold.wgsl). */
  private holdPasses(add: (pipeline: GPUComputePipeline, entries: [number, GPUTexture | GPUSampler | GPUBuffer][], l: number) => void, a: number, b: number, set: number) {
    const p = this.plan;
    add(
      this.pipelines.mark,
      [
        [0, this.images[(b + HISTORY - 2) % HISTORY]],
        [1, this.images[a]],
        [2, this.images[b]],
        [3, this.sampler],
        [4, this.stats[set]],
        [8, this.holdCounts],
        [10, this.field(set, "forward")],
        [11, this.field(1 - set, "backward")],
        [12, this.continues[set]],
        [13, this.field(set, "backward")],
      ],
      p.finest,
    );
    add(
      this.pipelines.holdDecide,
      [
        [1, this.images[a]],
        [4, this.stats[set]],
        [8, this.holdCounts],
        [9, this.repaired[set]],
      ],
      p.finest,
    );
  }
  /** The final field of one direction for a pair: regularized vector, round trip, energy. */
  private field(set: number, dir: Direction) {
    return this.fields[set][dir][this.plan.finest];
  }
  /**
   * What the content hint (renderer.ts) has recognised the stream as. "live" (filmed video): the pair statistics report
   * no cel share (fg-stats.wgsl), so none of the behaviour meant for drawings applies (held drawings and the whole-frame
   * tear repair showing A); the finest fields are regularized at full strength (fg-median.wgsl, LIVE_STRENGTH), and a
   * pair is shown as A only when its frame at ½ came apart across a large share of its tiles (fg-repair.wgsl, WRECKED:
   * an unsolvable motion-blur collage, a missed cut).
   * "animation": the tear check also covers drawn pictures over detailed painted backgrounds, whose flat
   * share is below what keeps filmed video out (fg-repair.wgsl, CEL_DRAWN). "" (undecided): as for neither. Takes effect
   * from the next pair analysed; costs nothing on the frame path.
   */
  setContent(content: ContentKind) {
    if (this.destroyed || content === this.content) return;
    this.content = content;
    this.device.queue.writeBuffer(this.thresholds, 28, new Float32Array([CONTENT_CODE[content]]));
  }
  /** setContent("live") or back to undecided (the lab's filmed-video cases). */
  setLive(live: boolean) {
    this.setContent(live ? "live" : "");
  }
  /** Starts a new segment: the next frame is ingested without a pair (after a seek, pause or rebuild). */
  reset() {
    this.last = -1;
    this.analysed.clear();
  }
  /** Whether frames seq − 1 and seq were analysed as a pair (interpolation between them is possible). */
  hasPair(seq: number) {
    return this.analysed.has(seq);
  }
  /**
   * Takes decoded frame `seq` into history: `pre` (rgba16float, the cleaned working frame) and `work` (the
   * captured original, for the comparison split). When frame seq − 1 is the previous ingested frame, motion
   * between them is estimated. Returns whether the pair was analysed.
   */
  ingest(encoder: GPUCommandEncoder, pre: GPUTexture, work: GPUTexture, seq: number): boolean {
    if (this.destroyed) return false;
    const slot = seq % HISTORY,
      size = [this.width, this.height];
    encoder.copyTextureToTexture({ texture: pre }, { texture: this.images[slot] }, size);
    encoder.copyTextureToTexture({ texture: work }, { texture: this.originals[slot] }, size);
    // History slots are reused: a pair that loses one of its frames is gone.
    this.analysed.delete(seq - 2);
    this.analysed.delete(seq);
    // The first frame after creation or a reset has nothing before it (−1 is "none", not frame −1).
    const paired = this.last >= 0 && this.last === seq - 1;
    // The frame before the pair's A is still in history when the pair before was analysed too.
    const prev = paired && this.analysed.has(seq - 1);
    this.last = seq;
    const set = seq % 2;
    // Pyramid, motion, median, round trip and statistics: one compute pass, one dispatch each.
    if (paired) {
      encoder.clearBuffer(this.holdCounts);
      encoder.clearBuffer(this.repaired[set]);
      this.judged[set] = -1;
    }
    const pass = encoder.beginComputePass();
    for (let l = 1; l <= this.plan.coarsest; l++) {
      dispatch(pass, this.downPipeline(l), this.pyramidGroups[slot][l], ...this.sizes[l]);
    }
    // The frame's strongest luma steps, for the tear check of frames made from it (fg-repair.wgsl).
    dispatch(pass, this.pipelines.edges, this.edgesGroups[slot], this.width, this.height);
    if (paired) {
      for (const step of this.motionPasses(slot, set, prev)) {
        if (step.pipeline === this.pipelines.stats || step.pipeline === this.pipelines.holdDecide) {
          pass.setPipeline(step.pipeline);
          pass.setBindGroup(0, step.group);
          pass.dispatchWorkgroups(1);
        } else dispatch(pass, step.pipeline, step.group, step.width, step.height);
      }
    }
    pass.end();
    if (!paired) return false;
    if (!this.readbackBusy) {
      encoder.copyBufferToBuffer(this.stats[set], 0, this.readback, 0, 16);
      this.pendingRead = true;
    }
    this.analysed.add(seq);
    return true;
  }
  /** Call after submitting an ingest: reads its scene statistics back without blocking anything. */
  collect() {
    if (!this.pendingRead || this.readbackBusy || this.destroyed) return;
    this.pendingRead = false;
    this.readbackBusy = true;
    const buffer = this.readback;
    void buffer
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        if (this.destroyed) return;
        const s = parse(buffer.getMappedRange());
        buffer.unmap();
        this.lastStats = s;
        this.pairsRead++;
        if (s.cut) this.cuts++;
      })
      .catch(() => {})
      .finally(() => {
        this.readbackBusy = false;
      });
  }
  /** Statistics of the pair ending at `seq`, read back now (tests and the lab; not used per frame). */
  async readStats(seq: number): Promise<PairStats> {
    const staging = this.device.createBuffer({ size: 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const encoder = this.device.createCommandEncoder();
      encoder.copyBufferToBuffer(this.stats[seq % 2], 0, staging, 0, 32);
      this.device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      return parse(staging.getMappedRange());
    } finally {
      staging.destroy();
    }
  }
  /** Frame `seq` itself (slot k = 0) into `target`, and its original into `original` when given. */
  show(encoder: GPUCommandEncoder, seq: number, target: GPUTexture, original?: GPUTexture) {
    const slot = seq % HISTORY,
      size = [this.width, this.height];
    encoder.copyTextureToTexture({ texture: this.images[slot] }, { texture: target }, size);
    if (original) encoder.copyTextureToTexture({ texture: this.originals[slot] }, { texture: original }, size);
  }
  /**
   * The frame at time t between `b − 1` and `b` into `target` (rgba16float storage). `original` receives the
   * nearer decoded frame's original, so the comparison split shows what the native video shows.
   */
  synth(encoder: GPUCommandEncoder, b: number, t: number, target: GPUTexture, original?: GPUTexture) {
    // A pair is judged once, at ½, where a tear shows most: at 3× and 4× its first frame lies nearer A and tears
    // less, so judged by itself it would be shown as made and the later ones as A (fg-repair.wgsl keeps the pair's
    // decision). The frame at ½ made for that is overwritten by the one asked for.
    const set = b % 2;
    if (this.judged[set] !== b) {
      this.judged[set] = b;
      if (t !== 0.5) this.make(encoder, b, 0.5, target);
    }
    this.make(encoder, b, t, target);
    if (original)
      encoder.copyTextureToTexture({ texture: this.originals[t < 0.5 ? (b - 1 + HISTORY) % HISTORY : b % HISTORY] }, { texture: original }, [this.width, this.height]);
  }
  /** Projection, synthesis, the tear check and, for a pair shown as A, the repair: the frame at t into `target`. */
  private make(encoder: GPUCommandEncoder, b: number, t: number, target: GPUTexture) {
    const d = this.device,
      slotB = b % HISTORY,
      slotA = (b - 1 + HISTORY) % HISTORY,
      set = b % 2,
      index = this.paramIndex++ % this.params.length,
      params = this.params[index];
    // At 2× every buffer holds ½ after the first round, and at 3×/4× the times repeat: a buffer only ever
    // changes here, so one that already holds t is left alone (the shader reads the same bytes).
    if (this.paramTimes.get(params) !== t) {
      this.paramData[0] = t;
      d.queue.writeBuffer(params, 0, this.paramData);
      this.paramTimes.set(params, t);
    }
    const pipeline = this.pipelines.synth;
    // Bindings are made once per combination (at most 6 × 4) instead of on every generated frame.
    if (target !== this.synthTarget) {
      this.synthGroups.clear();
      this.repairGroups.clear();
      this.synthTarget = target;
    }
    const key = `${b % (HISTORY * 2)}:${index}`;
    let group = this.synthGroups.get(key);
    if (!group) {
      group = d.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.images[slotA].createView() },
          { binding: 1, resource: this.images[slotB].createView() },
          { binding: 2, resource: this.field(set, "forward").createView() },
          { binding: 3, resource: this.field(set, "backward").createView() },
          { binding: 4, resource: this.sampler },
          { binding: 5, resource: { buffer: this.stats[set] } },
          { binding: 6, resource: { buffer: params } },
          { binding: 7, resource: target.createView() },
          { binding: 8, resource: { buffer: this.landed } },
          { binding: 10, resource: this.readings.createView() },
          { binding: 11, resource: this.continues[set].createView() },
          { binding: 12, resource: { buffer: this.repaired[set] } },
        ],
      });
      this.synthGroups.set(key, group);
    }
    let check = this.repairGroups.get(key);
    if (!check) {
      check = {
        detect: d.createBindGroup({
          layout: this.pipelines.detect.getBindGroupLayout(0),
          entries: [
            { binding: 2, resource: target.createView() },
            { binding: 3, resource: this.readings.createView() },
            { binding: 4, resource: this.steps[slotA].createView() },
            { binding: 5, resource: this.steps[slotB].createView() },
            { binding: 6, resource: this.sampler },
            { binding: 7, resource: { buffer: params } },
            { binding: 8, resource: { buffer: this.torn } },
            { binding: 10, resource: { buffer: this.stats[set] } },
          ],
        }),
        decide: d.createBindGroup({
          layout: this.pipelines.decide.getBindGroupLayout(0),
          entries: [
            { binding: 8, resource: { buffer: this.torn } },
            { binding: 9, resource: this.images[slotA].createView() },
            { binding: 10, resource: { buffer: this.stats[set] } },
            { binding: 13, resource: { buffer: this.repaired[set] } },
            { binding: 14, resource: { buffer: this.repairSize } },
          ],
        }),
        repair: d.createBindGroup({
          layout: this.pipelines.repair.getBindGroupLayout(0),
          entries: [
            { binding: 9, resource: this.images[slotA].createView() },
            { binding: 11, resource: target.createView() },
          ],
        }),
      };
      this.repairGroups.set(key, check);
    }
    let projection = this.projectGroups.get(key);
    if (!projection) {
      projection = d.createBindGroup({
        layout: this.pipelines.project.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.field(set, "forward").createView() },
          { binding: 1, resource: this.field(set, "backward").createView() },
          { binding: 2, resource: { buffer: this.stats[set] } },
          { binding: 3, resource: { buffer: params } },
          { binding: 4, resource: { buffer: this.landed } },
          { binding: 5, resource: this.continues[set].createView() },
          { binding: 6, resource: { buffer: this.repaired[set] } },
        ],
      });
      this.projectGroups.set(key, projection);
    }
    // Where moving content is at t, then the frame, then the tear check and, if the frame tore, A in its place (one
    // pass: each dispatch sees the writes of the ones before it).
    encoder.clearBuffer(this.landed);
    encoder.clearBuffer(this.torn);
    const pass = encoder.beginComputePass();
    dispatch(pass, this.pipelines.project, projection, ...this.sizes[this.plan.finest]);
    dispatch(pass, pipeline, group, this.width, this.height);
    dispatch(pass, this.pipelines.detect, check.detect, this.width, this.height);
    pass.setPipeline(this.pipelines.decide);
    pass.setBindGroup(0, check.decide);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(this.pipelines.repair);
    pass.setBindGroup(0, check.repair);
    pass.dispatchWorkgroupsIndirect(this.repairSize, 0);
    pass.end();
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    // Destruction waits for submitted work that uses these resources.
    for (const r of this.owned) r.destroy();
    this.owned = [];
    this.motionGroups.clear();
    this.synthGroups.clear();
    this.projectGroups.clear();
    this.repairGroups.clear();
    this.edgesGroups = [];
    this.synthTarget = undefined;
    this.analysed.clear();
  }
}
function parse(range: ArrayBuffer): PairStats {
  const u = new Uint32Array(range.slice(0, Math.min(32, range.byteLength))),
    f = new Float32Array(u.buffer);
  // The GPU's own decision; isSceneCut() applies the same rule to the same numbers (checked by the GPU tests).
  const stats: PairStats = { bad: f[1], histogram: f[2], cost: f[3], cut: u[0] !== 0 };
  if (f.length > 6) stats.cel = f[6];
  return stats;
}
