import { describe, expect, it } from "vitest";
import { FSRCNNX_GATE, fsrcnnxPath, workingSize } from "../../src/core/renderer";
import { outputSize } from "../../src/core/timing";
import { DEFAULTS, tuned } from "../../src/shared/settings";

const fsrcnnx = { ...DEFAULTS, ...tuned("fsrcnnx", "quality"), maxHeight: 1440, frameGen: 1 as const };
const MAX = 8192;
describe("working size", () => {
  it("keeps FSRCNNX at the source's own size when the display does not enlarge it (no 720p round trip)", () => {
    expect(workingSize({ width: 1920, height: 1080 }, fsrcnnx, 1, MAX, [1920, 1080])).toEqual([1920, 1080]);
    expect(workingSize({ width: 1280, height: 720 }, fsrcnnx, 1, MAX, [1280, 720])).toEqual([1280, 720]);
    // A height limit below the source: the output is that height, and so is the working frame.
    expect(workingSize({ width: 1920, height: 1080 }, { ...fsrcnnx, maxHeight: 720 }, 1, MAX, [1280, 720])).toEqual([1280, 720]);
  });
  it("enlarges through the network from 720p as before", () => {
    expect(workingSize({ width: 1920, height: 1080 }, fsrcnnx, 1, MAX, [2560, 1440])).toEqual([1280, 720]);
    expect(workingSize({ width: 1280, height: 720 }, fsrcnnx, 1, MAX, [1920, 1080])).toEqual([1280, 720]);
    // Without an output size (callers that only ask for the bound) the 720p bound applies.
    expect(workingSize({ width: 1920, height: 1080 }, fsrcnnx, 1, MAX)).toEqual([1280, 720]);
  });
  it("keeps frame generation's 720p bound and every other engine's working size", () => {
    expect(workingSize({ width: 1920, height: 1080 }, { ...fsrcnnx, frameGen: 2 }, 1, MAX, [1920, 1080])).toEqual([1280, 720]);
    expect(workingSize({ width: 1920, height: 1080 }, { ...fsrcnnx, algorithm: "anime4k" }, 1, MAX, [1920, 1080])).toEqual([1280, 720]);
    expect(workingSize({ width: 1920, height: 1080 }, { ...fsrcnnx, algorithm: "spatial" }, 1, MAX, [1920, 1080])).toEqual([1920, 1080]);
  });
});

describe("FSRCNNX network gate", () => {
  const p720 = { width: 1280, height: 720 },
    p1080 = { width: 1920, height: 1080 };
  // The display size a 720p video gets on a screen this many device pixels tall (fullscreen, 16:9).
  const shown = (region: { width: number; height: number }, height: number, settings = fsrcnnx) =>
    outputSize(region.width, region.height, height, settings, MAX);
  const path = (region: { width: number; height: number }, output: readonly [number, number], previous?: "network" | "native") =>
    fsrcnnxPath(region, fsrcnnx, 1, MAX, output, previous);
  it("keeps 720p on a 1366×768 screen (1.07×) off the network from any state, and enlarges it with the network from 1440×810 (1.125×)", () => {
    const laptop = shown(p720, 768);
    expect(laptop[1] / 720).toBeCloseTo(1.067, 3);
    for (const previous of [undefined, "native", "network"] as const) {
      expect(path(p720, laptop, previous), `from ${previous}`).toBe("native");
      expect(workingSize(p720, fsrcnnx, 1, MAX, laptop, previous)).toEqual([1280, 720]);
      expect(path(p720, shown(p720, 810), previous), `from ${previous}`).toBe("network");
    }
    // 1080p and 1440p screens: the network, as before.
    expect(path(p720, shown(p720, 1080))).toBe("network");
    expect(path(p720, shown(p720, 1440))).toBe("network");
    expect(path(p1080, shown(p1080, 1440))).toBe("network");
    expect(workingSize(p1080, fsrcnnx, 1, MAX, shown(p1080, 1440))).toEqual([1280, 720]);
    // 1080p on a 1080p screen or a window: native at its own size.
    expect(path(p1080, shown(p1080, 1080))).toBe("native");
    expect(path(p1080, shown(p1080, 540))).toBe("native");
  });
  it("decides at 1.10× from a fresh start and keeps a running path between 1.08× and 1.12× (no rebuilds back and forth)", () => {
    expect(FSRCNNX_GATE).toEqual({ start: 1.1, enter: 1.12, leave: 1.08 });
    const at = (e: number) => [Math.round(1280 * e), Math.round(720 * e)] as const;
    expect(path(p720, at(1.09))).toBe("native");
    expect(path(p720, at(1.11))).toBe("network");
    // Inside the band the running path stays.
    for (const e of [1.085, 1.1, 1.115]) {
      expect(path(p720, at(e), "native"), `${e}× native`).toBe("native");
      expect(path(p720, at(e), "network"), `${e}× network`).toBe("network");
    }
    // Outside it, both meet the same answer.
    expect(path(p720, at(1.125), "native")).toBe("network");
    expect(path(p720, at(1.075), "network")).toBe("native");
    // A window resized step by step across the gate and back changes path once each way.
    let previous: "network" | "native" | undefined, changes = 0;
    const sweep = [1.0, 1.05, 1.09, 1.1, 1.11, 1.115, 1.13, 1.12, 1.11, 1.1, 1.09, 1.08, 1.07, 1.09, 1.11];
    for (const e of sweep) {
      const next = path(p720, at(e), previous);
      if (previous && next !== previous) changes++;
      previous = next;
    }
    expect(changes).toBe(2);
  });
  it("measures a letterboxed or windowed picture by its drawn size, on either axis", () => {
    // A 2.4:1 film (1920×800) fullscreen on 2048×1152: drawn 2048×853, 1.067× → native at its own size.
    const film = { width: 1920, height: 800 };
    const drawn = outputSize(1920, 800, 853, fsrcnnx, MAX);
    expect(path(film, drawn)).toBe("native");
    expect(workingSize(film, fsrcnnx, 1, MAX, drawn)).toEqual([1920, 800]);
    // On a 2560×1440 screen it is drawn 2560×1067 (1.33×): the network.
    expect(path(film, outputSize(1920, 800, 1067, fsrcnnx, MAX))).toBe("network");
    // A 4:3 video pillarboxed on 1366×768: drawn 1024×768 from 960×720, 1.067× → native.
    expect(path({ width: 960, height: 720 }, outputSize(960, 720, 768, fsrcnnx, MAX))).toBe("native");
  });
  it("measures sources above Spatial Detail's 2,073,600-pixel bound against the source, so 1:1 stays native", () => {
    const ultrawide = { width: 2560, height: 1080 },
      uhd = { width: 3840, height: 2160 },
      at1080 = { ...fsrcnnx, maxHeight: 1080 },
      at2160 = { ...fsrcnnx, maxHeight: 2160 };
    // 2560×1080 on a 2560×1080 screen (the default 1080p limit): the bound reduces it to 2217×935, which is not an
    // enlargement of the video. Measured against that bound it read 1.15× and ran the network from 1478×623.
    const wide = outputSize(2560, 1080, 1080, at1080, MAX);
    expect(wide).toEqual([2560, 1080]);
    for (const previous of [undefined, "native", "network"] as const) {
      expect(fsrcnnxPath(ultrawide, at1080, 1, MAX, wide, previous), `from ${previous}`).toBe("native");
      expect(workingSize(ultrawide, at1080, 1, MAX, wide, previous)).toEqual([2217, 935]);
    }
    // 3840×2160 on a 3840×2160 screen (2160p limit): works at 1920×1080 and is enlarged back with EASU (it read 2×).
    const full = outputSize(3840, 2160, 2160, at2160, MAX);
    expect(full).toEqual([3840, 2160]);
    for (const previous of [undefined, "native", "network"] as const) {
      expect(fsrcnnxPath(uhd, at2160, 1, MAX, full, previous), `from ${previous}`).toBe("native");
      expect(workingSize(uhd, at2160, 1, MAX, full, previous)).toEqual([1920, 1080]);
    }
    // A 4K video shown smaller than its source is never enlarged: at 1440p (the 1440p limit) or in a window.
    expect(fsrcnnxPath(uhd, fsrcnnx, 1, MAX, [2560, 1440])).toBe("native");
    expect(workingSize(uhd, fsrcnnx, 1, MAX, [2560, 1440])).toEqual([1920, 1080]);
    expect(fsrcnnxPath(uhd, at2160, 1, MAX, outputSize(3840, 2160, 1440, at2160, MAX))).toBe("native");
    // Enlarged past the gate, such a source still runs the network from 720p: ultrawide on a 3440×1440 screen (1.33×).
    const enlarged = outputSize(2560, 1080, 1440, fsrcnnx, MAX);
    expect(fsrcnnxPath(ultrawide, fsrcnnx, 1, MAX, enlarged)).toBe("network");
    expect(workingSize(ultrawide, fsrcnnx, 1, MAX, enlarged)).toEqual([1478, 623]);
    // The gate and its hysteresis are measured from the source here too.
    const at = (e: number) => [Math.round(2560 * e), Math.round(1080 * e)] as const;
    expect(fsrcnnxPath(ultrawide, at2160, 1, MAX, at(1.09))).toBe("native");
    expect(fsrcnnxPath(ultrawide, at2160, 1, MAX, at(1.11))).toBe("network");
    expect(fsrcnnxPath(ultrawide, at2160, 1, MAX, at(1.115), "native")).toBe("native");
    expect(fsrcnnxPath(ultrawide, at2160, 1, MAX, at(1.085), "network")).toBe("network");
    // Frame generation still forces the network at its 720p bound.
    expect(fsrcnnxPath(ultrawide, { ...at1080, frameGen: 2 }, 1, MAX, wide)).toBe("network");
    expect(workingSize(uhd, { ...at2160, frameGen: 2 }, 1, MAX, full)).toEqual([1280, 720]);
  });
  it("never applies with frame generation, which works within 720p with the network, or to the other engines", () => {
    const laptop = shown(p720, 768);
    expect(fsrcnnxPath(p720, { ...fsrcnnx, frameGen: 2 }, 1, MAX, laptop, "native")).toBe("network");
    expect(workingSize(p1080, { ...fsrcnnx, frameGen: 2 }, 1, MAX, shown(p1080, 1080), "native")).toEqual([1280, 720]);
    expect(fsrcnnxPath(p720, { ...fsrcnnx, algorithm: "anime4k" }, 1, MAX, laptop)).toBeUndefined();
    expect(fsrcnnxPath(p720, { ...fsrcnnx, algorithm: "spatial" }, 1, MAX, laptop)).toBeUndefined();
  });
});
