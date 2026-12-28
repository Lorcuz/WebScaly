// Renderer lifecycle regressions found in the 0.5 audit. Each test drives the real
// VideoRenderer on a local procedural source through tests/browser/renderer.html.
import { test, expect, type Page } from "@playwright/test";

const active = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => window.harness.renderer?.diagnostics.state), {
      timeout: 20000,
    })
    .toBe("active");
async function open(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/tests/browser/renderer.html");
  await page.waitForFunction(() => !!window.harness);
  return errors;
}

// The slowdown check (0.7) only reports; "Lower quality" in the popup is the user's choice. These tests use a
// governor with 0.5 s windows (instead of 2 s) and inject skipped frames, so a slowdown shows within seconds.
async function skipFrames(page: Page, ms: number, options: { gpuMs: number | null; adjust?: boolean }) {
  return page.evaluate(
    async ({ ms, gpuMs, adjust }) => {
      const r = window.harness.renderer as any,
        engine = r.enhancement;
      r.governor = new r.governor.constructor(500);
      // A fixed GPU time (null: no timer, as on WebGL without timestamp queries).
      Object.defineProperty(r.diagnostics, "gpuMs", { configurable: true, get: () => gpuMs, set: () => {} });
      const t0 = performance.now();
      let at = 0;
      while (performance.now() - t0 < ms) {
        r.diagnostics.dropped += 12; // ~120 skipped a second against ~30 drawn: 80 % skipped
        if (adjust) await r.configure({ ...r.settings, strength: 0.3 + ((performance.now() / 100) % 5) / 10 });
        if (r.diagnostics.slowdown && !at) at = performance.now() - t0;
        await new Promise((f) => setTimeout(f, 100));
      }
      const toast = r.view.toastNode as HTMLElement;
      return {
        slowdown: !!r.diagnostics.slowdown,
        at,
        quality: r.settings.quality,
        running: r.diagnostics.quality,
        sameEngine: r.enhancement === engine,
        state: r.diagnostics.state,
        toast: toast.textContent ?? "",
      };
    },
    { ms, ...options },
  );
}

test("measures cadence bursts for the content hint: held drawings on twos, continuous motion, nothing across a seek", async ({ page }) => {
  const errors = await open(page);
  // A 24 fps source whose square moves every other frame (drawings on twos: 12 steps a second).
  await page.evaluate(() => window.harness.stream(1280, 24, 720, 2, 160));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", quality: "quality" }));
  await active(page);
  const watch = () =>
    page.evaluate(() => {
      const r = window.harness.renderer as any,
        labels: string[] = ((window as any).cadenceLabels = []);
      const observe = r.hint.observeCadence.bind(r.hint);
      r.hint.observeCadence = (c: string) => {
        labels.push(c);
        return observe(c);
      };
    });
  const labels = () => page.evaluate(() => [...(window as any).cadenceLabels] as string[]);
  await watch();
  // About one burst a second.
  await expect.poll(async () => (await labels()).filter((l) => l === "held").length, { timeout: 20000 }).toBeGreaterThanOrEqual(3);
  const drawn = await labels();
  expect(drawn.filter((l) => l === "continuous")).toEqual([]);
  // The same square moving every frame: continuous, never held.
  await page.evaluate(() => window.harness.stream(1280, 24, 720, 1, 160));
  await page.evaluate(() => ((window as any).cadenceLabels.length = 0));
  await expect.poll(async () => (await labels()).filter((l) => l === "continuous").length, { timeout: 20000 }).toBeGreaterThanOrEqual(3);
  expect((await labels()).filter((l) => l === "held")).toEqual([]);
  // A seek (or any reset) aborts the burst in progress; the next one starts after it.
  const aborted = await page.evaluate(() => {
    const r = window.harness.renderer as any;
    r.cadence.begin();
    r.reset();
    return r.cadence.active;
  });
  expect(aborted).toBe(false);
  const hint = await page.evaluate(() => (window.harness.renderer as any).diagnostics.hint);
  expect(["", "live", "animation"]).toContain(hint);
  expect(errors).toEqual([]);
});

test("a sustained slowdown is reported once and never lowers quality by itself", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", quality: "quality", adaptive: true }));
  await active(page);
  const result = await skipFrames(page, 7000, { gpuMs: null });
  expect(result.slowdown).toBe(true);
  // Only after three overloaded windows in a row (0.5 s each here).
  expect(result.at).toBeGreaterThanOrEqual(1400);
  expect(result.quality).toBe("quality");
  expect(result.running).toBe("quality");
  expect(result.sameEngine).toBe(true);
  expect(result.state).toBe("active");
  expect(result.toast).toContain("lower quality");
  expect(errors).toEqual([]);
});

test("frames skipped while a slider is being dragged never report a slowdown", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", quality: "quality", adaptive: true }));
  await active(page);
  const result = await skipFrames(page, 7000, { gpuMs: null, adjust: true });
  expect(result.slowdown).toBe(false);
  expect(result.quality).toBe("quality");
  expect(errors).toEqual([]);
});

test("frames skipped while the GPU is well below its budget never report a slowdown", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", quality: "quality", adaptive: true }));
  await active(page);
  // The live report: hundreds of frames skipped while the GPU took 0.7 ms of a 33 ms budget.
  const result = await skipFrames(page, 7000, { gpuMs: 0.7 });
  expect(result.slowdown).toBe(false);
  expect(errors).toEqual([]);
});

test("Lower quality on Spatial applies in place, without a rebuild, and clears the slowdown", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", quality: "quality", adaptive: true }));
  await active(page);
  const result = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      engine = r.enhancement;
    r.governor.slow = true;
    r.setSlowdown(true);
    const states = new Set<string>();
    await r.configure({ ...r.settings, quality: "balanced" });
    const t0 = performance.now();
    while (performance.now() - t0 < 1500) {
      states.add(r.diagnostics.state);
      await new Promise((f) => requestAnimationFrame(f));
    }
    return { sameEngine: r.enhancement === engine, states: [...states], quality: r.diagnostics.quality, slowdown: !!r.diagnostics.slowdown };
  });
  expect(result.sameEngine).toBe(true);
  expect(result.states).toEqual(["active"]);
  expect(result.quality).toBe("balanced");
  expect(result.slowdown).toBe(false);
  expect(errors).toEqual([]);
});

test("Lower quality on Anime4K rebuilds without showing a canvas that has no configured context", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  // Anime4K changes networks with quality, so this step needs a real rebuild.
  await page.evaluate(() => window.harness.start({ algorithm: "anime4k", quality: "quality", adaptive: true }));
  await active(page);
  const violations = await page.evaluate(async () => {
    const r = window.harness.renderer as any;
    r.setSlowdown(true);
    void r.configure({ ...r.settings, quality: "balanced" });
    let bad = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 4000) {
      if (r.view.canvasShown && !r.context && !r.webgl) bad++;
      await new Promise((f) => requestAnimationFrame(f));
    }
    return bad;
  });
  expect(violations).toBe(0);
  await active(page);
  expect(await page.evaluate(() => window.harness.renderer?.diagnostics.quality)).toBe("balanced");
  expect(await page.evaluate(() => !!window.harness.renderer?.diagnostics.slowdown)).toBe(false);
  expect(errors).toEqual([]);
});

test("cosmetic slider changes keep a reported slowdown", async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", adaptive: true }));
  await active(page);
  const slowdown = await page.evaluate(async () => {
    const r = window.harness.renderer as any;
    r.governor.slow = true;
    r.setSlowdown(true);
    await r.configure({ ...r.settings, brightness: 0.1, strength: 0.5 });
    return !!r.diagnostics.slowdown;
  });
  expect(slowdown).toBe(true);
});

test("lowering skip-above during playback applies immediately", async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.harness.stream(1920, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await active(page);
  await page.evaluate(async () => {
    const r = window.harness.renderer as any;
    await r.configure({ ...r.settings, skipAbove: 720 });
  });
  await expect
    .poll(() => page.evaluate(() => window.harness.renderer?.diagnostics.state))
    .toBe("skipped");
});

test("frames are not processed while the video element itself is fullscreen", async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await active(page);
  await page.click("#fullscreen-video");
  await page.waitForFunction(() => document.fullscreenElement === window.harness.video);
  const during = await page.evaluate(async () => {
    const r = window.harness.renderer!;
    await new Promise((f) => setTimeout(f, 300));
    const a = r.diagnostics.decoded;
    await new Promise((f) => setTimeout(f, 1000));
    return r.diagnostics.decoded - a;
  });
  expect(during).toBe(0);
  await page.evaluate(() => document.exitFullscreen());
  await page.waitForFunction(() => !document.fullscreenElement);
  await expect
    .poll(async () => {
      const a = await page.evaluate(() => window.harness.renderer!.diagnostics.decoded);
      await page.waitForTimeout(400);
      return (await page.evaluate(() => window.harness.renderer!.diagnostics.decoded)) - a;
    })
    .toBeGreaterThan(3);
});

test("a cross-origin video fails once and is not rebuilt on every play and seek", async ({ page }) => {
  await open(page);
  // localhost and 127.0.0.1 are different origins; the file has no CORS headers, so its frames are tainted.
  await page.evaluate(() => window.harness.file("http://localhost:5173/test-results/media/progressive.mp4"));
  const result = await page.evaluate(async () => {
    const h = window.harness;
    await h.start({ algorithm: "spatial" });
    const r = h.renderer as any;
    let inits = 0;
    const initialize = r.initialize.bind(r);
    r.initialize = (g: number) => {
      inits++;
      return initialize(g);
    };
    const t0 = performance.now();
    while (r.diagnostics.state !== "unavailable" && performance.now() - t0 < 10000)
      await new Promise((f) => setTimeout(f, 50));
    const failed = r.diagnostics.state;
    const before = inits;
    for (let i = 0; i < 4; i++) {
      h.video.pause();
      await h.video.play();
      h.video.currentTime = (i + 1) * 0.7;
      await new Promise((f) => h.video.addEventListener("seeked", f, { once: true }));
      await new Promise((f) => setTimeout(f, 150));
    }
    await r.configure({ ...r.settings, strength: 0.6 });
    await new Promise((f) => setTimeout(f, 300));
    return { failed, message: r.diagnostics.message, reason: r.diagnostics.reason, retries: inits - before, state: r.diagnostics.state };
  });
  expect(result.failed).toBe("unavailable");
  expect(result.reason).toBe("cross-origin");
  expect(result.message).toContain("cross-origin");
  expect(result.retries).toBe(0);
  expect(result.state).toBe("unavailable");
  // An explicit retry from the toolbar still tries again.
  const retried = await page.evaluate(async () => {
    const r = window.harness.renderer as any;
    let inits = 0;
    const initialize = r.initialize.bind(r);
    r.initialize = (g: number) => {
      inits++;
      return initialize(g);
    };
    r.view.actions.toggle();
    await new Promise((f) => setTimeout(f, 500));
    return inits;
  });
  expect(retried).toBeGreaterThan(0);
});

test("a resolution change during initialization rebuilds for the new size", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(640, 30));
  const source = await page.evaluate(async () => {
    const h = window.harness;
    // Deterministic race: the source grows while the first pipeline compiles, i.e. after the renderer has
    // read the video size but before it commits its surfaces.
    const proto = GPUDevice.prototype as any,
      compile = proto.createComputePipelineAsync;
    let resized = false;
    proto.createComputePipelineAsync = async function (...args: unknown[]) {
      if (!resized) {
        resized = true;
        h.resizeSource(1280);
        const t0 = performance.now();
        while (h.video.videoWidth !== 1280 && performance.now() - t0 < 3000)
          await new Promise((f) => setTimeout(f, 20));
      }
      return compile.apply(this, args);
    };
    try {
      await h.start({ algorithm: "spatial" });
    } finally {
      proto.createComputePipelineAsync = compile;
    }
    const r = h.renderer as any;
    const t0 = performance.now();
    while (performance.now() - t0 < 8000) {
      if (r.diagnostics.state === "active" && r.diagnostics.source?.[0] === 1280) break;
      await new Promise((f) => setTimeout(f, 50));
    }
    return { resized, source: r.diagnostics.source, video: h.video.videoWidth };
  });
  expect(source.resized).toBe(true);
  expect(source.video).toBe(1280);
  expect(source.source).toEqual([1280, 720]);
  expect(errors).toEqual([]);
});

test("the shared GPU device is reused across quick restarts and released once no renderer needs it", async ({ page }) => {
  test.setTimeout(60000);
  await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await active(page);
  const result = await page.evaluate(async () => {
    const h = window.harness;
    const first = (h.renderer as any).device as GPUDevice;
    h.renderer!.dispose();
    // A new renderer within the grace period (engine switch, SPA navigation) gets the same device.
    await new Promise((f) => setTimeout(f, 1000));
    await h.start({ algorithm: "spatial" });
    const t0 = performance.now();
    while ((h.renderer as any).diagnostics.state !== "active" && performance.now() - t0 < 10000)
      await new Promise((f) => setTimeout(f, 50));
    const second = (h.renderer as any).device as GPUDevice;
    const reused = first === second;
    h.renderer!.dispose();
    h.renderer = undefined;
    const lost = await Promise.race([
      second.lost.then((info) => info.reason as string),
      new Promise<string>((f) => setTimeout(() => f("still alive"), 20000)),
    ]);
    return { reused, lost };
  });
  expect(result.reused).toBe(true);
  expect(result.lost).toBe("destroyed");
});

test("a device without WebGPU or WebGL reports a graphics reason and keeps native playback", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined, configurable: true });
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, k: string, ...args: unknown[]) {
      return k.startsWith("webgl") ? null : Reflect.apply(original, this, [k, ...args]);
    } as typeof original;
  });
  await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await expect
    .poll(() => page.evaluate(() => window.harness.renderer?.diagnostics.state))
    .toBe("unavailable");
  expect(await page.evaluate(() => window.harness.renderer?.diagnostics.reason)).toBe("graphics");
  expect(await page.evaluate(() => window.harness.video.paused)).toBe(false);
});

test("a tab hidden for long releases its GPU pipeline and rebuilds it when shown again", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "anime4k" }));
  await active(page);
  const setHidden = (hidden: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await page.evaluate(() => {
    ((window.harness.renderer as any).constructor as { hiddenReleaseMs: number }).hiddenReleaseMs = 400;
  });
  await setHidden(true);
  await page.waitForTimeout(900);
  const hidden = await page.evaluate(() => {
    const r = window.harness.renderer as any;
    return { state: r.diagnostics.state, enhancement: !!r.enhancement, holding: !!r.releaseDevice, paused: window.harness.video.paused };
  });
  expect(hidden).toEqual({ state: "waiting", enhancement: false, holding: false, paused: false });
  await setHidden(false);
  await active(page);
  const before = await page.evaluate(() => window.harness.renderer!.diagnostics.decoded);
  await expect.poll(async () => (await page.evaluate(() => window.harness.renderer!.diagnostics.decoded)) - before).toBeGreaterThan(5);
  expect(errors).toEqual([]);
});

test("a renderer that starts while the tab is already hidden is released as well", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await active(page);
  await page.evaluate(() => {
    ((window.harness.renderer as any).constructor as { hiddenReleaseMs: number }).hiddenReleaseMs = 400;
    // Already in the background when the next renderer starts (e.g. global pause lifted from another tab).
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  });
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await page.waitForTimeout(900);
  const hidden = await page.evaluate(() => {
    const r = window.harness.renderer as any;
    return { state: r.diagnostics.state, enhancement: !!r.enhancement, holding: !!r.releaseDevice };
  });
  expect(hidden).toEqual({ state: "waiting", enhancement: false, holding: false });
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await active(page);
  expect(errors).toEqual([]);
});

test("a short tab switch keeps the pipeline", async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await active(page);
  const engine = await page.evaluate(() => {
    const r = window.harness.renderer as any;
    (window as any).kept = r.enhancement;
    const set = (h: boolean) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    set(true);
    return new Promise<boolean>((resolve) =>
      setTimeout(() => {
        set(false);
        resolve(r.enhancement === (window as any).kept);
      }, 500),
    );
  });
  expect(engine).toBe(true);
  await active(page);
});

/** Counts pipeline compilations on the shared device from now on (a parked renderer keeps the device). */
async function countCompiles(page: Page, ignore: string[] = []) {
  await page.evaluate((ignore) => {
    const d = (window.harness.renderer as any).device;
    (window as any).compiles = 0;
    if (d.__counting) return;
    d.__counting = true;
    for (const m of ["createComputePipelineAsync", "createComputePipeline", "createRenderPipelineAsync", "createRenderPipeline"]) {
      const f = d[m].bind(d);
      d[m] = (...a: unknown[]) => {
        if (!ignore.includes((a[0] as { label?: string } | undefined)?.label ?? "")) (window as any).compiles++;
        return f(...a);
      };
    }
  }, ignore);
}
const parkedState = (page: Page) =>
  page.evaluate(() => {
    const r = window.harness.renderer as any;
    return {
      state: r.diagnostics.state,
      key: r.diagnostics.messageKey,
      parked: !!r.diagnostics.parked,
      enhancement: !!r.enhancement,
      canvas: !!r.view.canvasShown,
    };
  });

test("a video paused for long releases its surfaces, keeps pipelines warm and comes back on play", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await active(page);
  await page.evaluate(() => (((window.harness.renderer as any).constructor as { pausedReleaseMs: number }).pausedReleaseMs = 400));
  // The content and cadence classifiers build lazily at the first sample, which a pause can beat: their
  // first build after resume is not a rebuild of the upscaler.
  await countCompiles(page, ["Content hint", "Cadence blocks"]);
  await page.evaluate(() => ((window as any).parkedDevice = (window.harness.renderer as any).device));
  await page.evaluate(() => window.harness.video.pause());
  // A short pause keeps everything.
  await page.waitForTimeout(150);
  expect((await parkedState(page)).enhancement).toBe(true);
  await expect.poll(() => parkedState(page)).toEqual({
    state: "waiting",
    key: "status_paused_released",
    parked: true,
    enhancement: false,
    canvas: false,
  });
  await page.evaluate(() => window.harness.video.play());
  await active(page);
  const resumed = await parkedState(page);
  expect(resumed).toMatchObject({ parked: false, enhancement: true, canvas: true });
  // The device and its compiled pipelines stayed warm: the rebuild compiled nothing, on the same device.
  expect(await page.evaluate(() => (window.harness.renderer as any).device === (window as any).parkedDevice)).toBe(true);
  expect(await page.evaluate(() => (window as any).compiles)).toBe(0);
  expect(errors).toEqual([]);
});

test("a seek, a snapshot or the loupe brings a released paused frame back", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.file("/test-results/media/progressive.mp4"));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await active(page);
  await page.evaluate(() => (((window.harness.renderer as any).constructor as { pausedReleaseMs: number }).pausedReleaseMs = 400));
  const park = async () => {
    await page.evaluate(() => {
      window.harness.video.pause();
      (window.harness.renderer as any).armPark();
    });
    await expect.poll(async () => (await parkedState(page)).parked).toBe(true);
  };
  await park();
  await page.evaluate(() => {
    const v = window.harness.video;
    v.currentTime = Math.min(v.duration - 0.1, v.currentTime + 0.5);
  });
  await active(page);
  expect(await page.evaluate(() => window.harness.video.paused)).toBe(true);
  await park();
  const blob = await page.evaluate(async () => {
    const b = await window.harness.renderer!.snapshot();
    return b ? b.size : 0;
  });
  expect(blob).toBeGreaterThan(1000);
  expect((await parkedState(page)).state).toBe("active");
  await park();
  await page.evaluate(() => (window.harness.renderer as any).setLoupe([0.5, 0.5, 0.2, 2]));
  await active(page);
  // While the loupe is in use the frame is not released again.
  await page.waitForTimeout(900);
  expect(await parkedState(page)).toMatchObject({ state: "active", parked: false });
  expect(errors).toEqual([]);
});

test("Picture-in-Picture pauses GPU work, reports it and resumes on return", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await active(page);
  const pip = (on: boolean) =>
    page.evaluate((on) => {
      const v = window.harness.video;
      Object.defineProperty(document, "pictureInPictureElement", { configurable: true, get: () => (on ? v : null) });
      v.dispatchEvent(new Event(on ? "enterpictureinpicture" : "leavepictureinpicture"));
    }, on);
  await pip(true);
  const inPip = await page.evaluate(async () => {
    const r = window.harness.renderer as any;
    let submits = 0;
    const queue = r.device.queue,
      submit = queue.submit.bind(queue);
    queue.submit = (...a: unknown[]) => {
      submits++;
      return submit(...a);
    };
    await new Promise((f) => setTimeout(f, 700));
    queue.submit = submit;
    return { state: r.diagnostics.state, key: r.diagnostics.messageKey, pip: r.diagnostics.pip, canvas: r.view.canvasShown, submits };
  });
  expect(inPip).toEqual({ state: "waiting", key: "status_pip", pip: true, canvas: false, submits: 0 });
  await pip(false);
  await active(page);
  expect(await page.evaluate(() => (window.harness.renderer as any).view.canvasShown)).toBe(true);
  // A long Picture-in-Picture session releases the pipeline, and returning rebuilds it.
  await page.evaluate(() => (((window.harness.renderer as any).constructor as { hiddenReleaseMs: number }).hiddenReleaseMs = 400));
  await pip(true);
  await expect.poll(() => page.evaluate(() => !!(window.harness.renderer as any).enhancement)).toBe(false);
  expect(await page.evaluate(() => (window.harness.renderer as any).diagnostics.messageKey)).toBe("status_pip");
  await pip(false);
  await active(page);
  // A renderer that starts while its video is already in Picture-in-Picture reports it at once.
  await pip(true);
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await expect.poll(() => page.evaluate(() => (window.harness.renderer as any).diagnostics.messageKey)).toBe("status_pip");
  await pip(false);
  await active(page);
  expect(errors).toEqual([]);
});

test("WebGPU Deblock smooths compression blocks but keeps real edges, with no GPU errors", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(async () => {
    // An 8×8-block picture with small steps between blocks (as heavy compression leaves), and a hard
    // black/white edge on the right.
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 360;
    const ctx = c.getContext("2d")!;
    for (let y = 0; y < 360; y += 8)
      for (let x = 0; x < 480; x += 8) {
        const v = Math.round(90 + (x / 480) * 60 + ((x / 8 + y / 8) % 2 ? 5 : -5));
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(x, y, 8, 8);
      }
    ctx.fillStyle = "#000";
    ctx.fillRect(480, 0, 80, 360);
    ctx.fillStyle = "#fff";
    ctx.fillRect(560, 0, 80, 360);
    const stream = c.captureStream(0),
      track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
    setInterval(() => track.requestFrame(), 33);
    const v = window.harness.video;
    v.srcObject = stream;
    await v.play();
  });
  await page.evaluate(() =>
    window.harness.start({ algorithm: "spatial", quality: "fast", strength: 0, denoise: 0, deband: 0, deblock: 0, vibrance: 0, contrast: 0, brightness: 0 }),
  );
  await active(page);
  const measure = (deblock: number) =>
    page.evaluate(async (deblock) => {
      const r = window.harness.renderer as any;
      (window as any).gpuErrors ??= 0;
      if (!r.device.__watched) {
        r.device.__watched = true;
        r.device.addEventListener("uncapturederror", () => (window as any).gpuErrors++);
      }
      await r.configure({ ...r.settings, deblock });
      await new Promise((f) => setTimeout(f, 200));
      const blob: Blob = await r.snapshot();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height),
        ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      const at = (x: number, y: number) => data[(Math.round(y) * width + Math.round(x)) * 4];
      // Step energy along rows inside the blocky area (away from its borders and the hard edge): a block
      // step of d levels counts d², the same change spread over a few pixels far less.
      let variation = 0;
      for (let y = height * 0.1; y < height * 0.9; y += 3)
        for (let x = width * 0.05; x < width * 0.7; x++) variation += (at(x + 1, y) - at(x, y)) ** 2;
      const black = at(width * 0.8, height / 2),
        white = at(width * 0.95, height / 2);
      // Width of the hard edge: pixels between clearly black and clearly white along the middle row.
      let ramp = 0;
      for (let x = Math.round(width * 0.8); x < width * 0.95; x++) {
        const v = at(x, height / 2);
        if (v > 40 && v < 215) ramp++;
      }
      return { variation, edge: white - black, ramp, width, size: `${width}x${height}`, gpuErrors: (window as any).gpuErrors as number };
    }, deblock);
  const off = await measure(0),
    on = await measure(1);
  expect(off.variation).toBeGreaterThan(0);
  expect(on.variation).toBeLessThan(off.variation * 0.8);
  expect(on.edge).toBeGreaterThan(200);
  expect(off.edge).toBeGreaterThan(200);
  // The hard edge stays as sharp as without Deblock (within one source pixel at the output scale).
  expect(on.ramp).toBeLessThanOrEqual(off.ramp + Math.ceil(on.width / 640));
  expect(on.gpuErrors).toBe(0);
  expect(errors).toEqual([]);
});

// 0.8.0 audit (Bug #1, trembling picture): a frame that cannot be read hid the canvas, and the next frame that
// could showed it again. Every success reset the failure count, so a decoder failing on alternate frames made
// the picture switch between enhanced and original on every frame, forever.
for (const frameGen of [1, 2] as const)
  test(`frames that fail now and then keep the enhanced picture on screen (frame generation ${frameGen}×)`, async ({ page }) => {
    await page.addInitScript(() => {
      const Original = VideoFrame,
        w = window as unknown as { flap: "off" | "alternate" | "all"; frames: number };
      w.flap = "off";
      w.frames = 0;
      window.VideoFrame = new Proxy(Original, {
        construct(target, args) {
          const n = w.frames++;
          if (args[0] instanceof HTMLVideoElement && (w.flap === "all" || (w.flap === "alternate" && n % 2)))
            throw new DOMException("Decoder frame unavailable", "InvalidStateError");
          return Reflect.construct(target, args);
        },
      });
    });
    const errors = await open(page);
    await page.evaluate(() => window.harness.stream(1280, 30));
    await page.evaluate((frameGen) => window.harness.start({ algorithm: "spatial", frameGen }), frameGen);
    await active(page);
    // Counts every change of the canvas between shown and hidden, and every canvas replacement.
    await page.evaluate(() => {
      const r = window.harness.renderer as any,
        root = r.view.host.shadowRoot as ShadowRoot,
        w = window as any;
      w.flips = 0;
      w.replaced = 0;
      let shown = r.view.canvas.style.display;
      new MutationObserver((records) => {
        for (const m of records) {
          if (m.type === "childList" && [...m.addedNodes].some((n) => n instanceof HTMLCanvasElement)) w.replaced++;
          const now = r.view.canvas.style.display;
          if (now !== shown) {
            shown = now;
            w.flips++;
          }
        }
      }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] });
    });
    await page.evaluate(() => ((window as any).flap = "alternate"));
    await page.waitForTimeout(2500);
    const flapping = await page.evaluate(() => {
      const w = window as any,
        r = window.harness.renderer as any;
      return { flips: w.flips, replaced: w.replaced, frames: w.frames, state: r.diagnostics.state, shown: r.view.canvas.style.display };
    });
    expect(flapping.frames).toBeGreaterThan(40);
    expect(flapping).toMatchObject({ flips: 0, replaced: 0, state: "active", shown: "block" });
    // Frames that keep failing still bring the original back.
    await page.evaluate(() => ((window as any).flap = "all"));
    await expect
      .poll(() => page.evaluate(() => (window.harness.renderer as any).view.canvas.style.display), { timeout: 3000 })
      .toBe("none");
    expect(errors).toEqual([]);
  });

// 0.8.0 audit: holding "show original" on a paused video long enough for its surfaces to be released left the
// canvas hidden after release (only play, a seek or the loupe rebuilt it).
test("releasing show original rebuilds a paused video whose surfaces were released meanwhile", async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await active(page);
  await page.evaluate(() => {
    const r = window.harness.renderer as any;
    r.constructor.pausedReleaseMs = 300;
    r.setOriginal(true);
    window.harness.video.pause();
  });
  await expect
    .poll(() => page.evaluate(() => !!window.harness.renderer?.diagnostics.parked), { timeout: 5000 })
    .toBe(true);
  await page.evaluate(() => (window.harness.renderer as any).setOriginal(false));
  await active(page);
  await expect
    .poll(() => page.evaluate(() => (window.harness.renderer as any).view.canvas.style.display), { timeout: 5000 })
    .toBe("block");
  await page.evaluate(() => ((window.harness.renderer as any).constructor.pausedReleaseMs = 30_000));
  expect(errors).toEqual([]);
});
