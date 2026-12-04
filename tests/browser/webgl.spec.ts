// G8 and G10: WebGL fallback recovery after a lost context, and explicit release of
// WebGL resources. WebGPU is hidden from these pages so the renderer takes its WebGL path; context loss and
// restoration are driven deterministically with WEBGL_lose_context.
import { test, expect, type Page } from "@playwright/test";

async function open(page: Page, { webgpu = false } = {}) {
  const errors: string[] = [],
    warnings: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "warning" || m.type() === "error") warnings.push(m.text());
  });
  if (!webgpu)
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined, configurable: true });
    });
  await page.goto("/tests/browser/renderer.html");
  await page.waitForFunction(() => !!window.harness);
  return { errors, warnings };
}
const state = (page: Page) => page.evaluate(() => window.harness.renderer?.diagnostics.state);
const decoded = (page: Page) => page.evaluate(() => window.harness.renderer!.diagnostics.decoded);
/** The renderer's current WebGL context and its WEBGL_lose_context extension. */
const loseContext = (page: Page, action: "loseContext" | "restoreContext") =>
  page.evaluate((a) => {
    const r = window.harness.renderer as any;
    (window as any).loser ??= r.webgl.gl.getExtension("WEBGL_lose_context");
    (window as any).loser[a]();
  }, action);

test("a lost WebGL context switches to native video, then recovers and enhances again when restored", async ({ page }) => {
  const { errors } = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await expect.poll(() => state(page)).toBe("active");
  expect(await page.evaluate(() => window.harness.renderer!.diagnostics.backend)).toMatch(/^WebGL/);
  await loseContext(page, "loseContext");
  await expect.poll(() => state(page)).toBe("waiting");
  const during = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      a = r.diagnostics.decoded;
    await new Promise((f) => setTimeout(f, 800));
    return { shown: r.view.canvasShown, processed: r.diagnostics.decoded - a, paused: window.harness.video.paused, message: r.diagnostics.message };
  });
  // No draws with the dead context, the native video keeps playing, and the message says what happens.
  expect(during).toMatchObject({ shown: false, processed: 0, paused: false });
  expect(during.message).toContain("Reconnecting");
  await loseContext(page, "restoreContext");
  await expect.poll(() => state(page)).toBe("active");
  const before = await decoded(page);
  await expect.poll(async () => (await decoded(page)) - before).toBeGreaterThan(5);
  expect(await page.evaluate(() => (window.harness.renderer as any).view.canvasShown)).toBe(true);
  expect(errors).toEqual([]);
});

test("a WebGL context that never comes back ends in an accurate graphics state without stopping playback", async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await expect.poll(() => state(page)).toBe("active");
  await loseContext(page, "loseContext");
  await expect.poll(() => state(page), { timeout: 10000 }).toBe("unavailable");
  const d = await page.evaluate(() => window.harness.renderer!.diagnostics);
  expect(d.reason).toBe("graphics");
  expect(d.message).toMatch(/did not come back/i);
  expect(d.message).not.toMatch(/\(\d{4,}\)/); // no raw GL error code
  expect(await page.evaluate(() => window.harness.video.paused)).toBe(false);
});

test("repeated WebGL starts and stops release every context instead of exhausting the browser's limit", async ({ page }) => {
  const { errors, warnings } = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  for (let i = 0; i < 24; i++) {
    await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
    await expect.poll(() => state(page)).toBe("active");
  }
  // Chrome warns "Too many active WebGL contexts. Oldest context will be lost." once 16 are alive.
  expect(warnings.filter((w) => /too many active webgl contexts/i.test(w))).toEqual([]);
  expect(await page.evaluate(() => (window.harness.renderer as any).webgl.gl.isContextLost())).toBe(false);
  expect(errors).toEqual([]);
});

test("a lost WebGPU device falls back to one WebGL engine and releases every WebGPU resource", async ({ page }) => {
  const { errors } = await open(page, { webgpu: true });
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "anime4k" }));
  await expect.poll(() => state(page), { timeout: 20000 }).toBe("active");
  await page.evaluate(() => (window.harness.renderer as any).device.destroy());
  await expect.poll(() => page.evaluate(() => window.harness.renderer!.diagnostics.backend)).toMatch(/^WebGL/);
  await expect.poll(() => state(page)).toBe("active");
  const r = await page.evaluate(() => {
    const x = window.harness.renderer as any;
    return {
      enhancement: !!x.enhancement,
      device: !!x.device,
      context: !!x.context,
      timer: !!x.timer,
      region: !!x.region,
      holding: !!x.releaseDevice,
      webgl: !!x.webgl,
      canvases: document.querySelectorAll("webscaly-player").length,
    };
  });
  expect(r).toEqual({ enhancement: false, device: false, context: false, timer: false, region: false, holding: false, webgl: true, canvases: 1 });
  const before = await decoded(page);
  await expect.poll(async () => (await decoded(page)) - before).toBeGreaterThan(5);
  expect(errors).toEqual([]);
});

test("a media event while a lost context is awaited does not start a second pipeline that the restore deadline then stops", async ({ page }) => {
  const { errors } = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial" }));
  await expect.poll(() => state(page)).toBe("active");
  await loseContext(page, "loseContext");
  await expect.poll(() => state(page)).toBe("waiting");
  // Players fire these on seeks, loops and source changes; each normally (re)starts an inactive renderer.
  const waiting = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      lost = r.webgl;
    for (const t of ["seeked", "play", "loadeddata"]) window.harness.video.dispatchEvent(new Event(t));
    // While the restore is awaited, nothing replaces the lost engine and the renderer keeps waiting.
    const seen = new Set<string>();
    let same = true;
    for (let i = 0; i < 10; i++) {
      await new Promise((f) => setTimeout(f, 50));
      seen.add(r.diagnostics.state);
      same &&= r.webgl === lost;
    }
    return { same, states: [...seen] };
  });
  expect(waiting).toEqual({ same: true, states: ["waiting"] });
  await loseContext(page, "restoreContext");
  await expect.poll(() => state(page)).toBe("active");
  // Past the 4 s restore deadline the restored renderer must still be enhancing.
  await page.waitForTimeout(4500);
  expect(await state(page)).toBe("active");
  const before = await decoded(page);
  await expect.poll(async () => (await decoded(page)) - before).toBeGreaterThan(5);
  expect(errors).toEqual([]);
});

/** Records which objects the renderer's current WebGL context deletes from now on. */
const watchDeletes = (page: Page) =>
  page.evaluate(() => {
    const w = (window.harness.renderer as any).webgl,
      gl = w.gl;
    const deleted = new Set<unknown>();
    (window as any).deleted = deleted;
    (window as any).objects = [w.program, w.prefilter, w.input, w.pre, w.framebuffer, w.vertices, ...w.shaders].filter(Boolean);
    (window as any).oldGl = gl;
    for (const m of ["deleteProgram", "deleteTexture", "deleteFramebuffer", "deleteBuffer", "deleteShader"]) {
      const f = gl[m].bind(gl);
      gl[m] = (o: unknown) => {
        deleted.add(o);
        return f(o);
      };
    }
  });
const allDeleted = (page: Page) =>
  page.evaluate(() => {
    const objects = (window as any).objects as unknown[],
      deleted = (window as any).deleted as Set<unknown>;
    return { objects: objects.length, missing: objects.filter((o) => !deleted.has(o)).length, lost: (window as any).oldGl.isContextLost() };
  });

test("WebGL 2 cleans the picture in a first pass into a framebuffer and presents it in a second", async ({ page }) => {
  const { errors, warnings } = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", deblock: 0.6, deband: 0.45, denoise: 0.3 }));
  await expect.poll(() => state(page)).toBe("active");
  const info = await page.evaluate(() => {
    const r = window.harness.renderer as any,
      w = r.webgl;
    return {
      backend: r.diagnostics.backend,
      key: r.diagnostics.messageKey,
      twoPass: !!w.prefilter && !!w.framebuffer && !!w.pre,
      preSize: w.preSize.join("x"),
      error: w.gl.getError(),
    };
  });
  expect(info).toEqual({ backend: "WebGL2", key: "status_webgl2_active", twoPass: true, preSize: "1280x720", error: 0 });
  const before = await decoded(page);
  await expect.poll(async () => (await decoded(page)) - before).toBeGreaterThan(5);
  // Deblock and loupe are uniform changes on the same objects.
  const same = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      w = r.webgl;
    await r.configure({ ...r.settings, deblock: 0.2 });
    r.setLoupe([0.5, 0.5, 0.2, 4]);
    await new Promise((f) => setTimeout(f, 300));
    return r.webgl === w && w.gl.getError() === 0;
  });
  expect(same).toBe(true);
  expect(warnings.filter((w) => /webgl|framebuffer|texture/i.test(w))).toEqual([]);
  expect(errors).toEqual([]);
});

test("WebGL 1 keeps the single pass", async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type === "webgl2" ? null : (get as any).call(this, type, ...rest);
    } as typeof get;
  });
  const { errors } = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", deblock: 0.6 }));
  await expect.poll(() => state(page)).toBe("active");
  const info = await page.evaluate(() => {
    const r = window.harness.renderer as any,
      w = r.webgl;
    return { backend: r.diagnostics.backend, key: r.diagnostics.messageKey, twoPass: !!w.prefilter || !!w.framebuffer, error: w.gl.getError() };
  });
  expect(info).toEqual({ backend: "WebGL", key: "status_webgl_active", twoPass: false, error: 0 });
  const before = await decoded(page);
  await expect.poll(async () => (await decoded(page)) - before).toBeGreaterThan(5);
  expect(errors).toEqual([]);
});

test("every WebGL 2 object is deleted on a resolution change, a crop change and dispose", async ({ page }) => {
  const { errors, warnings } = await open(page);
  await page.evaluate(() => window.harness.stream(1280, 30));
  await page.evaluate(() => window.harness.start({ algorithm: "spatial", deblock: 0.5 }));
  await expect.poll(() => state(page)).toBe("active");
  // A new source resolution rebuilds on a fresh canvas: all 10 objects of the old context (two programs,
  // four shaders, two textures, the framebuffer and the vertex buffer) are deleted.
  await watchDeletes(page);
  await page.evaluate(() => window.harness.resizeSource(960));
  await expect.poll(() => page.evaluate(() => window.harness.renderer!.diagnostics.source?.join("x"))).toBe("960x540");
  await expect.poll(() => state(page)).toBe("active");
  expect(await allDeleted(page)).toEqual({ objects: 10, missing: 0, lost: true });
  // The framebuffer texture follows the crop region in place (no new objects to leak).
  const crop = await page.evaluate(async () => {
    const r = window.harness.renderer as any,
      w = r.webgl,
      pre = w.pre;
    w.crop = { left: 0.1, top: 0.1, width: 0.5, height: 0.5 };
    await new Promise((f) => setTimeout(f, 300));
    return { same: w.pre === pre, size: w.preSize.join("x"), error: w.gl.getError() };
  });
  expect(crop).toEqual({ same: true, size: "480x270", error: 0 });
  await watchDeletes(page);
  await page.evaluate(() => window.harness.renderer!.dispose());
  expect(await allDeleted(page)).toEqual({ objects: 10, missing: 0, lost: true });
  expect(warnings.filter((w) => /too many active webgl contexts/i.test(w))).toEqual([]);
  expect(errors).toEqual([]);
});

test("WebGL 2 Deblock smooths compression blocks but keeps real edges", async ({ page }) => {
  const { errors } = await open(page);
  await page.evaluate(async () => {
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
  await expect.poll(() => state(page)).toBe("active");
  expect(await page.evaluate(() => window.harness.renderer!.diagnostics.backend)).toBe("WebGL2");
  const measure = (deblock: number) =>
    page.evaluate(async (deblock) => {
      const r = window.harness.renderer as any;
      await r.configure({ ...r.settings, deblock });
      await new Promise((f) => setTimeout(f, 200));
      const blob: Blob = await r.snapshot();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height),
        ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      const at = (x: number, y: number) => data[(Math.round(y) * width + Math.round(x)) * 4];
      let variation = 0;
      for (let y = height * 0.1; y < height * 0.9; y += 3)
        for (let x = width * 0.05; x < width * 0.7; x++) variation += (at(x + 1, y) - at(x, y)) ** 2;
      return { variation, edge: at(width * 0.95, height / 2) - at(width * 0.8, height / 2), error: r.webgl.gl.getError() };
    }, deblock);
  const off = await measure(0),
    on = await measure(1);
  expect(off.variation).toBeGreaterThan(0);
  expect(on.variation).toBeLessThan(off.variation * 0.8);
  expect(on.edge).toBeGreaterThan(200);
  expect(off.edge).toBeGreaterThan(200);
  expect(on.error).toBe(0);
  expect(errors).toEqual([]);
});
