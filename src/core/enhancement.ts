import { checkedShader, texture } from "./device";
import { cachedPipeline, forgetPipelines } from "./pipeline-cache";
import prefilterWGSL from "./shaders/prefilter.wgsl?raw";
import scaleWGSL from "./shaders/scale.wgsl?raw";
import presentWGSL from "./shaders/present.wgsl?raw";
import hintWGSL from "./shaders/hint.wgsl?raw";
import cadenceWGSL from "./shaders/cadence.wgsl?raw";
import { CADENCE_GRID } from "./cadence";
import fsrcWGSL from "../vendor/FSRCNNX_x2_16-0-4-1.wgsl?raw";
import fsrcManifest from "../vendor/FSRCNNX_x2_16-0-4-1.passes.json";
import { fsrcPasses } from "./fsrcnnx-fusion";
import { CNNx2M } from "../vendor/anime4k/pipelines/upscale/CNNx2M";
import { CNNx2VL } from "../vendor/anime4k/pipelines/upscale/CNNx2VL";
import { CNNSoftM } from "../vendor/anime4k/pipelines/restore/CNNSoftM";
import type { Anime4KPipeline } from "../vendor/anime4k/pipelines/interfaces";
import type { Settings } from "../shared/settings-core";

/**
 * Runs synchronous GPU object creation inside out-of-memory and validation error scopes and returns the
 * created value plus a promise that rejects if either scope captured an error. Push and pop happen in the
 * same task, so concurrent renderers on the shared device never capture each other's errors.
 */
export function scoped<T>(device: GPUDevice, label: string, create: () => T): [T, Promise<void>] {
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  let value: T;
  try {
    value = create();
  } finally {
    var validation = device.popErrorScope(),
      memory = device.popErrorScope();
  }
  const checked = Promise.all([validation, memory]).then(([v, m]) => {
    const error = v ?? m;
    if (error) throw new Error(`${label}: ${error.message}`);
  });
  return [value!, checked];
}
export interface UpscalingEngine {
  readonly output: GPUTexture;
  encode(encoder: GPUCommandEncoder): GPUTexture;
  destroy(): void;
}
/** Destroys every texture a list of Anime4K stages owns (nested helper pipelines included). */
function destroyStages(stages: Anime4KPipeline[]) {
  const textures = new Set<GPUTexture>();
  const visit = (stage: Anime4KPipeline & { pipelines?: Anime4KPipeline[] }) => {
    textures.add(stage.getOutputTexture());
    stage.pipelines?.forEach(visit);
  };
  stages.forEach(visit);
  // Destruction is deferred by WebGPU until already-submitted work that uses a texture completes.
  textures.forEach((t) => t.destroy());
}
class AnimeEngine implements UpscalingEngine {
  private stages: Anime4KPipeline[] = [];
  constructor(
    private device: GPUDevice,
    private input: GPUTexture,
    private upscale: boolean,
    private quality: Settings["quality"],
  ) {
    // Fixed trained convolution weights; these are genuine Anime4K neural passes.
    let current = input;
    if (quality !== "fast" || !upscale) {
      const restore = new CNNSoftM({ device, inputTexture: current });
      this.stages.push(restore);
      current = restore.getOutputTexture();
    }
    if (upscale) this.stages.push(this.upscaler(current));
  }
  private upscaler(inputTexture: GPUTexture) {
    return new (this.quality === "quality" ? CNNx2VL : CNNx2M)({ device: this.device, inputTexture });
  }
  /**
   * Switches between restore-only and restore + 2× when the display size crosses the working size (for
   * example entering fullscreen). Balanced and Quality keep their restore stage and its textures; only Fast,
   * whose 2× network reads the frame directly, builds a new chain.
   */
  reshape(upscale: boolean) {
    if (upscale === this.upscale) return;
    this.upscale = upscale;
    if (this.quality !== "fast") {
      if (upscale) this.stages.push(this.upscaler(this.stages[0].getOutputTexture()));
      else destroyStages(this.stages.splice(1));
      return;
    }
    const old = this.stages;
    this.stages = [
      upscale ? this.upscaler(this.input) : new CNNSoftM({ device: this.device, inputTexture: this.input }),
    ];
    destroyStages(old);
  }
  get output() {
    return this.stages.at(-1)!.getOutputTexture();
  }
  encode(encoder: GPUCommandEncoder) {
    this.stages.forEach((s) => s.pass(encoder));
    return this.output;
  }
  destroy() {
    destroyStages(this.stages);
    this.stages = [];
  }
}
const lumaShader = `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var out: texture_storage_2d<FORMAT, write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
 if(any(id.xy >= textureDimensions(out))) {return;}
 let c=textureLoad(src,vec2i(id.xy),0).rgb;
 textureStore(out,vec2i(id.xy),vec4f(dot(c,vec3f(0.2126,0.7152,0.0722)),0,0,1));
}`;
// Chroma recombination with the network's pixel shuffle fused in: the last network pass writes four sub-pixel
// luma values per texel (a 2× depth-to-space, the manifest's "shuffle" pass), and this pass picks the one that
// belongs to its output pixel. The value is the same half float the separate shuffle pass copied, so the picture
// is exactly the same, without a 2×-size luma surface written and read back.
const chromaShader = `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var subpixel: texture_2d<f32>;
@group(0) @binding(2) var out: texture_storage_2d<FORMAT, write>;
@group(0) @binding(3) var samp: sampler;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
 let d=textureDimensions(out); if(any(id.xy>=d)) {return;}
 let uv=(vec2f(id.xy)+0.5)/vec2f(d);
 let c=textureSampleLevel(src,samp,uv,0).rgb;
 let old=dot(c,vec3f(0.2126,0.7152,0.0722));
 let v=textureLoad(subpixel,vec2i(id.xy/vec2u(2u)),0);
 let ch=(id.x%2u)*2u+(id.y%2u);
 var y=v.x;
 if(ch==1u) {y=v.y;}
 if(ch==2u) {y=v.z;}
 if(ch==3u) {y=v.w;}
 textureStore(out,vec2i(id.xy),vec4f(clamp(c+vec3f(y-old),vec3f(0),vec3f(1)),1));
}`;
// Chroma guided by the network's luma (joint bilateral upsampling): the working frame's chroma (RGB minus its luma) is
// gathered from the 4×4 working texels around the output pixel, weighted by distance and by how close each texel's
// luma is to the network's luma at this pixel. Across an edge the chroma comes from the side whose brightness the
// pixel has, so coloured edges follow the sharpened luma instead of smearing over the bilinear footprint.
const guidedChromaShader = `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var subpixel: texture_2d<f32>;
@group(0) @binding(2) var out: texture_storage_2d<FORMAT, write>;
const LW = vec3f(0.2126, 0.7152, 0.0722);
const SIGMA_S = SIGMAS;
const SIGMA_R = SIGMAR;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
 let d=textureDimensions(out); if(any(id.xy>=d)) {return;}
 let v=textureLoad(subpixel,vec2i(id.xy/vec2u(2u)),0);
 let ch=(id.x%2u)*2u+(id.y%2u);
 var y=v.x;
 if(ch==1u) {y=v.y;}
 if(ch==2u) {y=v.z;}
 if(ch==3u) {y=v.w;}
 let sd=vec2i(textureDimensions(src));
 let pos=(vec2f(id.xy)+0.5)*vec2f(sd)/vec2f(d)-0.5;
 let base=vec2i(floor(pos));
 var sum=vec3f(0); var total=0.0;
 for(var j=-1;j<=2;j++){ for(var i=-1;i<=2;i++){
  let q=base+vec2i(i,j);
  let c=textureLoad(src,clamp(q,vec2i(0),sd-1),0).rgb;
  let l=dot(c,LW);
  let o=vec2f(q)-pos;
  let w=exp(-dot(o,o)/(2.0*SIGMA_S*SIGMA_S))*exp(-(l-y)*(l-y)/(2.0*SIGMA_R*SIGMA_R))+1e-6;
  sum+=(c-vec3f(l))*w; total+=w;
 }}
 textureStore(out,vec2i(id.xy),vec4f(clamp(vec3f(y)+sum/total,vec3f(0),vec3f(1)),1));
}`;
/** Guided chroma: spatial sigma in working texels, range sigma in luma (0–1). Mutable for the lab's sweeps. */
export const CHROMA_SIGMA: [number, number] = [1.2, 0.06];
interface Program { key: string; code: string; label: string }
const lumaProgram = (lumaFormat: GPUTextureFormat): Program => ({
  key: `fsrcnnx:luma:${lumaFormat}`,
  code: lumaShader.replace("FORMAT", lumaFormat),
  label: "FSRCNNX RGB to luma",
});
const passKey = (fuse: boolean, i: number) => `fsrcnnx:pass:${fuse ? "fused" : "manifest"}:${i}`;
function chromaProgram(format: string, chroma: EngineVariant["chroma"]): Program {
  const guided = chroma === "guided";
  return {
    key: `fsrcnnx:chroma2:${format}:${guided ? `guided:${CHROMA_SIGMA.join(":")}` : "bilinear"}`,
    code: guided
      ? guidedChromaShader.replace("FORMAT", format).replace("SIGMAS", CHROMA_SIGMA[0].toFixed(3)).replace("SIGMAR", CHROMA_SIGMA[1].toFixed(3))
      : chromaShader.replace("FORMAT", format),
    label: "FSRCNNX chroma recombination",
  };
}
const fsrcLumaFormat = (device: GPUDevice): GPUTextureFormat => (device.features.has("texture-formats-tier1") ? "r16float" : "rgba16float");
function compileProgram(device: GPUDevice, p: Program) {
  return cachedPipeline(
    device,
    p.key,
    () => checkedShader(device, p.code, p.label),
    (module) => device.createComputePipelineAsync({ label: p.label, layout: "auto", compute: { module, entryPoint: "main" } }),
  );
}
class FsrcEngine implements UpscalingEngine {
  private owned: GPUTexture[] = [];
  private steps: {
    pipeline: GPUComputePipeline;
    group: GPUBindGroup;
    width: number;
    height: number;
  }[] = [];
  output!: GPUTexture;
  static async create(
    device: GPUDevice,
    input: GPUTexture,
    format: "rgba8unorm" | "rgba16float" = "rgba8unorm",
    chroma: EngineVariant["chroma"] = "bilinear",
    fuse = true,
  ): Promise<FsrcEngine> {
    const engine = new FsrcEngine();
    try {
      const make = (
        w: number,
        h: number,
        name: string,
        format: GPUTextureFormat = "rgba16float",
      ) => {
        const t = texture(device, w, h, name, format);
        engine.owned.push(t);
        return t;
      };
      // Plan every pass first (textures and bind-group entries, in order), then compile all pipelines at once.
      // Each pass has a fixed shader, so its pipeline is compiled once per device (src/core/pipeline-cache.ts)
      // and a rebuild for a new source size, a return from the background or an engine switch reuses it.
      const plans: { key: string; code: string; entries: GPUBindGroupEntry[]; width: number; height: number; label: string }[] = [];
      const [, allocated] = scoped(device, "FSRCNNX surfaces", () => {
        // Luma only needs one channel (the network reads .r). Where the device offers write access to r16float
        // storage (the texture-formats-tier1 feature, requested in device.ts when the adapter has it) the surface
        // is r16float: the same half float as rgba16float at a quarter of the memory traffic, and it reads back as
        // (y, 0, 0, 1) as before. Elsewhere it stays rgba16float, so the picture is the same on every device.
        const lumaFormat = fsrcLumaFormat(device);
        const luma = make(input.width, input.height, "FSRCNNX luma", lumaFormat);
        plans.push({
          ...lumaProgram(lumaFormat),
          entries: [
            { binding: 0, resource: input.createView() },
            { binding: 1, resource: luma.createView() },
          ],
          width: input.width,
          height: input.height,
        });
        const resources = new Map<string, GPUTexture>([["LUMA", luma]]);
        // The manifest ends with the 2× pixel shuffle; the chroma pass below does it (see chromaShader). The last
        // mapping layer runs fused into the residual layer (src/core/fsrcnnx-fusion.ts), bit-identical to the
        // manifest's separate passes.
        let shuffle: { source: GPUTexture; width: number; height: number } | undefined;
        for (const [i, pass] of fsrcPasses(fsrcWGSL, fsrcManifest.passes, fuse).entries()) {
          const w = input.width * pass.widthMul,
            h = input.height * pass.heightMul;
          const inputs = pass.binds.map((name) => resources.get(name)!);
          if (pass.kind === "shuffle") {
            shuffle = { source: inputs[0], width: w, height: h };
            continue;
          }
          const outputs = pass.saves.map((name) => {
            // A name saved again (MODEL1-4, MODEL21-24) reuses its earlier surface: the previous content was
            // consumed by the pass in between, and no pass reads and writes the same surface.
            const old = resources.get(name!);
            const t = old && old.width === w && old.height === h && !inputs.includes(old) ? old : make(w, h, `FSRCNNX ${name}`);
            resources.set(name!, t);
            return t;
          });
          plans.push({
            key: passKey(fuse, i),
            code: pass.code,
            entries: [...inputs, ...outputs].map((t, binding) => ({ binding, resource: t.createView() })),
            width: w,
            height: h,
            label: pass.label,
          });
        }
        if (!shuffle) throw new Error("FSRCNNX: the pass manifest has no pixel-shuffle pass");
        engine.output = make(shuffle.width, shuffle.height, "FSRCNNX RGB", format);
        const guided = chroma === "guided";
        plans.push({
          ...chromaProgram(format, chroma),
          entries: [
            { binding: 0, resource: input.createView() },
            { binding: 1, resource: shuffle.source.createView() },
            { binding: 2, resource: engine.output.createView() },
            ...(guided ? [] : [{ binding: 3, resource: device.createSampler({ magFilter: "linear", minFilter: "linear" }) }]),
          ],
          width: shuffle.width,
          height: shuffle.height,
        });
      });
      const pipelines = await Promise.all(plans.map((p) => compileProgram(device, p)));
      await allocated;
      const [, grouped] = scoped(device, "FSRCNNX bindings", () => {
        for (const [i, p] of plans.entries())
          engine.steps.push({
            pipeline: pipelines[i],
            group: device.createBindGroup({ layout: pipelines[i].getBindGroupLayout(0), entries: p.entries }),
            width: p.width,
            height: p.height,
          });
      });
      await grouped;
      return engine;
    } catch (e) {
      engine.destroy();
      throw e;
    }
  }
  /**
   * Compiles the network's pipelines into the per-device cache without allocating anything, so a later switch to
   * enlarging (a video going fullscreen past its own size) only allocates surfaces. Failures are left to create().
   */
  static warm(device: GPUDevice, format: "rgba8unorm" | "rgba16float" = "rgba8unorm", chroma: EngineVariant["chroma"] = "bilinear", fuse = true) {
    const programs: Program[] = [lumaProgram(fsrcLumaFormat(device)), chromaProgram(format, chroma)];
    for (const [i, pass] of fsrcPasses(fsrcWGSL, fsrcManifest.passes, fuse).entries())
      if (pass.kind !== "shuffle") programs.push({ key: passKey(fuse, i), code: pass.code, label: pass.label });
    for (const p of programs) void compileProgram(device, p).catch(() => {});
  }
  encode(encoder: GPUCommandEncoder) {
    for (const step of this.steps) {
      const pass = encoder.beginComputePass();
      pass.setPipeline(step.pipeline);
      pass.setBindGroup(0, step.group);
      pass.dispatchWorkgroups(
        Math.ceil(step.width / 8),
        Math.ceil(step.height / 8),
      );
      pass.end();
    }
    return this.output;
  }
  destroy() {
    this.owned.forEach((t) => t.destroy());
    this.owned = [];
    this.steps = [];
  }
}

const SCALE_MODES: Record<Settings["quality"], number> = {
  fast: 0,
  balanced: 1,
  quality: 2,
};
/** scale.wgsl mode 3: EASU, the edge-adaptive upscaler Spatial Detail uses at every level. */
const SPATIAL_SCALE_MODE = 3;
export const HINT_SIZE = [96, 54] as const;
const HINT_ROW = 512; // 96 pixels × 4 bytes, padded to the required 256-byte row alignment.
function dispatch(
  encoder: GPUCommandEncoder,
  pipeline: GPUComputePipeline,
  group: GPUBindGroup,
  width: number,
  height: number,
) {
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
  pass.end();
}

/**
 * Variants that change the picture and are not product settings. They exist so QA can measure alternatives
 * side by side in an internal study; production code never passes them, so the defaults below are
 * what users get. The defaults were chosen on 2026-12-19 by measurement (docs/PERFORMANCE.md, FSRCNNX).
 */
export interface EngineVariant {
  /** Precision of FSRCNNX's recombined RGB output (default 8-bit, as shipped since 0.4). */
  fsrcnnxOutput?: "rgba8unorm" | "rgba16float";
  /**
   * When FSRCNNX would not enlarge (output no larger than the working frame): skip the network (default since
   * 2026-12-19: prefilter and RCAS only, at the source's own size; see workingSize in renderer.ts) or run the 2×
   * network and reduce its result, as before.
   */
  fsrcnnxAtNative?: "network" | "skip";
  /**
   * Filter for reductions (display smaller than the enhanced picture); scale.wgsl `reduce`. Default: Catmull-Rom,
   * widened to the reduction and anti-ringed, for FSRCNNX at Balanced and Quality; the four-tap box elsewhere.
   */
  reduce?: keyof typeof REDUCE_FILTERS;
  /** FSRCNNX chroma: joint-bilateral guided by the network's luma (default) or bilinear from the working frame. */
  chroma?: "bilinear" | "guided";
  /** Sharpen for the neural engines: RCAS (default for FSRCNNX) or the contrast-adaptive sharpen (default for Anime4K). */
  sharpen?: "cas" | "rcas";
  /** FSRCNNX's last mapping layer fused into the residual layer (default, bit-identical) or the manifest's passes. */
  fsrcnnxFuse?: boolean;
}
/** scale.wgsl `reduce` values. */
export const REDUCE_FILTERS = { box: 0, lanczos: 1, catmull: 2, mitchell: 3 } as const;
/** The reduction filter an engine and level use unless a variant says otherwise. */
export function reduceFilter(s: Pick<Settings, "algorithm" | "quality">, variant: EngineVariant = {}): keyof typeof REDUCE_FILTERS {
  return variant.reduce ?? (s.algorithm === "fsrcnnx" && s.quality !== "fast" ? "catmull" : "box");
}
/** Whether presentation sharpens with RCAS (Spatial Detail, FSRCNNX) or the contrast-adaptive sharpen (Anime4K). */
export function sharpensWithRcas(s: Pick<Settings, "algorithm">, variant: EngineVariant = {}): boolean {
  if (s.algorithm === "spatial") return true;
  return (variant.sharpen ?? (s.algorithm === "fsrcnnx" ? "rcas" : "cas")) === "rcas";
}
/**
 * Per-frame pipeline: captured frame (work) → prefilter (denoise, deband) →
 * engine (spatial passthrough or neural) → scale to display size → present
 * (adaptive sharpening, colour, comparison).
 */
export class Enhancement {
  readonly work: GPUTexture;
  private pre: GPUTexture;
  /** The cleaned working frame the engine reads; frame generation keeps copies and writes interpolations here. */
  get prefiltered(): GPUTexture {
    return this.pre;
  }
  /** Display-size copy, only when the enhanced picture is not already the output size. */
  private scaled?: GPUTexture;
  private allocated: Promise<void>;
  private neural?: UpscalingEngine;
  private preParams: GPUBuffer;
  private scaleParams: GPUBuffer;
  private presentParams: GPUBuffer;
  private sampler: GPUSampler;
  private prePipeline!: GPUComputePipeline;
  private scalePipeline!: GPUComputePipeline;
  private presentPipeline!: GPURenderPipeline;
  private preGroup!: GPUBindGroup;
  private scaleGroup!: GPUBindGroup;
  private presentGroup!: GPUBindGroup;
  private hint?: {
    texture: GPUTexture;
    buffer: GPUBuffer;
    pipeline: GPUComputePipeline;
    group: GPUBindGroup;
    busy: boolean;
  };
  /** Block luma for the cadence measure (blockLuma): the pipeline, its output and readback slots. */
  private cadence?: {
    pipeline: GPUComputePipeline;
    blocks: GPUBuffer;
    group: GPUBindGroup;
    slots: { buffer: GPUBuffer; busy: boolean }[];
  };
  private cadenceBuild?: Promise<void>;
  private destroyed = false;
  private output: readonly [number, number];
  /** Whether initialize() was told to build FSRCNNX's network (the renderer's gate, fsrcnnxPath in renderer.ts). */
  private network = false;
  constructor(
    private device: GPUDevice,
    width: number,
    height: number,
    output: readonly [number, number],
    private settings: Settings,
    private variant: EngineVariant = {},
  ) {
    this.output = output;
    [[this.work, this.pre], this.allocated] = scoped(device, "Working surfaces", () => [
      texture(device, width, height, "WebScaly working frame"),
      texture(device, width, height, "WebScaly prefiltered frame", "rgba16float"),
    ]);
    const uniform = (size: number) =>
      device.createBuffer({
        size,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    this.preParams = uniform(16);
    this.scaleParams = uniform(16);
    // Picture settings (6 floats) followed by the loupe (4 floats), padded to 48 bytes.
    this.presentParams = uniform(48);
    this.sampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
    });
  }
  /**
   * `upscale`: the display enlarges the working frame (Anime4K adds its 2× stage). `network`: FSRCNNX runs its 2×
   * network; the renderer decides it with a margin (FSRCNNX_GATE), so FSRCNNX may skip it while the display enlarges
   * a little. Lab callers that pass only `upscale` get the network whenever the display enlarges.
   */
  async initialize(format: GPUTextureFormat, upscale: boolean, network = upscale) {
    await this.allocated;
    const device = this.device;
    const compute = (key: string, code: string, label: string) =>
      cachedPipeline(
        device,
        key,
        () => checkedShader(device, code, label),
        (module) => device.createComputePipelineAsync({ label, layout: "auto", compute: { module, entryPoint: "main" } }),
      );
    [this.prePipeline, this.scalePipeline, this.presentPipeline] =
      await Promise.all([
        compute("core:prefilter", prefilterWGSL, "Prefilter"),
        compute("core:scale", scaleWGSL, "Scale"),
        cachedPipeline(
          device,
          `core:present:${format}`,
          () => checkedShader(device, presentWGSL, "Presentation"),
          (module) =>
            device.createRenderPipelineAsync({
              label: "Presentation",
              layout: "auto",
              vertex: { module, entryPoint: "vert" },
              fragment: { module, entryPoint: "frag", targets: [{ format }] },
              primitive: { topology: "triangle-list" },
            }),
        ),
      ]);
    this.preGroup = this.device.createBindGroup({
      layout: this.prePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.work.createView() },
        { binding: 1, resource: this.pre.createView() },
        { binding: 2, resource: { buffer: this.preParams } },
      ],
    });
    if (this.settings.algorithm === "anime4k") {
      const [engine, checked] = scoped(this.device, "Anime4K", () =>
        new AnimeEngine(this.device, this.pre, upscale, this.settings.quality),
      );
      this.neural = engine;
      // A pipeline created inside a failed scope may be invalid: never reuse it from the cache.
      await checked.catch((e) => {
        forgetPipelines(this.device);
        throw e;
      });
    }
    // FSRCNNX is a 2× network: where it would not enlarge enough to help, it is skipped (the frame is cleaned and
    // sharpened at its own size and enlarged, if at all, with EASU) unless a variant asks for the network.
    this.network = network;
    if (this.settings.algorithm === "fsrcnnx" && (network || this.variant.fsrcnnxAtNative === "network"))
      this.neural = await FsrcEngine.create(this.device, this.pre, this.variant.fsrcnnxOutput, this.variant.chroma ?? "guided", this.variant.fsrcnnxFuse ?? true);
    else if (this.settings.algorithm === "fsrcnnx")
      FsrcEngine.warm(this.device, this.variant.fsrcnnxOutput, this.variant.chroma ?? "guided", this.variant.fsrcnnxFuse ?? true);
    const [, bound] = scoped(this.device, "Presentation bindings", () => this.bindPresentation());
    await bound;
    this.update(this.settings);
  }
  /**
   * Adapts to a new display size without rebuilding the pipeline: only the display-size surface and the
   * bindings that read it change. Anime4K additionally adds or drops its 2× stage when the display crosses
   * the working size: the stage's textures are created or released, while its compiled pipelines come from
   * the per-device cache (src/core/pipeline-cache.ts), so only the first crossing compiles them. Working
   * surfaces and the other networks are kept. The returned promise rejects if an allocation failed.
   */
  resize(output: readonly [number, number]): Promise<void> {
    const upscale = output[0] > this.work.width || output[1] > this.work.height;
    const [, checked] = scoped(this.device, "Resized presentation", () => {
      if (this.neural instanceof AnimeEngine) this.neural.reshape(upscale);
      const old = this.scaled;
      this.scaled = undefined;
      this.output = output;
      try {
        this.bindPresentation();
      } finally {
        old?.destroy();
      }
    });
    return checked.catch((e) => {
      forgetPipelines(this.device);
      throw e;
    });
  }
  get outputSize(): readonly [number, number] {
    return this.output;
  }
  /**
   * Whether following a new display size needs a new pipeline rather than resize(): FSRCNNX builds its network only on
   * the network path (the renderer's gate, fsrcnnxPath), so crossing the gate (windowed ↔ fullscreen) rebuilds.
   */
  rebuildsFor(path: "network" | "native"): boolean {
    if (this.settings.algorithm !== "fsrcnnx" || this.variant.fsrcnnxAtNative === "network") return false;
    return (path === "network") !== this.network;
  }
  /** FSRCNNX's path as built: "network" when its 2× network runs, "native" when it was skipped; undefined otherwise. */
  get fsrcnnx(): "network" | "native" | undefined {
    if (this.settings.algorithm !== "fsrcnnx") return undefined;
    return this.neural ? "network" : "native";
  }
  private bindPresentation() {
    const enhanced = this.neural?.output ?? this.pre;
    // At 1:1 every resampling mode reproduces its input (bilinear at texel centres, Catmull-Rom and
    // Lanczos-2 weights of 1 and 0), so present reads the enhanced picture directly.
    const direct =
      enhanced.width === this.output[0] && enhanced.height === this.output[1];
    if (!direct) {
      this.scaled = texture(
        this.device,
        this.output[0],
        this.output[1],
        "WebScaly display-size frame",
        "rgba16float",
      );
      this.scaleGroup = this.device.createBindGroup({
        layout: this.scalePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: enhanced.createView() },
          { binding: 1, resource: this.scaled.createView() },
          { binding: 2, resource: this.sampler },
          { binding: 3, resource: { buffer: this.scaleParams } },
        ],
      });
    }
    this.presentGroup = this.device.createBindGroup({
      layout: this.presentPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: (this.scaled ?? enhanced).createView() },
        { binding: 1, resource: this.work.createView() },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: { buffer: this.presentParams } },
      ],
    });
  }
  update(s: Settings, compare = s.comparison) {
    this.settings = s;
    const queue = this.device.queue;
    queue.writeBuffer(this.preParams, 0, new Float32Array([s.denoise, s.deband, s.deblock, 0]));
    // Spatial Detail resamples with EASU and sharpens with RCAS at every level (the level sets how much); the neural
    // engines keep the level's resampling filter. FSRCNNX sharpens with RCAS too, Anime4K with the contrast-adaptive
    // sharpen (reduceFilter, sharpensWithRcas).
    // FSRCNNX without its network enlarges (by at most FSRCNNX_GATE) with EASU, the upscaler its network was measured
    // against; reductions take the reduction filter either way (scale.wgsl).
    const easu = s.algorithm === "spatial" || (s.algorithm === "fsrcnnx" && !this.neural);
    queue.writeBuffer(
      this.scaleParams,
      0,
      new Uint32Array([easu ? SPATIAL_SCALE_MODE : SCALE_MODES[s.quality], REDUCE_FILTERS[reduceFilter(s, this.variant)], 0, 0]),
    );
    queue.writeBuffer(
      this.presentParams,
      0,
      new Float32Array([
        s.split,
        compare ? 1 : 0,
        s.strength,
        s.vibrance,
        s.contrast,
        s.brightness,
      ]),
    );
    queue.writeBuffer(this.presentParams, 40, new Float32Array([sharpensWithRcas(s, this.variant) ? 1 : 0]));
  }
  /**
   * The inspection loupe: centre in 0–1 canvas coordinates, radius as a fraction of the canvas height and a
   * zoom factor (≤ 1 turns it off). Only these four uniforms change; no pipeline, texture or binding does.
   */
  loupe(x: number, y: number, radius: number, zoom: number) {
    if (this.destroyed) return;
    this.device.queue.writeBuffer(this.presentParams, 24, new Float32Array([x, y, radius, zoom]));
  }
  /** Copies a same-size RGBA8 texture into the working frame (benchmarks and validation). */
  load(encoder: GPUCommandEncoder, source: GPUTexture) {
    encoder.copyTextureToTexture({ texture: source }, { texture: this.work }, [
      this.work.width,
      this.work.height,
    ]);
  }
  /** Encodes everything after the capture pass into `target` (the canvas texture). */
  encode(encoder: GPUCommandEncoder, target: GPUTexture) {
    this.encodeClean(encoder);
    this.encodeOutput(encoder, target);
  }
  /** The prefilter alone: working frame → cleaned frame (`prefiltered`), which frame generation keeps. */
  encodeClean(encoder: GPUCommandEncoder) {
    dispatch(encoder, this.prePipeline, this.preGroup, this.work.width, this.work.height);
  }
  /** The cleaned (or interpolated) frame in `prefiltered` through the engine, scaling and presentation. */
  encodeOutput(encoder: GPUCommandEncoder, target: GPUTexture) {
    this.neural?.encode(encoder);
    if (this.scaled)
      dispatch(encoder, this.scalePipeline, this.scaleGroup, this.scaled.width, this.scaled.height);
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: target.createView(),
          loadOp: "clear",
          storeOp: "store",
          clearValue: [0, 0, 0, 1],
        },
      ],
    });
    pass.setPipeline(this.presentPipeline);
    pass.setBindGroup(0, this.presentGroup);
    pass.draw(3);
    pass.end();
  }
  /** Reads a small thumbnail of the current working frame without blocking rendering. */
  async thumbnail(): Promise<{ data: Uint8Array; stride: number } | null> {
    if (this.destroyed) return null;
    if (!this.hint) {
      const device = this.device;
      const pipeline = await cachedPipeline(
        device,
        "core:hint",
        () => checkedShader(device, hintWGSL, "Content hint"),
        (module) => device.createComputePipelineAsync({ label: "Content hint", layout: "auto", compute: { module, entryPoint: "main" } }),
      );
      if (this.destroyed) return null;
      // Another call built the hint surfaces while this one waited for the pipeline: use those.
      if (this.hint) return this.thumbnail();
      const target = this.device.createTexture({
        size: [...HINT_SIZE],
        format: "rgba8unorm",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
      });
      this.hint = {
        texture: target,
        buffer: this.device.createBuffer({
          size: HINT_ROW * HINT_SIZE[1],
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        }),
        pipeline,
        group: this.device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: this.work.createView() },
            { binding: 1, resource: target.createView() },
            { binding: 2, resource: this.sampler },
          ],
        }),
        busy: false,
      };
    }
    const hint = this.hint;
    if (hint.busy) return null;
    hint.busy = true;
    try {
      const encoder = this.device.createCommandEncoder();
      dispatch(encoder, hint.pipeline, hint.group, ...HINT_SIZE);
      encoder.copyTextureToBuffer(
        { texture: hint.texture },
        { buffer: hint.buffer, bytesPerRow: HINT_ROW },
        [...HINT_SIZE],
      );
      this.device.queue.submit([encoder.finish()]);
      await hint.buffer.mapAsync(GPUMapMode.READ);
      const data = new Uint8Array(hint.buffer.getMappedRange()).slice();
      hint.buffer.unmap();
      return { data, stride: HINT_ROW };
    } catch {
      return null;
    } finally {
      hint.busy = false;
    }
  }
  /**
   * The current working frame's block-mean luma (CADENCE_GRID, src/core/cadence.ts), read back without blocking
   * rendering. The work is submitted before this returns, so it reads this frame even if the next one is captured
   * before the readback resolves. Null while the pipeline is still being built, when every readback slot is busy, or on
   * failure: the caller treats that frame as unmeasured.
   */
  blockLuma(): Promise<Float32Array | null> {
    if (this.destroyed) return Promise.resolve(null);
    const c = this.cadence;
    if (!c) {
      this.cadenceBuild ??= this.buildCadence().catch(() => {});
      return Promise.resolve(null);
    }
    const slot = c.slots.find((s) => !s.busy);
    if (!slot) return Promise.resolve(null);
    slot.busy = true;
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(c.pipeline);
    pass.setBindGroup(0, c.group);
    pass.dispatchWorkgroups(Math.ceil(CADENCE_GRID[0] / 8), Math.ceil(CADENCE_GRID[1] / 8));
    pass.end();
    encoder.copyBufferToBuffer(c.blocks, 0, slot.buffer, 0, slot.buffer.size);
    this.device.queue.submit([encoder.finish()]);
    return slot.buffer
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        const data = new Float32Array(slot.buffer.getMappedRange().slice(0));
        slot.buffer.unmap();
        return data;
      })
      .catch(() => null)
      .finally(() => {
        slot.busy = false;
      });
  }
  private async buildCadence() {
    const device = this.device;
    const pipeline = await cachedPipeline(
      device,
      "core:cadence",
      () => checkedShader(device, cadenceWGSL, "Cadence blocks"),
      (module) => device.createComputePipelineAsync({ label: "Cadence blocks", layout: "auto", compute: { module, entryPoint: "main" } }),
    );
    if (this.destroyed) return;
    const size = CADENCE_GRID[0] * CADENCE_GRID[1] * 4;
    const blocks = device.createBuffer({ label: "Cadence blocks", size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    this.cadence = {
      pipeline,
      blocks,
      group: device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.work.createView() },
          { binding: 1, resource: { buffer: blocks } },
        ],
      }),
      // Three frames may be in flight while their readbacks resolve.
      slots: [0, 1, 2].map(() => ({
        buffer: device.createBuffer({ label: "Cadence readback", size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
        busy: false,
      })),
    };
  }
  destroy() {
    this.destroyed = true;
    this.cadence?.blocks.destroy();
    this.cadence?.slots.forEach((s) => s.buffer.destroy());
    this.cadence = undefined;
    this.neural?.destroy();
    this.work.destroy();
    this.pre.destroy();
    this.scaled?.destroy();
    this.preParams.destroy();
    this.scaleParams.destroy();
    this.presentParams.destroy();
    this.hint?.texture.destroy();
    this.hint?.buffer.destroy();
    this.hint = undefined;
  }
}
