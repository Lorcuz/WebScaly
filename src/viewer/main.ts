import { attachHelp } from "../ui/help";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-ext-400.css";
import "@fontsource/inter/latin-ext-500.css";
import "@fontsource/inter/latin-ext-600.css";
import "@fontsource/inter/cyrillic-400.css";
import "@fontsource/inter/cyrillic-500.css";
import "@fontsource/inter/cyrillic-600.css";
import "../ui/styles.css";
import "./viewer.css";
import { VideoRenderer } from "../core/renderer";
import { DEFAULTS, expandPicture, LEVELS, type EngineLevels, type Settings } from "../shared/settings";
import { readConfiguration } from "../shared/storage";
import type { Crop } from "../core/crop";
import { msg, subscribeLocale, t, text, type Msg } from "../shared/i18n";
import { localizeTree } from "../shared/i18n-dom";
import { statusText } from "../shared/status-text";
import { errorText } from "../ui/i18n";
import { DomDropdown } from "../ui/dropdown-dom";
import { startLanguage } from "../ui/i18n-page";
import { confirmLoad } from "../ui/load-gate";
import type { Diagnostics } from "../shared/player-status";

// The language is resolved before anything is drawn, so the page never flashes English.
await startLanguage().catch(() => {});
// Default quality level per engine (Setup), applied when the engine menu changes here.
// Kept current below: a change in Setup while this page is open applies to the next engine choice.
let levels: EngineLevels = await readConfiguration().then((c) => c.preferences.levels, () => LEVELS);

const root = document.querySelector<HTMLDivElement>("#root")!;
root.innerHTML = `<main class="viewer" data-step="1">
  <header class="viewer-head"><img src="./icons/32.png" width="28" height="28" alt=""><h1>WebScaly</h1><span class="label" data-t="viewer_label"></span></header>
  <p id="source" class="lede"></p>
  <ol class="viewer-steps">
    <li data-step="1"><span class="n" aria-hidden="true">1</span><div><strong data-t="viewer_step1_title"></strong><p data-t="viewer_step1_text"></p></div><button id="share" class="btn primary" data-t="viewer_share" data-t-data-help="viewer_help_share"></button></li>
    <li data-step="2"><span class="n" aria-hidden="true">2</span><div><strong data-t="viewer_step2_title"></strong><p data-t="viewer_step2_text"></p></div><button id="crop" class="btn" disabled data-t="viewer_crop" data-t-data-help="viewer_help_crop"></button></li>
    <li data-step="3"><span class="n" aria-hidden="true">3</span><div><strong data-t="viewer_step3_title"></strong><p data-t="viewer_step3_text"></p></div><div class="step-controls"><div class="field" id="algorithm-field"></div><button id="enhance" class="btn" disabled data-t-data-help="viewer_help_enhance"></button></div></li>
  </ol>
  <p id="status" role="status" aria-live="polite"></p>
  <div class="capture-preview"><video muted playsinline data-t-aria-label="viewer_preview_label"></video><div id="selection" hidden></div><button id="exit-fullscreen" class="btn" data-t="viewer_exit_fullscreen"></button></div>
  <div class="viewer-bar"><button id="fullscreen" class="btn" disabled data-t="viewer_fullscreen" data-t-data-help="viewer_help_fullscreen"></button><button id="stop" class="btn quiet" disabled data-t="viewer_stop" data-t-data-help="viewer_help_stop"></button><span class="muted" data-t="viewer_capture_note"></span></div>
</main>`;
const video = root.querySelector<HTMLVideoElement>("video")!;
const preview = root.querySelector<HTMLDivElement>(".capture-preview")!;
const selection = root.querySelector<HTMLDivElement>("#selection")!;
const status = root.querySelector<HTMLParagraphElement>("#status")!;
const share = root.querySelector<HTMLButtonElement>("#share")!,
  cropButton = root.querySelector<HTMLButtonElement>("#crop")!,
  enhance = root.querySelector<HTMLButtonElement>("#enhance")!,
  stopButton = root.querySelector<HTMLButtonElement>("#stop")!,
  fullscreen = root.querySelector<HTMLButtonElement>("#fullscreen")!;
// The upscaler menu: WebScaly's own dropdown, like Settings (the engine names stay as they are).
const algorithm = new DomDropdown(
  [{ value: "spatial", key: "engine_spatial" }, { value: "anime4k", text: "Anime4K" }, { value: "fsrcnnx", text: "FSRCNNX" }],
  "viewer_algorithm",
  (value) => {
    const next = { ...settings, ...expandPicture(settings, { algorithm: value as Settings["algorithm"] }, levels) };
    void confirmLoad(settings, next).then((ok) => {
      if (!ok) return void (algorithm.value = settings.algorithm);
      settings = next;
      void enable();
    });
  },
);
algorithm.root.querySelector("button")!.dataset.tDataHelp = "viewer_help_algorithm";
root.querySelector("#algorithm-field")!.append(algorithm.root);
let sharingEpoch = 0;
const main = root.querySelector<HTMLElement>(".viewer")!;
const step = (n: number) => (main.dataset.step = String(n));
let stream: MediaStream | undefined,
  renderer: VideoRenderer | undefined,
  crop: Crop | undefined,
  selecting = false,
  anchor: { x: number; y: number } | undefined,
  previousCrop: Crop | undefined,
  /** Whether enhancement was running when area selection started; a cancelled selection restores it. */
  wasEnhancing = false;
let settings: Settings = { ...DEFAULTS, enabled: true, scale: "2" };
/** What the status line says, kept as a message (or a renderer status) so it follows the language. */
let said: Msg | Diagnostics | string | (() => string) = msg("viewer_status_begin");
let lede: Msg = msg("viewer_lede");
const saidText = () =>
  typeof said === "string" ? said : typeof said === "function" ? said() : "state" in said ? statusText(said) : text(said);
/** Status line; errors get their own style and role so they are not mistaken for progress. */
function say(message: Msg | Diagnostics | string | (() => string), tone: "info" | "error" = "info") {
  said = typeof message === "object" && "state" in message ? { ...message } : message;
  status.textContent = saidText();
  status.dataset.tone = tone;
}
/** Enhance works on the whole shared picture until an area is selected; the label says which. */
const enhanceLabel = () => (enhance.textContent = crop ? t("viewer_enhance_area") : t("viewer_enhance_whole"));
function relabel() {
  document.title = t("viewer_title");
  localizeTree(root);
  algorithm.paint();
  enhanceLabel();
  root.querySelector("#source")!.textContent = text(lede);
  status.textContent = saidText();
}
const sourceTab = Number(new URLSearchParams(location.search).get("source"));
if (chrome?.runtime?.id && sourceTab > 0) {
  share.disabled = true;
  void chrome.runtime
    .sendMessage({ type: "webscaly:viewer-config", tabId: sourceTab })
    .then((result) => {
      if (!result?.ok) {
        share.disabled = true;
        say(result?.errorKey ? msg(result.errorKey, result.errorParams) : result?.error ?? msg("viewer_approve_source"));
        return;
      }
      settings = {
        ...result.value.settings,
        enabled: true,
        controls: false,
        comparison: false,
        hud: false,
      };
      lede = msg("viewer_source", { host: new URL(result.value.origin).hostname });
      root.querySelector("#source")!.textContent = text(lede);
      algorithm.value = settings.algorithm;
      share.disabled = false;
    })
    .catch(() => {
      share.disabled = true;
      say(msg("viewer_reload"));
    });
}
function stop() {
  sharingEpoch++;
  renderer?.dispose();
  renderer = undefined;
  stream?.getTracks().forEach((t) => t.stop());
  stream = undefined;
  video.srcObject = null;
  share.disabled = false;
  cropButton.disabled =
    enhance.disabled =
    stopButton.disabled =
    fullscreen.disabled =
      true;
  selection.hidden = true;
  selecting = false;
  anchor = undefined;
  wasEnhancing = false;
  preview.classList.remove("selecting");
  say(msg("viewer_stopped"));
  step(1);
  // The control that had focus may now be disabled; keep keyboard users at the start of the flow.
  if (document.activeElement instanceof HTMLButtonElement && document.activeElement.disabled) share.focus();
}
share.addEventListener("click", async () => {
  stop();
  share.disabled = true;
  const expected = sharingEpoch;
  try {
    // Chrome's chooser is the permission boundary; no screenshot polling or CORS proxy.
    const chosen = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: "browser", frameRate: { ideal: 60, max: 60 } },
      audio: false,
      selfBrowserSurface: "exclude",
      monitorTypeSurfaces: "exclude",
      surfaceSwitching: "exclude",
    } as DisplayMediaStreamOptions);
    if (expected !== sharingEpoch) {
      chosen.getTracks().forEach((t) => t.stop());
      return;
    }
    stream = chosen;
    await validateSource();
    if (expected !== sharingEpoch) return;
    const track = stream.getVideoTracks()[0];
    if (track.getSettings().displaySurface !== "browser")
      throw Object.assign(new Error("Choose a Chrome tab rather than a window or screen."), { key: "error_choose_tab" });
    track.addEventListener("ended", stop, { once: true });
    video.srcObject = stream;
    await video.play();
    await new Promise<void>((resolve) =>
      video.requestVideoFrameCallback(() => resolve()),
    );
    crop = undefined;
    enhanceLabel();
    cropButton.disabled =
      enhance.disabled =
      stopButton.disabled =
      fullscreen.disabled =
        false;
    say(msg("viewer_sharing"));
    step(2);
    cropButton.focus();
  } catch (error) {
    stop();
    // A formatter, so the message follows a later language change (raw browser errors stay as they are).
    say(() => t("viewer_not_started", { error: errorText(error) }), "error");
  }
});
cropButton.addEventListener("click", async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  // While dragging, the native picture is shown so the area can be framed on what the tab really shows.
  // A selection started during another selection keeps the state from before the first one.
  if (!selecting) wasEnhancing = !!renderer;
  renderer?.dispose();
  renderer = undefined;
  selecting = true;
  previousCrop = crop;
  selection.hidden = true;
  preview.classList.add("selecting");
  say(msg("viewer_drag"));
});
/**
 * Leaves area selection without a new area: the previous area (or the whole picture) is kept, and
 * enhancement is on again only if it was on before the selection started.
 */
function restoreSelection(message: Msg, tone: "info" | "error" = "info") {
  selecting = false;
  anchor = undefined;
  // A drag in progress has already written a partial area.
  crop = previousCrop;
  selection.hidden = true;
  enhanceLabel();
  preview.classList.remove("selecting");
  say(message, tone);
  if (wasEnhancing) void enable(message);
  wasEnhancing = false;
}
// Escape leaves area selection and keeps the previous area (or the whole picture).
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !selecting) return;
  restoreSelection(msg(previousCrop ? "viewer_cancel_kept" : "viewer_cancel_whole"));
});
fullscreen.addEventListener("click", () => {
  void preview.requestFullscreen().catch((error) => {
    say((error as Error).message, "error");
  });
});
root.querySelector("#exit-fullscreen")!.addEventListener("click", () => {
  void document.exitFullscreen().catch((error) => {
    say((error as Error).message, "error");
  });
});
function position(event: PointerEvent) {
  const r = video.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)),
    y: Math.max(0, Math.min(1, (event.clientY - r.top) / r.height)),
  };
}
preview.addEventListener("pointerdown", (e) => {
  if (!selecting) return;
  anchor = position(e);
  preview.setPointerCapture(e.pointerId);
  e.preventDefault();
});
preview.addEventListener("pointermove", (e) => {
  if (!anchor || !selecting) return;
  const p = position(e);
  crop = {
    left: Math.min(p.x, anchor.x),
    top: Math.min(p.y, anchor.y),
    width: Math.abs(p.x - anchor.x),
    height: Math.abs(p.y - anchor.y),
  };
  selection.hidden = false;
  Object.assign(selection.style, {
    left: `${crop.left * 100}%`,
    top: `${crop.top * 100}%`,
    width: `${crop.width * 100}%`,
    height: `${crop.height * 100}%`,
  });
});
preview.addEventListener("pointerup", () => {
  if (!anchor) return;
  if (!crop || crop.width < 0.02 || crop.height < 0.02) {
    restoreSelection(msg(previousCrop ? "viewer_too_small_kept" : "viewer_too_small"), "error");
    return;
  }
  anchor = undefined;
  selecting = false;
  wasEnhancing = false;
  preview.classList.remove("selecting");
  enhanceLabel();
  step(3);
  // A completed selection is the request to enhance it: no second click on Enhance.
  const selected = msg("viewer_selected_enhancing");
  say(selected);
  void enable(selected);
  enhance.focus();
});
/**
 * Starts (or restarts) enhancement of the shared picture. With `note`, the status line keeps that message
 * instead of the renderer's progress, unless enhancement fails or is skipped.
 */
async function enable(note?: Msg) {
  if (!stream) return;
  renderer?.dispose();
  selection.hidden = true;
  // The note covers the start only: a picture that will not be enhanced (failed, or skipped by the size
  // limit) says so.
  const report = (d: Diagnostics) => {
    if (note && d.state !== "unavailable" && d.state !== "skipped") return;
    say(d, d.state === "unavailable" ? "error" : "info");
  };
  renderer = new VideoRenderer(
    video,
    settings,
    (p) => (chrome?.runtime?.id ? chrome.runtime.getURL(p) : `./${p}`),
    (_s, patch) => {
      settings = { ...settings, ...patch };
    },
    {
      crop,
      // Keep the status line in step with the renderer (failures included), not just its first state.
      onState: report,
    },
  );
  const started = renderer;
  await started.start();
  // A newer selection or a stop may have replaced this renderer while it started.
  if (renderer === started) report(started.diagnostics);
}
enhance.addEventListener("click", () => {
  void enable();
});
stopButton.addEventListener("click", stop);
window.addEventListener("pagehide", stop);

async function validateSource() {
  if (!globalThis.chrome?.runtime?.id || sourceTab <= 0) return;
  try {
    const r = await chrome.runtime.sendMessage({
      type: "webscaly:viewer-config",
      tabId: sourceTab,
    });
    if (!r?.ok) {
      stop();
      share.disabled = true;
      say(msg("viewer_access_removed"), "error");
    }
  } catch {
    stop();
    share.disabled = true;
  }
}
if (globalThis.chrome?.runtime?.id) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.webscalyConfig) return;
    void readConfiguration().then((c) => (levels = c.preferences.levels), () => {});
    void validateSource();
  });
  chrome.permissions.onRemoved.addListener(() => {
    void validateSource();
  });
}

if (globalThis.chrome?.runtime?.id && !(sourceTab > 0)) {
  share.disabled = true;
  say(msg("viewer_open_from_popup"));
}
relabel();
subscribeLocale(relabel);
attachHelp(root);
