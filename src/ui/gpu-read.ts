// What a page can read about its graphics card. The renderer name stays on this computer.
import type { GpuReport } from "../shared/gpu-catalog";

/**
 * WebGPU's adapter info (Chrome usually leaves `description` empty for privacy), then WebGL's
 * WEBGL_debug_renderer_info, which names the card in ANGLE's form. The WebGL context is released at once.
 */
export async function readGpu(): Promise<GpuReport> {
  const report: GpuReport = {};
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    if (adapter) {
      const info =
        (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info ??
        (await (adapter as GPUAdapter & { requestAdapterInfo?: () => Promise<GPUAdapterInfo> }).requestAdapterInfo?.());
      report.webgpu = {
        description: info?.description,
        device: info?.device,
        vendor: info?.vendor,
        architecture: info?.architecture,
        fallback: (info as (GPUAdapterInfo & { isFallbackAdapter?: boolean }) | undefined)?.isFallbackAdapter,
      };
    }
  } catch {
    /* No WebGPU: WebGL may still name the card. */
  }
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null;
    if (gl) {
      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      if (typeof renderer === "string") report.webgl = renderer;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    /* WebGL unavailable or blocked. */
  }
  return report;
}
