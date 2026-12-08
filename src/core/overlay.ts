import type { Settings } from "../shared/settings-core";
import { ALGORITHM_LABELS, MULTIPLIERS, QUALITY_LABELS } from "../shared/settings-core";
import { getLocale, resolveParams, subscribeLocale, t as tr, type Key, type Msg } from "../shared/i18n";
import { setRich } from "../shared/i18n-dom";
import { adaptiveText } from "../shared/status-text";
import type { Diagnostics } from "../shared/player-status";
import interMedium from "@fontsource/inter/files/inter-latin-500-normal.woff2";
import interSemibold from "@fontsource/inter/files/inter-latin-600-normal.woff2";
import { cueText } from "./cue-text";
export type { Diagnostics } from "../shared/player-status";

const FONT = "WebScaly Inter";
let fontsRequested = false;
/**
 * The HUD and toasts render on other websites. Inter is registered from the
 * bundled font bytes under a private family name: nothing is fetched (so the
 * page's font CSP does not apply) and page styles cannot pick it up by accident.
 * Extension pages built by Vite receive a same-origin URL instead of bytes.
 */
function loadFonts() {
  if (fontsRequested || typeof FontFace !== "function") return;
  fontsRequested = true;
  for (const [source, weight] of [
    [interMedium, "500"],
    [interSemibold, "600"],
  ] as const) {
    const data = source as unknown as string | Uint8Array<ArrayBuffer>;
    const face = new FontFace(
      FONT,
      typeof data === "string" ? `url(${data})` : data,
      { weight },
    );
    void face
      .load()
      .then((loaded) => document.fonts.add(loaded))
      .catch(() => {});
  }
}

export interface OverlayActions {
  toggle: () => void;
  change: (patch: Partial<Settings>, commit?: boolean) => void;
  original: (on: boolean) => void;
  snapshot: () => void;
  /** Inspection loupe: [centre x, centre y (0–1 of the picture), radius (fraction of its height), zoom], or off. */
  loupe?: (state: [number, number, number, number] | undefined) => void;
}
/**
 * Where a picture of `width` × `height` pixels is drawn inside a box under CSS object-fit (centred, as the
 * default object-position): the offset and size of the drawn picture in the box's own units.
 */
export function pictureBox(boxWidth: number, boxHeight: number, width: number, height: number, fit: string) {
  if (fit === "fill" || !width || !height || !boxWidth || !boxHeight) return { x: 0, y: 0, width: boxWidth, height: boxHeight };
  const scale = fit === "cover" ? Math.max(boxWidth / width, boxHeight / height) : Math.min(boxWidth / width, boxHeight / height);
  const w = width * scale,
    h = height * scale;
  return { x: (boxWidth - w) / 2, y: (boxHeight - h) / 2, width: w, height: h };
}
/** Loupe zoom steps; the toolbar button cycles off → 2× → 4× → off. */
export const LOUPE_STEPS = [0, 2, 4] as const;
/** Loupe radius on screen (CSS pixels). */
const LOUPE_RADIUS = 84;
type Role = "toolbar" | "compare";
/**
 * A UUID-shaped token for the UI frames. crypto.randomUUID exists only in
 * secure contexts, and WebScaly also runs on plain http:// pages.
 */
function randomToken() {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export type Layout = "player" | "preview";
const IDLE_MS = 2600;
const STYLE = `
:host{position:absolute;display:block;pointer-events:none!important;z-index:auto;
  --panel:#101820e8;--line:#34414d;--text:#e5edf4;--dim:#9aafbd;--accent:#79dfbd;
  color:var(--text);font:500 11px/1.35 "WebScaly Inter",Inter,"Segoe UI",system-ui,sans-serif;
  font-variant-numeric:tabular-nums}
canvas{width:100%;height:100%;pointer-events:none!important;display:none;background:#000}
.hud{position:absolute;left:10px;top:10px;min-width:176px;padding:8px 10px 9px;background:var(--panel);
  border:1px solid var(--line);border-radius:10px;display:grid;gap:5px;pointer-events:none!important;
  box-shadow:0 8px 24px -12px #000}
.hud .title{display:flex;justify-content:space-between;gap:12px;font-weight:600;letter-spacing:.2px}
.hud .title b{color:var(--accent);font-weight:600}
.hud dl{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;margin:0}
.hud dt{color:var(--dim)}
.hud dd{margin:0;text-align:right}
.hud .budget{height:4px;border-radius:2px;background:#ffffff1f;overflow:hidden}
.hud .budget i{display:block;height:100%;background:var(--accent);border-radius:2px}
.hud .note{color:#ddc48d;font-size:11px}
/* Mini FPS counter: a frosted pill in the top-left corner, placed clear of the HUD, the comparison labels, the
   controls and toasts. Tabular figures keep its width steady as the numbers change. Every text property is set:
   page styles on the host must never restyle it. */
.fps{position:absolute;left:10px;top:10px;display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;
  padding:3px 10px 3px 9px;border-radius:999px;background:#0b1117b3;border:1px solid #ffffff24;
  -webkit-backdrop-filter:blur(10px) saturate(1.4);backdrop-filter:blur(10px) saturate(1.4);
  box-shadow:0 2px 10px #00000059,inset 0 1px 0 #ffffff12;color:#dfe7ee;
  font:500 11px/1.35 "WebScaly Inter",Inter,"Segoe UI",system-ui,sans-serif;font-style:normal;letter-spacing:.15px;
  text-transform:none;text-decoration:none;text-shadow:none;white-space:nowrap;
  font-variant-numeric:tabular-nums;font-feature-settings:"tnum" 1;
  pointer-events:none!important;user-select:none;transition:top .16s ease,border-color .2s ease}
.fps b{color:#fff;font-weight:600}
/* Interpolating: an accent dot and border, and the shown rate in the accent; passthrough stays neutral. */
.fps[data-fg]{border-color:#79dfbd59}
.fps[data-fg]::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--accent);
  box-shadow:0 0 0 2px #79dfbd33,0 0 6px #79dfbd99}
.fps[data-fg] b{color:var(--accent)}
.divider{position:absolute;top:0;width:0;pointer-events:none!important}
/* A bright core with a dark outline and soft shadow: visible over a bright sky and a night scene alike. */
.divider .line{position:absolute;top:0;bottom:0;left:-1px;width:2px;background:#fff;pointer-events:none!important;
  box-shadow:0 0 0 1px #000000a6,0 0 6px #00000073}
/* Pill badges flanking the line. Every text property is set here: page styles on the host element must
   never turn them italic, uppercase or spaced. A badge fades out when its side is narrower than the badge. */
.divider .badge{position:absolute;top:12px;box-sizing:border-box;padding:3px 9px;border-radius:999px;
  font:600 11px/1.35 "WebScaly Inter",Inter,"Segoe UI",system-ui,sans-serif;font-style:normal;letter-spacing:.2px;
  text-transform:none;text-decoration:none;text-shadow:none;white-space:nowrap;pointer-events:none!important;
  background:#0b1117e0;border:1px solid #ffffff47;box-shadow:0 2px 8px #0009;color:#fff;transition:opacity .16s ease}
.divider .before{right:10px}
.divider .after{left:10px;color:var(--accent);border-color:#79dfbd73}
.divider .badge.gone{opacity:0}
/* The only interactive part drawn on the page: the pill handle. The line, the badges and the overlay let
   pointer events through to the player. */
.divider .grip{position:absolute;top:50%;left:0;width:30px;height:46px;box-sizing:border-box;transform:translate(-50%,-50%);
  display:grid;place-items:center;border-radius:15px;background:#0b1117e6;border:1.5px solid #fff;color:#fff;
  box-shadow:0 0 0 1px #000000a6,0 4px 14px #000000b3;cursor:ew-resize;touch-action:none;outline:none;
  pointer-events:auto!important;transition:transform .12s ease,background-color .12s ease,border-color .12s ease,color .12s ease}
.divider .grip svg{width:20px;height:14px;display:block}
.divider .grip:hover{background:#15212be8;border-color:var(--accent);color:var(--accent)}
.divider .grip[data-active]{transform:translate(-50%,-50%) scale(1.08);border-color:var(--accent);color:var(--accent)}
.divider .grip:focus-visible{box-shadow:0 0 0 1px #000000a6,0 0 0 4px #79dfbd8c}
.captions{position:absolute;left:0;right:0;bottom:24px;text-align:center;pointer-events:none!important;padding:0 5%}
.captions span{display:inline-block;max-width:100%;padding:.08em .35em;background:#000c;color:#fff;
  font:400 1em/1.3 Arial,"Helvetica Neue",Helvetica,sans-serif;white-space:pre-line;text-shadow:none}
.toast{position:absolute;left:50%;top:14px;transform:translate(-50%,-6px);padding:6px 11px;border-radius:7px;
  background:var(--panel);border:1px solid var(--line);font-weight:500;white-space:nowrap;opacity:0;
  transition:opacity .18s ease,transform .18s ease;pointer-events:none}
.toast.show{opacity:1;transform:translate(-50%,0)}
.toast b{color:var(--accent);font-weight:600}
[hidden]{display:none!important}
@media (prefers-reduced-motion:reduce){.toast,.divider .badge,.divider .grip,.fps{transition:none}}`;

export class PlayerOverlay {
  readonly host = document.createElement("webscaly-player");
  canvas = document.createElement("canvas");
  private hud = document.createElement("output");
  private divider = document.createElement("div");
  private toastNode = document.createElement("div");
  private unsubscribeLocale?: () => void;
  private lastHud?: Diagnostics;
  /** The mini FPS counter (Settings: "Show FPS counter"); text only, never interactive. */
  private fpsNode = document.createElement("div");
  private lastFps?: Diagnostics;
  private captions = document.createElement("div");
  private frames = new Map<Role, HTMLIFrameElement>();
  private ready = new Set<HTMLIFrameElement>();
  private sizes = new Map<Role, [number, number]>();
  private token = randomToken();
  private settings: Settings;
  private abort = new AbortController();
  private tick: ReturnType<typeof setInterval>;
  private frame = 0;
  private awake = true;
  private hovered = false;
  private focused = false;
  private sleepTimer?: ReturnType<typeof setTimeout>;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private rect?: DOMRect;
  private canvasShown = false;
  private announcedWidth = 0;
  private restoreVideoStyle: string | null = null;
  private resize: ResizeObserver;
  private grip = document.createElement("i");
  private badges = { before: document.createElement("span"), after: document.createElement("span") };
  private dragging?: number;
  /** Arrow-key moves are applied at once and saved once the keys rest. */
  private keyCommit?: ReturnType<typeof setTimeout>;
  /** Loupe zoom (0 = off); transient view state, never saved. */
  private loupeZoom = 0;
  private loupePoint?: [number, number];
  private loupeFrame = 0;
  constructor(
    readonly video: HTMLVideoElement,
    settings: Settings,
    private actions: OverlayActions,
    private asset: (p: string) => string,
    private mode: Layout = "player",
  ) {
    this.settings = settings;
    this.host.dataset.layout = mode;
    loadFonts();
    const shadow = this.host.attachShadow({ mode: "open" }),
      style = document.createElement("style");
    style.textContent = STYLE;
    this.hud.className = "hud";
    this.hud.setAttribute("aria-live", "off");
    this.fpsNode.className = "fps";
    this.fpsNode.setAttribute("aria-hidden", "true");
    this.fpsNode.hidden = true;
    this.divider.className = "divider";
    const line = document.createElement("i");
    line.className = "line";
    this.badges.before.className = "badge before";
    this.badges.after.className = "badge after";
    this.grip.className = "grip";
    // A slider for keyboard and assistive technology: Left/Right (Shift for larger steps), Home and End.
    this.grip.tabIndex = 0;
    this.grip.setAttribute("role", "slider");
    this.grip.setAttribute("aria-valuemin", "0");
    this.grip.setAttribute("aria-valuemax", "100");
    this.grip.setAttribute("aria-orientation", "horizontal");
    this.grip.innerHTML =
      '<svg viewBox="0 0 20 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 2.5 2.5 7 7 11.5M13 2.5 17.5 7 13 11.5"/></svg>';
    this.divider.append(line, this.badges.before, this.badges.after, this.grip);
    this.relabel();
    // Text drawn on the page follows the interface language, without rebuilding anything.
    this.unsubscribeLocale = subscribeLocale(() => this.relabel());
    this.toastNode.className = "toast";
    this.toastNode.setAttribute("role", "status");
    // The browser draws native <track> captions inside the video, under the
    // enhanced picture, so they are drawn again here while that picture shows.
    this.captions.className = "captions";
    this.captions.setAttribute("aria-hidden", "true");
    this.captions.hidden = true;
    this.captions.append(document.createElement("span"));
    shadow.append(
      style,
      this.canvas,
      this.divider,
      this.captions,
      this.hud,
      this.fpsNode,
      this.toastNode,
    );
    video.insertAdjacentElement("afterend", this.host);
    const opts = { signal: this.abort.signal },
      passive = { ...opts, passive: true, capture: true };
    const tracks = video.textTracks,
      watched = new WeakSet<TextTrack>(),
      watch = () => {
        for (const t of Array.from(tracks ?? []))
          if (!watched.has(t)) {
            watched.add(t);
            t.addEventListener("cuechange", () => this.syncCaptions(), opts);
          }
        this.syncCaptions();
      };
    for (const event of ["addtrack", "removetrack", "change"])
      tracks?.addEventListener(event, watch, opts);
    watch();
    window.addEventListener("message", this.receive, opts);
    document.addEventListener("scroll", () => this.requestLayout(), passive);
    window.addEventListener("resize", () => this.requestLayout(), opts);
    document.addEventListener(
      "fullscreenchange",
      () => {
        if (!document.fullscreenElement && this.restoreVideoStyle !== null) {
          this.video.style.cssText = this.restoreVideoStyle;
          this.restoreVideoStyle = null;
        }
        this.requestLayout();
      },
      opts,
    );
    // Auto-hide follows pointer activity over the video, like native player chrome.
    document.addEventListener("pointermove", this.pointer, passive);
    this.watchGrip(opts);
    for (const event of ["play", "pause"])
      video.addEventListener(event, () => this.wake(), opts);
    this.resize = new ResizeObserver(() => this.requestLayout());
    this.resize.observe(video);
    // Position can change without a resize (page reflow); a light safety tick catches it.
    this.tick = setInterval(() => this.layout(), 500);
    this.update(settings);
    this.wake();
  }
  private pointer = (e: PointerEvent) => {
    const r = this.rect;
    const inside =
      !!r &&
      e.clientX >= r.left &&
      e.clientX <= r.right &&
      e.clientY >= r.top &&
      e.clientY <= r.bottom;
    if (inside) this.wake();
    // The loupe only reads the pointer position (passive listener): every click still reaches the player.
    if (this.loupeZoom) {
      this.loupePoint = inside ? [e.clientX, e.clientY] : undefined;
      if (!this.loupeFrame) this.loupeFrame = requestAnimationFrame(() => this.sendLoupe());
    }
  };
  /** The drawn picture inside the player, in client coordinates (object-fit letterboxing excluded). */
  private picture() {
    const r = this.rect ?? this.video.getBoundingClientRect();
    const box = pictureBox(r.width, r.height, this.canvas.width, this.canvas.height, this.canvas.style.objectFit || "contain");
    return { left: r.left + box.x, top: r.top + box.y, width: box.width, height: box.height, rect: r };
  }
  private sendLoupe() {
    this.loupeFrame = 0;
    const point = this.loupePoint;
    // A released (parked) video hides its canvas: turning the loupe on still wakes the renderer, with a
    // lens of radius 0 until the canvas is shown again and the pointer position can be measured.
    if (!this.canvasShown) {
      this.actions.loupe?.(this.loupeZoom ? [0.5, 0.5, 0, this.loupeZoom] : undefined);
      return;
    }
    if (!this.loupeZoom || !point) {
      this.actions.loupe?.(undefined);
      return;
    }
    const p = this.picture(),
      inset = this.video.controls ? 72 : 0;
    const u = (point[0] - p.left) / p.width,
      v = (point[1] - p.top) / p.height;
    // Outside the picture, or over the native control band (never covered by the canvas), there is nothing to magnify.
    if (u < 0 || u > 1 || v < 0 || v > 1 || point[1] > p.rect.bottom - inset) {
      this.actions.loupe?.(undefined);
      return;
    }
    this.actions.loupe?.([u, v, Math.min(0.4, LOUPE_RADIUS / Math.max(1, p.height)), this.loupeZoom]);
  }
  /** Cycles the loupe off → 2× → 4× → off (toolbar button). */
  cycleLoupe() {
    const i = LOUPE_STEPS.indexOf(this.loupeZoom as (typeof LOUPE_STEPS)[number]);
    this.loupeZoom = LOUPE_STEPS[(i + 1) % LOUPE_STEPS.length];
    this.host.dataset.loupe = String(this.loupeZoom);
    this.sendLoupe();
    this.sendState();
  }
  get loupe() {
    return this.loupeZoom;
  }
  /**
   * Dragging the split line. Only real (trusted) pointer input on the narrow grip is accepted; the grip
   * captures that pointer for the drag, so the player never sees it, and nothing else on the page changes
   * hit-testing. Moves update the split live without saving; releasing saves it once.
   */
  private watchGrip(opts: AddEventListenerOptions) {
    const g = this.grip;
    const at = (e: PointerEvent) => {
      const p = this.picture();
      return Math.min(1, Math.max(0, (e.clientX - p.left) / Math.max(1, p.width)));
    };
    const labels = () => g.toggleAttribute("data-active", this.dragging !== undefined);
    // The split before the drag: a cancelled drag goes back to it (moves update the settings live).
    let before = this.settings.split;
    g.addEventListener(
      "pointerdown",
      (e) => {
        if (!e.isTrusted || e.button !== 0 || this.dragging !== undefined) return;
        e.preventDefault();
        e.stopPropagation();
        g.setPointerCapture(e.pointerId);
        before = this.settings.split;
        this.dragging = e.pointerId;
        labels();
        this.wake();
      },
      opts,
    );
    g.addEventListener(
      "pointermove",
      (e) => {
        if (!e.isTrusted || e.pointerId !== this.dragging) return;
        e.stopPropagation();
        this.actions.change({ split: at(e) }, false);
      },
      opts,
    );
    const end = (e: PointerEvent) => {
      if (e.pointerId !== this.dragging) return;
      this.dragging = undefined;
      labels();
      if (e.isTrusted && e.type === "pointerup") {
        e.stopPropagation();
        this.actions.change({ split: at(e) }, true);
      } else this.actions.change({ split: before }, true);
    };
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"] as const)
      g.addEventListener(event, end, opts);
    // A click on the grip ends a drag; it must not reach the player (play/pause on click).
    g.addEventListener("click", (e) => e.stopPropagation(), opts);
    // Arrow keys move the split while the handle has focus. They never reach the player (which would seek or
    // change the volume) and never scroll the page.
    g.addEventListener(
      "keydown",
      (e) => {
        if (!e.isTrusted) return;
        const step = e.shiftKey ? 0.1 : 0.02,
          current = this.settings.split;
        const next =
          e.key === "ArrowLeft" || e.key === "ArrowDown"
            ? current - step
            : e.key === "ArrowRight" || e.key === "ArrowUp"
              ? current + step
              : e.key === "Home"
                ? 0
                : e.key === "End"
                  ? 1
                  : undefined;
        if (next === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        const split = Math.round(Math.min(1, Math.max(0, next)) * 1000) / 1000;
        this.wake();
        this.actions.change({ split }, false);
        clearTimeout(this.keyCommit);
        this.keyCommit = setTimeout(() => this.actions.change({ split: this.settings.split }, true), 400);
      },
      opts,
    );
    g.addEventListener("keyup", (e) => {
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) e.stopPropagation();
    }, opts);
  }
  /**
   * Places the split line over the drawn picture (object-fit letterboxing included) and fades out a badge whose
   * side of the picture is narrower than the badge, so a label is never clipped or drawn outside the video.
   */
  private placeDivider() {
    const split = this.settings.split,
      r = this.rect;
    this.grip.setAttribute("aria-valuenow", String(Math.round(split * 100)));
    let width = 0;
    if (!r || !r.width) this.divider.style.left = `${split * 100}%`;
    else {
      const box = pictureBox(r.width, r.height, this.canvas.width, this.canvas.height, this.canvas.style.objectFit || "contain");
      this.divider.style.left = `${((box.x + split * box.width) / r.width) * 100}%`;
      width = box.width;
    }
    // 10 px from the line and at least 6 px clear of the picture's edge.
    const room = (badge: HTMLElement, side: number) => !width || badge.offsetWidth + 16 <= side;
    this.badges.before.classList.toggle("gone", !room(this.badges.before, split * width));
    this.badges.after.classList.toggle("gone", !room(this.badges.after, (1 - split) * width));
  }
  private wake() {
    this.awake = true;
    clearTimeout(this.sleepTimer);
    this.sleepTimer = setTimeout(() => {
      this.awake = false;
      this.applyVisibility();
    }, IDLE_MS);
    this.applyVisibility();
  }
  private get controlsVisible() {
    return this.awake || this.hovered || this.focused || this.video.paused;
  }
  private applyVisibility() {
    const show = this.controlsVisible;
    for (const f of this.frames.values()) {
      // Opacity only: the small frame stays hit-testable so hovering reveals it.
      f.style.opacity = show ? "1" : "0";
    }
  }
  private receive = (e: MessageEvent) => {
    const role = [...this.frames].find(
      ([, f]) => f.contentWindow === e.source,
    )?.[0];
    if (
      !role ||
      e.origin !== new URL(this.asset("ui-frame.html"), location.href).origin ||
      e.data?.token !== this.token ||
      e.data?.type !== "webscaly:ui"
    )
      return;
    const m = e.data,
      frame = this.frames.get(role)!;
    if (m.action === "ready") {
      this.ready.add(frame);
      this.sendState();
      return;
    }
    if (m.action === "size") {
      const w = Number(m.value?.width),
        h = Number(m.value?.height);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0)
        this.sizes.set(role, [Math.ceil(w), Math.ceil(h)]);
      this.layout();
      return;
    }
    if (m.action === "hover" || m.action === "focus") {
      if (m.action === "hover") this.hovered = m.value === true;
      else this.focused = m.value === true;
      this.wake();
      return;
    }
    this.wake();
    if (role === "toolbar") {
      if (m.action === "toggle") this.actions.toggle();
      if (m.action === "compare")
        this.actions.change({ comparison: !this.settings.comparison });
      if (m.action === "hud") this.actions.change({ hud: !this.settings.hud });
      if (m.action === "fps") this.actions.change({ fpsCounter: !this.settings.fpsCounter });
      if (m.action === "framegen") {
        // Off → 2× → 3× → 4× → Off, confirmed on the video (useful in fullscreen, where the popup is out of reach).
        const next = MULTIPLIERS[(MULTIPLIERS.indexOf(this.settings.frameGen) + 1) % MULTIPLIERS.length];
        this.actions.change({ frameGen: next });
        this.toast({ key: "toast_frame_gen", params: { value: next > 1 ? `${next}×` : tr("toolbar_frame_gen_off") } });
      }
      if (m.action === "quality" && Object.hasOwn(QUALITY_LABELS, m.value))
        this.actions.change({ quality: m.value });
      if (m.action === "engine" && Object.hasOwn(ALGORITHM_LABELS, m.value))
        this.actions.change({ algorithm: m.value });
      if (m.action === "original" && typeof m.value === "boolean")
        this.actions.original(m.value);
      if (m.action === "snapshot") this.actions.snapshot();
      if (m.action === "fullscreen") this.fullscreen();
      if (m.action === "loupe") this.cycleLoupe();
    }
    if (
      role === "compare" &&
      m.action === "split" &&
      typeof m.value === "number" &&
      Number.isFinite(m.value) &&
      m.value >= 0 &&
      m.value <= 1 &&
      typeof m.commit === "boolean"
    )
      this.actions.change({ split: m.value }, m.commit);
  };
  /**
   * Only frames that have announced themselves receive state. A frame that was
   * just created, or just moved (which reloads it), still holds an about:blank
   * document in the page's own origin, and posting there with the extension's
   * origin as target makes the browser log an origin-mismatch error. The frame
   * asks for state with "ready" once its document is the extension page.
   */
  private sendState() {
    for (const [role, f] of this.frames) {
      if (!this.ready.has(f) || !f.isConnected) continue;
      // A frame the page moved has already reloaded into about:blank, which is in
      // the page's own origin; the next layout pass would notice the move, but a
      // settings change can arrive first. contentDocument is null for the
      // extension page on a normal website, and is that page's own document where
      // the host page is itself an extension page (settings preview), so only a
      // blank document is skipped.
      if (f.contentDocument?.URL === "about:blank") {
        this.ready.delete(f);
        continue;
      }
      try {
        f.contentWindow?.postMessage(
          {
            type: "webscaly:state",
            token: this.token,
            role,
            settings: this.settings,
            state: this.host.dataset.state ?? "",
            reason: this.host.dataset.reason ?? "",
            fullscreen: !!document.fullscreenElement,
            loupe: this.loupeZoom,
            // Room for the controls; a small player gets a more compact toolbar.
            available: Math.max(0, Math.floor((this.rect?.width ?? 0) - 16)),
          },
          new URL(f.src).origin,
        );
      } catch {
        this.ready.delete(f);
      }
    }
  }
  private syncFrame(role: Role, enabled: boolean) {
    const previous = this.frames.get(role);
    if (!enabled) {
      if (previous) this.ready.delete(previous);
      previous?.remove();
      this.frames.delete(role);
      this.sizes.delete(role);
      return;
    }
    if (previous) return;
    const frame = document.createElement("iframe");
    frame.dataset.titleKey = role === "toolbar" ? "overlay_toolbar_title" : "overlay_compare_title";
    frame.title = tr(frame.dataset.titleKey as Key);
    frame.src =
      this.asset("ui-frame.html") +
      `#token=${this.token}&role=${role}&parent=${encodeURIComponent(globalThis.origin)}`;
    frame.style.cssText =
      "position:fixed!important;z-index:2147483646!important;border:0!important;background:transparent!important;color-scheme:dark;pointer-events:auto!important;transition:opacity .2s ease;width:0;height:0;";
    frame.setAttribute("allow", "");
    this.frames.set(role, frame);
    (document.fullscreenElement &&
    document.fullscreenElement.contains(this.video)
      ? document.fullscreenElement
      : document.body
    ).append(frame);
  }
  requestLayout() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.layout();
    });
  }
  layout() {
    const video = this.video,
      style = getComputedStyle(video),
      r = video.getBoundingClientRect();
    this.rect = r;
    if (Math.round(r.width) !== this.announcedWidth) {
      this.announcedWidth = Math.round(r.width);
      this.sendState();
    }
    // Keep the video's stacking level. A positive overlay level escapes an auto
    // media container and covers later JW/Vixcloud controls and captions.
    this.host.style.zIndex = style.zIndex;
    const visible =
      video.isConnected &&
      r.width >= 120 &&
      r.height > 0 &&
      style.visibility !== "hidden" &&
      style.display !== "none";
    const fullscreen = document.fullscreenElement,
      nativeFullscreen = fullscreen === video;
    this.host.style.display = visible && !nativeFullscreen ? "block" : "none";
    // offsetParent reports <body> when nothing else anchors the host, but an
    // unpositioned body is not a containing block: the host is then placed
    // against the initial containing block (the document's top left), not the
    // body's margin box.
    const parent = this.host.offsetParent as HTMLElement | null,
      anchor =
        parent === document.body && getComputedStyle(parent).position === "static"
          ? null
          : parent,
      p = anchor?.getBoundingClientRect();
    // offsetWidth is rounded; a ratio within 1% of 1 is rounding, not a transform.
    const ratio = (box: number, offset: number) =>
      offset && Math.abs(box / offset - 1) > 0.01 ? box / offset : 1;
    const sx = p && anchor ? ratio(p.width, anchor.offsetWidth) : 1,
      sy = p && anchor ? ratio(p.height, anchor.offsetHeight) : 1;
    this.host.style.left = `${
      anchor
        ? (r.left - p!.left) / sx + anchor.scrollLeft - anchor.clientLeft
        : r.left + scrollX
    }px`;
    this.host.style.top = `${
      anchor
        ? (r.top - p!.top) / sy + anchor.scrollTop - anchor.clientTop
        : r.top + scrollY
    }px`;
    this.host.style.width = `${r.width / sx}px`;
    this.host.style.height = `${r.height / sy}px`;
    this.canvas.style.objectFit = style.objectFit;
    this.canvas.style.objectPosition = style.objectPosition;
    this.placeDivider();
    // Chrome's native controls include a button row above the seek bar.
    // Reserve the complete band so enhancement cannot cover its upper buttons.
    const nativeControlsInset = video.controls ? 72 : 0;
    this.canvas.style.clipPath = nativeControlsInset
      ? `inset(0 0 ${nativeControlsInset}px 0)`
      : "";
    this.divider.style.bottom = `${nativeControlsInset}px`;
    // Native captions sit above the control band and scale with the picture.
    this.captions.style.bottom = `${nativeControlsInset ? nativeControlsInset + 8 : 24}px`;
    this.captions.style.fontSize = `${Math.round(Math.min(40, Math.max(14, r.height * 0.048)))}px`;
    const root =
      fullscreen?.contains(video) && !nativeFullscreen ? fullscreen : document.body;
    // Both controls live in the top band, clear of captions and native controls:
    // the toolbar at the top right, the comparison slider beside it, or below it
    // when the player is too narrow for both.
    const fit = (role: Role) => {
      // Until a frame reports its size it stays 1px: a hidden frame never lays out.
      const [w, h] = this.sizes.get(role) ?? [1, 1];
      return [Math.max(1, Math.min(w, r.width - 16)), h] as const;
    };
    const [toolbarWidth, toolbarHeight] = this.frames.has("toolbar")
      ? fit("toolbar")
      : [0, 0];
    // Toasts sit just below the top control band, never hidden behind it.
    let band = 0;
    for (const [role, f] of this.frames) {
      if (f.parentNode !== root) {
        // Moving an iframe reloads it; it must announce itself again.
        this.ready.delete(f);
        root.append(f);
      }
      const [width, h] = fit(role);
      f.style.display = visible && !nativeFullscreen ? "block" : "none";
      f.style.width = `${width}px`;
      f.style.height = `${h}px`;
      let left = r.right - width - 10,
        top = r.top + 10;
      if (role === "compare" && this.mode === "preview") {
        // A preview has no captions or native controls: the slider takes the
        // bottom edge and leaves the picture's top edge to the labels.
        left = r.left + (r.width - width) / 2;
        top = r.bottom - h - 10;
      } else if (role === "compare" && toolbarWidth) {
        const beside = left - toolbarWidth - 8,
          // The HUD occupies the top-left corner when it is shown.
          clear = r.left + 10 + (this.hud.hidden ? 0 : this.hud.offsetWidth + 8);
        if (beside >= clear) {
          left = beside;
          top += Math.max(0, (toolbarHeight - h) / 2);
        } else top += toolbarHeight + 6;
      }
      f.style.left = `${left}px`;
      f.style.top = `${top}px`;
      if (top < r.top + r.height / 2) band = Math.max(band, top - r.top + h);
    }
    // The badges sit just below the top control band; toasts go below them while the split is shown.
    const badgeTop = band ? band + 8 : 12;
    this.badges.before.style.top = this.badges.after.style.top = `${badgeTop}px`;
    this.toastNode.style.top = `${this.divider.hidden ? (band ? band + 8 : 14) : badgeTop + 30}px`;
    this.placeFps();
  }
  update(s: Settings) {
    this.settings = s;
    this.hud.hidden = !s.hud;
    this.divider.hidden = !s.comparison || !this.canvasShown;
    this.placeDivider();
    this.syncFrame("toolbar", s.controls);
    this.syncFrame("compare", s.comparison);
    this.sendState();
    this.layout();
    this.applyVisibility();
    this.renderFps();
  }
  status(d: Diagnostics) {
    const reason = d.state === "unavailable" ? (d.reason ?? "") : "";
    const changed = this.host.dataset.state !== d.state || (this.host.dataset.reason ?? "") !== reason;
    this.host.dataset.state = d.state;
    // Lets the toolbar show copy-protected playback neutrally (it is not a failure).
    if (reason) this.host.dataset.reason = reason;
    else delete this.host.dataset.reason;
    this.host.dataset.outputFps = String(d.outputFps);
    this.host.dataset.backend = d.backend ?? "";
    d.controlsAvailable = this.frames.size
      ? [...this.frames.values()].every((f) => this.ready.has(f))
      : undefined;
    if (!this.hud.hidden) this.renderHud(d);
    this.lastFps = d;
    this.renderFps();
    if (changed) this.sendState();
  }
  /**
   * "Original → Output fps" while frames are interpolated, otherwise "Output fps"; both measured from
   * presentation timestamps. Shown only over the enhanced picture.
   */
  private renderFps() {
    const d = this.lastFps,
      show = !!this.settings.fpsCounter && this.canvasShown && d?.state === "active";
    this.fpsNode.hidden = !show;
    if (!show || !d) return;
    const rate = (v: number) => (v > 0 ? String(Math.round(v)) : "–"),
      output = d.fps?.output ?? d.outputFps,
      original = d.fps?.original ?? d.sourceFps;
    const b = document.createElement("b");
    b.textContent = rate(output);
    const interpolating = d.frameGen?.state === "interpolating";
    if (interpolating) this.fpsNode.replaceChildren(`${rate(original)} → `, b, " fps");
    else this.fpsNode.replaceChildren(b, " fps");
    this.fpsNode.toggleAttribute("data-fg", interpolating);
    this.placeFps();
    this.host.dataset.fps = this.fpsNode.textContent ?? "";
  }
  /**
   * Keeps the FPS pill in the top-left corner but clear of everything else drawn there: the HUD, the comparison
   * labels, the toolbar and slider frames (on a narrow player) and a toast. Obstacles are taken top to bottom;
   * each one the pill would touch pushes it below. Only runs while the pill is shown.
   */
  private placeFps() {
    if (this.fpsNode.hidden) return;
    const base = this.host.getBoundingClientRect();
    if (!base.width) return;
    const shown = (e: Element | undefined) =>
      e && !(e as HTMLElement).hidden && e.isConnected && !e.classList.contains("gone");
    const obstacles = [
      shown(this.hud) && this.hud,
      !this.divider.hidden && shown(this.badges.before) && this.badges.before,
      !this.divider.hidden && shown(this.badges.after) && this.badges.after,
      this.toastNode.classList.contains("show") && this.toastNode,
      ...this.frames.values(),
    ]
      .filter((e): e is HTMLElement => !!e && (e as HTMLElement).style?.display !== "none")
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.width > 1 && r.height > 1)
      .map((r) => ({ left: r.left - base.left, right: r.right - base.left, top: r.top - base.top, bottom: r.bottom - base.top }))
      .sort((a, b) => a.top - b.top);
    const left = 10,
      width = this.fpsNode.offsetWidth || 72,
      height = this.fpsNode.offsetHeight || 20,
      gap = 6;
    let top = 10;
    for (const o of obstacles)
      if (o.right > left - gap && o.left < left + width + gap && o.top < top + height + gap && o.bottom > top - gap)
        top = o.bottom + gap;
    this.fpsNode.style.top = `${Math.round(top)}px`;
  }
  private renderHud(d: Diagnostics) {
    const budget = d.sourceFps > 0 ? 1000 / d.sourceFps : 0,
      share =
        d.gpuMs !== null && budget ? Math.min(100, (d.gpuMs / budget) * 100) : 0;
    // Every translated label goes through escape(): catalogs are text, never markup here.
    const row = (k: Key, v: string) => `<dt>${escape(tr(k))}</dt><dd>${v}</dd>`;
    const engine = Object.hasOwn(ALGORITHM_LABELS, d.algorithm) ? tr(`engine_${d.algorithm}` as Key) : d.algorithm;
    this.lastHud = d;
    this.hud.innerHTML = `<div class="title"><span>${escape(engine)}</span><b>${escape(d.backend || tr("hud_preparing"))}</b></div>
      <dl>${row("hud_size", escape(d.resolution || "—"))}${row("hud_source", `${d.sourceFps.toFixed(2)} fps`)}${row("hud_enhanced", `${d.outputFps.toFixed(1)} fps`)}${row("hud_gpu", d.gpuMs === null ? "—" : `${d.gpuMs.toFixed(2)} / ${budget ? budget.toFixed(1) : "—"} ms`)}${row("hud_skipped", String(d.dropped))}</dl>
      <div class="budget" role="meter" aria-label="${escape(tr("hud_budget"))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(share)}"><i style="width:${share.toFixed(1)}%"></i></div>
      ${d.adaptive ? `<div class="note">${escape(adaptiveText(d))}</div>` : ""}`;
  }
  /** Labels drawn on the page, in the current interface language. */
  private relabel() {
    this.host.lang = getLocale();
    this.badges.before.textContent = tr("overlay_original");
    this.badges.after.textContent = tr("overlay_enhanced");
    this.grip.setAttribute("aria-label", tr("toolbar_split"));
    // Another language changes the badges' widths.
    this.placeDivider();
    for (const frame of this.frames.values())
      if (frame.dataset.titleKey) frame.title = tr(frame.dataset.titleKey as Key);
    if (this.lastHud && !this.hud.hidden) this.renderHud(this.lastHud);
  }
  /** A short confirmation on the video; built from text nodes, never from markup. */
  toast(message: Msg) {
    setRich(this.toastNode, tr(message.key), resolveParams(message.params));
    this.toastNode.classList.add("show");
    this.placeFps();
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastNode.classList.remove("show");
      this.placeFps();
    }, 1800);
  }
  showCanvas(show: boolean) {
    if (show === this.canvasShown) return;
    this.canvasShown = show;
    this.canvas.style.display = show ? "block" : "none";
    this.renderFps();
    this.divider.hidden = !show || !this.settings.comparison;
    // The badges can only be measured while shown.
    this.placeDivider();
    this.syncCaptions();
    if (this.loupeZoom) this.sendLoupe();
  }
  /** Draws the cues of every showing caption or subtitle track over the enhanced picture. */
  private syncCaptions() {
    const lines: string[] = [];
    if (this.canvasShown)
      for (const track of Array.from(this.video.textTracks ?? []))
        if (
          track.mode === "showing" &&
          (track.kind === "captions" || track.kind === "subtitles")
        )
          for (const cue of Array.from(track.activeCues ?? [])) {
            const text = cueText(cue as VTTCue);
            if (text.trim()) lines.push(text.trim());
          }
    const text = lines.join("\n");
    this.captions.hidden = !text;
    this.captions.firstElementChild!.textContent = text;
  }
  resetCanvas() {
    const c = document.createElement("canvas");
    c.style.cssText = this.canvas.style.cssText;
    this.canvas.replaceWith(c);
    this.canvas = c;
    this.canvasShown = c.style.display === "block";
    this.layout();
  }
  /** Fullscreen on the player container keeps the enhanced canvas (video-element fullscreen cannot). */
  fullscreen() {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    const container = this.video.parentElement;
    if (!container) return;
    this.restoreVideoStyle = this.video.style.cssText;
    // Players often pin explicit pixel sizes on the video; fill the screen instead.
    this.video.style.setProperty("width", "100%", "important");
    this.video.style.setProperty("height", "100%", "important");
    this.video.style.setProperty("left", "0", "important");
    this.video.style.setProperty("top", "0", "important");
    this.video.style.setProperty("object-fit", "contain", "important");
    void container.requestFullscreen().catch(() => {
      if (this.restoreVideoStyle !== null)
        this.video.style.cssText = this.restoreVideoStyle;
      this.restoreVideoStyle = null;
      this.toast({ key: "toast_fullscreen_blocked" });
    });
  }
  destroy() {
    this.unsubscribeLocale?.();
    clearInterval(this.tick);
    clearTimeout(this.keyCommit);
    clearTimeout(this.sleepTimer);
    clearTimeout(this.toastTimer);
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.loupeFrame);
    this.resize.disconnect();
    this.abort.abort();
    if (this.restoreVideoStyle !== null)
      this.video.style.cssText = this.restoreVideoStyle;
    for (const f of this.frames.values()) f.remove();
    this.frames.clear();
    this.ready.clear();
    this.host.remove();
  }
}
function escape(text: string) {
  return text.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}
