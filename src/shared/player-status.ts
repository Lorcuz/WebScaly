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
  output?: [number, number];
  backend?: string;
  /** Present when adaptive performance or battery saver reduced the load. */
  adaptive?: string;
  /** The same note as keys: each load reduction, the last one an adaptive step when adaptiveLast is set. */
  adaptiveSteps?: { key: Key; params?: Params }[];
  adaptiveLast?: boolean;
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
  renderers: Diagnostics[];
  embeds: { origin: string; approved: boolean }[];
  frames: { frameId: number; origin: string; videos: number; renderers?: number }[];
  paused?: boolean;
}
