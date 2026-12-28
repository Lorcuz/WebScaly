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
  for (const name of ["Compare", "Controls", "HUD", "FPS counter"])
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

test("without access to every website, Allow asks Chrome for this website only", async () => {
  // As after switching back to "Ask for each website": no scheme-wide grant, so Chrome's prompt is per website.
  await worker.evaluate(async (c) => chrome.storage.local.set({ webscalyConfig: c }), EMPTY);
  await worker.evaluate(() => {
    const w = self as unknown as { asked: unknown[]; prompt?: typeof chrome.permissions.request };
    w.asked = [];
    w.prompt ??= chrome.permissions.request;
    // Chrome's prompt cannot be answered in an automated browser: record what was asked and decline.
    chrome.permissions.request = (async (p: chrome.permissions.Permissions) => {
      w.asked.push(p.origins);
      return false;
    }) as typeof chrome.permissions.request;
  });
  const popup = await context.newPage();
  await popup.addInitScript(() => {
    const tab = { id: 987655, url: "https://video.example/watch", title: "Video" };
    chrome.tabs.get = (async () => tab) as unknown as typeof chrome.tabs.get;
    chrome.tabs.query = (async () => [tab]) as unknown as typeof chrome.tabs.query;
  });
  await popup.goto(`chrome-extension://${id}/popup.html?tab=987655`);
  await expect(popup.getByRole("list", { name: "How WebScaly works" })).toContainText("Runs only on websites you allow");
  await popup.getByRole("button", { name: "Allow on this website" }).click();
  await expect.poll(() => worker.evaluate(() => (self as unknown as { asked: unknown[] }).asked)).toEqual([["https://video.example/*"]]);
  await expect(popup.getByRole("button", { name: "Allow on this website" })).toBeVisible();
  await worker.evaluate(() => {
    const w = self as unknown as { prompt?: typeof chrome.permissions.request };
    if (w.prompt) chrome.permissions.request = w.prompt;
  });
  expect(((await worker.evaluate(async () => (await chrome.storage.local.get("webscalyConfig")).webscalyConfig)) as { sites: unknown[] }).sites).toEqual([]);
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

test("FSRCNNX running without its network says so beside the engine name, and only then", async () => {
  await profile({ algorithm: "fsrcnnx" });
  // The renderer reports what it built (Diagnostics.fsrcnnx); the selected upscaler stays FSRCNNX either way.
  let popup = await fixedPopup(enhancing({ algorithm: "fsrcnnx", fsrcnnx: "native", resolution: "1280×720 → 1365×768" }));
  const line = popup.getByRole("region", { name: "Live enhancement" }).locator(".label.engine");
  await expect(line).toHaveText(/^WebGPU · FSRCNNX Quality\s*Native$/);
  const badge = line.locator(".path-badge");
  await expect(badge).toHaveAttribute("data-help", /without its network/);
  await expect(popup.getByRole("radio", { name: "FSRCNNX" })).toBeChecked();
  await popup.close();
  popup = await fixedPopup(enhancing({ algorithm: "fsrcnnx", fsrcnnx: "network", resolution: "1280×720 → 1440×810" }));
  await expect(popup.getByRole("region", { name: "Live enhancement" }).locator(".label.engine")).toHaveText("WebGPU · FSRCNNX Quality");
  await expect(popup.locator(".path-badge")).toHaveCount(0);
  await popup.close();
  // Another engine never shows it, whatever the field says.
  popup = await fixedPopup(enhancing({ algorithm: "spatial", fsrcnnx: "native" }));
  await expect(popup.locator(".path-badge")).toHaveCount(0);
  await popup.close();
});

test("camera footage on Anime4K suggests FSRCNNX in one click, × hides it for this video, and Anime4K is never suggested", async () => {
  // Animation is never answered with a suggestion, whatever the status carries (content-hint.ts recommendEngine):
  // camera footage was read as drawn in real playback, so pushing Anime4K was wrong too often.
  await profile({ algorithm: "spatial", strength: 0.42 });
  let popup = await fixedPopup(enhancing({ hint: "animation", recommend: "anime4k" }));
  await expect(popup.getByRole("region", { name: "Live enhancement" })).toBeVisible();
  await expect(popup.getByRole("status", { name: "Upscaler suggestion" })).toHaveCount(0);
  await expect(popup.getByText(/Anime4K is recommended/)).toHaveCount(0);
  await popup.close();
  await profile({ algorithm: "anime4k", strength: 0.42 });
  popup = await fixedPopup(enhancing({ algorithm: "anime4k", hint: "live", recommend: "fsrcnnx" }));
  const banner = popup.getByRole("status", { name: "Upscaler suggestion" });
  await expect(banner).toHaveText(/Camera footage detected: FSRCNNX is recommended\./);
  // Above the Engine selector.
  const bannerBox = (await banner.boundingBox())!,
    engineBox = (await popup.getByRole("radiogroup", { name: "Upscaler" }).boundingBox())!;
  expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(engineBox.y);
  await banner.getByRole("button", { name: "Dismiss suggestion" }).click();
  await expect
    .poll(() => popup.evaluate(() => (window as any).tabMessages))
    .toEqual([[4242, { type: "webscaly:action", action: "dismiss-suggestion" }]]);
  await banner.getByRole("button", { name: "Switch" }).click();
  await expect.poll(async () => (await stored()).sites[0].settings.algorithm).toBe("fsrcnnx");
  expect((await stored()).sites[0].settings.engines.anime4k.strength).toBe(0.42);
  await expect(banner).toHaveCount(0);
  await expect(popup.getByRole("radio", { name: "FSRCNNX" })).toBeChecked();
  await popup.close();
});

test("a slowdown is offered, never applied: Lower quality and Don't show again", async () => {
  await profile({ algorithm: "spatial", quality: "quality" });
  let popup = await fixedPopup(enhancing({ slowdown: true, hint: "live", recommend: "fsrcnnx" }));
  const offer = popup.getByRole("group", { name: "Slowdown" });
  await expect(popup.getByRole("region", { name: "Live enhancement" })).toContainText("Slowing down: the GPU can't keep up.");
  await expect(offer).toHaveAccessibleDescription("Slowing down: the GPU can't keep up.");
  // One banner at a time: the slowdown comes before an engine suggestion.
  await expect(popup.getByRole("status", { name: "Upscaler suggestion" })).toHaveCount(0);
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

test("a slowdown on FSRCNNX offers a switch to Spatial Detail, not a level that changes nothing", async () => {
  await profile({ algorithm: "fsrcnnx", ...TUNING.fsrcnnx.quality, quality: "quality" });
  const popup = await fixedPopup(enhancing({ algorithm: "fsrcnnx", slowdown: true }));
  const offer = popup.getByRole("group", { name: "Slowdown" });
  await expect(offer.getByRole("button", { name: "Lower quality" })).toHaveCount(0);
  await offer.getByRole("button", { name: "Switch to Spatial Detail" }).click();
  await expect.poll(async () => (await stored()).sites[0].settings).toMatchObject({ algorithm: "spatial", ...TUNING.spatial.quality });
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

test("each upscaler keeps its own settings, and Settings restores one upscaler's defaults", async () => {
  await profile({ algorithm: "spatial", strength: 0.42, deblock: 0.3 });
  const popup = await fixedPopup(noVideo);
  const engine = popup.getByRole("radiogroup", { name: "Upscaler" });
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

/** The stored settings of the loopback test website. */
/** Opens the toolbar's Frame Generation menu inside its frame and picks a multiplier (1 is Off). */
const frameGen = async (toolbar: import("@playwright/test").FrameLocator, value: 1 | 2 | 3 | 4) => {
  await toolbar.locator("#framegen").getByRole("combobox").click();
  await toolbar.locator(`#framegen [role="option"][data-value="${value}"]`).click();
};
const siteSettings = async () =>
  ((await worker.evaluate(async () => (await chrome.storage.local.get("webscalyConfig")).webscalyConfig)) as { sites: { settings: Settings }[] })
    .sites[0].settings;

test("frame generation has its own box beside the upscaler's, shows its mode buttons only while on, and the card reports it", async () => {
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    { ...EMPTY, preferences: { ...EMPTY.preferences, welcomed: true }, sites: [{ origin, subdomains: false, settings: DEFAULTS }] },
  );
  const video = await context.newPage();
  await video.goto(url);
  await video.evaluate(() => window.fixture.create(30, 640));
  await expect(video.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  const picture = popup.getByRole("region", { name: "Picture" });
  // Two boxes: the upscaler with its quality, then frame generation with its interpolation mode.
  await expect(picture.locator(".pick-box")).toHaveCount(2);
  const upscaling = picture.getByRole("group", { name: "Upscaling" });
  await expect(upscaling.getByRole("radiogroup", { name: "Upscaler" })).toBeVisible();
  await expect(upscaling.getByRole("radiogroup", { name: "Quality" })).toBeVisible();
  const box = picture.getByRole("group", { name: "Frame generation" });
  const multiplier = box.getByRole("radiogroup", { name: "Frame generation" });
  await expect(multiplier.getByRole("radio", { name: "Off" })).toBeChecked();
  // Not inside Custom: visible without opening it, and its mode is hidden while Off.
  await expect(popup.locator(".fine-tune")).toHaveCount(0);
  const mode = box.getByRole("radiogroup", { name: "Interpolation" });
  await expect(mode).toHaveCount(0);
  await multiplier.getByRole("radio", { name: "2×" }).click();
  await expect.poll(async () => (await siteSettings()).frameGen).toBe(2);
  // A row of three buttons like the other rows: no menu, no native dropdown, no bars.
  await expect(mode.getByRole("radio")).toHaveCount(3);
  await expect(mode.getByRole("radio", { name: "Balanced", exact: true })).toBeChecked();
  await expect(picture.locator("select")).toHaveCount(0);
  await expect(popup.locator(".level-bars, .pop-select, .pop-menu")).toHaveCount(0);
  // Under the multiplier, in the same column and at the same size; each option on one line, with a hint.
  const [a, b] = await Promise.all([multiplier.boundingBox(), mode.boundingBox()]);
  expect(b!.y).toBeGreaterThan(a!.y + a!.height - 1);
  expect(Math.abs(a!.x - b!.x)).toBeLessThan(1);
  expect(Math.abs(a!.width - b!.width)).toBeLessThan(1);
  expect(Math.abs(a!.height - b!.height)).toBeLessThan(1);
  expect(
    await mode.locator("label").evaluateAll((labels) =>
      labels.every((l) => l.getBoundingClientRect().height < 36 && l.scrollWidth <= l.clientWidth + 1 && !!(l as HTMLElement).dataset.help),
    ),
  ).toBe(true);
  // Both rows sit inside the frame generation box, apart from the upscaling box.
  const [outer, first] = await Promise.all([box.boundingBox(), upscaling.boundingBox()]);
  expect(outer!.y).toBeGreaterThan(first!.y + first!.height);
  expect(b!.y + b!.height).toBeLessThanOrEqual(outer!.y + outer!.height);
  await mode.getByRole("radio", { name: "Quality", exact: true }).click();
  await expect.poll(async () => (await siteSettings()).frameGenQuality).toBe("quality");
  // Keyboard: the arrow keys move between modes as in any radio group.
  await mode.getByRole("radio", { name: "Quality", exact: true }).focus();
  await popup.keyboard.press("ArrowLeft");
  await expect.poll(async () => (await siteSettings()).frameGenQuality).toBe("balanced");
  await popup.keyboard.press("ArrowRight");
  await expect.poll(async () => (await siteSettings()).frameGenQuality).toBe("quality");
  // The live card: the rate change and a "2× · Quality" badge on the existing lines.
  const card = popup.getByRole("region", { name: "Live enhancement" });
  await expect(card.locator(".fg-badge.on")).toHaveText("2× · Quality", { timeout: 20000 });
  await expect(card).toContainText(/\d+ → \d+ fps/);
  // Hold for original and Snapshot moved into the card, with their names.
  const actions = card.getByRole("group", { name: "Actions" });
  await expect(actions.getByRole("button", { name: "Hold for original", exact: true })).toBeEnabled();
  await expect(actions.getByRole("button", { name: "Snapshot", exact: true })).toBeEnabled();
  // The FPS counter is an on-video toggle next to Compare, Controls and HUD.
  const fps = popup.getByRole("group", { name: "Show on the video" }).getByRole("button", { name: "FPS counter", exact: true });
  await expect(fps).toHaveAttribute("aria-pressed", "false");
  await fps.click();
  await expect(fps).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await siteSettings()).fpsCounter).toBe(true);
  await expect(video.locator("webscaly-player")).toHaveAttribute("data-fps", /^\d+ → \d+ fps$/, { timeout: 10000 });
  // A preset changes the picture only: frame generation keeps its multiplier and mode.
  await popup.getByRole("group", { name: "Presets" }).getByRole("button", { name: "Anime", exact: true }).click();
  await expect.poll(async () => (await siteSettings()).algorithm).toBe("anime4k");
  expect(await siteSettings()).toMatchObject({ frameGen: 2, frameGenQuality: "quality", fpsCounter: true });
  await multiplier.getByRole("radio", { name: "Off" }).click();
  await expect(mode).toHaveCount(0);
  await expect.poll(async () => (await siteSettings()).frameGen).toBe(1);
  await popup.close();
  await video.close();
});

test("the on-player toolbar picks frame generation directly and toggles the FPS counter, with a confirmation on the video", async () => {
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    { ...EMPTY, preferences: { ...EMPTY.preferences, welcomed: true }, sites: [{ origin, subdomains: false, settings: { ...DEFAULTS, controls: true } }] },
  );
  const video = await context.newPage();
  await video.goto(url);
  await video.evaluate(() => window.fixture.create(30, 640));
  const player = video.locator("webscaly-player");
  await expect(player).toHaveAttribute("data-state", "active");
  const toolbar = video.frameLocator('iframe[src*="role=toolbar"]');
  const fg = toolbar.locator("#framegen").getByRole("combobox", { name: "Frame generation" });
  const shown = toolbar.locator("#framegen .current");
  await expect(shown).toHaveText("Off");
  // Every multiplier is one choice away, in both directions; nothing is passed through on the way.
  for (const [value, label] of [[4, "4×"], [1, "Off"], [2, "2×"], [3, "3×"], [1, "Off"]] as const) {
    await frameGen(toolbar, value);
    await expect(shown).toHaveText(label);
    await expect(player.locator(".toast")).toHaveText(`Frame generation · ${label}`);
    await expect.poll(async () => (await siteSettings()).frameGen).toBe(value);
  }
  // Keyboard: Enter opens, arrows move, Escape closes without a change and keeps the focus on the button.
  await fg.focus();
  await fg.press("Enter");
  await expect(fg).toHaveAttribute("aria-expanded", "true");
  await fg.press("ArrowDown");
  await fg.press("Escape");
  await expect(fg).toHaveAttribute("aria-expanded", "false");
  await expect(fg).toBeFocused();
  expect((await siteSettings()).frameGen).toBe(1);
  await fg.press("Enter");
  await fg.press("ArrowDown");
  await fg.press("Enter");
  await expect.poll(async () => (await siteSettings()).frameGen).toBe(2);
  const fps = toolbar.getByRole("button", { name: "FPS counter", exact: true });
  await expect(fps).toHaveAttribute("aria-pressed", "false");
  await fps.click();
  await expect(fps).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await siteSettings()).fpsCounter).toBe(true);
  await expect(player).toHaveAttribute("data-fps", /fps$/, { timeout: 10000 });
  await video.close();
});

test("a heavy choice the graphics card may not manage is confirmed before anything is saved", async () => {
  // A test card profile in the session cache; detection itself is not replaced.
  const card = (profile: object) => worker.evaluate(async (p) => chrome.storage.session.set({ webscalyGpu: p }), profile);
  const weak = { kind: "known", name: "Test card", score: 12, vendor: "Intel", integrated: true };
  const config = (patch: Partial<Settings>, language = "default") =>
    worker.evaluate(async (c) => chrome.storage.local.set({ webscalyConfig: c }), {
      ...EMPTY,
      preferences: { ...EMPTY.preferences, welcomed: true, language },
      sites: [{ origin, subdomains: false, settings: { ...DEFAULTS, adaptive: false, algorithm: "spatial", ...patch } }],
    });
  const saved = () =>
    worker.evaluate(async () => ((await chrome.storage.local.get("webscalyConfig")).webscalyConfig as { sites: { settings: Settings }[] }).sites[0].settings);
  const muted = () => worker.evaluate(async () => (await chrome.storage.local.get("webscalyLoadMuted")).webscalyLoadMuted ?? []);
  await worker.evaluate(async () => chrome.storage.local.remove("webscalyLoadMuted"));
  await config({});
  await card(weak);
  const video = await context.newPage();
  await video.goto(url);
  await video.evaluate(() => window.fixture.create(30, 1280));
  const player = video.locator("webscaly-player");
  await expect(player).toHaveAttribute("data-state", "active");
  const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await expect(popup.locator(".stage .engine")).toContainText("Spatial");
  const dialog = popup.getByRole("alertdialog");
  const upscaler = popup.getByRole("radiogroup", { name: "Upscaler", exact: true });
  const anime = upscaler.getByRole("radio", { name: /^Anime4K/ });

  // Asked first: nothing is saved, loaded or swapped while the question is open, and Escape leaves it so.
  await anime.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("on Test card");
  await expect(dialog).toContainText("Bottleneck: Upscaler");
  await expect(dialog.getByRole("button", { name: "Do not activate" })).toBeFocused();
  await popup.waitForTimeout(600);
  expect((await saved()).algorithm).toBe("spatial");
  await expect(popup.locator(".stage .engine")).toContainText("Spatial");
  await expect(popup.locator(".switch-bar.on")).toHaveCount(0);
  await popup.screenshot({ path: "test-results/popup-gate-anime4k.png" });
  await popup.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(anime).not.toBeChecked();
  expect((await saved()).algorithm).toBe("spatial");

  // "Do not activate" with the box ticked still mutes that upscaler only.
  await anime.click();
  await dialog.getByRole("button", { name: "Activate anyway" }).click();
  await expect.poll(async () => (await saved()).algorithm).toBe("anime4k");
  await expect(popup.locator(".stage .engine")).toContainText("Anime4K");
  expect(await muted()).toEqual([]);

  // Lighter moves are never asked about.
  await upscaler.getByRole("radio", { name: /^Spatial/ }).click();
  await expect.poll(async () => (await saved()).algorithm).toBe("spatial");
  await expect(dialog).toHaveCount(0);

  // "Don't show again" is kept per upscaler.
  await anime.click();
  await dialog.getByRole("checkbox", { name: "Don't show again for Anime4K" }).check();
  await dialog.getByRole("button", { name: "Activate anyway" }).click();
  await expect.poll(muted).toEqual(["anime4k"]);
  await upscaler.getByRole("radio", { name: /^Spatial/ }).click();
  await anime.click();
  await expect.poll(async () => (await saved()).algorithm).toBe("anime4k");
  await expect(dialog).toHaveCount(0);
  await upscaler.getByRole("radio", { name: /^Spatial/ }).click();
  // Frame generation has its own key: muting an upscaler does not mute it.
  await popup.getByRole("radiogroup", { name: "Frame generation" }).getByRole("radio", { name: "4×" }).click();
  await expect(dialog.getByRole("checkbox", { name: "Don't show again for Frame Generation" })).toBeVisible();
  await popup.keyboard.press("Escape");
  expect((await saved()).frameGen).toBe(1);

  // The reset control in Settings brings the muted question back.
  const settings = await context.newPage();
  await settings.goto(`chrome-extension://${id}/options.html?section=Behavior`);
  await settings.getByRole("button", { name: "Reset warning confirmations" }).click();
  await expect.poll(muted).toEqual([]);
  await settings.screenshot({ path: "test-results/settings-behavior-reset.png" });
  await settings.close();
  await popup.bringToFront();
  await anime.click();
  await expect(dialog).toBeVisible();
  await popup.keyboard.press("Escape");

  // The on-video toolbar asks too, in its own frame.
  await config({ controls: true });
  const toolbar = video.frameLocator('iframe[title="WebScaly video controls"]');
  await video.bringToFront();
  await video.locator("webscaly-player").hover({ force: true }).catch(() => {});
  await frameGen(toolbar, 4);
  await expect(toolbar.getByRole("alertdialog")).toContainText("Frame Generation");
  // While it is asked, the button still shows what runs.
  await expect(toolbar.locator("#framegen .current")).toHaveText("Off");
  await video.screenshot({ path: "test-results/toolbar-gate-framegen.png" });
  await toolbar.getByRole("button", { name: "Do not activate" }).click();
  await expect(toolbar.locator("#framegen .current")).toHaveText("Off");
  expect((await saved()).frameGen).toBe(1);

  // While 2× runs: a declined 3× or 4× keeps it and mutes nothing, and Off is one choice with no question.
  await config({ controls: true, frameGen: 2 });
  const running = toolbar.locator("#framegen .current");
  await expect(running).toHaveText("2×");
  for (const value of [3, 4, 3] as const) {
    await video.locator("webscaly-player").hover({ force: true }).catch(() => {});
    await frameGen(toolbar, value);
    await toolbar.getByRole("button", { name: "Do not activate" }).click();
    await expect(toolbar.getByRole("alertdialog")).toHaveCount(0);
    await video.waitForTimeout(400);
    await expect(running).toHaveText("2×");
    expect((await saved()).frameGen).toBe(2);
  }
  expect(await muted()).toEqual([]);
  await video.locator("webscaly-player").hover({ force: true }).catch(() => {});
  await frameGen(toolbar, 1);
  await expect.poll(async () => (await saved()).frameGen).toBe(1);
  await expect(toolbar.getByRole("alertdialog")).toHaveCount(0);

  for (const language of ["de", "ru", "pl", "pt-BR", "ja"]) {
    await config({}, language);
    await popup.bringToFront();
    await popup.reload();
    await expect(popup.locator("html")).toHaveAttribute("lang", language);
    await popup.getByRole("radio", { name: /^Anime4K/ }).click();
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    expect(box.width, language).toBeLessThanOrEqual(360);
    expect(box.height, language).toBeLessThanOrEqual(600);
    expect(await popup.evaluate(() => document.documentElement.scrollWidth), language).toBeLessThanOrEqual(360);
    await popup.screenshot({ path: `test-results/popup-gate-${language}.png` });
    await popup.keyboard.press("Escape");
  }

  // A click made while the card is still being read waits for the answer; it does not skip the question.
  await config({});
  const early = await context.newPage();
  await early.addInitScript(() => {
    const session = chrome.storage.session,
      get = session.get.bind(session);
    (session as any).get = async (key: any) => {
      if (key === "webscalyGpu") await new Promise((done) => setTimeout(done, 2500));
      return get(key);
    };
  });
  await early.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await early.getByRole("radio", { name: /^Anime4K/ }).click();
  await early.waitForTimeout(600);
  await expect(early.getByRole("alertdialog")).toHaveCount(0);
  expect((await saved()).algorithm).toBe("spatial");
  await expect(early.getByRole("alertdialog")).toBeVisible();
  expect((await saved()).algorithm).toBe("spatial");
  await early.keyboard.press("Escape");
  await early.close();

  // An unrecognised card is never asked about; a software renderer is, in red.
  await card({ kind: "unknown" });
  await config({});
  await popup.reload();
  await anime.click();
  await expect.poll(async () => (await saved()).algorithm).toBe("anime4k");
  await expect(dialog).toHaveCount(0);
  await card({ kind: "software" });
  await config({});
  await popup.reload();
  await expect(anime).not.toBeChecked();
  await anime.click();
  await expect(dialog).toHaveAttribute("data-level", "danger");
  await popup.screenshot({ path: "test-results/popup-gate-software.png" });
  await popup.keyboard.press("Escape");
  await worker.evaluate(async () => chrome.storage.session.remove("webscalyGpu"));
  await popup.close();
  await video.close();
});

test("the RTX 4060 Ti is asked about 4× on the video, and again in the popup after declining", async () => {
  const card = { kind: "known", name: "NVIDIA GeForce RTX 4060 Ti", score: 100, vendor: "NVIDIA" };
  await worker.evaluate(async () => chrome.storage.local.remove("webscalyLoadMuted"));
  await worker.evaluate(async (p) => chrome.storage.session.set({ webscalyGpu: p }), card);
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    { ...EMPTY, preferences: { ...EMPTY.preferences, welcomed: true }, sites: [{ origin, subdomains: false, settings: { ...DEFAULTS, adaptive: false, algorithm: "anime4k" as const, quality: "quality" as const, controls: true } }] },
  );
  const video = await context.newPage();
  await video.goto(url);
  // 60 fps: over the budget by a wide margin, so the capture's frame-rate jitter cannot change the answer.
  await video.evaluate(() => window.fixture.create(60, 1280));
  const player = video.locator("webscaly-player");
  await expect(player).toHaveAttribute("data-state", "active");
  const toolbar = video.frameLocator('iframe[src*="role=toolbar"]');
  await video.waitForTimeout(1500);
  await frameGen(toolbar, 4);
  const dialog = toolbar.getByRole("alertdialog");
  await expect(dialog).toContainText("RTX 4060 Ti");
  // Wholly visible on the page: the toolbar's frame grew to hold it.
  await expect(dialog).toBeInViewport({ ratio: 1 });
  expect((await siteSettings()).frameGen).toBe(1);
  await dialog.getByRole("button", { name: "Do not activate" }).click();
  expect((await siteSettings()).frameGen).toBe(1);
  expect(await worker.evaluate(async () => (await chrome.storage.local.get("webscalyLoadMuted")).webscalyLoadMuted ?? [])).toEqual([]);
  const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  const fg = popup.getByRole("radiogroup", { name: "Frame generation" });
  await fg.getByRole("radio", { name: /^Off/ }).click();
  await fg.getByRole("radio", { name: "4×" }).click();
  await expect(popup.getByRole("alertdialog")).toContainText("RTX 4060 Ti");
  expect((await siteSettings()).frameGen).toBe(1);
  await popup.keyboard.press("Escape");
  await popup.close();
  await video.close();
  await worker.evaluate(async () => chrome.storage.session.remove("webscalyGpu"));
});

test("a click made before the video's status arrives is judged by that video, not by the reference", async () => {
  // FSRCNNX 4× is fine for the reference (720p at 30 fps) and too much at 60 fps.
  await worker.evaluate(async () => chrome.storage.session.set({ webscalyGpu: { kind: "known", name: "NVIDIA GeForce RTX 4060 Ti", score: 100, vendor: "NVIDIA" } }));
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    { ...EMPTY, preferences: { ...EMPTY.preferences, welcomed: true }, sites: [{ origin, subdomains: false, settings: { ...DEFAULTS, adaptive: false, algorithm: "fsrcnnx" as const } }] },
  );
  const video = await context.newPage();
  await video.goto(url);
  await video.evaluate(() => window.fixture.create(60, 1280));
  await expect(video.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  await video.waitForTimeout(2000);
  const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const popup = await context.newPage();
  await popup.addInitScript(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime) as (m: any) => Promise<unknown>;
    (chrome.runtime as any).sendMessage = async (m: any) => {
      if (m?.type === "webscaly:tab-status") await new Promise((done) => setTimeout(done, 2500));
      return send(m);
    };
  });
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await popup.getByRole("radiogroup", { name: "Frame generation" }).getByRole("radio", { name: "4×" }).click();
  await expect(popup.getByRole("alertdialog")).toBeVisible();
  expect((await siteSettings()).frameGen).toBe(1);
  await popup.keyboard.press("Escape");
  await popup.close();
  await video.close();
  await worker.evaluate(async () => chrome.storage.session.remove("webscalyGpu"));
});

test("the confirmation on the video is written in the interface language", async () => {
  await worker.evaluate(async () => chrome.storage.session.set({ webscalyGpu: { kind: "known", name: "Test card", score: 12, vendor: "Intel", integrated: true } }));
  await worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    { ...EMPTY, preferences: { ...EMPTY.preferences, welcomed: true, language: "it" as const }, sites: [{ origin, subdomains: false, settings: { ...DEFAULTS, adaptive: false, controls: true } }] },
  );
  const video = await context.newPage();
  await video.goto(url);
  await video.evaluate(() => window.fixture.create(30, 1280));
  await expect(video.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  const toolbar = video.frameLocator('iframe[src*="role=toolbar"]');
  await frameGen(toolbar, 4);
  const dialog = toolbar.getByRole("alertdialog");
  await expect(dialog).toContainText("questa scheda grafica");
  await expect(dialog.getByRole("button", { name: "Non attivare" })).toBeVisible();
  await video.screenshot({ path: "test-results/toolbar-gate-it.png" });
  await dialog.locator(".load-gate-cancel").click();
  await video.close();
  await worker.evaluate(async () => chrome.storage.session.remove("webscalyGpu"));
});
