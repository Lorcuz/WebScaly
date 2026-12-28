import { describe, expect, it } from "vitest";
import { Governor, overloaded, plan } from "../../src/core/governor";
import { DEFAULTS, expandPicture, TUNING } from "../../src/shared/settings";

/** Feeds 2.1-second windows; returns whether each window reported a slowdown. */
const run = (
  governor: Governor,
  windows: { decoded: number; dropped: number; gpuMs?: number | null; playing?: boolean }[],
  fps = 30,
  start = 1000,
) => {
  let now = start,
    decoded = 0,
    dropped = 0;
  const reports: boolean[] = [];
  governor.observe({ now, decoded, dropped, gpuMs: null, fps, playing: true });
  for (const w of windows) {
    now += 2100;
    decoded += w.decoded;
    dropped += w.dropped;
    reports.push(governor.observe({ now, decoded, dropped, gpuMs: w.gpuMs ?? null, fps, playing: w.playing ?? true }));
  }
  return reports;
};
const heavy = { decoded: 40, dropped: 20 };

describe("battery saver plan", () => {
  it("leaves settings untouched without battery saver", () => {
    const p = plan({ ...DEFAULTS, algorithm: "anime4k", quality: "quality" });
    expect(p.settings.quality).toBe("quality");
    expect(p.workScale).toBe(1);
    expect(p.note).toBe("");
    expect(p.steps).toEqual([]);
  });
  it("applies Fast quality and a 1080p limit while unplugged", () => {
    const p = plan({ ...DEFAULTS, quality: "quality", maxHeight: 2160 }, true);
    expect(p.settings.quality).toBe("fast");
    expect(p.settings.maxHeight).toBe(1080);
    expect(p.note).toBe("Battery saver");
    expect(p.steps.map((m) => m.key)).toEqual(["note_battery"]);
  });
  it("keeps Anime4K's lighter network at Fast", () => {
    const p = plan({ ...DEFAULTS, algorithm: "anime4k", quality: "quality" }, true);
    expect(p.settings).toMatchObject({ algorithm: "anime4k", quality: "fast", maxHeight: 1080 });
  });
  it("runs Spatial Detail at Fast instead of FSRCNNX, whose network does not get lighter", () => {
    const saved = { ...DEFAULTS, ...expandPicture(DEFAULTS, { algorithm: "fsrcnnx" }) };
    const p = plan(saved, true);
    expect(p.settings).toMatchObject({ algorithm: "spatial", quality: "fast", frameGenQuality: "fast" });
    // Spatial Detail's own detail settings, not FSRCNNX's.
    expect(p.settings.strength).toBe(TUNING.spatial.quality.strength);
    expect(plan({ ...saved, engines: { spatial: { quality: "balanced", strength: 0.42, denoise: 0, deband: 0, deblock: 0.2 } } }, true).settings)
      .toMatchObject({ algorithm: "spatial", quality: "fast", strength: 0.42, deblock: 0.2 });
    // Nothing changes without battery saver, and the saved settings are never modified.
    expect(plan(saved).settings.algorithm).toBe("fsrcnnx");
    expect(saved.algorithm).toBe("fsrcnnx");
  });
});

describe("slowdown detection", () => {
  it("reports only after three overloaded windows in a row, once, and never changes settings itself", () => {
    const g = new Governor();
    expect(run(g, [heavy, heavy, { decoded: 58, dropped: 2 }, heavy, heavy])).toEqual([false, false, false, false, false]);
    expect(g.slow).toBe(false);
    const h = new Governor();
    expect(run(h, [heavy, heavy, heavy, heavy, heavy])).toEqual([false, false, true, false, false]);
    expect(h.slow).toBe(true);
    // The governor has no level or plan of its own: nothing is lowered behind the user's back.
    expect(Object.keys(h)).not.toContain("level");
  });
  it("a window with too few frames breaks the streak", () => {
    const g = new Governor();
    expect(run(g, [heavy, heavy, { decoded: 5, dropped: 2 }, heavy, heavy, heavy])).toEqual([false, false, false, false, false, true]);
  });
  it("treats GPU time near the frame budget as overload", () => {
    const g = new Governor();
    expect(run(g, Array.from({ length: 3 }, () => ({ decoded: 60, dropped: 0, gpuMs: 31 })))).toEqual([false, false, true]);
  });
  it("ignores skipped frames while the GPU is well below its budget (a slider drag, a rebuild, a busy page)", () => {
    // Live report: 1920x1080 at 24 fps (42 ms budget), 455 frames skipped while the GPU took 0.7 ms.
    const g = new Governor();
    const windows = Array.from({ length: 8 }, () => ({ decoded: 10, dropped: 120, gpuMs: 0.7 }));
    expect(run(g, windows, 24)).toEqual(windows.map(() => false));
    expect(g.slow).toBe(false);
    expect(overloaded(10, 455, { gpuMs: 0.7, fps: 24 })).toBe(false);
    // The same skipping with a GPU over half its budget is a real slowdown.
    expect(overloaded(10, 455, { gpuMs: 25, fps: 24 })).toBe(true);
    // Without a GPU timer (WebGL, no timestamp queries), sustained skipping alone decides.
    expect(overloaded(10, 455, { gpuMs: null, fps: 24 })).toBe(true);
    expect(overloaded(58, 2, { gpuMs: null, fps: 30 })).toBe(false);
  });
  it("ignores everything inside the grace window after an adjustment or rebuild", () => {
    const g = new Governor();
    let now = 1000,
      decoded = 0,
      dropped = 0;
    const reports: boolean[] = [];
    for (let i = 0; i < 12; i++) {
      // A slider is being dragged: every change settles the governor again.
      g.settle(now, 2500);
      now += 2100;
      decoded += 40;
      dropped += 20;
      reports.push(g.observe({ now, decoded, dropped, gpuMs: null, fps: 30, playing: true }));
    }
    expect(reports.every((r) => !r)).toBe(true);
    expect(g.slow).toBe(false);
  });
  it("starts over after reset (a change of quality, size or engine)", () => {
    const g = new Governor();
    run(g, [heavy, heavy, heavy]);
    expect(g.slow).toBe(true);
    g.reset();
    expect(g.slow).toBe(false);
    expect(run(g, [heavy, heavy, heavy], 30, 100000)).toEqual([false, false, true]);
  });
  it("ignores paused video and tiny samples", () => {
    const g = new Governor();
    g.observe({ now: 0, decoded: 0, dropped: 0, gpuMs: null, fps: 30, playing: true });
    for (let i = 1; i < 6; i++)
      g.observe({ now: i * 2100, decoded: i * 2, dropped: i * 5, gpuMs: null, fps: 30, playing: true });
    expect(g.slow).toBe(false);
    for (let i = 6; i < 12; i++)
      g.observe({ now: i * 2100, decoded: i * 30, dropped: i * 30, gpuMs: null, fps: 30, playing: false });
    expect(g.slow).toBe(false);
  });
});
