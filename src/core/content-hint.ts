import type { Algorithm } from "../shared/settings-core";

/** A frame that carries no evidence either way (empty, near-black or near-white: fades, credits). */
export const NO_EVIDENCE = null;
/** The colour table animationScore reuses (32768 entries, one per 15-bit colour) and its current stamp. */
let colorTable: Uint32Array | undefined,
  colorStamp = 0;
/**
 * Estimates whether a small RGBA frame looks like animation (large flat areas, crisp edges, a limited palette) or
 * camera footage (texture and grain everywhere). Returns a score in [0, 1], higher meaning more animation-like, or
 * NO_EVIDENCE. Only the colour channels are read.
 *
 * On its own this does not tell a film from a cartoon: at 96 × 54 a film's defocused backgrounds, haze, sand and sky
 * are as flat as cel fills and a graded film's palette is as small (a screen recording of a filmed movie scored
 * 0.52–0.98, median 0.81). `lineArt` supplies what does.
 */
export function animationScore(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride = width * 4,
): number | typeof NO_EVIDENCE {
  let flat = 0,
    edges = 0,
    samples = 0,
    colors = 0;
  // Distinct 15-bit colours, counted in a reused table stamped per call instead of a Set of up to ~5000
  // numbers per sample (the same count, no allocation).
  const seen = (colorTable ??= new Uint32Array(1 << 15)),
    stamp = ++colorStamp;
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
      const i = y * stride + x * 4,
        key = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3);
      if (seen[key] !== stamp) {
        seen[key] = stamp;
        colors++;
      }
    }
  if (!samples) return NO_EVIDENCE;
  // Near-black or near-white frames (fades, credits) carry no evidence either way.
  const mean = bright / samples;
  if (mean < 12 || mean > 245) return NO_EVIDENCE;
  const flatRatio = flat / samples,
    edgeRatio = edges / samples,
    palette = colors / samples;
  const score =
    0.55 * Math.min(1, flatRatio / 0.55) +
    0.2 * Math.min(1, edgeRatio / 0.06) +
    0.25 * (1 - Math.min(1, palette / 0.5));
  return Math.max(0, Math.min(1, score));
}
/** The thumbnail's alpha is the block's line-art share times this (src/core/shaders/hint.wgsl). */
export const LINE_SCALE = 10;
/** Rows below this share of the picture are left out of the line-art measure: subtitles' letters are thin lines too. */
const LINE_ROWS = 0.8;
/**
 * How much of the picture is line art, in percent of its pixels: dark lines at most 3 px wide between flat areas,
 * measured per thumbnail block on the working frame (the thumbnail's alpha, hint.wgsl), subtitle rows left out.
 * Measured 2026-12-11 on the working frames: a screen recording of a filmed movie (1487×619, 100 frames, one a second)
 * 0.001% at the median, 0.012% at the 90th percentile, 0.044% at most (grooves in metal, cables, hair); a screen
 * recording of drawn animation (the same size, 107 frames) 0.084% at the median, at least 0.06% in 61 frames, under 0.01%
 * in 20 (a pool, night scenes: up to six seconds in a row); the lab's drawn and compressed animation 0.04–0.48%.
 */
export function lineArt(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, stride = width * 4): number {
  const rows = Math.max(1, Math.floor(height * LINE_ROWS));
  let sum = 0;
  for (let y = 0; y < rows; y++) for (let x = 0; x < width; x++) sum += rgba[y * stride + x * 4 + 3];
  return (sum / (rows * width) / 255 / LINE_SCALE) * 100;
}
/** One thumbnail's evidence: the animation score and the line-art share (percent). */
export interface ContentEvidence {
  score: number;
  line: number;
}
export function contentEvidence(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride = width * 4,
): ContentEvidence | typeof NO_EVIDENCE {
  const score = animationScore(rgba, width, height, stride);
  return score === NO_EVIDENCE ? NO_EVIDENCE : { score, line: lineArt(rgba, width, height, stride) };
}
/**
 * Line-art share (percent) from which a frame counts as drawn, and below which it counts as having none. Between
 * them a frame counts for neither. DRAWN sits above everything the filmed movie showed (0.044%); NONE is what 90% of
 * its frames stayed under, and far below the lab's drawn frames.
 */
export const LINE_DRAWN = 0.06;
export const LINE_NONE = 0.01;
/**
 * Share of the samples with line art (LINE_DRAWN) that makes a stream animation however textured it looks. Drawn films
 * and donghua paint detailed backgrounds (stone, cracked ground, foliage) and mix in 3D, so their thumbnails are not
 * flat: a donghua recorded 2026-12-11 scored 0.59 at the median (the flat-and-crisp rule needs 0.7 on average) while 89%
 * of its samples showed line art, and from 123 of 133 starting seconds the hint never decided. Filmed video showed line
 * art in 2 of 387 samples (and 0 of 100 in an earlier recording).
 */
export const LINE_STRONG = 0.75;
/**
 * "live" also needs every sample in the history below this line-art share: a cartoon's night stretch (a drawn film's,
 * 2026-12-11) stayed under LINE_NONE in 75% of its samples for ten seconds, with a few faint outlines of 0.017–0.047%
 * between them, and started at 57–60 s the hint called it live. The filmed movies reached 0.03% in only 4 of 487
 * samples, which only delays their decision.
 */
export const LINE_SOME = 0.03;
/** Samples kept (one every few seconds) and the fewest that may decide. */
const HISTORY = 8,
  MIN_SAMPLES = 4;
/** Samples (about two minutes at one every three seconds) after which a drawn frame no longer keeps "live" away. */
const LINE_MEMORY = 40;
/** Samples without a drawn frame since the start before "live" may be decided (ten seconds while undecided). */
const LIVE_AFTER = 10;
/**
 * Smooths evidence over time and changes its answer only on strong, consistent evidence: enough samples and most of
 * them agreeing. Frames without evidence are skipped rather than diluting the history, and an answer is kept
 * (hysteresis) until the opposite case is just as clear, so an intro, credits or a dark scene do not make it flicker.
 *  - "animation": at least half the samples show line art (LINE_DRAWN; a film showed none) and they look flat and
 *    crisp on average (the score), or three quarters of them show line art whatever the score (LINE_STRONG).
 *  - "live": most samples show no line art at all (LINE_NONE), none in the history shows even a little (LINE_SOME),
 *    and none showed line art in the last LINE_MEMORY samples, or since the start for LIVE_AFTER samples, so a dark or outline-free stretch of a cartoon does not pass for film. "live"
 *    also switches off frame generation's behaviour for drawings (FrameGenerator.setLive), so it must be the certain
 *    side. Replayed from every starting second (2026-12-11), two recorded films were never "animation" and "live"
 *    within 9 s at the median; a drawn series, a drawn film and a donghua were never "live" and "animation" within 3 s
 *    at the median (at most 23 s, from inside a night or pool stretch).
 */
export class ContentHint {
  value: "animation" | "live" | "" = "";
  private history: ContentEvidence[] = [];
  /** Samples since the last one with line art, or since the start when none had any. */
  private sinceLines = 0;
  private seenLines = false;
  observe(sample: ContentEvidence | typeof NO_EVIDENCE) {
    if (sample === NO_EVIDENCE || !Number.isFinite(sample.score) || !Number.isFinite(sample.line)) return this.value;
    this.history.push(sample);
    if (this.history.length > HISTORY) this.history.shift();
    const drawn = sample.line >= LINE_DRAWN;
    this.sinceLines = drawn ? 0 : this.sinceLines + 1;
    if (drawn) this.seenLines = true;
    const n = this.history.length;
    if (n < MIN_SAMPLES) return this.value;
    const average = this.history.reduce((a, b) => a + b.score, 0) / n,
      agree = (test: (s: ContentEvidence) => boolean) => this.history.filter(test).length / n >= 0.75;
    const drawnShare = this.history.filter((s) => s.line >= LINE_DRAWN).length / n;
    if ((average > 0.7 && drawnShare >= 0.5) || drawnShare >= LINE_STRONG) this.value = "animation";
    else if (
      this.sinceLines >= (this.seenLines ? LINE_MEMORY : LIVE_AFTER) &&
      agree((s) => s.line < LINE_NONE) &&
      this.history.every((s) => s.line < LINE_SOME)
    )
      this.value = "live";
    return this.value;
  }
  /** Whether a decision has been made (until then it is sampled more often). */
  get decided() {
    return this.value !== "";
  }
  reset() {
    this.history = [];
    this.sinceLines = 0;
    this.seenLines = false;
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
