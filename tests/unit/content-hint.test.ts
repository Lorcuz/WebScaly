import { describe, expect, it } from "vitest";
import { animationScore, ContentHint, NO_EVIDENCE, recommendEngine } from "../../src/core/content-hint";

const W = 96,
  H = 54;
function frame(pixel: (x: number, y: number) => [number, number, number]) {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) data.set([...pixel(x, y), 255], (y * W + x) * 4);
  return data;
}
// Deterministic pseudo-random texture standing in for camera grain.
let seed = 7;
const noise = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

describe("content hint", () => {
  it("scores flat cel-shaded frames as animation-like", () => {
    const cel = frame((x, y) =>
      (x - 48) ** 2 + (y - 27) ** 2 < 200 ? [230, 120, 90] : y < 30 ? [90, 160, 220] : [70, 140, 60],
    );
    expect(animationScore(cel, W, H)).toBeGreaterThan(0.7);
  });
  it("scores textured camera-like frames as live action", () => {
    const camera = frame((x, y) => {
      const base = 90 + 50 * Math.sin(x / 9) + 30 * Math.cos(y / 7);
      return [base + noise() * 40, base * 0.9 + noise() * 40, base * 0.8 + noise() * 40];
    });
    expect(animationScore(camera, W, H)).toBeLessThan(0.42);
  });
  it("treats black or white frames as no evidence", () => {
    expect(animationScore(frame(() => [2, 2, 2]), W, H)).toBe(NO_EVIDENCE);
    expect(animationScore(frame(() => [252, 252, 252]), W, H)).toBe(NO_EVIDENCE);
    // A real mid-grey score is evidence, not the sentinel.
    expect(NO_EVIDENCE).toBeNull();
  });
  it("respects padded row strides", () => {
    const stride = 512,
      padded = new Uint8Array(stride * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) padded.set([200, 100, 50, 255], y * stride + x * 4);
    expect(animationScore(padded, W, H, stride)).toBeGreaterThan(0.6);
  });
  it("needs sustained, consistent evidence and resists flipping on one frame", () => {
    const hint = new ContentHint();
    for (let i = 0; i < 3; i++) expect(hint.observe(0.9)).toBe("");
    expect(hint.observe(0.9)).toBe("animation");
    expect(hint.observe(0.2)).toBe("animation");
    for (let i = 0; i < 4; i++) hint.observe(0.2);
    expect(hint.value).toBe("animation");
    expect(hint.observe(0.2)).toBe("live");
    hint.reset();
    expect(hint.value).toBe("");
  });
  it("skips frames without evidence instead of letting fades and credits dilute the answer", () => {
    const hint = new ContentHint();
    for (let i = 0; i < 4; i++) hint.observe(0.9);
    expect(hint.value).toBe("animation");
    // A long dark scene or end credits: no evidence, no change.
    for (let i = 0; i < 20; i++) expect(hint.observe(NO_EVIDENCE)).toBe("animation");
  });
  it("does not decide on mixed evidence (an intro or title card between scenes)", () => {
    const hint = new ContentHint();
    // Average above the threshold, but too many samples disagree.
    for (const score of [0.95, 0.3, 0.95, 0.55, 0.95, 0.3, 0.95, 0.55]) hint.observe(score);
    expect(hint.value).toBe("");
  });
  it("suggests a better engine only on WebGPU and only when the engine in use does not suit the video", () => {
    expect(recommendEngine("animation", "spatial", "WebGPU")).toBe("anime4k");
    expect(recommendEngine("animation", "fsrcnnx", "WebGPU")).toBe("anime4k");
    expect(recommendEngine("animation", "anime4k", "WebGPU")).toBeUndefined();
    expect(recommendEngine("live", "anime4k", "WebGPU")).toBe("fsrcnnx");
    expect(recommendEngine("live", "spatial", "WebGPU")).toBeUndefined();
    expect(recommendEngine("live", "fsrcnnx", "WebGPU")).toBeUndefined();
    expect(recommendEngine("", "spatial", "WebGPU")).toBeUndefined();
    // The WebGL fallback runs Spatial Detail only: never suggest an engine it cannot run.
    for (const backend of ["WebGL2", "WebGL", "", undefined])
      for (const hint of ["animation", "live"] as const)
        for (const current of ["spatial", "anime4k", "fsrcnnx"] as const)
          expect(recommendEngine(hint, current, backend), `${hint} ${current} ${backend}`).toBeUndefined();
  });
});
