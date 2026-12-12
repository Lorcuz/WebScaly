// Frame generation (0.8) through the real VideoRenderer on tests/browser/renderer.html: output cadence and
// order, the media timeline left alone, pause and seek cancellation, display-rate bypass, the WebGL fallback
// and the mini FPS counter.
import { test, expect, type Page } from "@playwright/test";

async function open(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/tests/browser/renderer.html");
  await page.waitForFunction(() => !!window.harness);
  return errors;
}
const frameGen = (page: Page) => page.evaluate(() => window.harness.renderer?.diagnostics.frameGen);
const interpolating = (page: Page) =>
  expect.poll(async () => (await frameGen(page))?.state, { timeout: 20000 }).toBe("interpolating");

/** Records the output slots the renderer presents for `ms`, with the video's own clock alongside. */
function record(page: Page, ms: number) {
  return page.evaluate(async (ms) => {
    const r = window.harness.renderer as any,
      video = window.harness.video,
      slots: { index: number; k: number; m: number; seq: number }[] = [],
      original = r.present.bind(r);
    r.present = (slot: any, now: number, fresh: boolean) => {
      if (fresh) slots.push({ index: slot.index, k: slot.k, m: slot.m, seq: slot.a.seq });
      return original(slot, now, fresh);
    };
    const t0 = performance.now(),
      media0 = video.currentTime,
      missed0 = r.pacer.missed;
    await new Promise((f) => setTimeout(f, ms));
    delete r.present;
    const elapsed = (performance.now() - t0) / 1000;
    return {
      slots,
      elapsed,
      media: video.currentTime - media0,
      rate: video.playbackRate,
      muted: video.muted,
      missed: r.pacer.missed - missed0,
      status: r.diagnostics.frameGen,
      fps: r.diagnostics.fps,
      pill: (r.view.host as HTMLElement).dataset.fps ?? "",
    };
  }, ms);
}

test("2× presents every output slot once and in order at twice the native rate, leaving the video alone", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", frameGen: 2, frameGenQuality: "fast" }));
  await interpolating(page);
  const r = await record(page, 3000);
  expect(r.status!.multiplier).toBe(2);
  expect(r.status!.displayHz).toBeGreaterThan(0);
  // Never out of order, never repeated.
  for (let i = 1; i < r.slots.length; i++) expect(r.slots[i].index).toBeGreaterThan(r.slots[i - 1].index);
  // Both halves of each pair are shown: the decoded frame (k = 0) and the interpolation at t = 0.5.
  expect(new Set(r.slots.map((s) => s.k / s.m))).toEqual(new Set([0, 0.5]));
  // Output close to 2 × the native rate, measured from presentation timestamps.
  const rate = r.slots.length / r.elapsed;
  expect(rate).toBeGreaterThan(r.status!.originalFps * 2 * 0.8);
  expect(r.status!.outputFps).toBeGreaterThan(r.status!.originalFps * 1.6);
  // Slots dropped for lateness stay rare.
  expect(r.missed).toBeLessThan(r.slots.length * 0.1);
  // The media timeline, rate and audio are untouched.
  expect(r.rate).toBe(1);
  expect(r.muted).toBe(true);
  expect(Math.abs(r.media - r.elapsed)).toBeLessThan(0.25);
  expect(r.status!.latencyMs).toBeGreaterThan(0);
  expect(r.status!.latencyMs).toBeLessThanOrEqual(45);
  expect(errors).toEqual([]);
});

test("turning frame generation on and off keeps the pipeline when the working size stays, and rebuilds when it shrinks", async ({ page }) => {
  const errors = await open(page);
  // 720p with Spatial Detail: the working size is 720p with or without frame generation.
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", frameGen: 1 }));
  const toggled = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      engine = r.enhancement,
      hidden: boolean[] = [];
    // The canvas would be hidden (the native video shown) for a moment if the pipeline were rebuilt.
    const watch = new MutationObserver(() => hidden.push(r.view.canvas.style.display === "none"));
    watch.observe(r.view.canvas, { attributes: true });
    await r.configure({ ...r.settings, frameGen: 2, frameGenQuality: "fast" });
    const on = r.enhancement === engine;
    await new Promise((f) => setTimeout(f, 1500));
    await r.configure({ ...r.settings, frameGen: 1 });
    const off = r.enhancement === engine;
    watch.disconnect();
    return { on, off, hidden: hidden.some(Boolean), state: r.diagnostics.state };
  });
  expect(toggled).toEqual({ on: true, off: true, hidden: false, state: "active" });
  // 1080p: frame generation caps the working size at 720p, so the pipeline is rebuilt at the smaller size.
  await page.evaluate(() => window.harness.stream(1920, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", frameGen: 1, maxHeight: 1080 }));
  const rebuilt = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      before = r.enhancement.work.height;
    await r.configure({ ...r.settings, frameGen: 2 });
    return { before, after: r.enhancement?.work.height };
  });
  expect(rebuilt).toEqual({ before: 1080, after: 720 });
  expect(errors).toEqual([]);
});

test("pausing stops interpolation and its loop and draws the exact paused frame; play resumes", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", frameGen: 2, frameGenQuality: "balanced" }));
  await interpolating(page);
  const paused = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      video = window.harness.video;
    let presentsAfter = 0;
    const original = r.present.bind(r);
    r.present = (slot: any, now: number, fresh: boolean) => {
      presentsAfter++;
      return original(slot, now, fresh);
    };
    video.pause();
    await new Promise((f) => setTimeout(f, 600));
    delete r.present;
    return {
      paced: r.paced,
      loop: r.raf,
      presentsAfter,
      // The canvas shows the frame the video is paused on, not a delayed or synthetic one.
      exact: r.lastTime === video.currentTime,
      status: r.diagnostics.frameGen,
      state: r.diagnostics.state,
    };
  });
  expect(paused.paced).toBe(false);
  expect(paused.loop).toBe(0);
  expect(paused.presentsAfter).toBe(0);
  expect(paused.exact).toBe(true);
  expect(paused.status!.state).toBe("bypassed");
  expect(paused.status!.reason).toBe("paused");
  expect(paused.state).toBe("active");
  await page.evaluate(() => window.harness.video.play());
  await interpolating(page);
  expect(errors).toEqual([]);
});

test("seeking cancels the paced output and starts a new segment without stepping back", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.file("/test-results/media/progressive.mp4"));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", frameGen: 2, frameGenQuality: "quality" }));
  await interpolating(page);
  const result = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      video = window.harness.video,
      indices: number[] = [],
      original = r.present.bind(r);
    r.present = (slot: any, now: number, fresh: boolean) => {
      if (fresh) indices.push(slot.index);
      return original(slot, now, fresh);
    };
    await new Promise((f) => setTimeout(f, 800));
    const before = indices.length;
    const seeking = new Promise<void>((f) => video.addEventListener("seeking", () => f(), { once: true }));
    video.currentTime = Math.max(0, video.currentTime - 1.5);
    await seeking;
    const during = { paced: r.paced, loop: r.raf, history: r.fg ? (r.fg as any).last : -1 };
    await new Promise<void>((f) => video.addEventListener("seeked", () => f(), { once: true }));
    await new Promise((f) => setTimeout(f, 2500));
    delete r.present;
    return { indices, before, during, paced: r.paced, state: r.diagnostics.frameGen?.state };
  });
  expect(result.before).toBeGreaterThan(10);
  expect(result.during.paced).toBe(false);
  expect(result.during.loop).toBe(0);
  expect(result.during.history).toBe(-1);
  // After the seek, interpolation resumes, and every slot ever presented is in order.
  expect(result.indices.length).toBeGreaterThan(result.before + 10);
  for (let i = 1; i < result.indices.length; i++) expect(result.indices[i]).toBeGreaterThan(result.indices[i - 1]);
  expect(result.state).toBe("interpolating");
  expect(errors).toEqual([]);
});

test("a display that cannot show more frames bypasses interpolation and draws decoded frames as they come", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(async () => {
    await window.harness.start({ algorithm: "spatial", frameGen: 4, fpsCounter: true });
    // A 30 Hz display (Energy Saver throttling, for instance): 30 fps cannot be shown any faster.
    ((window.harness.renderer as any).constructor as { fixedDisplayHz: number }).fixedDisplayHz = 30;
  });
  await expect.poll(async () => (await frameGen(page))?.reason, { timeout: 20000 }).toBe("display");
  const r = await record(page, 1500);
  expect(r.status!.state).toBe("bypassed");
  expect(r.status!.multiplier).toBe(1);
  expect(r.slots).toEqual([]);
  // Decoded frames are still enhanced, at the native rate.
  expect(r.fps!.output).toBeGreaterThan(20);
  expect(r.pill).toMatch(/^\d+ fps$/);
  expect(errors).toEqual([]);
});

test("the mini FPS counter shows original → output while interpolating, never takes pointer events, and is off by default", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", frameGen: 2 }));
  await interpolating(page);
  const pill = () =>
    page.evaluate(() => {
      const host = (window.harness.renderer as any).view.host as HTMLElement,
        node = host.shadowRoot!.querySelector<HTMLElement>(".fps")!;
      return { hidden: node.hidden, text: node.textContent ?? "", pointer: getComputedStyle(node).pointerEvents };
    });
  expect((await pill()).hidden).toBe(true);
  await page.evaluate(() => {
    const r = window.harness.renderer as any;
    void r.configure({ ...r.settings, fpsCounter: true });
  });
  await expect.poll(async () => (await pill()).text, { timeout: 5000 }).toMatch(/^\d+ → \d+ fps$/);
  const shown = await pill();
  expect(shown.hidden).toBe(false);
  expect(shown.pointer).toBe("none");
  // Once the one-second window holds only interpolated output, the output rate is about twice the original.
  await expect
    .poll(
      async () => {
        const [original, output] = ((await pill()).text.match(/\d+/g) ?? ["0", "0"]).map(Number);
        return output / Math.max(1, original);
      },
      { timeout: 5000 },
    )
    .toBeGreaterThan(1.6);
  // Frame generation off: the output rate alone.
  await page.evaluate(() => {
    const r = window.harness.renderer as any;
    void r.configure({ ...r.settings, frameGen: 1 });
  });
  await expect.poll(async () => (await pill()).text, { timeout: 8000 }).toMatch(/^\d+ fps$/);
  await page.evaluate(() => {
    const r = window.harness.renderer as any;
    void r.configure({ ...r.settings, fpsCounter: false });
  });
  expect((await pill()).hidden).toBe(true);
  expect(errors).toEqual([]);
});

test("the FPS pill marks interpolation, keeps steady figures and stays clear of the HUD and comparison labels", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() =>
    window.harness.start({ algorithm: "spatial", frameGen: 2, fpsCounter: true, hud: true, comparison: true, split: 0.12 }),
  );
  await interpolating(page);
  const look = () =>
    page.evaluate(() => {
      const root = ((window.harness.renderer as any).view.host as HTMLElement).shadowRoot!;
      const box = (s: string) => {
        const e = root.querySelector<HTMLElement>(s);
        if (!e || e.hidden || e.classList.contains("gone")) return null;
        const r = e.getBoundingClientRect();
        return r.width > 1 ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null;
      };
      const pill = root.querySelector<HTMLElement>(".fps")!,
        style = getComputedStyle(pill);
      return {
        pill: box(".fps"),
        others: [box(".hud"), box(".divider .before"), box(".divider .after")].filter(Boolean),
        marked: pill.hasAttribute("data-fg"),
        numeric: style.fontVariantNumeric,
        pointer: style.pointerEvents,
        text: pill.textContent ?? "",
      };
    });
  await expect.poll(async () => (await look()).text, { timeout: 5000 }).toMatch(/^\d+ → \d+ fps$/);
  const shown = await look();
  expect(shown.marked).toBe(true);
  expect(shown.numeric).toContain("tabular-nums");
  expect(shown.pointer).toBe("none");
  expect(shown.others.length).toBeGreaterThanOrEqual(2);
  for (const o of shown.others)
    expect(
      shown.pill!.right <= o!.left || shown.pill!.left >= o!.right || shown.pill!.bottom <= o!.top || shown.pill!.top >= o!.bottom,
      `pill ${JSON.stringify(shown.pill)} overlaps ${JSON.stringify(o)}`,
    ).toBe(true);
  // Without frame generation the pill shows the shown rate alone, unmarked.
  await page.evaluate(() => {
    const r = window.harness.renderer as any;
    void r.configure({ ...r.settings, frameGen: 1, hud: false, comparison: false });
  });
  await expect.poll(async () => (await look()).text, { timeout: 8000 }).toMatch(/^\d+ fps$/);
  expect((await look()).marked).toBe(false);
  // The pill moves up once the HUD is gone (a 0.16 s transition of its top): polled until it has settled.
  await expect
    .poll(async () => (await look()).pill!.top - (await page.evaluate(() => ((window.harness.renderer as any).view.host as HTMLElement).getBoundingClientRect().top)), { timeout: 3000 })
    .toBeLessThan(14);
  expect(errors).toEqual([]);
});

test("disposing a renderer mid-interpolation leaves no animation-frame loop or frame callback running", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", frameGen: 3 }));
  await interpolating(page);
  const leaked = await page.evaluate(async () => {
    const r = window.harness.renderer as any;
    let ticks = 0;
    const tick = r.tick;
    r.tick = (now: number) => {
      ticks++;
      return tick(now);
    };
    r.dispose();
    const after = ticks;
    await new Promise((f) => setTimeout(f, 500));
    return { loop: r.raf, ticks: ticks - after, fg: !!r.fg };
  });
  expect(leaked).toEqual({ loop: 0, ticks: 0, fg: false });
  expect(errors).toEqual([]);
});

test("while interpolating, a snapshot is a decoded frame and a player resize redraws the canvas in the same task", async ({ page }) => {
  const errors = await open(page);
  // A 360p source, so the display size (and with it the canvas) follows the player's size.
  await page.evaluate(() => window.harness.stream(640, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", frameGen: 2, comparison: true }));
  await interpolating(page);
  const shot = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      captured: number[] = [],
      original = r.present.bind(r);
    r.present = (slot: any, now: number, fresh: boolean) => {
      if (r.snapshotRequest) captured.push(slot.k);
      return original(slot, now, fresh);
    };
    const blob: Blob | null = await r.snapshot();
    delete r.present;
    return { size: blob?.size ?? 0, type: blob?.type, ks: captured, waiting: !!r.snapshotRequest, comparison: r.plan.settings.comparison };
  });
  expect(shot.type).toBe("image/png");
  expect(shot.size).toBeGreaterThan(1000);
  expect(shot.waiting).toBe(false);
  // Taken from a decoded-frame slot (k = 0); the split comes back afterwards.
  expect(shot.ks.at(-1)).toBe(0);
  expect(shot.comparison).toBe(true);
  const resized = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      results: boolean[] = [];
    let redraws = 0;
    const present = r.present.bind(r),
      resizeOutput = r.resizeOutput.bind(r);
    r.present = (slot: any, now: number, fresh: boolean) => {
      if (!fresh) redraws++;
      return present(slot, now, fresh);
    };
    r.resizeOutput = () => {
      const width = r.view.canvas.width,
        before = redraws;
      resizeOutput();
      // The canvas was cleared by its new size: it must have been drawn again before this task ends.
      if (r.view.canvas.width !== width) results.push(redraws > before);
    };
    window.harness.resizePlayer(1280);
    await new Promise((f) => setTimeout(f, 800));
    window.harness.resizePlayer(800);
    await new Promise((f) => setTimeout(f, 800));
    delete r.present;
    delete r.resizeOutput;
    return { results, state: r.diagnostics.frameGen?.state };
  });
  expect(resized.results.length).toBeGreaterThan(0);
  expect(resized.results.every(Boolean)).toBe(true);
  expect(resized.state).toBe("interpolating");
  expect(errors).toEqual([]);
});

test("a neural engine interpolates its cleaned input without graphics errors", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(960, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "anime4k", quality: "fast", frameGen: 2, frameGenQuality: "balanced" }));
  await interpolating(page);
  const r = await record(page, 1500);
  expect(r.slots.length).toBeGreaterThan(30);
  expect(new Set(r.slots.map((s) => s.k))).toEqual(new Set([0, 1]));
  const state = await page.evaluate(() => ({
    state: window.harness.renderer!.diagnostics.state,
    algorithm: window.harness.renderer!.diagnostics.algorithm,
    work: window.harness.renderer!.diagnostics.work,
  }));
  expect(state).toMatchObject({ state: "active", algorithm: "anime4k" });
  // The working size stays at most 720p while frame generation is requested.
  expect(state.work![1]).toBeLessThanOrEqual(720);
  expect(errors).toEqual([]);
});

test("high-refresh displays run the requested multiplier: 60 fps at 4× is 240 fps on 240 Hz, and is capped on slower displays", async ({ page }) => {
  // Headless Chromium draws at 60 Hz, so the display rate is fixed here; the decision chain (measured source
  // rate, display rate, cap, hysteresis and delay) is the renderer's own. Pacing at 240 Hz is covered by the
  // unit tests (tests/unit/frame-pacing.test.ts) and was checked headed on a 240 Hz monitor (docs/TESTING.md).
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 60));
  const display = (hz: number) =>
    page.evaluate((hz) => {
      ((window.harness.renderer as any).constructor as { fixedDisplayHz: number }).fixedDisplayHz = hz;
    }, hz);
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", frameGen: 4 }));
  for (const [hz, multiplier, reason] of [
    [240, 4, undefined],
    [144, 2, "capped"],
    [120, 2, "capped"],
    [60, 1, "display"],
    [240, 4, undefined],
  ] as const) {
    await display(hz);
    await expect
      .poll(async () => {
        const s = await frameGen(page);
        return s && { hz: s.displayHz, multiplier: s.multiplier, reason: s.reason };
      }, { timeout: 20000 })
      .toEqual({ hz, multiplier, reason });
    const s = (await frameGen(page))!;
    expect(s.originalFps).toBeGreaterThan(45);
    if (multiplier > 1) {
      expect(s.state).toBe("interpolating");
      expect(s.latencyMs).toBeLessThanOrEqual(45);
    } else expect(s.state).toBe("bypassed");
  }
  expect(errors).toEqual([]);
});
