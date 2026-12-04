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
}
export type UnavailableReason = "protected" | "cross-origin" | "graphics" | "error";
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
