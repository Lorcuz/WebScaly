// Interface languages: Chrome's language by default, a chosen language in Settings, live switching
// in open pages and on the video, and no flash of English. Expected text comes from the catalogs.
import { test, expect, chromium, type BrowserContext, type Worker } from "@playwright/test";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DEFAULTS, EMPTY, LOCALES } from "../../src/shared/settings";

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
    await expect(select).toHaveValue("default");
    // "Chrome default (Français)": the default entry names the language it resolves to.
    await expect(select.locator('option[value="default"]')).toHaveText(fr.behavior_language_default.replace("{language}", "Français"));
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 360, height: 600 });
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await expect(popup.getByRole("button", { name: fr.popup_settings, exact: true })).toBeVisible();

    await select.selectOption("it");
    await expect(settings.locator("html")).toHaveAttribute("lang", "it");
    await expect(settings.getByRole("heading", { level: 1 })).toHaveText(it.settings_behavior);
    // The other open page switches too, without a reload.
    await expect(popup.getByRole("button", { name: it.popup_settings, exact: true })).toBeVisible();
    await expect(popup.locator("html")).toHaveAttribute("lang", "it");
    await settings.reload();
    await expect(settings.getByRole("heading", { level: 1 })).toHaveText(it.settings_behavior);
    await expect.poll(() => worker.evaluate(async () => ((await chrome.storage.local.get("webscalyConfig")).webscalyConfig as { preferences: { language: string } }).preferences.language)).toBe("it");

    await settings.getByRole("combobox", { name: it.behavior_language, exact: true }).selectOption("en");
    await expect(settings.getByRole("heading", { level: 1 })).toHaveText(en.settings_behavior);
    await settings.getByRole("combobox", { name: en.behavior_language, exact: true }).selectOption("default");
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
    const options = page.getByRole("combobox", { name: "Language", exact: true }).locator("option");
    await expect(options).toHaveText([
      "Chrome default (English)", "English", "Deutsch", "Español", "Français", "Italiano", "日本語", "한국어",
      "Português (Brasil)", "Português (Portugal)", "Română", "Русский", "简体中文", "繁體中文",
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
