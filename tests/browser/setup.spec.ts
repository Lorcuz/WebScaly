// 0.6.0 Setup: opens on installation, website access for all websites or for each one, and per-engine quality.
// This profile has a static grant for every http/https website, as after "Allow on all websites" (Chrome's own prompt
// cannot be answered in an automated browser), so turning a website on must need no prompt and enhance nothing else.
import { test, expect, chromium, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DEFAULTS, EMPTY, tuned as level, type Algorithm, type Quality } from "../../src/shared/settings";
const tuned = (a: Algorithm, q: Quality) => ({ ...level(a, q) }) as Record<string, unknown>;

let context: BrowserContext, worker: Worker, id: string, installed: Page;
const origin = "http://127.0.0.1",
  url = origin + ":5173/tests/browser/fixture.html";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const config = (): Promise<any> => worker.evaluate(async () => (await chrome.storage.local.get("webscalyConfig")).webscalyConfig);
const broad = () => worker.evaluate(async () => chrome.permissions.contains({ origins: ["http://*/*", "https://*/*"] }));

test.beforeAll(async () => {
  const directory = resolve("test-results/extension-setup");
  await mkdir(directory, { recursive: true });
  await cp(process.env.WEBSCALY_EXTENSION_DIR ?? "dist", directory, { recursive: true });
  const m = JSON.parse(await readFile(resolve(directory, "manifest.json"), "utf8"));
  m.host_permissions = ["http://*/*", "https://*/*"];
  delete m.optional_host_permissions;
  await writeFile(resolve(directory, "manifest.json"), JSON.stringify(m));
  context = await chromium.launchPersistentContext(await mkdtemp(resolve("test-results/setup-profile-")), {
    channel: "chromium",
    headless: true,
    locale: "en-US",
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${directory}`, `--load-extension=${directory}`, "--lang=en-US"],
  });
  // Registered before Setup can open; a page that is already open is used instead (the waiter is then ignored).
  const opened = context
    .waitForEvent("page", { predicate: (p) => p.url().endsWith("/setup.html"), timeout: 15000 })
    .catch(() => undefined);
  worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  id = new URL(worker.url()).host;
  const found = context.pages().find((p) => p.url().endsWith("/setup.html")) ?? (await opened);
  if (!found) throw new Error("Setup did not open after installation");
  installed = found;
});
test.afterAll(async () => {
  await context?.close();
});

test("installing opens Setup, which shows Chrome's grant and every engine's level", async () => {
  expect(installed.url()).toBe(`chrome-extension://${id}/setup.html`);
  await expect(installed.getByRole("heading", { name: "Set up WebScaly", exact: true })).toBeVisible();
  await expect(installed).toHaveTitle("WebScaly · Setup");
  const access = installed.getByRole("radiogroup", { name: "Website access", exact: true });
  await expect(access.getByRole("radio", { name: /Allow on all websites/ })).toBeChecked();
  await expect(access.getByRole("radio", { name: /Ask for each website/ })).not.toBeChecked();
  for (const engine of ["Spatial Detail", "Anime4K", "FSRCNNX"]) {
    const level = installed.getByRole("radiogroup", { name: `Quality level for ${engine}`, exact: true });
    await expect(level.getByRole("radio", { name: /Quality/ })).toBeChecked();
  }
  // With access to every website, the start steps name the popup's "Turn on" button.
  await expect(installed.getByText(/choose “Turn on for this website”\. Chrome does not ask again\./)).toBeVisible();
  // Text is sized by the page, not by Chrome's 75% default for extension pages.
  expect(await installed.locator(".setup-step p").first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(13);
});

test("Setup's frame generation step shows WebGPU and the display, and sets the defaults for new websites", async () => {
  await expect(installed.getByText("Four quick choices.", { exact: false })).toBeVisible();
  const step = installed.getByRole("region", { name: "Frame generation", exact: true });
  await expect(step).toBeVisible();
  // Plain status: WebGPU, then the display's measured refresh rate and what fits on it for common frame rates.
  await expect(step.locator(".fg-status")).toContainText(/WebGPU ready|Unavailable: needs WebGPU/);
  await expect(step.locator(".fg-status")).toContainText(/Display: \d+ Hz/, { timeout: 10000 });
  const fits = step.getByRole("list", { name: "On this display" }).getByRole("listitem");
  await expect(fits).toHaveCount(3);
  for (const text of await fits.allTextContents())
    expect(text).toMatch(/^(24|30|60) fps video: (up to [234]× \(\d+ fps\)|stays as it is)$/);
  // Off by default; the interpolation modes wait until a multiplier is chosen.
  const multiplier = step.getByRole("radiogroup", { name: "Multiplier", exact: true });
  const modes = step.getByRole("radiogroup", { name: "Interpolation quality", exact: true });
  await expect(multiplier.getByRole("radio", { name: "Off" })).toBeChecked();
  for (const radio of await modes.getByRole("radio").all()) await expect(radio).toBeDisabled();
  // The graphics card this browser reports, with advice for it (or "Unrecognized graphics card"); no hardware
  // notice while frame generation is off.
  const advisor = step.getByRole("group", { name: "Your graphics card", exact: true });
  await expect(advisor).toBeVisible();
  await expect(advisor.locator(".gpu-advice")).toHaveText(/\S/);
  await expect(step.getByRole("note")).toHaveCount(0);
  await multiplier.getByRole("radio", { name: "2×" }).click();
  await expect.poll(async () => (await config()).defaults.frameGen).toBe(2);
  await expect(step.getByRole("note")).toHaveText("Real-time frame generation needs a reasonably capable graphics card and computer.");
  await modes.getByRole("radio", { name: /^Quality/ }).click();
  await expect.poll(async () => (await config()).defaults.frameGenQuality).toBe("quality");
  const counter = step.getByRole("switch", { name: /Show FPS counter/ });
  await counter.click();
  await expect.poll(async () => (await config()).defaults.fpsCounter).toBe(true);
  // Back to the defaults, so the tests below enhance without frame generation.
  await counter.click();
  await multiplier.getByRole("radio", { name: "Off" }).click();
  await expect.poll(async () => (await config()).defaults).toMatchObject({ frameGen: 1, fpsCounter: false });
  await expect(modes.getByRole("radio").first()).toBeDisabled();
});

test("a Setup level retunes that engine everywhere it is used and is remembered", async () => {
  await worker.evaluate(async (c) => chrome.storage.local.set({ webscalyConfig: c }), {
    ...EMPTY,
    defaults: DEFAULTS,
    sites: [
      { origin: "https://anime.example", subdomains: false, settings: { ...DEFAULTS, ...tuned("anime4k", "quality") } },
      { origin: "https://film.example", subdomains: false, settings: { ...DEFAULTS, ...tuned("fsrcnnx", "quality") } },
    ],
  });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/setup.html`);
  const anime = page.getByRole("radiogroup", { name: "Quality level for Anime4K", exact: true });
  await anime.getByRole("radio", { name: /Balanced/ }).click();
  await expect.poll(async () => (await config()).preferences.levels.anime4k).toBe("balanced");
  const c = await config();
  expect(c.sites[0].settings).toMatchObject(tuned("anime4k", "balanced"));
  expect(c.sites[1].settings).toMatchObject(tuned("fsrcnnx", "quality"));
  expect(c.defaults).toMatchObject(tuned("spatial", "quality"));
  await page.reload();
  await expect(page.getByRole("radiogroup", { name: "Quality level for Anime4K", exact: true }).getByRole("radio", { name: /Balanced/ })).toBeChecked();
  // Choosing an engine elsewhere starts it at its Setup level.
  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`);
  await options.getByRole("radiogroup", { name: "Upscaler", exact: true }).getByRole("radio", { name: /Anime4K/ }).click();
  await expect.poll(async () => (await config()).defaults.algorithm).toBe("anime4k");
  expect((await config()).defaults).toMatchObject(tuned("anime4k", "balanced"));
  // Settings → Setup opens Setup in its own tab.
  const tab = context.waitForEvent("page", { predicate: (p) => p.url().endsWith("/setup.html") });
  await options.getByRole("button", { name: "Setup Opens Setup in a new tab", exact: true }).click();
  await (await tab).close();
  await options.close();
  await page.close();
});

test("with access to every website, only websites turned on are enhanced, without a Chrome prompt", async () => {
  await worker.evaluate(async (c) => chrome.storage.local.set({ webscalyConfig: c }), {
    ...EMPTY,
    preferences: { ...EMPTY.preferences, welcomed: true },
  });
  const video = await context.newPage();
  await video.goto(url);
  await video.evaluate(() => window.fixture.create(30, 640));
  await video.waitForTimeout(1500);
  // Access alone does not enhance: no content script runs on a website that is not turned on.
  await expect(video.locator("webscaly-player")).toHaveCount(0);
  const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await expect(popup.getByRole("list", { name: "How WebScaly works" })).toContainText("Runs only on websites you turn on");
  await popup.getByRole("button", { name: "Turn on for this website", exact: true }).click();
  await expect(popup.getByText("Turned on", { exact: true })).toBeVisible();
  await expect(video.locator("webscaly-player")).toHaveAttribute("data-state", "active");
  expect((await config()).sites.map((s: { origin: string }) => s.origin)).toEqual([origin]);
  // Turning it off stops enhancement there and keeps Chrome's access to every website.
  await popup.getByRole("button", { name: "Turn off", exact: true }).click();
  const confirm = popup.getByRole("group", { name: "Confirm removal" });
  await expect(confirm).toContainText("Turn WebScaly off for");
  await confirm.getByRole("button", { name: "Turn off", exact: true }).click();
  await expect(popup.getByRole("button", { name: "Turn on for this website", exact: true })).toBeVisible();
  await expect(video.locator("webscaly-player")).toHaveCount(0);
  expect((await config()).sites).toEqual([]);
  expect(await broad()).toBe(true);
  await popup.close();
  await video.close();
});

test("with access to every website, Settings does not promise that removing a website revokes access", async () => {
  await worker.evaluate(async (c) => chrome.storage.local.set({ webscalyConfig: c }), {
    ...EMPTY,
    sites: [{ origin: "https://www.example.com", subdomains: false, settings: DEFAULTS }],
  });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/options.html?section=Websites`);
  await page.getByRole("button", { name: "Remove www.example.com", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("WebScaly keeps its access to all websites");
  await expect(dialog).not.toContainText("revoked");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.close();
});

test("choosing Ask for each website lists the websites first, then asks Chrome to remove access to all websites", async () => {
  await worker.evaluate(async (c) => chrome.storage.local.set({ webscalyConfig: c }), {
    ...EMPTY,
    sites: [{ origin: "https://www.example.com", subdomains: false, settings: DEFAULTS }],
  });
  const page = await context.newPage();
  // A static grant cannot be removed, so Chrome's answer is simulated (and announced as Chrome would).
  await page.addInitScript(() => {
    const listeners: Array<() => void> = [];
    const add = chrome.permissions.onRemoved.addListener.bind(chrome.permissions.onRemoved);
    chrome.permissions.onRemoved.addListener = ((f: () => void) => {
      listeners.push(f);
      add(f);
    }) as typeof chrome.permissions.onRemoved.addListener;
    let all = true;
    const contains = chrome.permissions.contains.bind(chrome.permissions);
    chrome.permissions.contains = (async (p: chrome.permissions.Permissions) => all && contains(p)) as typeof chrome.permissions.contains;
    const getAll = chrome.permissions.getAll.bind(chrome.permissions);
    chrome.permissions.getAll = (async () => {
      const p = await getAll();
      return all ? p : { ...p, origins: [] };
    }) as typeof chrome.permissions.getAll;
    chrome.permissions.remove = (async (p: chrome.permissions.Permissions) => {
      const w = window as unknown as { removed?: string[][] };
      (w.removed ??= []).push(p.origins ?? []);
      all = false;
      listeners.forEach((f) => f());
      return true;
    }) as typeof chrome.permissions.remove;
  });
  await page.goto(`chrome-extension://${id}/setup.html`);
  const access = page.getByRole("radiogroup", { name: "Website access", exact: true });
  await expect(access.getByRole("radio", { name: /Allow on all websites/ })).toBeChecked();
  await access.getByRole("radio", { name: /Ask for each website/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Ask for each website again?");
  await expect(dialog).toContainText("example.com");
  await dialog.getByRole("button", { name: "Ask for each website", exact: true }).click();
  await expect(access.getByRole("status")).toHaveText("WebScaly now asks Chrome for each website.");
  await expect(access.getByRole("radio", { name: /Ask for each website/ })).toBeChecked();
  // Both schemes in one call, then Chrome's own all-sites form in a call of its own.
  expect(await page.evaluate(() => (window as unknown as { removed: string[][] }).removed)).toEqual([["http://*/*", "https://*/*"], ["<all_urls>"]]);
  await expect(page.getByText(/choose “Allow on this website”\. Chrome asks you once to approve that website\./)).toBeVisible();
  // Done remembers that Setup was seen and closes the tab.
  const closed = page.waitForEvent("close");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await closed;
  expect((await config()).preferences.welcomed).toBe(true);
});

test("when Chrome keeps access to all websites (Site access set in Chrome), Settings says so and links to Chrome", async () => {
  await worker.evaluate(async (c) => chrome.storage.local.set({ webscalyConfig: c }), {
    ...EMPTY,
    preferences: { ...EMPTY.preferences, welcomed: true },
  });
  const page = await context.newPage();
  // Chrome answers the removal but keeps the grant, as when Site access is "On all sites" on chrome://extensions.
  await page.addInitScript(() => {
    const w = window as unknown as { removed: string[][]; opened: string[] };
    w.removed = [];
    w.opened = [];
    chrome.permissions.remove = (async (p: chrome.permissions.Permissions) => {
      w.removed.push(p.origins ?? []);
      return true;
    }) as typeof chrome.permissions.remove;
    chrome.tabs.create = (async (p: chrome.tabs.CreateProperties) => {
      w.opened.push(p.url ?? "");
      return {} as chrome.tabs.Tab;
    }) as typeof chrome.tabs.create;
  });
  await page.goto(`chrome-extension://${id}/options.html?section=Websites`);
  const access = page.getByRole("radiogroup", { name: "Website access", exact: true });
  await expect(access.getByRole("radio", { name: /Allow on all websites/ })).toBeChecked();
  await access.getByRole("radio", { name: /Ask for each website/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Ask for each website", exact: true }).click();
  const notice = access.getByRole("status");
  await expect(notice).toContainText("Chrome still lets WebScaly read every website");
  await expect(notice).not.toContainText("WebScaly now asks Chrome for each website.");
  // The choice shown is Chrome's real state, not the one that was asked for.
  await expect(access.getByRole("radio", { name: /Allow on all websites/ })).toBeChecked();
  expect(await page.evaluate(() => (window as unknown as { removed: string[][] }).removed)).toEqual([["http://*/*", "https://*/*"], ["<all_urls>"]]);
  await notice.getByRole("button", { name: "Open Chrome's extension settings", exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual([`chrome://extensions/?id=${id}`]);
  expect(await broad()).toBe(true);
  await page.close();
});
