// Timing for frame generation: display refresh, multiplier caps, measured rates, output pacing and the scene-cut
// rule. Pure functions and small classes (no DOM, no GPU), so every decision is unit-tested.
import type { FrameMultiplier } from "../shared/settings-core";

/** Refresh rates a measured rAF cadence snaps to (Chrome's Energy Saver throttles animation frames to 30). */
export const COMMON_RATES = [24, 30, 48, 50, 60, 72, 75, 85, 90, 100, 120, 144, 165, 170, 175, 180, 200, 240, 280, 300, 360];
/** A multiplier is allowed while source fps × multiplier stays within the display rate plus this tolerance. */
export const RATE_TOLERANCE = 0.05;
/**
 * Below this source rate frame generation is bypassed: the delay interpolation needs (most of one source frame)
 * would grow past what lip-sync tolerates (about 45 ms with the sound ahead).
 */
export const MIN_SOURCE_FPS = 20;
/**
 * Longest display delay allowed (ms). Lip-sync is noticed from about 45 ms of sound ahead of picture, so a
 * multiplier whose delay would exceed this is lowered (20 fps at 3× on 60 Hz becomes 2×).
 */
export const MAX_LATENCY_MS = 45;
/** Frames measured before a playback segment's timing is frozen (see FramePacer). */
export const WARM_FRAMES = 6;

export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b),
    mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The display refresh rate (Hz) from requestAnimationFrame intervals (ms): the median interval, snapped to a
 * common rate within 4 %, otherwise rounded. 0 until there are enough usable samples. Stalls (long tasks,
 * a hidden tab) are left out, so one janky frame does not halve the estimate.
 */
export function estimateDisplayHz(intervals: readonly number[]): number {
  const usable = intervals.filter((i) => i > 1.5 && i < 70);
  if (usable.length < 8) return 0;
  const hz = 1000 / median(usable);
  const near = COMMON_RATES.reduce((best, r) => (Math.abs(r - hz) < Math.abs(best - hz) ? r : best));
  return Math.abs(near - hz) / near <= 0.04 ? near : Math.round(hz);
}

export type BypassReason = "off" | "measuring" | "display" | "source";
export interface EffectiveMultiplier {
  /** Frames shown per source frame; 1 = frame generation bypassed. */
  multiplier: number;
  /** Why fewer frames than requested are generated (absent when the request is met). */
  reason?: BypassReason | "capped";
}
/**
 * The multiplier the display can actually show: the largest k ≤ requested with sourceFps·k ≤ displayHz
 * (+5 %). For example 24 fps on 60 Hz allows 2× (48 fps) but not 3× (72 fps); 60 fps on 60 Hz bypasses
 * synthesis entirely, while 60 fps on 144 Hz allows 2× and on 240 Hz 4×.
 */
export function effectiveMultiplier(requested: FrameMultiplier, sourceFps: number, displayHz: number): EffectiveMultiplier {
  if (requested < 2) return { multiplier: 1, reason: "off" };
  if (!(sourceFps > 0) || !(displayHz > 0)) return { multiplier: 1, reason: "measuring" };
  if (sourceFps < MIN_SOURCE_FPS) return { multiplier: 1, reason: "source" };
  let k = Math.min(requested, Math.floor((displayHz * (1 + RATE_TOLERANCE)) / sourceFps));
  if (k < 2) return { multiplier: 1, reason: "display" };
  while (k > 2 && frameLatency(1000 / sourceFps, k, 1000 / displayHz) > MAX_LATENCY_MS) k--;
  return k < requested ? { multiplier: k, reason: "capped" } : { multiplier: k };
}

/**
 * Display delay of interpolated output (ms): a synthetic frame between A and B needs B, which arrives about one
 * vsync before its own display time. Showing everything `interval·(1 − 1/m) + vsync` later than the native
 * frames lets slot k = 1 find B already decoded; slot 0 is A itself.
 */
export function frameLatency(interval: number, multiplier: number, vsync: number): number {
  return multiplier > 1 ? interval * (1 - 1 / multiplier) + vsync : 0;
}

/** Events per second over a sliding window of timestamps (ms), measured from the timestamps themselves. */
export class RollingRate {
  private stamps: number[] = [];
  private counts: number[] = [];
  constructor(private readonly windowMs = 1000) {}
  /** One timestamp standing for `count` events (a callback that reports several presented frames at once). */
  add(time: number, count = 1) {
    // Out-of-order stamps (clock reset) start a new measurement.
    if (this.stamps.length && time < this.stamps[this.stamps.length - 1]) this.reset();
    this.stamps.push(time);
    this.counts.push(count);
    this.trim(time);
  }
  private trim(now: number) {
    while (this.stamps.length && this.stamps[0] < now - this.windowMs) {
      this.stamps.shift();
      this.counts.shift();
    }
  }
  /** The rate at `now`: events after the first stamp in the window, over the span they cover. */
  value(now: number): number {
    this.trim(now);
    const n = this.stamps.length;
    if (n < 2) return 0;
    const span = this.stamps[n - 1] - this.stamps[0];
    if (span <= 0) return 0;
    let events = 0;
    for (let i = 1; i < n; i++) events += this.counts[i];
    return (events * 1000) / span;
  }
  reset() {
    this.stamps = [];
    this.counts = [];
  }
}

/** A decoded frame taken into the history: its ingest number (consecutive) and expected display time (ms). */
export interface PacedFrame {
  seq: number;
  display: number;
}
/** What to show now: frame `a` (k = 0) or the interpolation between `a` and `b` at t = k / m. */
export interface Slot {
  a: PacedFrame;
  b?: PacedFrame;
  k: number;
  m: number;
  /** Position in output slots since the segment started (for counting missed slots). */
  index: number;
}
interface Frozen {
  interval: number;
  offset: number;
  latency: number;
  multiplier: number;
  vsync: number;
}
/**
 * Paces interpolated output against the native frame clock, never against the media timeline (which stays
 * untouched). Each ingested frame brings its expected display time E and the callback time; the offset
 * E − callback is the delay from an animation frame to the screen. For an animation frame at `now`, the frame
 * reaches the screen at now + offset and shows the content of display time q = now + offset − latency:
 * frame A with E_A ≤ q and, k = ⌊m·(q − E_A)/(E_B − E_A)⌋ slots into the pair, the interpolation at t = k/m.
 * q is taken half a vsync later, which puts frame and slot boundaries between animation frames, so timestamp
 * jitter cannot show a slot twice and skip the next when the display rate is exactly m × the source rate.
 *
 * Interval, offset and latency are frozen once a playback segment has WARM_FRAMES measurements and change only
 * when the measured cadence moves by more than 10 % for several frames, so slot boundaries do not wander with
 * measurement noise. Positions never go back, so frames are never shown out of order.
 */
export class FramePacer {
  private frames: PacedFrame[] = [];
  private intervals: number[] = [];
  private offsets: number[] = [];
  private frozen?: Frozen;
  private drift = 0;
  private last?: { seq: number; index: number };
  /** The animation-frame grid: the time of the latest refresh and how many callbacks shaped it (see snap). */
  private grid?: number;
  private gridSamples = 0;
  /** @param capacity frames kept, as many as the GPU history ring holds. */
  constructor(private readonly capacity = 3) {}
  /** Slots that became due but were superseded before they could be shown. */
  missed = 0;
  /** Animation frames that needed B before it was decoded (held on the previous output). */
  late = 0;
  reset() {
    this.frames = [];
    this.intervals = [];
    this.offsets = [];
    this.frozen = undefined;
    this.drift = 0;
    this.last = undefined;
    this.grid = undefined;
  }
  /**
   * A decoded frame: `seq` its ingest number (one more than the previous ingested frame), `display` its
   * expected display time, `callback` the time its callback ran and `presented` how many native frames were
   * presented since the previous one (1 unless callbacks were missed).
   */
  push(seq: number, display: number, callback: number, presented = 1) {
    const prev = this.frames[this.frames.length - 1];
    if (prev && display <= prev.display) {
      // A clock jump (or a duplicate): start a new segment.
      this.reset();
    } else if (prev) {
      this.intervals.push((display - prev.display) / Math.max(1, presented));
      if (this.intervals.length > 15) this.intervals.shift();
    }
    this.offsets.push(Math.max(0, display - callback));
    if (this.offsets.length > 15) this.offsets.shift();
    this.frames.push({ seq, display });
    if (this.frames.length > this.capacity) this.frames.shift();
    this.track();
  }
  /** Measured source frame interval (ms), 0 while warming up. */
  get interval() {
    return this.frozen?.interval ?? 0;
  }
  get latency() {
    return this.frozen?.latency ?? 0;
  }
  get ready() {
    return !!this.frozen && this.frozen.multiplier > 1;
  }
  /** Source frame interval measured so far (ms), before or after freezing. */
  measuredInterval() {
    return this.intervals.length >= WARM_FRAMES - 1 ? median(this.intervals) : 0;
  }
  /** Sets the multiplier and the display vsync (ms) once they are known; recomputes the latency. */
  configure(multiplier: number, vsync: number) {
    const interval = this.frozen?.interval ?? this.measuredInterval();
    if (!interval) {
      this.frozen = undefined;
      return;
    }
    const offset = this.frozen?.offset ?? median(this.offsets);
    if (this.frozen && this.frozen.multiplier === multiplier && Math.abs(this.frozen.vsync - vsync) < 0.5) return;
    if (this.frozen?.vsync !== vsync) this.grid = undefined;
    this.frozen = { interval, offset, multiplier, vsync, latency: frameLatency(interval, multiplier, vsync) };
  }
  private track() {
    const f = this.frozen;
    if (!f) return;
    const measured = median(this.intervals.slice(-8));
    // Hysteresis: only a cadence that stays more than 10 % off for five frames is measured again.
    this.drift = Math.abs(measured - f.interval) > f.interval * 0.1 ? this.drift + 1 : 0;
    if (this.drift >= 5) {
      this.drift = 0;
      const interval = measured,
        offset = median(this.offsets);
      this.frozen = { ...f, interval, offset, latency: frameLatency(interval, f.multiplier, f.vsync) };
    }
  }
  /**
   * An animation-frame time moved onto the display's refresh grid. Slot boundaries sit between refreshes, but
   * at uneven cadences some sit only a third of a refresh from one (24 fps at 3× on 240 Hz: 3.33 refreshes per
   * slot), and at 240 Hz a third of a refresh is 1.4 ms, within ordinary callback jitter. A jittered timestamp
   * could then cross a boundary early or late and show a slot for 2 refreshes between two 4s. The grid follows
   * the callbacks with a phase loop: it averages the first callbacks, then moves by an eighth of each error, so
   * it also tracks a display that runs a little off its nominal rate (239.76 Hz for "240 Hz"). A callback in
   * the same refresh, a gap of more than 64 refreshes or a new display rate starts a new grid.
   */
  private snap(now: number, vsync: number): number {
    const g = this.grid;
    const n = g === undefined ? 0 : Math.round((now - g) / vsync);
    if (g === undefined || n < 1 || n > 64) {
      this.grid = now;
      this.gridSamples = 1;
      return now;
    }
    const predicted = g + n * vsync;
    this.gridSamples = Math.min(this.gridSamples + 1, 8);
    this.grid = predicted + (now - predicted) / this.gridSamples;
    return this.grid;
  }
  /** The slot due for an animation frame at `now`, or undefined when nothing new is due (hold). */
  due(now: number): Slot | undefined {
    const f = this.frozen;
    if (!f || f.multiplier < 2 || !this.frames.length) return undefined;
    // Sampled half a vsync late, so frame and slot boundaries fall between animation frames.
    const q = this.snap(now, f.vsync) + f.offset - f.latency + f.vsync / 2;
    let i = this.frames.length - 1;
    while (i > 0 && this.frames[i].display > q) i--;
    const a = this.frames[i],
      b = this.frames[i + 1],
      m = f.multiplier;
    const span = b ? b.display - a.display : f.interval;
    let k = Math.max(0, Math.min(m - 1, Math.floor((m * (q - a.display)) / span)));
    if (q < a.display) k = 0;
    if (k > 0 && !b) {
      // B is not decoded yet (a late frame): keep the current output rather than guess ahead.
      this.late++;
      return undefined;
    }
    const index = a.seq * m + k;
    if (this.last && index <= this.last.index) return undefined;
    return { a, b: k > 0 ? b : undefined, k, m, index };
  }
  /** Records the slot actually shown; slots skipped since the previous one count as missed. */
  shown(slot: Slot) {
    if (this.last && slot.index > this.last.index + 1) this.missed += slot.index - this.last.index - 1;
    this.last = { seq: slot.a.seq, index: slot.index };
  }
  /** A due slot that could not be presented in time: it is dropped (counted as missed), never shown late. */
  skip(slot: Slot) {
    this.shown(slot);
    this.missed++;
  }
  /**
   * The output already shows decoded frame `seq` itself (drawn directly before pacing took over): only
   * later slots become due, so the switch never steps back in time.
   */
  hold(seq: number) {
    this.last = { seq, index: seq * (this.frozen?.multiplier ?? 1) };
  }
}

/**
 * A value that changes only after the same new value has been proposed `frames` times in a row, so a
 * measurement near a boundary (30 fps on a 90 Hz display) does not switch the multiplier back and forth.
 */
export class Steady<T> {
  private next?: T;
  private count = 0;
  constructor(
    public value: T,
    private readonly frames = 8,
  ) {}
  /** Returns true when the value changed. */
  propose(v: T): boolean {
    if (v === this.value) {
      this.count = 0;
      return false;
    }
    this.count = v === this.next ? this.count + 1 : 1;
    this.next = v;
    if (this.count < this.frames) return false;
    this.value = v;
    this.count = 0;
    return true;
  }
  reset(v: T) {
    this.value = v;
    this.next = undefined;
    this.count = 0;
  }
}

/** Scene-cut rule thresholds, shared with the GPU statistics pass (written into its uniform). */
export const CUT_THRESHOLDS = {
  /** A coarse texel is "bad" when its best motion-compensated structure cost exceeds this share of its texture energy… */
  costRatio: 0.6,
  /** …plus this floor (luma units), so flat areas never count as bad by noise alone. */
  costFloor: 0.012,
  /** …or when its mean brightness differs by more than this after compensation (a texel is also bad when its
   * vector disagrees with both neighbours: a different scene has no consistent motion). */
  lumaStep: 0.25,
  /** A cut when at least this share of texels is bad (pans, fades and brightness steps stay under 0.1)… */
  certain: 0.4,
  /** …or this share together with a luma histogram distance of at least `histogram`. */
  bad: 0.25,
  histogram: 0.3,
  /** …or a histogram distance this large with only `apartBad` of the texels bad (fg-stats.wgsl's APART and
   * APART_BAD × bad; not part of the uniform). */
  apart: 0.45,
  apartBad: 0.1,
} as const;
export interface CutStats {
  /** Share of coarse texels that motion compensation could not match (0–1). */
  bad: number;
  /** Half the L1 distance between the two frames' normalized luma histograms (0–1). */
  histogram: number;
}
/** The scene-cut decision the GPU makes per frame pair (mirrored here for tests and diagnostics). */
export function isSceneCut(s: CutStats, t = CUT_THRESHOLDS): boolean {
  return s.bad >= t.certain || (s.bad >= t.bad && s.histogram >= t.histogram) || (s.bad >= t.apartBad && s.histogram >= t.apart);
}
