// U1–U4 and popup accessibility: real extension popup over a real enhanced video.
import { test, expect, chromium, type BrowserContext, type Worker } from "@playwright/test";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DEFAULTS, EMPTY, TUNING, type Settings } from "../../src/shared/settings";

let context: BrowserContext, worker: Worker, id: string;
const origin = "http://127.0.0.1",
  url = origin + ":5173/tests/browser/fixture.html";
test.beforeAll(async () => {
  const directory = resolve("test-results/extension-popup-ui");
  await mkdir(directory, { recursive: true });
  // WEBSCALY_EXTENSION_DIR runs the same checks against an unpacked release ZIP (default: the dist build).
  await cp(process.env.WEBSCALY_EXTENSION_DIR ?? "dist", directory, { recursive: true });
  const m = JSON.parse(await readFile(resolve(directory, "manifest.json"), "utf8"));
  m.host_permissions = ["http://127.0.0.1/*"]; // static loopback grant, as in extension.spec.ts
  await writeFile(resolve(directory, "manifest.json"), JSON.stringify(m));
  context = await chromium.launchPersistentContext(await mkdtemp(resolve("test-results/popup-ui-profile-")), {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${directory}`, `--load-extension=${directory}`, "--lang=en-US"],
  });
  worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  id = new URL(worker.url()).host;
  for (const p of context.pages()) await p.close();
});
test.afterAll(async () => {
  await context?.close();
});

test("the popup separates toggles from actions, explains skipped frames and keeps stable names", async () => {
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    { ...EMPTY, preferences: { ...EMPTY.preferences, welcomed: true }, sites: [{ origin, subdomains: false, settings: { ...DEFAULTS, comparison: true } }] },
  );
  const video = await context.newPage();
  await video.goto(url);
  await video.evaluate(() => window.fixture.create(30, 640));
  await expect(video.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);

  // U1: the header carries the state; the card carries how ("WebGPU · Anime4K Balanced"), not "Enhancing" again.
  await expect(popup.getByRole("status").first()).toHaveText(/Enhancing/);
  const card = popup.getByRole("region", { name: "Live enhancement" });
  await expect(card.locator(".engine")).toHaveText(/^WebGPU · \S+/);
  await expect(card).not.toContainText("Enhancing");

  // U2: toggles expose their state; actions are plain buttons with their own group.
  const toggles = popup.getByRole("group", { name: "Show on the video" });
  for (const name of ["Compare", "Controls", "HUD"])
    await expect(toggles.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", /true|false/);
  await expect(toggles.getByRole("button", { name: "Compare", exact: true })).toHaveAttribute("aria-pressed", "true");
  const actions = popup.getByRole("group", { name: "Actions" });
  for (const name of ["Hold for original", "Snapshot"]) {
    const b = actions.getByRole("button", { name, exact: true });
    await expect(b).toBeVisible();
    expect(await b.getAttribute("aria-pressed")).toBeNull();
  }
  await toggles.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(toggles.getByRole("button", { name: "Compare", exact: true })).toHaveAttribute("aria-pressed", "false");

  // U3: "skipped" is explained on keyboard focus (and hover), as a described tooltip.
  const skipped = card.getByText(/\d+ skipped/);
  // Keyboard use (the mouse was used above; tooltips follow the input device).
  await popup.keyboard.press("Shift");
  await skipped.focus();
  const tip = popup.getByRole("tooltip");
  await expect(tip).toContainText("GPU was still busy");
  await expect(tip).toContainText("Playback is unaffected");
  expect(await skipped.getAttribute("aria-describedby")).toContain(await tip.getAttribute("id"));

  // The pause button keeps one name; its state is in aria-pressed.
  const pause = popup.getByRole("button", { name: "Pause WebScaly everywhere", exact: true });
  await expect(pause).toHaveAttribute("aria-pressed", "false");
  await pause.click();
  await expect(popup.getByRole("button", { name: "Pause WebScaly everywhere", exact: true })).toHaveAttribute("aria-pressed", "true");
  await popup.getByRole("button", { name: "Pause WebScaly everywhere", exact: true }).click();
  await expect(popup.getByRole("button", { name: "Pause WebScaly everywhere", exact: true })).toHaveAttribute("aria-pressed", "false");

  // The per-site switch has a visible label that is also its name.
  await expect(popup.getByRole("switch", { name: "Enhance", exact: true })).toBeVisible();
  await expect(popup.getByText("Enhance", { exact: true })).toBeVisible();
  await popup.close();
  await video.close();
});

test("before access is granted, the popup says what WebScaly reads next to the Allow action", async () => {
  await worker.evaluate(async (c) => chrome.storage.local.set({ webscalyConfig: c }), EMPTY);
  const popup = await context.newPage();
  // A popup opened as a page cannot read an unapproved tab's address (the toolbar popup gets it from activeTab).
  await popup.addInitScript(() => {
    const tab = { id: 987654, url: "https://video.example/watch", title: "Video" };
    chrome.tabs.get = (async () => tab) as unknown as typeof chrome.tabs.get;
    chrome.tabs.query = (async () => [tab]) as unknown as typeof chrome.tabs.query;
  });
  await popup.goto(`chrome-extension://${id}/popup.html?tab=987654`);
  await expect(popup.getByRole("button", { name: "Allow on this website" })).toBeVisible();
  const disclosure = popup.getByRole("list", { name: "How WebScaly works" });
  await expect(disclosure).toContainText("address and video frames");
  await expect(disclosure).toContainText("Nothing is uploaded");
  await expect(disclosure).toContainText("Runs only on websites you allow");
  // The longer disclosure must still fit the 360 × 600 popup without scrolling.
  const size = await popup.locator("main.popup").evaluate((e) => ({
    width: e.getBoundingClientRect().width,
    height: e.getBoundingClientRect().height,
    scroll: e.scrollHeight > e.clientHeight,
  }));
  expect(size.width).toBe(360);
  expect(size.height).toBeLessThanOrEqual(600);
  expect(size.scroll).toBe(false);
  await popup.screenshot({ path: "test-results/popup-unapproved.png" });
  await popup.close();
});

test("a player embedded from another website gets a two-step access card", async () => {
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    { ...EMPTY, preferences: { ...EMPTY.preferences, welcomed: true }, sites: [{ origin, subdomains: false, settings: DEFAULTS }] },
  );
  const page = await context.newPage();
  await page.goto(url);
  // A real cross-origin player: localhost is another origin than 127.0.0.1 and has no grant. It allows fullscreen
  // and is large and visible, like a video embed; the page itself plays nothing.
  await page.evaluate(() => {
    const f = document.createElement("iframe");
    f.src = "http://localhost:5173/tests/browser/fixture.html";
    f.allowFullscreen = true;
    Object.assign(f.style, { width: "480px", height: "270px", display: "block" });
    document.body.prepend(f);
  });
  // A small ad-like frame without fullscreen is never listed.
  await page.evaluate(() => {
    const f = document.createElement("iframe");
    f.src = "http://localhost:5173/tests/browser/fixture.html?ad";
    Object.assign(f.style, { width: "300px", height: "250px", display: "block" });
    document.body.prepend(f);
  });
  const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  const card = popup.getByRole("region", { name: "This video plays from another website" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Chrome approves each website separately");
  await expect(card).toContainText("Access stays limited to these websites");
  const steps = card.getByRole("list", { name: "Access for this video" }).getByRole("listitem");
  await expect(steps).toHaveCount(2);
  // Step 1: this page, already allowed. Step 2: the player's website, with its own Allow button.
  await expect(steps.nth(0)).toContainText("127.0.0.1");
  await expect(steps.nth(0)).toContainText("This page");
  await expect(steps.nth(0)).toContainText("Allowed");
  await expect(steps.nth(0).getByRole("button")).toHaveCount(0);
  await expect(steps.nth(1)).toContainText("localhost");
  await expect(steps.nth(1)).toContainText("Video player");
  await expect(steps.nth(1)).toContainText("Needs access");
  const allow = steps.nth(1).getByRole("button", { name: /^Allow localhost/ });
  await expect(allow).toBeEnabled();
  await expect(allow).toHaveText("Allow");
  // The card explains the missing video, so the "no playing video" message does not compete with it.
  await expect(popup.getByRole("region", { name: "Enhancement status" })).toHaveCount(0);
  const overflow = await popup.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await popup.screenshot({ path: "test-results/popup-embed-steps.png" });
  await popup.close();
  await page.close();
});

test("each reason for not enhancing gets its own plain explanation", async () => {
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    { ...EMPTY, preferences: { ...EMPTY.preferences, welcomed: true }, sites: [{ origin, subdomains: false, settings: DEFAULTS }] },
  );
  const renderer = (state: string, reason?: string) => ({
    state, reason, message: "raw", algorithm: "spatial", sourceFps: 0, outputFps: 0, gpuMs: null, dropped: 0, decoded: 0, resolution: "",
  });
  const status = (over: object) => ({ videos: 0, hiddenVideos: 0, previews: 0, renderers: [], embeds: [], frames: [], ...over });
  const cases = [
    { name: "protected", status: status({ videos: 1, renderers: [renderer("unavailable", "protected")] }), title: "Protected video", text: "browser extensions cannot enhance protected video", light: "Protected", viewer: false, tone: "neutral" },
    { name: "cross-origin", status: status({ videos: 1, renderers: [renderer("unavailable", "cross-origin")] }), title: "Direct access blocked", text: "does not let extensions read this player's video frames", light: "Blocked", viewer: true, tone: "blocked" },
    { name: "preview only", status: status({ previews: 2 }), title: "Only a preview is playing", text: "Small muted previews", light: "Standby", viewer: false, tone: "dark" },
    { name: "no player", status: status({}), title: "No playing video", text: "No main video is playing yet", light: "Standby", viewer: false, tone: "dark" },
  ];
  for (const c of cases) {
    const popup = await context.newPage();
    // The popup reads the tab's live status from the worker; here it is a fixed status for each state.
    await popup.addInitScript((s) => {
      const tab = { id: 4242, url: "http://127.0.0.1:5173/tests/browser/fixture.html", title: "Video" };
      chrome.tabs.get = (async () => tab) as unknown as typeof chrome.tabs.get;
      chrome.tabs.query = (async () => [tab]) as unknown as typeof chrome.tabs.query;
      const send = chrome.runtime.sendMessage.bind(chrome.runtime) as (...a: unknown[]) => Promise<unknown>;
      chrome.runtime.sendMessage = (async (m: { type?: string }, ...rest: unknown[]) =>
        m?.type === "webscaly:tab-status" ? { ok: true, value: s } : send(m, ...rest)) as unknown as typeof chrome.runtime.sendMessage;
    }, c.status);
    await popup.setViewportSize({ width: 360, height: 600 });
    await popup.goto(`chrome-extension://${id}/popup.html?tab=4242`);
    const stage = popup.getByRole("region", { name: "Enhancement status" });
    await expect(stage, c.name).toContainText(c.title);
    await expect(stage, c.name).toContainText(c.text);
    await expect(stage, c.name).toHaveClass(new RegExp(`(^| )${c.tone}( |$)`));
    await expect(popup.getByRole("status").first(), c.name).toHaveText(new RegExp(c.light));
    // The compatibility player only helps cross-origin frames; protected video is never offered a workaround.
    await expect(popup.getByRole("button", { name: "Open compatibility player" }), c.name).toHaveCount(c.viewer ? 1 : 0);
    await popup.close();
  }
});

/** A popup for a fixed tab and live status (no real video needed); `granted` adds live host grants. */
async function fixedPopup(status: object, granted: string[] = []) {
  const popup = await context.newPage();
  await popup.addInitScript(
    ({ s, granted }) => {
      const tab = { id: 4242, url: "http://127.0.0.1:5173/tests/browser/fixture.html", title: "Video" };
      chrome.tabs.get = (async () => tab) as unknown as typeof chrome.tabs.get;
      chrome.tabs.query = (async () => [tab]) as unknown as typeof chrome.tabs.query;
      const contains = chrome.permissions.contains.bind(chrome.permissions) as (p: chrome.permissions.Permissions) => Promise<boolean>;
      chrome.permissions.contains = (async (p: chrome.permissions.Permissions) =>
        (p.origins ?? []).every((o) => granted.includes(o)) || contains(p)) as unknown as typeof chrome.permissions.contains;
      const sent: unknown[] = ((window as any).sent = []);
      // Tab reloads and messages to the page's script are recorded, not performed.
      const reloaded: unknown[] = ((window as any).reloaded = []),
        tabMessages: unknown[] = ((window as any).tabMessages = []);
      chrome.tabs.reload = (async (tabId: number) => void reloaded.push(tabId)) as unknown as typeof chrome.tabs.reload;
      chrome.tabs.sendMessage = (async (tabId: number, m: unknown) => void tabMessages.push([tabId, m])) as unknown as typeof chrome.tabs.sendMessage;
      const send = chrome.runtime.sendMessage.bind(chrome.runtime) as (...a: unknown[]) => Promise<unknown>;
      chrome.runtime.sendMessage = (async (m: { type?: string }, ...rest: unknown[]) => {
        if (m?.type === "webscaly:tab-status") return { ok: true, value: s };
        // Approvals are recorded, not sent: Chrome's permission prompt cannot be answered here.
        if (m?.type === "webscaly:approve") {
          sent.push(m);
          return { ok: false, error: "Website access was declined.", errorKey: "error_access_declined" };
        }
        return send(m, ...rest);
      }) as unknown as typeof chrome.runtime.sendMessage;
    },
    { s: status, granted },
  );
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.goto(`chrome-extension://${id}/popup.html?tab=4242`);
  return popup;
}
const noVideo = { videos: 0, hiddenVideos: 0, previews: 0, renderers: [], embeds: [], frames: [] };

test("one-click preset pills apply a preset, and Custom marks and opens manual changes", async () => {
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    { ...EMPTY, preferences: { ...EMPTY.preferences, welcomed: true }, sites: [{ origin, subdomains: false, settings: DEFAULTS }] },
  );
  const popup = await fixedPopup(noVideo);
  const row = popup.locator(".preset-row");
  await expect(row).toHaveAttribute("role", "group");
  for (const name of ["Anime", "Live action", "Compressed"]) await expect(row.getByRole("button", { name, exact: true })).toBeVisible();
  const custom = row.getByRole("button", { name: "Custom" });
  await row.getByRole("button", { name: "Compressed", exact: true }).click();
  await expect(row.getByRole("button", { name: "Compressed", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(row.getByRole("button", { name: "Anime", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(custom).toHaveAttribute("data-current", "false");
  await expect
    .poll(() => worker.evaluate(async () => ((await chrome.storage.local.get("webscalyConfig")).webscalyConfig as any).sites[0].settings))
    .toMatchObject({ algorithm: "fsrcnnx", deblock: 0.6, deband: 0.45 });
  // Custom opens fine-tuning; a manual change there turns the preset off and Custom on.
  await expect(custom).toHaveAttribute("aria-expanded", "false");
  await custom.click();
  await expect(custom).toHaveAttribute("aria-expanded", "true");
  const deblock = popup.locator("#fine-tune").getByRole("slider", { name: "Deblock" });
  await expect(deblock).toHaveValue("0.6");
  await deblock.focus();
  await popup.keyboard.press("ArrowRight");
  await expect(row.getByRole("button", { name: "Compressed", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(custom).toHaveAttribute("data-current", "true");
  const height = await popup.locator("main.popup").evaluate((e) => e.getBoundingClientRect().height);
  expect(height).toBeGreaterThan(0);
  await custom.click();
  await expect(popup.locator("#fine-tune")).toHaveCount(0);
  const closed = await popup.locator("main.popup").evaluate((e) => ({ h: e.getBoundingClientRect().height, scroll: e.scrollHeight > e.clientHeight }));
  expect(closed.h).toBeLessThanOrEqual(600);
  expect(closed.scroll).toBe(false);
  expect(await popup.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await popup.close();
});

test("a remembered player shows its step before the page's frames are found, only while its access is missing", async () => {
  const player = "http://localhost";
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    {
      ...EMPTY,
      preferences: { ...EMPTY.preferences, welcomed: true },
      sites: [
        { origin, subdomains: false, settings: DEFAULTS },
        { origin: player, subdomains: false, settings: DEFAULTS },
      ],
      pairs: [{ page: origin, player }],
    },
  );
  // No frames discovered yet (embeds: []), and the player's website has lost its access.
  let popup = await fixedPopup(noVideo);
  const card = popup.getByRole("region", { name: "This video plays from another website" });
  await expect(card).toBeVisible();
  const steps = card.getByRole("list", { name: "Access for this video" }).getByRole("listitem");
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(0)).toContainText("Allowed");
  await expect(steps.nth(1)).toContainText("localhost");
  await expect(steps.nth(1)).toContainText("Needs access");
  // Allowing it again remembers the pair with this page.
  await steps.nth(1).getByRole("button", { name: /^Allow localhost/ }).click();
  await expect.poll(() => popup.evaluate(() => (window as any).sent)).toEqual([
    expect.objectContaining({ type: "webscaly:approve", origin: player, pairWith: origin }),
  ]);
  await popup.close();
  // With the player's access live, there is nothing to ask.
  popup = await fixedPopup(noVideo, ["http://localhost/*"]);
  await expect(popup.getByRole("region", { name: "Enhancement status" })).toBeVisible();
  await expect(popup.getByRole("region", { name: "This video plays from another website" })).toHaveCount(0);
  await popup.close();
});

test("Copy diagnostics puts plain text without any address on the clipboard and sends nothing", async () => {
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    { ...EMPTY, preferences: { ...EMPTY.preferences, welcomed: true }, sites: [{ origin, subdomains: false, settings: DEFAULTS }] },
  );
  const video = await context.newPage();
  await video.goto(url);
  await video.evaluate(() => window.fixture.create(30, 640));
  await expect(video.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const page = await context.newPage();
  await page.addInitScript(() => {
    (window as any).copied = [];
    (window as any).requests = 0;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void (window as any).copied.push(text) },
    });
    const count = () => (window as any).requests++;
    const fetch = window.fetch.bind(window);
    window.fetch = ((...a: Parameters<typeof fetch>) => (count(), fetch(...a))) as typeof fetch;
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...a: unknown[]) {
      count();
      return (open as any).apply(this, a);
    } as typeof open;
    navigator.sendBeacon = (() => (count(), true)) as typeof navigator.sendBeacon;
  });
  await page.goto(`chrome-extension://${id}/options.html?tab=${tabId}`);
  await page.getByRole("button", { name: "Diagnostics", exact: false }).first().click();
  await expect(page.locator("[data-diagnostics-copy]")).toHaveText("Copy diagnostics");
  const requestsBefore = await page.evaluate(() => (window as any).requests);
  await page.locator("[data-diagnostics-copy]").click();
  await expect(page.locator("[data-diagnostics-copy]")).toHaveText("Copied");
  const text = await page.evaluate(() => (window as any).copied[0] as string);
  expect(text.split("\n")[0]).toBe("WebScaly diagnostics");
  for (const line of ["Extension: ", "Browser: Chrome ", "Language: en", "Backend: ", "Adapter: ", "Players: 1 enhanced", "  State: active; failure: none", "  Preset: ", "  Deblock: ", "  Resolution: source ", "  FPS: source ", "  Slowdown: none; suggested engine: "])
    expect(text).toContain(line);
  expect(text).not.toMatch(/:\/\/|127\.0\.0\.1|localhost|fixture|chrome-extension|[A-Za-z]:\\|\/Users\/|\/home\//);
  expect(await page.evaluate(() => (window as any).requests)).toBe(requestsBefore);
  // The same button sits in About, without a tab's players.
  await page.goto(`chrome-extension://${id}/options.html?section=About`);
  await page.locator("[data-diagnostics-copy]").click();
  await expect(page.locator("[data-diagnostics-copy]")).toHaveText("Copied");
  const about = await page.evaluate(() => (window as any).copied[0] as string);
  expect(about).toContain("Players: no tab inspected");
  expect(about).not.toMatch(/:\/\//);
  await page.close();
  await video.close();
});

// 0.7: reload prompt, engine suggestion, slowdown offer, per-engine memory.
const stored = () =>
  worker.evaluate(async () => ((await chrome.storage.local.get("webscalyConfig")).webscalyConfig as any));
async function profile(settings: Partial<Settings> = {}, preferences: object = {}) {
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    {
      ...EMPTY,
      preferences: { ...EMPTY.preferences, welcomed: true, ...preferences },
      sites: [{ origin, subdomains: false, settings: { ...DEFAULTS, ...settings } }],
    },
  );
}
const enhancing = (extra: object = {}) => ({
  videos: 1, hiddenVideos: 0, previews: 0, embeds: [], frames: [{ frameId: 0, origin, videos: 1 }],
  renderers: [{
    state: "active", message: "raw", algorithm: "spatial", quality: "quality", sourceFps: 30, outputFps: 30, gpuMs: 4.2,
    dropped: 3, decoded: 900, resolution: "1280×720 → 2560×1440", backend: "WebGPU", origin, ...extra,
  }],
});

test("with no video found, the popup offers to reload this tab only", async () => {
  await profile();
  let popup = await fixedPopup(noVideo);
  const stage = popup.getByRole("region", { name: "Enhancement status" });
  await expect(stage).toContainText("No main video is playing yet");
  await expect(stage).toContainText("reload the page so WebScaly can find it");
  await stage.getByRole("button", { name: "Reload page" }).click();
  await expect.poll(() => popup.evaluate(() => (window as any).reloaded)).toEqual([4242]);
  await popup.close();
  // Not for previews alone, a player that is starting, or while enhancement is off.
  for (const [status, settings] of [
    [{ ...noVideo, previews: 2 }, {}],
    [{ ...noVideo, videos: 1 }, {}],
    [noVideo, { enabled: false }],
  ] as const) {
    await profile(settings);
    popup = await fixedPopup(status);
    await expect(popup.getByRole("region", { name: "Enhancement status" })).toBeVisible();
    await expect(popup.getByRole("button", { name: "Reload page" })).toHaveCount(0);
    await popup.close();
  }
});

test("an engine suggestion switches the engine in one click, and × hides it for this video", async () => {
  await profile({ algorithm: "spatial", strength: 0.42 });
  const popup = await fixedPopup(enhancing({ hint: "animation", recommend: "anime4k" }));
  const banner = popup.getByRole("status", { name: "Engine suggestion" });
  await expect(banner).toHaveText(/Anime detected: Anime4K is recommended\./);
  // Above the Engine selector.
  const bannerBox = (await banner.boundingBox())!,
    engineBox = (await popup.getByRole("radiogroup", { name: "Engine" }).boundingBox())!;
  expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(engineBox.y);
  await banner.getByRole("button", { name: "Dismiss suggestion" }).click();
  await expect
    .poll(() => popup.evaluate(() => (window as any).tabMessages))
    .toEqual([[4242, { type: "webscaly:action", action: "dismiss-suggestion" }]]);
  await banner.getByRole("button", { name: "Switch" }).click();
  await expect.poll(async () => (await stored()).sites[0].settings.algorithm).toBe("anime4k");
  expect((await stored()).sites[0].settings.engines.spatial.strength).toBe(0.42);
  await expect(banner).toHaveCount(0);
  await expect(popup.getByRole("radio", { name: "Anime4K" })).toBeChecked();
  await popup.close();
  // Camera footage on Anime4K suggests FSRCNNX.
  await profile({ algorithm: "anime4k" });
  const live = await fixedPopup(enhancing({ algorithm: "anime4k", hint: "live", recommend: "fsrcnnx" }));
  await expect(live.getByRole("status", { name: "Engine suggestion" })).toHaveText(/Camera footage detected: FSRCNNX is recommended\./);
  await live.close();
});

test("a slowdown is offered, never applied: Lower quality and Don't show again", async () => {
  await profile({ algorithm: "spatial", quality: "quality" });
  let popup = await fixedPopup(enhancing({ slowdown: true, hint: "animation", recommend: "anime4k" }));
  const offer = popup.getByRole("group", { name: "Slowdown" });
  await expect(popup.getByRole("region", { name: "Live enhancement" })).toContainText("Slowing down: the GPU can't keep up.");
  await expect(offer).toHaveAccessibleDescription("Slowing down: the GPU can't keep up.");
  // One banner at a time: the slowdown comes before an engine suggestion.
  await expect(popup.getByRole("status", { name: "Engine suggestion" })).toHaveCount(0);
  expect((await stored()).sites[0].settings.quality).toBe("quality");
  await offer.getByRole("button", { name: "Lower quality" }).click();
  await expect.poll(async () => (await stored()).sites[0].settings).toMatchObject({ quality: "balanced", ...TUNING.spatial.balanced });
  await expect(popup.getByRole("radiogroup", { name: "Quality" }).getByRole("radio", { name: "Balanced" })).toBeChecked();
  await offer.getByRole("button", { name: "Don't show again" }).click();
  await expect.poll(async () => (await stored()).preferences.slowdownPrompt).toBe(false);
  await expect(offer).toHaveCount(0);
  await popup.close();
  // Settings → Behavior turns the offer back on.
  const settings = await context.newPage();
  await settings.goto(`chrome-extension://${id}/options.html?section=Behavior`);
  const toggle = settings.getByRole("switch", { name: /Suggest lowering quality/ });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect.poll(async () => (await stored()).preferences.slowdownPrompt).toBe(true);
  await settings.close();
  // Nothing lighter at Fast and 360p: nothing is offered.
  await profile({ quality: "fast", maxHeight: 360 });
  popup = await fixedPopup(enhancing({ quality: "fast", slowdown: true }));
  await expect(popup.getByRole("region", { name: "Live enhancement" })).toBeVisible();
  await expect(popup.getByRole("group", { name: "Slowdown" })).toHaveCount(0);
  await popup.close();
});

test("the Quality selector shows the level that actually runs under battery saver", async () => {
  await profile({ quality: "quality" });
  const popup = await fixedPopup(
    enhancing({ quality: "fast", adaptive: "Battery saver", adaptiveSteps: [{ key: "note_battery" }], picture: { quality: "fast", maxHeight: 1080 } }),
  );
  const quality = popup.getByRole("radiogroup", { name: "Quality" });
  await expect(quality.getByRole("radio", { name: "Fast" })).toBeChecked();
  await expect(popup.getByRole("region", { name: "Live enhancement" })).toContainText("Battery saver");
  expect((await stored()).sites[0].settings.quality).toBe("quality");
  await popup.close();
});

test("under battery saver, Lower quality lowers the size limit below what runs and keeps the saved quality", async () => {
  await profile({ quality: "quality", maxHeight: 1440 });
  const popup = await fixedPopup(
    enhancing({
      quality: "fast", slowdown: true, adaptive: "Battery saver", adaptiveSteps: [{ key: "note_battery" }],
      picture: { quality: "fast", maxHeight: 1080 },
    }),
  );
  await popup.getByRole("group", { name: "Slowdown" }).getByRole("button", { name: "Lower quality" }).click();
  await expect.poll(async () => (await stored()).sites[0].settings).toMatchObject({ quality: "quality", maxHeight: 720 });
  await popup.close();
});

test("each engine keeps its own settings, and Settings restores one engine's defaults", async () => {
  await profile({ algorithm: "spatial", strength: 0.42, deblock: 0.3 });
  const popup = await fixedPopup(noVideo);
  const engine = popup.getByRole("radiogroup", { name: "Engine" });
  await engine.getByRole("radio", { name: "Anime4K" }).check();
  await expect.poll(async () => (await stored()).sites[0].settings).toMatchObject({
    algorithm: "anime4k", strength: TUNING.anime4k.quality.strength, deblock: 0, engines: { spatial: { strength: 0.42, deblock: 0.3 } },
  });
  await engine.getByRole("radio", { name: /Spatial/ }).check();
  await expect.poll(async () => (await stored()).sites[0].settings).toMatchObject({ algorithm: "spatial", strength: 0.42, deblock: 0.3 });
  await popup.close();
  const settings = await context.newPage();
  await settings.goto(`chrome-extension://${id}/options.html?section=Enhancement&profile=${encodeURIComponent(origin)}`);
  const restore = settings.getByRole("button", { name: "Restore Spatial Detail defaults" });
  await expect(restore).toBeEnabled();
  await restore.click();
  await expect.poll(async () => (await stored()).sites[0].settings).toMatchObject({
    algorithm: "spatial", quality: "quality", ...TUNING.spatial.quality, deblock: 0,
  });
  await expect(restore).toBeDisabled();
  // Anime4K's remembered values are untouched.
  expect((await stored()).sites[0].settings.engines.anime4k.strength).toBe(TUNING.anime4k.quality.strength);
  await settings.close();
});
