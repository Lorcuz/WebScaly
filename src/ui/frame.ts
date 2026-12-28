import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-ext-500.css";
import "@fontsource/inter/latin-ext-600.css";
import "@fontsource/inter/cyrillic-500.css";
import "@fontsource/inter/cyrillic-600.css";
import "./frame.css";
import { subscribeLocale, t } from "../shared/i18n";
import { localizeTree } from "../shared/i18n-dom";
import { startLanguage } from "./i18n-page";
import { DomDropdown } from "./dropdown-dom";
import { confirmLoad, gpuProfile } from "./load-gate";
import { readConfiguration } from "../shared/storage";
import type { VideoFacts } from "../shared/gpu-gate";
import { expandPicture, type Settings } from "../shared/settings";
const params = new URLSearchParams(location.hash.slice(1)),
  token = params.get("token"),
  role = params.get("role"),
  parentOrigin = params.get("parent");
const root = document.querySelector<HTMLElement>("#controls")!;
/** The toolbar's menus, and the room (px) the open one needs below the bar (0 while none is open). */
const dropdowns = new Map<string, DomDropdown>();
let menuRoom = 0;
/** The settings and video of the last state message, for the confirmation before a heavier choice. */
let current: Settings | undefined, video: VideoFacts | undefined;
const icon = (path: string) =>
  `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICONS = {
  power: icon('<path d="M12 3v8"/><path d="M6.6 6.6a8 8 0 1 0 10.8 0"/>'),
  compare: icon('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 5v14"/>'),
  original: icon('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>'),
  snapshot: icon('<path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.4"/>'),
  fullscreen: icon('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  loupe: icon('<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/><path d="M10.5 8v5M8 10.5h5"/>'),
};
if (
  token &&
  /^[\da-f-]{36}$/.test(token) &&
  ["toolbar", "compare"].includes(role ?? "") &&
  parentOrigin &&
  /^(https?:\/\/|chrome-extension:\/\/)/.test(parentOrigin)
) {
  const send = (action: string, value?: unknown, commit?: boolean) =>
    parent.postMessage(
      { type: "webscaly:ui", token, action, value, commit },
      parentOrigin,
    );
  if (role === "toolbar") {
    root.className = "toolbar";
    // Text comes from data-t keys (localizeTree), so a language change relabels without rebuilding.
    root.innerHTML = `<button id="toggle" class="power" data-t-aria-label="toolbar_enhance" data-t-title="toolbar_enhance_help">${ICONS.power}<span>WebScaly</span></button>
      <span class="sep" aria-hidden="true"></span>
      <span id="engine"></span><span id="quality"></span>
      <span id="framegen"></span>
      <button id="fps" class="text" aria-pressed="false" data-t-aria-label="toolbar_fps" data-t-title="toolbar_fps_help">FPS</button>
      <span class="sep" aria-hidden="true"></span>
      <button id="compare" class="icon" data-t-aria-label="toolbar_compare" data-t-title="toolbar_compare_help">${ICONS.compare}</button>
      <button id="original" class="icon" data-t-aria-label="toolbar_original" data-t-title="toolbar_original_help">${ICONS.original}</button>
      <button id="hud" class="text" data-t="toolbar_hud" data-t-title="toolbar_hud_help"></button>
      <button id="loupe" class="icon loupe" aria-pressed="false" data-t-aria-label="toolbar_loupe" data-t-title="toolbar_loupe_help">${ICONS.loupe}<b class="zoom" aria-hidden="true"></b></button>
      <button id="snapshot" class="icon" data-t-aria-label="toolbar_snapshot" data-t-title="toolbar_snapshot_help">${ICONS.snapshot}</button>
      <button id="fullscreen" class="icon" data-t-aria-label="toolbar_fullscreen" data-t-title="toolbar_fullscreen_help">${ICONS.fullscreen}</button>`;
    for (const action of ["toggle", "compare", "hud", "snapshot", "fullscreen", "loupe", "fps"])
      document
        .getElementById(action)!
        .addEventListener("click", () => send(action));
    /** Whether a choice may be sent: a heavier one the graphics card may not manage is confirmed here first. */
    const allowed = async (patch: Partial<Settings>) => {
      const before = current;
      // Nothing is sent before the page has said what runs: it could not be checked.
      if (!before) return false;
      const levels = await readConfiguration().then((c) => c.preferences.levels).catch(() => undefined);
      return confirmLoad(before, { ...before, ...expandPicture(before, patch, levels) }, {
        video,
        // The frame is only as tall as the bar: it makes room for the dialog, and stays visible meanwhile.
        reserve: (height) => {
          if (height) send("focus", true);
          return reserve(height);
        },
      });
    };
    const original = document.getElementById("original")!;
    const hold = (on: boolean) => {
      original.setAttribute("aria-pressed", String(on));
      send("original", on);
    };
    original.addEventListener("pointerdown", (e) => {
      original.setPointerCapture(e.pointerId);
      hold(true);
    });
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
      original.addEventListener(event, () => {
        if (original.getAttribute("aria-pressed") === "true") hold(false);
      });
    original.addEventListener("keydown", (e) => {
      if ((e.key === " " || e.key === "Enter") && !e.repeat) hold(true);
    });
    original.addEventListener("keyup", (e) => {
      if (e.key === " " || e.key === "Enter") hold(false);
    });
    // The upscaler and quality menus: WebScaly's own dropdowns. This frame is sized exactly to the bar, so
    // while a menu is open it asks the page for the menu's height below the bar (reserve), and gives it back
    // when the menu closes; the page keeps everything else placed by the bar's own size.
    const reserve = (height: number) =>
      new Promise<void>((done) => {
        menuRoom = height;
        reportSize();
        if (!height) return done();
        const need = root.getBoundingClientRect().height + height - 1,
          since = performance.now();
        const wait = () => (innerHeight >= need || performance.now() - since > 400 ? done() : requestAnimationFrame(wait));
        requestAnimationFrame(wait);
      });
    // The menu keeps showing what runs until the choice is allowed; the page's next state shows the new one.
    const choose = async (action: "engine" | "quality" | "framegen", key: "algorithm" | "quality" | "frameGen", value: string) => {
      const picked = key === "frameGen" ? (Number(value) as Settings["frameGen"]) : value;
      if (current) dropdowns.get(action)!.value = String(current[key]);
      if (await allowed({ [key]: picked })) send(action, picked);
    };
    const menus: [string, DomDropdown][] = [
      ["engine", new DomDropdown([{ value: "spatial", key: "engine_spatial_short" }, { value: "anime4k", text: "Anime4K" }, { value: "fsrcnnx", text: "FSRCNNX" }], "toolbar_engine", (v) => void choose("engine", "algorithm", v), { reserve })],
      ["quality", new DomDropdown([{ value: "fast", key: "quality_fast" }, { value: "balanced", key: "quality_balanced" }, { value: "quality", key: "quality_quality" }], "toolbar_quality", (v) => void choose("quality", "quality", v), { reserve })],
      // Every multiplier and Off are one choice away. The sizes read the same in every language.
      ["framegen", new DomDropdown([{ value: "1", key: "toolbar_frame_gen_off" }, { value: "2", text: "2×" }, { value: "3", text: "3×" }, { value: "4", text: "4×" }], "toolbar_frame_gen", (v) => void choose("framegen", "frameGen", v), { reserve })],
    ];
    for (const [id, menu] of menus) {
      menu.root.id = id;
      menu.root.querySelector("button")!.dataset.tTitle = `toolbar_${id}_help`;
      document.getElementById(id)!.replaceWith(menu.root);
      dropdowns.set(id, menu);
    }
    const fg = dropdowns.get("framegen")!.root;
    fg.classList.add("fg");
    fg.querySelector("button")!.insertAdjacentHTML("afterbegin", '<span class="tag" aria-hidden="true">FG</span>');
    fg.querySelector("button")!.dataset.tTitle = "toolbar_frame_gen_help";
  } else {
    root.className = "compare";
    root.innerHTML =
      '<label class="comparison"><span data-t="overlay_original"></span><input id="split" data-t-aria-label="toolbar_split" type="range" min="0" max="100" step="1"><span class="after" data-t="overlay_enhanced"></span></label>';
    const input = document.querySelector<HTMLInputElement>("input")!;
    const paint = () =>
      input.style.setProperty("--progress", `${input.value}%`);
    input.addEventListener("input", () => {
      paint();
      send("split", Number(input.value) / 100, false);
    });
    input.addEventListener("change", () =>
      send("split", Number(input.value) / 100, true),
    );
  }
  root.addEventListener("pointerenter", () => send("hover", true));
  root.addEventListener("pointerleave", () => send("hover", false));
  root.addEventListener("focusin", () => send("focus", true));
  root.addEventListener("focusout", () => send("focus", false));
  // The parent sizes this frame to exactly its controls, so the transparent
  // remainder never sits over the video catching clicks (plus, while a menu is open, the menu's room).
  function reportSize() {
    const r = root.getBoundingClientRect();
    send("size", { width: r.width, height: r.height, menu: menuRoom });
  }
  new ResizeObserver(reportSize).observe(root);
  // A small player cannot hold the whole toolbar: drop the label, then the quality
  // menu and FPS button, the engine menu, and frame generation (all still in the popup).
  let lastAvailable = 0;
  const fitTo = (available: number) => {
    if (role === "compare") {
      root.style.setProperty("--available", `${available}px`);
      root.dataset.narrow = available < 300 ? "1" : "";
      return;
    }
    for (const level of [0, 1, 2, 3, 4]) {
      root.dataset.compact = String(level);
      if (root.getBoundingClientRect().width <= available) break;
    }
  };
  window.addEventListener("message", (e) => {
    if (
      e.source !== parent ||
      e.origin !== parentOrigin ||
      e.data?.token !== token ||
      e.data?.type !== "webscaly:state" ||
      e.data.role !== role
    )
      return;
    const s = e.data.settings;
    if (!s || typeof s.enabled !== "boolean") return;
    current = s as Settings;
    video = e.data.video as VideoFacts | undefined;
    const available = Number(e.data.available);
    if (available > 0 && available !== lastAvailable) {
      lastAvailable = available;
      fitTo(available);
    }
    const split = document.querySelector<HTMLInputElement>("#split");
    if (split && document.activeElement !== split) {
      split.value = String(Math.round(s.split * 100));
      split.style.setProperty("--progress", `${split.value}%`);
    }
    for (const [id, key] of [
      ["toggle", "enabled"],
      ["compare", "comparison"],
      ["hud", "hud"],
      ["fps", "fpsCounter"],
    ])
      document.getElementById(id)?.setAttribute("aria-pressed", String(s[key]));
    const generation = dropdowns.get("framegen");
    if (generation) {
      generation.value = String([1, 2, 3, 4].includes(s.frameGen) ? s.frameGen : 1);
      generation.root.classList.toggle("on", s.frameGen > 1);
    }
    root.dataset.state = typeof e.data.state === "string" ? e.data.state : "";
    root.dataset.reason = typeof e.data.reason === "string" ? e.data.reason : "";
    for (const [id, key] of [
      ["engine", "algorithm"],
      ["quality", "quality"],
    ] as const) {
      const menu = dropdowns.get(id);
      if (menu) {
        menu.value = s[key];
        menu.disabled = !s.enabled;
      }
    }
    const fullscreen = document.getElementById("fullscreen");
    fullscreen?.setAttribute("aria-pressed", String(e.data.fullscreen === true));
    const loupe = document.getElementById("loupe"),
      zoom = [2, 4].includes(e.data.loupe) ? (e.data.loupe as number) : 0;
    if (loupe) {
      loupe.setAttribute("aria-pressed", String(zoom > 0));
      loupe.dataset.zoom = String(zoom);
      loupe.querySelector(".zoom")!.textContent = zoom ? `${zoom}×` : "";
    }
  });
  // Labels follow the interface language; the controls announce themselves once they are labelled.
  const relabel = () => {
    localizeTree(root);
    for (const menu of dropdowns.values()) menu.paint();
    document.title = t("toolbar_title");
    if (lastAvailable) fitTo(lastAvailable);
  };
  localizeTree(root);
  for (const menu of dropdowns.values()) menu.paint();
  void startLanguage().catch(() => {}).then(() => {
    relabel();
    subscribeLocale(relabel);
    send("ready");
    if (role === "toolbar") void gpuProfile();
  });
}
