// The 0.8.0 runtime optimizations that change no output: a reused colour table in the content hint, and the
// popup keeping its status object when a poll returns the same data.
import { describe, expect, it } from "vitest";
import { animationScore } from "../../src/core/content-hint";
import { sameStatus } from "../../src/ui/state";
import type { PlayerStatus } from "../../src/shared/player-status";

/** The palette term the hint used before: distinct 15-bit colours counted with a Set. */
function paletteWithSet(rgba: Uint8Array, w: number, h: number) {
  const colors = new Set<number>();
  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      colors.add(((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3));
    }
  return colors.size;
}
function frame(w: number, h: number, seed: number) {
  const rgba = new Uint8Array(w * h * 4);
  let s = seed;
  for (let i = 0; i < rgba.length; i += 4) {
    s = (s * 1103515245 + 12345) >>> 0;
    rgba[i] = 60 + (s % 120);
    rgba[i + 1] = 60 + ((s >> 8) % 120);
    rgba[i + 2] = 60 + ((s >> 16) % 120);
    rgba[i + 3] = 255;
  }
  return rgba;
}

describe("content hint colour table", () => {
  it("scores every frame the same whether it is scored alone or between others", () => {
    const a = frame(96, 54, 1),
      b = frame(96, 54, 2),
      flat = new Uint8Array(96 * 54 * 4).fill(128);
    const alone = [animationScore(a, 96, 54), animationScore(b, 96, 54), animationScore(flat, 96, 54)];
    for (let round = 0; round < 3; round++) {
      expect(animationScore(a, 96, 54)).toBe(alone[0]);
      expect(animationScore(flat, 96, 54)).toBe(alone[2]);
      expect(animationScore(b, 96, 54)).toBe(alone[1]);
    }
    // The noisy test frames use about two thousand colours, so a stamp left from the previous frame would change the score.
    expect(paletteWithSet(a, 96, 54)).toBeGreaterThan(1000);
  });
});

describe("popup status polling", () => {
  const status = (fps: number): PlayerStatus =>
    ({ videos: 1, renderers: [{ state: "active", outputFps: fps }], embeds: [], frames: [] }) as unknown as PlayerStatus;
  it("keeps the previous status when a poll returns the same data", () => {
    expect(sameStatus(status(30), status(30))).toBe(true);
    expect(sameStatus(undefined, undefined)).toBe(true);
    expect(sameStatus(null, null)).toBe(true);
  });
  it("takes a new status when anything changed", () => {
    expect(sameStatus(status(30), status(29.97))).toBe(false);
    expect(sameStatus(undefined, status(30))).toBe(false);
    expect(sameStatus(status(30), null)).toBe(false);
  });
});
