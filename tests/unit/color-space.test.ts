import { afterEach, describe, expect, it, vi } from "vitest";
import { canvasColorSpace, screenIsP3, videoPrimaries } from "../../src/core/color-space";
import { pictureBox, LOUPE_STEPS } from "../../src/core/overlay";

afterEach(() => vi.unstubAllGlobals());
describe("wide-gamut output", () => {
  it("uses Display P3 only for wide-primaries video on a P3 screen; everything else stays sRGB", () => {
    expect(canvasColorSpace(true, "bt2020")).toBe("display-p3");
    expect(canvasColorSpace(true, "smpte432")).toBe("display-p3");
    for (const primaries of ["bt709", "bt470bg", "smpte170m", null, undefined, ""])
      expect(canvasColorSpace(true, primaries)).toBe("srgb");
    expect(canvasColorSpace(false, "bt2020")).toBe("srgb");
  });
  it("falls back to sRGB where the screen or frame cannot be described", () => {
    expect(screenIsP3()).toBe(false); // no matchMedia here
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(color-gamut: p3)" }));
    expect(screenIsP3()).toBe(true);
    expect(videoPrimaries({} as HTMLVideoElement)).toBeNull(); // no VideoFrame here
    const close = vi.fn();
    vi.stubGlobal("VideoFrame", vi.fn(function () { return { colorSpace: { primaries: "bt2020" }, close }; }));
    expect(videoPrimaries({} as HTMLVideoElement)).toBe("bt2020");
    expect(close).toHaveBeenCalledTimes(1);
    vi.stubGlobal("VideoFrame", vi.fn(function () { throw new Error("no frame yet"); }));
    expect(videoPrimaries({} as HTMLVideoElement)).toBeNull();
  });
});
describe("split handle and loupe geometry", () => {
  it("places the picture inside the player box like object-fit", () => {
    const box = (...args: Parameters<typeof pictureBox>) =>
      Object.fromEntries(Object.entries(pictureBox(...args)).map(([k, v]) => [k, Math.round(v * 1000) / 1000 + 0]));
    expect(box(1000, 1000, 1920, 1080, "contain")).toEqual({ x: 0, y: 218.75, width: 1000, height: 562.5 });
    expect(box(1000, 500, 1000, 1000, "cover")).toEqual({ x: 0, y: -250, width: 1000, height: 1000 });
    expect(box(800, 600, 1920, 1080, "fill")).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    expect(box(800, 600, 0, 0, "contain")).toEqual({ x: 0, y: 0, width: 800, height: 600 });
  });
  it("cycles the loupe off, 2x, 4x", () => {
    expect([...LOUPE_STEPS]).toEqual([0, 2, 4]);
  });
});
