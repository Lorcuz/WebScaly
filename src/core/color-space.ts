/**
 * Colour space for the WebGPU canvas and the imported video frames.
 *
 * Display P3 is used only when both the screen can show it (CSS `color-gamut: p3`) and the video itself
 * declares wide primaries (BT.2020 or SMPTE EG 432 / P3). Every other case, including the usual BT.709 web
 * video and every case Chrome cannot describe, stays sRGB, so the picture is identical to earlier versions.
 * The canvas and the frame import always use the same space: a P3 canvas fed sRGB values would oversaturate.
 * This changes the gamut only; it is not HDR output.
 */
export type CanvasColorSpace = "srgb" | "display-p3";
const WIDE_PRIMARIES = new Set(["bt2020", "smpte432"]);
export function canvasColorSpace(screenP3: boolean, primaries: string | null | undefined): CanvasColorSpace {
  return screenP3 && !!primaries && WIDE_PRIMARIES.has(primaries) ? "display-p3" : "srgb";
}
/** Whether this screen covers Display P3 (false where the media query is unavailable). */
export function screenIsP3(): boolean {
  try {
    return matchMedia("(color-gamut: p3)").matches;
  } catch {
    return false;
  }
}
/** The colour primaries the browser reports for the video's current frame, if it can describe them. */
export function videoPrimaries(video: HTMLVideoElement): string | null {
  if (typeof VideoFrame !== "function") return null;
  let frame: VideoFrame | undefined;
  try {
    frame = new VideoFrame(video);
    return frame.colorSpace?.primaries ?? null;
  } catch {
    return null;
  } finally {
    frame?.close();
  }
}
