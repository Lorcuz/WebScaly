import { checkedShader, gpuDevice, holdDevice } from "./device";
import { cachedPipeline, forgetPipelines } from "./pipeline-cache";
import { canvasColorSpace, screenIsP3, videoPrimaries, type CanvasColorSpace } from "./color-space";
import { Enhancement, HINT_SIZE } from "./enhancement";
import { GpuTimer } from "./gpu-timer";
import { FpsEstimator, outputSize, RateCounter } from "./timing";
import { PlayerOverlay, pictureBox } from "./overlay";
import type {
  Diagnostics,
  FrameGenStatus,
  RendererState,
  UnavailableReason,
} from "../shared/player-status";
import { expandPicture, lowerQuality, pictureOf, switchKey, type Algorithm, type EngineLevels, type Picture, type Quality, type Settings } from "../shared/settings-core";
import { FrameGenerator, HISTORY } from "./frame-gen";
import { effectiveMultiplier, estimateDisplayHz, FramePacer, RollingRate, Steady, type EffectiveMultiplier, type Slot } from "./frame-pacing";
import { english, msg, type Msg } from "../shared/i18n";
import { keyOf } from "../shared/keyed-error";
import { captureError, releaseSnapshot, snapshot } from "./source-frame";
import { WebGLSpatial } from "./webgl";
import { pixelCrop, type Crop } from "./crop";
import { Governor, plan, type Plan } from "./governor";
import type { Layout } from "./overlay";
import { ContentHint, contentEvidence, recommendEngine } from "./content-hint";
import { CadenceMeter } from "./cadence";
import captureCode from "./shaders/capture.wgsl?raw";

export interface RendererServices {
  crop?: Crop;
  /** Called when the renderer's state (not its per-frame numbers) changes. */
  onState?: (d: Diagnostics) => void;
  /** "preview": an extension-page demo with no captions or native controls. */
  layout?: Layout;
  /** Default quality level per engine (Setup), applied when the toolbar switches engine. */
  levels?: () => EngineLevels;
  /** Whether a slowdown may be announced on the video (the "Don't show again" preference). */
  prompt?: () => boolean;
}
/** Skipped frames during this long after an adjustment, a seek, play or a rebuild are not a slowdown (ms). */
const GRACE_MS = 2500;
const HINT_INTERVAL = 3000;
/** Until the content hint has decided, it is sampled this often (ms), so a film is recognised within seconds. */
const HINT_INTERVAL_UNDECIDED = 1000;
/** A cadence burst (src/core/cadence.ts, 0.8 s of consecutive decoded frames) starts this often (ms). */
const CADENCE_INTERVAL = 1000;
/** How long a lost WebGL context may take to come back before the renderer reports a graphics failure (ms). */
const WEBGL_RESTORE_MS = 4000;
/** A display resize is applied once the player has kept its size this long (ms). */
const RESIZE_SETTLE = 150;
/**
 * How long a frame that cannot be read leaves the last enhanced frame on screen. A decoder that fails to hand
 * over a frame now and then (a resolution switch, a hardware frame still in flight) would otherwise flash the
 * original picture on every failed frame: the enhanced picture trembled against the original, forever, as
 * each success reset the failure count.
 */
const FAILURE_GRACE_MS = 200;
/** A choice that supersedes a pipeline still being built waits this long, so a burst of clicks builds only the last. */
const SWITCH_SETTLE_MS = 60;
/** A WebGPU device that ran this long after its one retry earns another retry when it is lost again. */
const GPU_RETRY_RESET_MS = 60_000;
/**
 * Display-size reallocations whose error scopes have not reported yet, per device. Uncaptured errors are
 * device-wide: until the check reports, errors raised by frames on that device (the resizing renderer's next
 * frame, or another renderer's) belong to it, and its rejection rebuilds the resizing renderer.
 */
const pendingResizes = new WeakMap<GPUDevice, number>();
/** Settings whose change alters GPU cost or the user's quality target. */
const COST_KEYS = ["algorithm", "quality", "scale", "maxHeight", "frameGen", "frameGenQuality"] as const;
/** The decoded-frame callback's own data, for frame generation and presentation-timed rates. */
interface DecodedFrame {
  /** Time of the animation frame the callback ran in (ms, the same clock as requestAnimationFrame). */
  now: number;
  meta: VideoFrameCallbackMetadata;
}
const size = (w: number, h: number) => `${w}×${h}`;

/** Decoded frames are processed once; the native player retains audio and playback. */
export class VideoRenderer {
  /**
   * A tab that stays in the background this long gives its GPU pipeline back (surfaces, networks, and the
   * shared device once no renderer holds it); it is rebuilt when the tab is shown again. Short tab switches
   * keep everything. Tests may shorten it.
   */
  static hiddenReleaseMs = 60_000;
  /**
   * A video that stays paused this long (not seeking, no snapshot or loupe in use) gives back its working
   * surfaces and hides the canvas; compiled pipelines and the device stay, so play, a seek or a snapshot
   * rebuilds at once. Tests may shorten it.
   */
  static pausedReleaseMs = 30_000;
  /** A fixed display refresh rate (Hz) instead of the measured one. Tests only. */
  static fixedDisplayHz = 0;
  private hiddenTimer?: ReturnType<typeof setTimeout>;
  private pausedTimer?: ReturnType<typeof setTimeout>;
  private suspended = false;
  /** Set while released after a long pause; holds the device so its compiled pipelines stay warm. */
  private parked?: () => void;
  /** The video is shown in Picture-in-Picture: nothing is drawn on the page meanwhile. */
  private pip = false;
  private loupeState?: [number, number, number, number];
  private colorSpace: CanvasColorSpace = "srgb";
  readonly view: PlayerOverlay;
  readonly diagnostics: Diagnostics;
  private device?: GPUDevice;
  private context?: GPUCanvasContext;
  private enhancement?: Enhancement;
  private timer?: GpuTimer;
  private webgl?: WebGLSpatial;
  private pipeline?: GPUComputePipeline;
  private sampler?: GPUSampler;
  private region?: GPUBuffer;
  /** The capture pass's bind group layout and working-surface view, made once per pipeline and surface. */
  private captureLayout?: [GPUComputePipeline, GPUBindGroupLayout];
  private workView?: [GPUTexture, GPUTextureView];
  private plan?: Plan;
  private governor = new Governor();
  private hint = new ContentHint();
  private hintAt = 0;
  /** Bursts of consecutive decoded frames for the content hint's cadence evidence (src/core/cadence.ts). */
  private cadence = new CadenceMeter();
  /** Block readbacks are handled in the order the frames were drawn. */
  private cadenceQueue: Promise<void> = Promise.resolve();
  private cadenceAt = 0;
  private battery = false;
  private holding = false;
  private gpuRetried = false;
  private gpuRetriedAt = 0;
  /** Set by a failure that repeats on every attempt (cross-origin frames): no automatic retries until a new source or an explicit retry. */
  private terminal = false;
  private releaseDevice?: () => void;
  /** Listeners of the current WebGL canvas; replaced with every WebGL engine, aborted on stop. */
  private webglEvents?: AbortController;
  private webglRestore?: ReturnType<typeof setTimeout>;
  private statusAt = 0;
  /** Display resizes applied in place since construction (diagnostics and tests). */
  resizes = 0;
  private snapshotRequest?: (blob: Blob | null) => void;
  private epoch = 0;
  private active = false;
  private disposed = false;
  private busy = false;
  private redraw = false;
  private vfc = 0;
  private init?: Promise<void>;
  /** The plan the pipeline being built was started with (unset until the graphics device is ready). */
  private building?: Plan;
  private settling = false;
  private failures = 0;
  /** While frames cannot be read: hides the last enhanced frame once FAILURE_GRACE_MS has passed without one. */
  private failureTimer?: ReturnType<typeof setTimeout>;
  private width = 0;
  private height = 0;
  private lastTime = -1;
  private source = new FpsEstimator();
  private output = new RateCounter();
  /**
   * Frame generation (WebGPU only). Every decoded frame is taken into the generator's history from the video
   * frame callback (ingest). Until the pacer has measured the cadence, decoded frames are also drawn as they
   * arrive; then an animation-frame loop presents each output slot (a decoded frame or an interpolation
   * between two) on the native frame clock, a constant delay behind the video. The <video> element, its
   * audio, playbackRate and timeline are never touched.
   */
  private fg?: FrameGenerator;
  /** The generator being built or in use, by quality; `failed` stops retries until the next rebuild. */
  private fgBuild?: { quality: Quality; failed?: boolean };
  private pacer = new FramePacer(HISTORY);
  /** Frames shown per decoded frame, changed only when a new value persists (see Steady). */
  private gate = new Steady(1, 8);
  private decision: EffectiveMultiplier = { multiplier: 1, reason: "off" };
  /** Output comes from the animation-frame loop (otherwise decoded frames are drawn as they arrive). */
  private paced = false;
  private seq = -1;
  private pushedFrames = -1;
  private callbackFrames = -1;
  private raf = 0;
  private rafLast = 0;
  private rafIntervals: number[] = [];
  /** Animation frames since the display rate was last measured. */
  private hzAge = 0;
  private displayHz = 0;
  private lastSlot?: Slot;
  /** A redraw was asked for while paced: the loop presents the current slot again. */
  private repaint = false;
  /** Paced presents submitted and not finished (at most two; a slot that finds two is dropped). */
  private presenting = 0;
  private presents = 0;
  private presentTimer?: GpuTimer;
  private frameMs: number | null = null;
  private presentMs: number | null = null;
  /** Native frames presented per second and frames drawn per second, from presentation timestamps. */
  private originalRate = new RollingRate(1000);
  private outputRate = new RollingRate(1000);
  private abort = new AbortController();
  private resize: ResizeObserver;
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private runningMessage: Msg = msg("status_active");
  /** FSRCNNX's path in the running pipeline when the gate chose it (fsrcnnxPath's hysteresis); else undefined. */
  private fsrcPath?: FsrcnnxPath;
  constructor(
    readonly video: HTMLVideoElement,
    private settings: Settings,
    asset: (p: string) => string,
    private changed?: (settings: Settings, patch: Partial<Settings>) => void,
    private services?: RendererServices & { crop?: Crop },
  ) {
    this.diagnostics = {
      state: "idle",
      message: "Ready",
      messageKey: "status_ready",
      algorithm: settings.algorithm,
      quality: settings.quality,
      sourceFps: 0,
      outputFps: 0,
      gpuMs: null,
      dropped: 0,
      decoded: 0,
      resolution: "",
      backend: "",
      adaptive: "",
      hint: "",
    };
    this.view = new PlayerOverlay(
      video,
      settings,
      {
        toggle: () => {
          if (this.diagnostics.state === "unavailable") {
            this.terminal = false;
            void this.restart();
            return;
          }
          this.change({ enabled: !this.settings.enabled });
        },
        change: (patch, commit = true) => this.change(patch, commit),
        original: (on) => this.setOriginal(on),
        snapshot: () => void this.saveSnapshot(),
        loupe: (state) => this.setLoupe(state),
      },
      asset,
      services?.layout,
    );
    const options = { signal: this.abort.signal };
    for (const event of ["seeking", "emptied"])
      video.addEventListener(
        event,
        () => {
          this.reset();
          this.view.showCanvas(false);
        },
        options,
      );
    video.addEventListener(
      "emptied",
      () => {
        this.terminal = false;
        // A new source: its content and its load are measured again.
        this.hint.reset();
        this.diagnostics.hint = "";
        this.fsrcPath = undefined;
        this.fg?.setContent("");
        this.governor.reset();
        this.setSlowdown(false);
        this.recommendation();
        if (this.diagnostics.state === "skipped") this.diagnostics.state = "idle";
      },
      options,
    );
    // Adaptive streams change resolution mid-play; a skipped video may now qualify.
    video.addEventListener(
      "resize",
      () => {
        if (
          this.diagnostics.state === "skipped" &&
          this.settings.enabled &&
          !(this.settings.skipAbove && video.videoHeight > this.settings.skipAbove)
        )
          void this.start();
      },
      options,
    );
    for (const event of ["loadeddata", "seeked", "play", "loadedmetadata"])
      video.addEventListener(
        event,
        () => {
          if (!this.active) {
            if (
              this.settings.enabled &&
              this.diagnostics.state !== "skipped" &&
              !this.terminal
            )
              void this.start();
          } else if (
            video.videoWidth !== this.width ||
            video.videoHeight !== this.height
          )
            void this.restart();
          else {
            // The display may have changed while the source was empty (resizeOutput waits for a frame).
            this.resizeOutput();
            this.render(video.currentTime, false);
            // A seek on a paused video is inspection: the long-pause release waits again.
            this.armPark();
          }
        },
        options,
      );
    video.addEventListener("ratechange", () => this.reset(), options);
    // Starting, seeking and rate changes skip a few frames on their own; they are not a slowdown.
    for (const event of ["play", "seeked", "ratechange"])
      video.addEventListener(event, () => this.governor.settle(performance.now(), GRACE_MS), options);
    video.addEventListener(
      "pause",
      () => {
        // Interpolated output runs a little behind the video: the paused frame is drawn exactly.
        const paced = this.paced;
        this.haltFrameGen();
        this.output.reset();
        this.diagnostics.outputFps = 0;
        this.reportRates(performance.now());
        this.view.status(this.diagnostics);
        if (paced) this.render(this.video.currentTime, false);
        this.armPark();
      },
      options,
    );
    for (const event of ["play", "seeking", "emptied"])
      video.addEventListener(event, () => clearTimeout(this.pausedTimer), options);
    // Picture-in-Picture shows the native video in its own window, so drawing on the page would be wasted.
    video.addEventListener("enterpictureinpicture", () => this.setPip(true), options);
    video.addEventListener("leavepictureinpicture", () => this.setPip(false), options);
    // When the <video> element itself is fullscreen the canvas cannot be shown (the overlay hides it),
    // so frames are not processed; one frame is rendered again on exit.
    document.addEventListener(
      "fullscreenchange",
      () => {
        if (this.active && document.fullscreenElement !== video)
          this.render(video.currentTime, false);
      },
      options,
    );
    document.addEventListener(
      "visibilitychange",
      () => {
        this.reset();
        // The tab may come back on another display: its refresh rate is measured again.
        this.rafIntervals = [];
        this.displayHz = 0;
        this.governor.settle(performance.now(), GRACE_MS);
        clearTimeout(this.hiddenTimer);
        if (document.hidden) {
          this.hiddenTimer = setTimeout(() => this.suspend(), VideoRenderer.hiddenReleaseMs);
          return;
        }
        if (this.pip) {
          // Picture-in-Picture keeps its own release deadline while the tab is shown again.
          if (this.active) this.hiddenTimer = setTimeout(() => this.suspend(), VideoRenderer.hiddenReleaseMs);
          return;
        }
        if (this.suspended) {
          this.suspended = false;
          void this.start();
        } else if (this.active) this.render(video.currentTime, false);
      },
      options,
    );
    // A player resize (fullscreen, theatre mode, window) changes only the display size: the pipeline is
    // kept and only its display-size surface follows, once the size has settled.
    this.resize = new ResizeObserver(() => {
      if (this.settings.scale !== "auto") return;
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => this.resizeOutput(), RESIZE_SETTLE);
    });
    this.resize.observe(video);
  }
  private textureLimit() {
    return (
      this.device?.limits.maxTextureDimension2D ??
      Number(this.webgl?.gl.getParameter(this.webgl.gl.MAX_TEXTURE_SIZE) ?? 4096)
    );
  }
  private outputFor(
    settings: Settings,
    limit = this.textureLimit(),
    width = this.video.videoWidth,
    height = this.video.videoHeight,
  ) {
    const r = pixelCrop(width, height, this.services?.crop);
    // The height the picture is drawn at, not the player's: a 2.39:1 film in a 16:9 player (fullscreen) is drawn 800
    // device pixels tall on a 1080-pixel screen, between bars, and was rendered for 1080 (2592×1080 for 1920×800).
    const drawn = pictureBox(
      this.video.clientWidth,
      this.video.clientHeight,
      r.width,
      r.height,
      getComputedStyle(this.video).objectFit || "contain",
    ).height;
    return outputSize(r.width, r.height, drawn * devicePixelRatio, settings, limit);
  }
  private computePlan() {
    return plan(this.settings, this.battery);
  }
  private change(request: Partial<Settings>, commit = true) {
    // An engine or quality chosen on the toolbar brings its own detail settings, as in the popup.
    const patch = expandPicture(this.settings, request, this.services?.levels?.());
    const next = { ...this.settings, ...patch };
    if (commit) this.changed?.(next, patch);
    void this.configure(next);
  }
  async start() {
    if (this.disposed || !this.settings.enabled) return;
    if (this.suspended && (document.hidden || this.pip)) return;
    // A lost WebGL context is being waited for: its restore (or timeout) decides, not a media event.
    if (this.webglRestore !== undefined) return;
    this.suspended = false;
    if (this.init) return this.init;
    const generation = ++this.epoch;
    this.building = undefined;
    const run: Promise<void> = this.initialize(generation)
      .catch((e) => {
        if (generation === this.epoch && !this.disposed) this.fail(e);
      })
      .finally(() => {
        // A newer start replaced this one (stop() then start()): it clears its own promise.
        if (this.init && this.init !== run) return;
        this.init = undefined;
        // The rebuilt pipeline now holds the device itself (or failed); the hold that kept it warm can go.
        this.unpark();
      });
    this.init = run;
    return run;
  }
  private async initialize(generation: number) {
    this.setState("loading", msg("status_preparing"));
    if (this.video.mediaKeys)
      throw keyedError("error_protected", "Protected media cannot be enhanced.");
    if (this.video.readyState < 2 || !this.video.videoWidth) {
      this.setState("waiting", msg("status_waiting_frame"));
      return;
    }
    const skip = this.settings.skipAbove;
    if (skip && this.video.videoHeight > skip) {
      this.diagnostics.resolution = size(
        this.video.videoWidth,
        this.video.videoHeight,
      );
      this.setState("skipped", msg("status_skipped_sharp", { height: this.video.videoHeight }));
      return;
    }
    this.view.resetCanvas();
    let gpu;
    try {
      gpu = await gpuDevice();
    } catch {
      if (generation === this.epoch && !this.disposed) this.webglOrGraphicsError();
      return;
    }
    if (generation !== this.epoch || this.disposed) return;
    // One size for everything built below. The video may change resolution during the awaits that follow;
    // render() then sees the mismatch on its first frame and rebuilds for the new size.
    const vw = this.video.videoWidth,
      vh = this.video.videoHeight;
    if (!vw || !vh) {
      this.setState("waiting", msg("status_waiting_frame"));
      return;
    }
    const device = gpu.device,
      current = this.computePlan(),
      settings = current.settings,
      region = pixelCrop(vw, vh, this.services?.crop),
      neural = settings.algorithm !== "spatial";
    this.building = current;
    const [ow, oh] = this.outputFor(
      settings,
      device.limits.maxTextureDimension2D,
      vw,
      vh,
    );
    const limit = device.limits.maxTextureDimension2D,
      path = fsrcnnxPath(region, settings, current.workScale, limit, [ow, oh], this.fsrcPath);
    const [w, h] = workingSize(region, settings, current.workScale, limit, [ow, oh], this.fsrcPath);
    const context = this.view.canvas.getContext("webgpu");
    if (!context) {
      this.view.resetCanvas();
      this.webglOrGraphicsError();
      return;
    }
    const format = navigator.gpu.getPreferredCanvasFormat();
    let engine = new Enhancement(device, w, h, [ow, oh], settings),
      buffer: GPUBuffer | undefined,
      committed = false,
      fallback = false;
    try {
      try {
        // FSRCNNX builds its network only on the path the gate chose (fsrcnnxPath), whatever the output size.
        await engine.initialize(format, ow > w || oh > h, path ? path === "network" : ow > w || oh > h);
      } catch (e) {
        engine.destroy();
        if (!neural) throw e;
        fallback = true;
        engine = new Enhancement(device, w, h, [ow, oh], {
          ...settings,
          algorithm: "spatial",
        });
        await engine.initialize(format, ow > w || oh > h);
      }
      if (generation !== this.epoch || this.disposed) return;
      const pipeline = await cachedPipeline(
        device,
        "core:capture",
        () => checkedShader(device, captureCode, "Decoded frame import"),
        (module) =>
          device.createComputePipelineAsync({ label: "Decoded frame import", layout: "auto", compute: { module, entryPoint: "main" } }),
      );
      if (generation !== this.epoch || this.disposed) return;
      buffer = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(
        buffer,
        0,
        new Float32Array([
          region.x / vw,
          region.y / vh,
          region.width / vw,
          region.height / vh,
        ]),
      );
      this.view.canvas.width = ow;
      this.view.canvas.height = oh;
      const colorSpace = canvasColorSpace(screenIsP3(), videoPrimaries(this.video));
      context.configure({ device, format, alphaMode: "opaque", colorSpace });
      this.colorSpace = colorSpace;
      this.device = device;
      this.releaseDevice = holdDevice();
      this.context = context;
      this.enhancement = engine;
      this.region = buffer;
      this.pipeline = pipeline;
      this.plan = current;
      this.sampler = device.createSampler({
        magFilter: "linear",
        minFilter: "linear",
      });
      this.timer = new GpuTimer(device, (ms) => {
        this.frameMs = ms;
        if (!this.disposed) this.updateGpuMs();
      });
      this.presentTimer = new GpuTimer(device, (ms) => {
        this.presentMs = ms;
        if (!this.disposed) this.updateGpuMs();
      });
      this.diagnostics.backend = "WebGPU";
      this.diagnostics.algorithm = fallback ? "spatial" : settings.algorithm;
      this.diagnostics.quality = settings.quality;
      // What was built, not what was asked for: a fallback to Spatial Detail has no FSRCNNX path.
      this.diagnostics.fsrcnnx = engine.fsrcnnx;
      this.fsrcPath = !fallback && gated(settings, [ow, oh]) ? path : undefined;
      this.diagnostics.source = [region.width, region.height];
      this.diagnostics.work = [w, h];
      this.diagnostics.output = [ow, oh];
      this.diagnostics.colorSpace = colorSpace;
      this.diagnostics.resolution = `${size(region.width, region.height)} → ${size(ow, oh)}`;
      this.note(current);
      if (this.loupeState) engine.loupe(...this.loupeState);
      this.runningMessage = fallback
        ? msg("status_neural_fallback")
        : msg("status_engine_active", { engine: settings.algorithm });
      committed = true;
      this.activate(vw, vh);
      this.applyLatest(current);
      const reference = new WeakRef(this);
      void device.lost.then((info) => {
        const r = reference.deref();
        if (r?.device !== device || !r.active) return;
        r.stop();
        r.view.resetCanvas();
        // A driver reset usually recovers; retry WebGPU once before the WebGL fallback.
        if (info.reason !== "destroyed" && (!r.gpuRetried || performance.now() - r.gpuRetriedAt > GPU_RETRY_RESET_MS)) {
          r.gpuRetried = true;
          r.gpuRetriedAt = performance.now();
          void r.start();
          return;
        }
        try {
          r.initializeWebGL();
        } catch (e) {
          r.fail(e, "graphics");
        }
      });
      device.addEventListener("uncapturederror", this.onGpuError, {
        signal: this.abort.signal,
      });
    } finally {
      if (!committed) {
        engine.destroy();
        buffer?.destroy();
        // A setup that failed (not one superseded by a newer start) may have left an invalid pipeline behind.
        if (generation === this.epoch && !this.disposed) forgetPipelines(device);
      }
    }
  }
  /** WebGPU could not be used: fall back to WebGL, or report that no graphics API is available. */
  private webglOrGraphicsError() {
    try {
      this.initializeWebGL();
    } catch (e) {
      this.fail(e, "graphics");
    }
  }
  private initializeWebGL() {
    const current = this.computePlan();
    const engine = new WebGLSpatial(
      this.view.canvas,
      current.settings,
      this.services?.crop,
    );
    try {
      const limit = Number(engine.gl.getParameter(engine.gl.MAX_TEXTURE_SIZE));
      if (this.video.videoWidth > limit || this.video.videoHeight > limit)
        throw keyedError("error_texture_limit", "Video exceeds this device’s texture limits.");
      const r = pixelCrop(
          this.video.videoWidth,
          this.video.videoHeight,
          this.services?.crop,
        ),
        [w, h] = this.outputFor(current.settings, limit);
      this.view.canvas.width = w;
      this.view.canvas.height = h;
      this.webgl = engine;
      this.plan = current;
      this.diagnostics.backend = engine.backend;
      this.diagnostics.algorithm = "spatial";
      this.diagnostics.quality = current.settings.quality;
      this.diagnostics.fsrcnnx = undefined;
      this.diagnostics.gpuMs = null;
      this.diagnostics.source = [r.width, r.height];
      this.diagnostics.work = [r.width, r.height];
      this.diagnostics.output = [w, h];
      this.diagnostics.colorSpace = "srgb";
      this.diagnostics.resolution = `${size(r.width, r.height)} → ${size(w, h)}`;
      this.note(current);
      if (this.loupeState) engine.loupe(...this.loupeState);
      // WebGL2 runs the cleanup pass (deblock, denoise, deband); WebGL1 has only the single pass.
      this.runningMessage = msg(engine.backend === "WebGL2" ? "status_webgl2_active" : "status_webgl_active", { backend: engine.backend });
      // A lost context (driver reset, GPU process restart, context limit) is recovered when the browser
      // restores it; until then the native video shows and nothing is drawn with dead objects.
      this.webglEvents?.abort();
      const events = (this.webglEvents = new AbortController()),
        canvas = this.view.canvas;
      canvas.addEventListener(
        "webglcontextlost",
        (e) => {
          e.preventDefault(); // allows webglcontextrestored
          if (engine === this.webgl) this.webglLost();
        },
        { signal: events.signal },
      );
      canvas.addEventListener(
        "webglcontextrestored",
        () => {
          if (engine === this.webgl) this.webglRestored();
        },
        { signal: events.signal },
      );
      this.activate(this.video.videoWidth, this.video.videoHeight);
    } catch (e) {
      engine.destroy();
      throw e;
    }
  }
  /** Releases the GPU pipeline of a tab that has stayed in the background (see hiddenReleaseMs). */
  private suspend() {
    if (!(document.hidden || this.pip) || this.disposed) return;
    // A paused video parked before the deadline gives back its device hold too; it stays parked (a play,
    // the loupe or a snapshot rebuilds it), only without keeping the device and its pipelines warm.
    if (!this.active && this.parked) {
      const release = this.parked;
      this.parked = () => {};
      release();
      return;
    }
    if (!this.active) return;
    this.stop();
    this.suspended = true;
    if (this.pip) this.setState("waiting", msg("status_pip"));
    else this.setState("waiting", msg("status_background"));
  }
  /** Starts (or restarts) the long-pause release timer when the video is paused and drawn. */
  private armPark() {
    clearTimeout(this.pausedTimer);
    if (!this.active || this.disposed || !this.video.paused) return;
    this.pausedTimer = setTimeout(() => this.park(), VideoRenderer.pausedReleaseMs);
  }
  /**
   * Releases the working surfaces of a video that has stayed paused (see pausedReleaseMs). A second hold
   * keeps the shared device, and with it the compiled pipelines, alive until the next start. Not while the
   * user inspects the frame (seeking, a snapshot, the loupe): those re-arm the timer instead.
   */
  private park() {
    if (!this.active || this.disposed || !this.video.paused) return;
    if (this.video.seeking || this.snapshotRequest || (this.loupeState?.[3] ?? 0) > 1) {
      this.armPark();
      return;
    }
    const hold = this.device ? holdDevice() : undefined;
    this.stop();
    this.parked = hold ?? (() => {});
    this.diagnostics.parked = true;
    this.setState("waiting", msg("status_paused_released"));
  }
  private unpark() {
    const release = this.parked;
    this.parked = undefined;
    this.diagnostics.parked = undefined;
    release?.();
  }
  /** Picture-in-Picture: stop drawing on the page; resume (or rebuild) when the video comes back. */
  private setPip(on: boolean) {
    if (this.pip === on) return;
    this.pip = on;
    this.diagnostics.pip = on || undefined;
    clearTimeout(this.hiddenTimer);
    if (on) {
      // Nothing is drawn on the page in Picture-in-Picture, so a waiting snapshot cannot be taken.
      this.snapshotRequest?.(null);
      this.snapshotRequest = undefined;
      if (!this.active) return;
      this.reset();
      this.view.showCanvas(false);
      this.setState("waiting", msg("status_pip"));
      // A long Picture-in-Picture session gives its pipeline back, as a background tab does.
      this.hiddenTimer = setTimeout(() => this.suspend(), VideoRenderer.hiddenReleaseMs);
      return;
    }
    if (this.suspended) {
      this.suspended = false;
      void this.start();
    } else if (this.active) {
      this.setState("active", this.runningMessage);
      this.render(this.video.currentTime, false, true);
    } else if (this.parked) void this.start();
  }
  /**
   * The inspection loupe from the overlay: centre (0–1), radius and zoom (≤ 1 = off). Only uniforms change.
   * Using it counts as activity: a released paused frame is rebuilt and the pause timer starts again.
   */
  setLoupe(state: [number, number, number, number] | undefined) {
    this.loupeState = state && state[3] > 1 ? state : undefined;
    const [x, y, r, zoom] = this.loupeState ?? [0, 0, 0, 0];
    this.enhancement?.loupe(x, y, r, zoom);
    this.webgl?.loupe(x, y, r, zoom);
    if (this.parked && this.loupeState) void this.start();
    else if (this.active) {
      this.armPark();
      this.render(this.video.currentTime, false);
    }
  }
  private webglLost() {
    this.active = false;
    this.video.cancelVideoFrameCallback(this.vfc);
    this.busy = false;
    this.view.showCanvas(false);
    this.setState("waiting", msg("status_graphics_reset"));
    clearTimeout(this.webglRestore);
    const engine = this.webgl;
    this.webglRestore = setTimeout(() => {
      this.webglRestore = undefined;
      if (engine !== this.webgl) return;
      this.fail(
        keyedError(
          "error_graphics_lost",
          "Graphics were reset and did not come back. Native playback continues; turn enhancement off and on to retry.",
        ),
        "graphics",
      );
    }, WEBGL_RESTORE_MS);
  }
  private webglRestored() {
    clearTimeout(this.webglRestore);
    this.webglRestore = undefined;
    // Every object of the lost context is gone (deleting them on the restored context would only raise
    // INVALID_OPERATION); build them again on the restored context of the same canvas.
    this.webgl = undefined;
    try {
      this.initializeWebGL();
    } catch (e) {
      this.fail(e, "graphics");
    }
  }
  private activate(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.diagnostics.reason = undefined;
    this.active = true;
    this.failures = 0;
    this.governor.settle(performance.now(), GRACE_MS);
    // In Picture-in-Picture (entered before or while this renderer started) nothing is drawn, not even
    // the first frame; the state is reported below.
    const inPip = this.pip || document.pictureInPictureElement === this.video;
    this.pip = inPip;
    this.setState("active", this.runningMessage);
    // The backend may have changed (WebGL fallback or back to WebGPU): the suggestion follows it.
    this.recommendation();
    this.render(this.video.currentTime, false);
    this.requestFrame();
    // The player may have been resized while the pipeline was being built.
    this.resizeOutput();
    // Started while the tab is already in the background (e.g. global pause lifted from another tab):
    // the release timer starts now, as it would have on a visibility change.
    if (document.hidden) {
      clearTimeout(this.hiddenTimer);
      this.hiddenTimer = setTimeout(() => this.suspend(), VideoRenderer.hiddenReleaseMs);
    }
    if (inPip) {
      this.pip = false;
      this.setPip(true);
    }
    this.armPark();
  }
  /**
   * Follows a new display size without stopping: the canvas, the display-size surface and Anime4K's 2×
   * stage (when the display crosses the working size) change; compiled pipelines, working surfaces and
   * neural networks are kept. A new frame is drawn in the same task, so no blank canvas is shown.
   */
  private resizeOutput() {
    if (this.disposed || !this.active || !this.plan) return;
    // A new (or emptied) source is rebuilt by render(); only the display size is followed here.
    if (this.video.videoWidth !== this.width || this.video.videoHeight !== this.height) return;
    const [ow, oh] = this.outputFor(this.plan.settings),
      canvas = this.view.canvas;
    if (ow === canvas.width && oh === canvas.height) return;
    const engine = this.enhancement;
    // FSRCNNX runs its 2× network only while the display enlarges the source; crossing that size (a 1080p video going
    // fullscreen on a 1440p screen, or back) needs a new working size and pipeline.
    if (engine && this.device) {
      const region = pixelCrop(this.video.videoWidth, this.video.videoHeight, this.services?.crop);
      const limit = this.device.limits.maxTextureDimension2D,
        path = fsrcnnxPath(region, this.plan.settings, this.plan.workScale, limit, [ow, oh], this.fsrcPath);
      const [w, h] = workingSize(region, this.plan.settings, this.plan.workScale, limit, [ow, oh], this.fsrcPath);
      if ((path && engine.rebuildsFor(path)) || w !== engine.work.width || h !== engine.work.height) {
        void this.restart();
        return;
      }
    }
    if (engine) {
      let checked: Promise<void>;
      try {
        checked = engine.resize([ow, oh]);
      } catch {
        void this.restart();
        return;
      }
      const device = this.device!;
      pendingResizes.set(device, (pendingResizes.get(device) ?? 0) + 1);
      const settle = () => pendingResizes.set(device, Math.max(0, (pendingResizes.get(device) ?? 1) - 1));
      void checked.then(settle, () => {
        settle();
        // An allocation failed: rebuild through the normal path (with its fallbacks).
        if (engine === this.enhancement) void this.restart();
      });
    } else if (!this.webgl) return;
    canvas.width = ow;
    canvas.height = oh;
    const [sw, sh] = this.diagnostics.source ?? [0, 0];
    this.diagnostics.output = [ow, oh];
    this.diagnostics.resolution = `${size(sw, sh)} → ${size(ow, oh)}`;
    this.resizes++;
    // Fullscreen and theatre transitions skip frames while the page relays out.
    this.governor.settle(performance.now(), GRACE_MS);
    this.render(this.video.currentTime, false, true);
    this.view.status(this.diagnostics);
  }
  private requestFrame() {
    if (this.active)
      this.vfc = this.video.requestVideoFrameCallback((now, meta) => {
        this.requestFrame();
        // Native frames presented, from their presentation timestamps (a callback may stand for several).
        const count = this.callbackFrames < 0 ? 1 : meta.presentedFrames - this.callbackFrames;
        this.callbackFrames = meta.presentedFrames;
        if (count > 0) this.originalRate.add(meta.expectedDisplayTime, count);
        if (meta.mediaTime !== this.lastTime) this.render(meta.mediaTime, true, false, { now, meta });
      });
  }
  /**
   * `force` draws even while the previous frame is still on the GPU (after a resize cleared the canvas).
   * `arrival` is the decoded-frame callback's data (absent for redraws).
   */
  private render(mediaTime: number, decoded: boolean, force = false, arrival?: DecodedFrame) {
    if (
      !this.active ||
      document.hidden ||
      this.pip ||
      document.fullscreenElement === this.video ||
      this.video.seeking ||
      this.video.readyState < 2
    )
      return;
    if (
      this.width !== this.video.videoWidth ||
      this.height !== this.video.videoHeight
    ) {
      void this.restart();
      return;
    }
    // While the viewer holds "show original", the native video shows through
    // and no GPU work is spent.
    if (this.holding && !this.snapshotRequest) return;
    // Paced output shows a slot a little behind the video: a redraw (resize, settings, loupe, snapshot)
    // presents that slot again rather than jumping ahead to the newest decoded frame. A cleared canvas
    // (resize) is drawn again in this task, as is a waiting snapshot when the slot is a decoded frame;
    // otherwise the loop repeats the slot at its next animation frame.
    if (this.paced && !decoded) {
      const slot = this.lastSlot;
      if (slot && (force || (this.snapshotRequest && slot.k === 0))) this.present(slot, performance.now(), false);
      else this.repaint = true;
      return;
    }
    if (this.busy && !force) {
      if (decoded) {
        this.diagnostics.dropped++;
        // Skipped frames still describe the source rate (otherwise heavy drops halve "Source fps").
        this.source.observe(mediaTime);
        // A burst of consecutive frames cannot span an unmeasured one.
        this.cadence.gap();
      } else this.redraw = true;
      return;
    }
    this.redraw = false;
    // Whether frame generation takes this decoded frame in. While paced, the frame only goes into its history
    // (the loop presents it on time), and a waiting snapshot is left to the loop too.
    const generate = decoded && !!arrival && this.frameGenDecide(),
      pacedIngest = generate && this.paced;
    const epoch = this.epoch,
      settings = this.plan!.settings,
      capture = pacedIngest ? undefined : this.snapshotRequest,
      compare = settings.comparison && !capture;
    const ingest = generate && !capture,
      draw = !pacedIngest,
      seq = this.seq + 1;
    try {
      if (this.webgl) {
        // A lost context draws nothing; the lost event switches to the native video and waits.
        if (!this.webgl.render(this.video, mediaTime, compare, !capture)) return;
      } else {
        const device = this.device!,
          engine = this.enhancement!,
          frame = snapshot(this.video, mediaTime);
        let timing: ReturnType<GpuTimer["start"]>,
          submitted = false;
        try {
          if (capture && settings.comparison) engine.update(settings, false);
          // A saved snapshot is the plain enhanced frame: no loupe.
          if (capture && this.loupeState) engine.loupe(0, 0, 0, 0);
          const encoder = device.createCommandEncoder();
          timing =
            decoded && this.diagnostics.decoded % 10 === 0
              ? this.timer!.start(encoder)
              : undefined;
          // The external texture is valid for this task only, so the group is made per frame; its layout and the
          // working surface's view stay the same until the pipeline or the surface is replaced.
          if (this.captureLayout?.[0] !== this.pipeline) this.captureLayout = [this.pipeline!, this.pipeline!.getBindGroupLayout(0)];
          if (this.workView?.[0] !== engine.work) this.workView = [engine.work, engine.work.createView()];
          const layout = this.captureLayout![1],
            work = this.workView![1];
          const group = device.createBindGroup({
            layout,
            entries: [
              {
                binding: 0,
                resource: device.importExternalTexture({ source: frame, colorSpace: this.colorSpace }),
              },
              { binding: 1, resource: work },
              { binding: 2, resource: this.sampler! },
              { binding: 3, resource: { buffer: this.region! } },
            ],
          });
          const pass = encoder.beginComputePass();
          pass.setPipeline(this.pipeline!);
          pass.setBindGroup(0, group);
          pass.dispatchWorkgroups(
            Math.ceil(engine.work.width / 8),
            Math.ceil(engine.work.height / 8),
          );
          pass.end();
          engine.encodeClean(encoder);
          if (ingest) this.fg!.ingest(encoder, engine.prefiltered, engine.work, seq);
          // While paced the canvas is left alone: the loop presents this frame (or one beside it) on time.
          if (draw) engine.encodeOutput(encoder, this.context!.getCurrentTexture());
          this.timer!.end(encoder, timing);
          device.queue.submit([encoder.finish()]);
          submitted = true;
          this.timer!.read(timing);
          if (ingest) this.ingested(seq, arrival!);
          if (decoded && this.cadence.active) this.measureCadence(engine, mediaTime);
        } finally {
          // A failed encode must not keep a timer slot (three leaks freeze GPU time) or leave the split off.
          if (!submitted) this.timer?.cancel(timing);
          if (capture && settings.comparison) engine.update(settings);
          if (capture && this.loupeState) engine.loupe(...this.loupeState);
          releaseSnapshot(frame);
        }
        this.busy = true;
        void device.queue
          .onSubmittedWorkDone()
          .then(() => {
            if (epoch === this.epoch) {
              this.busy = false;
              if (this.redraw) this.render(this.video.currentTime, false);
            }
          })
          .catch((e) => {
            if (epoch === this.epoch) this.fail(e);
          });
      }
      if (capture) {
        // The canvas still holds this task's frame, so the PNG matches what was drawn.
        this.snapshotRequest = undefined;
        this.view.canvas.toBlob((blob) => capture(blob), "image/png");
      }
      this.lastTime = mediaTime;
      this.failures = 0;
      clearTimeout(this.failureTimer);
      this.failureTimer = undefined;
      const now = performance.now();
      if (decoded) {
        this.source.observe(mediaTime);
        if (draw) {
          this.output.add(now);
          if (arrival) this.outputRate.add(arrival.now);
        }
        this.diagnostics.decoded++;
        this.observeLoad(now);
        // A rebuild stopped this session meanwhile: its new canvas is not configured yet.
        if (epoch !== this.epoch) return;
        if (now - this.hintAt > (this.hint.decided ? HINT_INTERVAL : HINT_INTERVAL_UNDECIDED) && !this.video.paused)
          this.sampleHint(now);
        // A cadence burst about every second, whatever the hint's sampling pace (src/core/cadence.ts).
        if (!this.cadence.active && now - this.cadenceAt > CADENCE_INTERVAL && !this.video.paused) {
          this.cadenceAt = now;
          this.cadence.begin();
        }
      }
      this.diagnostics.sourceFps = this.source.fps;
      this.diagnostics.outputFps = this.video.paused
        ? 0
        : this.output.value(now);
      this.reportRates(now);
      this.view.showCanvas(!this.holding);
      // The page may have moved the video without a resize or a scroll: the overlay follows it now.
      this.view.track();
      if (
        this.diagnostics.state !== "active" ||
        this.diagnostics.messageKey !== this.runningMessage.key ||
        this.diagnostics.messageParams !== this.runningMessage.params
      )
        this.setState("active", this.runningMessage);
      else if (now - this.statusAt > 250) {
        // Numbers (fps, GPU time) refresh at 4 Hz instead of on every frame.
        this.statusAt = now;
        this.view.status(this.diagnostics);
      }
    } catch (e) {
      if (capture) {
        this.snapshotRequest = undefined;
        capture(null);
      }
      if (
        e instanceof DOMException &&
        ["InvalidStateError", "OperationError"].includes(e.name) &&
        ++this.failures < 8
      ) {
        // The last enhanced frame stays for a moment: the next frame usually reads. Only frames that keep
        // failing bring the original back (and eight in a row stop the renderer).
        if (!this.failureTimer) {
          const epoch = this.epoch;
          this.failureTimer = setTimeout(() => {
            this.failureTimer = undefined;
            if (epoch !== this.epoch || !this.active || !this.failures) return;
            this.view.showCanvas(false);
            this.setState("waiting", msg("status_waiting_accessible"));
          }, FAILURE_GRACE_MS);
        }
      } else this.fail(e);
    }
  }
  /**
   * Decides, for each decoded frame, how many frames to show per decoded frame, and whether frame
   * generation takes this frame in. Builds the generator and starts the display-rate loop on demand.
   */
  private frameGenDecide(): boolean {
    const s = this.plan!.settings;
    if (s.frameGen < 2 || !this.device || !this.enhancement) {
      if (this.fg || this.fgBuild) this.dropFrameGen();
      this.decision = { multiplier: 1, reason: "off" };
      return false;
    }
    if (this.fgBuild?.quality !== s.frameGenQuality) this.buildFrameGen(s.frameGenQuality);
    if (!this.loopWanted()) return false;
    this.startLoop();
    const rate = this.source.fps * (this.video.playbackRate || 1);
    this.decision = effectiveMultiplier(s.frameGen, rate, this.displayHz);
    // A different multiplier starts a new segment: frames are drawn directly until the pacer has measured.
    if (this.gate.propose(this.decision.multiplier)) this.disengage();
    return !!this.fg && this.gate.value > 1;
  }
  /** Builds the generator for a quality in the background; frames are drawn directly meanwhile. */
  private buildFrameGen(quality: Quality) {
    this.disengage();
    this.fg?.destroy();
    this.fg = undefined;
    const build: { quality: Quality; failed?: boolean } = { quality },
      engine = this.enhancement!;
    this.fgBuild = build;
    this.diagnostics.fgLoading = true;
    FrameGenerator.create(this.device!, engine.work.width, engine.work.height, quality).then(
      (g) => {
        if (build !== this.fgBuild || engine !== this.enhancement) g.destroy();
        else {
          this.fg = g;
          this.diagnostics.fgLoading = undefined;
          g.setContent(this.hint.frameGenContent);
        }
      },
      () => {
        // Enhancement continues without interpolation; reported as unavailable until the next rebuild.
        if (build !== this.fgBuild) return;
        build.failed = true;
        this.diagnostics.fgLoading = undefined;
      },
    );
  }
  private dropFrameGen() {
    this.haltFrameGen();
    this.fg?.destroy();
    this.fg = undefined;
    this.fgBuild = undefined;
    this.diagnostics.fgLoading = undefined;
  }
  /** After an ingest was submitted: the pacer learns the frame's timing, and pacing starts once measured. */
  private ingested(seq: number, frame: DecodedFrame) {
    const fg = this.fg!;
    this.seq = seq;
    fg.collect();
    const count = this.pushedFrames < 0 ? 1 : Math.max(1, frame.meta.presentedFrames - this.pushedFrames);
    this.pushedFrames = frame.meta.presentedFrames;
    this.pacer.push(seq, frame.meta.expectedDisplayTime, frame.now, count);
    if (this.displayHz) this.pacer.configure(this.gate.value, 1000 / this.displayHz);
    if (this.paced && !this.pacer.ready) {
      // The pacer started a new segment (a jump in the frame clock): draw directly until it has measured.
      this.disengage();
    } else if (!this.paced && this.pacer.ready && fg.hasPair(seq)) {
      // This frame was just drawn directly; paced output continues from it and never steps back.
      this.paced = true;
      this.pacer.hold(seq);
      this.governor.settle(performance.now(), GRACE_MS);
    }
  }
  /** Back to drawing decoded frames as they arrive; the generator's history starts again. */
  private disengage() {
    if (this.paced) this.governor.settle(performance.now(), GRACE_MS);
    this.paced = false;
    this.pacer.reset();
    this.fg?.reset();
    this.lastSlot = undefined;
    this.repaint = false;
    this.pushedFrames = -1;
  }
  /** Stops interpolation and its loop (pause, seek, rate change, hidden tab, Picture-in-Picture, stop). */
  private haltFrameGen() {
    this.disengage();
    this.gate.reset(1);
    this.presenting = 0;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.rafLast = 0;
    this.originalRate.reset();
    this.outputRate.reset();
    this.callbackFrames = -1;
  }
  /** The display-rate and presentation loop runs only while interpolation can be shown. */
  private loopWanted() {
    return (
      this.active &&
      !!this.device &&
      (this.plan?.settings.frameGen ?? 1) > 1 &&
      !document.hidden &&
      !this.pip &&
      !this.holding &&
      !this.video.paused &&
      !this.video.seeking &&
      document.fullscreenElement !== this.video
    );
  }
  private startLoop() {
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }
  private tick = (now: number) => {
    this.raf = 0;
    if (!this.loopWanted()) {
      const paced = this.paced;
      this.haltFrameGen();
      if (paced && this.active) this.render(this.video.currentTime, false);
      return;
    }
    this.raf = requestAnimationFrame(this.tick);
    if (this.rafLast) {
      this.rafIntervals.push(now - this.rafLast);
      if (this.rafIntervals.length > 30) this.rafIntervals.shift();
    }
    this.rafLast = now;
    // The rate is the median of the last 30 intervals and moves slowly: measured on every frame while the
    // window fills (after a start or a reset), then on every eighth (at 240 Hz, 30 times a second).
    if (VideoRenderer.fixedDisplayHz) this.displayHz = VideoRenderer.fixedDisplayHz;
    else if (this.rafIntervals.length < 30 || ++this.hzAge >= 8) {
      this.hzAge = 0;
      this.displayHz = estimateDisplayHz(this.rafIntervals);
    }
    if (!this.paced || !this.fg) return;
    const slot = this.pacer.due(now),
      again = !slot && this.repaint ? this.lastSlot : undefined;
    if (!slot && !again) return;
    if (slot && this.presenting >= 2) {
      // The graphics card is still on earlier output: this slot is dropped, never queued behind it.
      this.pacer.skip(slot);
      return;
    }
    this.present((slot ?? again)!, now, !!slot);
  };
  /**
   * Presents one output slot: decoded frame A itself (k = 0) or the interpolation at t = k / m. A waiting
   * snapshot is taken from the next decoded-frame slot, never from a synthetic one.
   */
  private present(slot: Slot, now: number, fresh: boolean) {
    const device = this.device!,
      engine = this.enhancement!,
      fg = this.fg!,
      epoch = this.epoch,
      settings = this.plan!.settings,
      capture = slot.k === 0 ? this.snapshotRequest : undefined;
    let timing: ReturnType<GpuTimer["start"]>,
      submitted = false;
    try {
      if (capture && settings.comparison) engine.update(settings, false);
      if (capture && this.loupeState) engine.loupe(0, 0, 0, 0);
      const encoder = device.createCommandEncoder();
      timing = this.presents % 10 === 0 ? this.presentTimer?.start(encoder) : undefined;
      // The nearer decoded frame's original goes to the comparison split, as the native video shows it.
      if (slot.b && fg.hasPair(slot.b.seq)) fg.synth(encoder, slot.b.seq, slot.k / slot.m, engine.prefiltered, engine.work);
      else fg.show(encoder, slot.a.seq, engine.prefiltered, engine.work);
      engine.encodeOutput(encoder, this.context!.getCurrentTexture());
      this.presentTimer?.end(encoder, timing);
      device.queue.submit([encoder.finish()]);
      submitted = true;
      this.presentTimer?.read(timing);
    } catch {
      // Drawn again through the decoded-frame path, which reports or recovers from the failure.
      this.haltFrameGen();
      this.render(this.video.currentTime, false);
      return;
    } finally {
      if (!submitted) this.presentTimer?.cancel(timing);
      if (capture && settings.comparison) engine.update(settings);
      if (capture && this.loupeState) engine.loupe(...this.loupeState);
    }
    this.presenting++;
    // A rejected wait releases its slot too: a stuck count would drop every later present.
    const done = () => {
      if (epoch === this.epoch) this.presenting = Math.max(0, this.presenting - 1);
    };
    void device.queue.onSubmittedWorkDone().then(done, done);
    this.lastSlot = slot;
    this.repaint = false;
    this.view.track();
    if (fresh) {
      this.pacer.shown(slot);
      this.presents++;
      this.output.add(performance.now());
      this.outputRate.add(now);
    }
    if (capture) {
      this.snapshotRequest = undefined;
      this.view.canvas.toBlob((blob) => capture(blob), "image/png");
    }
  }
  /** GPU time per shown frame: while interpolating, one present plus a share of the decoded frame's ingest. */
  private updateGpuMs() {
    this.diagnostics.gpuMs =
      this.paced && this.presentMs !== null ? this.presentMs + (this.frameMs ?? 0) / Math.max(1, this.gate.value) : this.frameMs;
  }
  /** Presentation-timed rates and the frame generation report (refreshed with the other numbers). */
  private reportRates(now: number) {
    const original = this.originalRate.value(now),
      output = this.video.paused ? 0 : this.outputRate.value(now);
    this.diagnostics.fps = { original, output };
    const s = this.plan?.settings ?? this.settings;
    if (s.frameGen < 2) {
      this.diagnostics.frameGen = undefined;
      return;
    }
    const failed = this.fgBuild?.failed,
      webgl = !!this.webgl,
      paused = this.video.paused || this.video.seeking || document.hidden || !!this.pip;
    const status: FrameGenStatus = {
      requested: s.frameGen,
      multiplier: this.paced ? this.gate.value : 1,
      quality: s.frameGenQuality,
      state: webgl || failed ? "unavailable" : this.paced ? "interpolating" : this.decision.multiplier > 1 && !paused ? "starting" : "bypassed",
      reason: webgl ? "webgl" : failed ? "error" : paused ? "paused" : this.decision.reason === "off" ? "measuring" : this.decision.reason,
      displayHz: this.displayHz,
      originalFps: original,
      outputFps: output,
      latencyMs: this.paced ? this.pacer.latency : 0,
      cuts: this.fg?.cuts ?? 0,
      missed: this.pacer.missed,
    };
    if (status.state === "starting" || (status.state === "interpolating" && status.reason !== "capped")) status.reason = undefined;
    this.diagnostics.frameGen = status;
  }
  /**
   * Watches for a sustained slowdown and reports it; nothing is changed behind the user's back. The popup
   * then offers "Lower quality" (and "Don't show again"); the video shows a short notice unless that was chosen.
   */
  private observeLoad(now: number) {
    if (!this.settings.adaptive) return;
    // While interpolating, the budget is per output frame: GPU time per shown frame against the output rate,
    // and output slots that could not be shown in time count as skipped frames.
    const m = this.paced ? this.gate.value : 1;
    const slow = this.governor.observe({
      now,
      decoded: this.paced ? this.presents : this.diagnostics.decoded,
      dropped: this.paced ? this.pacer.missed + this.diagnostics.dropped * m : this.diagnostics.dropped,
      gpuMs: this.diagnostics.gpuMs,
      fps: this.diagnostics.sourceFps * m,
      playing: !this.video.paused,
    });
    // At Fast and 360p there is nothing lighter to offer. Measured against what runs: battery saver may
    // already run Fast at 1080p. Interpolation is lightened first while it runs.
    if (!slow || !lowerQuality(this.plan?.settings ?? this.settings, this.paced)) return;
    this.setSlowdown(true);
    if (this.services?.prompt?.() !== false) this.view.toast(msg("toast_slowdown"));
  }
  private setSlowdown(on: boolean) {
    if (!!this.diagnostics.slowdown === on) return;
    this.diagnostics.slowdown = on;
    this.services?.onState?.(this.diagnostics);
  }
  /** The engine suggestion follows the content estimate, the engine in use and the graphics backend. */
  private recommendation() {
    // Measured against the engine that actually started (a failed Anime4K falls back to Spatial Detail);
    // nothing is suggested before an engine is running.
    const next = this.active
      ? recommendEngine(this.diagnostics.hint, this.diagnostics.algorithm as Algorithm, this.diagnostics.backend)
      : undefined;
    if (next === this.diagnostics.recommend) return;
    this.diagnostics.recommend = next;
    this.services?.onState?.(this.diagnostics);
  }
  /** Reads this decoded frame's block luma for the running cadence burst; a completed burst goes to the hint. */
  private measureCadence(engine: Enhancement, mediaTime: number) {
    const read = engine.blockLuma(),
      fps = this.source.fps,
      meter = this.cadence;
    this.cadenceQueue = this.cadenceQueue
      .then(() => read)
      .then((blocks) => {
        if (engine !== this.enhancement || !blocks) return meter.gap();
        const label = meter.frame(mediaTime, blocks, fps);
        if (!label) return;
        this.diagnostics.hint = this.hint.observeCadence(label);
        this.fg?.setContent(this.hint.frameGenContent);
        this.recommendation();
      })
      .catch(() => meter.gap());
  }
  private sampleHint(now: number) {
    this.hintAt = now;
    const engine = this.enhancement;
    if (!engine) return;
    void engine.thumbnail().then((thumb) => {
      if (!thumb || engine !== this.enhancement) return;
      this.diagnostics.hint = this.hint.observe(
        contentEvidence(thumb.data, HINT_SIZE[0], HINT_SIZE[1], thumb.stride),
      );
      // Filmed video: frame generation drops its behaviour for drawings (held drawings, showing A for a torn pair);
      // drawn animation: it applies it over detailed painted backgrounds too.
      this.fg?.setContent(this.hint.frameGenContent);
      this.recommendation();
    });
  }
  async configure(s: Settings) {
    const old = this.settings;
    this.settings = s;
    this.view.update(s);
    if (!s.enabled) {
      this.terminal = false;
      this.stop();
      this.unpark();
      this.setState("disabled", msg("status_disabled"));
      return;
    }
    // A settings change on a paused video is inspection, not idling.
    this.armPark();
    // A change of cost or target (quality, size, engine) is a fresh start for the slowdown check.
    if (COST_KEYS.some((k) => old[k] !== s[k]) || old.adaptive !== s.adaptive) {
      this.governor.reset();
      this.setSlowdown(false);
    }
    // Every adjustment (a slider being dragged included) starts a grace window: frames skipped while it
    // applies are not a slowdown.
    this.governor.settle(performance.now(), GRACE_MS);
    this.recommendation();
    if (this.terminal) return; // retried explicitly from the toolbar or by a new source
    if (old.skipAbove !== s.skipAbove) {
      await this.restart(true);
      return;
    }
    const next = this.computePlan();
    // The pipeline being built already suits these settings (the same choice echoed back from storage, a slider):
    // it takes them when it starts, instead of being built a second time.
    if (!this.active && this.init && (!this.building || !needsRebuild(this.building, next))) return this.init;
    if (!this.active || !this.plan || needsRebuild(this.plan, next, this.keepsWorkingSize(next))) {
      await this.restart(true);
      return;
    }
    // The interpolator is built from the next decoded frame on; say so until it is ready.
    if (next.settings.frameGen > 1 && this.device && !this.video.paused && this.fgBuild?.quality !== next.settings.frameGenQuality)
      this.diagnostics.fgLoading = true;
    this.diagnostics.applied = switchKey(s);
    this.plan = next;
    this.note(next);
    // Applied in place (a quality change on Spatial or FSRCNNX, battery saver): report what now runs.
    this.diagnostics.quality = next.settings.quality;
    this.enhancement?.update(next.settings);
    this.webgl?.update(next.settings);
    this.render(this.video.currentTime, false);
    this.armPark();
  }
  /** Settings changed while the pipeline was being built are applied to it in place. */
  private applyLatest(built: Plan) {
    const latest = this.computePlan();
    if (JSON.stringify(latest.settings) === JSON.stringify(built.settings)) return;
    this.plan = latest;
    this.note(latest);
    this.diagnostics.quality = latest.settings.quality;
    this.enhancement?.update(latest.settings);
    this.render(this.video.currentTime, false, true);
  }
  /** Whether the running pipeline already has the working size `next` would build (WebGL has no bound). */
  private keepsWorkingSize(next: Plan) {
    if (this.webgl) return true;
    const engine = this.enhancement;
    if (!engine || !this.device) return false;
    const region = pixelCrop(this.video.videoWidth, this.video.videoHeight, this.services?.crop);
    const limit = this.device.limits.maxTextureDimension2D,
      output = this.outputFor(next.settings, limit),
      path = fsrcnnxPath(region, next.settings, next.workScale, limit, output, this.fsrcPath);
    const [w, h] = workingSize(region, next.settings, next.workScale, limit, output, this.fsrcPath);
    return w === engine.work.width && h === engine.work.height && !(path && engine.rebuildsFor(path));
  }
  /** Battery saver from the content script; rebuilds only when the plan changes. */
  setBattery(on: boolean) {
    if (this.battery === on) return;
    this.battery = on;
    // What runs changes (battery saver lowers it), so the slowdown check starts again from there.
    this.governor.reset();
    this.setSlowdown(false);
    if (this.settings.enabled) void this.configure(this.settings);
  }
  setOriginal(on: boolean) {
    this.holding = on;
    // Holding the original hides the canvas; interpolation starts again from the next decoded frame.
    if (on) this.haltFrameGen();
    this.view.showCanvas(!on && this.active);
    if (on) return;
    // A paused video released while the original was held is rebuilt on release, as the loupe does.
    if (!this.active && this.parked) void this.start();
    else this.render(this.video.currentTime, false);
  }
  /** Resolves with a PNG of the current enhanced frame (comparison split excluded). */
  async snapshot(): Promise<Blob | null> {
    // A paused video whose surfaces were released is rebuilt first, then captured.
    if (this.pip) return null;
    if (!this.active && this.parked) await this.start();
    if (!this.active || this.pip) return null;
    this.snapshotRequest?.(null);
    return new Promise((resolve) => {
      this.snapshotRequest = resolve;
      if (this.busy) this.redraw = true;
      else this.render(this.video.currentTime, false);
    });
  }
  private async saveSnapshot() {
    const blob = await this.snapshot();
    if (!blob) {
      this.view.toast(msg("toast_snapshot_inactive"));
      return;
    }
    download(blob, location.hostname);
    this.view.toast(msg("toast_snapshot_saved"));
  }
  toast(message: Msg) {
    this.view.toast(message);
  }
  /** The battery-saver note, in English for reports and as keys for the interface. */
  private note(p: Plan) {
    this.diagnostics.picture = pictureOf(p.settings) as Picture;
    this.diagnostics.adaptive = p.note;
    this.diagnostics.adaptiveSteps = p.steps;
  }
  /**
   * Rebuilds the pipeline. A build still in flight is abandoned rather than waited for: it stops at its next step,
   * and what it compiled stays cached. `switching`: the user chose something else, so a loading indicator is due.
   */
  private async restart(switching = false) {
    const superseded = !!this.init || this.settling,
      running = this.active || superseded;
    this.stop();
    if (switching && running && this.settings.enabled) this.diagnostics.switching = true;
    if (superseded) {
      const epoch = this.epoch;
      this.settling = true;
      this.setState("loading", msg("status_preparing"));
      await new Promise((resolve) => setTimeout(resolve, SWITCH_SETTLE_MS));
      if (epoch !== this.epoch || this.disposed) return;
      this.settling = false;
    }
    if (!this.disposed) await this.start();
  }
  private reset() {
    this.source.reset();
    this.output.reset();
    this.lastTime = -1;
    this.diagnostics.sourceFps = 0;
    this.diagnostics.outputFps = 0;
    // Seeking, a new source, a rate change, a hidden tab, Picture-in-Picture or a stop: the next decoded
    // frame starts a new interpolation segment (no pair spans the gap), and no cadence burst spans it either.
    this.haltFrameGen();
    this.cadence.abort();
  }
  /** A state with a keyed message (English kept in `message` for reports), or raw text such as a driver error. */
  private setState(state: RendererState, status: Msg | string, keyed?: Msg) {
    const message = typeof status === "string" ? status : english(status.key, status.params);
    const key = typeof status === "string" ? keyed : status;
    const changed =
      this.diagnostics.state !== state || this.diagnostics.message !== message;
    this.diagnostics.state = state;
    this.diagnostics.message = message;
    if (state !== "loading") this.diagnostics.switching = undefined;
    if (state === "active") this.diagnostics.applied = switchKey(this.settings);
    this.diagnostics.messageKey = key?.key;
    this.diagnostics.messageParams = key?.params;
    this.view.status(this.diagnostics);
    if (changed) this.services?.onState?.(this.diagnostics);
  }
  private onGpuError = (e: GPUUncapturedErrorEvent) => {
    if (this.active && !(pendingResizes.get(e.target as GPUDevice) ?? 0)) this.fail(new Error(e.error.message));
  };
  private fail(e: unknown, reason?: UnavailableReason) {
    const crossOrigin = e instanceof DOMException && e.name === "SecurityError";
    if (crossOrigin) this.terminal = true;
    this.stop();
    this.diagnostics.reason =
      reason ??
      (this.video.mediaKeys ? "protected" : crossOrigin ? "cross-origin" : "error");
    // Known failures carry a key; raw driver errors keep their own text.
    this.setState("unavailable", captureError(e), crossOrigin ? msg("status_cross_origin") : keyOf(e));
  }
  stop() {
    this.active = false;
    this.epoch++;
    this.init = undefined;
    this.building = undefined;
    this.settling = false;
    this.diagnostics.fgLoading = undefined;
    clearTimeout(this.failureTimer);
    this.failureTimer = undefined;
    this.video.cancelVideoFrameCallback(this.vfc);
    this.busy = false;
    this.redraw = false;
    this.snapshotRequest?.(null);
    this.snapshotRequest = undefined;
    this.view.showCanvas(false);
    this.device?.removeEventListener("uncapturederror", this.onGpuError);
    this.enhancement?.destroy();
    this.enhancement = undefined;
    this.timer?.destroy();
    this.timer = undefined;
    this.presentTimer?.destroy();
    this.presentTimer = undefined;
    this.frameMs = this.presentMs = null;
    this.fg?.destroy();
    this.fg = undefined;
    this.fgBuild = undefined;
    this.webglEvents?.abort();
    this.webglEvents = undefined;
    clearTimeout(this.webglRestore);
    this.webglRestore = undefined;
    this.webgl?.destroy();
    this.webgl = undefined;
    this.region?.destroy();
    this.region = undefined;
    this.captureLayout = undefined;
    this.workView = undefined;
    this.context?.unconfigure();
    this.context = undefined;
    this.device = undefined;
    this.releaseDevice?.();
    this.releaseDevice = undefined;
    this.plan = undefined;
    this.reset();
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.hiddenTimer);
    clearTimeout(this.pausedTimer);
    this.stop();
    this.unpark();
    this.resize.disconnect();
    clearTimeout(this.resizeTimer);
    this.abort.abort();
    this.view.destroy();
  }
}
/** An Error with a translation key; no import, so it matches the pattern in device.ts and settings-core.ts. */
function keyedError(key: Msg["key"], message: string) {
  return Object.assign(new Error(message), { key });
}
/**
 * The working size for a source region: neural engines (their surfaces include a 2× output) and frame
 * generation (motion is estimated and frames are interpolated at this size) stay within 720p and 921,600
 * pixels; Spatial Detail alone goes up to the maximum height and 2,073,600 pixels.
 *
 * FSRCNNX without frame generation, when the output (`output`, the display size) does not enlarge the source by more
 * than FSRCNNX_GATE (fsrcnnxPath, `previous` for its hysteresis), works at the size Spatial Detail would (its bound
 * may reduce a large source) and skips its network (Enhancement.initialize, network false): the 2× network is for
 * enlarging. Before 2026-12-19 a
 * 1080p video on a 1080p screen was reduced to 1280×720, enlarged by
 * the network to 2560×1440 and reduced again to 1920×1080, which lost detail (PSNR 32.1 dB against the
 * uncompressed frame, against 37.6 dB at its own size) and cost ten times the GPU time.
 */
export function workingSize(
  region: { width: number; height: number },
  settings: Pick<Settings, "algorithm" | "maxHeight" | "frameGen">,
  workScale: number,
  maxTexture: number,
  output?: readonly [number, number],
  previous?: FsrcnnxPath,
): [number, number] {
  if (fsrcnnxPath(region, settings, workScale, maxTexture, output, previous) === "native")
    return boundSize(region, settings, workScale, maxTexture, false, false);
  const neural = settings.algorithm !== "spatial";
  return boundSize(region, settings, workScale, maxTexture, neural || settings.frameGen > 1, neural);
}
/**
 * How much the display must enlarge the video before FSRCNNX's 2× network runs, as display size ÷ the source picture
 * (the cropped source region in source pixels, times the work scale), on the more enlarged axis. Measured 2026-12-19
 * on film against the native path (which enlarges with EASU, as Spatial Detail does): at 1.07× (720p on a 1366×768
 * screen) the network (about 2.3 ms on the reference card) only tied the native path (0.15 ms); from 1.125× (720p on
 * 1440×810) it won. The gate sits at 1.10× from a fresh start; a running pipeline keeps its path until the enlargement
 * passes 1.12× or drops below 1.08×, so resizing a window around the gate never rebuilds back and forth, and 1.07× is
 * always native, 1.125× always the network.
 *
 * Until 2026-12-21 the enlargement was measured against Spatial Detail's bound instead of the source. For a source
 * above that bound's 2,073,600 pixels (a 2560×1080 ultrawide video, a 4K video) the bound is a reduction, so a video
 * shown at its own size measured 1.15× (ultrawide) or 2× (4K) and ran the network from 720p, which keeps fewer source
 * pixels than the native path (1478×623 against 2217×935 for the ultrawide video) and enlarges nothing the source
 * does not already have.
 */
export const FSRCNNX_GATE = { start: 1.1, enter: 1.12, leave: 1.08 } as const;
/** Whether FSRCNNX runs its 2× network or cleans and sharpens the picture at its own size (Enhancement.initialize). */
export type FsrcnnxPath = "network" | "native";
/**
 * FSRCNNX's path for this display size, or undefined for the other engines. `previous` is the path of the running
 * pipeline when the gate decided it (renderer), for the hysteresis in FSRCNNX_GATE. Frame generation works within
 * 720p, where the network always runs; so does a caller that gives no output size.
 */
export function fsrcnnxPath(
  region: { width: number; height: number },
  settings: Pick<Settings, "algorithm" | "maxHeight" | "frameGen">,
  workScale: number,
  maxTexture: number,
  output?: readonly [number, number],
  previous?: FsrcnnxPath,
): FsrcnnxPath | undefined {
  if (settings.algorithm !== "fsrcnnx") return undefined;
  if (!output || settings.frameGen > 1) return "network";
  // Against the source, not the size the native path works at: that size is a reduction for sources above Spatial
  // Detail's pixel bound, which is not an enlargement of the video (FSRCNNX_GATE).
  const enlargement = Math.max(output[0] / (region.width * workScale), output[1] / (region.height * workScale));
  if (previous === "network") return enlargement < FSRCNNX_GATE.leave ? "native" : "network";
  return enlargement <= (previous === "native" ? FSRCNNX_GATE.enter : FSRCNNX_GATE.start) ? "native" : "network";
}
/** Whether the gate decides FSRCNNX's path here (FSRCNNX without frame generation, with a display size). */
function gated(settings: Pick<Settings, "algorithm" | "frameGen">, output?: readonly [number, number]) {
  return settings.algorithm === "fsrcnnx" && settings.frameGen <= 1 && !!output;
}
function boundSize(
  region: { width: number; height: number },
  settings: Pick<Settings, "maxHeight">,
  workScale: number,
  maxTexture: number,
  bounded: boolean,
  neural: boolean,
): [number, number] {
  const cap = bounded ? Math.min(720, settings.maxHeight) : settings.maxHeight,
    limit = maxTexture / (neural ? 2 : 1);
  const ratio =
    Math.min(
      1,
      cap / region.height,
      limit / region.width,
      limit / region.height,
      Math.sqrt((bounded ? 921600 : 2073600) / (region.width * region.height)),
    ) * workScale;
  return [Math.max(1, Math.floor(region.width * ratio)), Math.max(1, Math.floor(region.height * ratio))];
}
/**
 * Whether a settings change needs a new pipeline. Turning frame generation on or off only matters when it
 * changes the working size (`sameSize` false): a neural engine, a source of 720p or less, or the WebGL
 * fallback keep their pipeline, so the picture does not blink back to the native video for a moment.
 */
export function needsRebuild(a: Plan, b: Plan, sameSize = false) {
  const x = a.settings,
    y = b.settings;
  return (
    x.algorithm !== y.algorithm ||
    x.scale !== y.scale ||
    x.maxHeight !== y.maxHeight ||
    a.workScale !== b.workScale ||
    // Frame generation bounds the working size (720p).
    ((x.frameGen > 1) !== (y.frameGen > 1) && !sameSize) ||
    // Anime4K picks different networks per quality; other engines only change a filter.
    (x.algorithm === "anime4k" && x.quality !== y.quality)
  );
}
export function download(blob: Blob, host: string) {
  const stamp = new Date()
    .toISOString()
    .replace(/[:T]/g, "-")
    .replace(/\..+$/, "");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `webscaly-${host.replace(/[^\w.-]/g, "") || "video"}-${stamp}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
