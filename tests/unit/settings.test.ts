import { describe, expect, it } from "vitest";
import type { Settings } from "../../src/shared/settings";
import {
  BUILTIN_PRESETS,
  DEFAULTS,
  EMPTY,
  hostPattern,
  mergeConfiguration,
  pictureOf,
  matchesSite,
  normalizeConfiguration,
  normalizeSettings,
  profileFor,
  siteLabel,
  siteOrigin,
  ALGORITHMS, PREFERENCES, QUALITIES, normalizePreferences, TUNING, LEGACY_PICTURE, expandPicture, tuned, upgradePicture,
  engineDefaults, engineTuning, lowerQuality } from "../../src/shared/settings";
describe("least-privilege site matching", () => {
  const site = {
    origin: "https://example.com",
    subdomains: false,
    settings: DEFAULTS,
  };
  it("canonicalizes ports and paths to a host permission scope", () =>
    expect(siteOrigin("https://EXAMPLE.com:8443/watch?q=x")).toBe(
      "https://example.com",
    ));
  it.each([
    "file:///video.mp4",
    "chrome://extensions",
    "https://user:secret@example.com",
    "https://*",
    "https://*.example.com",
    // Chrome's URL parser turns "*" in a host into "%2A" instead of rejecting it.
    "https://%2A.example.com",
  ])("rejects invalid host scope %s", (url) =>
    expect(() => siteOrigin(url)).toThrow(),
  );
  it("labels same-host profiles by scheme only when they would otherwise look identical", () => {
    const sites = [{ origin: "http://a.test" }, { origin: "https://a.test" }, { origin: "https://b.test" }];
    expect(siteLabel("http://a.test", sites)).toBe("a.test (HTTP)");
    expect(siteLabel("https://a.test", sites)).toBe("a.test (HTTPS)");
    expect(siteLabel("https://b.test", sites)).toBe("b.test");
  });
  it("explains an address that is not a URL at all", () =>
    expect(() => siteOrigin("example.com")).toThrow(/such as https:\/\/www\.example\.com/));
  it("does not approve suffix lookalikes, other protocols or subdomains implicitly", () => {
    for (const url of [
      "https://notexample.com",
      "https://example.com.evil.test",
      "http://example.com",
      "https://cdn.example.com",
    ])
      expect(matchesSite(url, site)).toBe(false);
    expect(matchesSite("https://example.com/watch", site)).toBe(true);
  });
  it("requires a dot boundary for explicitly included subdomains", () => {
    expect(
      matchesSite("https://a.example.com", { ...site, subdomains: true }),
    ).toBe(true);
    expect(
      matchesSite("https://badexample.com", { ...site, subdomains: true }),
    ).toBe(false);
  });
  it("refuses wildcard public suffixes and private hosting suffixes", () => {
    for (const origin of [
      "https://co.uk",
      "https://github.io",
      "http://localhost",
    ])
      expect(() =>
        hostPattern({ ...site, origin, subdomains: true }),
      ).toThrow();
    expect(hostPattern(site)).toBe("https://example.com/*");
  });
  it("prefers exact profiles over a broader parent", () => {
    const exact = { ...site, origin: "https://a.example.com" };
    const config = { ...EMPTY, sites: [{ ...site, subdomains: true }, exact] };
    expect(profileFor("https://a.example.com/v", config)).toBe(exact);
  });
});
describe("settings and import", () => {
  it("clamps untrusted settings and ignores invalid enum values", () => {
    const s = normalizeSettings({
      strength: Infinity,
      denoise: -5,
      enabled: "true",
      targetFps: 999,
      algorithm: "remote",
      split: 3,
    });
    expect(s.strength).toBe(DEFAULTS.strength);
    expect(s.denoise).toBe(0);
    expect(s).not.toHaveProperty("targetFps");
    expect(s.algorithm).toBe("spatial");
    expect(s.split).toBe(1);
  });
  it("round trips separate profiles without sharing mutable settings", () => {
    const source = {
      ...EMPTY,
      sites: [
        {
          origin: "https://a.test",
          subdomains: false,
          settings: { ...DEFAULTS, strength: 0.8 },
        },
        {
          origin: "https://b.test",
          subdomains: false,
          settings: { ...DEFAULTS, algorithm: "anime4k" },
        },
      ],
    };
    const imported = normalizeConfiguration(JSON.parse(JSON.stringify(source)));
    imported.sites[0].settings.strength = 0.2;
    expect(imported.sites[1].settings.strength).toBe(DEFAULTS.strength);
    expect(source.sites[0].settings.strength).toBe(0.8);
  });
  it("rejects unsupported versions and filters dangerous imported scopes", () => {
    expect(() => normalizeConfiguration({ version: 3 })).toThrow();
    expect(
      normalizeConfiguration({
        version: 1,
        sites: [
          { origin: "https://*" },
          { origin: "https://co.uk", subdomains: true },
          { origin: "https://example.com" },
        ],
      }).sites,
    ).toHaveLength(1);
  });
});
describe("0.4 settings model", () => {
  it("adds picture, colour and behaviour fields with safe defaults to older profiles", () => {
    const s = normalizeSettings({ algorithm: "anime4k", strength: 0.5 });
    expect(s).toMatchObject({
      algorithm: "anime4k",
      strength: 0.5,
      deband: DEFAULTS.deband,
      vibrance: 0,
      contrast: 0,
      brightness: 0,
      skipAbove: 0,
      adaptive: true,
    });
  });
  it("clamps colour to ±1 and only accepts known skip levels", () => {
    const s = normalizeSettings({ vibrance: 4, contrast: -9, brightness: "1", skipAbove: 900, deband: 2 });
    expect([s.vibrance, s.contrast, s.brightness, s.skipAbove, s.deband]).toEqual([1, -1, 0, 0, 1]);
    expect(normalizeSettings({ skipAbove: 1080 }).skipAbove).toBe(1080);
  });
  it("normalizes device preferences and keeps them out of picture presets", () => {
    const c = normalizeConfiguration({ version: 2, preferences: { paused: true, batterySaver: "yes" } });
    expect(c.preferences).toEqual({ language: "default", levels: PREFERENCES.levels, paused: true, batterySaver: false, welcomed: false, slowdownPrompt: true });
    expect(normalizeConfiguration({ version: 2 }).preferences.paused).toBe(false);
    const picture = pictureOf({ ...DEFAULTS, hud: true, enabled: false, algorithm: "fsrcnnx" });
    expect(picture).not.toHaveProperty("hud");
    expect(picture).not.toHaveProperty("enabled");
    expect(picture.algorithm).toBe("fsrcnnx");
  });
  it("ships complete built-in presets that survive normalization", () => {
    expect(BUILTIN_PRESETS.map((p) => p.id)).toEqual(["anime", "live", "stream", "rescue", "battery"]);
    // Compressed stream cleans blocks hardest; only Low-res rescue also deblocks.
    const deblock = Object.fromEntries(BUILTIN_PRESETS.map((p) => [p.id, p.picture.deblock]));
    expect(deblock.stream).toBeGreaterThan(deblock.rescue);
    expect(deblock).toMatchObject({ anime: 0, live: 0, battery: 0 });
    for (const preset of BUILTIN_PRESETS)
      expect(normalizeSettings({ ...DEFAULTS, ...preset.picture })).toMatchObject(preset.picture);
  });
  it("adds Deblock without changing older files: absent means off, values are bounded", () => {
    const { deblock: _, ...older } = DEFAULTS;
    for (const version of [1, 2]) {
      const c = normalizeConfiguration({
        version,
        defaults: older,
        sites: [{ origin: "https://example.com", subdomains: false, settings: { ...older, deband: 0.4 } }],
        presets: [{ name: "Old", settings: older }],
      });
      for (const s of [c.defaults, c.sites[0].settings, c.presets[0].settings]) expect(s.deblock).toBe(0);
      expect(c.sites[0].settings.deband).toBe(0.4);
    }
    expect(normalizeSettings({ ...DEFAULTS, deblock: 3 }).deblock).toBe(1);
    expect(normalizeSettings({ ...DEFAULTS, deblock: -1 }).deblock).toBe(0);
    expect(normalizeSettings({ ...DEFAULTS, deblock: "lots" as never }).deblock).toBe(0);
    expect(pictureOf({ ...DEFAULTS, deblock: 0.5 }).deblock).toBe(0.5);
    // A manual Deblock change keeps the rest of the picture as it is.
    expect(expandPicture(DEFAULTS, { deblock: 0.5 })).toEqual({ deblock: 0.5 });
  });
  it("merges imports without dropping existing sites and lets the file win per origin", () => {
    const current = normalizeConfiguration({
      ...EMPTY,
      sites: [
        { origin: "https://a.test", subdomains: false, settings: { ...DEFAULTS, strength: 0.1 } },
        { origin: "https://keep.test", subdomains: false, settings: DEFAULTS },
      ],
      presets: [{ name: "Mine", settings: DEFAULTS }],
      preferences: { paused: true, batterySaver: true, welcomed: true },
    });
    const incoming = normalizeConfiguration({
      ...EMPTY,
      sites: [
        { origin: "https://a.test", subdomains: false, settings: { ...DEFAULTS, strength: 0.9 } },
        { origin: "https://new.test", subdomains: false, settings: DEFAULTS },
      ],
      presets: [{ name: "Theirs", settings: DEFAULTS }],
    });
    const merged = mergeConfiguration(current, incoming);
    expect(merged.sites.map((s) => s.origin)).toEqual(["https://a.test", "https://keep.test", "https://new.test"]);
    expect(merged.sites[0].settings.strength).toBe(0.9);
    expect(merged.presets.map((p) => p.name)).toEqual(["Mine", "Theirs"]);
    expect(merged.preferences.paused).toBe(true);
  });
  it("deduplicates and trims preset names", () => {
    const c = normalizeConfiguration({
      version: 2,
      presets: [{ name: "  Night  ", settings: DEFAULTS }, { name: "Night", settings: DEFAULTS }, { name: " ", settings: DEFAULTS }],
    });
    expect(c.presets.map((p) => p.name)).toEqual(["Night"]);
  });
});

describe("0.6 picture levels", () => {
  it("raise sharpening, denoise and deband from Fast to Quality for every engine", () => {
    for (const engine of ALGORITHMS) {
      const [fast, balanced, quality] = QUALITIES.map((q) => TUNING[engine][q]);
      for (const k of ["strength", "denoise", "deband"] as const) {
        expect(fast[k], `${engine} ${k}`).toBeLessThanOrEqual(balanced[k]);
        expect(balanced[k], `${engine} ${k}`).toBeLessThanOrEqual(quality[k]);
      }
      // Stronger than the 0.5 default (0.35) everywhere; FSRCNNX is capped lower by its edge ringing (gpu-quality.ts).
      expect(quality.strength, engine).toBeGreaterThan(0.35);
      if (engine === "anime4k") expect(quality.strength, engine).toBeGreaterThanOrEqual(0.75);
    }
  });
  it("default to the Quality level; Spatial Detail's RCAS gains 1.11 / 1.66 / 2.27 (Sharpen 0.3 / 0.4 / 0.5)", () => {
    expect(DEFAULTS).toMatchObject(tuned("spatial", "quality"));
    // RCAS gain k = 6 · s^1.4 (present.wgsl, webgl.ts). 0.9 (gain 5.2) was over-sharpened in live playback.
    const gain = (s: number) => Math.round(6 * s ** 1.4 * 100) / 100;
    expect(QUALITIES.map((q) => TUNING.spatial[q].strength)).toEqual([0.3, 0.4, 0.5]);
    expect(QUALITIES.map((q) => gain(TUNING.spatial[q].strength))).toEqual([1.11, 1.66, 2.27]);
    expect(DEFAULTS.strength).toBe(0.5);
    expect(PREFERENCES.levels).toEqual({ spatial: "quality", anime4k: "quality", fsrcnnx: "quality" });
  });
  it("keep a saved Spatial Detail sharpening (for example the old default 0.9) until the profile is reset", () => {
    // Saved profiles store their strength explicitly; normalization keeps it, so only new profiles, Restore defaults
    // and a level chosen again get the new default.
    const saved = normalizeSettings({ ...DEFAULTS, strength: 0.9 });
    expect(saved.strength).toBe(0.9);
    const config = normalizeConfiguration({ version: 2, defaults: { ...DEFAULTS, strength: 0.9 }, sites: [] });
    expect(config.defaults.strength).toBe(0.9);
    expect(expandPicture(saved, { quality: "quality" })).toEqual({ quality: "quality" });
    expect(expandPicture({ ...saved, quality: "balanced" }, { quality: "quality" })).toMatchObject({ strength: 0.5 });
  });
  it("apply an engine's level when the engine or quality changes, but never over explicit detail values", () => {
    const levels = { spatial: "quality", anime4k: "balanced", fsrcnnx: "fast" } as const;
    // An engine never used on this profile starts from its own defaults; the engine left is remembered.
    const left = { engines: { spatial: engineTuning(DEFAULTS) } };
    expect(expandPicture(DEFAULTS, { algorithm: "anime4k" }, levels)).toEqual({ ...tuned("anime4k", "balanced"), deblock: 0, ...left });
    expect(expandPicture(DEFAULTS, { algorithm: "fsrcnnx" }, levels)).toEqual({ ...tuned("fsrcnnx", "fast"), deblock: 0, ...left });
    expect(expandPicture(DEFAULTS, { quality: "fast" })).toEqual({ quality: "fast", ...TUNING.spatial.fast, algorithm: "spatial" });
    // Same engine, same quality, other keys or presets: unchanged.
    expect(expandPicture(DEFAULTS, { algorithm: "spatial" })).toEqual({ algorithm: "spatial" });
    expect(expandPicture(DEFAULTS, { hud: true })).toEqual({ hud: true });
    const preset = { algorithm: "anime4k" as const, quality: "fast" as const, strength: 0.2 };
    expect(expandPicture(DEFAULTS, preset, levels)).toEqual({ ...preset, ...left });
    expect(expandPicture(DEFAULTS, { quality: "fast" as const, strength: 0.2 }, levels)).toEqual({ quality: "fast", strength: 0.2 });
  });
  it("upgrade only profiles still at the old 0.5 defaults", () => {
    const legacy = normalizeSettings({ ...DEFAULTS, ...LEGACY_PICTURE, algorithm: "anime4k", vibrance: 0.2 });
    expect(upgradePicture(legacy)).toEqual({ ...legacy, ...tuned("anime4k", "quality") });
    const tunedByHand = { ...legacy, denoise: 0.13 };
    expect(upgradePicture(tunedByHand)).toBe(tunedByHand);
    expect(upgradePicture(DEFAULTS)).toBe(DEFAULTS);
  });
  it("normalize engine levels and keep old configurations readable", () => {
    expect(normalizePreferences({}).levels).toEqual(PREFERENCES.levels);
    expect(normalizePreferences({ levels: { anime4k: "fast", spatial: "ultra", fsrcnnx: 3 } }).levels)
      .toEqual({ spatial: "quality", anime4k: "fast", fsrcnnx: "quality" });
  });
});

describe("per-engine settings", () => {
  const levels = PREFERENCES.levels;
  const choose = (s: Settings, patch: Partial<Settings>) => normalizeSettings({ ...s, ...expandPicture(s, patch, levels) });
  it("each engine keeps its own tuning on a profile: switching away and back restores it", () => {
    let s: Settings = normalizeSettings({ ...DEFAULTS, strength: 0.42, denoise: 0.11, deblock: 0.3 });
    s = choose(s, { algorithm: "anime4k" });
    expect(s).toMatchObject({ algorithm: "anime4k", ...engineDefaults("anime4k") });
    expect(s.engines).toEqual({ spatial: { quality: "quality", strength: 0.42, denoise: 0.11, deband: DEFAULTS.deband, deblock: 0.3 } });
    s = normalizeSettings({ ...s, strength: 0.66, deblock: 0.5 });
    s = choose(s, { algorithm: "spatial" });
    expect(s).toMatchObject({ algorithm: "spatial", strength: 0.42, denoise: 0.11, deblock: 0.3 });
    expect(s.engines).toEqual({ anime4k: { ...engineDefaults("anime4k"), strength: 0.66, deblock: 0.5 } });
    s = choose(s, { algorithm: "anime4k" });
    expect(s).toMatchObject({ strength: 0.66, deblock: 0.5 });
    expect(Object.keys(s.engines ?? {})).toEqual(["spatial"]);
    // Colour, size and behaviour are shared by every engine.
    expect(choose({ ...s, vibrance: 0.4, maxHeight: 720 }, { algorithm: "fsrcnnx" })).toMatchObject({ vibrance: 0.4, maxHeight: 720 });
  });
  it("a quality chosen together with the engine wins over the remembered one", () => {
    const s = choose(DEFAULTS, { algorithm: "anime4k" });
    expect(choose(s, { algorithm: "spatial", quality: "fast" })).toMatchObject(tuned("spatial", "fast"));
  });
  it("a preset applies its values to its own engine and remembers the engine it replaces", () => {
    const s = normalizeSettings({ ...DEFAULTS, strength: 0.42 });
    const after = choose(s, { algorithm: "fsrcnnx", quality: "balanced", strength: 0.35, denoise: 0.35, deband: 0.45, deblock: 0.6 });
    expect(after).toMatchObject({ algorithm: "fsrcnnx", strength: 0.35, deblock: 0.6 });
    expect(after.engines?.spatial?.strength).toBe(0.42);
    expect(choose(after, { algorithm: "spatial" }).strength).toBe(0.42);
  });
  it("restores an engine's defaults from its Setup level, with Deblock off", () => {
    expect(engineDefaults("fsrcnnx", { ...levels, fsrcnnx: "fast" })).toEqual({ quality: "fast", ...TUNING.fsrcnnx.fast, deblock: 0 });
    expect(engineDefaults("spatial")).not.toHaveProperty("algorithm");
  });
  it("normalizes remembered engines and reads older files that have none", () => {
    const { engines: _, ...older } = normalizeSettings(DEFAULTS);
    expect(normalizeSettings(older)).not.toHaveProperty("engines");
    expect(normalizeConfiguration({ version: 2, defaults: older }).defaults).not.toHaveProperty("engines");
    const s = normalizeSettings({
      ...DEFAULTS,
      engines: {
        spatial: { quality: "fast", strength: 0.1 }, // the engine in use: dropped
        anime4k: { quality: "ultra", strength: 9, denoise: "x", deblock: -1 },
        fsrcnnx: null,
        bogus: { quality: "fast" },
      },
    } as never);
    expect(s.engines).toEqual({
      anime4k: { quality: "quality", strength: 1, denoise: TUNING.anime4k.quality.denoise, deband: TUNING.anime4k.quality.deband, deblock: 0 },
    });
    expect(normalizeSettings({ ...DEFAULTS, engines: "nope" } as never)).not.toHaveProperty("engines");
  });
});

describe("lower quality after a slowdown", () => {
  it("steps to the next lighter level, then lower size limits, then stops", () => {
    expect(lowerQuality({ ...DEFAULTS, quality: "quality" })).toEqual({ quality: "balanced", ...TUNING.spatial.balanced, algorithm: "spatial" });
    expect(lowerQuality({ ...DEFAULTS, quality: "balanced" })).toMatchObject({ quality: "fast" });
    expect(lowerQuality({ ...DEFAULTS, quality: "fast", maxHeight: 2160 })).toEqual({ maxHeight: 1440 });
    expect(lowerQuality({ ...DEFAULTS, quality: "fast", maxHeight: 1080 })).toEqual({ maxHeight: 720 });
    expect(lowerQuality({ ...DEFAULTS, quality: "fast", maxHeight: 900 })).toEqual({ maxHeight: 720 });
    expect(lowerQuality({ ...DEFAULTS, quality: "fast", maxHeight: 360 })).toBeNull();
    expect(lowerQuality({ ...DEFAULTS, quality: "fast", maxHeight: 240 })).toBeNull();
  });
  it("keeps Deblock and the remembered engines when only a level changes", () => {
    const s = normalizeSettings({ ...expandPicture(DEFAULTS, { algorithm: "anime4k" }), ...DEFAULTS, algorithm: "anime4k", deblock: 0.4 });
    const lower = lowerQuality(s)!;
    expect(lower).not.toHaveProperty("deblock");
    expect(lower).not.toHaveProperty("engines");
  });
  it("Anime4K: Quality, Balanced, Fast, then Spatial Detail with its own remembered values", () => {
    const anime = (quality: "fast" | "balanced" | "quality") => ({ ...DEFAULTS, ...expandPicture(DEFAULTS, { algorithm: "anime4k", quality }) });
    expect(lowerQuality(anime("quality"))).toMatchObject({ quality: "balanced", ...TUNING.anime4k.balanced });
    expect(lowerQuality(anime("balanced"))).toMatchObject({ quality: "fast", ...TUNING.anime4k.fast });
    expect(lowerQuality(anime("fast"))).toMatchObject({ algorithm: "spatial", quality: "quality", ...TUNING.spatial.quality });
    // The engine being left is remembered, so choosing it again brings its values back.
    expect(lowerQuality({ ...anime("fast"), strength: 0.42 })!.engines).toMatchObject({ anime4k: { quality: "fast", strength: 0.42 } });
  });
  it("FSRCNNX goes straight to Spatial Detail: its network is the same at every level and its size is capped at 720p", () => {
    const fsrcnnx = { ...DEFAULTS, ...expandPicture(DEFAULTS, { algorithm: "fsrcnnx" }) };
    for (const quality of ["quality", "balanced", "fast"] as const)
      for (const maxHeight of [2160, 1440, 1080, 720]) {
        const lower = lowerQuality({ ...fsrcnnx, quality, maxHeight })!;
        expect(lower).toMatchObject({ algorithm: "spatial" });
        expect(lower).not.toHaveProperty("maxHeight");
      }
    // After the switch, Spatial Detail follows its own ladder: levels, then size limits, then nothing.
    const after = { ...fsrcnnx, ...lowerQuality(fsrcnnx)! };
    expect(after.algorithm).toBe("spatial");
    expect(lowerQuality(after)).toMatchObject({ quality: "balanced" });
    expect(lowerQuality({ ...after, quality: "fast", maxHeight: 360 })).toBeNull();
  });
  it("never offers a step that leaves the work unchanged", () => {
    for (const algorithm of ["spatial", "anime4k", "fsrcnnx"] as const) {
      let s: Settings = { ...DEFAULTS, ...expandPicture(DEFAULTS, { algorithm }), maxHeight: 2160 };
      const seen: string[] = [];
      for (let i = 0; i < 20; i++) {
        const next = lowerQuality(s, false);
        if (!next) break;
        seen.push(JSON.stringify([next.algorithm ?? s.algorithm, next.quality ?? s.quality, next.maxHeight ?? s.maxHeight]));
        // A size limit above 720p only matters to Spatial Detail (neural engines work at 720p at most).
        if (next.maxHeight !== undefined) expect(s.algorithm).toBe("spatial");
        s = { ...s, ...next };
      }
      expect(new Set(seen).size).toBe(seen.length);
      expect(s.algorithm).toBe("spatial");
      expect(s).toMatchObject({ quality: "fast", maxHeight: 360 });
    }
  });
});
describe("frame generation settings", () => {
  it("is off by default, with Balanced interpolation and no fps counter", () => {
    expect(DEFAULTS).toMatchObject({ frameGen: 1, frameGenQuality: "balanced", fpsCounter: false });
  });
  it("loads files from earlier versions with frame generation off", () => {
    const old = { ...DEFAULTS } as Partial<Settings>;
    delete old.frameGen;
    delete old.frameGenQuality;
    delete old.fpsCounter;
    expect(normalizeSettings(old)).toMatchObject({ frameGen: 1, frameGenQuality: "balanced", fpsCounter: false });
  });
  it.each([2, 3, 4] as const)("keeps a %i× multiplier", (frameGen) =>
    expect(normalizeSettings({ ...DEFAULTS, frameGen }).frameGen).toBe(frameGen));
  it.each([0, 5, 8, 1.5, "2", -2, null, NaN])("rejects multiplier %s", (frameGen) =>
    expect(normalizeSettings({ ...DEFAULTS, frameGen }).frameGen).toBe(1));
  it("validates the interpolation quality and the counter", () => {
    expect(normalizeSettings({ ...DEFAULTS, frameGenQuality: "quality", fpsCounter: true })).toMatchObject({ frameGenQuality: "quality", fpsCounter: true });
    expect(normalizeSettings({ ...DEFAULTS, frameGenQuality: "ultra", fpsCounter: "yes" })).toMatchObject({ frameGenQuality: "balanced", fpsCounter: false });
  });
  it("is not a picture setting: presets leave it alone", () => {
    const s = { ...DEFAULTS, frameGen: 3 as const, frameGenQuality: "quality" as const };
    expect(pictureOf(s)).not.toHaveProperty("frameGen");
    expect(pictureOf(s)).not.toHaveProperty("frameGenQuality");
    expect({ ...s, ...BUILTIN_PRESETS[0].picture }).toMatchObject({ frameGen: 3, frameGenQuality: "quality" });
  });
  it("stays as chosen when a preset is applied or an engine's defaults are restored", () => {
    const s = { ...DEFAULTS, frameGen: 4 as const, frameGenQuality: "fast" as const, fpsCounter: true };
    for (const preset of BUILTIN_PRESETS)
      expect({ ...s, ...expandPicture(s, preset.picture) }).toMatchObject({ frameGen: 4, frameGenQuality: "fast", fpsCounter: true });
    for (const algorithm of ["spatial", "anime4k", "fsrcnnx"] as const) {
      expect(engineDefaults(algorithm)).not.toHaveProperty("frameGen");
      expect({ ...s, ...engineDefaults(algorithm) }).toMatchObject({ frameGen: 4, frameGenQuality: "fast", fpsCounter: true });
    }
  });
  it("survives a configuration round trip", () => {
    const config = normalizeConfiguration({ ...EMPTY, defaults: { ...DEFAULTS, frameGen: 4, frameGenQuality: "fast", fpsCounter: true } });
    expect(config.defaults).toMatchObject({ frameGen: 4, frameGenQuality: "fast", fpsCounter: true });
  });
  it("Lower quality lightens interpolation first, then the multiplier down to 2×, then the picture", () => {
    const s = { ...DEFAULTS, frameGen: 4 as const, frameGenQuality: "quality" as const };
    // At 3× and 4× Balanced costs more GPU time than Quality, so Quality steps straight to Fast.
    expect(lowerQuality(s)).toEqual({ frameGenQuality: "fast" });
    expect(lowerQuality({ ...s, frameGen: 3 })).toEqual({ frameGenQuality: "fast" });
    expect(lowerQuality({ ...s, frameGenQuality: "balanced" })).toEqual({ frameGenQuality: "fast" });
    expect(lowerQuality({ ...s, frameGen: 2 })).toEqual({ frameGenQuality: "balanced" });
    expect(lowerQuality({ ...s, frameGen: 2, frameGenQuality: "balanced" })).toEqual({ frameGenQuality: "fast" });
    expect(lowerQuality({ ...s, frameGenQuality: "fast" })).toEqual({ frameGen: 3 });
    expect(lowerQuality({ ...s, frameGen: 3, frameGenQuality: "fast" })).toEqual({ frameGen: 2 });
    // Never turned off: at 2× Fast the engine's own level is next.
    expect(lowerQuality({ ...s, frameGen: 2, frameGenQuality: "fast" })).toMatchObject({ quality: "balanced" });
  });
  it("Lower quality takes a generated frame away first with a neural engine (each one runs the network again)", () => {
    const s = { ...DEFAULTS, ...expandPicture(DEFAULTS, { algorithm: "anime4k" }), frameGen: 4 as const, frameGenQuality: "quality" as const };
    expect(lowerQuality(s)).toEqual({ frameGen: 3 });
    expect(lowerQuality({ ...s, frameGen: 3 })).toEqual({ frameGen: 2 });
    // At 2× the interpolation mode is next, then the engine's own level.
    expect(lowerQuality({ ...s, frameGen: 2 })).toEqual({ frameGenQuality: "balanced" });
    expect(lowerQuality({ ...s, frameGen: 2, frameGenQuality: "fast" })).toMatchObject({ quality: "balanced" });
    expect(lowerQuality({ ...s, algorithm: "fsrcnnx" })).toEqual({ frameGen: 3 });
  });
  it("Lower quality leaves frame generation alone while it is bypassed", () => {
    const s = { ...DEFAULTS, frameGen: 4 as const, frameGenQuality: "quality" as const };
    expect(lowerQuality(s, false)).toMatchObject({ quality: "balanced" });
    expect(lowerQuality({ ...s, quality: "fast", maxHeight: 360 }, false)).toBeNull();
    expect(lowerQuality({ ...s, quality: "fast", maxHeight: 360 })).toEqual({ frameGenQuality: "fast" });
  });
});
