import { describe, expect, it } from "vitest";
import { FSRCNNX_GATE } from "../../src/core/renderer";
import { judgeGpu } from "../../src/shared/gpu-catalog";
import { estimateLoad, NATIVE_UP_TO, referenceCost, type GpuProfile, type LoadInput } from "../../src/shared/gpu-load";

const base: LoadInput = {
  algorithm: "spatial",
  quality: "quality",
  maxHeight: 2160,
  frameGen: 1,
  frameGenQuality: "quality",
  source: [1280, 720],
  output: [1920, 1080],
  fps: 30,
};
const input = (patch: Partial<LoadInput> = {}): LoadInput => ({ ...base, ...patch });
function profile(renderer: string): GpuProfile {
  const v = judgeGpu({ webgl: renderer });
  if (v.kind !== "known") return { kind: v.kind };
  const { score, model } = v.match;
  return { kind: "known", name: model.name, score, vendor: model.vendor, integrated: model.integrated };
}
const reference = profile("NVIDIA GeForce RTX 4060 Ti");
const level = (patch: Partial<LoadInput>, gpu: GpuProfile) => estimateLoad(input(patch), gpu)?.level;

describe("calibration against the RTX 4060 Ti measurements (GPU timestamps, 2026-12-28)", () => {
  // [engine, level, source, output, frame generation, measured ms per decoded frame]
  const cases = [
    ["spatial", "quality", 720, 1080, 1, 0.262],
    ["spatial", "quality", 1080, 2160, 1, 0.983],
    ["anime4k", "fast", 720, 1080, 1, 0.983],
    ["anime4k", "balanced", 720, 1080, 1, 1.507],
    ["anime4k", "quality", 720, 1080, 1, 3.408],
    ["anime4k", "quality", 1080, 2160, 1, 5.177],
    ["fsrcnnx", "quality", 720, 1080, 1, 2.163],
    ["fsrcnnx", "quality", 1080, 2160, 1, 2.884],
    ["fsrcnnx", "quality", 2160, 2160, 1, 0.983],
    ["spatial", "quality", 720, 1080, 2, 2.162],
    ["anime4k", "quality", 720, 1080, 2, 8.454],
    ["fsrcnnx", "quality", 720, 1080, 2, 5.964],
    ["spatial", "quality", 1080, 2160, 2, 3.932],
    ["anime4k", "quality", 1080, 2160, 2, 10.354],
    ["fsrcnnx", "quality", 1080, 2160, 2, 7.472],
  ] as const;
  const size = (h: number) => [(h * 16) / 9, h] as const;
  it.each(cases)("%s %s %ip → %ip %i×: within 25 %% of %f ms", (algorithm, quality, from, to, frameGen, ms) => {
    const cost = referenceCost(input({ algorithm, quality, source: size(from), output: size(to), frameGen, fps: 24 }));
    expect(cost.total / ms).toBeGreaterThan(0.8);
    expect(cost.total / ms).toBeLessThan(1.3);
  });
});

describe("load levels", () => {
  it("orders the engines and levels by their work", () => {
    const cost = (algorithm: LoadInput["algorithm"], quality: LoadInput["quality"] = "quality") =>
      referenceCost(input({ algorithm, quality })).total;
    expect(cost("spatial")).toBeLessThan(cost("anime4k", "fast"));
    expect(cost("anime4k", "fast")).toBeLessThan(cost("anime4k", "balanced"));
    expect(cost("anime4k", "balanced")).toBeLessThan(cost("fsrcnnx"));
    expect(cost("fsrcnnx")).toBeLessThan(cost("anime4k"));
  });
  it("says nothing about an unrecognized card, and gives a software renderer no figure", () => {
    expect(estimateLoad(base, profile("AMD Radeon(TM) Graphics"))).toBeNull();
    expect(profile("Google SwiftShader").kind).toBe("software");
    expect(estimateLoad(base, profile("Google SwiftShader"))).toBeNull();
  });
  it("is quiet on the reference card", () => {
    for (const algorithm of ["spatial", "anime4k", "fsrcnnx"] as const)
      expect(level({ algorithm, output: [3840, 2160], frameGen: 4 }, reference)).not.toBe("danger");
    expect(level({ algorithm: "anime4k" }, reference)).toBe("ok");
  });
  it("tips from fine to danger as frame generation joins a neural upscaler", () => {
    const gpu = profile("NVIDIA GeForce GTX 1650");
    expect(level({ algorithm: "fsrcnnx" }, gpu)).toBe("ok");
    const two = estimateLoad(input({ algorithm: "fsrcnnx", frameGen: 2 }), gpu)!;
    expect(two.level).toBe("warn");
    expect(two.cause).toBe("combined");
    const four = estimateLoad(input({ algorithm: "fsrcnnx", frameGen: 4 }), gpu)!;
    expect(four.level).toBe("danger");
    expect(four.advice).toBeDefined();
  });
  it("blames the upscaler alone or frame generation alone when either is enough", () => {
    expect(estimateLoad(input({ algorithm: "anime4k" }), profile("Intel(R) Iris(R) Xe Graphics"))!.cause).toBe("upscaler");
    expect(estimateLoad(input({ frameGen: 2 }), profile("Intel(R) UHD Graphics 620"))!.cause).toBe("frameGen");
  });
  it("keeps quiet about FSRCNNX when its network does not run", () => {
    const gpu = profile("Intel(R) UHD Graphics 630");
    const same = estimateLoad(input({ algorithm: "fsrcnnx", source: [1920, 1080] }), gpu)!;
    expect(same.native).toBe(true);
    expect(same.level).toBe("ok");
    expect(level({ algorithm: "fsrcnnx" }, gpu)).toBe("danger");
    expect(NATIVE_UP_TO).toBe(FSRCNNX_GATE.start);
  });
  it("offers a change that really lowers the load, and none when all is well", () => {
    const gpu = profile("NVIDIA GeForce GTX 1050");
    const heavy = estimateLoad(input({ algorithm: "anime4k" }), gpu)!;
    expect(heavy.level).not.toBe("ok");
    expect(heavy.advice).toBeDefined();
    expect(estimateLoad(input(), gpu)!.advice).toBeUndefined();
  });
  it("counts only the frames the display can show", () => {
    expect(referenceCost(input({ frameGen: 4, fps: 30, displayHz: 60 })).multiplier).toBe(2);
    expect(referenceCost(input({ frameGen: 2, fps: 60, displayHz: 60 })).multiplier).toBe(1);
  });
  it("gives slower and integrated cards longer times for the same work", () => {
    const ms = (renderer: string) => estimateLoad(input({ algorithm: "anime4k" }), profile(renderer))!.ms;
    expect(ms("NVIDIA GeForce RTX 4090")).toBeLessThan(ms("NVIDIA GeForce RTX 3060"));
    expect(ms("NVIDIA GeForce RTX 3060")).toBeLessThan(ms("NVIDIA GeForce RTX 3060 Laptop GPU"));
    expect(ms("Apple M1")).toBeLessThan(ms("AMD Radeon 780M Graphics") * 1.4);
    expect(estimateLoad(base, reference)!.measured).toBe(true);
    expect(estimateLoad(base, profile("NVIDIA GeForce RTX 3060"))!.measured).toBe(false);
    // Cards the catalog rates like the measured one were not measured themselves.
    for (const name of ["NVIDIA GeForce RTX 5060", "NVIDIA GeForce RTX 2080 Ti", "AMD Radeon RX 7700"])
      expect(estimateLoad(base, profile(name))!.measured, name).toBe(false);
  });
});
