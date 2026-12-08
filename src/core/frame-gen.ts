import { checkedShader, texture } from "./device";
import { cachedPipeline } from "./pipeline-cache";
import { scoped } from "./enhancement";
import { CUT_THRESHOLDS, type CutStats } from "./frame-pacing";
import type { Quality } from "../shared/settings-core";
import pyramidWGSL from "./shaders/fg-pyramid.wgsl?raw";
import motionWGSL from "./shaders/fg-motion.wgsl?raw";
import medianWGSL from "./shaders/fg-median.wgsl?raw";
import statsWGSL from "./shaders/fg-stats.wgsl?raw";
import synthWGSL from "./shaders/fg-synth.wgsl?raw";

/**
 * One motion step at a pyramid level (1 = half the working size, 4 = a sixteenth): "search" is exhaustive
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
}
interface ModePlan {
  /** Coarsest first. */
  steps: Step[];
  coarsest: number;
  finest: number;
  synth: number;
}
const plan = (steps: Step[], synth: number): ModePlan => ({
  steps,
  coarsest: steps[0].level,
  finest: steps[steps.length - 1].level,
  synth,
});
export const FRAME_GEN_MODES: Record<Quality, ModePlan> = {
  // Every mode estimates both directions (synthesis needs both to tell what an object uncovers from what it
  // covers), filters each with a vector median and checks each against the other.
  // Fast: a sixteenth for large motion (a fast pan), an eighth for smaller objects, then a quarter with
  // sub-pixel vectors: the cheapest motion that still keeps moving objects in place and captions sharp.
  fast: plan(
    [
      { level: 4, op: "search", patch: 1, radius: 4 },
      { level: 3, op: "seek", patch: 2, radius: 6 },
      { level: 2, op: "refine", patch: 1, radius: 1, subpixel: true },
    ],
    0,
  ),
  // Balanced: refined down to half size with sub-pixel vectors.
  balanced: plan(
    [
      { level: 4, op: "search", patch: 1, radius: 4 },
      { level: 3, op: "seek", patch: 2, radius: 6 },
      { level: 2, op: "refine", patch: 1, radius: 1 },
      { level: 1, op: "refine", patch: 1, radius: 1, subpixel: true },
    ],
    1,
  ),
  // Quality: 5×5 patches at a quarter and a half, a larger synthesis patch and a hold on static edges.
  quality: plan(
    [
      { level: 4, op: "search", patch: 1, radius: 4 },
      { level: 3, op: "seek", patch: 2, radius: 5 },
      { level: 2, op: "refine", patch: 2, radius: 1 },
      { level: 1, op: "refine", patch: 2, radius: 1, subpixel: true },
    ],
    2,
  ),
};
/** Frames kept for interpolation (the pacer keeps the same number). */
export const HISTORY = 3;
/** Pyramid level the scene-cut statistics read (1/8 size; every mode estimates motion there). */
const STATS_LEVEL = 3;
const LAMBDA = { search: 0.0015, refine: 0.004 };
type Direction = "forward" | "backward";
const DIRECTIONS: Direction[] = ["forward", "backward"];
export interface PairStats extends CutStats {
  cut: boolean;
  /** Mean motion-compensated cost (diagnostics). */
  cost: number;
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
 * directions (median-filtered and checked against each other) together with scene-cut statistics and the
 * dominant motion, all in one compute pass. A frame between two history frames is then
 * synthesized for any t into the engine's input texture, so the engine, scaling and presentation run on it
 * exactly as on a decoded frame. Nothing is read back on the frame path; scene-cut counts arrive
 * asynchronously for diagnostics.
 */
export class FrameGenerator {
  private images: GPUTexture[] = [];
  private originals: GPUTexture[] = [];
  /** pyramids[slot][level] (index 0 unused). */
  private pyramids: GPUTexture[][] = [];
  /**
   * fields[set][direction][level]; index 0 holds the median-filtered finest field, and the checked final field
   * (vector, round trip, energy) is written back over the finest level.
   */
  private fields: Record<Direction, GPUTexture[]>[] = [];
  private stats: GPUBuffer[] = [];
  private levels: GPUBuffer[] = [];
  private thresholds: GPUBuffer;
  private params: GPUBuffer[] = [];
  private paramIndex = 0;
  private sampler: GPUSampler;
  private readback: GPUBuffer;
  private readbackBusy = false;
  private pendingRead = false;
  private owned: (GPUTexture | GPUBuffer)[] = [];
  private pipelines!: {
    downImage: GPUComputePipeline;
    downLevel: GPUComputePipeline;
    /** By `${op}:${patch}`. */
    motion: Map<string, GPUComputePipeline>;
    median: GPUComputePipeline;
    check: GPUComputePipeline;
    stats: GPUComputePipeline;
    synth: GPUComputePipeline;
  };
  private pyramidGroups: GPUBindGroup[][] = [];
  /** Synthesis bindings by history position (b mod 6 fixes both slots and the field set) and time buffer. */
  private synthGroups = new Map<string, GPUBindGroup>();
  private synthTarget?: GPUTexture;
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
    }
    for (const step of p.steps) {
      const buffer = d.createBuffer({ label: `Frame generation level ${step.level}`, size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const data = new ArrayBuffer(16);
      new Float32Array(data, 0, 1)[0] = 2 ** step.level;
      new Int32Array(data, 4, 1)[0] = step.radius;
      new Float32Array(data, 8, 1)[0] = step.op === "refine" ? LAMBDA.refine : LAMBDA.search;
      new Uint32Array(data, 12, 1)[0] = step.subpixel ? 1 : 0;
      d.queue.writeBuffer(buffer, 0, data);
      this.levels[step.level] = buffer;
      this.owned.push(buffer);
    }
    const t = CUT_THRESHOLDS;
    d.queue.writeBuffer(this.thresholds, 0, new Float32Array([t.costRatio, t.costFloor, t.lumaStep, t.certain, t.bad, t.histogram, 2 ** STATS_LEVEL, 0]));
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
    const [downImage, downLevel, median, check, stats, synth] = await Promise.all([
      compute("fg:down:image", pyramidWGSL, "Frame generation pyramid (image)", "down", { FROM_IMAGE: 1 }),
      compute("fg:down:level", pyramidWGSL, "Frame generation pyramid", "down", { FROM_IMAGE: 0 }),
      compute("fg:median", medianWGSL, "Frame generation vector median", "median"),
      compute(`fg:check:${scale}`, medianWGSL, "Frame generation round trip", "check", { SCALE: scale }),
      compute("fg:stats", statsWGSL, "Frame generation scene statistics", "main"),
      compute(`fg:synth:${p.synth}:${scale}`, synthWGSL, "Frame generation synthesis", "main", { MODE: p.synth, SCALE: scale }),
      ...[...kinds].map(async (kind) => {
        const [op, patch] = kind.split(":");
        motion.set(kind, await compute(`fg:${kind}`, motionWGSL, `Frame generation motion ${op}`, op, { PATCH: Number(patch) }));
      }),
    ]);
    this.pipelines = {
      downImage: downImage as GPUComputePipeline,
      downLevel: downLevel as GPUComputePipeline,
      motion,
      median: median as GPUComputePipeline,
      check: check as GPUComputePipeline,
      stats: stats as GPUComputePipeline,
      synth: synth as GPUComputePipeline,
    };
  }
  private bindPyramids() {
    const d = this.device;
    for (let s = 0; s < HISTORY; s++) {
      const groups: GPUBindGroup[] = [];
      for (let l = 1; l <= this.plan.coarsest; l++) {
        const pipeline = l === 1 ? this.pipelines.downImage : this.pipelines.downLevel;
        groups[l] = d.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: (l === 1 ? this.images[s] : this.pyramids[s][l - 1]).createView() },
            { binding: 1, resource: this.pyramids[s][l].createView() },
          ],
        });
      }
      this.pyramidGroups.push(groups);
    }
  }
  /** Motion passes for the pair ending in history slot `b` (A in the slot before), writing field set `set`. */
  private motionPasses(b: number, set: number) {
    const key = `${b}:${set}`;
    let passes = this.motionGroups.get(key);
    if (passes) return passes;
    const d = this.device,
      p = this.plan,
      a = (b + HISTORY - 1) % HISTORY;
    passes = [];
    for (const dir of DIRECTIONS) {
      const [from, to] = dir === "forward" ? [a, b] : [b, a];
      const fields = this.fields[set][dir];
      for (const step of p.steps) {
        const l = step.level;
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
    }
    // Median (raw → index 0), then the round trip (index 0 → back over the raw finest level).
    const { forward, backward } = this.fields[set];
    for (const [pipeline, from, to] of [
      [this.pipelines.median, p.finest, 0],
      [this.pipelines.check, 0, p.finest],
    ] as const) {
      passes.push({
        pipeline,
        group: d.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: forward[from].createView() },
            { binding: 1, resource: backward[from].createView() },
            { binding: 2, resource: forward[to].createView() },
            { binding: 3, resource: backward[to].createView() },
          ],
        }),
        width: this.sizes[p.finest][0],
        height: this.sizes[p.finest][1],
      });
    }
    const stats = this.pipelines.stats;
    passes.push({
      pipeline: stats,
      group: d.createBindGroup({
        layout: stats.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.fields[set].forward[STATS_LEVEL].createView() },
          { binding: 1, resource: this.pyramids[a][STATS_LEVEL].createView() },
          { binding: 2, resource: this.pyramids[b][STATS_LEVEL].createView() },
          { binding: 3, resource: { buffer: this.thresholds } },
          { binding: 4, resource: { buffer: this.stats[set] } },
        ],
      }),
      // A single workgroup of 256 invocations.
      width: 8,
      height: 8,
    });
    this.motionGroups.set(key, passes);
    return passes;
  }
  /** The final field of one direction for a pair: median-filtered vector, round trip, energy. */
  private field(set: number, dir: Direction) {
    return this.fields[set][dir][this.plan.finest];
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
    const paired = this.last === seq - 1;
    this.last = seq;
    const set = seq % 2;
    // Pyramid, motion, median, round trip and statistics: one compute pass, one dispatch each.
    const pass = encoder.beginComputePass();
    for (let l = 1; l <= this.plan.coarsest; l++) {
      const pipeline = l === 1 ? this.pipelines.downImage : this.pipelines.downLevel;
      dispatch(pass, pipeline, this.pyramidGroups[slot][l], ...this.sizes[l]);
    }
    if (paired) {
      for (const step of this.motionPasses(slot, set)) {
        if (step.pipeline === this.pipelines.stats) {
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
    const staging = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const encoder = this.device.createCommandEncoder();
      encoder.copyBufferToBuffer(this.stats[seq % 2], 0, staging, 0, 16);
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
    const d = this.device,
      slotB = b % HISTORY,
      slotA = (b - 1 + HISTORY) % HISTORY,
      set = b % 2,
      index = this.paramIndex++ % this.params.length,
      params = this.params[index];
    d.queue.writeBuffer(params, 0, new Float32Array([t, 0, 0, 0]));
    const pipeline = this.pipelines.synth;
    // Bindings are made once per combination (at most 6 × 4) instead of on every generated frame.
    if (target !== this.synthTarget) {
      this.synthGroups.clear();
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
        ],
      });
      this.synthGroups.set(key, group);
    }
    const pass = encoder.beginComputePass();
    dispatch(pass, pipeline, group, this.width, this.height);
    pass.end();
    if (original)
      encoder.copyTextureToTexture({ texture: this.originals[t < 0.5 ? slotA : slotB] }, { texture: original }, [this.width, this.height]);
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    // Destruction waits for submitted work that uses these resources.
    for (const r of this.owned) r.destroy();
    this.owned = [];
    this.motionGroups.clear();
    this.synthGroups.clear();
    this.synthTarget = undefined;
    this.analysed.clear();
  }
}
function parse(range: ArrayBuffer): PairStats {
  const u = new Uint32Array(range.slice(0, 16)),
    f = new Float32Array(u.buffer);
  // The GPU's own decision; isSceneCut() applies the same rule to the same numbers (checked by the GPU tests).
  return { bad: f[1], histogram: f[2], cost: f[3], cut: u[0] !== 0 };
}
