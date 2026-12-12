// Frame generation's hardware advice (Setup and Settings only; the popup only shows the short notice): the
// graphics card this browser reports, matched against `gpu-catalog.ts`, and what suits it. The renderer name
// is read on this computer and never sent anywhere.
import { useEffect, useState } from "react";
import { IconAlertTriangle, IconCpu } from "@tabler/icons-react";
import { judgeGpu, type GpuReport, type GpuTier, type GpuVerdict } from "../shared/gpu-catalog";
import { t, type Key } from "../shared/i18n";
import { engineName, qualityName, useLocale } from "./i18n";

/**
 * WebGPU's adapter info (Chrome usually leaves `description` empty for privacy), then WebGL's
 * WEBGL_debug_renderer_info, which names the card in ANGLE's form. The WebGL context is released at once.
 */
export async function readGpu(): Promise<GpuReport> {
  const report: GpuReport = {};
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    if (adapter) {
      const info =
        (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info ??
        (await (adapter as GPUAdapter & { requestAdapterInfo?: () => Promise<GPUAdapterInfo> }).requestAdapterInfo?.());
      report.webgpu = {
        description: info?.description,
        device: info?.device,
        vendor: info?.vendor,
        architecture: info?.architecture,
        fallback: (info as (GPUAdapterInfo & { isFallbackAdapter?: boolean }) | undefined)?.isFallbackAdapter,
      };
    }
  } catch {
    /* No WebGPU: WebGL may still name the card. */
  }
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null;
    if (gl) {
      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      if (typeof renderer === "string") report.webgl = renderer;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    /* WebGL unavailable or blocked. */
  }
  return report;
}

let pending: Promise<GpuVerdict> | undefined;
/** Read once per page: the card does not change while a page is open. */
export const gpuVerdict = () => (pending ??= readGpu().then(judgeGpu, () => ({ kind: "unknown", raw: "" }) as GpuVerdict));

export function useGpuVerdict() {
  const [verdict, setVerdict] = useState<GpuVerdict>();
  useEffect(() => {
    let live = true;
    void gpuVerdict().then((v) => live && setVerdict(v));
    return () => {
      live = false;
    };
  }, []);
  return verdict;
}

const BADGE: Record<GpuTier | "unknown", Key> = {
  top: "gpu_badge_top",
  high: "gpu_badge_high",
  mid: "gpu_badge_mid",
  entry: "gpu_badge_entry",
  low: "gpu_badge_low",
  unknown: "gpu_badge_unknown",
};
const ADVICE: Record<GpuTier, Key> = {
  top: "gpu_rec_top",
  high: "gpu_rec_high",
  mid: "gpu_rec_mid",
  entry: "gpu_rec_entry",
  low: "gpu_rec_low",
};
/** The advice for a verdict, with the interface's own names for the modes and upscalers. */
export function gpuAdvice(verdict: GpuVerdict): { name: string; badge: string; tier: GpuTier | "unknown"; advice: string; reported?: string } {
  const names = {
    quality: qualityName("quality"),
    balanced: qualityName("balanced"),
    fast: qualityName("fast"),
    spatial: engineName("spatial"),
  };
  if (verdict.kind === "known") {
    const tier = verdict.match.tier;
    return { name: verdict.match.model.name, tier, badge: t(BADGE[tier]), advice: t(ADVICE[tier], names) };
  }
  if (verdict.kind === "software")
    return { name: t("gpu_software"), tier: "low", badge: t(BADGE.low), advice: t("gpu_rec_software"), reported: verdict.raw || undefined };
  return { name: t("gpu_unrecognized"), tier: "unknown", badge: t(BADGE.unknown), advice: t("gpu_rec_unknown", names), reported: verdict.raw || undefined };
}

/** The detected card, how well frame generation suits it and the settings that do. */
export function GpuAdvisor() {
  useLocale();
  const verdict = useGpuVerdict();
  if (!verdict)
    return (
      <div className="gpu-advisor" aria-busy="true">
        <span className="gpu-icon" aria-hidden="true">
          <IconCpu size={20} stroke={1.7} />
        </span>
        <div className="gpu-text">
          <span className="label">{t("gpu_title")}</span>
          <strong className="gpu-name">{t("gpu_detecting")}</strong>
        </div>
      </div>
    );
  const a = gpuAdvice(verdict);
  return (
    <div className="gpu-advisor" data-tier={a.tier} role="group" aria-label={t("gpu_title")}>
      <span className="gpu-icon" aria-hidden="true">
        <IconCpu size={20} stroke={1.7} />
      </span>
      <div className="gpu-text">
        <span className="label">{t("gpu_title")}</span>
        <span className="gpu-line">
          <strong className="gpu-name" translate={verdict.kind === "known" ? "no" : undefined}>
            {a.name}
          </strong>
          <span className="gpu-badge" data-tier={a.tier}>
            {a.badge}
          </span>
        </span>
        <p className="gpu-advice">{a.advice}</p>
        {a.reported && (
          <small className="gpu-reported" translate="no">
            {t("gpu_reported", { name: a.reported })}
          </small>
        )}
        <small className="gpu-estimate">{t("gpu_estimate")}</small>
      </div>
    </div>
  );
}

/** Shown while frame generation is on (Setup, Settings): it needs a reasonably capable graphics card and computer. */
export function FrameGenNotice() {
  useLocale();
  return (
    <p className="fg-notice" role="note">
      <IconAlertTriangle size={16} stroke={1.8} aria-hidden="true" />
      <span>{t("fg_hw_notice")}</span>
    </p>
  );
}
