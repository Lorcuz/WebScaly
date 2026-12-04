import {
  carriesDefaults,
  mergeConfiguration,
  normalizeConfiguration,
  normalizePreferences,
  siteOrigin,
  tuned,
  type Algorithm,
  type Quality,
  type Configuration,
  type Settings,
  type SiteProfile,
} from "../shared/settings";
import { readConfiguration, writeConfiguration } from "../shared/storage";
import type { PlayerStatus } from "../shared/player-status";
import { keyed } from "../shared/keyed-error";
import type { Key, Params } from "../shared/i18n";
export const isExtension = !!globalThis.chrome?.runtime?.id;
export const VERSION: string = isExtension
  ? chrome.runtime.getManifest().version
  : __APP_VERSION__;
export async function request(
  type: string,
  params: Record<string, unknown> = {},
): Promise<Configuration> {
  if (isExtension) {
    const result = await chrome.runtime.sendMessage({
      type: `webscaly:${type}`,
      ...params,
    });
    if (!result?.ok)
      throw result?.errorKey
        ? keyed(result.errorKey as Key, result.error ?? "", result.errorParams as Params | undefined)
        : result?.error
          ? new Error(result.error)
          : keyed("error_reload", "Reload the extension and this page.");
    return result.value;
  }
  // Interface preview outside the extension: keep the same shapes in localStorage.
  const config = await readConfiguration();
  let next = config;
  if (type === "defaults")
    next = { ...config, defaults: params.settings as Settings };
  if (type === "presets")
    next = { ...config, presets: params.presets as Configuration["presets"] };
  if (type === "preferences")
    next = {
      ...config,
      preferences: normalizePreferences({
        ...config.preferences,
        ...(params.patch as object),
      }),
    };
  if (type === "levels") {
    const algorithm = params.algorithm as Algorithm, quality = params.quality as Quality;
    const retune = (s: Settings) => (s.algorithm === algorithm ? { ...s, ...tuned(algorithm, quality) } : s);
    next = {
      ...config,
      preferences: { ...config.preferences, levels: { ...config.preferences.levels, [algorithm]: quality } },
      defaults: retune(config.defaults),
      sites: config.sites.map((s) => ({ ...s, settings: retune(s.settings) })),
    };
  }
  if (type === "import") {
    const incoming = normalizeConfiguration(params.config);
    next =
      params.mode === "replace"
        ? { ...incoming, preferences: config.preferences }
        : mergeConfiguration(config, incoming, carriesDefaults(params.config));
  }
  if (type === "remove")
    next = {
      ...config,
      sites: config.sites.filter((s) => s.origin !== params.origin),
    };
  if (type === "site")
    next = {
      ...config,
      sites: config.sites.map((s) =>
        s.origin === params.origin
          ? {
              ...s,
              settings: params.patch
                ? { ...s.settings, ...(params.patch as Partial<Settings>) }
                : (params.settings as Settings),
            }
          : s,
      ),
    };
  await writeConfiguration(next);
  return next;
}
export async function approveSite(
  url: string,
  subdomains: boolean,
  settings: Settings,
  /** The page whose embedded player this is (two-step card): the worker remembers the pair on success. */
  pairWith?: string,
): Promise<Configuration> {
  if (!isExtension)
    throw keyed("error_preview_access", "Website access requires the installed extension. This is an interface preview.");
  // People type "example.com"; only an explicit scheme is kept as typed.
  const address = url.trim();
  const site: SiteProfile = {
    origin: siteOrigin(/^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `https://${address}`),
    subdomains,
    settings,
  };
  return request("approve", { ...site, ...(pairWith ? { pairWith } : {}) } as unknown as Record<string, unknown>);
}
export interface Tab {
  id?: number;
  url?: string;
  title?: string;
}
export async function currentTab(): Promise<Tab> {
  if (!isExtension) return {};
  try {
    const source = Number(new URLSearchParams(location.search).get("tab"));
    if (source > 0) return await chrome.tabs.get(source);
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    // The settings page itself is not a video tab.
    if (tab?.url?.startsWith(chrome.runtime.getURL(""))) return {};
    return tab ?? {};
  } catch {
    return {};
  }
}
export async function tabDiagnostics(
  tabId?: number,
): Promise<PlayerStatus | null> {
  if (!isExtension || tabId === undefined) return null;
  try {
    const result = await chrome.runtime.sendMessage({
      type: "webscaly:tab-status",
      tabId,
    });
    return result?.ok ? result.value : null;
  } catch {
    return null;
  }
}
/** Sends a per-frame action (for example "original") to every frame of a tab. */
export async function tabAction(tabId: number | undefined, action: string, value?: unknown) {
  if (!isExtension || tabId === undefined) return;
  try {
    await chrome.tabs.sendMessage(tabId, { type: "webscaly:action", action, value });
  } catch {
    /* The tab has no player script. */
  }
}
export async function shortcuts(): Promise<Record<string, string>> {
  if (!isExtension || !chrome.commands) return {};
  const commands = await chrome.commands.getAll();
  return Object.fromEntries(
    commands.filter((c) => c.name).map((c) => [c.name!, c.shortcut ?? ""]),
  );
}
export function openShortcutSettings() {
  if (isExtension)
    void chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
}
