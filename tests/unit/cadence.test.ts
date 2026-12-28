import { describe, expect, it } from "vitest";
import { BURST_SECONDS, CADENCE, CADENCE_GRID, CadenceMeter, classifyCadence, frameChange } from "../../src/core/cadence";

const [W, H] = CADENCE_GRID;
// Deterministic pseudo-random numbers standing in for grain and compression noise.
let seed = 11;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
/** A block-luma frame: a gradient, plus `step` levels on a patch (a moving limb) and grain of `noise` levels. */
function blocks(step = 0, noise = 0, shift = 0) {
  const b = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const patch = x >= 30 && x < 50 && y >= 10 && y < 25;
      b[y * W + x] = 60 + ((x + shift) % W) + y + (patch ? step : 0) + (noise ? (random() - 0.5) * 2 * noise : 0);
    }
  return b;
}
/** Feeds frames to a meter at `fps` from media time `t0`; returns the first label and the frames it took. */
function run(meter: CadenceMeter, frames: Float32Array[], fps: number, t0 = 10) {
  meter.begin();
  for (let i = 0; i < frames.length; i++) {
    const label = meter.frame(t0 + i / fps, frames[i], fps);
    if (label) return { label, frames: i + 1 };
  }
  return { label: undefined, frames: frames.length };
}
/** A drawing held for `hold` frames, then a step (the patch alternates between drawings). */
const drawn = (n: number, hold: number, baseline = 0) =>
  Array.from({ length: n }, (_, i) => blocks(Math.floor(i / hold) % 2 ? 40 : 0, 0, baseline ? i * baseline : 0));

describe("cadence classification", () => {
  it("labels drawings held on twos and threes as held, also over a pan", () => {
    const twos = Array.from({ length: 19 }, (_, i) => (i % 2 ? 1 : 30));
    const threes = Array.from({ length: 19 }, (_, i) => (i % 3 ? 1 : 25));
    const overPan = Array.from({ length: 19 }, (_, i) => (i % 2 ? 8 : 40));
    expect(classifyCadence(twos, 0.8)).toBe("held");
    expect(classifyCadence(threes, 0.8)).toBe("held");
    expect(classifyCadence(overPan, 0.8)).toBe("held");
  });
  it("labels camera footage at 24 fps, animation on ones and noisy grain as not held", () => {
    // Smoothly varying motion, every frame.
    const camera = Array.from({ length: 19 }, (_, i) => 12 + 4 * Math.sin(i / 3));
    expect(classifyCadence(camera, 0.8)).toBe("continuous");
    expect(classifyCadence(Array.from({ length: 19 }, () => 30), 0.8)).toBe("continuous");
    // Grain-level changes that wander up and down without a cadence.
    seed = 3;
    for (let k = 0; k < 20; k++) {
      const grain = Array.from({ length: 19 }, () => 2 + random() * 7);
      expect(classifyCadence(grain, 0.8)).not.toBe("held");
    }
  });
  it("labels a still picture static and does not take one cut for a cadence", () => {
    expect(classifyCadence(Array.from({ length: 19 }, () => 0.25), 0.8)).toBe("static");
    const cut = Array.from({ length: 19 }, (_, i) => (i === 9 ? 200 : 0.5));
    expect(classifyCadence(cut, 0.8)).not.toBe("held");
  });
  it("does not take a frame-rate conversion for held drawings (15 fps in 30, 24 fps in 60)", () => {
    // 15 fps footage repeated to 30 fps: a step every other frame, 15 a second (RATE 13.5).
    const fifteen = Array.from({ length: 24 }, (_, i) => (i % 2 ? 0 : 20));
    expect(classifyCadence(fifteen, 0.8)).not.toBe("held");
    // 24p shown at 60 fps (3:2 repeats): 24 steps a second.
    const pulldown = Array.from({ length: 48 }, (_, i) => ([0, 3].includes(i % 5) ? 20 : 0));
    expect(classifyCadence(pulldown, 0.8)).not.toBe("held");
    // The same drawings on twos at 24 fps are held.
    expect(classifyCadence(Array.from({ length: 19 }, (_, i) => (i % 2 ? 0 : 20)), 0.8)).toBe("held");
  });
  it("needs enough frames and media time", () => {
    expect(classifyCadence([30, 1, 30, 1], 0.2)).toBe("unclear");
    expect(classifyCadence(Array.from({ length: 19 }, (_, i) => (i % 2 ? 1 : 30)), 0)).toBe("unclear");
  });
});

describe("frame change", () => {
  it("measures the 99th percentile of block luma change and leaves the subtitle rows out", () => {
    const a = blocks(),
      b = blocks(40);
    // The patch is 20 × 15 = 300 of the 96 × 43 measured blocks (7%): the 99th percentile is its change.
    expect(frameChange(a, b).change).toBeCloseTo(40, 1);
    expect(frameChange(a, a).change).toBe(0);
    const subtitles = blocks();
    for (let y = Math.floor(H * 0.8); y < H; y++) for (let x = 0; x < W; x++) subtitles[y * W + x] += 120;
    expect(frameChange(a, subtitles)).toEqual({ change: 0, wide: 0 });
  });
  it("reports the share of blocks a cut changes", () => {
    const a = blocks(),
      b = blocks().map((v) => v + 60);
    expect(frameChange(a, b).wide).toBe(1);
    expect(frameChange(a, blocks(40)).wide).toBeLessThan(CADENCE.CUT);
  });
});

describe("cadence meter", () => {
  it("labels a burst of drawings on twos held and continuous motion continuous, in about BURST_SECONDS", () => {
    const meter = new CadenceMeter();
    const held = run(meter, drawn(40, 2), 24);
    expect(held.label).toBe("held");
    // The previous frame and two warm-up frames, then 0.8 s of changes.
    expect(held.frames).toBeLessThanOrEqual(3 + Math.ceil(BURST_SECONDS * 24) + 1);
    expect(meter.active).toBe(false);
    const camera = Array.from({ length: 40 }, (_, i) => blocks(0, 1, i * 3));
    expect(run(meter, camera, 24).label).toBe("continuous");
    expect(run(meter, drawn(40, 3), 24).label).toBe("held");
    expect(run(meter, Array.from({ length: 40 }, () => blocks()), 24).label).toBe("static");
  });
  it("collects nothing until a burst begins, and stops on abort (a seek, a new source)", () => {
    const meter = new CadenceMeter();
    expect(meter.frame(1, blocks(), 24)).toBeUndefined();
    meter.begin();
    const frames = drawn(40, 2);
    for (let i = 0; i < 10; i++) meter.frame(1 + i / 24, frames[i], 24);
    meter.abort();
    expect(meter.active).toBe(false);
    for (let i = 10; i < 40; i++) expect(meter.frame(1 + i / 24, frames[i], 24)).toBeUndefined();
  });
  it("starts the burst over on a skipped frame, a jump in media time or time going back (seek, loop)", () => {
    const frames = drawn(80, 2);
    // A frame the renderer did not measure: the burst restarts and needs its full length again.
    const meter = new CadenceMeter();
    meter.begin();
    let done = -1;
    for (let i = 0; i < 80 && done < 0; i++) {
      if (i === 12) meter.gap();
      if (meter.frame(1 + i / 24, frames[i], 24)) done = i;
    }
    expect(done).toBeGreaterThanOrEqual(12 + 3 + Math.floor(BURST_SECONDS * 24) - 1);
    // A missed frame (media time jumps two frames): no change is measured across it.
    const jump = new CadenceMeter();
    jump.begin();
    done = -1;
    for (let i = 0, t = 1; i < 80 && done < 0; i++, t += i === 12 ? 2 / 24 : 1 / 24) if (jump.frame(t, frames[i], 24)) done = i;
    expect(done).toBeGreaterThanOrEqual(12 + 3 + Math.floor(BURST_SECONDS * 24) - 2);
    // A seek back: the same.
    const back = new CadenceMeter();
    back.begin();
    done = -1;
    for (let i = 0; i < 80 && done < 0; i++) if (back.frame(i < 12 ? 5 + i / 24 : 2 + i / 24, frames[i], 24)) done = i;
    expect(done).toBeGreaterThanOrEqual(12 + 3 + Math.floor(BURST_SECONDS * 24) - 2);
  });
  it("measures only the new shot after a cut", () => {
    const meter = new CadenceMeter();
    // Half a second of continuous motion, a cut to another picture, then drawings on twos.
    const before = Array.from({ length: 12 }, (_, i) => blocks(0, 1, i * 3));
    const after = drawn(30, 2).map((b) => b.map((v) => v + 80));
    const result = run(meter, [...before, ...after], 24);
    expect(result.label).toBe("held");
    expect(result.frames).toBeGreaterThan(12 + Math.floor(BURST_SECONDS * 24) - 2);
  });
});
