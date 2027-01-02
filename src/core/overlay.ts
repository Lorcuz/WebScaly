import type { Settings } from "../shared/settings-core";
import { videoFacts } from "../shared/gpu-gate";
import { ALGORITHM_LABELS, MULTIPLIERS, QUALITY_LABELS } from "../shared/settings-core";
import { getLocale, resolveParams, subscribeLocale, t as tr, type Key, type Msg } from "../shared/i18n";
import { setRich } from "../shared/i18n-dom";
import { adaptiveText } from "../shared/status-text";
import type { Diagnostics } from "../shared/player-status";
import interMedium from "@fontsource/inter/files/inter-latin-500-normal.woff2";
import interSemibold from "@fontsource/inter/files/inter-latin-600-normal.woff2";
import { cueText } from "./cue-text";
import { boxError, clipAxes, formsContainingBlock, intersect, orientation, type Box } from "./overlay-geometry";
export type { Diagnostics } from "../shared/player-status";

/**
 * Sets an inline declaration with !important. The host and the control frames live in the page's light DOM, so
 * page rules such as `.player > * {position:relative!important}` or `* {transition:all .3s}` would otherwise move,
 * animate or resize them away from the video. Inline !important declarations win over every page rule.
 */
function important(e: HTMLElement, property: string, value: string) {
  if (e.style.getPropertyValue(property) !== value || e.style.getPropertyPriority(property) !== "important")
    e.style.setProperty(property, value, "important");
}
/** Declarations that keep page CSS from moving, animating or reshaping an element WebScaly adds to the page. */
const PINNED: [string, string][] = [
  ["margin", "0"],
  ["padding", "0"],
  ["border", "0"],
  ["right", "auto"],
  ["bottom", "auto"],
  ["min-width", "0"],
  ["min-height", "0"],
  ["max-width", "none"],
  ["max-height", "none"],
  ["box-sizing", "content-box"],
  ["float", "none"],
  ["transform", "none"],
  ["translate", "none"],
  ["rotate", "none"],
  ["scale", "none"],
  ["transition", "none"],
  ["animation", "none"],
  ["filter", "none"],
  ["backdrop-filter", "none"],
  ["mix-blend-mode", "normal"],
  ["clip-path", "none"],
  ["mask", "none"],
  ["zoom", "normal"],
  ["contain", "none"],
  ["outline", "none"],
  ["box-shadow", "none"],
  ["background", "none"],
  // Inherited like the video's: a hidden player hides both.
  ["visibility", "inherit"],
];
/** Applies (or restores, after a page script rewrote the style attribute) the pinned declarations. */
function pin(e: HTMLElement) {
  for (const [property, value] of PINNED)
    if (e.style.getPropertyPriority(property) !== "important") e.style.setProperty(property, value, "important");
}
/** The corner radii an element clips its content to (inside its border), as a border-radius in the host's CSS px. */
function innerRadius(e: Element, sx: number, sy: number): string {
  const s = getComputedStyle(e),
    html = e as HTMLElement,
    b = e.getBoundingClientRect(),
    kx = html.offsetWidth ? b.width / html.offsetWidth : 1,
    ky = html.offsetHeight ? b.height / html.offsetHeight : 1,
    length = (t: string, full: number) => (t.endsWith("%") ? (parseFloat(t) / 100) * full : parseFloat(t) || 0),
    width = (side: string) => parseFloat(s.getPropertyValue(`border-${side}-width`)) || 0;
  const corners = [
    ["top-left", "left", "top"],
    ["top-right", "right", "top"],
    ["bottom-right", "right", "bottom"],
    ["bottom-left", "left", "bottom"],
  ].map(([corner, x, y]) => {
    const [h, v = h] = s.getPropertyValue(`border-${corner}-radius`).trim().split(/\s+/);
    return [
      Math.round((Math.max(0, length(h, html.offsetWidth) - width(x)) * kx * 64) / sx) / 64,
      Math.round((Math.max(0, length(v, html.offsetHeight) - width(y)) * ky * 64) / sy) / 64,
    ];
  });
  if (corners.every(([h, v]) => !h || !v)) return "0px";
  return `${corners.map(([h]) => `${h}px`).join(" ")} / ${corners.map(([, v]) => `${v}px`).join(" ")}`;
}
/** The element a node is laid out in (slots and shadow roots included). */
function flatParent(e: Element): Element | null {
  if (e.assignedSlot) return e.assignedSlot;
  if (e.parentElement) return e.parentElement;
  const root = e.parentNode;
  return root instanceof ShadowRoot ? root.host : null;
}
/**
 * The elements that clip `e`, with the axes they clip: the containing block of each element in its chain of
 * containing blocks (an ancestor between an absolutely positioned element and its containing block does not
 * clip it). The document and its body are left out: the viewport clips the overlay as it clips the video.
 */
function clippers(e: Element): Map<Element, { x: boolean; y: boolean }> {
  const out = new Map<Element, { x: boolean; y: boolean }>(),
    root = document.documentElement;
  let el = e;
  for (let guard = 0; guard < 128; guard++) {
    const position = getComputedStyle(el).position;
    let block: Element | null = null;
    if (position === "fixed" || position === "absolute") {
      for (let a = flatParent(el); a && a !== root; a = flatParent(a))
        if (formsContainingBlock(getComputedStyle(a), position === "fixed")) {
          block = a;
          break;
        }
    } else block = flatParent(el);
    if (!block || block === root || block === document.body) break;
    const axes = clipAxes(getComputedStyle(block));
    if (axes.x || axes.y) out.set(block, axes);
    el = block;
  }
  return out;
}
/** The padding box an element clips to, in client coordinates; an axis it does not clip is unbounded. */
function clipBox(e: Element, axes: { x: boolean; y: boolean }): Box {
  const b = e.getBoundingClientRect(),
    html = e as HTMLElement,
    kx = html.offsetWidth ? b.width / html.offsetWidth : 1,
    ky = html.offsetHeight ? b.height / html.offsetHeight : 1;
  return {
    left: axes.x ? b.left + e.clientLeft * kx : -1e7,
    top: axes.y ? b.top + e.clientTop * ky : -1e7,
    width: axes.x ? e.clientWidth * kx : 2e7,
    height: axes.y ? e.clientHeight * ky : 2e7,
  };
}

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
:host{position:absolute;display:block;pointer-events:none!important;z-index:auto;overflow:clip;
  --panel:#101820e8;--line:#34414d;--text:#e5edf4;--dim:#9aafbd;--accent:#79dfbd;
  color:var(--text);font:500 11px/1.35 "WebScaly Inter",Inter,"Segoe UI",system-ui,sans-serif;
  font-variant-numeric:tabular-nums}
/* The video's full box. The host is only the part of it the page shows (a cropping player clips the rest). */
.stage{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none!important}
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
/* A mirrored video shows the original on the right of the line. */
.divider[data-flip] .before{right:auto;left:10px}
.divider[data-flip] .after{left:auto;right:10px}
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
/* A switch that takes longer than a moment: a quiet pill where the toasts appear. */
.loading{position:absolute;left:50%;top:14px;transform:translate(-50%,0);display:inline-flex;align-items:center;gap:7px;
  padding:6px 11px 6px 9px;border-radius:999px;background:var(--panel);border:1px solid var(--line);font-weight:500;
  white-space:nowrap;opacity:0;visibility:hidden;transition:opacity .18s ease,visibility .18s;pointer-events:none}
.loading.show{opacity:1;visibility:visible}
.loading i{width:10px;height:10px;box-sizing:border-box;border-radius:50%;border:2px solid #79dfbd4d;border-top-color:var(--accent)}
.loading.show i{animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(1turn)}}
[hidden]{display:none!important}
@media (prefers-reduced-motion:reduce){.toast,.divider .badge,.divider .grip,.fps,.loading{transition:none}.loading.show i{animation:none}}`;

export class PlayerOverlay {
  readonly host = document.createElement("webscaly-player");
  canvas = document.createElement("canvas");
  private hud = document.createElement("output");
  private divider = document.createElement("div");
  private toastNode = document.createElement("div");
  private loadingNode = document.createElement("div");
  private loadingText = document.createElement("span");
  private loadingTimer?: ReturnType<typeof setTimeout>;
  private unsubscribeLocale?: () => void;
  private lastHud?: Diagnostics;
  /** The mini FPS counter (Settings: "Show FPS counter"); text only, never interactive. */
  private fpsNode = document.createElement("div");
  private lastFps?: Diagnostics;
  private captions = document.createElement("div");
  private frames = new Map<Role, HTMLIFrameElement>();
  private ready = new Set<HTMLIFrameElement>();
  private sizes = new Map<Role, [number, number]>();
  /**
   * Room a control frame asks for below its controls while one of its menus is open (px). Only that frame
   * grows by it: everything placed against the toolbar (the comparison slider, toasts) keeps its closed size.
   */
  private menuRoom = new Map<Role, number>();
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
  /** The video's box (client coordinates) at the last layout. */
  private rect?: DOMRect;
  /** The part of it the page shows (after the clipping ancestors), where the host sits; undefined while hidden. */
  private visibleBox?: Box;
  /** The video's full box inside the host: the canvas, the split line and captions. */
  private stage = document.createElement("div");
  /** The video's content box (client coordinates), where its picture is drawn. */
  private content?: Box;
  /** How the host's CSS box maps to client coordinates (client = origin + scale × CSS), learnt by measuring it. */
  private map = { ox: 0, oy: 0, sx: 1, sy: 1 };
  /** The host's last written left, top, width and height (CSS px). */
  private written?: number[];
  private radius = "";
  /** Where each fixed control frame's CSS origin lies in client coordinates (not the viewport under a transformed root). */
  private frameOrigin = new WeakMap<HTMLIFrameElement, [number, number]>();
  private followUntil = 0;
  private followFrame = 0;
  /**
   * Notices, before the next paint, a page moving the video elsewhere, putting a node right after it, or
   * restyling it (object-fit, a mirror, a filter) without resizing or moving it.
   */
  private moves = new MutationObserver((records) => {
    if (records.some((r) => r.type === "attributes") || this.host.previousElementSibling !== this.video) this.layout();
  });
  private watchMoves() {
    this.moves.disconnect();
    if (this.video.parentNode) this.moves.observe(this.video.parentNode, { childList: true });
    this.moves.observe(this.video, { attributes: true, attributeFilter: ["style", "class"] });
  }
  /** The elements that clip the video but not the host (refreshed every 250 ms at most). */
  private clips: [Element, { x: boolean; y: boolean }][] = [];
  private clipsAt = -Infinity;
  /** The video's own mirror flips, applied to the enhanced picture. */
  private flip: [boolean, boolean] = [false, false];
  private movedAt = -Infinity;
  private trackedAt = 0;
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
    this.stage.className = "stage";
    this.stage.append(this.canvas, this.divider, this.captions);
    this.loadingNode.className = "loading";
    this.loadingNode.setAttribute("role", "status");
    shadow.append(style, this.stage, this.hud, this.fpsNode, this.loadingNode, this.toastNode);
    pin(this.host);
    important(this.host, "overflow", "clip");
    important(this.host, "pointer-events", "none");
    important(this.host, "display", "none");
    video.insertAdjacentElement("afterend", this.host);
    this.watchMoves();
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
    // Resize observations arrive after this frame's animation callbacks: the host follows in the same frame,
    // never one frame behind the video (a lag that trembles on every frame of an animated resize).
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(video);
    // A transition or animation on the video or around it can move it without resizing it: follow it per frame.
    for (const event of ["transitionrun", "animationstart"] as const)
      document.addEventListener(
        event,
        (e) => {
          const t = e.target;
          if (t instanceof Element && (t === video || t.contains(video))) this.follow(1500);
        },
        passive,
      );
    // Position can change without a resize (page reflow); a light safety tick catches it. A hidden tab paints
    // nothing, so the tick (a style and layout read of the video and its clipping ancestors) skips it; the
    // first visible frame lays out at once.
    this.tick = setInterval(() => {
      if (document.hidden) return;
      // A page script that rewrites the host's style attribute loses the pinned declarations: put them back.
      pin(this.host);
      this.layout();
    }, 500);
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) return;
        pin(this.host);
        this.layout();
      },
      opts,
    );
    this.update(settings);
    this.wake();
  }
  private pointer = (e: PointerEvent) => {
    const v = this.visibleBox,
      r = v && { left: v.left, top: v.top, right: v.left + v.width, bottom: v.top + v.height };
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
    const r = this.content ?? this.video.getBoundingClientRect();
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
    // A mirrored video shows the picture flipped: the point is mapped back into the picture.
    const x = (point[0] - p.left) / p.width,
      y = (point[1] - p.top) / p.height,
      u = this.flip[0] ? 1 - x : x,
      v = this.flip[1] ? 1 - y : y;
    // Outside the picture, or over the native control band (never covered by the canvas), there is nothing to magnify.
    if (u < 0 || u > 1 || v < 0 || v > 1 || point[1] > p.rect.top + p.rect.height - inset) {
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
      const p = this.picture(),
        x = Math.min(1, Math.max(0, (e.clientX - p.left) / Math.max(1, p.width)));
      return this.flip[0] ? 1 - x : x;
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
        // On a mirrored video the line moves the other way on screen: the arrows follow the screen.
        const step = (e.shiftKey ? 0.1 : 0.02) * (this.flip[0] ? -1 : 1),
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
      r = this.content;
    this.grip.setAttribute("aria-valuenow", String(Math.round(split * 100)));
    let width = 0;
    // A mirrored picture puts the split at the mirrored place on screen (the original on the right).
    const shown = this.flip[0] ? 1 - split : split;
    this.divider.toggleAttribute("data-flip", this.flip[0]);
    if (!r || !r.width) this.divider.style.left = `${shown * 100}%`;
    else {
      const box = pictureBox(r.width, r.height, this.canvas.width, this.canvas.height, this.canvas.style.objectFit || "contain");
      this.divider.style.left = `${((box.x + shown * box.width) / r.width) * 100}%`;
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
      important(f, "opacity", show ? "1" : "0");
    }
  }
  private receive = (e: MessageEvent) => {
    const role = [...this.frames].find(
      ([, f]) => f.contentWindow === e.source,
    )?.[0];
    if (
      // The page can build a message that names our frame and token, but not a trusted one.
      !e.isTrusted ||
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
      const menu = Number(m.value?.menu);
      this.menuRoom.set(role, Number.isFinite(menu) && menu > 0 ? Math.min(Math.ceil(menu), 480) : 0);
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
      if (m.action === "framegen" && MULTIPLIERS.includes(m.value)) {
        // Chosen in the toolbar's menu (useful in fullscreen, where the popup is out of reach).
        const next = m.value as Settings["frameGen"];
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
            // What a heavier choice is estimated for (ui/load-gate.ts).
            video: videoFacts(this.lastFps),
            // Room for the controls; a small player gets a more compact toolbar.
            available: Math.max(0, Math.floor((this.visibleBox?.width ?? this.rect?.width ?? 0) - 16)),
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
      "position:fixed!important;z-index:2147483646!important;border:0!important;background:transparent!important;color-scheme:dark;pointer-events:auto!important;transition:opacity .2s ease!important;width:0;height:0;";
    // Page rules must not move, resize or animate the controls away from the video either.
    pin(frame);
    important(frame, "transition", "opacity .2s ease");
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
  /** Lays the host out every frame for `ms`: a transition or animation can move the video without resizing it. */
  private follow(ms: number) {
    this.followUntil = Math.max(this.followUntil, performance.now() + Math.min(5000, ms));
    if (this.followFrame) return;
    const step = () => {
      this.followFrame = 0;
      this.layout();
      if (performance.now() < this.followUntil) this.followFrame = requestAnimationFrame(step);
    };
    this.followFrame = requestAnimationFrame(step);
  }
  /**
   * Called with every drawn frame: a page script that moves the video (with no resize, scroll or transition to
   * tell) is followed on the next frame, not at the next safety tick half a second later.
   */
  track() {
    const now = performance.now();
    if (!this.canvasShown || now - this.trackedAt < 12) return;
    this.trackedAt = now;
    const r = this.video.getBoundingClientRect(),
      p = this.rect;
    if (!p || r.left !== p.left || r.top !== p.top || r.width !== p.width || r.height !== p.height) this.layout();
  }
  /**
   * Puts the host exactly over `box` (client coordinates). Its CSS position maps to the client through its
   * containing block, which may be scrolled, scaled, zoomed or anywhere on the page: the mapping is read from
   * where the host is, corrected from a measurement when the block moved, and the result checked. False when
   * the host cannot be matched to the box (a rotated or skewed containing block): it is then better hidden.
   */
  private place(box: Box): boolean {
    const host = this.host,
      map = this.map;
    const learn = (css: number[], m: DOMRect) => {
      if (css[2] >= 8 && m.width >= 8) map.sx = m.width / css[2];
      if (css[3] >= 8 && m.height >= 8) map.sy = m.height / css[3];
      map.ox = m.left - map.sx * css[0];
      map.oy = m.top - map.sy * css[1];
    };
    if (this.written && this.visibleBox) learn(this.written, host.getBoundingClientRect());
    important(host, "display", "block");
    for (let attempt = 0; attempt < 3; attempt++) {
      const css = [
        (box.left - map.ox) / map.sx,
        (box.top - map.oy) / map.sy,
        box.width / map.sx,
        box.height / map.sy,
      ].map((v) => Math.round(v * 64) / 64);
      if (!css.every(Number.isFinite)) break;
      // Unchanged values are not written again (no style invalidation per frame); a retry always writes.
      if (attempt || !this.written?.every((v, i) => v === css[i]))
        ["left", "top", "width", "height"].forEach((p, i) => host.style.setProperty(p, `${css[i]}px`, "important"));
      this.written = css;
      const m = host.getBoundingClientRect();
      if (boxError(m, box) <= 0.5) return true;
      learn(css, m);
    }
    this.map = { ox: 0, oy: 0, sx: 1, sy: 1 };
    this.written = undefined;
    return false;
  }
  layout() {
    const video = this.video,
      host = this.host,
      style = getComputedStyle(video),
      r = video.getBoundingClientRect(),
      now = performance.now();
    this.rect = r;
    // The host belongs right after the video. A page that moves the video to another parent (or removes the
    // host) would leave the enhanced copy behind, and a node the page puts between them would sit under it.
    if (video.isConnected && host.previousElementSibling !== video && now - this.movedAt > 1000) {
      this.movedAt = now;
      video.insertAdjacentElement("afterend", host);
      this.watchMoves();
      this.clipsAt = -Infinity;
    }
    // Keep the video's stacking level. A positive overlay level escapes an auto
    // media container and covers later JW/Vixcloud controls and captions.
    important(host, "z-index", style.zIndex);
    // A player that fades its video fades the enhanced copy with it.
    important(host, "opacity", style.opacity);
    // A fixed video stays put while the page scrolls on the compositor: so does a fixed host. An absolute
    // one would trail it by a frame or more on every scroll.
    const position = style.position === "fixed" ? "fixed" : "absolute";
    if (host.style.getPropertyValue("position") !== position) {
      this.map = { ox: 0, oy: 0, sx: 1, sy: 1 };
      this.written = undefined;
      this.clipsAt = -Infinity;
    }
    important(host, "position", position);
    const turn = orientation(style.transform, style.scale, style.rotate, video.offsetWidth, video.offsetHeight);
    this.flip = [turn.flipX, turn.flipY];
    const fullscreen = document.fullscreenElement,
      nativeFullscreen = fullscreen === video,
      shown =
        video.isConnected &&
        !nativeFullscreen &&
        // A rotated or skewed video cannot be matched by a rectangle: the original stays visible.
        !turn.unsupported &&
        r.width >= 120 &&
        r.height > 0 &&
        video.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    // The content box, where the video draws its picture (inside its border and padding).
    const kx = video.offsetWidth ? r.width / video.offsetWidth : 1,
      ky = video.offsetHeight ? r.height / video.offsetHeight : 1,
      inset = ["top", "right", "bottom", "left"].map(
        (side) =>
          (parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0) +
          (parseFloat(style.getPropertyValue(`padding-${side}`)) || 0),
      ),
      content: Box = {
        left: r.left + inset[3] * kx,
        top: r.top + inset[0] * ky,
        width: Math.max(0, r.width - (inset[1] + inset[3]) * kx),
        height: Math.max(0, r.height - (inset[0] + inset[2]) * ky),
      };
    this.content = content;
    // The part of the video the page shows. An ancestor that clips the video but not the absolutely positioned
    // host (an unpositioned crop wrapper) would otherwise let the enhanced copy spill past the player.
    let box: Box | undefined;
    if (shown) {
      if (now - this.clipsAt > 250) {
        this.clipsAt = now;
        const own = clippers(host);
        this.clips = [...clippers(video)].filter(([e]) => !own.has(e));
      }
      box = { left: r.left, top: r.top, width: r.width, height: r.height };
      for (const [e, axes] of this.clips) box = intersect(box, clipBox(e, axes));
      if (box.width < 1 || box.height < 1) box = undefined;
    }
    const placed = !!box && this.place(box);
    if (!placed) important(host, "display", "none");
    this.visibleBox = placed ? box : undefined;
    // The toolbar fits itself to the width the page shows: announced once that width is known for this layout.
    const shownWidth = Math.round((this.visibleBox ?? r).width);
    if (shownWidth !== this.announcedWidth) {
      this.announcedWidth = shownWidth;
      this.sendState();
    }
    if (placed && box) {
      const { sx, sy } = this.map,
        stage = this.stage.style;
      stage.left = `${(content.left - box.left) / sx}px`;
      stage.top = `${(content.top - box.top) / sy}px`;
      stage.width = `${content.width / sx}px`;
      stage.height = `${content.height / sy}px`;
      // A clipping wrapper with rounded corners rounds the visible picture too.
      let radius = "0px";
      for (const [e, axes] of this.clips)
        if (axes.x && axes.y && boxError(clipBox(e, axes), box) <= 1) radius = innerRadius(e, sx, sy);
      if (radius !== this.radius) {
        this.radius = radius;
        host.style.setProperty("border-radius", radius, "important");
      }
    }
    const canvas = this.canvas.style;
    canvas.objectFit = style.objectFit;
    canvas.objectPosition = style.objectPosition;
    canvas.setProperty("object-view-box", style.getPropertyValue("object-view-box"));
    canvas.borderRadius = style.borderRadius;
    // The page's own look on the video (a filter, a mirror) applies to the enhanced picture as well. A filter
    // that references an SVG element is left out: the reference does not resolve inside the overlay.
    canvas.filter = style.filter.includes("url(") ? "" : style.filter;
    canvas.transform = turn.flipX || turn.flipY ? `scale(${turn.flipX ? -1 : 1},${turn.flipY ? -1 : 1})` : "";
    this.placeDivider();
    // Chrome's native controls include a button row above the seek bar.
    // Reserve the complete band so enhancement cannot cover its upper buttons.
    const nativeControlsInset = video.controls ? 72 : 0;
    canvas.clipPath = nativeControlsInset ? `inset(0 0 ${nativeControlsInset}px 0)` : "";
    this.divider.style.bottom = `${nativeControlsInset}px`;
    // Native captions sit above the control band and scale with the picture.
    this.captions.style.bottom = `${nativeControlsInset ? nativeControlsInset + 8 : 24}px`;
    this.captions.style.fontSize = `${Math.round(Math.min(40, Math.max(14, content.height * 0.048)))}px`;
    const root = fullscreen?.contains(video) && !nativeFullscreen ? fullscreen : document.body;
    // The controls sit in the part of the player the page shows.
    const area = this.visibleBox ?? { left: r.left, top: r.top, width: r.width, height: r.height },
      right = area.left + area.width,
      bottom = area.top + area.height;
    // Both controls live in the top band, clear of captions and native controls:
    // the toolbar at the top right, the comparison slider beside it, or below it
    // when the player is too narrow for both.
    const fit = (role: Role) => {
      // Until a frame reports its size it stays 1px: a hidden frame never lays out.
      const [w, h] = this.sizes.get(role) ?? [1, 1];
      return [Math.max(1, Math.min(w, area.width - 16)), h] as const;
    };
    const [toolbarWidth, toolbarHeight] = this.frames.has("toolbar") ? fit("toolbar") : [0, 0];
    // Toasts sit just below the top control band, never hidden behind it.
    let band = 0;
    const targets: [HTMLIFrameElement, number, number][] = [];
    for (const [role, f] of this.frames) {
      if (f.parentNode !== root) {
        // Moving an iframe reloads it; it must announce itself again.
        this.ready.delete(f);
        root.append(f);
      }
      const [width, h] = fit(role);
      important(f, "display", placed ? "block" : "none");
      important(f, "width", `${width}px`);
      important(f, "height", `${h + (this.menuRoom.get(role) ?? 0)}px`);
      let left = right - width - 10,
        top = area.top + 10;
      if (role === "compare" && this.mode === "preview") {
        // A preview has no captions or native controls: the slider takes the
        // bottom edge and leaves the picture's top edge to the labels.
        left = area.left + (area.width - width) / 2;
        top = bottom - h - 10;
      } else if (role === "compare" && toolbarWidth) {
        const beside = left - toolbarWidth - 8,
          // The HUD occupies the top-left corner when it is shown.
          clear = area.left + 10 + (this.hud.hidden ? 0 : this.hud.offsetWidth + 8);
        if (beside >= clear) {
          left = beside;
          top += Math.max(0, (toolbarHeight - h) / 2);
        } else top += toolbarHeight + 6;
      }
      targets.push([f, left, top]);
      if (top < area.top + area.height / 2) band = Math.max(band, top - area.top + h);
    }
    // The frames are fixed: a transformed or filtered page root makes them relative to it, not the viewport.
    // They are written, measured once and corrected by the measured offset.
    const at = (f: HTMLIFrameElement, left: number, top: number) => {
      const [ox, oy] = this.frameOrigin.get(f) ?? [0, 0];
      important(f, "left", `${Math.round((left - ox) * 64) / 64}px`);
      important(f, "top", `${Math.round((top - oy) * 64) / 64}px`);
    };
    for (const [f, left, top] of targets) at(f, left, top);
    if (placed)
      for (const [f, left, top] of targets) {
        const m = f.getBoundingClientRect(),
          [ox, oy] = this.frameOrigin.get(f) ?? [0, 0],
          dx = m.left - left,
          dy = m.top - top;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          this.frameOrigin.set(f, [ox + dx, oy + dy]);
          at(f, left, top);
        }
      }
    // The badges sit just below the top control band; toasts go below them while the split is shown.
    const badgeTop = band ? band + 8 : 12;
    this.badges.before.style.top = this.badges.after.style.top = `${badgeTop}px`;
    const toastTop = this.divider.hidden ? (band ? band + 8 : 14) : badgeTop + 30;
    this.loadingNode.style.top = `${toastTop}px`;
    this.toastNode.style.top = `${toastTop + (this.loadingNode.classList.contains("show") ? 34 : 0)}px`;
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
    this.showLoading(!!d.switching && d.state === "loading");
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
    const html = `<div class="title"><span>${escape(engine)}</span><b>${escape(d.backend || tr("hud_preparing"))}</b></div>
      <dl>${row("hud_size", escape(d.resolution || "—"))}${row("hud_source", `${d.sourceFps.toFixed(2)} fps`)}${row("hud_enhanced", `${d.outputFps.toFixed(1)} fps`)}${row("hud_gpu", d.gpuMs === null ? "—" : `${d.gpuMs.toFixed(2)} / ${budget ? budget.toFixed(1) : "—"} ms`)}${row("hud_skipped", String(d.dropped))}</dl>
      <div class="budget" role="meter" aria-label="${escape(tr("hud_budget"))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(share)}"><i style="width:${share.toFixed(1)}%"></i></div>
      ${d.adaptive ? `<div class="note">${escape(adaptiveText(d))}</div>` : ""}`;
    // Status arrives at 4 Hz; a paused or steady video repeats the same figures, which need no new nodes.
    if (html === this.hudHtml) return;
    this.hudHtml = html;
    this.hud.innerHTML = html;
  }
  private hudHtml = "";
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
  /** The loading pill appears only if the switch is still running after a moment, so instant ones never flash. */
  private showLoading(loading: boolean) {
    if (loading) {
      if (this.loadingTimer !== undefined || this.loadingNode.classList.contains("show")) return;
      this.loadingTimer = setTimeout(() => {
        this.loadingTimer = undefined;
        // The text is set as the pill appears, so screen readers hear it.
        this.loadingText.textContent = tr("popup_loading_engine");
        this.loadingNode.replaceChildren(document.createElement("i"), this.loadingText);
        this.loadingNode.classList.add("show");
        this.layout();
      }, 120);
      return;
    }
    clearTimeout(this.loadingTimer);
    this.loadingTimer = undefined;
    if (!this.loadingNode.classList.contains("show")) return;
    this.loadingNode.classList.remove("show");
    this.layout();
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
    clearTimeout(this.loadingTimer);
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.followFrame);
    cancelAnimationFrame(this.loupeFrame);
    this.resize.disconnect();
    this.moves.disconnect();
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
