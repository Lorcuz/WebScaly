import { useState } from "react";
import { IconCopy, IconCheck } from "@tabler/icons-react";
import { getLocale, t } from "../shared/i18n";
import { diagnosticsReport, type AdapterFacts } from "../shared/diagnostics-report";
import type { PlayerStatus } from "../shared/player-status";
import { isExtension, VERSION } from "./client";

/** The adapter's own description, read locally (no network). */
async function adapterFacts(): Promise<{ webgpu: boolean; adapter?: AdapterFacts }> {
  try {
    if (!navigator.gpu) return { webgpu: false };
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { webgpu: false };
    const info =
      (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info ??
      (await (adapter as GPUAdapter & { requestAdapterInfo?: () => Promise<GPUAdapterInfo> }).requestAdapterInfo?.());
    return { webgpu: true, adapter: { vendor: info?.vendor, architecture: info?.architecture, description: info?.description } };
  } catch {
    return { webgpu: false };
  }
}
/** Builds the plain-text report for the inspected tab (if any) and copies it; nothing leaves the device. */
export async function copyDiagnostics(status?: PlayerStatus | null) {
  const gpu = await adapterFacts();
  const text = diagnosticsReport({
    version: VERSION,
    manifestVersion: isExtension ? chrome.runtime.getManifest().manifest_version : 3,
    userAgent: navigator.userAgent,
    platform: (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform,
    locale: getLocale(),
    webgpu: gpu.webgpu,
    adapter: gpu.adapter,
    renderers: status?.renderers,
    videos: status?.videos,
  });
  await navigator.clipboard.writeText(text);
  return text;
}
export function CopyDiagnostics({ status, className = "btn small" }: { status?: PlayerStatus | null; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className={className}
      data-diagnostics-copy=""
      onClick={() =>
        void copyDiagnostics(status).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }, () => setCopied(false))
      }
    >
      {copied ? <IconCheck size={15} stroke={1.8} aria-hidden="true" /> : <IconCopy size={15} stroke={1.8} aria-hidden="true" />}
      <span aria-live="polite">{copied ? t("diag_copied") : t("diag_copy_text")}</span>
    </button>
  );
}
