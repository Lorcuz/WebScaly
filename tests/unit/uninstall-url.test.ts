import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOCALES } from "../../src/shared/settings-core";
import { uninstallUrl } from "../../src/shared/uninstall-url";

describe("uninstall page address", () => {
  it("carries exactly the version and an interface language", () => {
    for (const locale of LOCALES) {
      const url = new URL(uninstallUrl("0.8.7", locale));
      expect(url.origin + url.pathname).toBe("https://webscaly.com/uninstall/");
      expect([...url.searchParams]).toEqual([["v", "0.8.7"], ["lang", locale]]);
      expect(url.href.length).toBeLessThan(200);
      expect(url.hash).toBe("");
    }
  });
  it("maps Chrome's language tags and falls back to English", () => {
    const lang = (tag?: string) => new URL(uninstallUrl("0.8.7", tag)).searchParams.get("lang");
    expect(lang("en-US")).toBe("en");
    expect(lang("it-IT")).toBe("it");
    expect(lang("pt-BR")).toBe("pt-BR");
    expect(lang("zh-HK")).toBe("zh-TW");
    for (const bad of [undefined, "", "xx", "nl-NL", "../../x", "it&id=1", "<script>"]) expect(lang(bad), String(bad)).toBe("en");
  });
});

describe("service worker registration", () => {
  let installed: (details?: { reason: string; previousVersion?: string }) => void;
  let setUninstallURL: ReturnType<typeof vi.fn>;
  const errors: unknown[] = [];
  /** Just enough of `chrome` to load the worker: every event records nothing, every call resolves empty. */
  async function load(language: string) {
    vi.resetModules();
    const event = () => ({ addListener: vi.fn(), removeListener: vi.fn() });
    const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
    setUninstallURL ??= vi.fn(async () => {});
    (globalThis as any).chrome = {
      runtime: {
        id: "test",
        getURL: (p: string) => "chrome-extension://test/" + p,
        getManifest: () => ({ version: "9.8.7", manifest_version: 3 }),
        setUninstallURL,
        onMessage: event(),
        onInstalled: { addListener: (fn: typeof installed) => (installed = fn) },
        onStartup: event(),
      },
      i18n: { getUILanguage: () => language },
      storage: { local: area, session: area, onChanged: event() },
      permissions: { contains: async () => false, getAll: async () => ({ origins: [] }), onAdded: event(), onRemoved: event() },
      tabs: { query: async () => [], create: vi.fn(async () => ({})), sendMessage: async () => ({}), onRemoved: event(), onUpdated: event() },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {} },
      commands: { onCommand: event() },
      scripting: { getRegisteredContentScripts: async () => [], unregisterContentScripts: async () => {}, registerContentScripts: async () => {}, executeScript: async () => [] },
    };
    await import("../../src/extension/background");
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  beforeEach(() => {
    setUninstallURL = vi.fn(async () => {});
    errors.length = 0;
  });

  for (const reason of ["install", "update"]) {
    it(`registers the page on ${reason}`, async () => {
      await load("it");
      installed({ reason, previousVersion: "0.8.6" });
      await settle();
      expect(setUninstallURL.mock.calls).toEqual([["https://webscaly.com/uninstall/?v=9.8.7&lang=it"]]);
    });
  }
  it("does nothing on a browser update", async () => {
    await load("it");
    installed({ reason: "chrome_update" });
    await settle();
    expect(setUninstallURL).not.toHaveBeenCalled();
  });
  it("sends an unsupported interface language as English", async () => {
    await load("nl-NL");
    installed({ reason: "install" });
    await settle();
    expect(setUninstallURL).toHaveBeenCalledWith("https://webscaly.com/uninstall/?v=9.8.7&lang=en");
  });
  it("catches both a thrown and a rejected call", async () => {
    const record = (e: unknown) => errors.push(e);
    process.on("unhandledRejection", record);
    for (const fail of [() => { throw new Error("no"); }, async () => { throw new Error("no"); }]) {
      setUninstallURL = vi.fn(fail);
      await load("en");
      expect(() => installed({ reason: "install" })).not.toThrow();
      await settle();
      expect(setUninstallURL).toHaveBeenCalledTimes(1);
    }
    process.off("unhandledRejection", record);
    expect(errors).toEqual([]);
  });
});
