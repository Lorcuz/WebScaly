// GPU output validation beyond "the output differs" (G7). Every engine and quality
// mode, including Anime4K restore-only and CNNx2VL (Quality), runs on deterministic test patterns at 2× and 1:1
// (and a second input size). Each output is checked for size, opacity, finite intermediate values, and the
// transformation it should make: flat fields stay flat, gradients stay monotonic and in place, edges stay put and
// at least as sharp as plain bilinear scaling with bounded ringing, colours keep their hue, and fine detail keeps
// its contrast. Tolerances are statistical, so they hold across GPU vendors and driver precision differences.
import { texture } from "../core/device";
import { Enhancement, type EngineVariant } from "../core/enhancement";
import { DEFAULTS, tuned, type Algorithm, type Settings } from "../shared/settings";

type Quality = Settings["quality"];
export interface QualityCase {
  label: string;
  algorithm: Algorithm;
  quality: Quality;
  input: [number, number];
  output: [number, number];
}
export interface Check {
  ok: boolean;
  value: number;
  limit: string;
}
export interface CaseResult extends QualityCase {
  ok: boolean;
  checks: Record<string, Check>;
  errors: string[];
  wallMs: number;
}
const PATTERNS = ["flat", "gradient", "edge", "color", "stripes"] as const;
type Pattern = (typeof PATTERNS)[number];

export function qualityCases(): QualityCase[] {
  const cases: QualityCase[] = [];
  const add = (algorithm: Algorithm, quality: Quality, input: [number, number], scale: number, note = "") =>
    cases.push({
      label: `${algorithm} ${quality} ${input.join("x")}→${input.map((v) => v * scale).join("x")}${note}`,
      algorithm,
      quality,
      input,
      output: [Math.round(input[0] * scale), Math.round(input[1] * scale)],
    });
  const small: [number, number] = [128, 72],
    large: [number, number] = [192, 108];
  for (const quality of ["fast", "balanced", "quality"] as Quality[]) {
    add("spatial", quality, small, 2);
    add("anime4k", quality, small, 2, quality === "quality" ? " (CNNx2VL)" : quality === "fast" ? " (CNNx2M only)" : "");
    add("fsrcnnx", quality, small, 2);
  }
  add("spatial", "balanced", small, 1);
  add("anime4k", "balanced", small, 1, " (restore only)");
  add("anime4k", "quality", small, 1, " (restore only)");
  // At 1:1 FSRCNNX skips its network (since 2026-12-19); between 1× and 2× it reduces the network's 2× result.
  add("fsrcnnx", "balanced", small, 1, " (native, no network)");
  add("fsrcnnx", "quality", small, 1.5, " (2x network, reduced)");
  for (const algorithm of ["spatial", "anime4k", "fsrcnnx"] as Algorithm[]) add(algorithm, "balanced", large, 2);
  return cases;
}

function pattern(kind: Pattern, w: number, h: number) {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 128,
        g = 128,
        b = 128;
      if (kind === "gradient") r = g = b = Math.round(32 + (192 * x) / (w - 1));
      if (kind === "edge") r = g = b = x < w / 2 ? 64 : 192;
      if (kind === "color") {
        const q = (x < w / 2 ? 0 : 1) + (y < h / 2 ? 0 : 2);
        [r, g, b] = [
          [200, 60, 60],
          [60, 180, 70],
          [60, 80, 200],
          [150, 150, 150],
        ][q];
      }
      if (kind === "stripes") r = g = b = Math.floor(x / 2) % 2 ? 176 : 80;
      px.set([r, g, b, 255], (y * w + x) * 4);
    }
  return px;
}
async function read(device: GPUDevice, tex: GPUTexture, bytes: number) {
  const pitch = Math.ceil((tex.width * bytes) / 256) * 256,
    buffer = device.createBuffer({ size: pitch * tex.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
    encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture: tex }, { buffer, bytesPerRow: pitch }, [tex.width, tex.height]);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(buffer.getMappedRange()),
    out = new Uint8Array(tex.width * tex.height * bytes);
  for (let y = 0; y < tex.height; y++) out.set(mapped.subarray(y * pitch, y * pitch + tex.width * bytes), y * tex.width * bytes);
  buffer.unmap();
  buffer.destroy();
  return out;
}
const RANGE_WGSL = `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> result: array<atomic<u32>, 2>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let d = textureDimensions(src);
  if (any(id.xy >= d)) { return; }
  let v = textureLoad(src, vec2i(id.xy), 0).rgb;
  let m = max(max(abs(v.r), abs(v.g)), abs(v.b));
  // NaN fails every comparison, so "not (m <= limit)" counts NaN and infinities.
  if (!(m <= 65504.0)) { atomicAdd(&result[0], 1u); return; }
  atomicMax(&result[1], u32(min(m, 1000.0) * 1000.0));
}`;
const rangePipelines = new WeakMap<GPUDevice, Promise<GPUComputePipeline>>();
/** Non-finite values and the largest magnitude in a sampled texture (any float-filterable format), on the GPU. */
async function surfaceRange(device: GPUDevice, tex: GPUTexture) {
  let pending = rangePipelines.get(device);
  if (!pending)
    rangePipelines.set(
      device,
      (pending = device.createComputePipelineAsync({
        layout: "auto",
        compute: { module: device.createShaderModule({ code: RANGE_WGSL }), entryPoint: "main" },
      })),
    );
  const rangePipeline = await pending;
  const result = device.createBuffer({ size: 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }),
    readback = device.createBuffer({ size: 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
    encoder = device.createCommandEncoder(),
    pass = encoder.beginComputePass();
  pass.setPipeline(rangePipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: rangePipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: tex.createView() }, { binding: 1, resource: { buffer: result } }],
  }));
  pass.dispatchWorkgroups(Math.ceil(tex.width / 8), Math.ceil(tex.height / 8));
  pass.end();
  encoder.copyBufferToBuffer(result, 0, readback, 0, 8);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const [bad, max] = new Uint32Array(readback.getMappedRange().slice(0));
  readback.unmap();
  readback.destroy();
  result.destroy();
  return bad ? NaN : max / 1000;
}
const luma = (p: Uint8Array, i: number) => (p[i] + p[i + 1] + p[i + 2]) / 3;
/** Mean of each output column over the middle half of the rows. */
function columns(p: Uint8Array, w: number, h: number) {
  const cols = new Array(w).fill(0),
    y0 = Math.floor(h / 4),
    y1 = Math.ceil((3 * h) / 4);
  for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) cols[x] += luma(p, (y * w + x) * 4);
  return cols.map((c) => c / (y1 - y0));
}
function stats(p: Uint8Array, w: number, x0: number, x1: number, y0: number, y1: number, channel?: number) {
  let n = 0,
    sum = 0,
    sq = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4,
        v = channel === undefined ? luma(p, i) : p[i + channel];
      sum += v;
      sq += v * v;
      n++;
    }
  const mean = sum / n;
  return { mean, sd: Math.sqrt(Math.max(0, sq / n - mean * mean)) };
}
const check = (ok: boolean, value: number, limit: string): Check => ({ ok, value: Math.round(value * 100) / 100, limit });

async function runEngine(device: GPUDevice, c: QualityCase, settings: Settings, keep: (e: Enhancement) => Promise<void> | void) {
  const [w, h] = c.input,
    [ow, oh] = c.output,
    source = texture(device, w, h, "Quality source"),
    target = texture(device, ow, oh, "Quality target");
  const engine = new Enhancement(device, w, h, [ow, oh], settings);
  const out: Record<Pattern, Uint8Array> = {} as Record<Pattern, Uint8Array>;
  try {
    await engine.initialize("rgba8unorm", ow > w || oh > h);
    for (const kind of PATTERNS) {
      device.queue.writeTexture({ texture: source }, pattern(kind, w, h), { bytesPerRow: w * 4 }, [w, h]);
      const encoder = device.createCommandEncoder();
      engine.load(encoder, source);
      engine.encode(encoder, target);
      device.queue.submit([encoder.finish()]);
      out[kind] = await read(device, target, 4);
      await keep(engine);
    }
    return { out, size: [target.width, target.height] };
  } finally {
    engine.destroy();
    source.destroy();
    target.destroy();
  }
}

/** Runs one case: the configured engine against a plain bilinear reference of the same sizes. */
export async function qualityCase(device: GPUDevice, c: QualityCase): Promise<CaseResult> {
  const start = performance.now(),
    errors: string[] = [],
    checks: Record<string, Check> = {};
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  let floatWorst = 0;
  try {
    // Each engine and level as shipped: its own sharpening, denoise and deband.
    const settings: Settings = { ...DEFAULTS, ...tuned(c.algorithm, c.quality), comparison: false };
    const result = await runEngine(device, c, settings, async (engine) => {
      const e = engine as unknown as { pre: GPUTexture; neural?: { output: GPUTexture }; scaled?: GPUTexture };
      for (const t of [e.pre, e.neural?.output, e.scaled]) if (t) {
        const v = await surfaceRange(device, t);
        floatWorst = Number.isFinite(v) && Number.isFinite(floatWorst) ? Math.max(floatWorst, v) : NaN;
      }
    });
    const reference = (
      await runEngine(device, c, { ...DEFAULTS, algorithm: "spatial", quality: "fast", strength: 0, denoise: 0, deband: 0, vibrance: 0, contrast: 0, brightness: 0, comparison: false }, () => {})
    ).out;
    const [ow, oh] = c.output,
      [w] = c.input,
      s = ow / w,
      out = result.out;
    checks.size = check(result.size[0] === ow && result.size[1] === oh, result.size[0] * 10000 + result.size[1], `${ow}x${oh}`);
    let transparent = 0;
    for (const kind of PATTERNS) for (let i = 3; i < out[kind].length; i += 4) if (out[kind][i] !== 255) transparent++;
    checks.opaque = check(transparent === 0, transparent, "0 non-opaque pixels");
    checks.finite = check(Number.isFinite(floatWorst) && floatWorst < 4, floatWorst, "finite, |v| < 4 in every intermediate surface");
    // Flat field: no added texture, no shift, not black.
    const flat = stats(out.flat, ow, 0, ow, 0, oh);
    checks.flatMean = check(Math.abs(flat.mean - 128) <= 6, flat.mean, "128 ± 6");
    checks.flatNoise = check(flat.sd <= 3, flat.sd, "sd ≤ 3");
    // Gradient: in place (mapped input value) and monotonic.
    const g = columns(out.gradient, ow, oh);
    let gradErr = 0,
      gradDrop = 0;
    for (let x = Math.floor(ow * 0.1); x < Math.ceil(ow * 0.9); x++) {
      const u = Math.min(w - 1, Math.max(0, (x + 0.5) / s - 0.5));
      gradErr = Math.max(gradErr, Math.abs(g[x] - (32 + (192 * u) / (w - 1))));
      if (x > 0) gradDrop = Math.max(gradDrop, g[x - 1] - g[x]);
    }
    checks.gradientError = check(gradErr <= 12, gradErr, "≤ 12 levels from the input ramp");
    checks.gradientMonotonic = check(gradDrop <= 3, gradDrop, "no drop > 3 levels");
    // Edge: position, acutance against bilinear, bounded ringing.
    const e = columns(out.edge, ow, oh),
      r = columns(reference.edge, ow, oh);
    let cross = 0;
    for (let x = 1; x < ow; x++) if (e[x - 1] < 128 && e[x] >= 128) cross = x - 1 + (128 - e[x - 1]) / (e[x] - e[x - 1]);
    checks.edgePosition = check(Math.abs(cross + 0.5 - (w / 2) * s) <= 1.5, cross + 0.5 - (w / 2) * s, "± 1.5 px");
    const slope = (a: number[]) => Math.max(...a.slice(1).map((v, i) => v - a[i]));
    checks.edgeSharpness = check(slope(e) >= 0.9 * slope(r), slope(e) / slope(r), "≥ 0.9 × bilinear");
    const lo = Math.min(...e),
      hi = Math.max(...e);
    checks.ringing = check(64 - lo <= 30 && hi - 192 <= 30, Math.max(64 - lo, hi - 192), "over/undershoot ≤ 30 levels");
    // Colour: each quadrant keeps its colour.
    let colourErr = 0;
    const quads: [number, number, number[]][] = [
      [0.25, 0.25, [200, 60, 60]],
      [0.75, 0.25, [60, 180, 70]],
      [0.25, 0.75, [60, 80, 200]],
      [0.75, 0.75, [150, 150, 150]],
    ];
    for (const [qx, qy, rgb] of quads)
      for (let ch = 0; ch < 3; ch++) {
        const x = Math.round(qx * ow),
          y = Math.round(qy * oh),
          m = stats(out.color, ow, x - 4, x + 4, y - 4, y + 4, ch).mean;
        colourErr = Math.max(colourErr, Math.abs(m - rgb[ch]));
      }
    checks.colour = check(colourErr <= 20, colourErr, "≤ 20 levels per channel");
    // Fine detail keeps (at least half of) the contrast bilinear scaling keeps.
    const d = stats(out.stripes, ow, Math.floor(ow * 0.2), Math.ceil(ow * 0.8), Math.floor(oh * 0.2), Math.ceil(oh * 0.8)),
      dr = stats(reference.stripes, ow, Math.floor(ow * 0.2), Math.ceil(ow * 0.8), Math.floor(oh * 0.2), Math.ceil(oh * 0.8));
    checks.detail = check(d.sd >= 0.5 * dr.sd, d.sd / dr.sd, "contrast ≥ 0.5 × bilinear");
  } catch (e) {
    errors.push((e as Error).message);
  } finally {
    const validation = await device.popErrorScope(),
      memory = await device.popErrorScope();
    for (const x of [validation, memory]) if (x) errors.push(x.message);
  }
  return {
    ...c,
    checks,
    errors,
    ok: !errors.length && Object.values(checks).length > 0 && Object.values(checks).every((x) => x.ok),
    wallMs: Math.round(performance.now() - start),
  };
}

/** Renders one input through an engine variant and returns the output pixels. */
async function renderVariant(device: GPUDevice, px: Uint8Array<ArrayBuffer>, w: number, h: number, out: [number, number], settings: Settings, variant: EngineVariant) {
  const source = texture(device, w, h, "FSRCNNX case source"),
    target = texture(device, out[0], out[1], "FSRCNNX case target"),
    engine = new Enhancement(device, w, h, out, settings, variant);
  try {
    device.queue.writeTexture({ texture: source }, px, { bytesPerRow: w * 4 }, [w, h]);
    await engine.initialize("rgba8unorm", out[0] > w || out[1] > h);
    const encoder = device.createCommandEncoder();
    engine.load(encoder, source);
    engine.encode(encoder, target);
    device.queue.submit([encoder.finish()]);
    return await read(device, target, 4);
  } finally {
    engine.destroy();
    source.destroy();
    target.destroy();
  }
}
/**
 * FSRCNNX adapter checks (2026-12-19): the fused last mapping + residual pass gives exactly the manifest's separate
 * passes' picture, at 2× and through a reduction; and the luma-guided chroma keeps saturated edges closer to the
 * ideal picture than bilinear chroma on a red/cyan checkerboard whose chroma was subsampled like 4:2:0.
 */
export async function fsrcnnxCases(device: GPUDevice): Promise<CaseResult[]> {
  const out: CaseResult[] = [];
  const w = 160,
    h = 96;
  const textured = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = 128 + 60 * Math.sin(x * 0.7 + Math.sin(y * 0.3) * 3) * Math.cos(y * 0.45) + (x > w / 2 ? 30 : -30);
      textured.set([Math.max(0, Math.min(255, v)), Math.max(0, Math.min(255, v * 0.8 + 20)), Math.max(0, Math.min(255, 255 - v)), 255], (y * w + x) * 4);
    }
  const settings: Settings = { ...DEFAULTS, ...tuned("fsrcnnx", "quality"), comparison: false };
  for (const size of [[w * 2, h * 2], [w * 1.5, h * 1.5]] as [number, number][]) {
    const start = performance.now(),
      errors: string[] = [],
      checks: Record<string, Check> = {};
    try {
      const fused = await renderVariant(device, textured, w, h, size, settings, {});
      const manifest = await renderVariant(device, textured, w, h, size, settings, { fsrcnnxFuse: false });
      let differing = 0;
      for (let i = 0; i < fused.length; i++) if (fused[i] !== manifest[i]) differing++;
      checks.identical = check(differing === 0, differing, "0 differing bytes");
    } catch (e) {
      errors.push((e as Error).message);
    }
    out.push({ label: `fsrcnnx fused passes = manifest passes ${w}x${h}→${size.join("x")}`, algorithm: "fsrcnnx", quality: "quality", input: [w, h], output: size, checks, errors, ok: !errors.length && Object.values(checks).every((c) => c.ok), wallMs: Math.round(performance.now() - start) });
  }
  // Red/cyan checkerboard (8 px squares), chroma averaged over 2 × 2 and spread back bilinearly (4:2:0).
  {
    const start = performance.now(),
      errors: string[] = [],
      checks: Record<string, Check> = {};
    try {
      const sharp = (x: number, y: number) => ((Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? [235, 40, 40] : [40, 230, 230]);
      const Y = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      const px = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const c = sharp(x, y),
            l = Y(c);
          // Chroma (RGB − luma) averaged over 2 × 2 blocks and upsampled bilinearly, as a decoder does with 4:2:0.
          const half = (X: number, Y2: number) => {
            const v = [0, 0, 0];
            for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const n = sharp(2 * X + i, 2 * Y2 + j), ln = Y(n); for (let k = 0; k < 3; k++) v[k] += (n[k] - ln) / 4; }
            return v;
          };
          const fx = (x + 0.5) / 2 - 0.5, fy = (y + 0.5) / 2 - 0.5, X0 = Math.floor(fx), Y0 = Math.floor(fy), tx = fx - X0, ty = fy - Y0;
          const c00 = half(X0, Y0), c10 = half(X0 + 1, Y0), c01 = half(X0, Y0 + 1), c11 = half(X0 + 1, Y0 + 1);
          const ch = [0, 1, 2].map((k) => (c00[k] * (1 - tx) + c10[k] * tx) * (1 - ty) + (c01[k] * (1 - tx) + c11[k] * tx) * ty);
          px.set([...ch.map((v) => Math.max(0, Math.min(255, Math.round(l + v)))), 255], (y * w + x) * 4);
        }
      const flat: Settings = { ...settings, strength: 0, denoise: 0, deband: 0 };
      const err = (p: Uint8Array) => {
        let e = 0;
        for (let y = 8; y < h * 2 - 8; y++)
          for (let x = 8; x < w * 2 - 8; x++) {
            const c = sharp((x + 0.5) / 2, (y + 0.5) / 2), i = (y * w * 2 + x) * 4, lo = Y([p[i], p[i + 1], p[i + 2]]), lc = Y(c);
            for (let k = 0; k < 3; k++) e += Math.abs(p[i + k] - lo - (c[k] - lc));
          }
        return e / ((w * 2 - 16) * (h * 2 - 16) * 3);
      };
      const guided = err(await renderVariant(device, px, w, h, [w * 2, h * 2], flat, {}));
      const bilinear = err(await renderVariant(device, px, w, h, [w * 2, h * 2], flat, { chroma: "bilinear" }));
      // Measured 0.77 on 2026-12-19 (RTX 4060 Ti); the synthetic image of the chroma test in docs: 26.4 → 33.8 dB.
      checks.chromaError = check(guided <= 0.85 * bilinear, guided / bilinear, "guided ≤ 0.85 × bilinear chroma error");
    } catch (e) {
      errors.push((e as Error).message);
    }
    out.push({ label: `fsrcnnx guided chroma on a red/cyan checkerboard ${w}x${h}→${w * 2}x${h * 2}`, algorithm: "fsrcnnx", quality: "quality", input: [w, h], output: [w * 2, h * 2], checks, errors, ok: !errors.length && Object.values(checks).every((c) => c.ok), wallMs: Math.round(performance.now() - start) });
  }
  return out;
}
