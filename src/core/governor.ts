import { engineDefaults, type Settings } from "../shared/settings-core";
import { english, msg, type Msg } from "../shared/i18n";

/** Effective processing for one renderer after runtime constraints. */
export interface Plan {
  settings: Settings;
  /** Extra multiplier for the working surface (neural input) size. */
  workScale: number;
  /** Human-readable (English) reason when the plan is lighter than the saved settings. */
  note: string;
  /** The same reason as translatable steps. */
  steps: Msg[];
}
/**
 * The saved settings, lightened only by battery saver while unplugged: Fast interpolation and at most 1080p,
 * and Fast quality, which is a lighter network for Anime4K and a lighter filter for Spatial Detail. FSRCNNX has
 * one network at every level (and works at 720p at most), so for it a lighter level or size limit would only
 * pretend: battery saver runs Spatial Detail at Fast instead, with that engine's own saved detail settings.
 * Slowdowns never change the plan: the popup offers "Lower quality" and the user decides.
 */
export function plan(saved: Settings, battery = false): Plan {
  const settings = { ...saved };
  const steps: Msg[] = [];
  if (battery) {
    if (settings.algorithm === "fsrcnnx") {
      Object.assign(settings, saved.engines?.spatial ?? engineDefaults("spatial"), { algorithm: "spatial" });
    }
    settings.quality = "fast";
    settings.frameGenQuality = "fast";
    settings.maxHeight = Math.min(settings.maxHeight, 1080);
    steps.push(msg("note_battery"));
  }
  return { settings, workScale: 1, steps, note: steps.map((m) => english(m.key, m.params)).join(" · ") };
}

export interface Sample {
  now: number;
  decoded: number;
  dropped: number;
  gpuMs: number | null;
  fps: number;
  playing: boolean;
}
/**
 * Watches 2-second windows of decoded/skipped frames and GPU time and reports a sustained slowdown once;
 * it never changes settings itself.
 *
 * A window counts as overloaded when the GPU time nears the frame budget, or when frames are skipped while
 * the GPU is genuinely busy. Skipped frames while the GPU sits well below its budget (a slider being dragged,
 * a pipeline being rebuilt, a busy page) are not a graphics problem, and lowering quality would not help, so
 * they never count. Only `sustained` overloaded windows in a row report a slowdown, and measurements are
 * ignored during the grace window that follows every adjustment or rebuild (settle).
 */
export class Governor {
  /** A sustained slowdown was reported; stays set until reset (a change of quality, size or engine). */
  slow = false;
  private strikes = 0;
  private start = 0;
  private decoded = 0;
  private dropped = 0;
  private cooldown = 0;
  constructor(
    private readonly window = 2000,
    private readonly threshold = 0.15,
    private readonly sustained = 3,
  ) {}
  reset() {
    this.slow = false;
    this.settle(0);
  }
  /** Ignore measurements until `now + delay` (after an adjustment or a pipeline rebuild). */
  settle(now: number, delay = 0) {
    this.strikes = 0;
    this.start = 0;
    this.cooldown = Math.max(this.cooldown, now + delay);
    if (!delay) this.cooldown = now;
  }
  /** True once, when a sustained slowdown is first seen. */
  observe(sample: Sample): boolean {
    if (this.slow) return false;
    if (!sample.playing || sample.now < this.cooldown) {
      this.start = 0;
      this.strikes = 0;
      return false;
    }
    if (!this.start) {
      this.start = sample.now;
      this.decoded = sample.decoded;
      this.dropped = sample.dropped;
      return false;
    }
    if (sample.now - this.start < this.window) return false;
    const decoded = sample.decoded - this.decoded,
      dropped = sample.dropped - this.dropped;
    this.start = sample.now;
    this.decoded = sample.decoded;
    this.dropped = sample.dropped;
    // Too few frames to judge: the streak is broken, so the windows that report are consecutive.
    if (decoded + dropped < 8) {
      this.strikes = 0;
      return false;
    }
    this.strikes = overloaded(decoded, dropped, sample, this.threshold) ? this.strikes + 1 : 0;
    if (this.strikes < this.sustained) return false;
    this.slow = true;
    return true;
  }
}
/** One window: GPU time near the budget, or skipped frames while the GPU is busy (or its time is unknown). */
export function overloaded(decoded: number, dropped: number, sample: Pick<Sample, "gpuMs" | "fps">, threshold = 0.15) {
  const budget = sample.fps > 0 ? 1000 / sample.fps : 0,
    known = sample.gpuMs !== null && budget > 0,
    skipping = dropped / Math.max(1, decoded + dropped) > threshold;
  if (!known) return skipping;
  return sample.gpuMs! > budget * 0.85 || (skipping && sample.gpuMs! > budget * 0.5);
}
