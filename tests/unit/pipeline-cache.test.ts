import { afterEach, describe, expect, it, vi } from "vitest";
import { cachedPipeline, cachedPipelineCount, cachedStage, forgetPipelines } from "../../src/core/pipeline-cache";

/** A stand-in GPUDevice: only identity, `lost` and `destroy` matter to the cache and the device lifetime. */
function fakeDevice() {
  let lose!: (info: { reason: string }) => void;
  const lost = new Promise<{ reason: string }>((resolve) => (lose = resolve));
  return { device: { lost, destroy: vi.fn(() => lose({ reason: "destroyed" })) } as unknown as GPUDevice, lose };
}
const stage = () => ({ layout: {} as GPUBindGroupLayout, pipeline: {} as GPUComputePipeline });

describe("per-device pipeline cache", () => {
  it("compiles a stage once per device and never shares it between devices", () => {
    const a = fakeDevice().device,
      b = fakeDevice().device;
    const build = vi.fn(stage);
    const first = cachedStage(a, "conv2d:1:shader", build);
    expect(cachedStage(a, "conv2d:1:shader", build)).toBe(first);
    expect(build).toHaveBeenCalledTimes(1);
    expect(cachedStage(a, "conv2d:2:shader", build)).not.toBe(first);
    expect(cachedStage(b, "conv2d:1:shader", build)).not.toBe(first);
    expect(build).toHaveBeenCalledTimes(3);
    expect(cachedPipelineCount(a)).toBe(2);
    expect(cachedPipelineCount(b)).toBe(1);
  });
  it("drops a device's pipelines when asked (failed build) and when the device is lost", async () => {
    const { device, lose } = fakeDevice();
    const build = vi.fn(stage);
    cachedStage(device, "depthToSpace", build);
    forgetPipelines(device);
    expect(cachedPipelineCount(device)).toBe(0);
    cachedStage(device, "depthToSpace", build);
    expect(build).toHaveBeenCalledTimes(2);
    lose({ reason: "unknown" });
    await Promise.resolve();
    await Promise.resolve();
    expect(cachedPipelineCount(device)).toBe(0);
  });
});

describe("shared device lifetime", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    vi.unstubAllGlobals();
  });
  it("releases the cached pipelines with the device after the idle grace period", async () => {
    vi.useFakeTimers();
    const { device } = fakeDevice();
    const adapter = {
      features: new Set<string>(),
      limits: { maxStorageTexturesPerShaderStage: 8, maxSampledTexturesPerShaderStage: 16 },
      requestDevice: async () => device,
    };
    vi.stubGlobal("navigator", { gpu: { requestAdapter: async () => adapter } });
    const { gpuDevice, holdDevice } = await import("../../src/core/device");
    const cache = await import("../../src/core/pipeline-cache");
    expect((await gpuDevice()).device).toBe(device);
    const release = holdDevice();
    cache.cachedStage(device, "overlay:2:shader", stage);
    release();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(cache.cachedPipelineCount(device)).toBe(1);
    expect(device.destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(device.destroy).toHaveBeenCalledTimes(1);
    expect(cache.cachedPipelineCount(device)).toBe(0);
  });
});

describe("asynchronous pipelines (FSRCNNX passes, capture, prefilter, scale, presentation)", () => {
  /** A device whose error scopes report `errors` in pop order (validation first, then out-of-memory). */
  function scopedDevice(errors: (string | null)[] = []) {
    const { device, lose } = fakeDevice();
    let depth = 0;
    Object.assign(device, {
      pushErrorScope: vi.fn(() => depth++),
      popErrorScope: vi.fn(async () => {
        depth--;
        const message = errors.shift();
        return message ? ({ message } as GPUError) : null;
      }),
    });
    return { device, lose, depth: () => depth };
  }
  const shader = () => Promise.resolve({} as GPUShaderModule);
  it("compiles once, shares a compilation in flight and stores the pipeline only after both scopes pass", async () => {
    const { device, depth } = scopedDevice();
    const pipeline = {} as GPUComputePipeline;
    const create = vi.fn(async () => pipeline);
    const [a, b] = await Promise.all([
      cachedPipeline(device, "fsrcnnx:luma", shader, create),
      cachedPipeline(device, "fsrcnnx:luma", shader, create),
    ]);
    expect(a).toBe(pipeline);
    expect(b).toBe(pipeline);
    expect(create).toHaveBeenCalledTimes(1);
    expect(device.pushErrorScope).toHaveBeenCalledWith("out-of-memory");
    expect(device.pushErrorScope).toHaveBeenCalledWith("validation");
    expect(depth()).toBe(0);
    expect(cachedPipelineCount(device)).toBe(1);
    // A renderer restart (new source resolution, return from the background) reuses it without compiling.
    expect(await cachedPipeline(device, "fsrcnnx:luma", shader, create)).toBe(pipeline);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("stores nothing when a scope reports an error or creation fails, so the next start compiles again", async () => {
    // Scopes pop in order: the shader module's own scope, then the pipeline's validation and out-of-memory scopes.
    for (const [errors, creations] of [[["bad module"], 1], [[null, "bad pipeline"], 2], [[null, null, "out of memory"], 2]] as const) {
      const { device, depth } = scopedDevice([...errors]);
      const create = vi.fn(async () => ({}) as GPUComputePipeline);
      await expect(cachedPipeline(device, "core:scale", shader, create)).rejects.toThrow(/core:scale/);
      expect(depth()).toBe(0);
      expect(cachedPipelineCount(device)).toBe(0);
      await cachedPipeline(device, "core:scale", shader, create);
      expect(create).toHaveBeenCalledTimes(creations);
    }
    const { device } = scopedDevice();
    const failing = vi.fn(() => Promise.reject(new Error("creation failed")));
    await expect(cachedPipeline(device, "core:prefilter", shader, failing)).rejects.toThrow("creation failed");
    expect(cachedPipelineCount(device)).toBe(0);
  });
  it("creates the shader module inside its own validation scope, so a shader error never reaches the device", async () => {
    const { device } = scopedDevice();
    let depthAtModule = -1;
    const push = device.pushErrorScope as unknown as ReturnType<typeof vi.fn>;
    await cachedPipeline(device, "core:hint", () => ((depthAtModule = push.mock.calls.length), shader()), async () => ({}) as GPUComputePipeline);
    expect(depthAtModule).toBe(1);
    expect(push.mock.calls[0]).toEqual(["validation"]);
  });
  it("does not store a pipeline that finishes after its device was lost or released", async () => {
    const { device, lose } = scopedDevice();
    let finish!: (p: GPUComputePipeline) => void;
    const result = cachedPipeline(device, "fsrcnnx:pass:0", shader, () => new Promise<GPUComputePipeline>((r) => (finish = r)));
    await Promise.resolve();
    await Promise.resolve();
    lose({ reason: "destroyed" });
    await Promise.resolve();
    finish({} as GPUComputePipeline);
    await result;
    expect(cachedPipelineCount(device)).toBe(0);
  });
});
