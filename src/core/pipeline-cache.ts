/**
 * Compiled pipelines shared by every renderer on one GPUDevice: the Anime4K stages, the FSRCNNX passes and
 * the capture, prefilter, scale and presentation pipelines.
 *
 * Anime4K adds or drops its 2× stage whenever the display crosses the working size (entering or leaving
 * fullscreen, resizing the player), and a renderer restart (new source resolution, return from a background
 * tab or a long pause, engine switch) rebuilds every stage. A pipeline depends only on its shader (and, for
 * presentation, the canvas format), never on texture sizes, so it is compiled once per device and reused.
 * Bind groups and textures are never cached: they hold GPU memory and belong to the renderer that created
 * them.
 *
 * The cache lives as long as the device: it is dropped when the device is lost, when it is destroyed after
 * the idle grace period (src/core/device.ts), and whenever an error scope around stage creation fails, so a
 * pipeline that may be invalid is never reused.
 */
export interface CompiledStage<P extends GPUComputePipeline | GPURenderPipeline> {
  layout: GPUBindGroupLayout;
  pipeline: P;
}
// Keys name the pipeline kind ("conv2d:…", "overlay:…", "fsrcnnx:…", "core:…"), so one key always holds
// the same kind.
const caches = new WeakMap<GPUDevice, Map<string, unknown>>();
// Asynchronous compilations in flight, so two renderers starting together compile a pipeline once.
const pending = new WeakMap<GPUDevice, Map<string, Promise<unknown>>>();
function cacheOf(device: GPUDevice) {
  let cache = caches.get(device);
  if (!cache) {
    caches.set(device, (cache = new Map()));
    // A lost device cannot run its pipelines again; the next device starts with an empty cache.
    void device.lost?.then(() => forgetPipelines(device), () => {});
  }
  return cache;
}

/** The compiled pipeline for `key` on this device, built by `build` the first time it is needed. */
export function cachedStage<P extends GPUComputePipeline | GPURenderPipeline>(
  device: GPUDevice,
  key: string,
  build: () => CompiledStage<P>,
): CompiledStage<P> {
  const cache = cacheOf(device);
  let entry = cache.get(key) as CompiledStage<P> | undefined;
  if (!entry) cache.set(key, (entry = build()));
  return entry;
}
/**
 * The pipeline for `key` on this device, compiled the first time it is needed: `module` compiles and checks
 * the shader (inside its own validation scope), then `create` starts the asynchronous pipeline creation. A cached pipeline skips both.
 * Creation runs inside validation and out-of-memory error scopes, and the pipeline is stored only once both
 * scopes and the compilation itself have succeeded; a failure stores nothing, so the next attempt compiles
 * again. A pipeline that finishes after its device's cache was dropped (device lost or released meanwhile)
 * is returned to its caller but not stored.
 */
export function cachedPipeline<P extends GPUComputePipeline | GPURenderPipeline>(
  device: GPUDevice,
  key: string,
  module: () => Promise<GPUShaderModule>,
  create: (module: GPUShaderModule) => Promise<P>,
): Promise<P> {
  const cache = cacheOf(device);
  const hit = cache.get(key) as P | undefined;
  if (hit) return Promise.resolve(hit);
  let inFlight = pending.get(device);
  if (!inFlight) pending.set(device, (inFlight = new Map()));
  const running = inFlight.get(key) as Promise<P> | undefined;
  if (running) return running;
  const flight = inFlight;
  const build = (async () => {
    // The shader module is created synchronously when `module` is called, so it is captured by its own
    // scopes: a shader error never reaches the device's uncaptured-error handler (which stops sibling renderers).
    device.pushErrorScope("validation");
    let compiled: Promise<GPUShaderModule>, compileError: Promise<GPUError | null>;
    try {
      compiled = module();
    } finally {
      compileError = device.popErrorScope();
    }
    const [shader, shaderError] = await Promise.all([compiled, compileError]);
    if (shaderError) throw new Error(`${key}: ${shaderError.message}`);
    // Push, create and pop in one task, so concurrent work on the shared device is not captured.
    device.pushErrorScope("out-of-memory");
    device.pushErrorScope("validation");
    let made: Promise<P>, validation: Promise<GPUError | null>, memory: Promise<GPUError | null>;
    try {
      made = create(shader);
    } finally {
      validation = device.popErrorScope();
      memory = device.popErrorScope();
    }
    const [pipeline, v, m] = await Promise.all([made, validation, memory]);
    const error = v ?? m;
    if (error) throw new Error(`${key}: ${error.message}`);
    if (caches.get(device) === cache) cache.set(key, pipeline);
    return pipeline;
  })().finally(() => {
    if (flight.get(key) === build) flight.delete(key);
  });
  flight.set(key, build);
  return build;
}
/** Drops every cached pipeline of this device (device released or lost, or a stage failed to build). */
export function forgetPipelines(device: GPUDevice) {
  caches.delete(device);
  pending.delete(device);
}
/** Number of cached pipelines on this device (diagnostics and tests). */
export function cachedPipelineCount(device: GPUDevice): number {
  return caches.get(device)?.size ?? 0;
}
