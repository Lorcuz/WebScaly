import { describe, expect, it } from "vitest";
import {
  GPU_CATALOG,
  judgeGpu,
  matchGpu,
  modelTitle,
  normalizeRenderer,
  tierOf,
  TIER_FLOOR,
} from "../../src/shared/gpu-catalog";

const name = (raw: string) => matchGpu(raw)?.model.name;
const tier = (raw: string) => matchGpu(raw)?.tier;

describe("renderer strings", () => {
  it("strips ANGLE's wrapper, PCI ids, API names, marks and memory sizes", () => {
    expect(normalizeRenderer("ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Ti (0x00002803) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe(
      "nvidia geforce rtx 4060 ti",
    );
    expect(normalizeRenderer("ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)")).toBe("apple m1 pro");
    expect(normalizeRenderer("ANGLE (Intel, Intel(R) Arc(TM) 140V GPU (16GB) (0x000064A0) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe(
      "intel arc 140v",
    );
    expect(normalizeRenderer("ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3080/PCIe/SSE2, OpenGL 4.5.0)")).toContain("rtx 3080");
    expect(normalizeRenderer("NVIDIA GeForce GTX 1650 with Max-Q Design")).toBe("nvidia geforce gtx 1650 max-q");
  });
  it("titles model keys like their product names", () => {
    expect(modelTitle("rtx 4070 ti super")).toBe("RTX 4070 Ti SUPER");
    expect(modelTitle("rx 7900 xtx")).toBe("RX 7900 XTX");
    expect(modelTitle("radeon 780m")).toBe("Radeon 780M");
    expect(modelTitle("rtx pro 6000 blackwell")).toBe("RTX PRO 6000 Blackwell");
    expect(modelTitle("apple m3 max")).toBe("Apple M3 Max");
  });
});

describe("the catalog", () => {
  it("covers every family the advisor promises", () => {
    for (const raw of [
      // NVIDIA GeForce GTX 900 / 10 / 16, RTX 20 / 30 / 40 / 50, laptop and Max-Q, workstation
      "NVIDIA GeForce GTX 970", "NVIDIA GeForce GTX 1080 Ti", "NVIDIA GeForce GTX 1660 SUPER", "NVIDIA GeForce RTX 2080 Ti",
      "NVIDIA GeForce RTX 3060", "NVIDIA GeForce RTX 4090", "NVIDIA GeForce RTX 5070 Ti", "NVIDIA GeForce RTX 4070 Laptop GPU",
      "NVIDIA Quadro P2000", "NVIDIA RTX A4000", "NVIDIA RTX 6000 Ada Generation", "Quadro RTX 5000",
      // AMD RX 400 / 500 / Vega / 5000 / 6000 / 7000 / 8000S / 9000, mobile M and S, Ryzen graphics
      "Radeon RX 480", "Radeon RX 580 Series", "AMD Radeon RX Vega 64", "AMD Radeon RX 5700 XT", "AMD Radeon RX 6800M",
      "AMD Radeon RX 6700S", "AMD Radeon RX 7800 XT", "AMD Radeon RX 9070 XT", "AMD Radeon(TM) 8060S Graphics",
      "AMD Radeon(TM) 660M", "AMD Radeon(TM) 680M", "AMD Radeon(TM) 740M", "AMD Radeon(TM) 760M Graphics",
      "AMD Radeon 780M Graphics", "AMD Radeon(TM) 880M", "AMD Radeon(TM) 890M Graphics",
      // Intel Arc A / B, Arc integrated, Iris Xe, UHD
      "Intel(R) Arc(TM) A310 Graphics", "Intel(R) Arc(TM) A770 Graphics", "Intel(R) Arc(TM) A350M Graphics",
      "Intel(R) Arc(TM) A770M Graphics", "Intel(R) Arc(TM) B570 Graphics", "Intel(R) Arc(TM) B580 Graphics",
      "Intel(R) Arc(TM) 130V GPU (8GB)", "Intel(R) Arc(TM) 140V GPU (16GB)", "Intel(R) Arc(TM) Graphics",
      "Intel(R) Iris(R) Xe Graphics", "Intel(R) UHD Graphics 630", "Intel(R) UHD Graphics",
      // Apple and Qualcomm
      "Apple M1", "Apple M2 Pro", "Apple M3 Max", "Apple M4", "Apple M2 Ultra",
      "Qualcomm(R) Adreno(TM) X1-45 GPU", "Qualcomm(R) Adreno(TM) X1-85 GPU",
    ])
      expect(matchGpu(raw), raw).toBeDefined();
  });
  it("has one entry per key and a score for each", () => {
    const keys = GPU_CATALOG.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const m of GPU_CATALOG) expect(m.score, m.key).toBeGreaterThan(0);
    expect(GPU_CATALOG.length).toBeGreaterThan(250);
  });
});

describe("matching", () => {
  it("tells near names apart", () => {
    expect(name("NVIDIA GeForce RTX 4060")).toBe("NVIDIA GeForce RTX 4060");
    expect(name("NVIDIA GeForce RTX 4060 Ti")).toBe("NVIDIA GeForce RTX 4060 Ti");
    expect(name("NVIDIA GeForce RTX 4070 Ti SUPER")).toBe("NVIDIA GeForce RTX 4070 Ti SUPER");
    expect(name("NVIDIA GeForce RTX 4070 SUPER")).toBe("NVIDIA GeForce RTX 4070 SUPER");
    expect(name("AMD Radeon RX 6600")).toBe("AMD Radeon RX 6600");
    expect(name("AMD Radeon RX 6600 XT")).toBe("AMD Radeon RX 6600 XT");
    expect(name("AMD Radeon RX 6600M")).toBe("AMD Radeon RX 6600M");
    expect(name("AMD Radeon RX 7900 XT")).toBe("AMD Radeon RX 7900 XT");
    expect(name("AMD Radeon RX 7900 XTX")).toBe("AMD Radeon RX 7900 XTX");
    expect(name("Intel(R) Arc(TM) A770 Graphics")).toBe("Intel Arc A770");
    expect(name("Intel(R) Arc(TM) A770M Graphics")).toBe("Intel Arc A770M");
    expect(name("Apple M1")).toBe("Apple M1");
    expect(name("Apple M1 Pro")).toBe("Apple M1 Pro");
    expect(name("NVIDIA GeForce GTX 1650")).toBe("NVIDIA GeForce GTX 1650");
    expect(name("NVIDIA GeForce GTX 1650 Ti")).toBe("NVIDIA GeForce GTX 1650 Ti");
    expect(name("NVIDIA GeForce GTX 1650 SUPER")).toBe("NVIDIA GeForce GTX 1650 SUPER");
    expect(name("Intel(R) UHD Graphics 770")).toBe("Intel UHD Graphics 770");
    expect(name("Intel(R) HD Graphics 620")).toBe("Intel HD Graphics");
  });
  it("reads the real ANGLE strings Chrome reports", () => {
    expect(name("ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Ti (0x00002803) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe(
      "NVIDIA GeForce RTX 4060 Ti",
    );
    expect(name("ANGLE (AMD, AMD Radeon(TM) 780M Graphics (0x000015BF) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe("AMD Radeon 780M");
    expect(name("ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A6) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe(
      "Intel Iris Xe Graphics",
    );
    expect(name("ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max, Unspecified Version)")).toBe("Apple M3 Max");
    expect(name("ANGLE (Qualcomm, Qualcomm(R) Adreno(TM) X1-85 GPU (0x0C36211A) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe(
      "Qualcomm Adreno X1-85",
    );
  });
  it("lowers laptop and Max-Q versions below the desktop card", () => {
    const desktop = matchGpu("NVIDIA GeForce RTX 4070")!,
      laptop = matchGpu("NVIDIA GeForce RTX 4070 Laptop GPU")!,
      unlisted = matchGpu("NVIDIA GeForce RTX 2060 SUPER Laptop GPU")!,
      maxQ = matchGpu("NVIDIA GeForce GTX 1650 with Max-Q Design")!;
    expect(laptop.model.name).toBe("NVIDIA GeForce RTX 4070 Laptop GPU");
    expect(laptop.model.mobile).toBe(true);
    expect(laptop.score).toBeLessThan(desktop.score);
    // A laptop card without its own entry runs at about 72% of the desktop card.
    expect(unlisted.model.name).toBe("NVIDIA GeForce RTX 2060 SUPER Laptop GPU");
    expect(unlisted.score).toBe(Math.round(60 * 0.72));
    expect(maxQ.model.name).toBe("NVIDIA GeForce GTX 1650 Max-Q");
    expect(maxQ.score).toBeLessThan(matchGpu("NVIDIA GeForce GTX 1650")!.score);
    expect(matchGpu("AMD Radeon RX 6800M")!.model.mobile).toBe(true);
    expect(matchGpu("AMD Radeon RX 6800")!.model.mobile).toBeUndefined();
  });
  it("matches whole model tokens only", () => {
    expect(matchGpu("NVIDIA GeForce RTX 40600")).toBeUndefined();
    expect(matchGpu("Apple M10")).toBeUndefined();
    expect(name("NVIDIA GeForce GTX 860M")).toBeUndefined();
  });
  it("calls vendor-only and empty names unrecognized rather than guessing", () => {
    for (const raw of ["", "   ", "AMD Radeon(TM) Graphics", "Intel(R) Graphics", "NVIDIA", "nvidia lovelace", "ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001681) Direct3D11 vs_5_0 ps_5_0, D3D11)", "Mali-G78", "PowerVR Rogue GE8320"])
      expect(matchGpu(raw), raw).toBeUndefined();
  });
});

describe("tiers and recommendations", () => {
  it("places the measured card in the middle tier and orders the floors", () => {
    expect(tier("NVIDIA GeForce RTX 4060 Ti")).toBe("mid");
    expect(TIER_FLOOR.top).toBeGreaterThan(TIER_FLOOR.high);
    expect(TIER_FLOOR.high).toBeGreaterThan(TIER_FLOOR.mid);
    expect(TIER_FLOOR.mid).toBeGreaterThan(TIER_FLOOR.entry);
    expect([tierOf(500), tierOf(TIER_FLOOR.top), tierOf(TIER_FLOOR.high), tierOf(TIER_FLOOR.mid), tierOf(TIER_FLOOR.entry), tierOf(1)]).toEqual([
      "top", "top", "high", "mid", "entry", "low",
    ]);
  });
  it("rates desktop, laptop and integrated graphics", () => {
    expect(tier("NVIDIA GeForce RTX 4090")).toBe("top");
    expect(tier("AMD Radeon RX 7900 XTX")).toBe("top");
    expect(tier("NVIDIA GeForce RTX 4070")).toBe("high");
    expect(tier("NVIDIA GeForce RTX 3060")).toBe("mid");
    expect(tier("NVIDIA GeForce RTX 4060 Laptop GPU")).toBe("mid");
    expect(tier("NVIDIA GeForce RTX 3050 Laptop GPU")).toBe("entry");
    expect(tier("AMD Radeon 780M Graphics")).toBe("entry");
    expect(tier("Apple M1")).toBe("entry");
    expect(tier("Apple M3 Max")).toBe("mid");
    expect(tier("Apple M4 Max")).toBe("high");
    // Weak integrated graphics and old cards: keep frame generation off.
    expect(tier("Intel(R) UHD Graphics 630")).toBe("low");
    expect(tier("Intel(R) Iris(R) Xe Graphics")).toBe("low");
    expect(tier("AMD Radeon(TM) 680M")).toBe("low");
    expect(tier("NVIDIA GeForce GTX 950")).toBe("low");
    expect(tier("NVIDIA GeForce GTX 1650 with Max-Q Design")).toBe("low");
  });
});

describe("judging what the page reports", () => {
  it("prefers WebGPU's description, then WebGL's unmasked renderer", () => {
    expect(judgeGpu({ webgpu: { description: "NVIDIA GeForce RTX 4080", vendor: "nvidia" }, webgl: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x2504) Direct3D11 vs_5_0 ps_5_0, D3D11)" })).toMatchObject({
      kind: "known",
      match: { model: { name: "NVIDIA GeForce RTX 4080" } },
    });
    // Chrome usually leaves WebGPU's description empty: WebGL names the card.
    expect(
      judgeGpu({ webgpu: { description: "", vendor: "nvidia", architecture: "lovelace" }, webgl: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Ti (0x00002803) Direct3D11 vs_5_0 ps_5_0, D3D11)" }),
    ).toMatchObject({ kind: "known", match: { model: { name: "NVIDIA GeForce RTX 4060 Ti" }, tier: "mid" } });
  });
  it("reports an unrecognized card with what the browser said, and never matches vendor and architecture", () => {
    expect(judgeGpu({ webgpu: { vendor: "nvidia", architecture: "lovelace" } })).toEqual({ kind: "unknown", raw: "nvidia lovelace" });
    expect(judgeGpu({ webgl: "ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001681) Direct3D11 vs_5_0 ps_5_0, D3D11)" })).toMatchObject({ kind: "unknown" });
    expect(judgeGpu({})).toEqual({ kind: "unknown", raw: "" });
  });
  it("recognizes software rendering", () => {
    expect(judgeGpu({ webgl: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)" }).kind).toBe("software");
    expect(judgeGpu({ webgl: "ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)" }).kind).toBe("software");
    expect(judgeGpu({ webgpu: { fallback: true } }).kind).toBe("software");
  });
});
