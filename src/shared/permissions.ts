import { matchesSite, type OriginPair, type SiteProfile } from "./settings";
export interface ApprovalIntent {
  id: string;
  origin: string;
  subdomains: boolean;
  settings: SiteProfile["settings"];
  created: number;
  cancelled?: boolean;
  /** Page origin from the two-step card: the page/player pair is remembered when this approval succeeds. */
  pairWith?: string;
}
export interface ApprovalRequest {
  type: "webscaly:approve";
  origin: string;
  subdomains: boolean;
  settings: SiteProfile["settings"];
  /** The page whose embedded player this approval is for (two-step card): the pair is remembered on success. */
  pairWith?: string;
}
/**
 * Pairs that survive a revocation of `revoked` host patterns: a pair goes when either of its origins is
 * covered by a revoked pattern. Without a list (Chrome did not say what was revoked) none can be matched; the
 * popup checks live access before it shows a remembered pair anyway.
 */
export function withoutRevoked(pairs: readonly OriginPair[], revoked: readonly string[] | undefined): OriginPair[] {
  if (!revoked?.length) return [...pairs];
  return pairs.filter((p) => !revoked.some((r) => permissionCovers(r, p.page + "/") || permissionCovers(r, p.player + "/")));
}
export function permissionCovers(pattern: string, url: string): boolean {
  try {
    const match = /^(\*|https?|file):\/\/(\*\.)?([^/]+)\//.exec(pattern);
    if (!match) return false;
    const u = new URL(url);
    return (
      (match[1] === "*" || u.protocol === match[1] + ":") &&
      (match[3] === "*" ||
        u.hostname === match[3] ||
        (!!match[2] && u.hostname.endsWith("." + match[3])))
    );
  } catch {
    return false;
  }
}
/**
 * Whether a "webscaly:invalidate" message applies to a frame of `origin`. Unscoped messages (and any message
 * that cannot be read) apply everywhere, so a frame fails closed. A scoped one applies when the frame's tab
 * lost access to its top-level page (`all`) or when a revoked scope covers the frame's own origin.
 */
export function invalidates(message: { scopes?: unknown; all?: unknown }, origin: string): boolean {
  if (message.all === true || !Array.isArray(message.scopes)) return true;
  return message.scopes.some((p) => typeof p !== "string" || revokes(p, origin));
}
/**
 * Whether revoking `pattern` affects `url`. Unlike permissionCovers, a pattern it cannot interpret
 * (`<all_urls>`, a port, `file:`) counts as covering everything: this decides what to stop, so it fails closed.
 */
export function revokes(pattern: string, url: string): boolean {
  return !/^(\*|https?):\/\/(\*\.)?[^/:]+\//.test(pattern) || permissionCovers(pattern, url);
}
/** Access to every website, granted once from Setup when the user chooses it (optional host permissions). */
export const ALL_SITES = ["http://*/*", "https://*/*"];
/** A grant that covers whole schemes rather than a website; never removed on behalf of one website. */
export function isBroad(pattern: string): boolean {
  return pattern === "<all_urls>" || /^(\*|https?):\/\/\*\/\*$/.test(pattern);
}
/** The part of chrome.permissions that switching back to per-website approval uses (injectable for tests). */
export type GrantApi = Pick<typeof chrome.permissions, "getAll" | "remove" | "contains">;
export interface Revocation {
  /** Scheme-wide patterns Chrome reported as removed. */
  removed: string[];
  /** Scheme-wide patterns Chrome still grants afterwards. */
  remaining: string[];
  /**
   * Chrome still lets WebScaly read every website (or every website of one scheme), for example because Site
   * access is set to "On all sites" on chrome://extensions, which the extension itself cannot undo.
   */
  stillAll: boolean;
}
const broadHeld = async (api: GrantApi) => ((await api.getAll()).origins ?? []).filter(isBroad);
/** Chrome's own name for "every website": a grant Chrome may report in this form is removed by it as well. */
export const ALL_URLS = "<all_urls>";
/**
 * "Ask for each website": removes every scheme-wide grant (`http://*\/*`, `https://*\/*`, `*://*\/*`,
 * `<all_urls>`) so Chrome prompts for each website again. Per-website grants, including subdomain approvals
 * such as `https://*.example.com/*`, are kept. One batch is tried first; if Chrome refuses it (a pattern it
 * cannot remove makes the whole call fail), each pattern is removed on its own. `<all_urls>` is then removed
 * in a call of its own whether or not Chrome listed it: it is not among the manifest's optional host
 * permissions, so Chrome may refuse it, and a refusal must not undo the batch. Chrome's answer is read back
 * with `getAll` and `contains` (both the two schemes and `<all_urls>`), because a grant made from Chrome's own
 * Site access menu can outlive the removal.
 */
export async function revokeAllSites(api: GrantApi = chrome.permissions): Promise<Revocation> {
  const held = await broadHeld(api).catch((): string[] => []);
  const wanted = [...new Set([...ALL_SITES, ...held.filter((p) => p !== ALL_URLS)])];
  const removed: string[] = [];
  try {
    if (await api.remove({ origins: wanted })) removed.push(...wanted);
  } catch {
    for (const origin of wanted)
      try {
        if (await api.remove({ origins: [origin] })) removed.push(origin);
      } catch {
        /* Chrome keeps this one; the read-back below reports it. */
      }
  }
  try {
    if (await api.remove({ origins: [ALL_URLS] })) removed.push(ALL_URLS);
  } catch {
    /* Not a grant this extension can hold or remove; the read-back below reports anything left. */
  }
  const remaining: string[] = await broadHeld(api).catch((): string[] => []);
  const all = await api.contains({ origins: ALL_SITES }).catch(() => false);
  const allUrls = await api.contains({ origins: [ALL_URLS] }).catch(() => false);
  return {
    removed: removed.filter((p) => !remaining.includes(p) && (p !== ALL_URLS || held.includes(ALL_URLS))),
    remaining,
    stillAll: all || allUrls || remaining.length > 0,
  };
}
/**
 * Whether Chrome still grants a scheme-wide pattern (the state after "Ask for each website" when Chrome keeps
 * all-sites access, for example from Site access on chrome://extensions). Read again on every
 * `permissions.onAdded` / `onRemoved`, so the page follows changes made in Chrome's own menus.
 */
export async function holdsBroadGrant(api: Pick<GrantApi, "getAll"> = chrome.permissions): Promise<boolean> {
  return broadHeld(api as GrantApi).then((p) => p.length > 0, () => false);
}
/** Chrome's own page for WebScaly, where Site access can be changed (extensions may open it with tabs.create). */
export const extensionPage = (id: string) => `chrome://extensions/?id=${id}`;
export function coveringProfiles(origin: string, sites: SiteProfile[]) {
  return sites.filter((site) => matchesSite(origin, site));
}
