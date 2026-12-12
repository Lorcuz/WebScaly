import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  DEFAULTS,
  EMPTY,
  normalizeConfiguration,
} from "../../src/shared/settings";
import { ALL_SITES, ALL_URLS, extensionPage, holdsBroadGrant, invalidates, isBroad, permissionCovers, revokeAllSites, withoutRevoked, type GrantApi } from "../../src/shared/permissions";
import { MAX_PAIRS, pairedPlayers, prunePairs, rememberPair } from "../../src/shared/settings";
import { LEGACY_PICTURE, tuned } from "../../src/shared/settings";
let listener: any,
  local: Record<string, any>,
  session: Record<string, any>,
  scopes: Set<string>,
  allow: (v: boolean) => void,
  gesture: boolean,
  requestGesture: boolean,
  requests: number,
  messages: { tabId: number; message: any; options?: any }[],
  frameWrites: number,
  removals: string[][],
  status: any;
const event = () => ({ addListener: vi.fn(), removeListener: vi.fn() });
async function setup(pending: Record<string, unknown> = {}) {
  vi.resetModules();
  local = { webscalyConfig: structuredClone(EMPTY) };
  session = { webscalyApprovalIntents: pending };
  scopes = new Set();
  gesture = false;
  requestGesture = false;
  requests = 0;
  messages = [];
  frameWrites = 0;
  removals = [];
  status = {};
  const area = (state: Record<string, any>) => ({
    get: async (key: string) => ({ [key]: structuredClone(state[key]) }),
    set: async (v: object) => {
      if ("webscalyFrames" in v) frameWrites++;
      Object.assign(state, structuredClone(v));
    },
  });
  (globalThis as any).chrome = {
    runtime: {
      id: "test",
      getURL: (p: string) => "chrome-extension://test/" + p,
      onMessage: {
        addListener: (fn: any) => {
          listener = fn;
        },
      },
      onInstalled: event(),
      onStartup: event(),
    },
    storage: { local: area(local), session: area(session), onChanged: event() },
    permissions: {
      request: () => {
        requests++;
        requestGesture = gesture;
        return new Promise<boolean>((resolve) => {
          allow = (value) => {
            if (value) scopes.add("https://example.com/*");
            resolve(value);
          };
        });
      },
      // Like Chrome: a scheme-wide grant ("https://*/*") also covers every website of that scheme.
      contains: async ({ origins }: any) =>
        origins.every((o: string) => scopes.has(o) || scopes.has(o.startsWith("http://") ? "http://*/*" : "https://*/*")),
      getAll: async () => ({ origins: [...scopes] }),
      remove: async ({ origins }: any) => {
        removals.push([...origins]);
        origins.forEach((o: string) => scopes.delete(o));
        return true;
      },
      onAdded: event(),
      onRemoved: event(),
    },
    tabs: {
      query: async () => [],
      get: async () => ({ url: "https://parent.test" }),
      sendMessage: async (tabId: number, message: any, options?: any) => {
        messages.push({ tabId, message, options });
        return message.type === "webscaly:status" ? status : {};
      },
      onRemoved: event(),
      onUpdated: event(),
      create: vi.fn(async () => ({})),
    },
    action: {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
    },
    commands: { onCommand: event() },
    scripting: {
      getRegisteredContentScripts: async () => [],
      unregisterContentScripts: async () => {},
      registerContentScripts: vi.fn(async () => {}),
      executeScript: async () => [],
    },
  };
  await import("../../src/extension/background");
  await send({ type: "webscaly:read" });
}
function send(
  message: object,
  sender: any = { id: "test", url: "chrome-extension://test/popup.html" },
) {
  return new Promise<any>((resolve) => listener(message, sender, resolve));
}
beforeEach(() => setup());
it("starts the worker permission request in the gesture turn and completes without a popup", async () => {
  gesture = true;
  const result = send({
    type: "webscaly:approve",
    origin: "https://example.com",
    settings: DEFAULTS,
  });
  gesture = false;
  expect(requestGesture).toBe(true);
  allow(true);
  expect((await result).ok).toBe(true);
  expect(local.webscalyConfig.sites).toHaveLength(1);
  expect(session.webscalyApprovalIntents).toEqual({});
});
it("denial adds no website and concurrent duplicates request only once", async () => {
  gesture = true;
  const a = send({ type: "webscaly:approve", origin: "https://example.com" }),
    b = send({ type: "webscaly:approve", origin: "https://example.com" });
  gesture = false;
  expect(requests).toBe(1);
  allow(false);
  expect((await a).ok).toBe(false);
  expect((await b).ok).toBe(false);
  expect(local.webscalyConfig.sites).toEqual([]);
});
it("recovers a granted pending approval after a new worker instance", async () => {
  const intent = {
    id: "pending",
    origin: "https://example.com",
    subdomains: false,
    settings: DEFAULTS,
    created: Date.now(),
  };
  session.webscalyApprovalIntents = { pending: intent };
  scopes.add("https://example.com/*");
  // Recovery is also invoked on installation/startup/permission events; reimport models worker restart.
  vi.resetModules();
  await import("../../src/extension/background");
  await send({ type: "webscaly:read" });
  expect(local.webscalyConfig.sites.map((s: any) => s.origin)).toEqual([
    "https://example.com",
  ]);
  expect(session.webscalyApprovalIntents).toEqual({});
});
it("ungranted recovered intents never authorize a site", async () => {
  session.webscalyApprovalIntents = {
    pending: {
      id: "pending",
      origin: "https://example.com",
      subdomains: false,
      settings: DEFAULTS,
      created: Date.now(),
    },
  };
  vi.resetModules();
  await import("../../src/extension/background");
  await send({ type: "webscaly:read" });
  expect(local.webscalyConfig.sites).toEqual([]);
});
it("retains an unresolved prompt across restarts and finishes after its late grant", async () => {
  session.webscalyApprovalIntents = {
    pending: {
      id: "pending",
      origin: "https://example.com",
      subdomains: false,
      settings: DEFAULTS,
      created: Date.now(),
    },
  };
  vi.resetModules();
  await import("../../src/extension/background");
  await send({ type: "webscaly:read" });
  expect(local.webscalyConfig.sites).toEqual([]);
  expect(session.webscalyApprovalIntents.pending).toBeDefined();
  scopes.add("https://example.com/*");
  vi.resetModules();
  await import("../../src/extension/background");
  await send({ type: "webscaly:read" });
  expect(local.webscalyConfig.sites).toHaveLength(1);
  expect(session.webscalyApprovalIntents).toEqual({});
});
it("keeps cancellation across restarts so a late Allow is revoked", async () => {
  session.webscalyApprovalIntents = {
    pending: {
      id: "pending",
      origin: "https://example.com",
      subdomains: false,
      settings: DEFAULTS,
      created: Date.now(),
      cancelled: true,
    },
  };
  vi.resetModules();
  await import("../../src/extension/background");
  await send({ type: "webscaly:read" });
  expect(session.webscalyApprovalIntents.pending).toBeDefined();
  scopes.add("https://example.com/*");
  vi.resetModules();
  await import("../../src/extension/background");
  await send({ type: "webscaly:read" });
  expect(local.webscalyConfig.sites).toEqual([]);
  expect(scopes.size).toBe(0);
  expect(session.webscalyApprovalIntents).toEqual({});
});
it("removal wins over a pending approval callback", async () => {
  const approval = send({
    type: "webscaly:approve",
    origin: "https://example.com",
  });
  await send({ type: "webscaly:remove", origin: "https://example.com" });
  allow(true);
  await approval;
  expect(local.webscalyConfig.sites).toEqual([]);
  expect(scopes.size).toBe(0);
  expect(session.webscalyApprovalIntents).toEqual({});
});
it("requires both the parent and the embedded origin to remain approved", async () => {
  local.webscalyConfig = {
    ...EMPTY,
    sites: [
      { origin: "https://parent.test", subdomains: false, settings: DEFAULTS },
      { origin: "https://player.test", subdomains: false, settings: DEFAULTS },
    ],
  };
  scopes.add("https://parent.test/*");
  scopes.add("https://player.test/*");
  const sender = {
    id: "test",
    url: "https://player.test/video",
    tab: { id: 4 },
    frameId: 2,
  };
  expect(
    (await send({ type: "webscaly:authorized" }, sender)).value.origin,
  ).toBe("https://player.test");
  await send({ type: "webscaly:remove", origin: "https://parent.test" });
  expect((await send({ type: "webscaly:authorized" }, sender)).value).toBe(
    null,
  );
  expect(scopes.has("https://player.test/*")).toBe(true);
});
it("removes overlapping exact and subdomain approvals and prevents UI frames from approving", async () => {
  local.webscalyConfig = {
    ...EMPTY,
    sites: [
      { origin: "https://example.com", subdomains: true, settings: DEFAULTS },
      {
        origin: "https://a.example.com",
        subdomains: false,
        settings: DEFAULTS,
      },
    ],
  };
  scopes.add("https://*.example.com/*");
  scopes.add("https://a.example.com/*");
  await send({ type: "webscaly:remove", origin: "https://a.example.com" });
  expect(local.webscalyConfig.sites).toEqual([]);
  expect(scopes.size).toBe(0);
  expect(
    (
      await send(
        { type: "webscaly:approve", origin: "https://example.com" },
        { id: "test", url: "chrome-extension://test/ui-frame.html" },
      )
    ).ok,
  ).toBe(false);
  expect(requests).toBe(0);
});
it("migrates version one only once, keeps enhancements and strips retired fields", () => {
  const old = {
    ...DEFAULTS,
    controls: true,
    hud: true,
    comparison: true,
    algorithm: "anime4k",
    strength: 0.8,
    targetFps: 120,
    interpolation: "2x",
  };
  const c = normalizeConfiguration({
    version: 1,
    defaults: old,
    sites: [{ origin: "https://example.com", settings: old }],
    presets: [{ name: "Old", settings: old }],
  });
  for (const s of [c.defaults, c.sites[0].settings, c.presets[0].settings]) {
    expect(s.algorithm).toBe("anime4k");
    expect(s.strength).toBe(0.8);
    expect(s.controls || s.hud || s.comparison).toBe(false);
    expect(s).not.toHaveProperty("interpolation");
    expect(s).not.toHaveProperty("targetFps");
  }
  c.defaults.controls = true;
  expect(normalizeConfiguration(c).defaults.controls).toBe(true);
  expect(c.version).toBe(2);
});
it("scope matching does not revoke unrelated hosts or HTTPS grants for HTTP", () => {
  expect(
    permissionCovers("https://*.example.com/*", "https://a.example.com"),
  ).toBe(true);
  expect(
    permissionCovers("https://*.example.com/*", "https://badexample.com"),
  ).toBe(false);
  expect(permissionCovers("https://example.com/*", "http://example.com")).toBe(
    false,
  );
});
it("authorizes inherited-origin frames while rejecting opaque sandbox origins", async () => {
  local.webscalyConfig = {
    ...EMPTY,
    sites: [
      { origin: "https://parent.test", subdomains: false, settings: DEFAULTS },
    ],
  };
  scopes.add("https://parent.test/*");
  const sender = {
    id: "test",
    url: "about:blank",
    origin: "https://parent.test",
    tab: { id: 4 },
    frameId: 2,
  };
  expect(
    (await send({ type: "webscaly:authorized" }, sender)).value.origin,
  ).toBe("https://parent.test");
  expect(
    (await send({ type: "webscaly:authorized" }, { ...sender, origin: "null" }))
      .value,
  ).toBe(null);
});

/** Whether a message the worker sent would stop a frame of `origin` (same rule as the content script). */
const stopsFrame = (message: any, origin: string) =>
  message?.type === "webscaly:invalidate" && invalidates(message, origin);
const content = (origin = "https://example.com", tab = 4, frameId = 0) => ({
  id: "test",
  url: origin + "/watch",
  tab: { id: tab },
  frameId,
});
function approved(...origins: string[]) {
  local.webscalyConfig = {
    ...EMPTY,
    sites: origins.map((origin) => ({ origin, subdomains: false, settings: DEFAULTS })),
  };
  for (const origin of origins) scopes.add(origin + "/*");
}
it("settings-only edits neither re-register scripts nor broadcast to every tab", async () => {
  approved("https://example.com");
  const chrome = (globalThis as any).chrome;
  chrome.tabs.query = async () => [{ id: 1, url: "https://example.com/" }];
  await send({ type: "webscaly:defaults", settings: DEFAULTS });
  const registrations = chrome.scripting.registerContentScripts.mock.calls.length;
  messages = [];
  for (const strength of [0.2, 0.3, 0.4])
    await send({ type: "webscaly:site", origin: "https://example.com", patch: { strength } });
  expect(local.webscalyConfig.sites[0].settings.strength).toBe(0.4);
  expect(messages).toEqual([]);
  expect(chrome.scripting.registerContentScripts.mock.calls.length).toBe(registrations);
  await send({ type: "webscaly:remove", origin: "https://example.com" });
  expect(messages.map((m) => m.message.type)).toContain("webscaly:invalidate");
});
it("authorization reports preferences and writes the frame registry only when it changes", async () => {
  approved("https://example.com");
  local.webscalyConfig.preferences = { paused: true, batterySaver: false, welcomed: true };
  (globalThis as any).chrome.tabs.get = async () => ({ url: "https://example.com/watch" });
  const first = await send({ type: "webscaly:authorized" }, content());
  expect(first.value.preferences.paused).toBe(true);
  await send({ type: "webscaly:authorized" }, content());
  await send({ type: "webscaly:authorized" }, content());
  expect(frameWrites).toBe(1);
});
it("imports merge by default and only a replace revokes missing sites", async () => {
  approved("https://keep.test");
  const file = {
    ...EMPTY,
    sites: [{ origin: "https://new.test", subdomains: false, settings: DEFAULTS }],
  };
  await send({ type: "webscaly:import", config: file });
  expect(local.webscalyConfig.sites.map((s: any) => s.origin)).toEqual([
    "https://keep.test",
    "https://new.test",
  ]);
  expect(scopes.has("https://keep.test/*")).toBe(true);
  await send({ type: "webscaly:import", config: file, mode: "replace" });
  expect(local.webscalyConfig.sites.map((s: any) => s.origin)).toEqual(["https://new.test"]);
  expect(scopes.has("https://keep.test/*")).toBe(false);
});
it("a merge import keeps the current Default profile when the file carries none", async () => {
  approved("https://keep.test");
  local.webscalyConfig.defaults = { ...DEFAULTS, strength: 0.77 };
  await send({
    type: "webscaly:import",
    config: { version: 2, sites: [{ origin: "https://new.test", subdomains: false, settings: DEFAULTS }] },
  });
  expect(local.webscalyConfig.defaults.strength).toBe(0.77);
  await send({
    type: "webscaly:import",
    config: { version: 2, defaults: { ...DEFAULTS, strength: 0.5 }, sites: [] },
  });
  expect(local.webscalyConfig.defaults.strength).toBe(0.5);
});
it("a merge import cannot widen an approved website to a scope Chrome has not granted", async () => {
  approved("https://keep.test");
  await send({
    type: "webscaly:import",
    config: { ...EMPTY, sites: [{ origin: "https://keep.test", subdomains: true, settings: { ...DEFAULTS, strength: 0.9 } }] },
  });
  const site = local.webscalyConfig.sites.find((s: any) => s.origin === "https://keep.test");
  expect(site.settings.strength).toBe(0.9);
  expect(site.subdomains).toBe(false);
  expect(scopes.has("https://keep.test/*")).toBe(true);
});
it("keyboard commands change only the profile rendering in the active tab", async () => {
  approved("https://example.com", "https://other.test");
  const chrome = (globalThis as any).chrome;
  chrome.tabs.get = async () => ({ id: 7, url: "https://example.com/watch" });
  status = {
    origin: "https://example.com",
    videos: 1,
    renderers: [{ state: "active" }],
    embeds: [],
  };
  let result = await send({ type: "webscaly:command", command: "toggle-enhancement", tabId: 7 });
  expect(result.ok).toBe(true);
  expect(local.webscalyConfig.sites[0].settings.enabled).toBe(false);
  expect(local.webscalyConfig.sites[1].settings.enabled).toBe(true);
  await send({ type: "webscaly:command", command: "cycle-engine", tabId: 7 });
  expect(local.webscalyConfig.sites[0].settings.algorithm).toBe("anime4k");
  expect(local.webscalyConfig.sites[0].settings.enabled).toBe(true);
  await send({ type: "webscaly:command", command: "toggle-pause", tabId: 7 });
  expect(local.webscalyConfig.preferences.paused).toBe(true);
  result = await send({ type: "webscaly:command", command: "format-disk", tabId: 7 });
  expect(result.ok).toBe(false);
  expect(
    (await send({ type: "webscaly:command", command: "toggle-pause", tabId: 7 }, content())).ok,
  ).toBe(false);
});
it("combines frame reports into one per-tab toolbar badge", async () => {
  const chrome = (globalThis as any).chrome;
  await send({ type: "webscaly:report", state: "active" }, content("https://example.com", 3, 2));
  await new Promise((r) => setTimeout(r, 0));
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 3, text: "ON" });
  await send({ type: "webscaly:report", state: "unavailable" }, content("https://example.com", 3, 0));
  await new Promise((r) => setTimeout(r, 0));
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 3, text: "ON" });
  await send({ type: "webscaly:report", state: "idle" }, content("https://example.com", 3, 2));
  await new Promise((r) => setTimeout(r, 0));
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 3, text: "!" });
  await send({ type: "webscaly:report", state: "bogus" }, content("https://example.com", 3, 0));
  await send({ type: "webscaly:report", state: "active" });
  expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(3);
});
it("marks an engine suggestion as ON*, which a pause or an error still replaces", async () => {
  const chrome = (globalThis as any).chrome;
  const report = async (state: string, frame = 0) => {
    await send({ type: "webscaly:report", state }, content("https://example.com", 4, frame));
    await new Promise((r) => setTimeout(r, 0));
  };
  await report("suggest");
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 4, text: "ON*" });
  // Its own colour, far from the mint of plain ON.
  expect(chrome.action.setBadgeBackgroundColor).toHaveBeenLastCalledWith({ tabId: 4, color: "#c4a5ff" });
  // Another frame enhancing without a suggestion still shows the suggestion mark.
  await report("active", 1);
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 4, text: "ON*" });
  // Switching engines (or the ×) clears it: the frame reports plain ON again.
  await report("active");
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 4, text: "ON" });
  expect(chrome.action.setBadgeBackgroundColor).toHaveBeenLastCalledWith({ tabId: 4, color: "#79dfbd" });
  await report("idle", 1);
  await report("paused");
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 4, text: "II" });
  await report("unavailable");
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 4, text: "!" });
});
it("stores preference patches from settings pages only", async () => {
  await send({ type: "webscaly:preferences", patch: { batterySaver: true, extra: 1 } });
  expect(local.webscalyConfig.preferences).toEqual({ language: "default", levels: { spatial: "quality", anime4k: "quality", fsrcnnx: "quality" }, paused: false, batterySaver: true, welcomed: false, slowdownPrompt: true });
  expect(
    (await send({ type: "webscaly:preferences", patch: { paused: true } }, content())).ok,
  ).toBe(false);
});
it("a replace import of the same websites switches approved tabs back on after invalidating them", async () => {
  approved("https://example.com");
  const chrome = (globalThis as any).chrome;
  chrome.tabs.query = async () => [{ id: 1, url: "https://example.com/" }];
  await send({ type: "webscaly:defaults", settings: DEFAULTS });
  messages = [];
  await send({
    type: "webscaly:import",
    config: { ...EMPTY, sites: [{ origin: "https://example.com", subdomains: false, settings: DEFAULTS }] },
    mode: "replace",
  });
  const tab = messages.filter((m) => m.tabId === 1),
    stops = tab.filter((m) => stopsFrame(m.message, "https://example.com"));
  // 0.5.1 (W2): the website is kept, so its tab is never stopped; if it were, a refresh must follow.
  expect(stops).toEqual([]);
  const types = tab.map((m) => m.message.type);
  if (types.includes("webscaly:invalidate"))
    expect(types.lastIndexOf("webscaly:refresh")).toBeGreaterThan(types.indexOf("webscaly:invalidate"));
  expect(scopes.has("https://example.com/*")).toBe(true);
});
it("removing a website that is already gone still leaves other approved tabs enhancing", async () => {
  approved("https://example.com");
  const chrome = (globalThis as any).chrome;
  chrome.tabs.query = async () => [{ id: 1, url: "https://example.com/" }];
  await send({ type: "webscaly:defaults", settings: DEFAULTS });
  messages = [];
  await send({ type: "webscaly:remove", origin: "https://gone.test" });
  const tab = messages.filter((m) => m.tabId === 1);
  // 0.5.1 (W2): nothing covering example.com was removed, so its tab is never stopped.
  expect(tab.filter((m) => stopsFrame(m.message, "https://example.com"))).toEqual([]);
  const types = tab.map((m) => m.message.type);
  if (types.includes("webscaly:invalidate"))
    expect(types.lastIndexOf("webscaly:refresh")).toBeGreaterThan(types.indexOf("webscaly:invalidate"));
});
it("a restarted worker does not re-broadcast when approvals are unchanged", async () => {
  approved("https://example.com");
  const chrome = (globalThis as any).chrome;
  chrome.tabs.query = async () => [{ id: 1, url: "https://example.com/" }];
  await send({ type: "webscaly:defaults", settings: DEFAULTS });
  expect(session.webscalyReconciled).toBeTruthy();
  // Simulate the MV3 worker being stopped and started again: module state is lost, session storage is kept.
  messages = [];
  vi.resetModules();
  await import("../../src/extension/background");
  await send({ type: "webscaly:read" });
  await new Promise((r) => setTimeout(r, 0));
  expect(messages.filter((m) => m.message.type === "webscaly:refresh")).toEqual([]);
});
it("a replace import that widens a kept website's scope keeps the grant it already has", async () => {
  approved("https://example.com");
  await send({
    type: "webscaly:import",
    config: { ...EMPTY, sites: [{ origin: "https://example.com", subdomains: true, settings: DEFAULTS }] },
    mode: "replace",
  });
  expect(scopes.has("https://example.com/*")).toBe(true);
  const site = local.webscalyConfig.sites.find((s: any) => s.origin === "https://example.com");
  expect(site.subdomains).toBe(false);
});

// ---- 0.5.1 hardening: W2 (scoped invalidation), W7 (frame registry races), C10 (badge across restarts)
it("removing one website stops only its own tabs and frames, once, and leaves other websites enhancing", async () => {
  approved("https://example.com", "https://other.test", "https://player.test");
  const chrome = (globalThis as any).chrome;
  chrome.tabs.query = async () => [
    { id: 1, url: "https://example.com/watch" },
    { id: 2, url: "https://other.test/" },
    { id: 3, url: "https://other.test/embeds" },
  ];
  await send({ type: "webscaly:defaults", settings: DEFAULTS });
  messages = [];
  await send({ type: "webscaly:remove", origin: "https://example.com" });
  // Grant revocation by the worker itself also reaches onRemoved, which Chrome reports with the patterns.
  for (const [fn] of chrome.permissions.onRemoved.addListener.mock.calls) fn({ origins: ["https://example.com/*"] });
  await send({ type: "webscaly:ping" });
  await new Promise((r) => setTimeout(r, 0));
  const stops = (tabId: number, origin: string) =>
    messages.filter((m) => m.tabId === tabId && stopsFrame(m.message, origin)).length;
  expect(stops(1, "https://example.com")).toBeGreaterThan(0); // the removed website's tab
  expect(stops(1, "https://player.test")).toBeGreaterThan(0); // an embedded player inside that page
  expect(stops(2, "https://other.test")).toBe(0); // an unrelated tab
  expect(stops(3, "https://other.test")).toBe(0);
  expect(stops(3, "https://player.test")).toBe(0); // the same player embedded in an unrelated page
  expect(stops(3, "https://example.com")).toBeGreaterThan(0); // a frame of the removed website elsewhere
  expect(scopes.has("https://example.com/*")).toBe(false);
  expect(scopes.has("https://other.test/*")).toBe(true);
});
it("removing an exact website also stops frames that only an overlapping subdomain grant covered", async () => {
  local.webscalyConfig = {
    ...EMPTY,
    sites: [
      { origin: "https://example.com", subdomains: false, settings: DEFAULTS },
      { origin: "https://www.example.com", subdomains: true, settings: DEFAULTS },
    ],
  };
  scopes.add("https://example.com/*");
  scopes.add("https://*.www.example.com/*");
  const chrome = (globalThis as any).chrome;
  chrome.tabs.query = async () => [{ id: 1, url: "https://unrelated.test/" }];
  await send({ type: "webscaly:defaults", settings: DEFAULTS });
  messages = [];
  await send({ type: "webscaly:remove", origin: "https://www.example.com" });
  const scoped = messages.find((m) => m.message.type === "webscaly:invalidate")!.message;
  expect(invalidates(scoped, "https://www.example.com")).toBe(true);
  expect(invalidates(scoped, "https://a.www.example.com")).toBe(true);
  expect(invalidates(scoped, "https://example.com")).toBe(false);
  expect(invalidates(scoped, "https://unrelated.test")).toBe(false);
  expect(local.webscalyConfig.sites.map((s: any) => s.origin)).toEqual(["https://example.com"]);
});
it("an invalidation without a readable scope stops every frame (fails closed)", () => {
  expect(invalidates({}, "https://example.com")).toBe(true);
  expect(invalidates({ scopes: "https://example.com/*" }, "https://other.test")).toBe(true);
  expect(invalidates({ scopes: [], all: true }, "https://other.test")).toBe(true);
  expect(invalidates({ scopes: ["https://example.com/*"] }, "https://other.test")).toBe(false);
});
it("concurrent authorizations from many frames keep every frame in the registry", async () => {
  approved("https://example.com", "https://player.test");
  (globalThis as any).chrome.tabs.get = async () => ({ url: "https://example.com/watch" });
  const frames = Array.from({ length: 24 }, (_, i) => i);
  const answers = await Promise.all(
    frames.map((id) => send({ type: "webscaly:authorized" }, content(id % 2 ? "https://player.test" : "https://example.com", 9, id))),
  );
  expect(answers.every((a) => a.ok && a.value)).toBe(true);
  const registry = session.webscalyFrames[9];
  expect(Object.keys(registry).map(Number).sort((a, b) => a - b)).toEqual(frames);
  expect(registry[3]).toBe("https://player.test");
  // Navigation of a frame to another origin, racing with new frames, keeps the registry consistent.
  await Promise.all([
    send({ type: "webscaly:authorized" }, content("https://example.com", 9, 3)),
    ...[30, 31, 32].map((id) => send({ type: "webscaly:authorized" }, content("https://player.test", 9, id))),
  ]);
  expect(session.webscalyFrames[9][3]).toBe("https://example.com");
  expect(Object.keys(session.webscalyFrames[9])).toHaveLength(27);
  // Closing the tab removes it.
  for (const [fn] of (globalThis as any).chrome.tabs.onRemoved.addListener.mock.calls) fn(9);
  await send({ type: "webscaly:ping" });
  await new Promise((r) => setTimeout(r, 0));
  expect(session.webscalyFrames[9]).toBeUndefined();
});
it("a restarted worker keeps every frame's badge state and combines it with new reports", async () => {
  const chrome = (globalThis as any).chrome;
  await send({ type: "webscaly:report", state: "active" }, content("https://player.test", 3, 2));
  await send({ type: "webscaly:report", state: "unavailable" }, content("https://example.com", 3, 0));
  await new Promise((r) => setTimeout(r, 0));
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 3, text: "ON" });
  // The MV3 worker stops and starts again: module memory is lost, session storage is kept.
  vi.resetModules();
  await import("../../src/extension/background");
  messages = [];
  // The main frame's renderer stops; the embedded player is still active.
  await send({ type: "webscaly:report", state: "idle" }, content("https://example.com", 3, 0));
  await new Promise((r) => setTimeout(r, 0));
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 3, text: "ON" });
  await send({ type: "webscaly:report", state: "paused" }, content("https://player.test", 3, 2));
  await new Promise((r) => setTimeout(r, 0));
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 3, text: "II" });
  // No refresh broadcast was needed for this.
  expect(messages.filter((m) => m.message.type === "webscaly:refresh")).toEqual([]);
});
it("navigation starts a tab's badge over and asks its frames to report again; closing the tab forgets it", async () => {
  const chrome = (globalThis as any).chrome;
  await send({ type: "webscaly:report", state: "active" }, content("https://example.com", 5, 0));
  await send({ type: "webscaly:report", state: "active" }, content("https://example.com", 6, 0));
  await new Promise((r) => setTimeout(r, 0));
  messages = [];
  for (const [fn] of chrome.tabs.onUpdated.addListener.mock.calls) fn(5, { status: "loading" });
  await send({ type: "webscaly:ping" });
  await new Promise((r) => setTimeout(r, 0));
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 5, text: "" });
  expect(messages).toContainEqual({ tabId: 5, message: { type: "webscaly:resync" }, options: undefined });
  expect(session.webscalyBadges[5]).toBeUndefined();
  expect(session.webscalyBadges[6]).toEqual({ 0: "active" });
  for (const [fn] of chrome.tabs.onRemoved.addListener.mock.calls) fn(6);
  await send({ type: "webscaly:ping" });
  await new Promise((r) => setTimeout(r, 0));
  expect(session.webscalyBadges[6]).toBeUndefined();
});
// ---- 0.5.1 review fixes: invalidation fails closed where coverage cannot be decided
it("a revocation Chrome reports after the fact still stops players embedded in a page it can no longer read", async () => {
  approved("https://example.com", "https://player.test");
  const chrome = (globalThis as any).chrome;
  await send({ type: "webscaly:defaults", settings: DEFAULTS });
  // permissions.onRemoved runs after the revocation: without the "tabs" permission Chrome no longer
  // reports the URL of the page that just lost access.
  chrome.tabs.query = async () => [{ id: 1 }, { id: 2, url: "https://player.test/" }];
  messages = [];
  scopes.delete("https://example.com/*");
  for (const [fn] of chrome.permissions.onRemoved.addListener.mock.calls) fn({ origins: ["https://example.com/*"] });
  await send({ type: "webscaly:ping" });
  await new Promise((r) => setTimeout(r, 0));
  const stops = (tabId: number, origin: string) =>
    messages.filter((m) => m.tabId === tabId && stopsFrame(m.message, origin)).length;
  expect(stops(1, "https://example.com")).toBeGreaterThan(0);
  expect(stops(1, "https://player.test")).toBeGreaterThan(0); // the embed lost its approved parent page
  expect(stops(2, "https://player.test")).toBe(0); // the player's own approved tab keeps enhancing
});
it("revoked patterns that coverage cannot interpret stop every frame", () => {
  for (const pattern of ["<all_urls>", "https://example.com:8443/*", "file:///*", "*://*/*"])
    expect(invalidates({ scopes: [pattern] }, "https://other.test")).toBe(true);
  expect(invalidates({ scopes: [42] }, "https://other.test")).toBe(true);
  expect(invalidates({ scopes: ["https://*.example.com/*"] }, "https://a.example.com")).toBe(true);
  expect(invalidates({ scopes: ["https://*.example.com/*"] }, "https://notexample.com")).toBe(false);
  expect(invalidates({ scopes: ["http://example.com/*"] }, "https://example.com")).toBe(false);
});

it("a player frame that navigates while the tab is being asked keeps its registry entry", async () => {
  approved("https://parent.test", "https://player.test");
  const chrome = (globalThis as any).chrome;
  await send({ type: "webscaly:authorized" }, content("https://parent.test", 3, 0));
  await send({ type: "webscaly:authorized" }, content("https://player.test", 3, 2));
  expect(session.webscalyFrames[3]).toEqual({ 0: "https://parent.test", 2: "https://player.test" });
  const reply = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async (tabId: number, message: any, options?: any) => {
    if (message.type === "webscaly:status" && options?.frameId === 2) {
      // Mid-navigation: the old document is gone and the new one authorizes (same origin, so nothing is written)
      // before its status listener can answer this request.
      await send({ type: "webscaly:authorized" }, content("https://player.test", 3, 2));
      throw new Error("Could not establish connection. Receiving end does not exist.");
    }
    return reply(tabId, message, options);
  };
  await send({ type: "webscaly:tab-status", tabId: 3 });
  expect(session.webscalyFrames[3]).toEqual({ 0: "https://parent.test", 2: "https://player.test" });
  // A frame that is really gone (no new authorization) is still forgotten.
  chrome.tabs.sendMessage = async (tabId: number, message: any, options?: any) => {
    if (message.type === "webscaly:status" && options?.frameId === 2) throw new Error("No frame with id 2.");
    return reply(tabId, message, options);
  };
  await send({ type: "webscaly:tab-status", tabId: 3 });
  expect(session.webscalyFrames[3]).toEqual({ 0: "https://parent.test" });
});
it("a failing session store never leaves an unhandled rejection in the worker", async () => {
  approved("https://parent.test");
  const chrome = (globalThis as any).chrome;
  // Tab 9 has a registered frame, so closing it must write the registry (and that write fails below).
  await send({ type: "webscaly:authorized" }, content("https://parent.test", 9, 0));
  expect(session.webscalyFrames[9]).toEqual({ 0: "https://parent.test" });
  const rejections: unknown[] = [];
  const onRejection = (e: unknown) => rejections.push(e);
  process.on("unhandledRejection", onRejection);
  try {
    chrome.storage.session.set = async () => {
      throw new Error("Session storage is unavailable.");
    };
    await send({ type: "webscaly:report", state: "active" }, content("https://example.com", 8, 0));
    await send({ type: "webscaly:report", state: "paused" }, content("https://example.com", 8, 1));
    await new Promise((r) => setTimeout(r, 0));
    // The badge still follows the frames' states held in memory.
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: 8, text: "ON" });
    for (const [fn] of chrome.tabs.onUpdated.addListener.mock.calls) fn(8, { status: "loading" });
    await send({ type: "webscaly:report", state: "active" }, content("https://example.com", 9, 0));
    for (const [fn] of chrome.tabs.onRemoved.addListener.mock.calls) fn(9);
    await new Promise((r) => setTimeout(r, 30));
    expect(rejections).toEqual([]);
  } finally {
    process.off("unhandledRejection", onRejection);
  }
});
it("authorizes frames while session storage is failing", async () => {
  approved("https://parent.test", "https://player.test");
  const chrome = (globalThis as any).chrome;
  chrome.storage.session.set = async () => {
    throw new Error("Session storage is unavailable.");
  };
  const top = await send({ type: "webscaly:authorized" }, content("https://parent.test", 4, 0));
  const embed = await send({ type: "webscaly:authorized" }, content("https://player.test", 4, 3));
  expect(top.value?.origin).toBe("https://parent.test");
  expect(embed.value?.origin).toBe("https://player.test");
});

// 0.6.0: access to every website (Setup), per-engine quality levels and the upgrade of old defaults.
const setupPage = { id: "test", url: "chrome-extension://test/setup.html" };
const optionsPage = { id: "test", url: "chrome-extension://test/options.html" };
it("with access to every website, removing one website revokes nothing and forgets only that website", async () => {
  scopes.add("http://*/*");
  scopes.add("https://*/*");
  local.webscalyConfig.sites = [
    { origin: "https://a.test", subdomains: false, settings: DEFAULTS },
    { origin: "https://b.test", subdomains: false, settings: DEFAULTS },
  ];
  const result = await send({ type: "webscaly:remove", origin: "https://a.test" }, optionsPage);
  expect(result.ok).toBe(true);
  expect(removals).toEqual([]);
  expect(scopes.has("https://*/*")).toBe(true);
  expect(local.webscalyConfig.sites.map((s: any) => s.origin)).toEqual(["https://b.test"]);
});
it("without broad access, removing a website still revokes its own grant only", async () => {
  scopes.add("https://a.test/*");
  scopes.add("https://b.test/*");
  local.webscalyConfig.sites = [
    { origin: "https://a.test", subdomains: false, settings: DEFAULTS },
    { origin: "https://b.test", subdomains: false, settings: DEFAULTS },
  ];
  await send({ type: "webscaly:remove", origin: "https://a.test" }, optionsPage);
  expect(removals).toEqual([["https://a.test/*"]]);
  expect(scopes.has("https://b.test/*")).toBe(true);
});
it("a replace import with access to every website keeps the broad grant", async () => {
  scopes.add("http://*/*");
  scopes.add("https://*/*");
  local.webscalyConfig.sites = [{ origin: "https://a.test", subdomains: false, settings: DEFAULTS }];
  const result = await send({ type: "webscaly:import", mode: "replace", config: { ...EMPTY, sites: [] } }, optionsPage);
  expect(result.ok).toBe(true);
  expect(removals).toEqual([]);
  expect(scopes.has("https://*/*") && scopes.has("http://*/*")).toBe(true);
});
it("a Setup level retunes that engine's profiles and is refused from a web page", async () => {
  local.webscalyConfig.defaults = { ...DEFAULTS };
  local.webscalyConfig.sites = [
    { origin: "https://anime.test", subdomains: false, settings: { ...DEFAULTS, algorithm: "anime4k" } },
    { origin: "https://film.test", subdomains: false, settings: { ...DEFAULTS, algorithm: "fsrcnnx", strength: 0.1 } },
  ];
  const result = await send({ type: "webscaly:levels", algorithm: "anime4k", quality: "balanced" }, setupPage);
  expect(result.ok).toBe(true);
  const c = local.webscalyConfig;
  expect(c.preferences.levels).toEqual({ spatial: "quality", anime4k: "balanced", fsrcnnx: "quality" });
  expect(c.sites[0].settings).toMatchObject(tuned("anime4k", "balanced"));
  expect(c.sites[1].settings.strength).toBe(0.1);
  expect(c.defaults).toEqual(DEFAULTS);
  const page = await send({ type: "webscaly:levels", algorithm: "anime4k", quality: "fast" }, { id: "test", url: "https://evil.test/", frameId: 0, tab: { id: 1 } });
  expect(page.ok).toBe(false);
  expect(local.webscalyConfig.preferences.levels.anime4k).toBe("balanced");
  // Remembered values of that engine are retuned too (Deblock kept); other engines' memories are untouched.
  local.webscalyConfig.sites = [{
    origin: "https://film.test", subdomains: false,
    settings: { ...DEFAULTS, algorithm: "fsrcnnx", engines: {
      anime4k: { quality: "quality", strength: 0.9, denoise: 0.2, deband: 0.2, deblock: 0.4 },
      spatial: { quality: "fast", strength: 0.3, denoise: 0.1, deband: 0.1, deblock: 0 },
    } },
  }];
  await send({ type: "webscaly:levels", algorithm: "anime4k", quality: "fast" }, setupPage);
  const memory = local.webscalyConfig.sites[0].settings.engines;
  const { algorithm: _, ...fast } = tuned("anime4k", "fast");
  expect(memory.anime4k).toEqual({ ...fast, deblock: 0.4 });
  expect(memory.spatial).toEqual({ quality: "fast", strength: 0.3, denoise: 0.1, deband: 0.1, deblock: 0 });
  expect(local.webscalyConfig.sites[0].settings.algorithm).toBe("fsrcnnx");
});
it("the cycle-engine shortcut applies the next engine's level", async () => {
  scopes.add("https://site.test/*");
  local.webscalyConfig.sites = [{ origin: "https://site.test", subdomains: false, settings: { ...DEFAULTS } }];
  (globalThis as any).chrome.tabs.get = async () => ({ id: 3, url: "https://site.test/watch" });
  status = { frames: [{ frameId: 0, origin: "https://site.test", videos: 1, renderers: 1 }] };
  const commands = (globalThis as any).chrome.commands.onCommand.addListener.mock.calls[0][0];
  commands("cycle-engine", { id: 3 });
  await vi.waitFor(() => expect(local.webscalyConfig.sites[0].settings.algorithm).toBe("anime4k"));
  expect(local.webscalyConfig.sites[0].settings).toMatchObject(tuned("anime4k", "quality"));
});
it("installing opens Setup; updating from 0.5 upgrades only profiles still at the old defaults", async () => {
  const installed = (globalThis as any).chrome.runtime.onInstalled.addListener.mock.calls[0][0];
  installed({ reason: "install" });
  expect((globalThis as any).chrome.tabs.create).toHaveBeenCalledWith({ url: "chrome-extension://test/setup.html" });
  const legacy = { ...DEFAULTS, ...LEGACY_PICTURE };
  local.webscalyConfig.defaults = legacy;
  local.webscalyConfig.sites = [
    { origin: "https://old.test", subdomains: false, settings: { ...legacy, algorithm: "fsrcnnx" } },
    { origin: "https://tuned.test", subdomains: false, settings: { ...legacy, strength: 0.5 } },
  ];
  installed({ reason: "update", previousVersion: "0.5.0" });
  await vi.waitFor(() => expect(local.webscalyConfig.defaults.strength).toBe(DEFAULTS.strength));
  expect(local.webscalyConfig.defaults).toMatchObject(tuned("spatial", "quality"));
  expect(local.webscalyConfig.sites[0].settings).toMatchObject(tuned("fsrcnnx", "quality"));
  expect(local.webscalyConfig.sites[1].settings.strength).toBe(0.5);
  expect(local.webscalyConfig.sites[1].settings.quality).toBe("balanced");
  (globalThis as any).chrome.tabs.create.mockClear();
  local.webscalyConfig.defaults = legacy;
  installed({ reason: "update", previousVersion: "0.6.0" });
  await new Promise((r) => setTimeout(r, 50));
  expect(local.webscalyConfig.defaults.strength).toBe(LEGACY_PICTURE.strength);
  expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
});
it("treats only scheme-wide grants as broad", () => {
  for (const p of ["<all_urls>", "https://*/*", "http://*/*", "*://*/*"]) expect(isBroad(p)).toBe(true);
  for (const p of ["https://example.com/*", "https://*.example.com/*", "http://localhost/*"]) expect(isBroad(p)).toBe(false);
});
it("the 0.6 upgrade never writes over the configuration when it cannot be read", async () => {
  const legacy = { ...DEFAULTS, ...LEGACY_PICTURE };
  local.webscalyConfig = { ...EMPTY, defaults: legacy, sites: [{ origin: "https://keep.test", subdomains: false, settings: legacy }] };
  const before = structuredClone(local.webscalyConfig);
  const chromeApi = (globalThis as any).chrome;
  const get = chromeApi.storage.local.get;
  const set = vi.spyOn(chromeApi.storage.local, "set");
  chromeApi.storage.local.get = async () => { throw new Error("storage unavailable"); };
  const installed = chromeApi.runtime.onInstalled.addListener.mock.calls[0][0];
  installed({ reason: "update", previousVersion: "0.5.0" });
  await new Promise((r) => setTimeout(r, 50));
  chromeApi.storage.local.get = get;
  expect(set.mock.calls.filter(([v]: any[]) => "webscalyConfig" in v)).toEqual([]);
  expect(local.webscalyConfig).toEqual(before);
});

describe("remembered page/player pairs", () => {
  const page = "https://parent.test", player = "https://example.com";
  const site = (origin: string, subdomains = false) => ({ origin, subdomains, settings: DEFAULTS });
  async function pairApproved() {
    approved(page);
    gesture = true;
    const result = send({ type: "webscaly:approve", origin: player, settings: DEFAULTS, pairWith: page + "/watch?v=1" });
    gesture = false;
    allow(true);
    expect((await result).ok).toBe(true);
  }
  it("are kept only when both websites have a profile, deduplicated, newest last and capped", () => {
    const sites = [site(page), site(player), site("https://video.test", true)];
    expect(
      prunePairs(
        [
          { page, player },
          { page: page + "/watch?x", player: player + "/embed" }, // same pair, normalized to origins
          { page, player: page }, // a page paired with itself
          { page, player: "https://unknown.test" }, // no profile
          { page: "javascript:alert(1)", player }, // not a website
          { page, player: "https://cdn.video.test" }, // covered by a subdomain profile
          null,
          "x",
        ],
        sites,
      ),
    ).toEqual([
      { page, player },
      { page, player: "https://cdn.video.test" },
    ]);
    const many = Array.from({ length: MAX_PAIRS + 5 }, (_, i) => ({ page, player: `https://p${i}.video.test` }));
    const kept = prunePairs(many, sites);
    expect(kept).toHaveLength(MAX_PAIRS);
    expect(kept.at(-1)!.player).toBe(`https://p${MAX_PAIRS + 4}.video.test`);
    expect(rememberPair([{ page, player }, { page: player, player: page }], page, player)).toEqual([
      { page: player, player: page },
      { page, player },
    ]);
    expect(pairedPlayers([{ page, player }, { page: player, player: page }], page)).toEqual([player]);
    expect(pairedPlayers(undefined, page)).toEqual([]);
  });
  it("load from older files as an empty list", () => {
    expect(normalizeConfiguration({ version: 2, sites: [site(page)] }).pairs).toEqual([]);
    expect(normalizeConfiguration({ version: 2, sites: [site(page), site(player)], pairs: "x" }).pairs).toEqual([]);
  });
  it("a revocation drops only the pairs it covers; without a list nothing can be matched", () => {
    const pairs = [{ page, player }, { page, player: "https://other.test" }];
    expect(withoutRevoked(pairs, ["https://example.com/*"])).toEqual([{ page, player: "https://other.test" }]);
    expect(withoutRevoked(pairs, ["https://*.parent.test/*"])).toEqual([]);
    expect(withoutRevoked(pairs, undefined)).toEqual(pairs);
  });
  it("are remembered when the player is approved from the two-step card", async () => {
    await pairApproved();
    expect(local.webscalyConfig.pairs).toEqual([{ page, player }]);
    expect(session.webscalyApprovalIntents).toEqual({});
  });
  it("are not remembered when the page itself has no profile", async () => {
    gesture = true;
    const result = send({ type: "webscaly:approve", origin: player, settings: DEFAULTS, pairWith: "https://elsewhere.test" });
    gesture = false;
    allow(true);
    expect((await result).ok).toBe(true);
    expect(local.webscalyConfig.sites.map((s: any) => s.origin)).toEqual([player]);
    expect(local.webscalyConfig.pairs).toEqual([]);
  });
  it("are not remembered when access to the page was revoked while the player's prompt was open", async () => {
    approved(page);
    gesture = true;
    const result = send({ type: "webscaly:approve", origin: player, settings: DEFAULTS, pairWith: page });
    gesture = false;
    scopes.delete(page + "/*");
    allow(true);
    expect((await result).ok).toBe(true);
    expect(local.webscalyConfig.pairs).toEqual([]);
  });
  it("survive a worker restart between the prompt and the grant", async () => {
    approved(page);
    session.webscalyApprovalIntents = {
      pending: { id: "pending", origin: player, subdomains: false, settings: DEFAULTS, created: Date.now(), pairWith: page },
    };
    scopes.add(player + "/*");
    vi.resetModules();
    await import("../../src/extension/background");
    await send({ type: "webscaly:read" });
    expect(local.webscalyConfig.pairs).toEqual([{ page, player }]);
  });
  it("are forgotten when either website is removed", async () => {
    await pairApproved();
    await send({ type: "webscaly:remove", origin: player });
    expect(local.webscalyConfig.pairs).toEqual([]);
    await pairApproved();
    await send({ type: "webscaly:remove", origin: page });
    expect(local.webscalyConfig.pairs).toEqual([]);
  });
  it("are forgotten when Chrome revokes either website", async () => {
    await pairApproved();
    const chrome = (globalThis as any).chrome;
    for (const [fn] of chrome.permissions.onRemoved.addListener.mock.calls) fn({ origins: [player + "/*"] });
    await send({ type: "webscaly:ping" });
    await send({ type: "webscaly:defaults", settings: DEFAULTS }); // queued behind the revocation
    expect(local.webscalyConfig.pairs).toEqual([]);
    expect(local.webscalyConfig.sites.map((s: any) => s.origin)).toEqual([page, player]);
  });
  it("are never taken from an imported file, and a replace import prunes those of dropped websites", async () => {
    await pairApproved();
    const file = { ...EMPTY, sites: [site(page), site(player), site("https://new.test")], pairs: [{ page, player: "https://new.test" }] };
    await send({ type: "webscaly:import", config: file });
    expect(local.webscalyConfig.pairs).toEqual([{ page, player }]);
    await send({ type: "webscaly:import", config: file, mode: "replace" });
    expect(local.webscalyConfig.pairs).toEqual([{ page, player }]);
    await send({ type: "webscaly:import", config: { ...file, sites: [site(page)] }, mode: "replace" });
    expect(local.webscalyConfig.pairs).toEqual([]);
  });
});

// "Ask for each website" after "Allow on all websites": every scheme-wide grant goes, per-website ones stay, and
// a grant Chrome keeps (Site access set on chrome://extensions) is reported instead of being shown as gone.
describe("switching back to Ask for each website", () => {
  const fake = (granted: string[], opts: { keep?: string[]; refuse?: string[]; batchFails?: boolean } = {}) => {
    const held = new Set(granted),
      calls: string[][] = [];
    const api = {
      getAll: async () => ({ origins: [...held] }),
      contains: async ({ origins }: { origins?: string[] }) => (origins ?? []).every((o) => held.has(o)),
      remove: async ({ origins }: { origins?: string[] }) => {
        calls.push([...(origins ?? [])]);
        if (opts.batchFails && (origins?.length ?? 0) > 1) throw new Error("Only permissions specified in the manifest may be removed.");
        if (origins?.some((o) => opts.refuse?.includes(o))) throw new Error("Only permissions specified in the manifest may be removed.");
        for (const o of origins ?? []) if (!opts.keep?.includes(o)) held.delete(o);
        return true;
      },
    } as unknown as GrantApi;
    return { api, held, calls };
  };
  it("removes every scheme-wide grant in one call and keeps per-website and subdomain approvals", async () => {
    const { api, held, calls } = fake([...ALL_SITES, "https://www.example.com/*", "https://*.example.org/*"]);
    const result = await revokeAllSites(api);
    // The two schemes in one call, then Chrome's own all-sites form in a call of its own.
    expect(calls).toEqual([ALL_SITES, [ALL_URLS]]);
    expect(result).toEqual({ removed: ALL_SITES, remaining: [], stillAll: false });
    expect([...held]).toEqual(["https://www.example.com/*", "https://*.example.org/*"]);
  });
  it("also removes other scheme-wide forms Chrome reports, retrying one by one when the batch is refused", async () => {
    const { api, held, calls } = fake([...ALL_SITES, "*://*/*", "https://a.test/*"], { batchFails: true, refuse: ["*://*/*"] });
    const result = await revokeAllSites(api);
    expect(calls).toEqual([[...ALL_SITES, "*://*/*"], ["http://*/*"], ["https://*/*"], ["*://*/*"], [ALL_URLS]]);
    expect(result.removed).toEqual(ALL_SITES);
    // Chrome still holds the wildcard it would not remove: access to every website has not ended.
    expect(result.remaining).toEqual(["*://*/*"]);
    expect(result.stillAll).toBe(true);
    expect(held.has("https://a.test/*")).toBe(true);
  });
  it("reports access that Chrome keeps when Site access was set to all sites on chrome://extensions", async () => {
    const { api } = fake([...ALL_SITES], { keep: ALL_SITES });
    expect(await revokeAllSites(api)).toEqual({ removed: [], remaining: ALL_SITES, stillAll: true });
  });
  it("counts one scheme that is still granted as access to all websites of that scheme", async () => {
    const { api } = fake([...ALL_SITES], { keep: ["https://*/*"] });
    const result = await revokeAllSites(api);
    expect(await api.contains({ origins: ALL_SITES })).toBe(false);
    expect(result).toEqual({ removed: ["http://*/*"], remaining: ["https://*/*"], stillAll: true });
  });
  it("still asks Chrome to remove access to all websites when it cannot list the grants", async () => {
    const { api, calls } = fake([...ALL_SITES]);
    (api as { getAll: () => Promise<unknown> }).getAll = async () => {
      throw new Error("unavailable");
    };
    const result = await revokeAllSites(api);
    expect(calls).toEqual([ALL_SITES, [ALL_URLS]]);
    expect(result.stillAll).toBe(false);
  });
  // Chrome may record the grant from its prompt as <all_urls>, which then covers both schemes.
  const covering = (granted: string[], opts: { keep?: string[]; refuse?: string[] } = {}) => {
    const held = new Set(granted),
      calls: string[][] = [];
    const covers = (o: string) => held.has(o) || (held.has(ALL_URLS) && /^(https?|\*):\/\//.test(o)) || (o !== ALL_URLS && held.has(o.startsWith("http://") ? "http://*/*" : "https://*/*"));
    const api = {
      getAll: async () => ({ origins: [...held] }),
      contains: async ({ origins }: { origins?: string[] }) => (origins ?? []).every(covers),
      remove: async ({ origins }: { origins?: string[] }) => {
        calls.push([...(origins ?? [])]);
        if (origins?.some((o) => opts.refuse?.includes(o))) throw new Error("Only permissions specified in the manifest may be removed.");
        for (const o of origins ?? []) if (!opts.keep?.includes(o)) held.delete(o);
        return true;
      },
    } as unknown as GrantApi;
    return { api, held, calls };
  };
  it("removes <all_urls> in its own call and verifies with contains that every website asks again", async () => {
    const { api, held, calls } = covering([ALL_URLS, "https://www.example.com/*"]);
    expect(await api.contains({ origins: ALL_SITES })).toBe(true);
    const result = await revokeAllSites(api);
    expect(calls).toEqual([ALL_SITES, [ALL_URLS]]);
    expect(result).toEqual({ removed: [...ALL_SITES, ALL_URLS], remaining: [], stillAll: false });
    expect(await api.contains({ origins: ALL_SITES })).toBe(false);
    expect(await api.contains({ origins: [ALL_URLS] })).toBe(false);
    expect([...held]).toEqual(["https://www.example.com/*"]);
  });
  it("keeps the two schemes removed when Chrome refuses <all_urls> (not an optional permission)", async () => {
    const { api, calls } = covering([...ALL_SITES], { refuse: [ALL_URLS] });
    const result = await revokeAllSites(api);
    expect(calls).toEqual([ALL_SITES, [ALL_URLS]]);
    expect(result).toEqual({ removed: ALL_SITES, remaining: [], stillAll: false });
  });
  it("reports all-sites access when Chrome keeps <all_urls>", async () => {
    const { api } = covering([...ALL_SITES, ALL_URLS], { keep: [ALL_URLS] });
    const result = await revokeAllSites(api);
    expect(result.remaining).toEqual([ALL_URLS]);
    expect(result.stillAll).toBe(true);
    expect(await holdsBroadGrant(api)).toBe(true);
  });
  it("reads whether a scheme-wide grant is left, for the page to follow Chrome's own menus", async () => {
    const { api, held } = covering(["https://a.test/*", "https://*.b.test/*"]);
    expect(await holdsBroadGrant(api)).toBe(false);
    held.add("https://*/*");
    expect(await holdsBroadGrant(api)).toBe(true);
    (api as { getAll: () => Promise<unknown> }).getAll = async () => {
      throw new Error("unavailable");
    };
    expect(await holdsBroadGrant(api)).toBe(false);
  });
  it("names WebScaly's own page in Chrome's extension settings", () => {
    expect(extensionPage("abc")).toBe("chrome://extensions/?id=abc");
  });
  it("afterwards only websites with their own grant keep their content scripts, and Chrome asks for the rest", async () => {
    scopes.add("http://*/*");
    scopes.add("https://*/*");
    scopes.add("https://a.test/*");
    local.webscalyConfig.sites = [
      { origin: "https://a.test", subdomains: false, settings: DEFAULTS },
      { origin: "https://b.test", subdomains: false, settings: DEFAULTS },
    ];
    const register = (globalThis as any).chrome.scripting.registerContentScripts;
    const onRemoved = (globalThis as any).chrome.permissions.onRemoved.addListener.mock.calls[0][0];
    const { removed } = await revokeAllSites((globalThis as any).chrome.permissions);
    expect(removed).toEqual(ALL_SITES);
    register.mockClear();
    onRemoved({ origins: removed });
    await vi.waitFor(() => expect(register).toHaveBeenCalled());
    expect(register.mock.calls.at(-1)[0].map((s: { matches: string[] }) => s.matches)).toEqual([["https://a.test/*"]]);
    // Turning WebScaly on for b.test now goes through Chrome's prompt for that website only.
    const permissions = (globalThis as any).chrome.permissions,
      prompt = permissions.request,
      asked: unknown[] = [];
    permissions.request = (p: unknown) => (asked.push(p), prompt(p));
    const pending = send({ type: "webscaly:approve", origin: "https://b.test", subdomains: false, settings: DEFAULTS });
    await vi.waitFor(() => expect(requests).toBe(1));
    expect(asked).toEqual([{ origins: ["https://b.test/*"] }]);
    allow(false);
    expect((await pending).ok).toBe(false);
  });
});
