import {
  test,
  expect,
  chromium,
  type BrowserContext,
  type Worker,
  type Page,
} from "@playwright/test";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { DEFAULTS, EMPTY, type Settings } from "../../src/shared/settings";
import { pick } from "./dropdown";
import sharp from "sharp";
let context: BrowserContext, worker: Worker, id: string;
const origin = "http://127.0.0.1",
  url = origin + ":5173/tests/browser/fixture.html";
async function configure(s: Settings = DEFAULTS, embedded = false) {
  await worker.evaluate(
    async (c) => {
      await chrome.storage.local.set({ webscalyConfig: c });
    },
    {
      ...EMPTY,
      sites: [
        { origin, subdomains: false, settings: s },
        ...(embedded
          ? [{ origin: "http://localhost", subdomains: false, settings: s }]
          : []),
      ],
    },
  );
}
async function fixture(record = false) {
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(
    (record) => window.fixture.create(30, 640, record),
    record,
  );
  return page;
}
async function options(page?: Page) {
  page ??= await context.newPage();
  await page.goto(`chrome-extension://${id}/options.html`);
  return page;
}
test.beforeAll(async () => {
  const directory = resolve("test-results/extension");
  await mkdir(directory, { recursive: true });
  await mkdir(resolve("test-results/ui"), { recursive: true });
  // WEBSCALY_EXTENSION_DIR runs the same checks against an unpacked release ZIP (default: the dist build).
  await cp(process.env.WEBSCALY_EXTENSION_DIR ?? "dist", directory, { recursive: true });
  const m = JSON.parse(
    await readFile(resolve(directory, "manifest.json"), "utf8"),
  );
  // Static loopback grants exercise injected extension code. Native approval callbacks are unit-tested separately.
  m.host_permissions = [
    "http://127.0.0.1/*",
    "http://localhost/*",
    "http://plain.webscaly.test/*",
  ];
  await writeFile(resolve(directory, "manifest.json"), JSON.stringify(m));
  context = await chromium.launchPersistentContext(
    await mkdtemp(resolve("test-results/extension-profile-")),
    {
      channel: "chromium",
      headless: true,
      viewport: { width: 1280, height: 900 },
      args: [
        `--disable-extensions-except=${directory}`,
        `--load-extension=${directory}`, "--lang=en-US",
        // A non-loopback name, so the page is not a secure context.
        "--host-resolver-rules=MAP plain.webscaly.test 127.0.0.1",
      ],
    },
  );
  worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  id = new URL(worker.url()).host;
});
test.afterAll(async () => context?.close());
test.beforeEach(async () => {
  await worker.evaluate(async (c) => {
    await chrome.storage.local.set({ webscalyConfig: c });
  }, EMPTY);
});
test("approval is required and all player UI starts hidden", async () => {
  const page = await fixture();
  await expect(page.locator("webscaly-player")).toHaveCount(0);
  await configure();
  await expect(page.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await expect(page.locator('iframe[title^="WebScaly"]')).toHaveCount(0);
  await expect(page.locator("webscaly-player output")).toBeHidden();
  await page.close();
});
test("settings persist, revocation removes processing immediately and after refresh, reapproval works", async () => {
  await configure();
  const page = await fixture(true),
    settings = await options();
  await expect(page.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await pick(settings.getByRole("combobox", { name: "Editing profile" }), origin);
  await settings.getByRole("radio", { name: /^Anime4K/ }).check();
  await expect
    .poll(() =>
      worker.evaluate(
        async () =>
          (
            (await chrome.storage.local.get("webscalyConfig"))
              .webscalyConfig as any
          ).sites[0].settings.algorithm,
      ),
    )
    .toBe("anime4k");
  await settings.reload();
  await pick(settings.getByRole("combobox", { name: "Editing profile" }), origin);
  await expect(
    settings.getByRole("radio", { name: /^Anime4K/ }),
  ).toBeChecked();
  await settings.getByRole("button", { name: "Websites" }).click();
  await settings
    .getByRole("button", { name: "Remove 127.0.0.1", exact: true })
    .click();
  await settings.getByRole("button", { name: "Remove website", exact: true }).click();
  await expect(page.locator("webscaly-player")).toHaveCount(0);
  expect(
    await page.locator("video").evaluate((v: HTMLVideoElement) => v.paused),
  ).toBe(false);
  await page.reload();
  await page.click("#play");
  await expect(page.locator("webscaly-player")).toHaveCount(0);
  await configure();
  await expect(page.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await page.close();
  await settings.close();
});
test("controls frames never post to a document that is not the extension page", async () => {
  await configure({ ...DEFAULTS, controls: true, comparison: false });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(url);
  await page.evaluate(() => window.fixture.create(30, 640, false));
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const iframe = page.locator('iframe[title="WebScaly video controls"]');
  await expect(iframe).toBeVisible();
  // Settings changes, a second frame appearing, and a container move that
  // reloads the frame: each used to post while the frame held about:blank.
  await configure({ ...DEFAULTS, controls: true, comparison: true });
  await expect(page.locator('iframe[title="WebScaly comparison"]')).toBeVisible();
  await page.evaluate(() => {
    const frame = document.querySelector('iframe[title="WebScaly video controls"]')!;
    const holder = document.createElement("div");
    document.body.append(holder);
    holder.append(frame);
  });
  await configure({ ...DEFAULTS, controls: true, comparison: false, hud: true });
  await page.waitForTimeout(1200);
  await expect(page.locator("webscaly-player output")).toBeVisible();
  expect(problems.filter((t) => /postMessage|target origin|origin/i.test(t))).toEqual([]);
  await page.close();
});
test("a control frame the page moves is sent no state until it announces itself again", async () => {
  await configure({ ...DEFAULTS, controls: true, comparison: false });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(url);
  await page.evaluate(() => window.fixture.create(30, 640, false));
  await expect(page.locator('iframe[title="WebScaly video controls"]')).toBeVisible();
  // A frame the page moves reloads into about:blank, in the page's own origin. A
  // settings change that lands before the overlay's next layout pass used to be
  // posted into that blank document (about one run in eight). The window is a few
  // milliseconds wide, so the move-then-change sequence is repeated.
  const comparison = page.locator('iframe[title="WebScaly comparison"]');
  for (let i = 0; i < 20; i++) {
    await configure({ ...DEFAULTS, controls: true, comparison: true });
    await expect(comparison).toBeVisible();
    await page.evaluate(() => {
      const frame = document.querySelector('iframe[title="WebScaly video controls"]')!;
      const holder = document.createElement("div");
      document.body.append(holder);
      holder.append(frame);
    });
    await configure({ ...DEFAULTS, controls: true, comparison: false, hud: true });
    await expect(comparison).toHaveCount(0);
  }
  await page.waitForTimeout(1200);
  await expect(page.locator("webscaly-player output")).toBeVisible();
  expect(problems.filter((t) => /postMessage|target origin|origin/i.test(t))).toEqual([]);
  await page.close();
});
test("a page cannot forge toolbar commands", async () => {
  await configure({ ...DEFAULTS, controls: true });
  const page = await fixture();
  const controls = page.frameLocator('iframe[title="WebScaly video controls"]'),
    hud = page.locator("webscaly-player output");
  await expect(controls.getByRole("button", { name: "Enhance this video" })).toBeVisible();
  await expect(hud).toBeHidden();
  // The page can read the token from the frame's address and name that frame as the sender.
  await page.locator('iframe[title="WebScaly video controls"]').evaluate((frame: HTMLIFrameElement) => {
    const src = new URL(frame.src);
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "webscaly:ui", token: new URLSearchParams(src.hash.slice(1)).get("token"), action: "hud" },
        origin: `${src.protocol}//${src.host}`,
        source: frame.contentWindow,
      }),
    );
  });
  await page.waitForTimeout(1000);
  await expect(hud).toBeHidden();
  // The real button still works.
  await controls.getByRole("button", { name: "HUD", exact: true }).click();
  await expect(hud).toBeVisible();
  await page.close();
});
test("isolated controls and slider preserve playback and capture-phase native handlers", async () => {
  await configure({ ...DEFAULTS, controls: true, comparison: true });
  const page = await fixture();
  await expect(page.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await page.evaluate(() => {
    (window as any).nativeEvents = 0;
    for (const name of ["pointerdown", "click", "keydown"])
      document.addEventListener(
        name,
        () => {
          (window as any).nativeEvents++;
        },
        true,
      );
  });
  const controls = page.frameLocator('iframe[title="WebScaly video controls"]'),
    compare = page.frameLocator('iframe[title="WebScaly comparison"]');
  await expect(
    controls.getByRole("button", { name: "Enhance this video" }),
  ).toBeVisible();
  await controls.getByRole("button", { name: "HUD", exact: true }).click();
  await expect(page.locator("webscaly-player output")).toBeVisible();
  // The controls frame is sized to its toolbar, so no transparent band covers the video.
  const frameBox = (await page
    .locator('iframe[title="WebScaly video controls"]')
    .boundingBox())!;
  const videoBox = (await page.locator("video").boundingBox())!,
    toolbar = await controls
      .locator("main")
      .evaluate((e) => e.getBoundingClientRect());
  expect(frameBox.height).toBeLessThan(60);
  expect(Math.abs(frameBox.width - toolbar.width)).toBeLessThan(2);
  expect(Math.abs(frameBox.height - toolbar.height)).toBeLessThan(2);
  expect(frameBox.width).toBeLessThan(videoBox.width);
  // The upscaler and quality menus are WebScaly's own dropdowns (no native select). While one is open its frame
  // grows below the bar by the menu; the bar and the comparison slider beside it stay where they are; closed
  // again, the frame is the bar's size.
  await expect(controls.locator("select")).toHaveCount(0);
  const toolbarFrame = page.locator('iframe[title="WebScaly video controls"]'),
    compareFrame = page.locator('iframe[title="WebScaly comparison"]');
  const compareBefore = (await compareFrame.boundingBox())!;
  const quality = controls.getByRole("combobox", { name: "Video quality", exact: true });
  // The trigger shows the chosen option (hidden copies of the others only size it).
  await expect(controls.getByRole("combobox", { name: "Upscaler", exact: true }).locator(".current")).toHaveText("Spatial");
  await quality.click();
  const menu = controls.getByRole("listbox", { name: "Video quality", exact: true });
  await expect(menu).toBeVisible();
  await expect.poll(async () => (await toolbarFrame.boundingBox())!.height).toBeGreaterThan(frameBox.height + 60);
  const grown = (await toolbarFrame.boundingBox())!;
  expect(Math.abs(grown.y - frameBox.y)).toBeLessThan(1);
  expect(Math.abs(grown.x - frameBox.x)).toBeLessThan(1);
  expect(Math.abs((await compareFrame.boundingBox())!.y - compareBefore.y)).toBeLessThan(1);
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.y).toBeGreaterThan(frameBox.y + toolbar.height - 1);
  await page.screenshot({ path: "test-results/ui/toolbar-menu.png", clip: { x: grown.x - 20, y: grown.y - 10, width: grown.width + 40, height: grown.height + 20 } });
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(grown.y + grown.height + 1);
  await menu.getByRole("option", { name: "Fast", exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(quality).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await toolbarFrame.boundingBox())!.height).toBeLessThan(frameBox.height + 2);
  await expect
    .poll(() => worker.evaluate(async () => ((await chrome.storage.local.get("webscalyConfig")).webscalyConfig as any).sites[0].settings.quality))
    .toBe("fast");
  // Escape closes a menu without a change and gives the frame back.
  await quality.click();
  await expect(menu).toBeVisible();
  await quality.press("Escape");
  await expect(menu).toBeHidden();
  await expect.poll(async () => (await toolbarFrame.boundingBox())!.height).toBeLessThan(frameBox.height + 2);
  const slider = compare.getByRole("slider");
  await slider.focus();
  await slider.press("End");
  await expect
    .poll(() =>
      worker.evaluate(
        async () =>
          (
            (await chrome.storage.local.get("webscalyConfig"))
              .webscalyConfig as any
          ).sites[0].settings.split,
      ),
    )
    .toBe(1);
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2, {
    steps: 12,
  });
  await page.mouse.up();
  await expect
    .poll(() =>
      worker.evaluate(
        async () =>
          (
            (await chrome.storage.local.get("webscalyConfig"))
              .webscalyConfig as any
          ).sites[0].settings.split,
      ),
    )
    .toBeLessThan(0.4);
  expect(await page.evaluate(() => (window as any).nativeEvents)).toBe(0);
  expect(
    await page.locator("video").evaluate((v: HTMLVideoElement) => v.paused),
  ).toBe(false);
  await expect(page.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await expect(compare.getByRole("slider")).toBeVisible();
  await page.close();
});
test("enhancement preserves the complete native Chrome control row", async () => {
  await configure({ ...DEFAULTS, enabled: false });
  const page = await fixture(true);
  await page.locator("video").evaluate((video: HTMLVideoElement) => video.pause());
  await page.locator("video").hover();
  const box = (await page.locator("video").boundingBox())!;
  const pixels = async () =>
    sharp(
      await page.screenshot({
        clip: { x: box.x + 12, y: box.y + box.height - 67, width: 220, height: 18 },
      }),
    ).removeAlpha().raw().toBuffer();
  const original = await pixels();
  const bright = (data: Buffer) => {
    let count = 0;
    for (let i = 0; i < data.length; i += 3)
      if (data[i] > 225 && data[i + 1] > 225 && data[i + 2] > 225) count++;
    return count;
  };
  expect(bright(original)).toBeGreaterThan(5);
  await configure();
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  await page.locator("video").hover();
  const enhanced = await pixels();
  expect(bright(enhanced)).toBeGreaterThanOrEqual(bright(original) * 0.8);
  const difference = original.reduce((sum, value, i) => sum + Math.abs(value - enhanced[i]), 0) / original.length;
  expect(difference).toBeLessThan(3);
  await page.close();
});

test("enhancement preserves the visible native JW/Vixcloud toolbar and captions", async () => {
  await configure({ ...DEFAULTS, controls: true, comparison: true });
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:5173/tests/browser/players.html?player=jw");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  await page.click("#play");
  await expect(page.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  const pixels = async (selector: string) => {
    const box = (await page.locator(selector).boundingBox())!;
    return (
      await sharp(
        await page.screenshot({
          clip: {
            x: box.x + box.width - 30,
            y: box.y + 8,
            width: 10,
            height: 10,
          },
        }),
      ).stats()
    ).channels.map((c) => c.mean);
  };
  const nativeVisible = async () => {
    const toolbar = await pixels(".native-controls");
    expect(toolbar[0]).toBeGreaterThan(200);
    expect(toolbar[1]).toBeLessThan(100);
    const captions = await pixels(".jw-captions");
    expect(captions[0]).toBeGreaterThan(200);
    expect(captions[1]).toBeGreaterThan(150);
  };
  await nativeVisible();
  await page.click("#native-pause");
  expect(
    await page.locator("video").evaluate((v: HTMLVideoElement) => v.paused),
  ).toBe(true);
  await page
    .frameLocator('iframe[title="WebScaly video controls"]')
    .getByRole("button", { name: "HUD", exact: true })
    .click();
  await nativeVisible();
  await page.click("#native-pause");
  expect(
    await page.locator("video").evaluate((v: HTMLVideoElement) => v.paused),
  ).toBe(false);
  await page.click("#fullscreen");
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await nativeVisible();
  await page.keyboard.press("Escape");
  await page.close();
});

for (const kind of ["jw", "videojs", "plyr", "hls", "dash"])
  test(`${kind} player enhances native video through pause, seek and fullscreen`, async () => {
    await configure({ ...DEFAULTS, controls: true, comparison: true });
    const page = await context.newPage();
    await page.goto(
      `http://127.0.0.1:5173/tests/browser/players.html?player=${kind}`,
    );
    await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
    await page.click("#play");
    await expect(page.locator("webscaly-player")).toHaveAttribute(
      "data-state",
      "active",
    );
    await expect
      .poll(async () =>
        Number(
          await page.locator("webscaly-player").getAttribute("data-output-fps"),
        ),
      )
      .toBeGreaterThan(5);
    const video = page.locator("video");
    await video.evaluate((v: HTMLVideoElement) => {
      v.pause();
      v.currentTime = 1;
    });
    await expect(page.locator("webscaly-player")).toHaveAttribute(
      "data-state",
      "active",
    );
    const controls = page.frameLocator(
      'iframe[title="WebScaly video controls"]',
    );
    await controls.getByRole("button", { name: "HUD", exact: true }).click();
    expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    await video.evaluate((v: HTMLVideoElement) => v.play());
    await page.click("#fullscreen");
    await expect
      .poll(() => page.evaluate(() => !!document.fullscreenElement))
      .toBe(true);
    await expect(
      controls.getByRole("button", { name: "HUD", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("webscaly-player")).toHaveAttribute(
      "data-state",
      "active",
    );
    await page.close();
  });
test("a player host alone cannot process a frame under an unapproved parent", async () => {
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    {
      ...EMPTY,
      sites: [
        { origin: "http://localhost", subdomains: false, settings: DEFAULTS },
      ],
    },
  );
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(() => {
    const f = document.createElement("iframe");
    f.src = "http://localhost:5173/tests/browser/fixture.html";
    f.width = "1000";
    f.height = "600";
    document.body.prepend(f);
  });
  await page.frameLocator("iframe").locator("#play").click();
  await expect(
    page.frameLocator("iframe").locator("webscaly-player"),
  ).toHaveCount(0);
  await page.close();
});
test("parent revocation stops approved cross-origin players while retaining the player profile", async () => {
  await configure(DEFAULTS, true);
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(() => {
    const f = document.createElement("iframe");
    f.src = "http://localhost:5173/tests/browser/fixture.html";
    f.width = "1000";
    f.height = "600";
    document.body.prepend(f);
  });
  const frame = page.frameLocator("iframe");
  await frame.locator("#play").click();
  await expect(frame.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  const settings = await options();
  await settings.evaluate(
    (origin) => chrome.runtime.sendMessage({ type: "webscaly:remove", origin }),
    origin,
  );
  await expect(frame.locator("webscaly-player")).toHaveCount(0);
  expect(
    await worker.evaluate(async () =>
      (
        (await chrome.storage.local.get("webscalyConfig")).webscalyConfig as any
      ).sites.map((s: any) => s.origin),
    ),
  ).toEqual(["http://localhost"]);
  await page.reload();
  await page.evaluate(() => {
    const f = document.createElement("iframe");
    f.src = "http://localhost:5173/tests/browser/fixture.html";
    f.width = "1000";
    f.height = "600";
    document.body.prepend(f);
  });
  await page.frameLocator("iframe").locator("#play").click();
  await expect(
    page.frameLocator("iframe").locator("webscaly-player"),
  ).toHaveCount(0);
  await page.close();
  await settings.close();
});
test("dynamic source replacement, fullscreen, removal and open Shadow DOM stay bounded", async () => {
  await configure({ ...DEFAULTS, controls: true });
  const page = await fixture();
  await expect(page.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await page.evaluate(() => window.fixture.create(60, 1280));
  await expect(page.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await page.click("#fullscreen");
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await expect(
    page
      .frameLocator('iframe[title="WebScaly video controls"]')
      .getByRole("button", { name: "HUD" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const e = document.createElement("div");
    document.querySelector(".player")!.append(e);
    e.attachShadow({ mode: "open" }).append(document.querySelector("video")!);
  });
  await expect(page.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await page.locator("video").evaluate((v) => v.remove());
  await expect(page.locator("webscaly-player")).toHaveCount(0);
  await expect(page.locator('iframe[title^="WebScaly"]')).toHaveCount(0);
  await page.close();
});
test("popup is compact, options are keyboard accessible and old generation options are absent", async () => {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`chrome-extension://${id}/popup.html`);
  await expect(page.getByRole("heading", { name: "WebScaly" })).toBeVisible();
  const size = await page.locator("main.popup").evaluate((e) => ({
    width: e.getBoundingClientRect().width,
    height: e.getBoundingClientRect().height,
    scroll: e.scrollHeight > e.clientHeight,
  }));
  expect(size.width).toBe(360);
  expect(size.height).toBeLessThanOrEqual(600);
  expect(size.scroll).toBe(false);
  await page.getByRole("button", { name: "Settings" }).focus();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page
    .locator("main.popup")
    .screenshot({
      animations: "disabled",
      path: "test-results/ui/popup-access-off.png",
    });
  await page.setViewportSize({ width: 1904, height: 913 });
  await options(page);
  await page.screenshot({
    animations: "disabled",
    path: "test-results/ui/settings.png",
    fullPage: true,
  });
  await page.getByRole("slider", { name: "Vibrance" }).focus();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  // Keyboard help survives the scroll that focusing brings, but scrolling its control off screen hides it (here
  // inside the settings column, the only part of this wide page that scrolls; the wheel over the preview moves it).
  await page.getByRole("slider", { name: "Contrast" }).focus();
  await expect(page.getByRole("tooltip")).toBeVisible();
  const preview = (await page.locator(".enh-stage .frame").boundingBox())!;
  await page.mouse.move(preview.x + 40, preview.y + 40);
  await page.mouse.wheel(0, -4000);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await options(page);
  for (const section of ["Websites", "Presets", "Behavior", "Diagnostics", "About"]) {
    await page.getByRole("button", { name: section }).click();
    await expect(
      page.getByRole("heading", { name: section, exact: true }),
    ).toBeVisible();
  }
  await expect(page.getByText("Frame Generation", { exact: true })).toHaveCount(
    0,
  );
  expect(errors).toEqual([]);
  await page.close();
});

test("technical help waits for hover, stays readable and dismisses with Escape", async () => {
  const page = await options();
  // The Colour sliders sit below the fold: scroll first, as a reader would, since scrolling hides hover help.
  const vibrance = page.getByRole("slider", { name: "Vibrance" });
  await vibrance.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  await vibrance.hover();
  await page.waitForTimeout(350);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  const tip = page.getByRole("tooltip");
  await expect(tip).toBeVisible();
  const box = await tip.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(240);
  expect(box!.height).toBeLessThan(80);
  await tip.hover();
  await expect(tip).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await page.getByRole("button", { name: "Websites" }).hover();
  await page.waitForTimeout(800);
  await expect(tip).toHaveCount(0);
  await page.close();
});

test("About keeps donations opt-in and contacts local until followed", async () => {
  const page = await options();
  const externalRequests: string[] = [];
  page.on("request", (request) => {
    if (/^https?:/.test(request.url())) externalRequests.push(request.url());
  });
  await page.getByRole("button", { name: "About", exact: true }).click();
  await expect(page.getByLabel("Editing profile")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: /lorcuz@webscaly.com/ }),
  ).toHaveAttribute("href", "mailto:lorcuz@webscaly.com");
  await expect(page.getByRole("link", { name: /Discord/ })).toHaveAttribute(
    "href",
    "https://discord.com/users/754255237195235369",
  );
  const kofi = page.getByRole("link", { name: /Support WebScaly on Ko-fi/ });
  await expect(kofi).toHaveAttribute("href", "https://ko-fi.com/lorcuz");
  await expect(kofi).toHaveAttribute("target", "_blank");
  await expect(kofi).toHaveAttribute("rel", "noopener noreferrer");
  await expect(page.locator('img[src*="paypal"], .qr-window')).toHaveCount(0);
  await expect(page.locator(".italy-flag")).toHaveJSProperty("complete", true);
  expect(
    await page
      .locator(".italy-flag")
      .evaluate((e) => (e as HTMLImageElement).naturalWidth),
  ).toBeGreaterThan(0);
  await expect(page.getByText("by Lorenzo Gresio", { exact: true })).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: "test-results/ui/about.png",
    fullPage: true,
  });
  await kofi.focus();
  await expect(kofi).toBeFocused();
  expect(externalRequests).toEqual([]);
  await page.close();
});

test("Settings keeps a large preview in place while only the settings column scrolls, and links to webscaly.com in new tabs", async () => {
  const page = await context.newPage();
  const errors: string[] = [],
    externalRequests: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => /^https?:/.test(r.url()) && externalRequests.push(r.url()));
  await page.setViewportSize({ width: 1920, height: 1000 });
  await options(page);
  const stage = page.locator(".enh-stage"),
    controls = page.locator(".enh-controls"),
    frame = page.locator(".enh-stage .frame"),
    head = page.locator(".page-head");
  // Measure once the page's entrance animation has finished.
  await page.locator(".page").evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
  // Wide: the settings in a column on the left, a large 16:9 preview on the right.
  const [s, c, f, h] = [(await stage.boundingBox())!, (await controls.boundingBox())!, (await frame.boundingBox())!, (await head.boundingBox())!];
  expect(s.x).toBeGreaterThan(c.x + c.width - 1);
  // The settings come first in reading and tab order.
  expect(await page.evaluate(() => !!(document.querySelector(".enh-controls")!.compareDocumentPosition(document.querySelector(".enh-stage")!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  expect(f.width).toBeGreaterThan(900);
  expect(Math.abs(f.height - (f.width * 9) / 16)).toBeLessThan(2);
  // One picture only: the cards and sliders carry no example images of their own.
  await expect(page.locator(".showcase, .mode-card canvas, .mode-card img, .row canvas")).toHaveCount(0);
  // The page fits the window: the title, picker and preview stay put, and the wheel anywhere scrolls the column.
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1)).toBe(true);
  expect(await controls.evaluate((e) => e.scrollHeight > e.clientHeight + 200)).toBe(true);
  await page.mouse.move(f.x + f.width / 3, f.y + f.height / 2);
  await page.mouse.wheel(0, 1200);
  await expect.poll(() => controls.evaluate((e) => e.scrollTop)).toBeGreaterThan(300);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  expect(Math.abs((await head.boundingBox())!.y - h.y)).toBeLessThan(0.5);
  expect(Math.abs((await frame.boundingBox())!.y - f.y)).toBeLessThan(0.5);
  expect(Math.abs((await stage.boundingBox())!.y - s.y)).toBeLessThan(0.5);
  // The caption and the presets sit right under the picture, inside the window.
  const chips = page.getByRole("group", { name: "Try a preset" });
  const k = (await chips.boundingBox())!;
  expect(k.y).toBeGreaterThan(f.y + f.height);
  expect(k.y + k.height).toBeLessThanOrEqual(1000);
  await expect(chips.getByRole("button")).toHaveCount(5);
  // A preset chip applies its picture: the chip is marked and the column shows its upscaler.
  await chips.getByRole("button", { name: "Anime", exact: true }).click();
  await expect(chips.getByRole("button", { name: "Anime", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".mode-card:has(input:checked) .mode-name strong", { hasText: /^Anime4K$/ })).toHaveCount(1);
  // Each card's ratings sit behind a divider that runs the height of the card.
  const divider = await page.locator(".enh-controls .mode-card > .meters").first().evaluate((m) => {
    const card = m.parentElement!.getBoundingClientRect(), box = m.getBoundingClientRect();
    return { border: getComputedStyle(m).borderLeftWidth, share: box.height / card.height };
  });
  expect(divider.border).toBe("1px");
  expect(divider.share).toBeGreaterThan(0.6);
  // The profile picker keeps its width rather than filling the header.
  expect((await page.locator(".page-head .field").boundingBox())!.width).toBeLessThanOrEqual(260);
  // Laptop sizes keep the same arrangement.
  await page.setViewportSize({ width: 1366, height: 680 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1)).toBe(true);
  const [s2, c2, k2] = [(await stage.boundingBox())!, (await controls.boundingBox())!, (await chips.boundingBox())!];
  expect(s2.x).toBeGreaterThan(c2.x + c2.width - 1);
  expect(k2.y + k2.height).toBeLessThanOrEqual(680);
  await page.setViewportSize({ width: 1920, height: 1000 });
  // webscaly.com: plain links that open a new tab, without the opener.
  const site = async (name: RegExp, href: string) => {
    const link = page.getByRole("link", { name });
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  };
  await site(/How the upscalers compare/, "https://webscaly.com/features/#engines");
  await site(/Frame generation guide/, "https://webscaly.com/features/#frame-generation");
  await page.getByRole("button", { name: "Diagnostics", exact: true }).click();
  await site(/Troubleshooting and support/, "https://webscaly.com/help/");
  await site(/Compatibility results/, "https://webscaly.com/compatibility/");
  await page.getByRole("button", { name: "About", exact: true }).click();
  await site(/Website/, "https://webscaly.com/");
  await site(/Features/, "https://webscaly.com/features/");
  await site(/Troubleshooting and support/, "https://webscaly.com/help/");
  await site(/Changelog/, "https://webscaly.com/changelog/");
  await site(/Privacy policy/, "https://webscaly.com/privacy/");
  await page.screenshot({ animations: "disabled", path: "test-results/ui/settings-about-wide.png", fullPage: true });
  // Narrower: the preview returns above the settings and the page scrolls as a whole.
  await page.setViewportSize({ width: 900, height: 900 });
  await page.getByRole("button", { name: "Enhancement", exact: true }).click();
  const [s3, c3] = [(await stage.boundingBox())!, (await controls.boundingBox())!];
  expect(s3.y + s3.height).toBeLessThanOrEqual(c3.y + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(true);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.screenshot({ animations: "disabled", path: "test-results/ui/settings-wide.png" });
  expect(externalRequests).toEqual([]);
  expect(errors).toEqual([]);
  await page.close();
});

test("Settings pages that fit never scroll, only editing pages report saving, and WebScaly in the sidebar links to webscaly.com", async () => {
  const page = await context.newPage();
  const externalRequests: string[] = [];
  page.on("request", (r) => /^https?:/.test(r.url()) && externalRequests.push(r.url()));
  await options(page);
  const sections = ["Enhancement", "Websites", "Presets", "Behavior", "Diagnostics", "About"];
  const editing = ["Enhancement", "Websites", "Presets", "Behavior"];
  // Where the page's content ends, and how far the document scrolls.
  const shape = () =>
    page.evaluate(() => {
      const main = document.querySelector<HTMLElement>("main.settings-main")!,
        p = document.querySelector<HTMLElement>(".page")!;
      return {
        bottom: main.getBoundingClientRect().top + scrollY + p.offsetTop + p.offsetHeight,
        height: innerHeight,
        scroll: document.documentElement.scrollHeight,
      };
    });
  const open = async (section: string) => {
    await page.getByRole("button", { name: section, exact: true }).click();
    await expect(page.locator("main.settings-main")).toHaveAttribute("data-section", section);
    await page.locator(".page").evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
  };
  // A large monitor: every page fits, so none scrolls, and no save bar runs along the bottom of any page.
  await page.setViewportSize({ width: 2560, height: 1440 });
  for (const section of sections) {
    await open(section);
    const s = await shape();
    expect(s.bottom, section).toBeLessThanOrEqual(s.height);
    expect(s.scroll, section).toBeLessThanOrEqual(s.height);
    await expect(page.locator(".settings-footer")).toHaveCount(0);
    // The save status exists only where settings are edited, and says nothing until something changes.
    await expect(page.locator(".save-state")).toHaveCount(editing.includes(section) ? 1 : 0);
    await expect(page.getByText("All changes saved")).toHaveCount(0);
  }
  // Smaller windows: a page whose content fits does not scroll by its padding alone; one that does not fit
  // scrolls with room under its last group. Wide Enhancement fits the window and its column reaches the bottom.
  for (const [width, height] of [[1920, 1080], [1600, 900], [1366, 768], [1280, 1000]]) {
    await page.setViewportSize({ width, height });
    for (const section of sections) {
      await open(section);
      const s = await shape(),
        where = `${section} at ${width}×${height}`;
      if (s.bottom <= s.height) expect(s.scroll, where).toBeLessThanOrEqual(s.height);
      else expect(s.scroll, where).toBeGreaterThanOrEqual(s.bottom + 16);
      if (section === "Enhancement" && width >= 1360) {
        const column = (await page.locator(".enh-controls").boundingBox())!;
        expect(Math.abs(column.y + column.height - height), where).toBeLessThan(1);
      }
    }
  }
  // A change on an editing page: "Saving…" or "All changes saved" in the space above the header (it takes no
  // room of its own), gone again a few seconds later.
  await page.setViewportSize({ width: 1600, height: 900 });
  await open("Behavior");
  const status = page.locator(".save-state"),
    head = (await page.locator(".page-head").boundingBox())!;
  const slowdown = page.getByRole("switch", { name: "Suggest lowering quality" });
  const before = await slowdown.isChecked();
  await slowdown.click({ force: true });
  await expect(status).toHaveText(/^(Saving…|All changes saved)$/);
  await expect(status).toHaveText("All changes saved");
  const box = (await status.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(head.y);
  expect(Math.abs((await page.locator(".page-head").boundingBox())!.y - head.y)).toBeLessThan(0.5);
  await expect(status).toHaveText("", { timeout: 8000 });
  await slowdown.click({ force: true });
  await expect(slowdown).toBeChecked({ checked: before });
  await expect(status).toHaveText("All changes saved");
  // The product name in the sidebar note is a plain link to the website in a new tab, without the opener.
  const foot = page.locator(".sidebar .foot");
  await expect(foot).toContainText("Processed on this device. No accounts, no uploads.");
  const link = foot.getByRole("link", { name: /^WebScaly/ });
  await expect(link).toHaveAttribute("href", "https://webscaly.com");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(link).toHaveAccessibleName("WebScaly (opens in a new tab)");
  // The version follows the link, outside it.
  await expect(link.locator("..")).toHaveText(/^WebScaly\b.* \d+\.\d+\.\d+$/);
  await expect(link).not.toContainText(/\d/);
  expect(externalRequests).toEqual([]);
  await page.close();
});

test("settings remain usable on small screens and with reduced motion", async () => {
  const page = await options();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const section of [
    "Enhancement",
    "Websites",
    "Presets",
    "Behavior",
    "Diagnostics",
    "About",
  ]) {
    await page.getByRole("button", { name: section, exact: true }).click();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(
      await page
        .locator(".page")
        .evaluate((e) => getComputedStyle(e).animationName),
    ).toBe("none");
  }
  await expect(page.getByRole("link", { name: /Support WebScaly on Ko-fi/ })).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: "test-results/ui/about-mobile.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.close();
});
test("late open shadow roots and inherited-origin frames are discovered and revoked", async () => {
  await configure({ ...DEFAULTS, controls: true, comparison: true });
  const page = await fixture();
  await expect(page.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await page.evaluate(() => {
    const host = document.createElement("fixture-player");
    host.id = "shadow-host";
    document.body.prepend(host);
  });
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    const source = document.querySelector("video")!,
      copy = source.cloneNode(true) as HTMLVideoElement;
    copy.style.cssText = "width:640px;height:360px;display:block";
    copy.srcObject = source.srcObject;
    document
      .querySelector("#shadow-host")!
      .attachShadow({ mode: "open" })
      .append(copy);
    void copy.play();
    source.remove();
  });
  await expect(page.locator("#shadow-host webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.dataset.player = "inherited";
    frame.srcdoc = "<!doctype html><html><body></body></html>";
    frame.style.cssText = "width:900px;height:600px";
    document.body.prepend(frame);
  });
  const frame = page.frameLocator('iframe[data-player="inherited"]');
  await expect(frame.locator("body")).toBeAttached();
  await expect
    .poll(() => page.frames().some((f) => f.url() === "about:srcdoc"))
    .toBe(true);
  await page.evaluate(() => {
    const source = document
      .querySelector("#shadow-host")!
      .shadowRoot!.querySelector("video")!;
    const frame = document.querySelector<HTMLIFrameElement>(
      'iframe[data-player="inherited"]',
    )!;
    const copy = source.cloneNode(true) as HTMLVideoElement;
    copy.srcObject = source.srcObject;
    frame.contentDocument!.body.append(copy);
    void copy.play();
  });
  await expect(frame.locator("webscaly-player")).toHaveAttribute(
    "data-state",
    "active",
  );
  await expect(
    frame
      .frameLocator('iframe[title="WebScaly video controls"]')
      .getByRole("button", { name: "HUD", exact: true }),
  ).toBeVisible();
  await frame
    .frameLocator('iframe[title="WebScaly video controls"]')
    .getByRole("button", { name: "HUD", exact: true })
    .click();
  await expect(frame.locator("webscaly-player output")).toBeVisible();
  const settings = await options();
  await settings.evaluate(
    (origin) => chrome.runtime.sendMessage({ type: "webscaly:remove", origin }),
    origin,
  );
  await expect(frame.locator("webscaly-player")).toHaveCount(0);
  await expect(page.locator("#shadow-host webscaly-player")).toHaveCount(0);
  await settings.close();
  await page.close();
});
test("approved and embedded-access popup states fit, and full errors remain available in settings", async () => {
  await configure();
  const source = await fixture();
  await source.evaluate(() => {
    // A real player embed allows fullscreen (YouTube, Vimeo and similar embed codes all do).
    const frame = document.createElement("iframe");
    frame.src = "http://localhost:5173/tests/browser/fixture.html";
    frame.allowFullscreen = true;
    frame.style.cssText = "width:900px;height:600px";
    document.body.append(frame);
    // An ad-sized frame without fullscreen must not be presented as a player that needs access.
    const ad = document.createElement("iframe");
    ad.src = "http://plain.webscaly.test:5173/tests/browser/fixture.html";
    // Pinned in view, so only the missing fullscreen permission excludes it.
    ad.style.cssText = "position:fixed;top:0;right:0;width:300px;height:250px";
    document.body.append(ad);
  });
  const tabId = await worker.evaluate(
    async (url) =>
      (await chrome.tabs.query({})).find((t) => t.url === url)!.id!,
    source.url(),
  );
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await expect(
    page.getByRole("button", { name: "Allow localhost", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Allow plain.webscaly.test", exact: true }),
  ).toHaveCount(0);
  const fits = async () => {
    const size = await page.locator("main.popup").evaluate((e) => ({
      width: e.getBoundingClientRect().width,
      height: e.getBoundingClientRect().height,
      scroll: e.scrollHeight > e.clientHeight,
    }));
    expect(size.width).toBe(360);
    expect(size.height).toBeLessThanOrEqual(600);
    expect(size.scroll).toBe(false);
  };
  await fits();
  await expect(
    page.getByRole("switch", { name: "Enhance", exact: true }),
  ).toBeChecked();
  await page
    .locator("main.popup")
    .screenshot({
      animations: "disabled",
      path: "test-results/ui/popup-approved-embed.png",
    });
  await page.evaluate(() => {
    const original = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = ((m: any, ...args: any[]) =>
      m.type === "webscaly:remove"
        ? Promise.resolve({
            ok: false,
            error:
              "Action could not be completed. " +
              "Diagnostic detail. ".repeat(30),
          })
        : Reflect.apply(original, chrome.runtime, [
            m,
            ...args,
          ])) as typeof original;
  });
  // 0.5.1: the link is named by its visible text ("Remove access"); the confirmation replaces it.
  await page.getByRole("button", { name: "Remove access", exact: true }).click();
  await expect(page.getByRole("group", { name: "Confirm removal" })).toBeVisible();
  await page.getByRole("group", { name: "Confirm removal" }).getByRole("button", { name: "Remove access", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Settings → Diagnostics");
  await fits();
  await page.goto(`chrome-extension://${id}/options.html?tab=${tabId}`);
  await page.getByRole("button", { name: "Diagnostics", exact: false }).click();
  await expect(
    page.getByRole("heading", { name: "Last action error" }),
  ).toBeVisible();
  await expect(page.locator("pre").first()).toContainText("Diagnostic detail.");
  await page.getByRole("button", { name: "Clear error", exact: true }).click();
  await page.close();
  await source.close();
});
test("imports grant no access and isolated UI frames cannot manage website permissions", async () => {
  const page = await options();
  const incoming = {
    ...EMPTY,
    sites: [
      { origin: "https://example.com", subdomains: false, settings: DEFAULTS },
    ],
  };
  expect(
    (
      await page.evaluate(
        (c) =>
          chrome.runtime.sendMessage({ type: "webscaly:import", config: c }),
        incoming,
      )
    ).ok,
  ).toBe(true);
  expect(
    await worker.evaluate(() =>
      chrome.permissions.contains({ origins: ["https://example.com/*"] }),
    ),
  ).toBe(false);
  await page.goto(`chrome-extension://${id}/ui-frame.html`);
  const rejected = await page.evaluate(() =>
    chrome.runtime.sendMessage({
      type: "webscaly:approve",
      origin: "https://example.com",
    }),
  );
  expect(rejected.ok).toBe(false);
  await page.close();
});
test("sharp sources are skipped, and global pause clears and restores processing", async () => {
  await configure({ ...DEFAULTS, skipAbove: 720 });
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(() => window.fixture.create(30, 1920));
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "skipped");
  await configure();
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const tabId = await worker.evaluate(
    async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)!.id!,
    page.url(),
  );
  await expect
    .poll(() => worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId))
    .toBe("ON");
  await worker.evaluate(async () => {
    const { webscalyConfig: c } = (await chrome.storage.local.get("webscalyConfig")) as any;
    await chrome.storage.local.set({
      webscalyConfig: { ...c, preferences: { ...c.preferences, paused: true } },
    });
  });
  await expect(page.locator("webscaly-player")).toHaveCount(0);
  expect(await page.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
  await expect
    .poll(() => worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId))
    .toBe("II");
  await configure();
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  await page.close();
});
test("a command sent while the worker restarts is not undone by a stale authorization", async () => {
  await configure({ ...DEFAULTS, controls: true });
  const page = await fixture();
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const tabId = await worker.evaluate(
    async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)!.id!,
    page.url(),
  );
  // Stop the worker: its restart re-authorizes the page while the command writes the new setting.
  const settings = await options();
  const cdp = await context.newCDPSession(page);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  const reply = await settings.evaluate(
    async (tab) =>
      chrome.runtime.sendMessage({ type: "webscaly:command", command: "toggle-pause", tabId: tab }),
    tabId,
  );
  expect(reply.ok).toBe(true);
  await expect(page.locator("webscaly-player")).toHaveCount(0);
  worker = context.serviceWorkers()[context.serviceWorkers().length - 1] ?? worker;
  await expect
    .poll(() => worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId))
    .toBe("II");
  await settings.close();
  await page.close();
});
test("importing a partial profile file keeps the Default profile and an approved site's scope", async () => {
  const wide = "http://plain.webscaly.test"; // an IP address cannot carry a subdomain scope
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    {
      ...EMPTY,
      defaults: { ...DEFAULTS, strength: 0.77 },
      sites: [{ origin: wide, subdomains: false, settings: DEFAULTS }],
    },
  );
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/options.html?section=Websites`);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import and merge" }).click();
  await (await chooser).setFiles({
    name: "profiles.json",
    mimeType: "application/json",
    // No "defaults" key, and a scope wider than what Chrome granted.
    buffer: Buffer.from(
      JSON.stringify({
        version: 2,
        sites: [{ origin: wide, subdomains: true, settings: { ...DEFAULTS, strength: 0.66 } }],
      }),
    ),
  });
  const stored = () =>
    worker.evaluate(async () => (await chrome.storage.local.get("webscalyConfig")) as any);
  await expect.poll(async () => (await stored()).webscalyConfig.sites[0].settings.strength).toBe(0.66);
  const { webscalyConfig: config } = await stored();
  expect(config.defaults.strength).toBe(0.77);
  expect(config.sites[0].subdomains).toBe(false);
  await page.close();
});
test("a transient authorization failure does not leave the page inactive", async () => {
  await configure();
  await expect
    .poll(() => worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length))
    .toBe(1);
  // The worker fails to answer, as it would while it errors or restarts, then recovers.
  await worker.evaluate(() => {
    (globalThis as any).realContains = chrome.permissions.contains;
    chrome.permissions.contains = (() => Promise.reject(new Error("transient"))) as any;
  });
  try {
    const page = await fixture();
    await page.waitForTimeout(2500);
    await expect(page.locator("webscaly-player")).toHaveCount(0);
    await worker.evaluate(() => {
      chrome.permissions.contains = (globalThis as any).realContains;
    });
    await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active", {
      timeout: 15000,
    });
    await page.close();
  } finally {
    await worker.evaluate(() => {
      chrome.permissions.contains = (globalThis as any).realContains ?? chrome.permissions.contains;
    });
  }
});
test("the toolbar saves an enhanced snapshot without touching playback", async () => {
  await configure({ ...DEFAULTS, controls: true });
  const page = await fixture();
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  await page.locator("video").hover();
  const download = page.waitForEvent("download");
  await page
    .frameLocator('iframe[title="WebScaly video controls"]')
    .getByRole("button", { name: "Save snapshot", exact: true })
    .click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^webscaly-127\.0\.0\.1-.+\.png$/);
  const png = await sharp(await file.path()).metadata();
  expect(png.format).toBe("png");
  expect(png.width).toBeGreaterThanOrEqual(640);
  expect(await page.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
  await page.close();
});

test("plain http:// websites get the overlay and the WebGL fallback", async () => {
  // Generated footage on a page that is not a secure context: no WebGPU and
  // no crypto.randomUUID.
  const page_ = `<!doctype html><video muted playsinline width="640" height="360"></video><script>
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const g = c.getContext("2d"); let i = 0;
    setInterval(() => { g.fillStyle = "#234"; g.fillRect(0, 0, 640, 360); g.fillStyle = "#9cf"; g.fillRect((i += 6) % 600, 120, 40, 120); }, 33);
    const v = document.querySelector("video"); v.srcObject = c.captureStream(30); v.play();
  </script>`;
  const server = createServer((_, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(page_);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const plain = `http://plain.webscaly.test:${(server.address() as AddressInfo).port}`;
  try {
    await worker.evaluate(async (c) => chrome.storage.local.set({ webscalyConfig: c }), {
      ...EMPTY,
      sites: [{ origin: plain, subdomains: false, settings: { ...DEFAULTS, controls: true } }],
    });
    const page = await context.newPage();
    await page.goto(plain + "/");
    expect(await page.evaluate(() => isSecureContext)).toBe(false);
    const player = page.locator("webscaly-player");
    await expect(player).toHaveAttribute("data-state", "active");
    await expect(player).toHaveAttribute("data-backend", /WebGL/);
    await expect
      .poll(() =>
        page
          .locator('iframe[title="WebScaly video controls"]')
          .evaluate((f: HTMLIFrameElement) => f.offsetWidth),
      )
      .toBeGreaterThan(100);
    await page.close();
  } finally {
    server.close();
  }
});

test("the overlay lines up with the video when no ancestor is positioned", async () => {
  await configure();
  const page = await context.newPage();
  await page.goto(url);
  // No positioned ancestor, a page margin and a collapsing wrapper margin: the
  // host is placed against the document, not against <body>.
  await page.addStyleTag({
    content:
      "body{margin:24px;min-height:3000px}.player{position:static!important;margin:30px 0 0 50px}",
  });
  await page.evaluate(() => window.fixture.create(30, 640));
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const offset = () =>
    page.evaluate(() => {
      const v = document.querySelector("video")!.getBoundingClientRect(),
        h = document.querySelector("webscaly-player")!.getBoundingClientRect();
      return Math.max(
        ...(["x", "y", "width", "height"] as const).map((k) => Math.abs(v[k] - h[k])),
      );
    });
  await expect.poll(offset).toBeLessThan(1);
  await page.evaluate(() => scrollTo(0, 120));
  await expect.poll(offset).toBeLessThan(1);
  // A transformed ancestor is the containing block and anchors the host instead.
  await page.addStyleTag({
    content: ".player{transform:translate(40px,20px) scale(.8);transform-origin:0 0}",
  });
  await expect.poll(offset).toBeLessThan(1);
  await page.close();
});

test("the toolbar keeps its buttons reachable on a small player", async () => {
  await configure({ ...DEFAULTS, controls: true, comparison: true });
  const page = await context.newPage();
  await page.setViewportSize({ width: 340, height: 700 });
  await page.goto(url);
  await page.evaluate(() => window.fixture.create(30, 640));
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const frames = () => page.frames().filter((f) => f.url().includes("ui-frame.html"));
  await expect.poll(() => frames().length).toBe(2);
  const fits = async () =>
    Promise.all(
      frames().map((f) =>
        f.evaluate(() => {
          const room = innerWidth + 0.5,
            shown = [...document.querySelectorAll("button, select, input")].filter(
              (e) => e.getBoundingClientRect().width > 0,
            );
          return shown.length > 0 && shown.every((e) => e.getBoundingClientRect().right <= room);
        }),
      ),
    );
  await expect.poll(fits).toEqual([true, true]);
  // The buttons that matter most stay, and the toolbar stays inside the player.
  await expect(page.frameLocator('iframe[title="WebScaly video controls"]').getByRole("button", { name: "Save snapshot" })).toBeVisible();
  const video = (await page.locator("video").boundingBox())!,
    bar = (await page.locator('iframe[title="WebScaly video controls"]').boundingBox())!;
  expect(bar.x).toBeGreaterThanOrEqual(video.x);
  expect(bar.x + bar.width).toBeLessThanOrEqual(video.x + video.width + 0.5);
  // Growing the window brings the full toolbar back.
  await page.setViewportSize({ width: 1100, height: 700 });
  // The quality menu (a combobox; its listbox carries the same name) is back.
  await expect(page.frameLocator('iframe[title="WebScaly video controls"]').getByRole("combobox", { name: "Video quality", exact: true })).toBeVisible();
  await page.close();
});

test("http and https profiles of one host are told apart in the website list", async () => {
  await worker.evaluate(async (c) => chrome.storage.local.set({ webscalyConfig: c }), {
    ...EMPTY,
    sites: [
      { origin: "http://127.0.0.1", subdomains: false, settings: DEFAULTS },
      { origin: "https://127.0.0.1", subdomains: false, settings: DEFAULTS },
    ],
  });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/options.html?section=Websites`);
  await expect(page.getByRole("button", { name: "Remove 127.0.0.1 (HTTP)", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove 127.0.0.1 (HTTPS)", exact: true })).toBeVisible();
  await page.close();
});

test("the add-website form rejects bad addresses with a readable message", async () => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/options.html?section=Websites`);
  const address = page.getByLabel("Website address"),
    add = page.getByRole("button", { name: "Add website" });
  // Chrome encodes "*" in a host as "%2A", which used to slip through and wait for a prompt.
  await address.fill("http://*.example.com");
  await add.click();
  await expect(page.getByText("Use a specific HTTP or HTTPS website.").first()).toBeVisible();
  await address.fill("https://");
  await add.click();
  await expect(page.getByText(/Enter a website address such as/).first()).toBeVisible();
  expect(
    await worker.evaluate(
      async () =>
        ((await chrome.storage.local.get("webscalyConfig")) as any).webscalyConfig.sites.length,
    ),
  ).toBe(0);
  await page.close();
});

test("native caption tracks stay visible over the enhanced picture", async () => {
  await configure();
  const page = await fixture();
  await page.locator("video").evaluate((v: HTMLVideoElement) => {
    const track = v.addTextTrack("captions", "English", "en");
    track.mode = "showing";
    track.addCue(new VTTCue(0, 3600, "<i>Native</i> caption"));
  });
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const caption = page.locator("webscaly-player .captions");
  await expect(caption).toBeVisible();
  await expect(caption).toHaveText("Native caption");
  // It sits inside the picture, near the bottom.
  const box = await caption.boundingBox(),
    video = await page.locator("video").boundingBox();
  expect(box!.y).toBeGreaterThan(video!.y + video!.height / 2);
  expect(box!.y + box!.height).toBeLessThanOrEqual(video!.y + video!.height);
  // Without the enhanced picture the browser's own captions are visible, so none are drawn here.
  await configure({ ...DEFAULTS, enabled: false, controls: true });
  await expect(page.locator("webscaly-player .captions")).toBeHidden();
  await page.close();
});

test("seeking and buffering keep the same renderer", async () => {
  await configure({ ...DEFAULTS, comparison: true });
  const page = await context.newPage();
  await page.goto(url);
  await page.locator("video").evaluate(async (v: HTMLVideoElement) => {
    v.src = "/test-results/media/progressive.mp4";
    await v.play();
    v.pause();
  });
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const replaced = await page.locator("video").evaluate(async (v: HTMLVideoElement) => {
    const first = document.querySelector("webscaly-player");
    let count = 0;
    for (let i = 0; i < 300; i++) {
      await new Promise((r) => {
        v.addEventListener("seeked", r, { once: true });
        v.currentTime = ((i * 37) % 170) / 30 + 1 / 60;
      });
      await new Promise((r) => requestAnimationFrame(r));
      if (document.querySelector("webscaly-player") !== first) count++;
    }
    return count;
  });
  expect(replaced).toBe(0);
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  await page.close();
});
test("the split handle drags the comparison, the loupe cycles from the toolbar, and clicks elsewhere still reach the player", async () => {
  await configure({ ...DEFAULTS, controls: true, comparison: true, split: 0.5 });
  const page = await fixture();
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  // The website's own player handler: a bubbling click on the video toggles playback.
  await page.evaluate(() => {
    (window as any).playerClicks = 0;
    document.querySelector("video")!.parentElement!.addEventListener("click", () => (window as any).playerClicks++);
  });
  const split = () =>
    worker.evaluate(async () => ((await chrome.storage.local.get("webscalyConfig")).webscalyConfig as any).sites[0].settings.split);
  const grip = page.locator("webscaly-player .grip"),
    before = page.locator("webscaly-player .badge.before"),
    after = page.locator("webscaly-player .badge.after"),
    gone = /(^| )gone( |$)/;
  await expect(grip).toBeVisible();
  await expect(grip).toHaveAttribute("role", "slider");
  await expect(grip).toHaveAttribute("aria-valuenow", "50");
  // Only the handle takes the pointer: the overlay host, the line and the badges let it through.
  const styles = await page.evaluate(() => {
    const host = document.querySelector("webscaly-player")!,
      root = host.shadowRoot!,
      events = (selector: string) => getComputedStyle(root.querySelector(selector)!).pointerEvents;
    return {
      host: getComputedStyle(host).pointerEvents,
      divider: events(".divider"),
      line: events(".divider .line"),
      before: events(".badge.before"),
      after: events(".badge.after"),
      grip: events(".grip"),
    };
  });
  expect(styles).toEqual({ host: "none", divider: "none", line: "none", before: "none", after: "none", grip: "auto" });
  // Pill badges: "Original" left of the line, "Enhanced" right of it, both inside the picture.
  await expect(before).toHaveText("Original");
  await expect(after).toHaveText("Enhanced");
  const video = (await page.locator("video").boundingBox())!,
    line = (await page.locator("webscaly-player .divider .line").boundingBox())!,
    left = (await before.boundingBox())!,
    right = (await after.boundingBox())!;
  expect(left.x + left.width).toBeLessThan(line.x);
  expect(right.x).toBeGreaterThan(line.x + line.width);
  expect(left.x).toBeGreaterThan(video.x);
  expect(right.x + right.width).toBeLessThan(video.x + video.width);
  await expect(before).not.toHaveClass(gone);
  await expect(after).not.toHaveClass(gone);
  // Dragging: the handle shows it is held, the split follows live and is saved on release.
  const active = () => grip.evaluate((e) => e.hasAttribute("data-active"));
  const g = (await grip.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  expect(await active()).toBe(true);
  await page.mouse.move(video.x + video.width * 0.25, g.y + g.height / 2, { steps: 10 });
  await page.mouse.up();
  expect(await active()).toBe(false);
  await expect.poll(split).toBeLessThan(0.32);
  expect(await split()).toBeGreaterThan(0.18);
  expect(await page.evaluate(() => (window as any).playerClicks)).toBe(0);
  expect(await page.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
  // A click anywhere else on the picture is the website's: it reaches the player.
  await page.mouse.click(video.x + video.width * 0.8, video.y + video.height * 0.5);
  await expect.poll(() => page.evaluate(() => (window as any).playerClicks)).toBe(1);
  // Dragged past the picture's left edge, the split clamps to 0 and "Original" fades out instead of being clipped.
  const h = (await grip.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(video.x - 60, h.y + h.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(split).toBe(0);
  await expect(before).toHaveClass(gone);
  await expect(after).not.toHaveClass(gone);
  expect(await page.evaluate(() => (window as any).playerClicks)).toBe(1);
  // Keyboard: arrows move the focused handle and never reach the page (no seeking, no scrolling).
  await page.evaluate(() => {
    (window as any).pageKeys = 0;
    // Modifier keys (Shift) are the page's; only the handle's own keys must stop at the handle.
    document.addEventListener("keydown", (e) => {
      if (/^(Arrow|Home$|End$)/.test(e.key)) (window as any).pageKeys++;
    });
  });
  await grip.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await expect(grip).toHaveAttribute("aria-valuenow", "10");
  await expect.poll(split).toBeCloseTo(0.1, 5);
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowRight");
  await expect.poll(split).toBe(1);
  await expect(after).toHaveClass(gone);
  await expect(before).not.toHaveClass(gone);
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(split).toBe(0);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(split).toBeCloseTo(0.5, 5);
  await expect(before).not.toHaveClass(gone);
  await expect(after).not.toHaveClass(gone);
  expect(await page.evaluate(() => [(window as any).pageKeys, window.scrollY])).toEqual([0, 0]);
  // Loupe: off → 2× → 4× → off from the toolbar; only the badge and uniforms change.
  const controls = page.frameLocator('iframe[title="WebScaly video controls"]');
  const loupe = controls.getByRole("button", { name: "Loupe", exact: true });
  await expect(loupe).toHaveAttribute("aria-pressed", "false");
  await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
  const centre = { x: video.x + video.width * 0.6, y: video.y + video.height * 0.45 };
  const clip = { x: centre.x - 60, y: centre.y - 60, width: 120, height: 120 };
  await page.mouse.move(centre.x, centre.y);
  await page.waitForTimeout(300);
  const off = await page.screenshot({ clip });
  await loupe.click();
  await expect(loupe).toHaveAttribute("aria-pressed", "true");
  await expect(loupe).toHaveText("2×");
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-loupe", "2");
  await page.mouse.move(centre.x + 1, centre.y);
  await page.mouse.move(centre.x, centre.y);
  await expect.poll(async () => Buffer.compare(await page.screenshot({ clip }), off)).not.toBe(0);
  await loupe.click();
  await expect(loupe).toHaveText("4×");
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-loupe", "4");
  await loupe.click();
  await expect(loupe).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-loupe", "0");
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  await page.close();
});
test("turning enhancement off and on again picks up a video that is already playing", async () => {
  await configure(DEFAULTS);
  const page = await fixture();
  const player = page.locator("webscaly-player");
  await expect(player).toHaveAttribute("data-state", "active");
  for (const gap of [0, 1500]) {
    await configure({ ...DEFAULTS, enabled: false });
    await expect(player).toHaveCount(0);
    expect(await page.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
    await page.waitForTimeout(gap);
    await configure(DEFAULTS);
    await expect(player).toHaveAttribute("data-state", "active", { timeout: 5000 });
  }
  // The same for a video inside an open shadow root that appeared while enhancement was off.
  await configure({ ...DEFAULTS, enabled: false });
  await expect(player).toHaveCount(0);
  await page.evaluate(() => {
    const source = document.querySelector("video")!,
      copy = source.cloneNode(true) as HTMLVideoElement;
    copy.style.cssText = "width:640px;height:360px;display:block";
    copy.srcObject = source.srcObject;
    const host = document.createElement("fixture-player");
    host.id = "late-host";
    document.body.prepend(host);
    host.attachShadow({ mode: "open" }).append(copy);
    void copy.play();
    source.remove();
  });
  await page.waitForTimeout(500);
  await configure(DEFAULTS);
  await expect(page.locator("#late-host webscaly-player")).toHaveAttribute("data-state", "active", { timeout: 5000 });
  await page.close();
});

// ── 0.8.0 overlay geometry audit (Bug #2, a misaligned "ghost" copy over the player; Bug #1, trembling) ──
/**
 * Records, after every painted frame while the enhanced canvas shows, how far the canvas is from the video's
 * content box and how far the host reaches past what the page's clipping ancestors show (0 = exact).
 * Returns a function that stops recording and reports the frames seen and the worst error.
 */
async function sampleAlignment(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    w.alignment = [];
    w.alignmentOn = true;
    const error = () => {
      const h = document.querySelector("webscaly-player") as HTMLElement | null,
        v = document.querySelector("video");
      const c = h?.shadowRoot?.querySelector("canvas");
      if (!h || !v || !c || getComputedStyle(h).display === "none" || c.style.display !== "block") return -1;
      const b = v.getBoundingClientRect(),
        s = getComputedStyle(v),
        n = (p: string) => parseFloat(s.getPropertyValue(p)) || 0,
        k = c.getBoundingClientRect();
      const fit = Math.max(
        Math.abs(k.left - (b.left + n("border-left-width") + n("padding-left"))),
        Math.abs(k.top - (b.top + n("border-top-width") + n("padding-top"))),
        Math.abs(k.right - (b.right - n("border-right-width") - n("padding-right"))),
        Math.abs(k.bottom - (b.bottom - n("border-bottom-width") - n("padding-bottom"))),
      );
      // Only clips that do not already clip the host: those around its containing block clip it natively.
      let vis = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      for (let e = v.parentElement; e && e !== document.body; e = e.parentElement) {
        const st = getComputedStyle(e);
        if ((st.overflowX !== "visible" || st.overflowY !== "visible") && !(h.offsetParent && e.contains(h.offsetParent))) {
          const r = e.getBoundingClientRect();
          vis = { left: Math.max(vis.left, r.left), top: Math.max(vis.top, r.top), right: Math.min(vis.right, r.right), bottom: Math.min(vis.bottom, r.bottom) };
        }
      }
      const a = h.getBoundingClientRect();
      return Math.max(fit, vis.left - a.left, vis.top - a.top, a.right - vis.right, a.bottom - vis.bottom);
    };
    w.alignmentError = error;
    const loop = () => {
      if (!w.alignmentOn) return;
      w.alignment.push(error());
      requestAnimationFrame(() => setTimeout(loop, 0));
    };
    loop();
  });
  return () =>
    page.evaluate(() => {
      const w = window as any,
        shown = (w.alignment as number[]).filter((x) => x >= 0);
      w.alignmentOn = false;
      return { frames: shown.length, worst: Math.max(0, ...shown) };
    });
}
const alignedNow = (page: Page) => page.evaluate(() => (window as any).alignmentError?.() as number);
/** The RGB colour at a page point, read from a screenshot. */
async function pixel(page: Page, x: number, y: number) {
  const png = await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } });
  const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  return [data[0], data[1], data[2]];
}
test("page CSS cannot move, animate or reshape the enhanced picture away from the video", async () => {
  await configure();
  const page = await fixture();
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  // Rules aimed at the player's children reach the overlay's host too; a site-wide transition animates it.
  await page.addStyleTag({
    content:
      ".player > *{position:relative!important;left:0!important;top:0!important;margin:12px!important;display:block!important}" +
      "*{transition:all .5s linear!important}",
  });
  const stop = await sampleAlignment(page);
  await page.evaluate(() => (document.querySelector<HTMLElement>(".player")!.style.width = "720px"));
  await page.waitForTimeout(1000);
  const result = await stop();
  expect(result.frames).toBeGreaterThan(20);
  expect(result.worst).toBeLessThan(1);
  // The host never takes space in the page's layout.
  expect(await page.locator("webscaly-player").evaluate((h) => getComputedStyle(h).position)).toBe("absolute");
  await page.close();
});
test("a player that crops its video crops the enhanced picture too", async () => {
  await configure();
  const page = await context.newPage();
  await page.goto(url);
  // The crop wrapper is not positioned: the absolutely positioned host is not clipped by it on its own.
  await page.addStyleTag({
    content:
      ".player{position:static!important;overflow:hidden;width:400px!important;height:225px;border-radius:18px}" +
      "video{width:640px!important;height:360px;margin:-60px 0 0 -100px}",
  });
  await page.evaluate(() => window.fixture.create(30, 640));
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const stop = await sampleAlignment(page);
  await page.waitForTimeout(600);
  const result = await stop();
  expect(result.frames).toBeGreaterThan(10);
  expect(result.worst).toBeLessThan(1);
  // Inside the video's box but outside the crop: the page's background, not an enhanced copy of the video.
  const p = await page.locator(".player").boundingBox();
  const outside = await pixel(page, p!.x + p!.width + 20, p!.y + 60);
  expect(Math.max(...outside.map((c, i) => Math.abs(c - [16, 23, 31][i])))).toBeLessThan(6);
  // The rounded crop rounds the enhanced picture: a corner pixel is the page's background too.
  const corner = await pixel(page, p!.x + 2, p!.y + 2);
  expect(Math.max(...corner.map((c, i) => Math.abs(c - [16, 23, 31][i])))).toBeLessThan(12);
  // And the host adds no scrolling area to the page.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.close();
});
test("a fixed or scrolled player keeps the enhanced picture on the video on every frame", async () => {
  await configure();
  const page = await context.newPage();
  await page.goto(url);
  await page.addStyleTag({
    content: "body{min-height:4000px}video{position:fixed!important;right:30px;bottom:30px;width:480px!important}",
  });
  await page.evaluate(() => window.fixture.create(30, 640));
  const host = page.locator("webscaly-player");
  await expect(host).toHaveAttribute("data-state", "active");
  // A fixed video stays put while the page scrolls on the compositor: so does the host.
  expect(await host.evaluate((h) => getComputedStyle(h).position)).toBe("fixed");
  let stop = await sampleAlignment(page);
  await page.mouse.move(200, 200);
  for (let k = 0; k < 20; k++) {
    await page.mouse.wheel(0, 60);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(300);
  let result = await stop();
  expect(result.frames).toBeGreaterThan(10);
  expect(result.worst).toBeLessThan(1);
  // A player inside a scrolling panel.
  await page.goto(url);
  await page.addStyleTag({ content: ".panel{height:420px;overflow:auto}.panel .inner{height:1800px;padding-top:160px}" });
  await page.evaluate(() => {
    const panel = document.createElement("div"),
      inner = document.createElement("div");
    panel.className = "panel";
    inner.className = "inner";
    panel.append(inner);
    document.querySelector(".player")!.before(panel);
    inner.append(document.querySelector(".player")!);
  });
  await page.evaluate(() => window.fixture.create(30, 640));
  await expect(host).toHaveAttribute("data-state", "active");
  stop = await sampleAlignment(page);
  for (let k = 0; k < 16; k++) {
    await page.evaluate(() => (document.querySelector(".panel")!.scrollTop += 12));
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(300);
  result = await stop();
  expect(result.frames).toBeGreaterThan(10);
  expect(result.worst).toBeLessThan(1);
  await page.close();
});
test("the enhanced picture follows a video the page moves, slides, fades or replaces, and leaves nothing behind", async () => {
  await configure();
  const page = await fixture();
  const host = page.locator("webscaly-player");
  await expect(host).toHaveAttribute("data-state", "active");
  // Moved into another container: the host goes with it before the next paint.
  await page.evaluate(() => {
    const other = document.createElement("div");
    other.className = "other";
    other.style.cssText = "position:relative;margin:40px 0 0 160px;width:520px";
    document.body.append(other);
  });
  let stop = await sampleAlignment(page);
  await page.evaluate(() => document.querySelector(".other")!.append(document.querySelector("video")!));
  await page.waitForTimeout(600);
  let result = await stop();
  expect(result.worst).toBeLessThan(1);
  expect(await host.evaluate((h) => h.previousElementSibling?.tagName)).toBe("VIDEO");
  // Slid by a margin transition (no resize to observe) and by a script, frame by frame.
  await page.addStyleTag({ content: ".other{transition:margin-left .5s linear}" });
  stop = await sampleAlignment(page);
  await page.evaluate(() => (document.querySelector<HTMLElement>(".other")!.style.marginLeft = "40px"));
  await page.waitForTimeout(800);
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const other = document.querySelector<HTMLElement>(".other")!,
          t0 = performance.now();
        const step = () => {
          const t = performance.now() - t0;
          other.style.marginTop = `${40 + Math.round(t / 6)}px`;
          if (t < 700) requestAnimationFrame(step);
          else done();
        };
        step();
      }),
  );
  await page.waitForTimeout(200);
  result = await stop();
  expect(result.frames).toBeGreaterThan(30);
  expect(result.worst).toBeLessThan(1);
  // Faded out by its player: the enhanced copy goes with it, and comes back.
  await page.locator("video").evaluate((v) => (v.style.opacity = "0"));
  await expect.poll(() => host.evaluate((h) => getComputedStyle(h).display)).toBe("none");
  await page.locator("video").evaluate((v) => (v.style.opacity = ""));
  await expect.poll(() => host.evaluate((h) => getComputedStyle(h).display)).toBe("block");
  // Replaced by a new element (a player that swaps its video on a new episode): one overlay, on the new video.
  await page.evaluate(() => {
    const old = document.querySelector("video")!,
      next = old.cloneNode(true) as HTMLVideoElement;
    next.srcObject = old.srcObject;
    old.replaceWith(next);
    void next.play();
  });
  await expect(host).toHaveCount(1);
  await expect(host).toHaveAttribute("data-state", "active");
  await expect.poll(() => host.evaluate((h) => h.previousElementSibling === document.querySelector("video"))).toBe(true);
  await expect.poll(() => alignedNow(page)).toBeLessThan(1);
  expect(await page.locator('iframe[title^="WebScaly"]').count()).toBeLessThanOrEqual(2);
  await page.close();
});
test("a mirrored video gets a mirrored enhanced picture, and a rotated one keeps the original", async () => {
  await configure({ ...DEFAULTS, comparison: false });
  const page = await context.newPage();
  await page.goto(url);
  // A still, lopsided picture: a red block on the left of a dark frame.
  await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 360;
    const g = c.getContext("2d")!;
    const draw = () => {
      g.fillStyle = "#101010";
      g.fillRect(0, 0, 640, 360);
      g.fillStyle = "#e01010";
      g.fillRect(40, 40, 180, 160);
    };
    draw();
    const stream = c.captureStream(0),
      track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
    setInterval(() => {
      draw();
      track.requestFrame();
    }, 33);
    const v = document.querySelector("video")!;
    v.style.transform = "scaleX(-1)";
    v.srcObject = stream;
    await v.play();
  });
  const host = page.locator("webscaly-player");
  await expect(host).toHaveAttribute("data-state", "active");
  await expect.poll(() => host.evaluate((h) => h.shadowRoot!.querySelector("canvas")!.style.display)).toBe("block");
  await page.waitForTimeout(300);
  const v = (await page.locator("video").boundingBox())!;
  // The page shows the block on the right; the enhanced picture must too.
  const right = await pixel(page, v.x + v.width * 0.78, v.y + v.height * 0.33),
    left = await pixel(page, v.x + v.width * 0.22, v.y + v.height * 0.33);
  expect(right[0]).toBeGreaterThan(150);
  expect(right[1]).toBeLessThan(90);
  expect(left[0]).toBeLessThan(70);
  // Rotated: no rectangle can cover it, so the original stays in view (and returns when straightened).
  await page.locator("video").evaluate((e) => (e.style.rotate = "3deg"));
  await expect.poll(() => host.evaluate((h) => getComputedStyle(h).display)).toBe("none");
  await page.locator("video").evaluate((e) => (e.style.rotate = ""));
  await expect.poll(() => host.evaluate((h) => getComputedStyle(h).display)).toBe("block");
  await page.close();
});
for (const frameGen of [1, 2] as const)
  test(`steady playback at fractional display scales neither flickers nor rebuilds the picture (frame generation ${frameGen}×)`, async () => {
    await configure({ ...DEFAULTS, frameGen });
    for (const scale of [1.25, 1.5]) {
      const page = await context.newPage(),
        cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: scale, mobile: false });
      await page.goto(url);
      await page.evaluate(() => window.fixture.create(30, 1280));
      const host = page.locator("webscaly-player");
      await expect(host).toHaveAttribute("data-state", "active");
      await page.waitForTimeout(800);
      // Every switch between the enhanced and the original picture, canvas replacement and canvas resize.
      await host.evaluate((h) => {
        const root = h.shadowRoot!,
          w = window as any;
        w.flips = w.replaced = w.resized = 0;
        let canvas = root.querySelector("canvas")!,
          shown = canvas.style.display,
          size = `${canvas.width}x${canvas.height}`;
        new MutationObserver((records) => {
          for (const m of records)
            if (m.type === "childList" && [...m.addedNodes].some((n) => n instanceof HTMLCanvasElement)) w.replaced++;
          canvas = root.querySelector("canvas")!;
          if (canvas.style.display !== shown) {
            shown = canvas.style.display;
            w.flips++;
          }
        }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] });
        const poll = () => {
          const now = `${canvas.width}x${canvas.height}`;
          if (now !== size) {
            size = now;
            w.resized++;
          }
          requestAnimationFrame(poll);
        };
        poll();
      });
      const stop = await sampleAlignment(page);
      await page.waitForTimeout(2500);
      const result = await stop();
      const counts = await page.evaluate(() => ({ flips: (window as any).flips, replaced: (window as any).replaced, resized: (window as any).resized }));
      expect(counts, `display scale ${scale}`).toEqual({ flips: 0, replaced: 0, resized: 0 });
      expect(result.frames).toBeGreaterThan(40);
      expect(result.worst, `display scale ${scale}`).toBeLessThan(1);
      // A resolution switch (adaptive streaming) rebuilds once and lands back on the video, with one overlay.
      await page.evaluate(() => window.fixture.create(30, 960));
      await expect(host).toHaveCount(1);
      await expect(host).toHaveAttribute("data-state", "active");
      await expect.poll(() => alignedNow(page)).toBeLessThan(1);
      await page.close();
    }
  });
test("two similar second players do not take turns being enhanced", async () => {
  await configure();
  const page = await fixture();
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  // A main player and two smaller ones of about the same size, each well over 40 % of the main one.
  await page.addStyleTag({ content: ".player{width:560px!important}.row{display:flex;gap:16px;margin-top:12px}.row video{display:block}" });
  await page.evaluate(() => {
    const main = document.querySelector("video")!,
      row = document.createElement("div");
    row.className = "row";
    for (const id of ["b", "c"]) {
      const v = main.cloneNode(true) as HTMLVideoElement;
      v.id = id;
      v.removeAttribute("controls");
      v.style.cssText = "width:400px;height:225px";
      v.srcObject = main.srcObject;
      row.append(v);
      void v.play();
    }
    document.querySelector(".player")!.after(row);
  });
  await expect(page.locator("webscaly-player")).toHaveCount(2);
  // Every overlay added or removed from now on is a restart of an enhanced video.
  await page.evaluate(() => {
    const w = window as any;
    w.churn = 0;
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of [...r.addedNodes, ...r.removedNodes]) if ((n as Element).localName === "webscaly-player") w.churn++;
    }).observe(document.body, { childList: true, subtree: true });
    // The third video's size wavers around the second's, as a responsive grid does while it settles.
    let k = 0;
    w.waver = setInterval(() => {
      document.querySelector<HTMLElement>("#c")!.style.width = `${k++ % 2 ? 396 : 404}px`;
    }, 900);
  });
  await page.waitForTimeout(6000);
  expect(await page.evaluate(() => (window as any).churn)).toBe(0);
  await page.close();
});
test("the enhanced picture lands where object-fit and object-position put the video's picture", async () => {
  await configure({ ...DEFAULTS, comparison: false });
  const page = await context.newPage();
  await page.goto(url);
  // A still 16:9 picture: a red band along its left edge and a green band along its right edge.
  await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 360;
    const g = c.getContext("2d")!;
    const draw = () => {
      g.fillStyle = "#101010";
      g.fillRect(0, 0, 640, 360);
      g.fillStyle = "#e01010";
      g.fillRect(0, 0, 48, 360);
      g.fillStyle = "#10c010";
      g.fillRect(592, 0, 48, 360);
    };
    draw();
    const stream = c.captureStream(0),
      track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
    setInterval(() => {
      draw();
      track.requestFrame();
    }, 33);
    const v = document.querySelector("video")!;
    v.style.cssText = "width:640px;height:480px;object-fit:cover;object-position:0% 50%;background:#000";
    v.srcObject = stream;
    await v.play();
  });
  const host = page.locator("webscaly-player");
  await expect(host).toHaveAttribute("data-state", "active");
  await expect.poll(() => host.evaluate((h) => h.shadowRoot!.querySelector("canvas")!.style.display)).toBe("block");
  await page.waitForTimeout(300);
  const v = (await page.locator("video").boundingBox())!,
    red = (p: number[]) => p[0] > 150 && p[1] < 90,
    green = (p: number[]) => p[1] > 120 && p[0] < 90,
    dark = (p: number[]) => Math.max(...p) < 70;
  // cover, anchored left: scaled to 853×480, the red band covers the first 64 px and the green one is cut off.
  expect(red(await pixel(page, v.x + 40, v.y + 200))).toBe(true);
  expect(dark(await pixel(page, v.x + 90, v.y + 200))).toBe(true);
  expect(dark(await pixel(page, v.x + 620, v.y + 200))).toBe(true);
  // contain: 640×360 centred, with 60 px bands above and below; the green band reaches the right edge.
  await page.locator("video").evaluate((e) => (e.style.objectFit = "contain"));
  await page.waitForTimeout(300);
  expect(dark(await pixel(page, v.x + 20, v.y + 30))).toBe(true);
  expect(red(await pixel(page, v.x + 20, v.y + 200))).toBe(true);
  expect(green(await pixel(page, v.x + 620, v.y + 200))).toBe(true);
  await page.close();
});
test("fullscreen on the player keeps the enhanced picture on the video, and so does leaving it", async () => {
  await configure();
  const page = await fixture();
  await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const stop = await sampleAlignment(page);
  await page.click("#fullscreen");
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await expect.poll(() => alignedNow(page)).toBeLessThan(1);
  await page.waitForTimeout(400);
  await page.evaluate(() => document.exitFullscreen());
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  await expect.poll(() => alignedNow(page)).toBeLessThan(1);
  await page.waitForTimeout(300);
  const result = await stop();
  expect(result.frames).toBeGreaterThan(20);
  await page.close();
});
