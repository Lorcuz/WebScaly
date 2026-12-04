import { getDomain } from "tldts";
import {
  EMPTY,
  normalizePreferences,
  normalizeSettings,
  prunePairs,
  siteOrigin,
  type Configuration,
  type SiteProfile,
} from "./settings-core";
export * from "./settings-core";

export function hostPattern(
  site: Pick<SiteProfile, "origin" | "subdomains">,
): string {
  const url = new URL(siteOrigin(site.origin));
  if (
    site.subdomains &&
    !getDomain(url.hostname, { allowPrivateDomains: true })
  )
    throw Object.assign(new Error("Subdomains require a registrable website domain."), { key: "error_subdomains" });
  const prefix =
    site.subdomains &&
    !url.hostname.startsWith("[") &&
    !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
      ? "*."
      : "";
  return `${url.protocol}//${prefix}${url.hostname}/*`;
}
export function normalizeConfiguration(input: unknown): Configuration {
  if (!input || typeof input !== "object") return structuredClone(EMPTY);
  const value = input as Omit<Partial<Configuration>, "version"> & {
    version?: number;
  };
  if (value.version !== 1 && value.version !== 2)
    throw Object.assign(new Error("Unsupported configuration version."), { key: "error_config_version" });
  const migrate = (s: unknown) => ({
    ...normalizeSettings(s),
    ...(value.version === 1
      ? { controls: false, comparison: false, hud: false }
      : {}),
  });
  const sites: SiteProfile[] = [];
  for (const site of (Array.isArray(value.sites) ? value.sites : []).slice(
    0,
    200,
  )) {
    try {
      const origin = siteOrigin(site.origin);
      const profile = {
        origin,
        subdomains: site.subdomains === true,
        settings: migrate(site.settings),
      };
      hostPattern(profile);
      if (!sites.some((s) => s.origin === origin)) sites.push(profile);
    } catch {
      /* Ignore invalid imported sites. */
    }
  }
  const presets: Configuration["presets"] = [];
  for (const p of (Array.isArray(value.presets) ? value.presets : []).slice(
    0,
    30,
  )) {
    if (!p || typeof p.name !== "string" || !p.name.trim()) continue;
    const name = p.name.trim().slice(0, 50);
    if (!presets.some((q) => q.name === name))
      presets.push({ name, settings: migrate(p.settings) });
  }
  return {
    version: 2,
    defaults: migrate(value.defaults),
    sites,
    presets,
    pairs: prunePairs(value.pairs, sites),
    preferences: normalizePreferences(value.preferences),
  };
}
/** Whether an imported file carries its own Default profile (a partial file must not reset it). */
export function carriesDefaults(raw: unknown): boolean {
  const defaults = (raw as { defaults?: unknown } | null | undefined)?.defaults;
  return !!defaults && typeof defaults === "object";
}
/**
 * Adds or updates sites and presets from an import without removing anything already approved.
 * The file's Default profile is applied only when it has one, and a file can narrow but never
 * widen an approved site: Chrome has not granted the wider scope, so the site would stop working.
 */
export function mergeConfiguration(
  current: Configuration,
  incoming: Configuration,
  takeDefaults = true,
): Configuration {
  const sites = current.sites.map((s) => {
    const file = incoming.sites.find((i) => i.origin === s.origin);
    return file ? { ...file, subdomains: s.subdomains && file.subdomains } : s;
  });
  for (const site of incoming.sites)
    if (!sites.some((s) => s.origin === site.origin)) sites.push(site);
  const presets = current.presets.map(
    (p) => incoming.presets.find((i) => i.name === p.name) ?? p,
  );
  for (const preset of incoming.presets)
    if (!presets.some((p) => p.name === preset.name)) presets.push(preset);
  return normalizeConfiguration({
    ...current,
    defaults: takeDefaults ? incoming.defaults : current.defaults,
    sites,
    presets,
    // Remembered page/player pairs stay on this device; a file never adds any.
    pairs: current.pairs,
  });
}
