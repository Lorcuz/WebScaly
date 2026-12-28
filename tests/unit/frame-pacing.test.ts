import { describe, expect, it } from "vitest";
import {
  CUT_THRESHOLDS,
  estimateDisplayHz,
  effectiveMultiplier,
  frameLatency,
  FramePacer,
  isSceneCut,
  median,
  MIN_SOURCE_FPS,
  RollingRate,
  Steady,
  type Slot,
} from "../../src/core/frame-pacing";

const repeat = (n: number, v: number) => Array.from({ length: n }, () => v);

describe("display refresh rate", () => {
  it.each([
    [16.667, 60],
    [8.333, 120],
    [6.944, 144],
    [4.167, 240],
    [6.06, 165],
    [13.333, 75],
    [33.333, 30],
    [20, 50],
    [2.778, 360],
  ])("%f ms intervals are %i Hz", (ms, hz) => expect(estimateDisplayHz(repeat(30, ms))).toBe(hz));
  it("is unknown until there are enough samples", () => expect(estimateDisplayHz(repeat(5, 16.7))).toBe(0));
  it("ignores stalls and jitter", () => {
    const samples = [...repeat(40, 6.94), 50, 120, 300, 13.9, 6.5, 7.4, 0.2];
    expect(estimateDisplayHz(samples)).toBe(144);
  });
  it("rounds an unusual rate instead of snapping it far away", () => expect(estimateDisplayHz(repeat(20, 1000 / 110))).toBe(110));
});

describe("multiplier caps", () => {
  it.each([
    // [requested, source fps, display Hz, multiplier, reason]
    [2, 23.976, 60, 2, undefined],
    [3, 23.976, 60, 2, "capped"],
    [4, 23.976, 60, 2, "capped"],
    [4, 23.976, 144, 4, undefined],
    [2, 30, 60, 2, undefined],
    [4, 30, 120, 4, undefined],
    [4, 30, 144, 4, undefined],
    [2, 60, 60, 1, "display"],
    [4, 60, 60, 1, "display"],
    [2, 60, 120, 2, undefined],
    [3, 60, 144, 2, "capped"],
    [3, 60, 180, 3, undefined],
    [4, 60, 240, 4, undefined],
    [4, 59.94, 240, 4, undefined],
    [2, 50, 60, 1, "display"],
    [2, 25, 50, 2, undefined],
    [4, 24, 30, 1, "display"],
  ] as const)("%i× of %f fps on %i Hz → %i×", (requested, fps, hz, multiplier, reason) => {
    expect(effectiveMultiplier(requested, fps, hz)).toEqual(reason ? { multiplier, reason } : { multiplier });
  });
  it("is off at 1× and waits for measurements", () => {
    expect(effectiveMultiplier(1, 24, 144)).toEqual({ multiplier: 1, reason: "off" });
    expect(effectiveMultiplier(2, 0, 144)).toEqual({ multiplier: 1, reason: "measuring" });
    expect(effectiveMultiplier(2, 24, 0)).toEqual({ multiplier: 1, reason: "measuring" });
  });
  it("bypasses slide-show rates, where the delay would hurt lip-sync", () => {
    expect(effectiveMultiplier(4, MIN_SOURCE_FPS - 1, 240)).toEqual({ multiplier: 1, reason: "source" });
    expect(effectiveMultiplier(2, MIN_SOURCE_FPS, 60)).toEqual({ multiplier: 2 });
  });
  it("lowers a multiplier whose delay would hurt lip-sync", () =>
    expect(effectiveMultiplier(3, 20, 60)).toEqual({ multiplier: 2, reason: "capped" }));
  it("keeps the display delay below lip-sync tolerance at every allowed rate", () => {
    for (const hz of [60, 120, 144, 240])
      for (const fps of [MIN_SOURCE_FPS, 23.976, 25, 30, 50, 60])
        for (const requested of [2, 3, 4] as const) {
          const { multiplier } = effectiveMultiplier(requested, fps, hz);
          if (multiplier > 1) expect(frameLatency(1000 / fps, multiplier, 1000 / hz)).toBeLessThanOrEqual(45);
        }
  });
});

describe("rolling rates", () => {
  it("measures a steady cadence", () => {
    const r = new RollingRate();
    for (let i = 0; i <= 60; i++) r.add(i * (1000 / 24));
    expect(r.value(2500)).toBeCloseTo(24, 5);
  });
  it("measures 72 presents per second from uneven 60 Hz-aligned stamps", () => {
    // 3× of 24 fps on a 240 Hz display: presents every 13 or 14 ms in a repeating pattern.
    const r = new RollingRate();
    let t = 0;
    for (let i = 0; i < 300; i++) {
      r.add(t);
      t += 1000 / 72;
    }
    expect(r.value(t)).toBeCloseTo(72, 3);
  });
  it("counts callbacks that report several frames", () => {
    const r = new RollingRate();
    for (let i = 0; i <= 15; i++) r.add(i * (2000 / 60), 2);
    expect(r.value(500)).toBeCloseTo(60, 5);
  });
  it("drops to zero when events stop and restarts after a clock reset", () => {
    const r = new RollingRate(1000);
    for (let i = 0; i <= 30; i++) r.add(i * 33.3);
    expect(r.value(2500)).toBe(0);
    r.add(5000);
    r.add(10);
    r.add(43.3);
    expect(r.value(50)).toBeCloseTo(30.03, 1);
  });
  it("median handles even and odd lists", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBe(0);
  });
});

/** Feeds a pacer like rVFC (frames) and rAF (ticks) would, and returns what it shows at each tick. */
function simulate(fps: number, hz: number, m: number, seconds = 2, skip = (_: number) => false, jitter = (_: number) => 0, nominalHz = hz) {
  const pacer = new FramePacer(),
    interval = 1000 / fps,
    vsync = 1000 / hz,
    shown: { at: number; slot: Slot; content: number }[] = [];
  let next = 0,
    seq = 0;
  for (let tick = 0; tick * vsync < seconds * 1000; tick++) {
    const now = tick * vsync;
    // A frame's callback runs in the first animation frame at or after it is decoded, one vsync before display.
    while (next * interval <= now + 1e-6) {
      const display = Math.ceil((next * interval) / vsync - 1e-9) * vsync + vsync;
      if (!skip(next)) pacer.push(seq++, display, now);
      next++;
    }
    if (!pacer.ready) pacer.configure(m, 1000 / nominalHz);
    const slot = pacer.due(now + jitter(tick));
    if (slot) {
      pacer.shown(slot);
      shown.push({ at: now, slot, content: slot.a.display + (slot.b ? (slot.k / slot.m) * (slot.b.display - slot.a.display) : 0) });
    }
  }
  return { pacer, shown, vsync, interval };
}

describe("output pacing", () => {
  it.each([
    [24, 60, 2],
    [30, 120, 4],
    [24, 144, 4],
    [60, 240, 4],
    [30, 60, 2],
    [25, 144, 3],
  ])("%i fps on %i Hz at %i× shows every slot once, in order", (fps, hz, m) => {
    const { pacer, shown } = simulate(fps, hz, m);
    expect(pacer.ready).toBe(true);
    const steady = shown.slice(10);
    for (let i = 1; i < steady.length; i++) {
      expect(steady[i].slot.index).toBe(steady[i - 1].slot.index + 1);
      expect(steady[i].content).toBeGreaterThan(steady[i - 1].content);
    }
    // Steady playback misses nothing (the first slots after warm-up may start mid-pair).
    expect(pacer.missed).toBeLessThanOrEqual(2);
    expect(pacer.late).toBe(0);
    // Output rate: m slots per source frame.
    const span = (steady.at(-1)!.at - steady[0].at) / 1000;
    expect((steady.length - 1) / span).toBeGreaterThan(fps * m * 0.93);
    expect((steady.length - 1) / span).toBeLessThan(fps * m * 1.07);
  });
  it.each([
    // [fps, Hz, requested]: the display shows hz / (fps × m) refreshes per slot on average.
    [23.976, 60, 2],
    [24, 144, 4],
    [24, 144, 2],
    [30, 144, 3],
    [25, 60, 2],
    [24, 120, 4],
    [25, 144, 4],
    [60, 144, 2],
  ])("%f fps on %i Hz at %i× holds each slot as evenly as whole refreshes allow, through timestamp jitter", (fps, hz, requested) => {
    const m = effectiveMultiplier(requested as 2 | 3 | 4, fps, hz).multiplier;
    const ideal = hz / (fps * m);
    // Deterministic ±1.5 ms jitter on the animation-frame timestamps (under half a refresh at 144 Hz).
    const jitter = (tick: number) => 1.5 * Math.sin(tick * 12.9898 + 78.233);
    for (const j of [() => 0, jitter]) {
      const { shown, vsync, pacer } = simulate(fps, hz, m, 4, undefined, j);
      const holds = shown.slice(10).map((s, i, all) => (i ? Math.round((s.at - all[i - 1].at) / vsync) : 0)).slice(1);
      // Uneven cadences (1,1,2,1 for 24 fps at 2× on 60 Hz) are the arithmetic minimum, not a pacing error.
      for (const h of holds) expect([Math.floor(ideal), Math.ceil(ideal)]).toContain(h);
      const mean = holds.reduce((a, b) => a + b) / holds.length;
      expect(Math.abs(mean - ideal)).toBeLessThan(0.05);
      expect(pacer.late).toBe(0);
    }
  });
  it("uses the positions 1/m apart (0.5; 1/3 and 2/3; 0.25, 0.5 and 0.75)", () => {
    for (const m of [2, 3, 4]) {
      const { shown } = simulate(30, 240, m);
      const phases = new Set(shown.slice(10).map((s) => s.slot.k / s.slot.m));
      expect([...phases].sort()).toEqual(Array.from({ length: m }, (_, k) => k / m));
    }
  });
  it("keeps a constant delay behind the native frames (no drift)", () => {
    const { pacer, shown, vsync } = simulate(24, 60, 2, 6);
    const delays = shown.slice(10).filter((s) => s.slot.k === 0).map((s) => s.at + vsync - s.slot.a.display);
    const spread = Math.max(...delays) - Math.min(...delays);
    expect(spread).toBeLessThanOrEqual(vsync + 0.01);
    expect(Math.max(...delays)).toBeLessThanOrEqual(pacer.latency + vsync + 0.01);
    // The first and the last second keep the same delay.
    expect(Math.abs(delays.slice(0, 5).reduce((a, b) => a + b) - delays.slice(-5).reduce((a, b) => a + b)) / 5).toBeLessThan(vsync);
  });
  it("never needs a frame before it is decoded at the frozen latency", () => {
    const { pacer } = simulate(23.976, 60, 2, 5);
    expect(pacer.late).toBe(0);
  });
  it("holds rather than guessing when the next frame is late, and never goes back", () => {
    const pacer = new FramePacer();
    for (let i = 0; i < 8; i++) pacer.push(i, i * 40 + 16, i * 40);
    pacer.configure(2, 10);
    // Latency 40·½ + 10 = 30 ms, offset 16: at 312 the content time is 298, the last frame itself (slot 0).
    const k0 = pacer.due(312)!;
    expect(k0).toMatchObject({ k: 0, a: { seq: 7 } });
    pacer.shown(k0);
    // At 340 slot 1 of the last pair is due, but the frame after it is not decoded yet.
    expect(pacer.due(340)).toBeUndefined();
    expect(pacer.late).toBeGreaterThan(0);
    // A tick earlier in time cannot show an older slot.
    expect(pacer.due(5 * 40)).toBeUndefined();
  });
  it("counts superseded slots as missed, and only those", () => {
    const pacer = new FramePacer();
    for (let i = 0; i < 8; i++) pacer.push(i, i * 40 + 16, i * 40);
    pacer.configure(4, 5);
    const first = pacer.due(5 * 40 + 16 + pacer.latency - 16)!;
    pacer.shown(first);
    // The same slot again is not new.
    expect(pacer.due(5 * 40 + 16 + pacer.latency - 16)).toBeUndefined();
    const later = pacer.due(6 * 40 + 16 + pacer.latency - 16)!;
    pacer.shown(later);
    expect(later.index - first.index).toBe(4);
    expect(pacer.missed).toBe(3);
  });
  it("spans a skipped source frame with its real timing", () => {
    const { shown, pacer } = simulate(30, 120, 2, 2, (n) => n === 30);
    const steady = shown.slice(10);
    for (let i = 1; i < steady.length; i++) expect(steady[i].content).toBeGreaterThan(steady[i - 1].content);
    // Only the gap itself holds the picture (there is no frame to interpolate towards until the next one).
    expect(pacer.late).toBeLessThanOrEqual(4);
  });
  it("starts a new segment on a clock jump", () => {
    const pacer = new FramePacer();
    for (let i = 0; i < 8; i++) pacer.push(i, i * 40 + 16, i * 40);
    pacer.configure(2, 16.7);
    expect(pacer.ready).toBe(true);
    pacer.push(8, 10, 0);
    expect(pacer.ready).toBe(false);
  });
  it("drops a slot that could not be presented in time instead of showing it late", () => {
    const pacer = new FramePacer();
    for (let i = 0; i < 8; i++) pacer.push(i, i * 40 + 16, i * 40);
    pacer.configure(4, 5);
    const at = 5 * 40 + pacer.latency;
    const slot = pacer.due(at)!;
    pacer.skip(slot);
    expect(pacer.missed).toBe(1);
    // The dropped slot is not offered again one vsync later.
    expect(pacer.due(at + 5)).toBeUndefined();
    const next = pacer.due(at + 10)!;
    expect(next.index).toBe(slot.index + 1);
  });
  it("continues after a directly drawn frame without stepping back", () => {
    const pacer = new FramePacer();
    for (let i = 0; i < 8; i++) pacer.push(i, i * 40 + 16, i * 40);
    pacer.configure(2, 10);
    // Frame 7 was drawn as it arrived; the paced slots for frames 6–7 are older and never shown.
    pacer.hold(7);
    expect(pacer.due(7 * 40)).toBeUndefined();
    pacer.push(8, 8 * 40 + 16, 8 * 40);
    // Latency 30 ms, offset 16: at 330 the content time (half a vsync later) is 321, between frames 7 and 8.
    const first = pacer.due(330)!;
    expect(first).toMatchObject({ k: 1, a: { seq: 7 }, b: { seq: 8 } });
    pacer.shown(first);
    expect(pacer.missed).toBe(0);
  });
  it("keeps its timing through jitter and re-measures a real cadence change", () => {
    const pacer = new FramePacer();
    let display = 0;
    for (let i = 0; i < 10; i++) pacer.push(i, (display += 40 + (i % 2 ? 1.5 : -1.5)), display - 16);
    pacer.configure(2, 16.7);
    const latency = pacer.latency;
    for (let i = 10; i < 14; i++) pacer.push(i, (display += i % 2 ? 43 : 37), display - 16);
    expect(pacer.latency).toBe(latency);
    for (let i = 14; i < 30; i++) pacer.push(i, (display += 1000 / 60), display - 16);
    expect(pacer.interval).toBeCloseTo(1000 / 60, 1);
    expect(pacer.latency).toBeLessThan(latency);
  });
});

describe("multiplier hysteresis", () => {
  it("changes only after the same new value persists", () => {
    const gate = new Steady(1, 3);
    expect(gate.propose(2)).toBe(false);
    expect(gate.propose(2)).toBe(false);
    expect(gate.propose(2)).toBe(true);
    expect(gate.value).toBe(2);
  });
  it("ignores values that flicker at a boundary", () => {
    const gate = new Steady(3, 3);
    for (const v of [2, 3, 2, 3, 2, 2, 3]) gate.propose(v);
    expect(gate.value).toBe(3);
    gate.reset(1);
    expect(gate.value).toBe(1);
    expect(gate.propose(2)).toBe(false);
  });
});

describe("scene cuts", () => {
  it.each([
    [{ bad: 0.95, histogram: 0.05 }, true],
    [{ bad: 0.6, histogram: 0 }, true],
    [{ bad: 0.4, histogram: 0 }, true],
    [{ bad: 0.3, histogram: 0.5 }, true],
    [{ bad: 0.3, histogram: 0.1 }, false],
    [{ bad: 0.13, histogram: 0.7 }, true],
    [{ bad: 0.1, histogram: 0.45 }, true],
    [{ bad: 0.1, histogram: 0.44 }, false],
    [{ bad: 0.05, histogram: 0.9 }, false],
    [{ bad: 0, histogram: 0 }, false],
  ])("%o → %s", (stats, cut) => expect(isSceneCut(stats)).toBe(cut));
  it("has thresholds in a sensible order", () => {
    expect(CUT_THRESHOLDS.bad).toBeLessThan(CUT_THRESHOLDS.certain);
    expect(CUT_THRESHOLDS.costRatio).toBeGreaterThan(0);
  });
});

describe("high-refresh displays (120, 144 and 240 Hz)", () => {
  it.each([
    [4.1667, 0.6, 240],
    [6.9444, 0.8, 144],
    [8.3333, 1.0, 120],
  ])("%f ms frames with ±%f ms jitter are measured as %i Hz", (ms, amount, hz) => {
    const samples = Array.from({ length: 120 }, (_, i) => ms + amount * Math.sin(i * 2.3));
    expect(estimateDisplayHz(samples)).toBe(hz);
  });
  // [source fps, display Hz, the multiplier that runs for a request of 2×, 3× and 4×]
  it.each([
    [24, 240, [2, 3, 4]], // 48, 72, 96 fps
    [23.976, 240, [2, 3, 4]],
    [25, 240, [2, 3, 4]],
    [30, 240, [2, 3, 4]], // 60, 90, 120 fps
    [50, 240, [2, 3, 4]], // 100, 150, 200 fps
    [60, 240, [2, 3, 4]], // 120, 180, 240 fps
    [24, 144, [2, 3, 4]],
    [30, 144, [2, 3, 4]],
    [60, 144, [2, 2, 2]],
    [24, 120, [2, 3, 4]],
    [30, 120, [2, 3, 4]],
    [60, 120, [2, 2, 2]],
    [24, 60, [2, 2, 2]],
    [30, 60, [2, 2, 2]],
    [60, 60, [1, 1, 1]],
  ] as const)("%f fps on %i Hz runs %j", (fps, hz, expected) => {
    for (const [i, requested] of ([2, 3, 4] as const).entries()) {
      const { multiplier } = effectiveMultiplier(requested, fps, hz);
      expect(multiplier, `${requested}×`).toBe(expected[i]);
      // Whatever runs fits the display and stays within lip-sync tolerance.
      if (multiplier > 1) {
        expect(fps * multiplier).toBeLessThanOrEqual(hz * 1.05);
        expect(frameLatency(1000 / fps, multiplier, 1000 / hz)).toBeLessThanOrEqual(45);
      }
    }
  });
  it("never caps a request at 240 Hz for any common video rate", () => {
    for (const fps of [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60])
      for (const requested of [2, 3, 4] as const)
        expect(effectiveMultiplier(requested, fps, 240)).toEqual({ multiplier: requested });
  });
  it.each([
    [24, 2],
    [24, 3],
    [24, 4],
    [30, 4],
    [60, 2],
    [60, 3],
    [60, 4],
  ])("%i fps at %i× on 240 Hz presents every slot once, in order, at the full rate, evenly through jitter", (fps, m) => {
    const hz = 240,
      ideal = hz / (fps * m);
    // ±1.5 ms jitter: about a third of a 240 Hz refresh.
    const jitter = (tick: number) => 1.5 * Math.sin(tick * 12.9898 + 78.233);
    for (const j of [() => 0, jitter]) {
      const { pacer, shown, vsync } = simulate(fps, hz, m, 3, undefined, j);
      const steady = shown.slice(20);
      for (let i = 1; i < steady.length; i++) {
        expect(steady[i].slot.index).toBe(steady[i - 1].slot.index + 1);
        expect(steady[i].content).toBeGreaterThan(steady[i - 1].content);
      }
      const span = (steady.at(-1)!.at - steady[0].at) / 1000;
      expect((steady.length - 1) / span).toBeGreaterThan(fps * m * 0.97);
      expect((steady.length - 1) / span).toBeLessThan(fps * m * 1.03);
      const holds = steady.map((s, i, all) => (i ? Math.round((s.at - all[i - 1].at) / vsync) : 0)).slice(1);
      for (const h of holds) expect([Math.floor(ideal), Math.ceil(ideal)]).toContain(h);
      expect(pacer.late).toBe(0);
      expect(pacer.missed).toBeLessThanOrEqual(2);
      expect(pacer.latency).toBeLessThanOrEqual(45);
    }
  });
  it("follows a display that runs a little off its nominal rate (239.76 Hz measured as 240)", () => {
    const jitter = (tick: number) => 1.2 * Math.sin(tick * 12.9898 + 78.233);
    const { pacer, shown } = simulate(24, 239.76, 3, 20, undefined, jitter, 240);
    const vsync = 1000 / 239.76,
      steady = shown.slice(20);
    for (let i = 1; i < steady.length; i++) expect(steady[i].slot.index).toBe(steady[i - 1].slot.index + 1);
    const holds = steady.map((s, i, all) => (i ? Math.round((s.at - all[i - 1].at) / vsync) : 0)).slice(1);
    for (const h of holds) expect([3, 4]).toContain(h);
    expect(pacer.late).toBe(0);
  });
});
