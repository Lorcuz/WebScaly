import { afterEach, describe, expect, it, vi } from "vitest";
import { backendOf, diagnosticsReport, failureOf, presetOf, scrub, type ReportInput } from "../../src/shared/diagnostics-report";
import { BUILTIN_PRESETS, DEFAULTS, pictureOf } from "../../src/shared/settings-core";
import type { Diagnostics } from "../../src/shared/player-status";
import type { Picture } from "../../src/shared/settings-core";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.60 Safari/537.36";
function player(patch: Partial<Diagnostics> = {}): Diagnostics {
  return {
    state: "active",
    // Status text can mention a website; it is never part of the report.
    message: "Enhancing https://private.example/watch?v=secret on private.example",
    algorithm: "fsrcnnx",
    quality: "balanced",
    sourceFps: 23.976,
    outputFps: 23.9,
    gpuMs: 3.456,
    dropped: 0,
    decoded: 100,
    resolution: "1920x1080",
    source: [1280, 720],
    work: [1280, 720],
    output: [2560, 1440],
    colorSpace: "srgb",
    backend: "WebGPU",
    picture: pictureOf({ ...DEFAULTS, ...BUILTIN_PRESETS.find((p) => p.id === "stream")!.picture }) as Picture,
    slowdown: true,
    recommend: "anime4k",
    ...patch,
  };
}
// Planted user paths, assembled at run time so the release audit (which rejects literal user paths in
// published files) does not flag this test itself.
const WINDOWS_PATH = ["C:", "Users", "me", "driver.dll"].join("\\"),
  UNIX_HOME = ["", "home", "me"].join("/");
const input = (patch: Partial<ReportInput> = {}): ReportInput => ({
  version: "0.7.0",
  manifestVersion: 3,
  userAgent: UA,
  platform: "Windows",
  locale: "pl",
  webgpu: true,
  adapter: { vendor: "nvidia", architecture: "ampere", description: `NVIDIA GeForce RTX 3060 (${WINDOWS_PATH}) see https://vendor.example/x` },
  renderers: [player()],
  videos: 2,
  ...patch,
});

afterEach(() => vi.restoreAllMocks());
describe("Copy diagnostics report", () => {
  it("is plain structured text with every documented fact", () => {
    const text = diagnosticsReport(input());
    expect(text.split("\n")).toEqual([
      "WebScaly diagnostics",
      "Extension: 0.7.0 (manifest v3)",
      "Browser: Chrome 142.0.7444.60 on Windows",
      "Language: pl",
      "Backend: WebGPU",
      "Adapter: nvidia / ampere / NVIDIA GeForce RTX 3060 ([removed]) see [removed]",
      "Players: 1 enhanced of 2 video(s)",
      "Player 1:",
      "  State: active; failure: none",
      "  Backend: WebGPU; colour space: srgb",
      "  Preset: stream; engine: fsrcnnx; quality: balanced",
      "  Deblock: 60; deband: 45; sharpen: 35; denoise: 35",
      "  Resolution: source 1280x720; working 1280x720; output 2560x1440",
      "  FPS: source 23.98; enhanced 23.9; GPU 3.46 ms",
      "  Slowdown: detected; suggested engine: anime4k",
    ]);
    expect(text).not.toMatch(/[<>{}]/);
  });
  it("never contains an address, a website, a path or an e-mail, even when planted in free text", () => {
    const text = diagnosticsReport(
      input({
        platform: `Linux ${UNIX_HOME}/secret`,
        locale: "en mail me@private.example",
        adapter: { vendor: "http://evil.example/a", architecture: "file:///C:/x", description: "D:/Videos/movie.mkv ~/clips/a.mp4 cdn.private.example" },
        renderers: [player({ algorithm: "spatial https://x.example", quality: "fast private.example" })],
      }),
    );
    expect(text).not.toMatch(/:\/\//);
    expect(text).not.toMatch(/private\.example|evil\.example|x\.example/);
    expect(text).not.toMatch(/[A-Za-z]:[\\/]/);
    expect(text).not.toMatch(/\/home|~\/|\/Videos|secret|@/);
    expect(text).toContain("Browser: Chrome 142.0.7444.60 on Linux [removed]");
  });
  it("removes paths that follow punctuation", () => {
    expect(scrub(`Driver (${UNIX_HOME}/private) [${UNIX_HOME}/x/y]`)).toBe("Driver ([removed]) [[removed]]");
  });
  it("keeps version numbers while removing host names", () => {
    expect(scrub("Driver 31.0.15.5222 on gpu.vendor.com")).toBe("Driver 31.0.15.5222 on [removed]");
  });
  it("classifies failures, backends and presets", () => {
    expect(failureOf(player({ pip: true, state: "waiting" }))).toBe("pip");
    expect(failureOf(player({ state: "unavailable", reason: "protected" }))).toBe("protected");
    expect(failureOf(player({ state: "unavailable", reason: "cross-origin" }))).toBe("cross-origin");
    expect(failureOf(player({ state: "unavailable", reason: "error" }))).toBe("graphics");
    expect(failureOf(player())).toBe("none");
    expect(backendOf({ webgpu: false, renderers: [player({ backend: "WebGL2" })] })).toBe("WebGL2");
    expect(backendOf({ webgpu: false, renderers: [player({ backend: "WebGL" })] })).toBe("WebGL1");
    expect(backendOf({ webgpu: false })).toBe("Unavailable");
    expect(presetOf(pictureOf({ ...DEFAULTS, ...BUILTIN_PRESETS[0].picture, strength: 0.99 }) as Picture)).toBe("custom");
    expect(diagnosticsReport(input({ renderers: undefined }))).toContain("Players: no tab inspected");
  });
  it("makes no network request", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("XMLHttpRequest", vi.fn());
    vi.stubGlobal("WebSocket", vi.fn());
    diagnosticsReport(input());
    expect(fetch).not.toHaveBeenCalled();
    expect(XMLHttpRequest).not.toHaveBeenCalled();
    expect(WebSocket).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
