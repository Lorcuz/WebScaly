// Settings model shared by every context. Kept free of the public-suffix list
// so the content script bundle stays small; scope helpers live in settings.ts.
export type Algorithm = "spatial" | "anime4k" | "fsrcnnx";
export type Quality = "fast" | "balanced" | "quality";
export type Scale = "auto" | "native" | "1.5" | "2";
export type SkipAbove = 0 | 720 | 1080 | 1440;
/** Frame generation: how many frames are shown per decoded video frame (1 = off). */
export type FrameMultiplier = 1 | 2 | 3 | 4;
export interface Settings {
  enabled: boolean;
  algorithm: Algorithm;
  quality: Quality;
  scale: Scale;
  maxHeight: number;
  strength: number;
  denoise: number;
  deband: number;
  /** Edge-aware cleanup of compression blocks and ringing before upscaling (0 = off). */
  deblock: number;
  vibrance: number;
  contrast: number;
  brightness: number;
  skipAbove: SkipAbove;
  adaptive: boolean;
  hud: boolean;
  comparison: boolean;
  split: number;
  controls: boolean;
  /**
   * Frame generation (added in 0.8): 2×, 3× or 4× frames per decoded frame, interpolated at working
   * resolution before the engine; 1 = off. Not a picture key: presets leave it alone.
   */
  frameGen: FrameMultiplier;
  /** Interpolation quality: motion search depth, occlusion handling and protection of static edges. */
  frameGenQuality: Quality;
  /** The small "Original → Output fps" pill on the video (off by default). */
  fpsCounter: boolean;
  /**
   * Each other engine's own quality and detail values on this profile, restored when that engine is chosen
   * again (added in 0.7; absent in older files). The engine in use keeps its values in the fields above.
   */
  engines?: EngineMemory;
}
/** Picture values that belong to one engine: switching engines keeps each engine's own. */
export const ENGINE_KEYS = ["quality", "strength", "denoise", "deband", "deblock"] as const;
export type EngineTuning = Pick<Settings, (typeof ENGINE_KEYS)[number]>;
export type EngineMemory = Partial<Record<Algorithm, EngineTuning>>;
/** Interface languages. "default" follows Chrome's own display language. */
export const LOCALES = ["en", "de", "es", "fr", "it", "ja", "ko", "pl", "pt-BR", "pt-PT", "ro", "ru", "tr", "zh-CN", "zh-TW"] as const;
export type Locale = (typeof LOCALES)[number];
/** Maps a browser language tag (en-GB, pt-BR, zh-HK, es-419…) to a supported locale; English otherwise. */
export function matchLocale(tag: string | undefined | null): Locale {
  // toLowerCase, not toLocaleLowerCase: tags are ASCII, and a Turkish runtime locale must not turn "I" into "ı".
  const parts = String(tag ?? "").replace(/_/g, "-").toLowerCase().split("-");
  const [language, ...rest] = parts;
  if (language === "zh") {
    // Traditional script: explicit Hant, or the regions that use it.
    if (rest.includes("hant") || rest.some((r) => ["tw", "hk", "mo"].includes(r))) return "zh-TW";
    return "zh-CN";
  }
  if (language === "pt") return rest.includes("br") ? "pt-BR" : "pt-PT";
  if (language === "mo") return "ro";
  const plain = LOCALES.find((l) => l === language);
  return plain ?? "en";
}
export type Language = "default" | Locale;
export const LANGUAGES: readonly Language[] = ["default", ...LOCALES];
/** Default quality level for each engine, chosen in Setup. */
export type EngineLevels = Record<Algorithm, Quality>;
export interface Preferences {
  language: Language;
  levels: EngineLevels;
  paused: boolean;
  batterySaver: boolean;
  welcomed: boolean;
  /** Offer "Lower quality" when playback genuinely falls behind; "Don't show again" turns it off. */
  slowdownPrompt: boolean;
}
export interface SiteProfile {
  origin: string;
  subdomains: boolean;
  settings: Settings;
}
export interface Preset {
  name: string;
  settings: Settings;
}
/**
 * A page and the embedded player's website, both approved from the popup's two-step card. Remembered so the
 * card can show the player's step on a later visit before the page's frames are discovered.
 */
export interface OriginPair {
  page: string;
  player: string;
}
export interface Configuration {
  version: 2;
  defaults: Settings;
  sites: SiteProfile[];
  presets: Preset[];
  /** Optional in stored and imported files (added in 0.7); normalized to a list. */
  pairs: OriginPair[];
  preferences: Preferences;
}
export const ALGORITHMS: readonly Algorithm[] = ["spatial", "anime4k", "fsrcnnx"];
export const QUALITIES: readonly Quality[] = ["fast", "balanced", "quality"];
export const SCALES: readonly Scale[] = ["auto", "native", "1.5", "2"];
export const SKIP_LEVELS: readonly SkipAbove[] = [0, 720, 1080, 1440];
export const MULTIPLIERS: readonly FrameMultiplier[] = [1, 2, 3, 4];
export const ALGORITHM_LABELS: Record<Algorithm, string> = {
  spatial: "Spatial Detail",
  anime4k: "Anime4K",
  fsrcnnx: "FSRCNNX",
};
export const QUALITY_LABELS: Record<Quality, string> = {
  fast: "Fast",
  balanced: "Balanced",
  quality: "Quality",
};
/** Detail settings that go with each engine's quality level; a higher level is sharper and cleaner. */
export interface Tuning {
  strength: number;
  denoise: number;
  deband: number;
}
// Chosen on real 360p footage at 1080p output: crisper edges without halos, flat areas cleaned before
// sharpening so noise is not amplified, and gradients debanded. Anime4K already draws hard lines, so it
// sharpens less and cleans flat colour more; FSRCNNX keeps more of the camera's own texture. FSRCNNX's network
// already overshoots hard edges, so its sharpening stays where the GPU matrix keeps ringing ≤ 30 levels with margin
// (src/lab/gpu-quality.ts; with the old contrast-adaptive sharpen Quality 0.6 measured 29.5 on the reference GPU; with
// RCAS since 2026-12-19 the Quality default 0.5 measures 24.7).
export const TUNING: Record<Algorithm, Record<Quality, Tuning>> = {
  spatial: {
    // Spatial Detail v2 (EASU + RCAS, src/core/shaders): the sharpen is stronger than the old CAS at the same
    // slider value, so the flat-area denoise is lower; it only softens low-contrast texture, which is what the
    // sharpen is there to bring out, and RCAS removes isolated noise itself. RCAS's gain is k = 6 · s^1.4
    // (present.wgsl, webgl.ts): 1.11 / 1.66 / 2.27 at these defaults. The earlier 0.5 / 0.7 / 0.9 (gains 2.3 / 3.6 /
    // 5.2) looked over-sharpened in live playback; 0.5 (2.27) was the visual sweet spot, so it is now Quality's.
    fast: { strength: 0.3, denoise: 0.08, deband: 0.1 },
    balanced: { strength: 0.4, denoise: 0.12, deband: 0.2 },
    quality: { strength: 0.5, denoise: 0.15, deband: 0.3 },
  },
  anime4k: {
    fast: { strength: 0.4, denoise: 0.2, deband: 0.2 },
    balanced: { strength: 0.55, denoise: 0.25, deband: 0.35 },
    quality: { strength: 0.75, denoise: 0.3, deband: 0.45 },
  },
  fsrcnnx: {
    // Since 2026-12-19 FSRCNNX sharpens with RCAS (present.wgsl) instead of the contrast-adaptive sharpen. 0.3 / 0.4 /
    // 0.5 give the same fine detail as the earlier 0.35 / 0.5 / 0.55 with CAS (within 3% on synthetic film at
    // 720p → 1440p) while flat and compressed areas gain about 12% less noise; RCAS never overshoots the cross's range.
    fast: { strength: 0.3, denoise: 0.1, deband: 0.1 },
    balanced: { strength: 0.4, denoise: 0.15, deband: 0.2 },
    quality: { strength: 0.5, denoise: 0.2, deband: 0.3 },
  },
};
export const LEVELS: EngineLevels = { spatial: "quality", anime4k: "quality", fsrcnnx: "quality" };
/** An engine at a quality level, with the detail settings that go with it. */
export function tuned(algorithm: Algorithm, quality: Quality): Pick<Settings, "algorithm" | "quality"> & Tuning {
  return { algorithm, quality, ...TUNING[algorithm][quality] };
}
/** The engine-specific values of the engine in use. */
export function engineTuning(s: EngineTuning): EngineTuning {
  return { quality: s.quality, strength: s.strength, denoise: s.denoise, deband: s.deband, deblock: s.deblock };
}
/** An engine's own defaults: its default level (Setup) with that level's detail settings, Deblock off. */
export function engineDefaults(algorithm: Algorithm, levels: EngineLevels = LEVELS): EngineTuning {
  return engineTuning({ ...tuned(algorithm, levels[algorithm] ?? "quality"), deblock: 0 });
}
/**
 * Choosing an engine brings back that engine's own values from the last time it was used on this profile (or
 * its defaults, see engineDefaults) and remembers the values of the engine being left. Choosing a quality level
 * applies that level's detail settings. A patch that already sets detail values (a preset, an import) is kept
 * as it is, and still remembers the engine it replaces.
 */
export function expandPicture(current: Settings, patch: Partial<Settings>, levels: EngineLevels = LEVELS): Partial<Settings> {
  const algorithm = patch.algorithm ?? current.algorithm;
  const switching = patch.algorithm !== undefined && patch.algorithm !== current.algorithm;
  // The engine being left keeps its values; the engine chosen is in use, so its memory entry is dropped.
  const engines = (): EngineMemory => {
    const memory: EngineMemory = { ...current.engines, [current.algorithm]: engineTuning(current) };
    delete memory[algorithm];
    return memory;
  };
  if (patch.strength !== undefined || patch.denoise !== undefined || patch.deband !== undefined || patch.deblock !== undefined)
    return switching ? { ...patch, engines: engines() } : patch;
  if (switching) {
    const own = current.engines?.[algorithm] ?? engineDefaults(algorithm, levels);
    return {
      ...patch,
      ...own,
      // A level chosen together with the engine (the viewer, a command) wins over the remembered one.
      ...(patch.quality !== undefined && patch.quality !== own.quality ? tuned(algorithm, patch.quality) : {}),
      engines: engines(),
    };
  }
  if (patch.quality !== undefined && patch.quality !== current.quality)
    return { ...patch, ...tuned(algorithm, patch.quality) };
  return patch;
}
/**
 * "Lower quality" after a slowdown. While frame generation is generating frames (`interpolating`), it is
 * lightened first, since it multiplies the per-frame work: interpolation quality down to Fast, then the
 * multiplier down to 2× (never off: that stays the user's choice). At 2× Quality steps to Balanced and then
 * Fast; at 3× and 4× it goes straight to Fast, because Balanced costs more GPU time than Quality there
 * (docs/PERFORMANCE.md). With Anime4K or FSRCNNX the multiplier goes
 * first: every generated frame runs the network again (2–3 ms at 720p on a mid-range card), so one frame
 * fewer per video frame saves far more than a lighter interpolation mode (0.1–0.5 ms). Then the picture, and
 * every step must make the work lighter:
 *  - Anime4K: Quality → Balanced → Fast (each level is a lighter network), then Spatial Detail.
 *  - FSRCNNX: straight to Spatial Detail. Its network is the same at every level, and its working size is
 *    capped at 720p whatever the size limit, so a lower level or a limit above 720p would save nothing.
 *  - Spatial Detail: Quality → Balanced → Fast, then the next lower size limit.
 * Null when nothing lighter is left (Spatial Detail at Fast and 360p).
 */
export function lowerQuality(s: Settings, interpolating = s.frameGen > 1): Partial<Settings> | null {
  if (interpolating && s.frameGen > 1) {
    if (s.algorithm !== "spatial" && s.frameGen > 2) return { frameGen: (s.frameGen - 1) as FrameMultiplier };
    if (s.frameGenQuality !== "fast") return { frameGenQuality: s.frameGenQuality === "quality" && s.frameGen === 2 ? "balanced" : "fast" };
    if (s.frameGen > 2) return { frameGen: (s.frameGen - 1) as FrameMultiplier };
  }
  if (s.algorithm === "fsrcnnx") return expandPicture(s, { algorithm: "spatial" });
  if (s.quality !== "fast") return expandPicture(s, { quality: s.quality === "quality" ? "balanced" : "fast" });
  if (s.algorithm === "anime4k") return expandPicture(s, { algorithm: "spatial" });
  const height = HEIGHT_STEPS.find((h) => h < s.maxHeight);
  return height ? { maxHeight: height } : null;
}
const HEIGHT_STEPS = [1440, 1080, 720, 480, 360];
/** The picture settings shipped before 0.6.0; profiles still at exactly these get the new defaults. */
export const LEGACY_PICTURE = { quality: "balanced", strength: 0.35, denoise: 0.12, deband: 0 } as const;
export function upgradePicture(settings: Settings, levels: EngineLevels = LEVELS): Settings {
  const legacy = (Object.keys(LEGACY_PICTURE) as (keyof typeof LEGACY_PICTURE)[]).every(
    (k) => settings[k] === LEGACY_PICTURE[k],
  );
  return legacy ? { ...settings, ...tuned(settings.algorithm, levels[settings.algorithm] ?? "quality") } : settings;
}
export const DEFAULTS: Settings = {
  enabled: true,
  algorithm: "spatial",
  quality: "quality",
  scale: "auto",
  maxHeight: 1080,
  ...TUNING.spatial.quality,
  // Off by default: output stays identical to earlier versions until a user or preset turns it on.
  deblock: 0,
  vibrance: 0,
  contrast: 0,
  brightness: 0,
  skipAbove: 0,
  adaptive: true,
  hud: false,
  comparison: false,
  split: 0.5,
  controls: false,
  frameGen: 1,
  frameGenQuality: "balanced",
  fpsCounter: false,
};
export const PREFERENCES: Preferences = {
  language: "default",
  levels: LEVELS,
  paused: false,
  batterySaver: false,
  welcomed: false,
  slowdownPrompt: true,
};
export const EMPTY: Configuration = {
  version: 2,
  defaults: DEFAULTS,
  sites: [],
  presets: [],
  pairs: [],
  preferences: PREFERENCES,
};
/** At most this many remembered pairs are kept (the newest). */
export const MAX_PAIRS = 100;
/**
 * Remembered page/player pairs that are still valid: both origins well-formed and different, each covered by
 * a website profile (a removed or replaced website takes its pairs with it), no duplicates, newest last.
 */
export function prunePairs(input: unknown, sites: SiteProfile[]): OriginPair[] {
  const pairs: OriginPair[] = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const pair = raw as Partial<OriginPair> | null;
    if (!pair || typeof pair.page !== "string" || typeof pair.player !== "string") continue;
    let page: string, player: string;
    try {
      page = siteOrigin(pair.page);
      player = siteOrigin(pair.player);
    } catch {
      continue;
    }
    if (page === player || !profileFor(page, { sites }) || !profileFor(player, { sites })) continue;
    const at = pairs.findIndex((p) => p.page === page && p.player === player);
    if (at >= 0) pairs.splice(at, 1);
    pairs.push({ page, player });
  }
  return pairs.slice(-MAX_PAIRS);
}
/** Adds (or refreshes) a pair; pruning against the website profiles happens on normalization. */
export function rememberPair(pairs: readonly OriginPair[], page: string, player: string): OriginPair[] {
  return [...pairs.filter((p) => !(p.page === page && p.player === player)), { page, player }];
}
/** Players remembered for a page. */
export function pairedPlayers(pairs: readonly OriginPair[] | undefined, page: string): string[] {
  return (pairs ?? []).filter((p) => p.page === page).map((p) => p.player);
}
/** Picture keys describe how video looks; presets never change player tools or activation. */
export const PICTURE_KEYS = [
  "algorithm",
  "quality",
  "scale",
  "maxHeight",
  "strength",
  "denoise",
  "deband",
  "deblock",
  "vibrance",
  "contrast",
  "brightness",
] as const satisfies readonly (keyof Settings)[];
export type Picture = Pick<Settings, (typeof PICTURE_KEYS)[number]>;
export function pictureOf(settings: Partial<Settings>): Partial<Picture> {
  const picture: Partial<Picture> = {};
  for (const key of PICTURE_KEYS)
    if (settings[key] !== undefined)
      (picture as Record<string, unknown>)[key] = settings[key];
  return picture;
}
/**
 * The settings a player may need a moment to apply: engine, level, sizes and frame generation. Two equal keys mean
 * a running player already shows the choice; sliders are not part of it (they apply at once).
 */
export const switchKey = (s: Pick<Settings, "algorithm" | "quality" | "maxHeight" | "scale" | "frameGen" | "frameGenQuality">) =>
  [s.algorithm, s.quality, s.maxHeight, s.scale, s.frameGen, s.frameGen > 1 ? s.frameGenQuality : ""].join("|");
export const BUILTIN_PRESETS: readonly {
  id: string;
  name: string;
  description: string;
  picture: Picture;
}[] = [
  {
    id: "anime",
    name: "Anime",
    description: "Keeps outlines crisp and colour areas clean, and smooths stripes in gradients. Up to 1440p.",
    picture: {
      ...tuned("anime4k", "quality"),
      deblock: 0,
      scale: "auto",
      maxHeight: 1440,
      vibrance: 0.1,
      contrast: 0,
      brightness: 0,
    },
  },
  {
    id: "live",
    name: "Live action",
    description: "Rebuilds natural texture in faces, hair and scenery, with gentle sharpening. Up to 1440p.",
    picture: {
      ...tuned("fsrcnnx", "quality"),
      deblock: 0,
      scale: "auto",
      maxHeight: 1440,
      vibrance: 0,
      contrast: 0,
      brightness: 0,
    },
  },
  {
    id: "stream",
    name: "Compressed stream",
    description: "Removes blocks, shimmer and banding first, then sharpens gently so cleaned areas stay smooth. Up to 1080p.",
    // Deblocking and denoise run before the network, so FSRCNNX learns from cleaner input; sharpening stays
    // below the Quality level so cleaned flat areas are not roughened again.
    picture: {
      algorithm: "fsrcnnx",
      quality: "balanced",
      scale: "auto",
      maxHeight: 1080,
      strength: 0.35,
      denoise: 0.35,
      deband: 0.45,
      deblock: 0.6,
      vibrance: 0,
      contrast: 0,
      brightness: 0,
    },
  },
  {
    id: "rescue",
    name: "Low-res rescue",
    description: "Stronger cleanup and sharpening for blurry, blocky video, with a slight colour lift. Up to 1080p.",
    picture: {
      algorithm: "fsrcnnx",
      quality: "quality",
      scale: "auto",
      maxHeight: 1080,
      strength: 0.55,
      denoise: 0.4,
      deband: 0.4,
      deblock: 0.35,
      vibrance: 0.05,
      contrast: 0.05,
      brightness: 0,
    },
  },
  {
    id: "battery",
    name: "Battery friendly",
    description: "Light sharpening without a neural network, limited to 1080p, to save power.",
    picture: {
      ...tuned("spatial", "fast"),
      deblock: 0,
      scale: "auto",
      maxHeight: 1080,
      vibrance: 0,
      contrast: 0,
      brightness: 0,
    },
  },
];
const choices = <T extends string | number>(
  x: unknown,
  valid: readonly T[],
  fallback: T,
): T => (valid.includes(x as T) ? (x as T) : fallback);
const bounded = (x: unknown, min: number, max: number, fallback: number) =>
  typeof x === "number" && Number.isFinite(x)
    ? Math.max(min, Math.min(max, x))
    : fallback;
const flag = (x: unknown, fallback: boolean) =>
  typeof x === "boolean" ? x : fallback;
/** Remembered values of the engines not in use; invalid entries are dropped, values are kept in range. */
function normalizeEngines(input: unknown, active: Algorithm): EngineMemory | undefined {
  if (!input || typeof input !== "object") return undefined;
  const memory: EngineMemory = {};
  for (const algorithm of ALGORITHMS) {
    const e = (input as Record<string, unknown>)[algorithm] as Partial<EngineTuning> | null | undefined;
    if (algorithm === active || !e || typeof e !== "object") continue;
    const quality = choices(e.quality, QUALITIES, LEVELS[algorithm]),
      level = TUNING[algorithm][quality];
    memory[algorithm] = {
      quality,
      strength: bounded(e.strength, 0, 1, level.strength),
      denoise: bounded(e.denoise, 0, 1, level.denoise),
      deband: bounded(e.deband, 0, 1, level.deband),
      deblock: bounded(e.deblock, 0, 1, 0),
    };
  }
  return Object.keys(memory).length ? memory : undefined;
}
export function normalizeSettings(input: unknown): Settings {
  const s =
    input && typeof input === "object" ? (input as Partial<Settings>) : {};
  const algorithm = choices(s.algorithm, ALGORITHMS, DEFAULTS.algorithm),
    engines = normalizeEngines(s.engines, algorithm);
  return {
    enabled: flag(s.enabled, DEFAULTS.enabled),
    algorithm,
    quality: choices(s.quality, QUALITIES, DEFAULTS.quality),
    scale: choices(s.scale, SCALES, DEFAULTS.scale),
    maxHeight: Math.round(bounded(s.maxHeight, 240, 2160, DEFAULTS.maxHeight)),
    strength: bounded(s.strength, 0, 1, DEFAULTS.strength),
    denoise: bounded(s.denoise, 0, 1, DEFAULTS.denoise),
    deband: bounded(s.deband, 0, 1, DEFAULTS.deband),
    deblock: bounded(s.deblock, 0, 1, DEFAULTS.deblock),
    vibrance: bounded(s.vibrance, -1, 1, DEFAULTS.vibrance),
    contrast: bounded(s.contrast, -1, 1, DEFAULTS.contrast),
    brightness: bounded(s.brightness, -1, 1, DEFAULTS.brightness),
    skipAbove: choices(s.skipAbove, SKIP_LEVELS, DEFAULTS.skipAbove),
    adaptive: flag(s.adaptive, DEFAULTS.adaptive),
    hud: flag(s.hud, false),
    comparison: flag(s.comparison, false),
    split: bounded(s.split, 0, 1, 0.5),
    controls: flag(s.controls, false),
    // Added in 0.8: older files load with frame generation off and the counter hidden.
    frameGen: choices(s.frameGen, MULTIPLIERS, DEFAULTS.frameGen),
    frameGenQuality: choices(s.frameGenQuality, QUALITIES, DEFAULTS.frameGenQuality),
    fpsCounter: flag(s.fpsCounter, false),
    // Only written when there is something to remember, so older files and exports stay unchanged.
    ...(engines ? { engines } : {}),
  };
}
export function normalizePreferences(input: unknown): Preferences {
  const p =
    input && typeof input === "object" ? (input as Partial<Preferences>) : {};
  const levels = (p.levels && typeof p.levels === "object" ? p.levels : {}) as Partial<EngineLevels>;
  return {
    language: choices(p.language, LANGUAGES, "default"),
    levels: {
      spatial: choices(levels.spatial, QUALITIES, LEVELS.spatial),
      anime4k: choices(levels.anime4k, QUALITIES, LEVELS.anime4k),
      fsrcnnx: choices(levels.fsrcnnx, QUALITIES, LEVELS.fsrcnnx),
    },
    paused: flag(p.paused, false),
    batterySaver: flag(p.batterySaver, false),
    welcomed: flag(p.welcomed, false),
    slowdownPrompt: flag(p.slowdownPrompt, true),
  };
}
export function siteOrigin(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw Object.assign(new Error("Enter a website address such as https://www.example.com."), { key: "error_site_address" });
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    // Chrome percent-encodes "*" in a host to "%2A", so a wildcard has to be
    // caught as an escape too. A real host name never contains either.
    /[*%]/.test(url.hostname)
  )
    throw Object.assign(new Error("Use a specific HTTP or HTTPS website."), { key: "error_site_specific" });
  return `${url.protocol}//${url.hostname}`;
}
export function matchesSite(urlString: string, site: SiteProfile): boolean {
  try {
    const url = new URL(urlString),
      approved = new URL(site.origin);
    return (
      url.protocol === approved.protocol &&
      (url.hostname === approved.hostname ||
        (site.subdomains && url.hostname.endsWith(`.${approved.hostname}`)))
    );
  } catch {
    return false;
  }
}
export function profileFor(
  url: string,
  config: Pick<Configuration, "sites">,
): SiteProfile | undefined {
  return (
    config.sites.find((s) => !s.subdomains && matchesSite(url, s)) ??
    config.sites.find((s) => matchesSite(url, s))
  );
}
export function hostLabel(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return origin;
  }
}
/**
 * The host for display. https://host and http://host are separate profiles; when
 * both exist the label says which one, so two rows are never called the same.
 */
export function siteLabel(
  origin: string,
  sites: readonly { origin: string }[],
): string {
  const host = hostLabel(origin);
  return sites.some((s) => s.origin !== origin && hostLabel(s.origin) === host)
    ? `${host} (${origin.startsWith("http://") ? "HTTP" : "HTTPS"})`
    : host;
}
