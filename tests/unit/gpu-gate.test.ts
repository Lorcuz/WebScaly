import { describe, expect, it } from "vitest";
import { gateFor, isHeavier, loadInput } from "../../src/shared/gpu-gate";
import type { GpuProfile } from "../../src/shared/gpu-load";
import { DEFAULTS, type Settings } from "../../src/shared/settings-core";

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...DEFAULTS, algorithm: "spatial", quality: "quality", ...patch });
const weak: GpuProfile = { kind: "known", name: "Test card", score: 12, vendor: "Intel", integrated: true };
const strong: GpuProfile = { kind: "known", name: "Fast card", score: 400 };

describe("the confirmation before a heavy choice", () => {
  const spatial = settings();
  const anime = settings({ algorithm: "anime4k" });

  it("asks only about a heavier choice the card is estimated to struggle with", () => {
    expect(gateFor(spatial, anime, weak)).toMatchObject({ key: "anime4k", level: "danger" });
    expect(gateFor(spatial, anime, strong)).toBeNull();
    // Already active, and moving down, are never asked about.
    expect(gateFor(anime, anime, weak)).toBeNull();
    expect(gateFor(anime, spatial, weak)).toBeNull();
    expect(gateFor(settings({ algorithm: "anime4k", frameGen: 3 }), settings({ algorithm: "anime4k", frameGen: 2 }), weak)).toBeNull();
  });

  it("does not ask about settings that add no work", () => {
    expect(isHeavier(anime, { ...anime })).toBe(false);
  });

  it("keeps frame generation's own key, apart from each upscaler's", () => {
    expect(gateFor(spatial, settings({ frameGen: 2 }), weak)?.key).toBe("frameGen");
    expect(gateFor(anime, settings({ algorithm: "anime4k", frameGen: 2 }), weak)?.key).toBe("frameGen");
    expect(gateFor(spatial, settings({ algorithm: "fsrcnnx" }), weak)?.key).toBe("fsrcnnx");
  });

  it("mutes strictly one key at a time", () => {
    const muted = ["fsrcnnx"];
    expect(gateFor(spatial, settings({ algorithm: "fsrcnnx" }), weak, undefined, muted)).toBeNull();
    expect(gateFor(spatial, anime, weak, undefined, muted)).not.toBeNull();
    expect(gateFor(spatial, settings({ frameGen: 2 }), weak, undefined, muted)).not.toBeNull();
    expect(gateFor(spatial, settings({ frameGen: 2 }), weak, undefined, ["frameGen"])).toBeNull();
  });

  it("stays quiet for an unrecognised card, and is red for a software renderer", () => {
    expect(gateFor(spatial, anime, { kind: "unknown" })).toBeNull();
    expect(gateFor(spatial, anime, { kind: "software" })).toMatchObject({ level: "danger" });
    expect(gateFor(anime, spatial, { kind: "software" })).toBeNull();
  });

  it("estimates the video that is playing, and lets a raised size limit enlarge a held picture", () => {
    const video = { source: [1920, 1080], output: [1920, 1080], sourceFps: 60 } as const;
    expect(loadInput(settings({ maxHeight: 2160 }), video, 1080).output).toEqual([3840, 2160]);
    expect(loadInput(settings({ maxHeight: 2160 }), video, 2160).output).toEqual([1920, 1080]);
    expect(loadInput(spatial, video).fps).toBe(60);
  });
});
