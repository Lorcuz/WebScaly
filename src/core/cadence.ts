/**
 * Temporal cadence of decoded frames, as evidence for the content hint (src/core/content-hint.ts).
 *
 * Drawn animation is mostly drawn "on twos" or "on threes": each drawing is held for two or three frames, so between
 * real steps the decoded frames are near-identical. Camera footage changes every frame (motion, grain, a drifting
 * camera). Over about a second of consecutive decoded frames, the change of each frame from the one before is
 * measured on a 96 × 54 grid of block-mean luma (src/core/shaders/cadence.wgsl) and the burst is labelled:
 *  - "held": steps clearly above the burst's own baseline, each followed by a held frame, recurring every 2–4 frames,
 *    at most RATE a second, with held frames making up a good share of the burst (drawings on twos, threes or fours);
 *  - "continuous": every frame changes (camera motion, but also animation drawn on ones, pans and 3D);
 *  - "static": nothing moves (a still shot, a slide, a paused picture) — no evidence either way;
 *  - "unclear": anything else.
 * The baseline is the burst's own low quantile, so a held drawing over a pan or animated grain (every frame changes a
 * little, the drawing a lot every other frame) still reads as held, while camera footage, whose change varies smoothly
 * from frame to frame, does not.
 *
 * Calibrated 2026-12-21 on the release workbench clips (1080p sources; footage filmed from a space station, a nature
 * film, a live-action short film; a painted cartoon and two episodes of an outlined drawn series, mostly tweened on
 * ones), replayed through the real renderer at both working sizes with a burst every second: the three camera clips
 * gave no held burst in about 1,040, the painted cartoon 10–11 in 365, the drawn series 27–40 in about 620 each (their
 * other steps are on ones or under camera moves). Tuned for precision: a held burst is strong evidence of drawings, its
 * absence proves nothing. One step looser (ISOLATED 0.66, or SEP 2) gave the camera clips their first held bursts.
 */
export type Cadence = "held" | "continuous" | "static" | "unclear";
/** Block grid of the measure (src/core/shaders/cadence.wgsl). */
export const CADENCE_GRID = [96, 54] as const;
/** Rows of the grid the measure reads: subtitles below (their letters change in place) are left out. */
const ROWS = Math.floor(CADENCE_GRID[1] * 0.8);
export const CADENCE = {
  /** A burst whose 90th-percentile change is below this (8-bit levels) shows no motion. */
  STATIC: 2,
  /** The burst's baseline: this quantile of its frame changes (held frames, or the pan or grain under them). */
  BASE: 0.3,
  /** A step changes at least SEP × the baseline, the baseline + STEP and ABS levels. */
  SEP: 2.5,
  STEP: 5,
  ABS: 6,
  /** A held frame changes at most NEAR × the baseline + 1 level. */
  NEAR: 1.4,
  /** Share of the steps followed by a held frame (drawings on ones are not held). */
  ISOLATED: 0.75,
  /** Steps a second at most: drawings on twos at 24–25 fps are 12–12.5; a 15 fps camera in a 30 fps stream is not. */
  RATE: 13.5,
  /** Held frames' share of the burst at least. */
  HELD: 0.35,
  /** Steps in the burst at least. */
  MIN_STEPS: 3,
  /** Share of the intervals between steps that are 2–4 frames long. */
  REGULAR: 0.5,
  /** Median change from which a burst counts as continuous motion. */
  CONTINUOUS: 5,
  /** A frame whose blocks changed by at least CUT_LEVEL in this share of the grid is a cut: the burst restarts after it. */
  CUT: 0.5,
  CUT_LEVEL: 24,
} as const;
/**
 * Media time a burst covers (seconds), and its frame limits. With the warm-up a burst ends within a second, so one starts
 * at every content-hint sample (once a second until the hint decides, then every three seconds).
 */
export const BURST_SECONDS = 0.8;
const MIN_FRAMES = 12,
  MAX_FRAMES = 90,
  /** Frames skipped after a start, a seek, a gap or a cut before changes are recorded. */
  WARMUP = 2;
const BINS = 1024,
  BIN = 4; // a quarter of a level per bin, up to 256 levels
let histogram: Uint32Array | undefined;
/**
 * How much a frame changed from the one before: the 99th percentile of the blocks' luma change (8-bit levels), and the
 * share of blocks that changed by at least CADENCE.CUT_LEVEL (a cut changes most of them).
 */
export function frameChange(previous: ArrayLike<number>, current: ArrayLike<number>): { change: number; wide: number } {
  const n = ROWS * CADENCE_GRID[0],
    h = (histogram ??= new Uint32Array(BINS));
  h.fill(0);
  let wide = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(current[i] - previous[i]);
    if (d >= CADENCE.CUT_LEVEL) wide++;
    h[Math.min(BINS - 1, Math.floor(d * BIN))]++;
  }
  const rank = Math.floor(0.99 * n);
  let seen = 0,
    bin = 0;
  for (; bin < BINS; bin++) {
    seen += h[bin];
    if (seen > rank) break;
  }
  return { change: bin / BIN, wide: wide / n };
}
/** Labels one burst of frame changes (frameChange) covering `seconds` of media time. */
export function classifyCadence(changes: readonly number[], seconds: number): Cadence {
  const n = changes.length;
  if (n < MIN_FRAMES - 1 || !(seconds > 0)) return "unclear";
  const sorted = [...changes].sort((a, b) => a - b),
    at = (q: number) => sorted[Math.min(n - 1, Math.floor(q * n))];
  if (at(0.9) < CADENCE.STATIC) return "static";
  const base = at(CADENCE.BASE),
    stepAt = Math.max(base * CADENCE.SEP, base + CADENCE.STEP, CADENCE.ABS),
    heldAt = base * CADENCE.NEAR + 1;
  let steps = 0,
    held = 0,
    isolated = 0,
    last = -1,
    intervals = 0,
    regular = 0;
  for (let i = 0; i < n; i++) {
    const c = changes[i];
    if (c >= stepAt) {
      steps++;
      if (i + 1 >= n || changes[i + 1] <= heldAt) isolated++;
      if (last >= 0) {
        intervals++;
        if (i - last >= 2 && i - last <= 4) regular++;
      }
      last = i;
    } else if (c <= heldAt) held++;
  }
  if (
    steps >= CADENCE.MIN_STEPS &&
    held / n >= CADENCE.HELD &&
    isolated / steps >= CADENCE.ISOLATED &&
    steps / seconds <= CADENCE.RATE &&
    (!intervals || regular / intervals >= CADENCE.REGULAR)
  )
    return "held";
  if (at(0.5) >= CADENCE.CONTINUOUS) return "continuous";
  return "unclear";
}
/**
 * Collects one burst of consecutive decoded frames at a time (begin), and labels it when it covers BURST_SECONDS.
 * Any break in consecutive frames (a frame the renderer skipped, a jump in media time, a seek, an unread frame) starts
 * the burst over after a short warm-up, and so does a cut, so a burst never compares frames across a discontinuity.
 */
export class CadenceMeter {
  /** Whether a burst is being collected (the renderer reads each decoded frame's blocks only then). */
  active = false;
  private previous?: Float32Array;
  private lastTime = -1;
  private start = -1;
  private warm = 0;
  private changes: number[] = [];
  /** Starts a burst unless one is running. */
  begin() {
    if (this.active) return;
    this.active = true;
    this.restart();
  }
  /** Stops collecting (a seek, a new source, a rebuilt pipeline). */
  abort() {
    this.active = false;
    this.restart();
  }
  /** A decoded frame was not measured (skipped while the GPU was busy, or its blocks were not read). */
  gap() {
    if (this.active) this.restart();
  }
  private restart() {
    this.previous = undefined;
    this.lastTime = -1;
    this.start = -1;
    this.warm = WARMUP;
    this.changes = [];
  }
  /**
   * One decoded frame's block luma (CADENCE_GRID, row-major) at its media time; `fps` is the source's frame rate.
   * Returns the burst's label once it is complete, else undefined.
   */
  frame(mediaTime: number, blocks: Float32Array, fps: number): Cadence | undefined {
    if (!this.active) return undefined;
    const interval = fps > 0 ? 1 / fps : 0;
    // Not the next frame: backwards (a loop, a seek) or more than half a frame late (a frame went unmeasured).
    if (this.lastTime >= 0 && (mediaTime <= this.lastTime || (interval && mediaTime - this.lastTime > 1.5 * interval))) this.restart();
    this.lastTime = mediaTime;
    const previous = this.previous;
    this.previous = blocks;
    if (!previous || this.warm > 0) {
      if (previous) this.warm--;
      this.start = mediaTime;
      return undefined;
    }
    const { change, wide } = frameChange(previous, blocks);
    return this.step(mediaTime, change, wide, interval);
  }
  /** One measured change (frameChange) of the running burst, after the continuity checks in frame(). */
  step(mediaTime: number, change: number, wide: number, interval: number): Cadence | undefined {
    if (wide >= CADENCE.CUT) {
      // A cut: measure the new shot from here.
      this.changes = [];
      this.start = mediaTime;
      return undefined;
    }
    this.changes.push(change);
    const seconds = mediaTime - this.start;
    if ((seconds >= BURST_SECONDS - interval / 2 && this.changes.length >= MIN_FRAMES - 1) || this.changes.length >= MAX_FRAMES) {
      const label = classifyCadence(this.changes, seconds);
      this.active = false;
      this.restart();
      return label;
    }
    return undefined;
  }
}
