import { forgetPipelines } from "./pipeline-cache";

export interface DeviceContext {
  device: GPUDevice;
  adapter: GPUAdapter;
}
let pending: Promise<DeviceContext> | undefined;
// Renderers hold the shared device while they use it. When the last one lets go, the device (and the
// GPU memory behind it) is released after a grace period, so a page whose video is gone does not keep it
// for its whole lifetime, while quick engine switches or SPA navigations still reuse it.
const RELEASE_AFTER_MS = 15_000;
let holders = 0,
  releaseTimer: ReturnType<typeof setTimeout> | undefined;
/** Marks the shared device as in use; call the returned function exactly once when done. */
export function holdDevice(): () => void {
  holders++;
  clearTimeout(releaseTimer);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (--holders > 0) return;
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      if (holders > 0 || !pending) return;
      const current = pending;
      pending = undefined;
      void current.then(({ device }) => {
        // Compiled pipelines go with the device (they are never valid on a later one).
        forgetPipelines(device);
        device.destroy();
      }, () => {});
    }, RELEASE_AFTER_MS);
  };
}
export function gpuDevice(): Promise<DeviceContext> {
  if (pending) return pending;
  const request: Promise<DeviceContext> = (async () => {
    if (!navigator.gpu)
      throw Object.assign(
        new Error("WebGPU is unavailable. Enable browser hardware acceleration and use Chrome 121 or newer."),
        { key: "error_webgpu_unavailable" },
      );
    // Chrome ignores powerPreference on Windows; let the browser select a supported adapter.
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter)
      throw Object.assign(
        new Error("No compatible WebGPU adapter. Native playback remains available."),
        { key: "error_no_adapter" },
      );
    // timestamp-query feeds the GPU-time readout. shader-f16 is requested whenever the adapter has it so that
    // half-precision shaders can be added for lighter tiers; no shader uses it yet (the 16-0-4-1 network and
    // every other pass compute in f32), so nothing changes on screen. texture-formats-tier1 allows writing
    // r16float storage textures, which FSRCNNX's luma surface uses when present.
    const features: GPUFeatureName[] = ["timestamp-query", "shader-f16", "texture-formats-tier1"].filter((f) =>
      adapter.features.has(f as GPUFeatureName),
    ) as GPUFeatureName[];
    const device = await adapter.requestDevice({
      requiredFeatures: features,
      requiredLimits: {
        maxStorageTexturesPerShaderStage: Math.min(
          8,
          adapter.limits.maxStorageTexturesPerShaderStage,
        ),
        maxSampledTexturesPerShaderStage: Math.min(
          16,
          adapter.limits.maxSampledTexturesPerShaderStage,
        ),
      },
    });
    // Only forget this device; a newer one may already be cached after a release.
    void device.lost.then(() => {
      forgetPipelines(device);
      if (pending === request) pending = undefined;
    });
    return { device, adapter };
  })();
  pending = request;
  return request.catch((e) => {
    if (pending === request) pending = undefined;
    throw e;
  });
}
export async function checkedShader(
  device: GPUDevice,
  code: string,
  label: string,
): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ code, label });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === "error");
  if (errors.length)
    throw new Error(
      `${label}: ${errors.map((m) => `${m.lineNum}: ${m.message}`).join("; ")}`,
    );
  return module;
}
export function texture(
  device: GPUDevice,
  width: number,
  height: number,
  label: string,
  format: GPUTextureFormat = "rgba8unorm",
): GPUTexture {
  return device.createTexture({
    label,
    size: [width, height],
    format,
    usage:
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.STORAGE_BINDING |
      GPUTextureUsage.COPY_SRC |
      GPUTextureUsage.COPY_DST |
      GPUTextureUsage.RENDER_ATTACHMENT,
  });
}
