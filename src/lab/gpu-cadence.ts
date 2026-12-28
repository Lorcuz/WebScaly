// Cadence measure checks (src/core/cadence.ts, src/core/shaders/cadence.wgsl) through the real Enhancement.blockLuma():
// block means against the CPU, and a 24 fps sequence of drawings held on twos, one moving every frame and a still one,
// labelled by the same CadenceMeter the renderer uses. Also times the block pass.
import { texture } from "../core/device";
import { Enhancement } from "../core/enhancement";
import { CADENCE_GRID, CadenceMeter, type Cadence } from "../core/cadence";
import { DEFAULTS } from "../shared/settings";
import type { CaseResult, Check } from "./gpu-quality";

const check = (ok: boolean, value: number, limit: string): Check => ({ ok, value, limit });
/** A gradient picture with a bright 240 × 160 patch at `x` (a moving limb), w × h. */
function picture(w: number, h: number, x: number) {
  const px = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const patch = i >= x && i < x + 240 && j >= 160 && j < 320;
      const v = patch ? 230 : 40 + Math.round((i / w) * 120 + (j / h) * 40);
      px.set([v, v, v, 255], (j * w + i) * 4);
    }
  return px;
}
export interface CadenceRow {
  sequence: string;
  label: Cadence | "none";
  blockError: number;
}
export async function cadenceCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: CadenceRow[]; blockMs: Record<string, number> }> {
  const cases: CaseResult[] = [];
  const rows: CadenceRow[] = [];
  const blockMs: Record<string, number> = {};
  const w = 1280,
    h = 720;
  const sequences: [string, (i: number) => number, Cadence][] = [
    ["drawings on twos (24 fps)", (i) => 100 + Math.floor(i / 2) * 36, "held"],
    ["drawings on threes (24 fps)", (i) => 100 + Math.floor(i / 3) * 36, "held"],
    ["moving every frame (24 fps)", (i) => 100 + i * 18, "continuous"],
    ["still picture", () => 300, "static"],
  ];
  for (const [name, at, expected] of sequences) {
    const start = performance.now(),
      errors: string[] = [],
      checks: Record<string, Check> = {};
    const engine = new Enhancement(device, w, h, [w, h], { ...DEFAULTS, comparison: false }),
      source = texture(device, w, h, "Cadence test source");
    try {
      await engine.initialize("rgba8unorm", false);
      const meter = new CadenceMeter();
      meter.begin();
      let label: Cadence | undefined,
        blockError = 0;
      for (let i = 0; i < 60 && !label; i++) {
        const px = picture(w, h, at(i));
        device.queue.writeTexture({ texture: source }, px, { bytesPerRow: w * 4 }, [w, h]);
        const encoder = device.createCommandEncoder();
        engine.load(encoder, source);
        device.queue.submit([encoder.finish()]);
        let blocks: Float32Array | null = null;
        // The first calls build the pipeline (null, as the renderer's first frames are).
        for (let k = 0; k < 20 && !blocks; k++) {
          blocks = await engine.blockLuma();
          if (!blocks) await new Promise((r) => setTimeout(r, 25));
        }
        if (!blocks) throw new Error("no block luma");
        if (i === 0) {
          // Block means against the CPU's (every other pixel, as the shader samples).
          const [gw, gh] = CADENCE_GRID;
          for (let by = 0; by < gh; by++)
            for (let bx = 0; bx < gw; bx++) {
              const x0 = Math.floor((bx * w) / gw), x1 = Math.max(x0 + 1, Math.floor(((bx + 1) * w) / gw));
              const y0 = Math.floor((by * h) / gh), y1 = Math.max(y0 + 1, Math.floor(((by + 1) * h) / gh));
              let sum = 0, n = 0;
              for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { sum += px[(y * w + x) * 4]; n++; }
              blockError = Math.max(blockError, Math.abs(blocks[by * gw + bx] - sum / n));
            }
          checks.blocks = check(blockError <= 0.6, blockError, "block means within 0.6 levels of the CPU's");
        }
        label = meter.frame(10 + i / 24, blocks, 24);
      }
      rows.push({ sequence: name, label: label ?? "none", blockError: Math.round(blockError * 1000) / 1000 });
      checks.label = check(label === expected, label === expected ? 1 : 0, expected);
    } catch (e) {
      errors.push((e as Error).message);
    } finally {
      engine.destroy();
      source.destroy();
    }
    cases.push({ label: `cadence: ${name}`, algorithm: "spatial", quality: "quality", input: [w, h], output: [w, h], checks, errors, ok: !errors.length && Object.values(checks).every((c) => c.ok), wallMs: Math.round(performance.now() - start) });
  }
  // GPU time of the block pass on 1280×720 and 1920×1080 working frames (repeated 20× between timestamps, median of 7).
  if (device.features.has("timestamp-query"))
    for (const [label, bw, bh] of [["1280x720", 1280, 720], ["1920x1080", 1920, 1080]] as const) {
      const engine = new Enhancement(device, bw, bh, [bw, bh], { ...DEFAULTS, comparison: false });
      const qs = device.createQuerySet({ type: "timestamp", count: 2 }),
        resolve = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
        read = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      try {
        await engine.initialize("rgba8unorm", false);
        while (!(await engine.blockLuma())) await new Promise((r) => setTimeout(r, 25));
        const c = (engine as unknown as { cadence: { pipeline: GPUComputePipeline; group: GPUBindGroup } }).cadence;
        const samples: number[] = [];
        for (let r = 0; r < 9; r++) {
          const e = device.createCommandEncoder();
          e.beginComputePass({ timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0 } }).end();
          for (let k = 0; k < 20; k++) {
            const pass = e.beginComputePass();
            pass.setPipeline(c.pipeline);
            pass.setBindGroup(0, c.group);
            pass.dispatchWorkgroups(Math.ceil(CADENCE_GRID[0] / 8), Math.ceil(CADENCE_GRID[1] / 8));
            pass.end();
          }
          e.beginComputePass({ timestampWrites: { querySet: qs, endOfPassWriteIndex: 1 } }).end();
          e.resolveQuerySet(qs, 0, 2, resolve, 0);
          e.copyBufferToBuffer(resolve, 0, read, 0, 16);
          device.queue.submit([e.finish()]);
          await read.mapAsync(GPUMapMode.READ);
          const t = new BigUint64Array(read.getMappedRange());
          if (r >= 2) samples.push(Number(t[1] - t[0]) / 1e6 / 20);
          read.unmap();
        }
        samples.sort((a, b) => a - b);
        blockMs[label] = Math.round(samples[Math.floor(samples.length / 2)] * 10000) / 10000;
      } finally {
        engine.destroy();
        qs.destroy();
        resolve.destroy();
        read.destroy();
      }
    }
  return { cases, rows, blockMs };
}
