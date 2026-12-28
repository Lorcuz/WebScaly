import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "./i18n";
import {
  hostPattern,
  normalizeConfiguration,
  type Configuration,
  type Preferences,
  type Settings,
} from "../shared/settings";
import { readConfiguration, STORAGE_KEY } from "../shared/storage";
import type { PlayerStatus } from "../shared/player-status";
import { GATED_KEYS, videoFacts } from "../shared/gpu-gate";
import { confirmLoad, mayAsk, prepareGate } from "./load-gate";
import { ALL_SITES } from "../shared/permissions";
import {
  approveSite,
  currentTab,
  isExtension,
  request,
  tabDiagnostics,
  type Tab,
} from "./client";

const UI_ERROR = "webscalyUiError";
/** `target` is a site origin, or undefined for the defaults profile. */
export type Target = string | undefined;
export interface Store {
  config?: Configuration;
  tab?: Tab;
  /** Granted host patterns; undefined until the first check finishes. */
  grants?: Set<string>;
  /** Chrome lets WebScaly access every website (chosen in Setup); undefined until checked. */
  allSites?: boolean;
  /** Live player status; undefined while loading, null without a video tab. */
  status?: PlayerStatus | null;
  error: string;
  notice: string;
  lastError: string;
  busy: boolean;
  setNotice: (text: string) => void;
  clearError: () => void;
  reportError: (text: string) => void;
  patch: (target: Target, patch: Partial<Settings>, delay?: number) => void;
  run: (task: () => Promise<Configuration | void>, success?: string) => Promise<boolean>;
  approve: (url: string, subdomains: boolean, settings?: Settings, pairWith?: string) => Promise<boolean>;
  preferences: (patch: Partial<Preferences>) => Promise<boolean>;
  refreshStatus: () => void;
}
export function settingsFor(config: Configuration, target: Target) {
  return (
    (target && config.sites.find((s) => s.origin === target)?.settings) ||
    config.defaults
  );
}
/** Whether two status replies carry the same data (they are plain JSON from the content scripts). */
export function sameStatus(a: PlayerStatus | null | undefined, b: PlayerStatus | null | undefined) {
  if (a === b) return true;
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
/** `poll`: how often the active tab's player status is read, in ms (0: never). */
export function useStore(poll: number): Store {
  const [config, setConfig] = useState<Configuration>();
  const [tab, setTab] = useState<Tab>();
  const [grants, setGrants] = useState<Set<string>>();
  const [allSites, setAllSites] = useState<boolean>();
  // Chrome is the source of truth for website access: it can also be changed from Chrome's own menus.
  useEffect(() => {
    if (!isExtension) {
      setAllSites(false);
      return;
    }
    let live = true;
    const check = () =>
      void chrome.permissions
        .contains({ origins: ALL_SITES })
        .then((v) => live && setAllSites(v))
        .catch(() => live && setAllSites(false));
    check();
    chrome.permissions.onAdded.addListener(check);
    chrome.permissions.onRemoved.addListener(check);
    return () => {
      live = false;
      chrome.permissions.onAdded.removeListener(check);
      chrome.permissions.onRemoved.removeListener(check);
    };
  }, []);
  const [status, setStatus] = useState<PlayerStatus | null>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [lastError, setLastError] = useState("");
  const [busyCount, setBusy] = useState(0);
  // Edits queued or being written (sliders and switches); the footer says "Saving…" until they settle.
  const [writing, setWriting] = useState(0);
  const configRef = useRef(config);
  configRef.current = config;
  const statusRef = useRef(status);
  statusRef.current = status;
  // The tab whose video is judged, while this page polls its status.
  const polledTab = useRef<number | undefined>(undefined);
  polledTab.current = poll ? tab?.id : undefined;
  // Read once while the page opens, so that a later choice is answered without waiting.
  useEffect(() => prepareGate(), []);
  // While edits are in flight, storage echoes of older states are ignored.
  const pending = useRef(0);
  const queued = useRef(
    new Map<string, { patch: Partial<Settings>; timer: ReturnType<typeof setTimeout> }>(),
  );
  const writes = useRef(Promise.resolve());
  const poke = useRef(() => {});

  useEffect(() => {
    let live = true;
    void Promise.all([readConfiguration(), currentTab()]).then(([c, t]) => {
      if (!live) return;
      setConfig(c);
      setTab(t);
    });
    if (isExtension)
      void chrome.storage.session.get(UI_ERROR).then((v) => {
        if (live && typeof v[UI_ERROR] === "string") setLastError(v[UI_ERROR]);
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!isExtension) return;
    const changed = (
      c: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area !== "local" || !c[STORAGE_KEY] || pending.current) return;
      try {
        setConfig(normalizeConfiguration(c[STORAGE_KEY].newValue));
      } catch {
        /* Ignore an unreadable intermediate value. */
      }
    };
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, []);
  const scopes = config?.sites.map(hostPattern).join("|");
  useEffect(() => {
    if (!config) return;
    if (!isExtension) {
      setGrants(new Set());
      return;
    }
    let live = true;
    const check = async () => {
      const found = new Set<string>();
      for (const site of configRef.current?.sites ?? []) {
        const pattern = hostPattern(site);
        if (await chrome.permissions.contains({ origins: [pattern] }))
          found.add(pattern);
      }
      if (live) setGrants(found);
    };
    void check();
    const onChange = () => void check();
    chrome.permissions.onAdded.addListener(onChange);
    chrome.permissions.onRemoved.addListener(onChange);
    return () => {
      live = false;
      chrome.permissions.onAdded.removeListener(onChange);
      chrome.permissions.onRemoved.removeListener(onChange);
    };
  }, [scopes, config === undefined]);
  useEffect(() => {
    if (!tab) return;
    if (tab.id === undefined) {
      setStatus(null);
      return;
    }
    // A page that shows no live status (Setup, Settings outside Diagnostics) passes 0 and asks nothing.
    if (!poll) {
      poke.current = () => {};
      return;
    }
    let live = true;
    // Polled every second; a reply equal to the last one (a paused or idle video, the same figures) keeps the
    // previous object, so the page does not render its whole tree again for nothing.
    // A Settings or Setup tab in the background asks nothing (each request wakes the worker and every frame of
    // the video tab); it asks again as soon as it is shown.
    const refresh = () => {
      if (document.hidden) return;
      void tabDiagnostics(tab.id).then((d) => {
        if (live) setStatus((prev) => (sameStatus(prev, d) ? prev : d));
      });
    };
    poke.current = refresh;
    refresh();
    const id = setInterval(refresh, poll);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      clearInterval(id);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [tab, poll]);

  const reportError = useCallback((text: string) => {
    const value = String(text).slice(0, 2048);
    setError(value);
    setLastError(value);
    if (isExtension) void chrome.storage.session.set({ [UI_ERROR]: value });
  }, []);
  const clearError = useCallback(() => {
    setLastError("");
    setError("");
    if (isExtension) void chrome.storage.session.remove(UI_ERROR);
  }, []);
  const settle = useCallback(() => {
    if (--pending.current) return;
    void readConfiguration().then((c) => {
      if (!pending.current) setConfig(c);
    });
  }, []);
  /** Optimistic edit; sliders pass a delay so a drag becomes one write. */
  const write = useCallback(
    (target: Target, change: Partial<Settings>, delay = 0) => {
      const current = configRef.current;
      if (!current) return;
      setError("");
      setConfig((c) =>
        !c
          ? c
          : target
            ? {
                ...c,
                sites: c.sites.map((s) =>
                  s.origin === target
                    ? { ...s, settings: { ...s.settings, ...change } }
                    : s,
                ),
              }
            : { ...c, defaults: { ...c.defaults, ...change } },
      );
      const key = target ?? "";
      const entry = queued.current.get(key);
      if (entry) clearTimeout(entry.timer);
      else {
        pending.current++;
        setWriting((n) => n + 1);
      }
      const merged = { ...entry?.patch, ...change };
      const commit = () => {
        queued.current.delete(key);
        writes.current = writes.current
          .then(async () => {
            if (target) await request("site", { origin: target, patch: merged });
            else
              await request("defaults", {
                settings: { ...settingsFor(configRef.current!, undefined), ...merged },
              });
          })
          .catch((e) => reportError(errorText(e)))
          .finally(() => {
            setWriting((n) => n - 1);
            settle();
          });
      };
      queued.current.set(key, {
        patch: merged,
        timer: setTimeout(commit, delay),
      });
    },
    [reportError, settle],
  );
  /** A heavier choice the graphics card may not manage waits for a confirmation: nothing is saved until then. */
  const patch = useCallback(
    (target: Target, change: Partial<Settings>, delay = 0) => {
      const current = configRef.current;
      if (!current) return;
      const before = settingsFor(current, target),
        after = { ...before, ...change };
      const judge = (seen: PlayerStatus | null | undefined) => {
        const video = videoFacts(seen?.renderers.find((r) => r.state === "active"));
        if (!mayAsk(before, after, video)) return write(target, change, delay);
        void confirmLoad(before, after, { video }).then((ok) => ok && write(target, change, delay));
      };
      // A click made before the first status reply waits for it: the video, not a guess, is what is judged.
      const id = polledTab.current;
      if (statusRef.current !== undefined || id === undefined || !GATED_KEYS.some((k) => before[k] !== after[k]))
        return judge(statusRef.current);
      void tabDiagnostics(id).then(judge);
    },
    [write],
  );
  const run = useCallback(
    async (task: () => Promise<Configuration | void>, success = "") => {
      setError("");
      setNotice("");
      setBusy((n) => n + 1);
      pending.current++;
      try {
        const next = await task();
        if (next) setConfig(next);
        if (success) setNotice(success);
        return true;
      } catch (e) {
        reportError(errorText(e));
        return false;
      } finally {
        setBusy((n) => n - 1);
        settle();
      }
    },
    [reportError, settle],
  );
  const approve = useCallback(
    (url: string, subdomains: boolean, settings?: Settings, pairWith?: string) =>
      run(() =>
        approveSite(url, subdomains, settings ?? configRef.current!.defaults, pairWith),
      ),
    [run],
  );
  const preferences = useCallback(
    (change: Partial<Preferences>) => {
      setConfig((c) =>
        c ? { ...c, preferences: { ...c.preferences, ...change } } : c,
      );
      return run(() => request("preferences", { patch: change }));
    },
    [run],
  );
  return {
    config,
    tab,
    grants,
    allSites,
    status,
    error,
    notice,
    lastError,
    busy: busyCount > 0 || writing > 0,
    setNotice,
    clearError,
    reportError,
    patch,
    run,
    approve,
    preferences,
    refreshStatus: () => poke.current(),
  };
}
