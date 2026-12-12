import {
  normalizePreferences,
  normalizeSettings,
  PREFERENCES,
  type Algorithm,
  type Preferences,
  type SiteProfile,
} from "../shared/settings-core";
import { download, VideoRenderer } from "../core/renderer";
import { resolveLocale, setLocale, type Key } from "../shared/i18n";
import "../shared/i18n-runtime";

/** Toast parameters from the worker (text only; an engine arrives as its id and the overlay names it). */
function toastParams(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const params: Record<string, string> = {};
  for (const [name, v] of Object.entries(value as Record<string, unknown>)) if (typeof v === "string") params[name] = v;
  return params;
}
import { invalidates } from "../shared/permissions";
declare global {
  var __webscalyContent:
    | { activate: () => void; destroy: () => void }
    | undefined;
}
/** "suggest": enhancing, and a better-suited engine is suggested for the video (the badge reads ON*). */
type BadgeState = "active" | "suggest" | "unavailable" | "paused" | "idle";
// Settings changes arrive through storage events; the worker is only asked to
// re-authorize after a refresh broadcast, page restore, or this long interval.
const AUTH_TTL = 30_000;
/** Late shadow-root checks per heartbeat: at least this many hosts, more while under the time budget. */
const HOSTS_PER_TICK = 250,
  HOST_BUDGET_MS = 3;
/** Below this CSS area (480×270) a muted looping or linked video is treated as a preview, not a player. */
const PREVIEW_AREA = 480 * 270;
if (globalThis.__webscalyContent) globalThis.__webscalyContent.activate();
else {
  const renderers = new Map<HTMLVideoElement, VideoRenderer>(),
    videos = new Set<HTMLVideoElement>(),
    roots = new Set<Document | ShadowRoot>(),
    // Custom elements that may attach an open shadow root after they were seen (late upgrades). There is no
    // ceiling: the heartbeat checks them round-robin within a time budget, and forgets a host once its root
    // is known or it leaves the document.
    shadowHosts = new Set<Element>(),
    hostQueue: Element[] = [],
    // Engine suggestions dismissed in the popup, per video and source: renderers are recreated by scans
    // (and the toggle), so this lives here, not in a renderer. A new source suggests again.
    dismissed = new WeakMap<HTMLVideoElement, { source: string; engine: Algorithm }>();
  let revision = 0,
    // Counts configuration changes seen in storage; see authorize().
    configEpoch = 0,
    discoveryEpoch = 0,
    shadowCursor = 0,
    active = false,
    dead = false,
    site: SiteProfile | null = null,
    prefs: Preferences = PREFERENCES,
    authorizedAt = 0,
    // Consecutive authorizations the worker never answered, and when to ask again.
    unanswered = 0,
    retryAt = 0,
    discharging = false,
    battery: (EventTarget & { charging: boolean }) | undefined,
    reported: BadgeState = "idle",
    reportTimer: ReturnType<typeof setTimeout> | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    heartbeat: ReturnType<typeof setInterval> | undefined;
  const abort = new AbortController();
  /**
   * After the extension is reloaded or updated, this orphaned script keeps
   * running in open tabs and every chrome.* call throws "Extension context
   * invalidated". Messages go through here so that ends the script quietly
   * instead of filling the extension's error log.
   */
  async function tell(message: unknown): Promise<any> {
    try {
      if (!chrome.runtime?.id) throw new Error("context invalidated");
      return await chrome.runtime.sendMessage(message);
    } catch {
      if (!chrome.runtime?.id) destroy();
      return undefined;
    }
  }
  const observer = new MutationObserver((records) => {
    let relevant = false;
    for (const record of records) {
      for (const node of record.addedNodes)
        if (node instanceof Element) discover(node);
      // discover() schedules its own scan when it finds a video or shadow root. Removals matter only when
      // they take a tracked video or one of our overlays with them.
      if (!relevant)
        for (const node of record.removedNodes)
          if (node instanceof Element && removesTracked(node)) {
            relevant = true;
            break;
          }
    }
    if (relevant) schedule();
  });
  function removesTracked(node: Element) {
    for (const v of videos) if (node === v || node.contains(v)) return true;
    for (const r of renderers.values())
      if (node === r.view.host || node.contains(r.view.host)) return true;
    return false;
  }
  function discover(root: Document | ShadowRoot | Element) {
    if (root instanceof Document || root instanceof ShadowRoot) {
      if (!roots.has(root)) {
        roots.add(root);
        observer.observe(root, { childList: true, subtree: true });
      }
    }
    if (root instanceof HTMLVideoElement) videos.add(root);
    const remember = (e: Element) => {
      if (
        e.localName.includes("-") &&
        e.localName !== "webscaly-player" &&
        !shadowHosts.has(e)
      ) {
        shadowHosts.add(e);
        hostQueue.push(e);
      }
    };
    if (root instanceof Element) remember(root);
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    const epoch = discoveryEpoch;
    let count = 0,
      found = root instanceof HTMLVideoElement || root instanceof ShadowRoot;
    function batch() {
      if (!active || dead || epoch !== discoveryEpoch) return;
      let node: Node | null;
      while ((node = walk.nextNode())) {
        const e = node as Element;
        if (e.localName === "webscaly-player") continue;
        remember(e);
        if (e instanceof HTMLVideoElement) {
          videos.add(e);
          found = true;
        }
        if (e.shadowRoot && e.localName !== "webscaly-player") {
          discover(e.shadowRoot);
          found = true;
        }
        if (++count % 500 === 0) {
          setTimeout(batch, 0);
          return;
        }
      }
      if (found) schedule();
    }
    batch();
    if (
      root instanceof Element &&
      root.shadowRoot &&
      root.localName !== "webscaly-player"
    )
      discover(root.shadowRoot);
  }
  function visible(video: HTMLVideoElement) {
    const r = video.getBoundingClientRect(),
      s = getComputedStyle(video);
    return (
      video.isConnected &&
      r.width >= 120 &&
      r.height >= 60 &&
      r.bottom > 0 &&
      r.top < innerHeight &&
      r.right > 0 &&
      r.left < innerWidth &&
      s.display !== "none" &&
      s.visibility !== "hidden" &&
      video.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    );
  }
  const area = (v: HTMLVideoElement) => v.clientWidth * v.clientHeight;
  /**
   * A hover preview or thumbnail clip: small, silent, and either part of a link (a card or thumbnail grid)
   * or a decorative loop without controls. Several signals together, so a small real player (sound,
   * controls, or not looping outside a link) and large muted autoplay players still qualify.
   */
  function preview(v: HTMLVideoElement) {
    return (
      area(v) < PREVIEW_AREA &&
      (v.muted || v.volume === 0) &&
      (!!v.closest("a[href]") || (v.loop && !v.controls))
    );
  }
  function usable() {
    return [...videos]
      .filter(
        (v) =>
          visible(v) &&
          // A video already being enhanced keeps its renderer if it later looks like a preview (no churn).
          (renderers.has(v) || !preview(v)) &&
          (v.videoWidth > 0 || renderers.has(v)) &&
          // A seek or buffering stall briefly drops readyState; a video that is
          // already being enhanced keeps its renderer through it.
          (v.readyState >= 2 || renderers.has(v)),
      )
      // A video already enhanced keeps its place against one about as large: two near-equal players, or one
      // whose size wavers by a few pixels, would otherwise swap places and restart each other on every scan.
      .sort((a, b) => weight(b) - weight(a));
  }
  const weight = (v: HTMLVideoElement) => area(v) * (renderers.has(v) ? 1.25 : 1);
  /** The main player, plus a second only when it is a real player (not a hover preview). */
  function selection() {
    const [first, ...rest] = usable();
    if (!first) return [];
    const second = rest.find(
      (v) =>
        v.clientWidth >= 320 &&
        v.clientHeight >= 180 &&
        // A second player already enhanced stays until it is clearly smaller (no on/off at the threshold).
        area(v) >= area(first) * (renderers.has(v) ? 0.3 : 0.4),
    );
    return second ? [first, second] : [first];
  }
  /**
   * "denied" is the worker's answer that this frame has no approval; "unknown"
   * means no answer at all (the worker errored or restarted), which says nothing
   * about approval and is retried instead of switching the page off for good.
   */
  async function authorize(): Promise<"allowed" | "denied" | "unknown"> {
    // The worker answers from the configuration it read when the request
    // arrived. A change that reached this page through storage while the
    // request was in flight is newer than that answer, so ask again instead of
    // letting the stale settings (for example "not paused") overwrite it.
    let r: { ok?: boolean; value?: any } | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const seen = configEpoch;
      r = await tell({ type: "webscaly:authorized" });
      if (seen === configEpoch) break;
    }
    if (!r?.ok) return "unknown";
    const value = r.value;
    if (!value) {
      site = null;
      return "denied";
    }
    site = {
      origin: value.origin,
      subdomains: value.subdomains === true,
      settings: normalizeSettings(value.settings),
    };
    prefs = normalizePreferences(value.preferences);
    setLocale(resolveLocale(prefs.language));
    authorizedAt = Date.now();
    unanswered = 0;
    void watchBattery();
    return "allowed";
  }
  /** Fails closed after repeated silence: no processing without a recent approval, but keep asking. */
  function noAnswer() {
    retryAt = Date.now() + Math.min(1500 * ++unanswered, 6000);
    if (unanswered >= 3) {
      clear();
      report();
    }
  }
  const batteryActive = () => prefs.batterySaver && discharging;
  async function watchBattery() {
    if (!prefs.batterySaver || battery) return;
    try {
      const manager = await (
        navigator as Navigator & {
          getBattery?: () => Promise<EventTarget & { charging: boolean }>;
        }
      ).getBattery?.();
      if (!manager || battery || dead) return;
      battery = manager;
      discharging = !manager.charging;
      manager.addEventListener(
        "chargingchange",
        () => {
          discharging = !manager.charging;
          for (const r of renderers.values()) r.setBattery(batteryActive());
        },
        { signal: abort.signal },
      );
      for (const r of renderers.values()) r.setBattery(batteryActive());
    } catch {
      /* Battery status is unavailable in this frame. */
    }
  }
  // A stream without a URL (srcObject) is identified by the object itself, so a new stream is a new source.
  const streams = new WeakMap<object, string>();
  let streamCount = 0;
  const sourceOf = (v: HTMLVideoElement) => {
    const stream = v.srcObject;
    if (stream) {
      let id = streams.get(stream);
      if (!id) streams.set(stream, (id = `stream:${++streamCount}`));
      return id;
    }
    return v.currentSrc || v.src || "";
  };
  /** The renderer's engine suggestion, unless it was dismissed for this video and source. */
  function suggestion(v: HTMLVideoElement, r: VideoRenderer): Algorithm | undefined {
    const engine = r.diagnostics.recommend,
      seen = dismissed.get(v);
    return engine && !(seen && seen.engine === engine && seen.source === sourceOf(v)) ? engine : undefined;
  }
  function badge(): BadgeState {
    if (!active || !site) return "idle";
    const states = [...renderers.values()].map((r) => r.diagnostics.state);
    if (prefs.paused) return usable().length ? "paused" : "idle";
    // The suggestion only marks "ON": a paused or failing state never shows it (see the worker's badge).
    if ([...renderers].some(([v, r]) => r.diagnostics.state === "active" && suggestion(v, r))) return "suggest";
    if (states.includes("active")) return "active";
    if (states.includes("unavailable")) return "unavailable";
    return "idle";
  }
  function report(now = false) {
    clearTimeout(reportTimer);
    const send = () => {
      const state = badge();
      if (state === reported) return;
      reported = state;
      void tell({ type: "webscaly:report", state });
    };
    if (now) send();
    else reportTimer = setTimeout(send, 300);
  }
  function clear() {
    revision++;
    renderers.forEach((r) => r.dispose());
    renderers.clear();
  }
  function deactivate() {
    active = false;
    site = null;
    unanswered = 0;
    retryAt = 0;
    discoveryEpoch++;
    clear();
    observer.disconnect();
    roots.clear();
    videos.clear();
    shadowHosts.clear();
    hostQueue.length = 0;
    shadowCursor = 0;
    clearTimeout(timer);
    timer = undefined;
    clearInterval(heartbeat);
    heartbeat = undefined;
    report(true);
  }
  /**
   * Enhancement was turned back on (Enhance, or the global pause lifted): a video that kept playing in the
   * meantime is picked up at once. Every known root (the document and each open shadow root) is walked again
   * and the page is scanned now instead of waiting for a new media event.
   */
  function rescan() {
    if (!active || dead) return;
    discoveryEpoch++;
    if (!roots.has(document)) discover(document);
    for (const root of [...roots]) discover(root);
    clearTimeout(timer);
    timer = undefined;
    void scan().catch(() => deactivate());
  }
  /** Whether renderers should exist at all (a disabled site keeps them only for its toolbar). */
  const wanted = () =>
    !!site && !prefs.paused && (site.settings.enabled || site.settings.controls);
  const enhancing = () => !!site && !prefs.paused && site.settings.enabled;
  async function scan() {
    if (!active || dead) return;
    if (!chrome.runtime?.id) {
      destroy();
      return;
    }
    if (!site || (Date.now() - authorizedAt > AUTH_TTL && videos.size > 0)) {
      if (Date.now() >= retryAt) {
        const version = ++revision,
          answer = await authorize();
        if (version !== revision || !active || dead) return;
        if (answer === "denied") {
          deactivate();
          return;
        }
        if (answer === "unknown") noAnswer();
      }
      // A short silence keeps the last approval; a long one, or no approval yet, waits.
      if (!site || unanswered >= 3) return;
    }
    if (!wanted()) {
      clear();
      report();
      return;
    }
    const current = site!;
    for (const v of videos) if (!v.isConnected) videos.delete(v);
    const detached = [...roots].filter(
      (root) => root instanceof ShadowRoot && !root.host.isConnected,
    );
    if (detached.length) {
      detached.forEach((root) => roots.delete(root));
      observer.disconnect();
      for (const root of roots)
        observer.observe(root, { childList: true, subtree: true });
    }
    const selected = new Set(selection());
    for (const [v, r] of renderers)
      if (!selected.has(v) || !r.view.host.isConnected) {
        r.dispose();
        renderers.delete(v);
      }
    for (const video of selected) {
      if (renderers.has(video)) continue;
      const r = new VideoRenderer(
        video,
        current.settings,
        (p) => chrome.runtime.getURL(p),
        (_s, patch) => {
          void tell({
            type: "webscaly:site",
            origin: current.origin,
            patch,
          });
        },
        { onState: () => report(), levels: () => prefs.levels, prompt: () => prefs.slowdownPrompt },
      );
      renderers.set(video, r);
      r.setBattery(batteryActive());
      void r.configure(current.settings);
    }
    report();
  }
  function apply() {
    if (!site) return;
    if (!wanted()) clear();
    else
      for (const r of renderers.values()) {
        r.setBattery(batteryActive());
        void r.configure(site.settings);
      }
    schedule();
    report();
  }
  function schedule() {
    if (!active || dead || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void scan().catch(() => deactivate());
    }, 180);
  }
  function activate() {
    if (dead) return;
    if (!active) {
      active = true;
      discover(document);
      heartbeat = setInterval(() => {
        if (!chrome.runtime?.id) {
          destroy();
          return;
        }
        if (document.hidden) return;
        checkShadowHosts();
        // Scroll can bring a tracked video into view; with none tracked there is nothing to scan.
        if (videos.size || renderers.size) schedule();
      }, 1800);
    }
    schedule();
  }
  /**
   * Custom players can attach their open shadow root after their host was observed. Each heartbeat checks
   * remembered hosts round-robin: at least HOSTS_PER_TICK, and more while under the time budget, so a page
   * with thousands of custom elements is covered in a few ticks without a long task. A host is forgotten
   * once its root is known or it is gone.
   */
  function checkShadowHosts() {
    const deadline = performance.now() + HOST_BUDGET_MS,
      total = hostQueue.length;
    for (let checked = 0; checked < total && hostQueue.length; checked++) {
      if (checked >= HOSTS_PER_TICK && performance.now() > deadline) break;
      if (shadowCursor >= hostQueue.length) shadowCursor = 0;
      const host = hostQueue[shadowCursor],
        root = host.shadowRoot;
      if (host.isConnected && !root) {
        shadowCursor++;
        continue;
      }
      if (host.isConnected && root && !roots.has(root)) discover(root);
      // Done with this host: swap-remove it (order does not matter for a round-robin).
      hostQueue[shadowCursor] = hostQueue[hostQueue.length - 1];
      hostQueue.pop();
      shadowHosts.delete(host);
    }
  }
  async function refresh() {
    const version = ++revision,
      answer = await authorize();
    if (version !== revision || dead) return;
    if (answer === "denied") {
      deactivate();
      return;
    }
    activate();
    reported = "idle";
    if (answer === "allowed") apply();
    else noAnswer();
  }
  const primary = () =>
    [...renderers.values()].find((r) => r.diagnostics.state === "active") ??
    [...renderers.values()][0];
  const receiver = (
    m: { type?: string; action?: string; value?: unknown },
    sender: chrome.runtime.MessageSender,
    reply: (v: unknown) => void,
  ) => {
    if (sender.id !== chrome.runtime.id) return;
    if (m.type === "webscaly:invalidate") {
      // Only a revoked scope that covers this frame (or its page) stops it; other websites keep enhancing.
      if (invalidates(m as { scopes?: unknown; all?: unknown }, location.origin)) deactivate();
      reply({ ok: true });
    }
    if (m.type === "webscaly:resync") {
      // The worker started this tab's badge over (navigation): report the current state again.
      reported = "idle";
      report(true);
      reply({ ok: true });
    }
    if (m.type === "webscaly:refresh") {
      void refresh().catch(() => deactivate());
      reply({ ok: true });
    }
    if (m.type === "webscaly:action") {
      const r = primary();
      if (!r) {
        reply({ ok: false });
        return;
      }
      if (m.action === "snapshot")
        void r
          .snapshot()
          .then((blob) => {
            if (blob) download(blob, location.hostname);
            r.toast({ key: blob ? "toast_snapshot_saved" : "toast_snapshot_unavailable" });
          })
          .catch(() => r.toast({ key: "toast_snapshot_unavailable" }));
      if (m.action === "original" && typeof m.value === "boolean")
        r.setOriginal(m.value);
      // The popup's × on an engine suggestion: hidden (and the badge back to ON) for these videos' sources.
      if (m.action === "dismiss-suggestion") {
        for (const [v, renderer] of renderers) {
          const engine = suggestion(v, renderer);
          if (engine) dismissed.set(v, { source: sourceOf(v), engine });
        }
        report(true);
      }
      // Toasts arrive as message keys and are shown in this page's interface language.
      const toast = m.value as { key?: unknown; params?: unknown } | undefined;
      if (m.action === "toast" && typeof toast?.key === "string" && toast.key.startsWith("toast_"))
        r.toast({ key: toast.key as Key, params: toastParams(toast.params) });
      reply({ ok: true });
    }
    if (m.type === "webscaly:status") {
      // Video embeds (YouTube, Vimeo, Dailymotion, JW and similar) allow fullscreen; ads, maps and
      // comment widgets usually do not, and must not be presented as players that need access.
      const embeds = [
        ...new Set(
          Array.from(document.querySelectorAll("iframe"))
            .filter((f) => {
              const r = f.getBoundingClientRect();
              return (
                !f.src.startsWith("chrome-extension:") &&
                (f.allowFullscreen || /\bfullscreen\b/.test(f.allow)) &&
                r.width >= 240 &&
                r.height >= 120 &&
                r.bottom > 0 &&
                r.right > 0 &&
                r.top < innerHeight &&
                r.left < innerWidth
              );
            })
            .map((f) => {
              try {
                return new URL(f.src, location.href).origin;
              } catch {
                return "";
              }
            })
            .filter((o) => o.startsWith("http")),
        ),
      ].slice(0, 5);
      reply({
        origin: globalThis.origin,
        videos: usable().length,
        hiddenVideos: [...videos].filter((v) => !visible(v)).length,
        previews: [...videos].filter((v) => !renderers.has(v) && visible(v) && preview(v)).length,
        renderers: [...renderers].map(([v, r]) => ({ ...r.diagnostics, recommend: suggestion(v, r) })),
        embeds,
        paused: prefs.paused,
      });
    }
  };
  chrome.runtime.onMessage.addListener(receiver);
  // Settings and preference edits apply locally from the storage event; site
  // removal also invalidates through the worker before access is revoked.
  const storage = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (area !== "local" || !changes.webscalyConfig) return;
    configEpoch++;
    if (!active || !site) return;
    const value = changes.webscalyConfig.newValue as
      | { sites?: { origin?: unknown; subdomains?: unknown; settings?: unknown }[]; preferences?: unknown }
      | undefined;
    const origin = site.origin,
      profile = Array.isArray(value?.sites)
        ? value.sites.find((s) => s?.origin === origin)
        : undefined;
    if (!profile) {
      deactivate();
      return;
    }
    const was = wanted(),
      wasEnhancing = enhancing();
    site = {
      origin,
      subdomains: profile.subdomains === true,
      settings: normalizeSettings(profile.settings),
    };
    prefs = normalizePreferences(value?.preferences);
    setLocale(resolveLocale(prefs.language));
    void watchBattery();
    apply();
    // Enhance turning on rescans even when the toolbar alone already kept the page watched.
    if ((!was && wanted()) || (!wasEnhancing && enhancing())) rescan();
  };
  chrome.storage.onChanged.addListener(storage);
  function destroy() {
    dead = true;
    deactivate();
    abort.abort();
    try {
      chrome.runtime.onMessage.removeListener(receiver);
      chrome.storage.onChanged.removeListener(storage);
    } catch {
      /* The extension context is already gone; its listeners went with it. */
    }
    globalThis.__webscalyContent = undefined;
  }
  globalThis.__webscalyContent = {
    activate: () => {
      void refresh().catch(() => deactivate());
    },
    destroy,
  };
  for (const event of ["loadeddata", "play"])
    document.addEventListener(event, schedule, {
      capture: true,
      signal: abort.signal,
    });
  document.addEventListener("visibilitychange", schedule, {
    signal: abort.signal,
  });
  window.addEventListener(
    "pagehide",
    (e) => {
      if (e.persisted) deactivate();
      else destroy();
    },
    { signal: abort.signal },
  );
  window.addEventListener(
    "pageshow",
    (e) => {
      if (e.persisted) void refresh().catch(() => deactivate());
    },
    { signal: abort.signal },
  );
  void refresh().catch(() => deactivate());
}
