export type RendererState =
  | "idle"
  | "loading"
  | "waiting"
  | "active"
  | "disabled"
  | "paused"
  | "skipped"
  | "unavailable";
import type { Key, Params } from "./i18n";
import type { Algorithm, Picture } from "./settings-core";
export interface Diagnostics {
  state: RendererState;
  /** English status text (raw reports); interfaces show messageKey in their own language when present. */
  message: string;
  messageKey?: Key;
  messageParams?: Params;
  /** Engine actually running (may differ from the request after a fallback). */
  algorithm: string;
  /**
   * FSRCNNX only, as built: "network" while its 2× network runs, "native" while the display does not enlarge the
   * picture enough for the network to help (renderer.ts FSRCNNX_GATE) and it is cleaned and sharpened at its own size.
   */
  fsrcnnx?: "network" | "native";
  quality?: string;
  sourceFps: number;
  outputFps: number;
  gpuMs: number | null;
  dropped: number;
  decoded: number;
  resolution: string;
  source?: [number, number];
  /** Working (processing) resolution, between source and output. */
  work?: [number, number];
  output?: [number, number];
  /** Colour space of the canvas and imported frames ("srgb" or "display-p3"). */
  colorSpace?: string;
  backend?: string;
  /** Present when battery saver reduced the load. */
  adaptive?: string;
  /** The same note as keys. */
  adaptiveSteps?: { key: Key; params?: Params }[];
  /** A change of engine or size is being built (the choice was the user's, not a new source). */
  switching?: boolean;
  /** The frame interpolator for the chosen mode is still being built. */
  fgLoading?: boolean;
  /** switchKey() of the settings the running pipeline was last given. */
  applied?: string;
  /** Picture settings the renderer is using (after battery saver). */
  picture?: Picture;
  /**
   * Playback genuinely fell behind (sustained, with the graphics card busy). Nothing was changed: the popup
   * offers "Lower quality". Cleared when quality, size or engine change.
   */
  slowdown?: boolean;
  /** A better-suited engine for this video (WebGPU only), unless the user dismissed it for this video. */
  recommend?: Algorithm;
  /** Origin of the frame this player is in (added by the worker for the popup). */
  origin?: string;
  /** The video is in Picture-in-Picture: processing pauses until it returns to the page. */
  pip?: boolean;
  /** Paused for a while: working surfaces were released and come back on play, seek or snapshot. */
  parked?: boolean;
  /** Content-type estimate used for engine suggestions; never switches engines itself. */
  hint?: "animation" | "live" | "";
  controlsAvailable?: boolean;
  /**
   * Why the state is "unavailable": a protected (EME) video, frames the page does not allow WebScaly to read
   * (cross-origin media), no usable graphics API, or another error.
   */
  reason?: UnavailableReason;
  /**
   * Frame rates from presentation timestamps: native frames the video presented per second, and frames this
   * renderer drew per second (decoded and interpolated). Shown by the mini FPS counter.
   */
  fps?: { original: number; output: number };
  /** Frame generation, present while it is requested (Settings: 2×, 3× or 4×). */
  frameGen?: FrameGenStatus;
}
export type UnavailableReason = "protected" | "cross-origin" | "graphics" | "error";
/**
 * interpolating: synthetic frames are shown between decoded ones. starting: the cadence is being measured.
 * bypassed: decoded frames are shown as they are (see reason). unavailable: WebGL fallback or a setup failure.
 */
export type FrameGenState = "interpolating" | "starting" | "bypassed" | "unavailable";
/**
 * measuring: the display or video rate is not known yet. display: the display cannot show more frames (60 fps
 * on 60 Hz). source: the video is below 20 fps (the delay would hurt lip-sync). capped: a lower multiplier than
 * requested runs. paused: the video is paused, seeking or hidden. webgl: frame generation needs WebGPU.
 * error: its graphics setup failed (enhancement continues without it).
 */
export type FrameGenReason = "measuring" | "display" | "source" | "capped" | "paused" | "webgl" | "error";
export interface FrameGenStatus {
  /** Frames per decoded frame the settings ask for (2–4). */
  requested: number;
  /** Frames per decoded frame now shown (1 when bypassed). */
  multiplier: number;
  quality: string;
  state: FrameGenState;
  reason?: FrameGenReason;
  /** Measured display refresh rate (Hz), 0 until known. */
  displayHz: number;
  originalFps: number;
  outputFps: number;
  /** Display delay that interpolation adds (ms); the audio and media timeline are never changed. */
  latencyMs: number;
  /** Scene cuts seen (shown without interpolation). */
  cuts: number;
  /** Output slots dropped because they could not be shown in time. */
  missed: number;
}
export interface PlayerStatus {
  videos: number;
  hiddenVideos?: number;
  /** Visible videos that only look like previews (small, muted, in a link or a decorative loop): never enhanced. */
  previews?: number;
  renderers: Diagnostics[];
  embeds: { origin: string; approved: boolean }[];
  frames: { frameId: number; origin: string; videos: number; renderers?: number }[];
  paused?: boolean;
}
