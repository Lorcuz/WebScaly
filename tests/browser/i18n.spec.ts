// Interface languages: Chrome's language by default, a chosen language in Settings, live switching
// in open pages and on the video, and no flash of English. Expected text comes from the catalogs.
import { test, expect, chromium, type BrowserContext, type Worker } from "@playwright/test";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DEFAULTS, EMPTY, LOCALES } from "../../src/shared/settings";
import { listboxOf, pick, pickedValue } from "./dropdown";

type Catalog = Record<string, string>;
const catalog = async (locale: string): Promise<Catalog> => ({
  ...JSON.parse(await readFile(resolve("src/locales", locale, "runtime.json"), "utf8")),
  ...JSON.parse(await readFile(resolve("src/locales", locale, "ui.json"), "utf8")),
});
const plain = (s: string) => s.replace(/<\/?b>/g, "");
const origin = "http://127.0.0.1",
  url = origin + ":5173/tests/browser/fixture.html";

async function launch(lang: string, name: string) {
  const directory = resolve(`test-results/extension-i18n-${name}`);
  await mkdir(directory, { recursive: true });
  await cp(process.env.WEBSCALY_EXTENSION_DIR ?? "dist", directory, { recursive: true });
  const m = JSON.parse(await readFile(resolve(directory, "manifest.json"), "utf8"));
  m.host_permissions = ["http://127.0.0.1/*"];
  await writeFile(resolve(directory, "manifest.json"), JSON.stringify(m));
  const context = await chromium.launchPersistentContext(await mkdtemp(resolve(`test-results/i18n-${name}-profile-`)), {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 900 },
    // The test runner otherwise applies the config's en-US locale to this context; real Chrome uses --lang.
    locale: lang,
    args: [`--disable-extensions-except=${directory}`, `--load-extension=${directory}`, `--lang=${lang}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  for (const p of context.pages()) await p.close();
  return { context, worker, id: new URL(worker.url()).host };
}
const configure = (worker: Worker, language: string, settings = {}) =>
  worker.evaluate(
    async (c) => chrome.storage.local.set({ webscalyConfig: c }),
    {
      ...EMPTY,
      preferences: { ...EMPTY.preferences, welcomed: true, language },
      sites: [{ origin, subdomains: false, settings: { ...DEFAULTS, ...settings } }],
    },
  );

test.describe("with Chrome in French", () => {
  let context: BrowserContext, worker: Worker, id: string;
  test.beforeAll(async () => ({ context, worker, id } = await launch("fr", "fr")));
  test.afterAll(async () => context?.close());

  test("Default follows Chrome's language; a chosen language applies at once to open pages and persists", async () => {
    const [fr, it, en] = await Promise.all([catalog("fr"), catalog("it"), catalog("en")]);
    expect(await worker.evaluate(() => chrome.i18n.getUILanguage())).toMatch(/^fr/);
    await configure(worker, "default");
    const settings = await context.newPage();
    await settings.goto(`chrome-extension://${id}/options.html?section=Behavior`);
    await expect(settings.locator("html")).toHaveAttribute("lang", "fr");
    await expect(settings.getByRole("heading", { level: 1 })).toHaveText(fr.settings_behavior);
    const select = settings.getByRole("combobox", { name: fr.behavior_language, exact: true });
    expect(await pickedValue(select)).toBe("default");
    // "Chrome default (Français)": the default entry names the language it resolves to, and the closed menu shows it.
    await expect((await listboxOf(select)).locator('[data-value="default"]')).toHaveText(fr.behavior_language_default.replace("{language}", "Français"));
    await expect(select).toHaveText(fr.behavior_language_default.replace("{language}", "Français"));
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 360, height: 600 });
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await expect(popup.getByRole("button", { name: fr.popup_settings, exact: true })).toBeVisible();

    await pick(select, "it");
    await expect(settings.locator("html")).toHaveAttribute("lang", "it");
    await expect(settings.getByRole("heading", { level: 1 })).toHaveText(it.settings_behavior);
    // The other open page switches too, without a reload.
    await expect(popup.getByRole("button", { name: it.popup_settings, exact: true })).toBeVisible();
    await expect(popup.locator("html")).toHaveAttribute("lang", "it");
    await settings.reload();
    await expect(settings.getByRole("heading", { level: 1 })).toHaveText(it.settings_behavior);
    await expect.poll(() => worker.evaluate(async () => ((await chrome.storage.local.get("webscalyConfig")).webscalyConfig as { preferences: { language: string } }).preferences.language)).toBe("it");

    await pick(settings.getByRole("combobox", { name: it.behavior_language, exact: true }), "en");
    await expect(settings.getByRole("heading", { level: 1 })).toHaveText(en.settings_behavior);
    await pick(settings.getByRole("combobox", { name: en.behavior_language, exact: true }), "default");
    await expect(settings.getByRole("heading", { level: 1 })).toHaveText(fr.settings_behavior);
    await popup.close();
    await settings.close();
  });

  test("the toolbar, HUD, comparison labels and toasts on the video follow the language without rebuilding", async () => {
    const [ja, de] = await Promise.all([catalog("ja"), catalog("de")]);
    await configure(worker, "ja", { controls: true, hud: true, comparison: true });
    const page = await context.newPage();
    await page.goto(url);
    await page.evaluate(() => window.fixture.create(30, 640));
    await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
    await expect(page.locator("webscaly-player")).toHaveAttribute("lang", "ja");
    const toolbar = page.frameLocator('iframe[src*="role=toolbar"]');
    await expect(toolbar.getByRole("button", { name: ja.toolbar_enhance, exact: true })).toBeVisible();
    await expect(toolbar.locator("html")).toHaveAttribute("lang", "ja");
    const shadow = page.locator("webscaly-player");
    await expect(shadow.locator(".divider .before")).toHaveText(ja.overlay_original);
    await expect(shadow.locator(".hud dt").first()).toHaveText(ja.hud_size);
    const before = await page.evaluate(() => {
      (window as unknown as { kept: unknown[] }).kept = [document.querySelector("video"), document.querySelector("webscaly-player")!.shadowRoot!.querySelector("canvas")];
      return true;
    });
    expect(before).toBe(true);
    // A toast arrives as a key and is shown in the page's language, built from text nodes.
    const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
    await worker.evaluate(
      async (tab) => chrome.tabs.sendMessage(tab!, { type: "webscaly:action", action: "toast", value: { key: "toast_engine", params: { engine: "fsrcnnx" } } }),
      tabId,
    );
    await expect(shadow.locator(".toast")).toHaveText(plain(ja.toast_engine).replace("{engine}", ja.engine_fsrcnnx));
    await expect(shadow.locator(".toast b")).toHaveText(ja.engine_fsrcnnx);

    await worker.evaluate(async () => {
      const { webscalyConfig: c } = (await chrome.storage.local.get("webscalyConfig")) as { webscalyConfig: { preferences: object } };
      await chrome.storage.local.set({ webscalyConfig: { ...c, preferences: { ...c.preferences, language: "de" } } });
    });
    await expect(toolbar.getByRole("button", { name: de.toolbar_enhance, exact: true })).toBeVisible();
    await expect(shadow.locator(".divider .before")).toHaveText(de.overlay_original);
    await expect(shadow.locator(".hud dt").first()).toHaveText(de.hud_size);
    // Same video element and canvas: switching language rebuilt nothing.
    expect(
      await page.evaluate(() => {
        const [video, canvas] = (window as unknown as { kept: unknown[] }).kept;
        return video === document.querySelector("video") && canvas === document.querySelector("webscaly-player")!.shadowRoot!.querySelector("canvas");
      }),
    ).toBe(true);
    await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
    await page.close();
  });
});

test.describe("with Chrome in English", () => {
  let context: BrowserContext, worker: Worker, id: string;
  test.beforeAll(async () => ({ context, worker, id } = await launch("en-US", "en")));
  test.afterAll(async () => context?.close());

  test("every language draws Settings, the popup and the viewer in that language from the first paint", async () => {
    const page = await context.newPage();
    // The first heading ever inserted is recorded: it must already be in the chosen language (no English flash).
    await page.addInitScript(() => {
      new MutationObserver((_, observer) => {
        const h = document.querySelector("h1");
        if (h?.textContent) {
          (window as unknown as { firstHeading: string }).firstHeading = h.textContent;
          observer.disconnect();
        }
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    for (const locale of LOCALES) {
      const c = await catalog(locale);
      await configure(worker, locale);
      await page.goto(`chrome-extension://${id}/options.html?section=Websites`);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(c.settings_websites);
      expect(await page.evaluate(() => (window as unknown as { firstHeading: string }).firstHeading)).toBe(c.settings_websites);
      await expect(page.locator(".sidebar nav")).toContainText(c.settings_diagnostics);
      await page.goto(`chrome-extension://${id}/viewer.html`);
      await expect(page.locator(".viewer-head .label")).toHaveText(c.viewer_label);
      await expect(page).toHaveTitle(c.viewer_title);
    }
    await configure(worker, "default");
    await page.goto(`chrome-extension://${id}/options.html?section=Websites`);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.close();
  });

  test("the language menu lists Chrome default and every language in its own name", async () => {
    await configure(worker, "default");
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/options.html?section=Behavior`);
    const options = (await listboxOf(page.getByRole("combobox", { name: "Language", exact: true }))).getByRole("option", { includeHidden: true });
    await expect(options).toHaveText([
      "Chrome default (English)", "English", "Deutsch", "Español", "Français", "Italiano", "日本語", "한국어", "Polski",
      "Português (Brasil)", "Português (Portugal)", "Română", "Русский", "Türkçe", "简体中文", "繁體中文",
    ]);
    await page.close();
  });

  test("a website error from the worker is shown in the page's language", async () => {
    const ja = await catalog("ja");
    await configure(worker, "ja");
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/options.html?section=Websites`);
    await page.getByRole("textbox", { name: ja.sites_address, exact: true }).fill("https://*.example.com");
    await page.getByRole("button", { name: ja.sites_add_button, exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText(ja.error_site_specific);
    await page.close();
  });
});

// ---- Layout guardrails: long (ru, de, pl, tr) and CJK (ja, zh-CN) languages must fit every fixed-width surface.
/**
 * Runs in the page: every layout problem a reader would see. The page must not scroll sideways, and visible
 * controls, headings and pills must stay inside the window, keep their whole text (unless they truncate with an
 * ellipsis on purpose), stay inside their own radio group, and not overlap each other.
 */
function layoutProblems() {
  const problems: string[] = [];
  const doc = document.documentElement;
  const width = doc.clientWidth;
  if (doc.scrollWidth > width + 1) problems.push(`page scrolls sideways: ${doc.scrollWidth}px content in ${width}px`);
  const shown = (el: Element) => {
    if (el.closest('[aria-hidden="true"], [hidden], .visually-hidden, [role="tooltip"], details:not([open]) > :not(summary)'))
      return false;
    const r = el.getBoundingClientRect(),
      s = getComputedStyle(el);
    return r.width >= 1 && r.height >= 1 && s.visibility !== "hidden" && s.display !== "none";
  };
  const describe = (el: Element) =>
    `<${el.tagName.toLowerCase()}${typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : ""}> "${(el.textContent || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 48)}"`;
  const items = [
    ...document.querySelectorAll<HTMLElement>(
      'button, select, a.btn, [role="radio"], [role="switch"], [role="tab"], .pill, .chip, .light, h1, h2, h3, summary, .label',
    ),
  ].filter(shown);
  for (const el of items) {
    const r = el.getBoundingClientRect();
    if (r.left < -1 || r.right > width + 1) problems.push(`${describe(el)} sticks out of the window (${Math.round(r.left)} to ${Math.round(r.right)} of ${width})`);
    const s = getComputedStyle(el);
    if (s.display !== "inline" && el.scrollWidth > el.clientWidth + 1 && s.textOverflow !== "ellipsis")
      problems.push(`${describe(el)} cuts its text (${el.scrollWidth}px in ${el.clientWidth}px)`);
    const group = el.getAttribute("role") === "radio" ? el.closest('[role="radiogroup"]') : null;
    if (group) {
      const g = group.getBoundingClientRect();
      if (r.left < g.left - 1 || r.right > g.right + 1) problems.push(`${describe(el)} leaves its option group`);
    }
  }
  // Overlaps between controls that are not nested in each other.
  const leaves = items.filter((el) => !items.some((o) => o !== el && el.contains(o)));
  for (let i = 0; i < leaves.length; i++)
    for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i].getBoundingClientRect(),
        b = leaves[j].getBoundingClientRect();
      const x = Math.min(a.right, b.right) - Math.max(a.left, b.left),
        y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (x > 2 && y > 2 && !leaves[i].contains(leaves[j]) && !leaves[j].contains(leaves[i]))
        problems.push(`${describe(leaves[i])} overlaps ${describe(leaves[j])}`);
    }
  return problems;
}
/** Settings: the page is a centred column, text fields and pickers keep a readable width, side-by-side columns
 *  share the width, and on wide windows Enhancement fits the window with only its settings column scrolling. */
function pageShape() {
  const problems: string[] = [];
  const main = document.querySelector<HTMLElement>("main.settings-main"),
    page = document.querySelector<HTMLElement>(".page");
  if (!main || !page) return problems;
  const m = main.getBoundingClientRect(),
    p = page.getBoundingClientRect(),
    s = getComputedStyle(main);
  const left = p.left - m.left - parseFloat(s.paddingLeft),
    right = m.right - parseFloat(s.paddingRight) - p.right;
  if (Math.abs(left - right) > 2) problems.push(`the page column is off centre (${Math.round(left)}px left, ${Math.round(right)}px right)`);
  for (const field of page.querySelectorAll<HTMLElement>('input[type="text"], input[type="url"], input[type="search"], input:not([type]), select, textarea')) {
    const w = field.getBoundingClientRect().width;
    if (w > 640) problems.push(`a ${field.tagName.toLowerCase()} stretches to ${Math.round(w)}px`);
  }
  for (const columns of page.querySelectorAll(".page-columns")) {
    const [a, b] = [...columns.children].map((c) => c.getBoundingClientRect());
    if (a && b && Math.abs(a.top - b.top) < 2) {
      const share = Math.min(a.width, b.width) / (a.width + b.width);
      if (share < 0.35) problems.push(`side-by-side columns are lopsided (${Math.round(share * 100)}%)`);
    }
  }
  if (main.dataset.section === "Enhancement" && innerWidth >= 1360 && innerHeight >= 560) {
    if (document.documentElement.scrollHeight > innerHeight + 1) problems.push("Enhancement scrolls as a whole instead of its settings column");
    const stage = document.querySelector(".enh-stage")!.getBoundingClientRect(),
      controls = document.querySelector(".enh-controls")!.getBoundingClientRect(),
      chips = document.querySelector(".preset-picks")!.getBoundingClientRect();
    if (stage.width < controls.width) problems.push("the preview column is narrower than the settings column");
    if (chips.bottom > innerHeight) problems.push("the preset chips fall below the window");
  }
  return problems;
}
const LAYOUT_LOCALES = ["en", "ru", "de", "pl", "tr", "ja", "zh-CN"] as const;
const diagnostics = (state: string, extra: object = {}) => ({
  state, message: "raw", algorithm: "anime4k", quality: "quality", sourceFps: 30, outputFps: 30, gpuMs: 4.2, dropped: 3, decoded: 900,
  resolution: "1280×720 → 2560×1440", backend: "WebGPU", ...extra,
});
// Frame generation (0.8) running at a lower multiplier than requested, with the measured rates.
const FRAME_GEN = {
  requested: 4, multiplier: 2, quality: "balanced", state: "interpolating", reason: "capped", displayHz: 60,
  originalFps: 29.97, outputFps: 59.94, latencyMs: 31.4, cuts: 2, missed: 0,
};
const interpolating = (extra: object = {}) => diagnostics("active", { frameGen: FRAME_GEN, fps: { original: 29.97, output: 59.94 }, ...extra });
// Frame generation chosen but not running: the card names the reason where the size was.
const bypassed = (reason: string, extra: object = {}) =>
  diagnostics("active", { frameGen: { ...FRAME_GEN, multiplier: 1, state: "bypassed", reason, outputFps: 29.97 }, ...extra });
// The profile's own frame generation setting: the popup's row then shows its interpolation mode beside it.
const FG_ON = { frameGen: 4, frameGenQuality: "balanced" };
const EMBEDS = [{ origin: "https://player.long-video-platform-example.com", approved: false }, { origin: "https://cdn.second-embedded-player.example.net", approved: false }];
const STATES: Record<string, object> = {
  enhancing: { videos: 1, renderers: [diagnostics("active", { quality: "fast", adaptive: "Battery saver", adaptiveSteps: [{ key: "note_battery" }], picture: { quality: "fast", maxHeight: 1080 } })], embeds: [], frames: [{ frameId: 0, origin, videos: 1 }] },
  // 0.7 banners: one at a time (a slowdown comes before an engine suggestion), alone and with the embed card.
  slowdown: { videos: 1, renderers: [diagnostics("active", { slowdown: true })], embeds: [], frames: [{ frameId: 0, origin, videos: 1 }] },
  suggestion: { videos: 1, renderers: [diagnostics("active", { hint: "live", recommend: "fsrcnnx" })], embeds: [], frames: [{ frameId: 0, origin, videos: 1 }] },
  "enhancing with an embedded player, slowdown": { videos: 1, renderers: [diagnostics("active", { slowdown: true })], embeds: [{ origin: "https://player.long-video-platform-example.com", approved: false }, { origin: "https://cdn.second-embedded-player.example.net", approved: false }], frames: [{ frameId: 0, origin, videos: 1 }] },
  "enhancing with an embedded player, suggestion": { videos: 1, renderers: [diagnostics("active", { hint: "live", recommend: "fsrcnnx" })], embeds: [{ origin: "https://player.long-video-platform-example.com", approved: false }, { origin: "https://cdn.second-embedded-player.example.net", approved: false }], frames: [{ frameId: 0, origin, videos: 1 }] },
  // No player attached: the reload hint and button.
  // Frame generation sits beside Engine and Quality, with its mode while a multiplier is on; the live card shows
  // "30 → 60 fps" and a "2× · Balanced" badge, or why nothing is interpolated, on its existing lines.
  interpolating: { settings: FG_ON, videos: 1, renderers: [interpolating()], embeds: [], frames: [{ frameId: 0, origin, videos: 1 }] },
  "interpolating, slowdown": { settings: FG_ON, videos: 1, renderers: [interpolating({ slowdown: true })], embeds: [], frames: [{ frameId: 0, origin, videos: 1 }] },
  "interpolating with an embedded player, suggestion": { settings: FG_ON, videos: 1, renderers: [interpolating({ hint: "live", recommend: "fsrcnnx" })], embeds: EMBEDS, frames: [{ frameId: 0, origin, videos: 1 }] },
  "interpolating with an embedded player, slowdown": { settings: FG_ON, videos: 1, renderers: [interpolating({ slowdown: true })], embeds: EMBEDS, frames: [{ frameId: 0, origin, videos: 1 }] },
  "frame generation at the display limit with an embedded player, suggestion": { settings: FG_ON, videos: 1, renderers: [bypassed("display", { hint: "live", recommend: "fsrcnnx" })], embeds: EMBEDS, frames: [{ frameId: 0, origin, videos: 1 }] },
  "frame generation needs WebGPU": { settings: FG_ON, videos: 1, renderers: [bypassed("webgl", { backend: "WebGL 2" })], embeds: [], frames: [{ frameId: 0, origin, videos: 1 }] },
  "fine-tuning, frame generation": { settings: FG_ON, videos: 1, renderers: [interpolating()], embeds: [], frames: [{ frameId: 0, origin, videos: 1 }] },
  // FSRCNNX without its network (720p on a 1366×768 screen): the "Native" badge after the engine name, on its line.
  "fsrcnnx native": { videos: 1, renderers: [diagnostics("active", { algorithm: "fsrcnnx", fsrcnnx: "native", resolution: "1280×720 → 1365×768" })], embeds: [], frames: [{ frameId: 0, origin, videos: 1 }] },
  "no video": { videos: 0, renderers: [], embeds: [], frames: [] },
  "enhancing with an embedded player": { videos: 1, renderers: [diagnostics("active")], embeds: [{ origin: "https://player.long-video-platform-example.com", approved: false }, { origin: "https://cdn.second-embedded-player.example.net", approved: false }], frames: [{ frameId: 0, origin, videos: 1 }] },
  // Access to all websites (Setup): the card says "Not turned on" and offers "Turn on".
  "all websites, embedded player": { allSites: true, videos: 0, renderers: [], embeds: [{ origin: "https://player.long-video-platform-example.com", approved: false }, { origin: "https://cdn.second-embedded-player.example.net", approved: false }], frames: [] },
  "all websites, enhancing with an embedded player": { allSites: true, videos: 1, renderers: [diagnostics("active")], embeds: [{ origin: "https://player.long-video-platform-example.com", approved: false }], frames: [{ frameId: 0, origin, videos: 1 }] },
  "embedded player": { videos: 0, renderers: [], embeds: [{ origin: "https://player.long-video-platform-example.com", approved: false }, { origin: "https://cdn.second-embedded-player.example.net", approved: false }], frames: [] },
  protected: { videos: 1, renderers: [diagnostics("unavailable", { reason: "protected" })], embeds: [], frames: [] },
  "cross-origin": { videos: 1, renderers: [diagnostics("unavailable", { reason: "cross-origin" })], embeds: [], frames: [] },
  error: { videos: 1, renderers: [diagnostics("unavailable", { reason: "error", message: "GPUValidationError: Texture size exceeds the device limit for this adapter" })], embeds: [], frames: [] },
  preview: { videos: 0, previews: 3, renderers: [], embeds: [], frames: [] },
};

test.describe("layout in long and CJK languages", () => {
  let context: BrowserContext, worker: Worker, id: string;
  test.beforeAll(async () => ({ context, worker, id } = await launch("en-US", "layout")));
  test.afterAll(async () => context?.close());

  test("the checker reports text that is cut, overlaps and sideways scrolling", async () => {
    await configure(worker, "en");
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/options.html?section=About`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.evaluate(layoutProblems)).toEqual([]);
    await page.evaluate(() => {
      const cut = Object.assign(document.createElement("button"), { textContent: "Unbreakablewordthatcannotfitinsixtypixels" });
      Object.assign(cut.style, { width: "60px", overflow: "hidden", whiteSpace: "nowrap", position: "fixed", top: "300px", left: "10px" });
      const over = Object.assign(document.createElement("button"), { textContent: "Covering button" });
      Object.assign(over.style, { position: "fixed", top: "300px", left: "20px", width: "120px", height: "30px" });
      const wide = Object.assign(document.createElement("div"), { textContent: "x" });
      Object.assign(wide.style, { width: "3000px" });
      document.body.append(cut, over, wide);
    });
    const found = (await page.evaluate(layoutProblems)).join("\n");
    expect(found).toContain("cuts its text");
    expect(found).toContain("overlaps");
    expect(found).toContain("page scrolls sideways");
    await page.close();
  });

  test("the popup fits at 360 and 380 px in every state", async () => {
    test.setTimeout(300000);
    const findings: string[] = [];
    // Tallest popup per language, kept for the report (test-results/layout/popup-heights.json).
    const tallest: Record<string, { height: number; state: string }> = {},
      tallestFrameGen: Record<string, { height: number; state: string }> = {},
      heights: Record<string, number> = {},
      blocks: Record<string, string[]> = {};
    for (const locale of LAYOUT_LOCALES) {
      for (const [name, status] of Object.entries(STATES)) {
        await configure(worker, locale, (status as { settings?: object }).settings ?? {});
        for (const width of [360, 380]) {
          const popup = await context.newPage();
          await popup.addInitScript((s) => {
            const tab = { id: 4242, url: "http://127.0.0.1:5173/tests/browser/fixture.html", title: "Video" };
            chrome.tabs.get = (async () => tab) as unknown as typeof chrome.tabs.get;
            chrome.tabs.query = (async () => [tab]) as unknown as typeof chrome.tabs.query;
            const send = chrome.runtime.sendMessage.bind(chrome.runtime) as (...a: unknown[]) => Promise<unknown>;
            chrome.runtime.sendMessage = (async (m: { type?: string }, ...rest: unknown[]) =>
              m?.type === "webscaly:tab-status"
                ? { ok: true, value: { hiddenVideos: 0, previews: 0, ...s } }
                : send(m, ...rest)) as unknown as typeof chrome.runtime.sendMessage;
            // Chrome's grant for all websites, as after Setup's "Allow on all websites".
            if ((s as { allSites?: boolean }).allSites) chrome.permissions.contains = (async () => true) as unknown as typeof chrome.permissions.contains;
          }, status);
          await popup.setViewportSize({ width, height: 600 });
          await popup.goto(`chrome-extension://${id}/popup.html?tab=4242`);
          await expect(popup.locator("html")).toHaveAttribute("lang", locale);
          // Wait for the live part of the state to be drawn.
          await expect(popup.locator(name.endsWith(", embedded player") || name === "embedded player" ? ".embed-steps" : ".stage").first()).toBeVisible();
          if (name.includes("embedded")) await expect(popup.locator(".embed-steps")).toBeVisible();
          if (name.startsWith("all websites")) {
            const c = await catalog(locale);
            await expect(popup.locator(".embed-steps")).toContainText(c.popup_embed_not_on);
            await expect(popup.locator(".embed-steps .btn").first()).toHaveText(c.popup_embed_turn_on);
          }
          if (name === "enhancing") await expect(popup.locator(".picture")).toBeVisible();
          if (name.endsWith("slowdown")) await expect(popup.locator(".stage .slowdown")).toBeVisible();
          if (name.endsWith("suggestion")) await expect(popup.locator(".recommend")).toBeVisible();
          if (name === "no video") await expect(popup.locator(".stage .reload .btn")).toBeVisible();
          if (name === "fsrcnnx native") {
            await expect(popup.locator(".stage .path-badge")).toHaveText((await catalog(locale)).popup_fsrcnnx_native);
            // The engine line, its badge and the Hold and Snapshot buttons stay on one line.
            const engineLine = await popup.locator(".stage .label.engine").evaluate((el) => {
              const line = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.4;
              const badge = el.querySelector(".path-badge")!;
              return { tall: el.getBoundingClientRect().height > line * 1.5, split: badge.getClientRects().length > 1 };
            });
            if (engineLine.tall || engineLine.split) findings.push(`${locale} popup ${name} ${width}px: the engine line with its Native badge wraps`);
          }
          if (name.startsWith("interpolating")) {
            await expect(popup.locator(".stage")).toContainText("30 → 60 fps");
            await expect(popup.locator(".stage .fg-badge.on")).toContainText("2× · ");
          }
          if (name.startsWith("frame generation")) await expect(popup.locator(".stage .fg-badge.off")).toBeVisible();
          // Frame generation on: a fourth row of segmented buttons for the interpolation mode, under the
          // multiplier; absent while Off.
          const fgOn = !!(status as { settings?: object }).settings;
          await expect(popup.locator(".picture .seg")).toHaveCount(fgOn ? 4 : 3);
          // Every row label and option on one line (cut text and overlaps are checked below; wrapping is not).
          const wrapped = await popup.locator(".picture").evaluate((p) =>
            [...p.querySelectorAll<HTMLElement>(".pick-box > .label, .seg label > span")]
              .filter((el) => {
                const r = el.getClientRects();
                const line = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.4;
                return r.length > 1 || el.getBoundingClientRect().height > line * 1.5;
              })
              .map((el) => el.textContent),
          );
          for (const w of wrapped) findings.push(`${locale} popup ${name} ${width}px: "${w}" wraps onto a second line`);
          // Custom expanded: checked for overflow and overlaps only (it may scroll).
          const expanded = name.startsWith("fine-tuning");
          if (expanded) {
            await popup.locator(".preset-row .tune").click();
            await expect(popup.locator(".fine-tune")).toBeVisible();
          }
          for (const p of await popup.evaluate(layoutProblems)) findings.push(`${locale} popup ${name} ${width}px: ${p}`);
          // Chrome caps an extension popup at 600 px; taller content would scroll.
          const height = await popup.locator("main.popup").evaluate((e) => Math.ceil(e.getBoundingClientRect().height));
          if (!expanded && height > 600) findings.push(`${locale} popup ${name} ${width}px: ${height}px tall, over Chrome's 600 px popup limit`);
          if (!expanded) heights[`${locale} ${width}px ${name}`] = height;
          // The blocks of the tallest states, for finding room when a state comes close to the limit.
          if (!expanded && height > 570 && width === 360)
            blocks[`${locale} ${name}`] = await popup.locator("main.popup").evaluate((m) =>
              [...m.children].map((c) => `${c.tagName.toLowerCase()}.${(c as HTMLElement).className.split(" ")[0]}: ${Math.round(c.getBoundingClientRect().height)}`),
            );
          if (!expanded && height > (tallest[locale]?.height ?? 0)) tallest[locale] = { height, state: `${name} ${width}px` };
          if ((status as { settings?: object }).settings && !expanded && height > (tallestFrameGen[locale]?.height ?? 0))
            tallestFrameGen[locale] = { height, state: `${name} ${width}px` };
          if (locale !== "en" && width === 360) await popup.screenshot({ path: `test-results/layout/popup-${locale}-${name.replace(/\W+/g, "-")}.png`, fullPage: true });
          // Turning frame generation on in the popup shows the hardware notice for a few seconds. It floats over the
          // popup's bottom edge (fixed, out of the layout): the popup is no taller with it, and it fits the window.
          if (name === "enhancing") {
            const c = await catalog(locale);
            await popup.getByRole("radiogroup", { name: c.popup_frame_gen, exact: true }).getByRole("radio", { name: "2×", exact: true }).click({ force: true });
            // Applied at once, or a moment later while the graphics card is still being read (ui/load-gate.ts).
            await expect(popup.getByRole("radiogroup", { name: c.popup_frame_gen, exact: true }).getByRole("radio", { name: "2×", exact: true })).toBeChecked();
            const toast = popup.locator(".fg-toast");
            await expect(toast).toBeVisible();
            await expect(toast).toHaveText(c.popup_fg_notice);
            await expect(popup.locator(".picture .seg")).toHaveCount(4);
            const box = (await toast.boundingBox())!;
            if (box.y < 0 || box.y + box.height > 600 || box.x < 0 || box.x + box.width > width)
              findings.push(`${locale} popup frame generation notice ${width}px: outside the window (${JSON.stringify(box)})`);
            const text = await toast.evaluate((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1);
            if (text) findings.push(`${locale} popup frame generation notice ${width}px: text is cut`);
            const withNotice = await popup.locator("main.popup").evaluate((e) => Math.ceil(e.getBoundingClientRect().height));
            if (withNotice > 600) findings.push(`${locale} popup ${name} with the frame generation notice ${width}px: ${withNotice}px tall`);
            heights[`${locale} ${width}px ${name} + frame generation notice`] = withNotice;
            if (withNotice > (tallest[locale]?.height ?? 0)) tallest[locale] = { height: withNotice, state: `${name} + frame generation notice ${width}px` };
            if (withNotice > (tallestFrameGen[locale]?.height ?? 0)) tallestFrameGen[locale] = { height: withNotice, state: `${name} + frame generation notice ${width}px` };
            // The click saved frame generation on: the next width starts from the state's own settings again.
            await configure(worker, locale, (status as { settings?: object }).settings ?? {});
          }
          await popup.close();
        }
      }
    }
    await mkdir(resolve("test-results/layout"), { recursive: true });
    await writeFile(resolve("test-results/layout/popup-heights.json"), JSON.stringify(tallest, null, 2));
    await writeFile(resolve("test-results/layout/popup-heights-frame-gen.json"), JSON.stringify(tallestFrameGen, null, 2));
    await writeFile(resolve("test-results/layout/popup-heights-all.json"), JSON.stringify({ heights, blocks }, null, 2));
    expect(findings).toEqual([]);
  });

  test("Setup and every Settings section fit", async () => {
    test.setTimeout(600000);
    const findings: string[] = [];
    const page = await context.newPage();
    for (const locale of LAYOUT_LOCALES) {
      await configure(worker, locale);
      // Large and wide desktop windows (Settings then uses its width: a preview beside a settings column,
      // side-by-side groups), a laptop, a half-width window and a phone.
      for (const width of [2560, 1920, 1600, 1280, 760, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`chrome-extension://${id}/setup.html`);
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        await expect(page.getByRole("radiogroup").first()).toBeVisible();
        for (const p of await page.evaluate(layoutProblems)) findings.push(`${locale} setup ${width}px: ${p}`);
        for (const section of ["Enhancement", "Websites", "Presets", "Behavior", "Diagnostics", "About"]) {
          await page.goto(`chrome-extension://${id}/options.html?section=${section}`);
          await expect(page.locator("html")).toHaveAttribute("lang", locale);
          await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
          for (const p of await page.evaluate(layoutProblems)) findings.push(`${locale} ${section} ${width}px: ${p}`);
          for (const p of await page.evaluate(pageShape)) findings.push(`${locale} ${section} ${width}px: ${p}`);
        }
      }
    }
    await page.close();
    expect(findings).toEqual([]);
  });

  test("the in-player toolbar fits inside the player", async () => {
    test.setTimeout(300000);
    const findings: string[] = [];
    for (const playerWidth of [640, 480]) {
      await configure(worker, "en", { controls: true });
      const page = await context.newPage();
      await page.goto(url);
      await page.evaluate((w) => window.fixture.create(30, w), playerWidth);
      await expect(page.locator("webscaly-player")).toHaveAttribute("data-state", "active");
      for (const locale of LAYOUT_LOCALES) {
        const c = await catalog(locale);
        await worker.evaluate(async (language) => {
          const { webscalyConfig: v } = (await chrome.storage.local.get("webscalyConfig")) as { webscalyConfig: { preferences: object } };
          await chrome.storage.local.set({ webscalyConfig: { ...v, preferences: { ...v.preferences, language } } });
        }, locale);
        const toolbar = page.frameLocator('iframe[src*="role=toolbar"]');
        await expect(toolbar.getByRole("button", { name: c.toolbar_enhance, exact: true })).toBeAttached();
        await expect(toolbar.locator("html")).toHaveAttribute("lang", locale);
        // The frame resizes to its new content after the relabel.
        await page.waitForTimeout(300);
        const frame = page.frames().find((f) => f.url().includes("role=toolbar"))!;
        for (const p of await frame.evaluate(layoutProblems)) findings.push(`${locale} toolbar ${playerWidth}px: ${p}`);
        const fits = await page.evaluate(() => {
          const video = document.querySelector("video")!.getBoundingClientRect();
          // The toolbar frame may sit in the page or in an open shadow root next to the video.
          const find = (root: Document | ShadowRoot): Element | null =>
            root.querySelector('iframe[src*="role=toolbar"]') ??
            [...root.querySelectorAll("*")].reduce<Element | null>((hit, el) => hit ?? (el.shadowRoot ? find(el.shadowRoot) : null), null);
          const host = find(document)!.getBoundingClientRect();
          return { left: host.left >= video.left - 1, right: host.right <= video.right + 1, width: Math.round(host.width), player: Math.round(video.width) };
        });
        if (!fits.left || !fits.right) findings.push(`${locale} toolbar ${playerWidth}px: ${fits.width}px toolbar leaves the ${fits.player}px player`);
      }
      await page.close();
    }
    expect(findings).toEqual([]);
  });
});
