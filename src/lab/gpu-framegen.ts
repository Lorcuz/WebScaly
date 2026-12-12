// Deterministic GPU checks for frame generation (npm run test:gpu and tests/browser/gpu.spec.ts).
// Synthetic frames with known motion go through the real path: capture surface → prefilter → FrameGenerator
// ingest → synthesis at t → Spatial engine → presentation (identity settings), then are read back and compared
// with the frame rendered on the CPU at the exact intermediate position.
//   • Motion midpoint accuracy at 2×, 3× and 4× in every quality mode: a textured patch moving over a textured
//     background lands at x0 + t·v (best-matching offset within 1 px, low error, far below a plain blend).
//   • Static overlay preservation: a caption bar stays exact while the background pans under it.
//   • Scene cuts: a different scene is detected and held (output = A); a pan, a fade and a brightness step are not.
//   • GPU time per mode at the 720p working size (ingest per decoded frame, synthesis per generated frame).
import { texture } from "../core/device";
import { Enhancement } from "../core/enhancement";
import { FrameGenerator, type ContentKind, type PairStats } from "../core/frame-gen";
import { isSceneCut } from "../core/frame-pacing";
import { GpuTimer } from "../core/gpu-timer";
import { hash, textureAt } from "./procedural";
import { ALGORITHMS, BUILTIN_PRESETS, DEFAULTS, QUALITIES, tuned, type Settings } from "../shared/settings";
import type { CaseResult, Check } from "./gpu-quality";

type Mode = Settings["quality"];
const W = 320,
  H = 192;
const PATCH = { x: 72, y: 40, w: 64, h: 48 };
/** Per-frame patch motion: every t in {1/4, 1/3, 1/2, 2/3, 3/4} gives a whole-pixel position. */
const MOTION: [number, number] = [24, 12];
const CAPTION = { y: 160, h: 24 };
export const IDENTITY: Settings = {
  ...DEFAULTS,
  algorithm: "spatial",
  quality: "fast",
  strength: 0,
  denoise: 0,
  deband: 0,
  deblock: 0,
  vibrance: 0,
  contrast: 0,
  brightness: 0,
  comparison: false,
};
interface Scene {
  seed: number;
  /** Background offset (it pans by this much). */
  shift?: [number, number];
  /** Patch position (absent: no patch). */
  patch?: [number, number];
  caption?: boolean;
  /** Added to every channel (fades and brightness steps). */
  lift?: number;
  /** Fine detail near the sampling limit (2 px value noise): shows any softening by resampling. */
  fine?: boolean;
  /** Scales the picture's brightness (dark scenes). */
  dark?: number;
  /** Independent per-pixel film grain of this amplitude, with its own seed (a new seed every frame). */
  grain?: { seed: number; amount: number };
  /** Black bars of this height at the top and bottom (letterboxed film). */
  letterbox?: number;
  /** A smooth dark sky gradient instead of texture (banding-prone). */
  sky?: boolean;
}
export function render(scene: Scene, w = W, h = H): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(w * h * 4);
  const [sx, sy] = scene.shift ?? [0, 0];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let c: [number, number, number];
      if (scene.letterbox && (y < scene.letterbox || y >= h - scene.letterbox)) c = [0, 0, 0];
      else if (scene.caption && y >= CAPTION.y && y < CAPTION.y + CAPTION.h) {
        // White bar with black 3 px strokes: the high-contrast static edges of a subtitle.
        const stroke = y >= CAPTION.y + 6 && y < CAPTION.y + CAPTION.h - 6 && x % 9 < 3 && x > 20 && x < w - 20;
        c = stroke ? [0.04, 0.04, 0.04] : [0.96, 0.96, 0.96];
      } else if (scene.patch && x >= scene.patch[0] && x < scene.patch[0] + PATCH.w && y >= scene.patch[1] && y < scene.patch[1] + PATCH.h)
        c = textureAt(x - scene.patch[0], y - scene.patch[1], scene.seed + 11);
      else if (scene.sky) {
        const v = 0.08 + 0.1 * ((x - sx) / w) + 0.06 * ((y - sy) / h);
        c = [v * 0.8, v * 0.9, v * 1.2];
      } else {
        c = textureAt(x - sx, y - sy, scene.seed, scene.fine);
        if (scene.dark) c = c.map((v) => v * scene.dark!) as [number, number, number];
        if (scene.grain) {
          const n = scene.grain.amount * (2 * hash(x, y, scene.grain.seed) - 1);
          c = c.map((v) => v + n) as [number, number, number];
        }
      }
      const i = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) out[i + k] = Math.round(255 * Math.min(1, Math.max(0, c[k] + (scene.lift ?? 0))));
      out[i + 3] = 255;
    }
  return out;
}
export interface Region {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** Mean absolute RGB difference (0–1) over a region. */
export function mae(a: Uint8Array, b: Uint8Array, r: Region = { x0: 0, y0: 0, x1: W, y1: H }, w = W, h = H) {
  let sum = 0,
    n = 0;
  for (let y = Math.max(0, r.y0); y < Math.min(h, r.y1); y++)
    for (let x = Math.max(0, r.x0); x < Math.min(w, r.x1); x++) {
      const i = (y * w + x) * 4;
      sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      n += 3;
    }
  return n ? sum / n / 255 : 0;
}
/** Mean absolute luma Laplacian (0–1) over a region: fine detail and edge contrast. */
export function detail(a: Uint8Array, r: Region, w = W) {
  const l = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
  };
  let sum = 0,
    n = 0;
  for (let y = r.y0 + 1; y < r.y1 - 1; y++)
    for (let x = r.x0 + 1; x < r.x1 - 1; x++) {
      sum += Math.abs(4 * l(x, y) - l(x - 1, y) - l(x + 1, y) - l(x, y - 1) - l(x, y + 1));
      n++;
    }
  return n ? sum / n / 255 : 0;
}
export function blend(a: Uint8Array, b: Uint8Array, t: number) {
  return a.map((v, i) => Math.round(v * (1 - t) + b[i] * t));
}
async function read(device: GPUDevice, tex: GPUTexture) {
  const pitch = Math.ceil((tex.width * 4) / 256) * 256;
  const buffer = device.createBuffer({ size: pitch * tex.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture: tex }, { buffer, bytesPerRow: pitch }, [tex.width, tex.height]);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(buffer.getMappedRange()),
    pixels = new Uint8Array(tex.width * tex.height * 4);
  for (let y = 0; y < tex.height; y++) pixels.set(mapped.subarray(y * pitch, y * pitch + tex.width * 4), y * tex.width * 4);
  buffer.unmap();
  buffer.destroy();
  return pixels;
}
interface Pipeline {
  /** Picture settings the engine runs with (identity by default). */
  settings?: Settings;
  /** Display size (the working size by default: 1:1). */
  output?: [number, number];
  /** Frames rendered on the CPU to push through the same engine as decoded frames (references). */
  references?: Uint8Array<ArrayBuffer>[];
  /** The stream has been recognised as filmed video (FrameGenerator.setLive). */
  live?: boolean;
  /** What the content hint has recognised the stream as (FrameGenerator.setContent). */
  content?: ContentKind;
  /** The scene-cut check never fires: a stand-in for a cut it misses (fg-repair.wgsl, WRECKED). */
  noCut?: boolean;
}
/**
 * Feeds frames through the real path and returns the synthesized frames between the last two at each t, read
 * back at display size, plus each reference frame as the same engine shows it when decoded.
 */
export async function interpolate(device: GPUDevice, mode: Mode, frames: Uint8Array<ArrayBuffer>[], ts: number[], w = W, h = H, pipeline: Pipeline = {}) {
  const [ow, oh] = pipeline.output ?? [w, h];
  const engine = new Enhancement(device, w, h, [ow, oh], pipeline.settings ?? IDENTITY),
    source = texture(device, w, h, "Frame generation test source"),
    target = texture(device, ow, oh, "Frame generation test target");
  let fg: FrameGenerator | undefined;
  try {
    await engine.initialize("rgba8unorm", ow > w || oh > h);
    fg = await FrameGenerator.create(device, w, h, mode);
    if (pipeline.live) fg.setLive(true);
    if (pipeline.content) fg.setContent(pipeline.content);
    // Thresholds `certain` and `bad` (bytes 12 and 16, CUT_THRESHOLDS) beyond any share of bad texels.
    if (pipeline.noCut) device.queue.writeBuffer(fg["thresholds"], 12, new Float32Array([9, 9]));
    for (const [i, frame] of frames.entries()) {
      device.queue.writeTexture({ texture: source }, frame, { bytesPerRow: w * 4 }, [w, h]);
      const encoder = device.createCommandEncoder();
      engine.load(encoder, source);
      engine.encodeClean(encoder);
      fg.ingest(encoder, engine.prefiltered, engine.work, i);
      device.queue.submit([encoder.finish()]);
    }
    const last = frames.length - 1;
    const stats = await fg.readStats(last);
    const outputs: Uint8Array[] = [];
    for (const t of ts) {
      const encoder = device.createCommandEncoder();
      fg.synth(encoder, last, t, engine.prefiltered);
      engine.encodeOutput(encoder, target);
      device.queue.submit([encoder.finish()]);
      outputs.push(await read(device, target));
    }
    const references: Uint8Array[] = [];
    for (const frame of pipeline.references ?? []) {
      device.queue.writeTexture({ texture: source }, frame, { bytesPerRow: w * 4 }, [w, h]);
      const encoder = device.createCommandEncoder();
      engine.load(encoder, source);
      engine.encode(encoder, target);
      device.queue.submit([encoder.finish()]);
      references.push(await read(device, target));
    }
    return { outputs, references, stats, paired: fg.hasPair(last) };
  } finally {
    fg?.destroy();
    engine.destroy();
    source.destroy();
    target.destroy();
  }
}
export const check = (ok: boolean, value: number, limit: string): Check => ({ ok, value: Math.round(value * 1000) / 1000, limit });
/** Runs one case inside validation and out-of-memory scopes. */
export async function run(device: GPUDevice, label: string, mode: Mode, body: (checks: Record<string, Check>) => Promise<void>): Promise<CaseResult> {
  const start = performance.now(),
    errors: string[] = [],
    checks: Record<string, Check> = {};
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  try {
    await body(checks);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  } finally {
    const validation = await device.popErrorScope(),
      memory = await device.popErrorScope();
    if (validation) errors.push(validation.message);
    if (memory) errors.push(memory.message);
  }
  const values = Object.values(checks);
  return {
    label,
    algorithm: "spatial",
    quality: mode,
    input: [W, H],
    output: [W, H],
    ok: !errors.length && values.length > 0 && values.every((c) => c.ok),
    checks,
    errors,
    wallMs: Math.round(performance.now() - start),
  };
}
/** Limits per mode: Fast has no occlusion handling, so a moving edge may leave a little halo. */
const PATCH_LIMIT: Record<Mode, number> = { fast: 0.075, balanced: 0.06, quality: 0.05 };
/** Largest share of the plain cross-fade's error allowed at the moving patch (Fast trades edge accuracy for cost). */
const BLEND_RATIO: Record<Mode, number> = { fast: 0.65, balanced: 0.55, quality: 0.5 };
/**
 * Least share of the exact frame's fine detail a generated frame keeps at fractional positions. Half a pixel
 * off on both axes is the worst case for any resampling (the finest detail cannot survive it), so it has its
 * own floor. Before the detail swap and Lanczos-3 resample, generated frames kept 0.57–0.65 everywhere.
 */
const SHARPNESS = { fractional: 0.85, half: 0.72 };
const shrink = (r: Region, by: number): Region => ({ x0: r.x0 + by, y0: r.y0 + by, x1: r.x1 - by, y1: r.y1 - by });
function patchAt(t: number): Region {
  const x = PATCH.x + t * MOTION[0],
    y = PATCH.y + t * MOTION[1];
  return { x0: x, y0: y, x1: x + PATCH.w, y1: y + PATCH.h };
}
/** The whole-pixel offset (within ±3) at which the expected patch best matches the output. */
function bestOffset(out: Uint8Array, t: number) {
  let best = [0, 0],
    error = Infinity;
  const x = PATCH.x + t * MOTION[0],
    y = PATCH.y + t * MOTION[1];
  for (let dy = -3; dy <= 3; dy++)
    for (let dx = -3; dx <= 3; dx++) {
      const expected = render({ seed: 3, patch: [x + dx, y + dy], caption: true });
      const e = mae(out, expected, shrink(patchAt(t), 6));
      if (e < error) {
        error = e;
        best = [dx, dy];
      }
    }
  return best;
}

export async function frameGenCases(device: GPUDevice): Promise<CaseResult[]> {
  const cases: CaseResult[] = [];
  const a = render({ seed: 3, patch: [PATCH.x, PATCH.y], caption: true }),
    b = render({ seed: 3, patch: [PATCH.x + MOTION[0], PATCH.y + MOTION[1]], caption: true });
  for (const mode of QUALITIES) {
    for (const m of [2, 3, 4]) {
      const ts = Array.from({ length: m - 1 }, (_, k) => (k + 1) / m);
      cases.push(
        await run(device, `frame generation ${m}× ${mode}: moving patch lands at t`, mode, async (checks) => {
          const { outputs, stats, paired } = await interpolate(device, mode, [a, b], ts);
          checks.paired = check(paired, paired ? 1 : 0, "pair analysed");
          checks.noCut = check(!stats.cut, stats.bad, "not a scene cut");
          for (const [i, t] of ts.entries()) {
            const out = outputs[i],
              expected = render({ seed: 3, patch: [PATCH.x + t * MOTION[0], PATCH.y + t * MOTION[1]], caption: true }),
              region = { x0: PATCH.x - 8, y0: PATCH.y - 8, x1: PATCH.x + MOTION[0] + PATCH.w + 8, y1: PATCH.y + MOTION[1] + PATCH.h + 8 };
            const error = mae(out, expected, region),
              naive = mae(blend(a, b, t), expected, region);
            const k = `t=${Math.round(t * 100) / 100}`;
            checks[`${k} error`] = check(error <= PATCH_LIMIT[mode], error, `≤ ${PATCH_LIMIT[mode]}`);
            checks[`${k} vs blend`] = check(error <= naive * BLEND_RATIO[mode], error / Math.max(naive, 1e-6), `≤ ${BLEND_RATIO[mode]} × plain blend error`);
            const [dx, dy] = bestOffset(out, t);
            checks[`${k} offset`] = check(Math.abs(dx) <= 1 && Math.abs(dy) <= 1, Math.hypot(dx, dy), "≤ 1 px from x0 + t·v");
            checks[`${k} caption`] = check(mae(out, a, { x0: 0, y0: CAPTION.y, x1: W, y1: CAPTION.y + CAPTION.h }) <= 0.01, mae(out, a, { x0: 0, y0: CAPTION.y, x1: W, y1: CAPTION.y + CAPTION.h }), "≤ 0.01");
          }
        }),
      );
    }
    cases.push(
      await run(device, `frame generation ${mode}: caption stays sharp over a pan`, mode, async (checks) => {
        const pa = render({ seed: 5, caption: true }),
          pb = render({ seed: 5, shift: [12, 6], caption: true }),
          expected = render({ seed: 5, shift: [6, 3], caption: true });
        const { outputs } = await interpolate(device, mode, [pa, pb], [0.5]);
        const caption = { x0: 0, y0: CAPTION.y, x1: W, y1: CAPTION.y + CAPTION.h };
        const captionError = mae(outputs[0], pa, caption);
        checks.caption = check(captionError <= 0.012, captionError, "≤ 0.012 (exact static overlay)");
        const background = { x0: 16, y0: 16, x1: W - 16, y1: CAPTION.y - 8 };
        const panError = mae(outputs[0], expected, background);
        checks.pan = check(panError <= PATCH_LIMIT[mode] * 0.6, panError, `≤ ${PATCH_LIMIT[mode] * 0.6}`);
      }),
    );
    cases.push(
      await run(device, `frame generation ${mode}: scene cuts are held, motion and fades are not`, mode, async (checks) => {
        const scene = render({ seed: 3, patch: [PATCH.x, PATCH.y], caption: true }),
          other = render({ seed: 41, patch: [180, 90] });
        const cut = await interpolate(device, mode, [scene, other], [0.5]);
        checks.cut = check(cut.stats.cut, cut.stats.bad, "different scene detected");
        checks.ruleAgrees = check(isSceneCut(cut.stats) === cut.stats.cut, cut.stats.histogram, "isSceneCut() agrees with the GPU");
        const held = mae(cut.outputs[0], scene);
        checks.held = check(held <= 0.004, held, "≤ 0.004 (A held, no morph)");
        const controls: [string, Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>][] = [
          ["pan", render({ seed: 5, caption: true }), render({ seed: 5, shift: [12, 6], caption: true })],
          ["fade", render({ seed: 5, patch: [60, 40] }), render({ seed: 5, patch: [66, 43], lift: 0.06 })],
          ["brightness", render({ seed: 5 }), render({ seed: 5, lift: 0.2 })],
        ];
        for (const [name, x, y] of controls) {
          const { stats } = await interpolate(device, mode, [x, y], []);
          checks[`${name} not a cut`] = check(!stats.cut, stats.bad, `bad share ${stats.bad.toFixed(2)}, histogram ${stats.histogram.toFixed(2)}`);
          checks[`${name} rule agrees`] = check(isSceneCut(stats) === stats.cut, stats.histogram, "isSceneCut() agrees with the GPU");
        }
      }),
    );
    cases.push(
      await run(device, `frame generation ${mode}: fractional motion keeps the detail of decoded frames`, mode, async (checks) => {
        // A pan by (5, 3) px: every generated position is fractional, so resampling softness would show as
        // generated frames visibly softer than the decoded frames around them (sharpness pulsing).
        const pa = render({ seed: 7, fine: true }),
          pb = render({ seed: 7, fine: true, shift: [5, 3] });
        const ts = [1 / 3, 0.5, 2 / 3];
        const { outputs } = await interpolate(device, mode, [pa, pb], ts);
        const inner = { x0: 16, y0: 16, x1: W - 16, y1: H - 16 };
        for (const [i, t] of ts.entries()) {
          const expected = render({ seed: 7, fine: true, shift: [5 * t, 3 * t] }),
            k = `t=${Math.round(t * 100) / 100}`;
          const kept = detail(outputs[i], inner) / detail(expected, inner),
            floor = t === 0.5 ? SHARPNESS.half : SHARPNESS.fractional;
          checks[`${k} detail`] = check(kept >= floor, kept, `≥ ${floor} × the detail of the exact frame`);
          const error = mae(outputs[i], expected, inner);
          checks[`${k} error`] = check(error <= PATCH_LIMIT[mode] * 0.5, error, `≤ ${PATCH_LIMIT[mode] * 0.5}`);
        }
      }),
    );
    cases.push(
      await run(device, `frame generation ${mode}: grain, dark scenes and letterbox bars are not scene cuts`, mode, async (checks) => {
        // Film grain is new in every frame; on a dark, nearly flat picture it is most of the texture, and bars
        // have no texture at all. None of it is a new scene.
        const grainy = (seed: number, extra: Partial<Scene> = {}) =>
          render({ seed: 9, dark: 0.22, grain: { seed, amount: 0.035 }, ...extra });
        const controls: [string, Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>][] = [
          ["grain", grainy(101), grainy(102)],
          ["grain pan", grainy(103), grainy(104, { shift: [4, 2] })],
          ["letterbox", grainy(105, { letterbox: 36 }), grainy(106, { letterbox: 36, shift: [3, 0] })],
          ["flat grain", render({ seed: 9, dark: 0.04, grain: { seed: 107, amount: 0.02 } }), render({ seed: 9, dark: 0.04, grain: { seed: 108, amount: 0.02 } })],
        ];
        for (const [name, x, y] of controls) {
          const { stats, outputs } = await interpolate(device, mode, [x, y], [0.5]);
          checks[`${name} not a cut`] = check(!stats.cut, stats.bad, `bad share ${stats.bad.toFixed(2)}, histogram ${stats.histogram.toFixed(2)}`);
          checks[`${name} rule agrees`] = check(isSceneCut(stats) === stats.cut, stats.histogram, "isSceneCut() agrees with the GPU");
          // The generated frame stays between the two (no smeared or shifted grain blotches).
          const spread = mae(outputs[0], blend(x, y, 0.5));
          checks[`${name} stays close`] = check(spread <= 0.03, spread, "≤ 0.03 from the plain blend");
        }
      }),
    );
    cases.push(
      await run(device, `frame generation ${mode}: fast pans are followed, never held or smeared`, mode, async (checks) => {
        // 58 and 120 px per frame at 640×360 (about a tenth and a fifth of the width), within the 1/32 search
        // (±192 px) and the dominant-motion estimate (±128 px). Every mode must follow them, neither holding A as
        // for a cut nor blending: the midpoint within 0.015, Fast within 0.02 at 120 px (measured 0.016 for Fast at
        // 120 px since the line-art support term, 0.010 before; 0.001 or less otherwise).
        const w = 640,
          h = 360;
        for (const shift of [[58, 6], [120, 8]] as [number, number][]) {
          const pa = render({ seed: 13 }, w, h),
            pb = render({ seed: 13, shift }, w, h),
            expected = render({ seed: 13, shift: [shift[0] / 2, shift[1] / 2] }, w, h);
          const { outputs, stats } = await interpolate(device, mode, [pa, pb], [0.5], w, h);
          const margin = Math.max(64, shift[0] / 2 + 16);
          const inner = { x0: margin, y0: 24, x1: w - margin, y1: h - 24 };
          const error = mae(outputs[0], expected, inner, w, h);
          checks[`${shift[0]} px not a cut`] = check(!stats.cut, stats.cut ? 1 : 0, "no cut");
          const limit = mode === "fast" && shift[0] > 100 ? 0.02 : 0.015;
          checks[`${shift[0]} px followed`] = check(error <= limit, error, `≤ ${limit}`);
        }
      }),
    );
  }
  cases.push(
    await run(device, "frame generation balanced: deband dither is the same on generated and decoded frames", "balanced", async (checks) => {
      // A slowly panning dark gradient with Deband on: decoded frames carry its fine dither, and a generated
      // frame must not show it smeared or weaker (the gradient would band and flicker at the output rate).
      const settings: Settings = { ...IDENTITY, deband: 0.6 };
      const a = render({ seed: 1, sky: true }),
        b = render({ seed: 1, sky: true, shift: [7, 3] }),
        exact = render({ seed: 1, sky: true, shift: [3.5, 1.5] });
      const ow = W * 2,
        oh = H * 2;
      const { outputs, references } = await interpolate(device, "balanced", [a, b], [0.5], W, H, { settings, output: [ow, oh], references: [exact] });
      const inner = { x0: 32, y0: 32, x1: ow - 32, y1: oh - 32 };
      const kept = detail(outputs[0], inner, ow) / Math.max(1e-6, detail(references[0], inner, ow));
      // The dither is fixed to the screen in decoded frames and travels with the picture in generated ones (a
      // sub-pixel pan resamples it), so a little of its finest grain is lost; blending two frames lost more.
      checks.dither = check(kept >= 0.9 && kept <= 1.1, kept, "0.9–1.1 × the dither of the decoded frame");
      const error = mae(outputs[0], references[0], inner, ow, oh);
      checks.gradient = check(error <= 0.004, error, "≤ 0.004 from the decoded frame");
    }),
  );
  for (const preset of ["anime", "live", "stream"] as const) {
    const picture = BUILTIN_PRESETS.find((p) => p.id === preset)!.picture;
    const settings: Settings = { ...IDENTITY, ...picture, comparison: false };
    cases.push(
      await run(device, `frame generation balanced with the ${preset} preset (${picture.algorithm} ${picture.quality}) at 2× display size`, "balanced", async (checks) => {
        // The whole path: prefilter on, neural engine, display scaling and sharpening. A generated frame is
        // compared with the exact intermediate picture shown through the same engine as a decoded frame.
        const a = render({ seed: 3, fine: true, patch: [PATCH.x, PATCH.y], caption: true }),
          b = render({ seed: 3, fine: true, shift: [4, 2], patch: [PATCH.x + MOTION[0], PATCH.y + MOTION[1]], caption: true }),
          exact = render({ seed: 3, fine: true, shift: [2, 1], patch: [PATCH.x + MOTION[0] / 2, PATCH.y + MOTION[1] / 2], caption: true });
        const ow = W * 2,
          oh = H * 2;
        const { outputs, references, stats } = await interpolate(device, "balanced", [a, b], [0.5], W, H, { settings, output: [ow, oh], references: [exact] });
        checks.noCut = check(!stats.cut, stats.bad, "not a scene cut");
        const background = { x0: 32, y0: 32, x1: ow - 32, y1: CAPTION.y * 2 - 16 };
        const error = mae(outputs[0], references[0], background, ow, oh * 1);
        checks.background = check(error <= 0.05, error, "≤ 0.05 from the exact frame through the same engine");
        const kept = detail(outputs[0], background, ow) / detail(references[0], background, ow);
        // Before the detail swap and Balanced's half-size refinement: 0.58 (Anime4K), 0.85 and 0.80 (FSRCNNX).
        checks.detail = check(kept >= 0.9 && kept <= 1.1, kept, "0.9–1.1 × the detail of the exact frame (no softening, no oversharpening)");
        const caption = { x0: 0, y0: CAPTION.y * 2, x1: ow, y1: (CAPTION.y + CAPTION.h) * 2 };
        const captionError = mae(outputs[0], references[0], caption, ow, oh);
        checks.caption = check(captionError <= 0.02, captionError, "≤ 0.02 (subtitle unchanged)");
      }),
    );
  }
  return cases;
}

export interface FrameGenTiming {
  mode: Mode;
  /** What the stream was marked as (FrameGenerator.setContent): "" undecided, "live" filmed video. */
  content: ContentKind;
  size: [number, number];
  /** Median GPU (or queue wall) ms to ingest one decoded frame: copies, pyramid, motion, scene statistics. */
  ingestMs: number;
  /** Median ms to synthesize one frame (interpolation only). */
  synthMs: number;
  /** Median ms for one generated frame through the Spatial engine and presentation at 1:1. */
  outputMs: number;
  /** Extra GPU ms per source frame at 2×, 3× and 4× (ingest plus m − 1 synthesized frames). */
  perSourceFrame: Record<"2x" | "3x" | "4x", number>;
  clock: "gpu-timestamps" | "queue-wall";
}
/**
 * Median GPU (or queue wall) ms of an encoded workload over `iterations` runs after 5 warm-up runs. Each run
 * encodes the workload `repeat` times and counts a share: Chrome rounds GPU timestamps to about 0.066 ms, so
 * a single short pass could only ever read as a multiple of that.
 */
async function measure(device: GPUDevice, iterations: number, encode: (encoder: GPUCommandEncoder, i: number) => void, repeat = 1) {
  const gpu = device.features.has("timestamp-query");
  const samples: number[] = [];
  const timer = new GpuTimer(device, (ms) => samples.push(ms));
  try {
    for (let i = 0; i < iterations + 5; i++) {
      const encoder = device.createCommandEncoder(),
        slot = gpu ? timer.start(encoder) : undefined;
      for (let r = 0; r < repeat; r++) encode(encoder, i);
      if (slot) timer.end(encoder, slot);
      const started = performance.now();
      device.queue.submit([encoder.finish()]);
      if (slot) timer.read(slot);
      await device.queue.onSubmittedWorkDone();
      if (!gpu && i >= 5) samples.push(performance.now() - started);
    }
    // Timestamp readbacks resolve shortly after the work; give them a moment.
    if (gpu) await new Promise((r) => setTimeout(r, 50));
  } finally {
    timer.destroy();
  }
  const kept = gpu ? samples.slice(5) : samples;
  kept.sort((x, y) => x - y);
  return Math.round(((kept[kept.length >> 1] ?? NaN) / repeat) * 1000) / 1000;
}
/** Encodes of one workload per timed run (see measure). */
const REPEAT = 10;
/** GPU time per mode at the 720p working size (the cap while frame generation is on). */
export async function frameGenTimings(device: GPUDevice, iterations = 40, content: ContentKind = ""): Promise<FrameGenTiming[]> {
  const w = 1280,
    h = 720;
  const frames = [render({ seed: 3, patch: [400, 300], caption: false }, w, h), render({ seed: 3, shift: [10, 4], patch: [424, 312] }, w, h)];
  const timings: FrameGenTiming[] = [];
  const gpu = device.features.has("timestamp-query");
  for (const mode of QUALITIES) {
    const engine = new Enhancement(device, w, h, [w, h], IDENTITY),
      sources = frames.map((frame, i) => {
        const source = texture(device, w, h, `Frame generation timing source ${i}`);
        device.queue.writeTexture({ texture: source }, frame, { bytesPerRow: w * 4 }, [w, h]);
        return source;
      }),
      target = texture(device, w, h, "Frame generation timing target");
    let fg: FrameGenerator | undefined;
    try {
      await engine.initialize("rgba8unorm", false);
      fg = await FrameGenerator.create(device, w, h, mode);
      fg.setContent(content);
      const timed = (encode: (encoder: GPUCommandEncoder, i: number) => void) => measure(device, iterations, encode, REPEAT);
      // Two frames in history first, so every ingest below analyses a pair (the two pictures alternate).
      let seq = 0;
      const ingest = (encoder: GPUCommandEncoder) => {
        engine.load(encoder, sources[seq % 2]);
        engine.encodeClean(encoder);
        fg!.ingest(encoder, engine.prefiltered, engine.work, seq++);
      };
      for (let i = 0; i < 2; i++) {
        const encoder = device.createCommandEncoder();
        ingest(encoder);
        device.queue.submit([encoder.finish()]);
      }
      const ingestMs = await timed((encoder) => ingest(encoder));
      const synthMs = await timed((encoder) => fg!.synth(encoder, seq - 1, 0.5, engine.prefiltered));
      const outputMs = await timed((encoder) => {
        fg!.synth(encoder, seq - 1, 0.5, engine.prefiltered);
        engine.encodeOutput(encoder, target);
      });
      const per = (m: number) => Math.round((ingestMs + (m - 1) * synthMs) * 1000) / 1000;
      timings.push({ mode, content, size: [w, h], ingestMs, synthMs, outputMs, perSourceFrame: { "2x": per(2), "3x": per(3), "4x": per(4) }, clock: gpu ? "gpu-timestamps" : "queue-wall" });
    } finally {
      fg?.destroy();
      engine.destroy();
      for (const source of sources) source.destroy();
      target.destroy();
    }
  }
  return timings;
}
export interface FrameGenEngineTiming {
  algorithm: Settings["algorithm"];
  quality: Mode;
  /** Working → display size. */
  size: [number, number, number, number];
  /** Median ms for a decoded frame: capture surface → prefilter → engine → scaling → presentation. */
  decodedMs: number;
  /** Median ms for one generated frame (Balanced synthesis) through the same engine and presentation. */
  generatedMs: number;
  /** GPU ms per second of 24 fps film at 2×, 3× and 4× (decoded frames, their ingest and generated frames). */
  perSecond: Record<"2x" | "3x" | "4x", number>;
}
/**
 * The cost frame generation multiplies: every generated frame runs the engine, display scaling and sharpening
 * again. Each engine and quality at the 720p working cap, shown at 1440p, with its own tuned detail settings.
 */
export async function frameGenEngineTimings(device: GPUDevice, iterations = 20): Promise<FrameGenEngineTiming[]> {
  const w = 1280,
    h = 720,
    ow = 2560,
    oh = 1440;
  const frames = [render({ seed: 3, patch: [400, 300] }, w, h), render({ seed: 3, shift: [10, 4], patch: [424, 312] }, w, h)];
  const out: FrameGenEngineTiming[] = [];
  for (const algorithm of ALGORITHMS)
    for (const quality of QUALITIES) {
      const settings: Settings = { ...IDENTITY, ...tuned(algorithm, quality) };
      const engine = new Enhancement(device, w, h, [ow, oh], settings),
        sources = frames.map((frame, i) => {
          const source = texture(device, w, h, `Engine timing source ${i}`);
          device.queue.writeTexture({ texture: source }, frame, { bytesPerRow: w * 4 }, [w, h]);
          return source;
        }),
        target = texture(device, ow, oh, "Engine timing target");
      let fg: FrameGenerator | undefined;
      try {
        await engine.initialize("rgba8unorm", true);
        fg = await FrameGenerator.create(device, w, h, "balanced");
        let seq = 0;
        const ingest = (encoder: GPUCommandEncoder) => {
          engine.load(encoder, sources[seq % 2]);
          engine.encodeClean(encoder);
          fg!.ingest(encoder, engine.prefiltered, engine.work, seq++);
        };
        for (let i = 0; i < 2; i++) {
          const encoder = device.createCommandEncoder();
          ingest(encoder);
          device.queue.submit([encoder.finish()]);
        }
        const decodedMs = await measure(
          device,
          iterations,
          (encoder) => {
            ingest(encoder);
            engine.encodeOutput(encoder, target);
          },
          REPEAT / 2,
        );
        const generatedMs = await measure(
          device,
          iterations,
          (encoder) => {
            fg!.synth(encoder, seq - 1, 0.5, engine.prefiltered);
            engine.encodeOutput(encoder, target);
          },
          REPEAT / 2,
        );
        const per = (m: number) => Math.round(24 * (decodedMs + (m - 1) * generatedMs));
        out.push({ algorithm, quality, size: [w, h, ow, oh], decodedMs, generatedMs, perSecond: { "2x": per(2), "3x": per(3), "4x": per(4) } });
      } finally {
        fg?.destroy();
        engine.destroy();
        for (const source of sources) source.destroy();
        target.destroy();
      }
    }
  return out;
}
export type { PairStats };
