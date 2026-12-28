// The confirmation before a heavy upscaler, level or frame generation choice (shared/gpu-gate.ts). One dialog
// for every page that lets you choose: popup, Settings, Setup, the viewer and the on-video toolbar.
import "./load-gate.css";
import { GPU_PROFILE_KEY, gateFor, isHeavier, MUTED_KEY, type Gate, type GateKey, type VideoFacts } from "../shared/gpu-gate";
import type { GpuProfile, LoadAdvice } from "../shared/gpu-load";
import { formatNumber, t } from "../shared/i18n";
import type { Settings } from "../shared/settings-core";

async function detect(): Promise<GpuProfile> {
  const session = globalThis.chrome?.storage?.session;
  const cached = (await session?.get(GPU_PROFILE_KEY))?.[GPU_PROFILE_KEY] as GpuProfile | undefined;
  if (cached?.kind) return cached;
  // The card catalog is loaded only here: a page opens without it once the answer is cached.
  const [{ readGpu }, { judgeGpu, isSoftwareRenderer }] = await Promise.all([import("./gpu-read"), import("../shared/gpu-catalog")]);
  const report = await readGpu();
  // A hardware WebGPU adapter is what the renderer uses, whatever WebGL falls back to.
  if (report.webgpu && !report.webgpu.fallback && isSoftwareRenderer(report.webgl)) delete report.webgl;
  const verdict = judgeGpu(report);
  let profile: GpuProfile = { kind: "unknown" };
  if (verdict.kind === "software") profile = { kind: "software" };
  else if (verdict.kind === "known") {
    const { score, model } = verdict.match;
    profile = { kind: "known", name: model.name, score, vendor: model.vendor, ...(model.integrated && { integrated: true }) };
  }
  void session?.set({ [GPU_PROFILE_KEY]: profile });
  return profile;
}
let detected: Promise<GpuProfile> | undefined;
/** The graphics card, read once; pages call this when they open so that a later click does not wait for it. */
export const gpuProfile = () =>
  (detected ??= detect()
    .catch((): GpuProfile => ({ kind: "unknown" }))
    .then((p) => (known = p)));
/** The same answers once read, so that a choice with nothing to ask about is applied at once. */
let known: GpuProfile | undefined,
  quiet: GateKey[] = [];
/** Call when a page with choices opens. */
export function prepareGate() {
  void gpuProfile();
  void mutedWarnings().then((m) => (quiet = m));
  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes[MUTED_KEY]) void mutedWarnings().then((m) => (quiet = m));
  });
}
/** Whether confirmLoad may have to ask: false means the choice can go ahead right now. */
export const mayAsk = (current: Settings, next: Settings, video?: VideoFacts) =>
  isHeavier(current, next, video) && (!known || !!gateFor(current, next, known, video, quiet));

export async function mutedWarnings(): Promise<GateKey[]> {
  const stored = (await globalThis.chrome?.storage?.local?.get(MUTED_KEY))?.[MUTED_KEY];
  return Array.isArray(stored) ? (stored as GateKey[]) : [];
}
export const resetWarnings = () => chrome.storage.local.remove(MUTED_KEY);

export interface ActivateOptions {
  video?: VideoFacts;
  /** The on-video toolbar's frame is only as tall as its bar: it makes room for the dialog. */
  reserve?: (height: number) => Promise<void>;
}
let open = false;
/** True when the choice may go ahead: nothing to warn about, muted, or confirmed. */
export async function confirmLoad(current: Settings, next: Settings, options: ActivateOptions = {}): Promise<boolean> {
  if (!isHeavier(current, next, options.video)) return true;
  if (open) return false;
  open = true;
  try {
    const [gpu, muted] = await Promise.all([gpuProfile(), mutedWarnings()]);
    const gate = gateFor(current, next, gpu, options.video, muted);
    if (!gate) return true;
    const answer = await ask(gate, gpu, next, options);
    if (answer.ok && answer.mute) await chrome.storage.local.set({ [MUTED_KEY]: [...new Set([...muted, gate.key])] });
    return answer.ok;
  } finally {
    open = false;
  }
}

function change(advice: LoadAdvice, next: Settings) {
  switch (advice.kind) {
    case "frameGenOff":
      return t("load_try_fg_off");
    case "frameGen2":
      return t("load_try_fg_2");
    case "frameGenFast":
      return t("load_try_fg_fast", { quality: t("quality_fast") });
    case "quality":
      return `${engine(next.algorithm)} · ${t(`quality_${advice.quality}`)}`;
    case "spatial":
      return engine("spatial");
    case "size":
      return t("load_try_size", { height: advice.height });
  }
}
const engine = (key: GateKey) => (key === "frameGen" ? t("load_cause_fg") : t(`engine_${key}`));
const CAUSE = { upscaler: "load_cause_upscaler", frameGen: "load_cause_fg", combined: "load_cause_both" } as const;
const ICONS = {
  warn: '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4"/><path d="M12 17h.01"/>',
  danger: '<path d="M8 3h8l5 5v8l-5 5H8l-5-5V8l5-5z"/><path d="M12 8v5"/><path d="M12 16h.01"/>',
};

function ask(gate: Gate, gpu: GpuProfile, next: Settings, { reserve }: ActivateOptions) {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const dialog = el("dialog", "", "load-gate");
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-labelledby", "load-gate-title");
  dialog.setAttribute("aria-describedby", "load-gate-text");
  dialog.dataset.level = gate.level;
  const heading = el("h2", "");
  heading.id = "load-gate-title";
  heading.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[gate.level]}</svg>`;
  heading.append(el("span", t(gate.level === "danger" ? "load_danger" : "load_warn")));
  const body = el("div");
  body.id = "load-gate-text";
  const e = gate.estimate;
  if (!e) body.append(el("p", t("load_software")));
  else if (gpu.kind === "known") {
    body.append(
      el("p", t("load_reason", { ms: formatNumber(e.ms, 1), budget: formatNumber(e.budgetMs, 1), fps: gate.input.fps, gpu: gpu.name })),
      el("p", t("load_bottleneck", { cause: t(CAUSE[e.cause]) })),
    );
    if (e.advice) body.append(el("p", t("load_try", { change: change(e.advice, next) }), "load-gate-hint"));
    body.append(el("p", t("load_basis", { size: `${gate.input.source[1]}p → ${gate.input.output[1]}p`, fps: gate.input.fps }), "load-gate-basis"));
  }
  const mute = el("input");
  mute.type = "checkbox";
  const label = el("label", "", "load-gate-mute");
  label.append(mute, el("span", t("gate_mute", { engine: engine(gate.key) })));
  const cancel = el("button", t("gate_cancel"), "load-gate-cancel"),
    confirm = el("button", t("gate_confirm"), "load-gate-confirm");
  cancel.type = confirm.type = "button";
  const actions = el("div", "", "load-gate-actions");
  actions.append(cancel, confirm);
  dialog.append(heading, body, label, actions);
  document.body.append(dialog);
  const before = document.activeElement as HTMLElement | null;
  return new Promise<{ ok: boolean; mute: boolean }>((resolve) => {
    const finish = (ok: boolean) => {
      dialog.close();
      dialog.remove();
      void reserve?.(0);
      before?.focus?.({ preventScroll: true });
      resolve({ ok, mute: mute.checked });
    };
    cancel.addEventListener("click", () => finish(false));
    confirm.addEventListener("click", () => finish(true));
    // Escape would also close an extension popup: it answers the dialog instead.
    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    });
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.showModal();
    cancel.focus();
    // scrollHeight: the frame may still be too short to lay the whole dialog out.
    void reserve?.(dialog.scrollHeight + 12);
  });
}
