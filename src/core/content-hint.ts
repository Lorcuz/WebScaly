import type { Algorithm } from "../shared/settings-core";

/** A frame that carries no evidence either way (empty, near-black or near-white: fades, credits). */
export const NO_EVIDENCE = null;
/**
 * Estimates whether a small RGBA frame looks like animation (large flat areas,
 * crisp edges, a limited palette) or camera footage (texture and grain everywhere).
 * Returns a score in [0, 1], higher meaning more animation-like, or NO_EVIDENCE.
 */
export function animationScore(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride = width * 4,
): number | typeof NO_EVIDENCE {
  let flat = 0,
    edges = 0,
    samples = 0;
  const colors = new Set<number>();
  const luma = (x: number, y: number) => {
    const i = y * stride + x * 4;
    return rgba[i] * 0.2126 + rgba[i + 1] * 0.7152 + rgba[i + 2] * 0.0722;
  };
  let bright = 0;
  for (let y = 0; y < height - 1; y++)
    for (let x = 0; x < width - 1; x++) {
      const c = luma(x, y),
        g = Math.abs(c - luma(x + 1, y)) + Math.abs(c - luma(x, y + 1));
      if (g < 3) flat++;
      else if (g > 48) edges++;
      bright += c;
      samples++;
      const i = y * stride + x * 4;
      colors.add(
        ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3),
      );
    }
  if (!samples) return NO_EVIDENCE;
  // Near-black or near-white frames (fades, credits) carry no evidence either way.
  const mean = bright / samples;
  if (mean < 12 || mean > 245) return NO_EVIDENCE;
  const flatRatio = flat / samples,
    edgeRatio = edges / samples,
    palette = colors.size / samples;
  const score =
    0.55 * Math.min(1, flatRatio / 0.55) +
    0.2 * Math.min(1, edgeRatio / 0.06) +
    0.25 * (1 - Math.min(1, palette / 0.5));
  return Math.max(0, Math.min(1, score));
}
/** Samples kept (one every few seconds) and the fewest that may decide. */
const HISTORY = 8,
  MIN_SAMPLES = 4;
/**
 * Smooths scores over time and changes its answer only on strong, consistent evidence: enough samples, a
 * clear average and most samples agreeing. Frames without evidence are skipped rather than diluting the
 * history, and an answer is kept (hysteresis) until the opposite case is just as clear, so an intro, credits
 * or a dark scene do not make it flicker.
 */
export class ContentHint {
  value: "animation" | "live" | "" = "";
  private history: number[] = [];
  observe(score: number | typeof NO_EVIDENCE) {
    if (score === NO_EVIDENCE || !Number.isFinite(score)) return this.value;
    this.history.push(score);
    if (this.history.length > HISTORY) this.history.shift();
    const n = this.history.length;
    if (n < MIN_SAMPLES) return this.value;
    const average = this.history.reduce((a, b) => a + b, 0) / n,
      agree = (test: (s: number) => boolean) => this.history.filter(test).length / n >= 0.75;
    if (average > 0.7 && agree((s) => s > 0.6)) this.value = "animation";
    else if (average < 0.4 && agree((s) => s < 0.5)) this.value = "live";
    return this.value;
  }
  reset() {
    this.history = [];
    this.value = "";
  }
}
/**
 * The engine to suggest for this content, or undefined when the engine in use already suits it. Anime4K and
 * FSRCNNX run on WebGPU only, so nothing is suggested on the WebGL fallback (it runs Spatial Detail).
 */
export function recommendEngine(
  hint: ContentHint["value"] | undefined,
  current: Algorithm,
  backend: string | undefined,
): Algorithm | undefined {
  if (backend !== "WebGPU") return undefined;
  if (hint === "animation" && current !== "anime4k") return "anime4k";
  if (hint === "live" && current === "anime4k") return "fsrcnnx";
  return undefined;
}
