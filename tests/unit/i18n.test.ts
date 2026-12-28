import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  format,
  getLocale,
  LOCALE_NAMES,
  LOCALES,
  matchLocale,
  parseRich,
  plural,
  pluralCategory,
  registerCatalog,
  resolveLocale,
  setLocale,
  t,
  type Locale,
} from "../../src/shared/i18n";
import { ALGORITHMS, BUILTIN_PRESETS, normalizePreferences, QUALITIES } from "../../src/shared/settings-core";
import en from "../../src/locales/en/ui.json";
import enRuntime from "../../src/locales/en/runtime.json";

type Catalog = Record<string, string>;
const read = (locale: string, file: "ui" | "runtime"): Catalog =>
  JSON.parse(readFileSync(join("src/locales", locale, `${file}.json`), "utf8"));
const PLURAL = /_(zero|one|two|few|many|other)$/;
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
const bold = (s: string) => (s.match(/<\/?b>/g) ?? []).join("");

// Pages register the English page catalog at start (src/ui/i18n-page.ts); runtime messages are built in.
registerCatalog("en", en);
afterEach(() => setLocale("en"));

describe("language selection", () => {
  it.each([
    ["en-US", "en"], ["en-GB", "en"], ["de-AT", "de"], ["es-419", "es"], ["es", "es"], ["fr-CA", "fr"],
    ["it", "it"], ["ja", "ja"], ["ko-KR", "ko"], ["pt-BR", "pt-BR"], ["pt-PT", "pt-PT"], ["pt", "pt-PT"],
    ["ro", "ro"], ["ru-RU", "ru"], ["zh-CN", "zh-CN"], ["zh", "zh-CN"], ["zh-SG", "zh-CN"], ["zh-Hans", "zh-CN"],
    ["zh-TW", "zh-TW"], ["zh-HK", "zh-TW"], ["zh-MO", "zh-TW"], ["zh-Hant-HK", "zh-TW"], ["zh_TW", "zh-TW"],
    ["pl", "pl"], ["pl-PL", "pl"], ["tr", "tr"], ["tr-TR", "tr"], ["TR", "tr"], ["tr_CY", "tr"],
    ["nl-NL", "en"], ["sv", "en"], ["", "en"], [undefined, "en"],
  ] as const)("Chrome language %s uses %s", (tag, locale) => {
    expect(matchLocale(tag)).toBe(locale);
  });
  it("follows Chrome by default and uses a chosen language otherwise", () => {
    expect(resolveLocale("default", "ja")).toBe("ja");
    expect(resolveLocale(undefined, "fr-FR")).toBe("fr");
    expect(resolveLocale("it", "ja")).toBe("it");
    expect(resolveLocale("default", "pl-PL")).toBe("pl");
    expect(resolveLocale("default", "tr-TR")).toBe("tr");
    expect(resolveLocale("default", "nl-NL")).toBe("en");
  });
  it("stores the preference safely and defaults to Chrome's language", () => {
    expect(normalizePreferences({}).language).toBe("default");
    expect(normalizePreferences({ language: "pt-BR" }).language).toBe("pt-BR");
    expect(normalizePreferences({ language: "xx" }).language).toBe("default");
    expect(normalizePreferences({ language: 3 }).language).toBe("default");
  });
  it("names every language in its own language", () => {
    expect(Object.keys(LOCALE_NAMES).sort()).toEqual([...LOCALES].sort());
  });
  it("supports 15 languages, including Polish and Turkish", () => {
    expect(LOCALES).toHaveLength(15);
    expect(LOCALE_NAMES.pl).toBe("Polski");
    expect(LOCALE_NAMES.tr).toBe("Türkçe");
    expect(normalizePreferences({ language: "pl" }).language).toBe("pl");
    expect(normalizePreferences({ language: "tr" }).language).toBe("tr");
  });
});

describe("Polish and Turkish at run time", () => {
  it("translate pages and page messages, with each language's plural forms", () => {
    registerCatalog("pl", { ...read("pl", "runtime"), ...read("pl", "ui") });
    registerCatalog("tr", { ...read("tr", "runtime"), ...read("tr", "ui") });
    setLocale("pl");
    expect(t("popup_settings")).toBe("Ustawienia");
    expect(t("status_engine_active", { engine: "spatial" })).toBe("Detal przestrzenny poprawia ten film.");
    expect([1, 2, 5, 22, 25].map((n) => plural("popup_skipped", n))).toEqual([
      "1 pominięta klatka", "2 pominięte klatki", "5 pominiętych klatek", "22 pominięte klatki", "25 pominiętych klatek",
    ]);
    setLocale("tr");
    expect(t("popup_enhance")).toBe("İyileştir");
    expect(t("status_engine_active", { engine: "fsrcnnx" })).toBe("FSRCNNX bu videoyu iyileştiriyor.");
    expect([1, 7].map((n) => plural("popup_skipped", n))).toEqual(["1 kare atlandı", "7 kare atlandı"]);
  });
  it("never depend on locale-sensitive case conversion (Turkish maps I to ı and i to İ)", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx|css)$/.test(e.name) ? [join(dir, e.name)] : [],
      );
    for (const file of files("src")) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/toLocale(Upper|Lower)Case\(/);
      expect(source, file).not.toMatch(/text-transform:\s*(uppercase|lowercase|capitalize)/);
    }
    // Ids, keys and language tags are ASCII; plain toLowerCase keeps "I" as "i" under every locale.
    expect(matchLocale("TR-tr")).toBe("tr");
    expect(matchLocale("IT")).toBe("it");
  });
});

describe("message formatting", () => {
  it("fills parameters, keeps unknown ones and falls back to English", () => {
    expect(format("Remove {host}?", { host: "example.com" })).toBe("Remove example.com?");
    expect(format("{a} and {b}", { a: 1 })).toBe("1 and {b}");
    registerCatalog("it", { popup_settings: "Impostazioni" });
    setLocale("it");
    expect(getLocale()).toBe("it");
    expect(t("popup_settings")).toBe("Impostazioni");
    // Missing in the current language: English, never the key.
    expect(t("toast_snapshot_saved")).toBe(enRuntime.toast_snapshot_saved);
  });
  it("chooses plural forms by the language's rules", () => {
    registerCatalog("ru", { popup_skipped_one: "{count} кадр", popup_skipped_few: "{count} кадра", popup_skipped_many: "{count} кадров", popup_skipped_other: "{count} кадра" });
    setLocale("ru");
    expect(plural("popup_skipped", 1)).toBe("1 кадр");
    expect(plural("popup_skipped", 3)).toBe("3 кадра");
    expect(plural("popup_skipped", 11)).toBe("11 кадров");
    setLocale("en");
    expect(plural("popup_skipped", 1)).toBe("1 skipped");
  });
  it("names an engine sent as an id in the language the message is shown in", async () => {
    const { statusText } = await import("../../src/shared/status-text");
    const it = { ...read("it", "runtime"), ...read("it", "ui") };
    registerCatalog("it", it);
    const d = { state: "active", message: "Spatial Detail is enhancing this video.", messageKey: "status_engine_active", messageParams: { engine: "spatial" } } as never;
    setLocale("it");
    expect(statusText(d)).toBe(it.status_engine_active.replace("{engine}", it.engine_spatial));
    expect(statusText(d)).not.toContain("Spatial Detail");
    // English for raw reports keeps the English name.
    const { english } = await import("../../src/shared/i18n");
    expect(english("status_engine_active", { engine: "spatial" })).toBe("Spatial Detail is enhancing this video.");
    // A translated name (not an id) passes through unchanged.
    expect(t("popup_recommend_live", { engine: "Anime4K" })).toBe(it.popup_recommend_live.replace("{engine}", "Anime4K"));
  });
  it("parses only {params} and <b> markup", () => {
    expect(parseRich("Player on {host} needs <b>access</b>.")).toEqual([
      { text: "Player on " }, { param: "host" }, { text: " needs " }, { bold: [{ text: "access" }] }, { text: "." },
    ]);
  });
});

// Keys built at runtime from ids must exist.
describe("keys built from ids", () => {
  const all: Catalog = { ...en, ...enRuntime };
  it("cover every engine, quality, preset and renderer state", () => {
    for (const a of ALGORITHMS) expect(all[`engine_${a}`], a).toBeDefined();
    for (const a of ALGORITHMS) expect(all[`hint_${a}`], a).toBeDefined();
    for (const q of QUALITIES) expect(all[`quality_${q}`], q).toBeDefined();
    for (const q of QUALITIES) expect(all[`hint_${q}`], q).toBeDefined();
    for (const p of BUILTIN_PRESETS) {
      expect(all[`preset_${p.id}_name`], p.id).toBeDefined();
      expect(all[`preset_${p.id}_desc`], p.id).toBeDefined();
    }
    for (const s of ["idle", "loading", "waiting", "active", "disabled", "paused", "skipped", "unavailable"])
      expect(all[`state_${s}`], s).toBeDefined();
  });
  it("cover every data-t key in non-React pages and every toast the worker sends", () => {
    const sources = ["src/ui/frame.ts", "src/viewer/main.ts", "src/lab/benchmark.ts", "src/extension/background.ts", "src/extension/content.ts"]
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
    const used = [
      ...sources.matchAll(/data-t(?:-[\w-]+)?="(\w+)"/g),
      ...sources.matchAll(/key: "(toast_\w+)"/g),
      ...sources.matchAll(/dataset\.t = "(\w+)"/g),
    ].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(30);
    for (const key of used) expect(all[key], key).toBeDefined();
  });
  it("keep each keyed error's English text equal to the English catalog", () => {
    const files = ["src/extension/background.ts", "src/ui/client.ts", "src/shared/settings-core.ts", "src/shared/settings.ts",
      "src/core/device.ts", "src/core/webgl.ts", "src/core/renderer.ts", "src/viewer/main.ts"];
    let checked = 0;
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(/keyed(?:Error)?\(\s*"(\w+)",\s*"([^"]+)"/g)) {
        expect(all[m[1]], `${file}: ${m[1]}`).toBe(m[2]);
        checked++;
      }
      for (const m of source.matchAll(/Object\.assign\(\s*new Error\(\s*"([^"]+)"\s*\),\s*\{\s*key:\s*"(\w+)"/g)) {
        expect(all[m[2]], `${file}: ${m[2]}`).toBe(m[1]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});

/** Keys whose text sits in tight spots (popup buttons, pills, toolbar, HUD), with a character limit. */
const TIGHT: Record<string, number> = {
  engine_spatial_short: 12, quality_fast: 12, quality_balanced: 12, quality_quality: 12,
  popup_light_active: 16, popup_light_idle: 16, popup_light_blocked: 16, popup_light_protected: 16, popup_light_paused: 16,
  overlay_original: 14, overlay_enhanced: 16, toolbar_hud: 8, popup_hud: 8, popup_compare: 14, popup_controls: 16,
  popup_snapshot: 16, popup_hold_original: 26, popup_enhance: 16, hud_size: 16, hud_source: 16, hud_enhanced: 16,
  hud_skipped: 30, state_active: 16, state_waiting: 16, state_unavailable: 18,
  settings_enhancement: 22, settings_websites: 22, settings_presets: 22, settings_behavior: 22,
  settings_diagnostics: 22, settings_about: 22, settings_setup: 26,
  popup_turn_on: 30, popup_turn_off: 18, popup_turned_on: 16, popup_embed_turn_on: 12,
  setup_level_fast: 16, setup_level_balanced: 16, setup_level_quality: 16, access_all_badge: 16, access_ask_badge: 16,
  // The two-step card for embedded players: status pills and step names sit beside a button in a 360 px popup.
  popup_embed_needs: 20, popup_embed_not_on: 20, popup_embed_step_page: 24, popup_embed_step_player: 24, popup_embed_allow: 16,
  // One-click preset pills: four share one row of the 360 px popup.
  popup_pill_anime: 11, popup_pill_live: 11, popup_pill_stream: 11, popup_pill_custom: 11, toolbar_loupe: 12,
  // Popup buttons: Reload page sits alone in the no-video card; the slowdown pair wraps; Switch shares a line with the banner text.
  // The live card's FSRCNNX "Native" badge shares the first line with the engine name and the Hold and Snapshot buttons.
  popup_fsrcnnx_native: 10,
  popup_reload: 24, popup_slowdown_lower: 20, popup_slowdown_switch: 28, popup_slowdown_never: 22, popup_recommend_switch: 10,
  // Frame generation in the popup's main stack: a short label beside Engine and Quality (at most 96 px), a four-way
  // selector, and the live card's badge, which shares a line with the frame rate.
  popup_frame_gen: 24, popup_frame_gen_quality: 14, frame_gen_off: 8, popup_fps_counter: 16, popup_frame_gen_short: 10,
  popup_fg_display: 28, popup_fg_measuring: 16, popup_fg_source: 24, popup_fg_paused: 14, popup_fg_webgl: 20, popup_fg_error: 26,
  // Settings: the readiness badge beside the section title and the mode cards' meters.
  enh_fg_ready: 20, enh_fg_unready: 32, fg_meter_motion: 26, fg_meter_edges: 24, fg_meter_gpu: 18,
  fg_level_1: 10, fg_level_2: 10, fg_level_3: 10, enh_fps_preview: 18,
  // The Upscaling card: its hardware badge beside the title and the engine, quality and preset cards' meters.
  enh_hw_webgpu: 32, enh_hw_webgl: 32, meter_detail: 24, meter_lines: 24, meter_sharpness: 24, meter_cleanup: 24,
  // The on-player toolbar: "FG" and the multiplier or Off.
  toolbar_frame_gen_off: 8,
  // Setup's frame generation step: the display badge beside the WebGPU badge, and one line per frame rate.
  setup_fg_display: 24, setup_fg_measuring: 28, setup_fg_up_to: 44, setup_fg_no_room: 44,
  // The label above the preset chips under the Settings preview.
  enh_try_preset: 28,
  // The graphics card advisor (Setup, Settings): the fit badge beside the card's name.
  gpu_badge_top: 22, gpu_badge_high: 22, gpu_badge_mid: 22, gpu_badge_entry: 22, gpu_badge_low: 22, gpu_badge_unknown: 22,
  // The popup's frame generation notice floats over the bottom edge of the 360 px popup in at most two lines.
  popup_fg_notice: 64,
};

describe.each(LOCALES.filter((l) => l !== "en"))("%s catalogs", (locale: Locale) => {
  const rules = new Intl.PluralRules(locale);
  const needed = [...new Set(Array.from({ length: 201 }, (_, n) => rules.select(n))), "other"];
  for (const file of ["ui", "runtime"] as const) {
    const source: Catalog = file === "ui" ? en : enRuntime;
    const target = read(locale, file);
    const bases = new Set(Object.keys(source).filter((k) => PLURAL.test(k)).map((k) => k.replace(PLURAL, "")));
    it(`${file}: has exactly the English keys, with this language's plural forms`, () => {
      const expected = new Set(Object.keys(source).filter((k) => !PLURAL.test(k)));
      for (const base of bases) for (const category of needed) expected.add(`${base}_${category}`);
      const allowed = new Set(expected);
      for (const base of bases) for (const category of rules.resolvedOptions().pluralCategories) allowed.add(`${base}_${category}`);
      expect([...expected].filter((k) => !(k in target)), "missing").toEqual([]);
      expect(Object.keys(target).filter((k) => !allowed.has(k)), "unexpected").toEqual([]);
    });
    it(`${file}: keeps placeholders and <b> emphasis, uses no other markup and is not empty`, () => {
      for (const [key, value] of Object.entries(target)) {
        const english = source[key] ?? source[key.replace(PLURAL, "_other")];
        expect(value.trim(), key).not.toBe("");
        expect(placeholders(value), key).toEqual(placeholders(english));
        expect(bold(value), key).toBe(bold(english));
        expect(value.replace(/<\/?b>/g, ""), key).not.toMatch(/[<>]/);
      }
    });
    it(`${file}: is translated (no English sentence left) and fits tight spots`, () => {
      for (const [key, value] of Object.entries(target)) {
        const english = source[key];
        // Three or more ordinary English words left unchanged means an untranslated sentence; names,
        // units and placeholders ("GPU {time} ms") may legitimately stay the same.
        const words = english
          ?.replace(/\{\w+\}|<\/?b>/g, " ")
          .split(/\s+/)
          .filter((w) => /[a-z]{2,}/i.test(w) && !/^(WebScaly|Anime4K|FSRCNNX|WebGPU|WebGL|GPU|HUD|fps|ms|px|Chrome|DRM|JSON|Ko-fi|GitHub|Discord)\W*$/i.test(w));
        if (english && words!.length >= 3)
          expect(value, `${key} is still English`).not.toBe(english);
        if (TIGHT[key]) expect([...value].length, `${key}: "${value}"`).toBeLessThanOrEqual(TIGHT[key]);
      }
    });
  }
  it("chooses a plural form for every count", () => {
    for (let n = 0; n <= 200; n++) expect(needed).toContain(pluralCategory(n, locale));
  });
});

describe("catalog files", () => {
  it("exist for every language and nothing else", () => {
    expect(readdirSync("src/locales").filter((d) => !d.includes(".")).sort()).toEqual([...LOCALES].sort());
  });
});
