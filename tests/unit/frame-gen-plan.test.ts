import { describe, expect, test } from "vitest";
import { CONTENT_CODE, FrameGenerator, FRAME_GEN_MODES, REGULAR_LEVEL, regularSteps } from "../../src/core/frame-gen";
import synthWGSL from "../../src/core/shaders/fg-synth.wgsl?raw";
import holdWGSL from "../../src/core/shaders/fg-hold.wgsl?raw";
import repairWGSL from "../../src/core/shaders/fg-repair.wgsl?raw";
import medianWGSL from "../../src/core/shaders/fg-median.wgsl?raw";
import frameGenTS from "../../src/core/frame-gen.ts?raw";

/** The value of `const NAME = …;` in a shader. */
const constant = (source: string, name: string) => Number(new RegExp(`const ${name} = ([0-9.]+);`).exec(source)?.[1]);
/** The shader without its comments (rules are checked on code only). */
const code = (source: string) => source.replace(/\/\/.*$/gm, "");

describe("frame generation motion plans", () => {
  const modes = Object.entries(FRAME_GEN_MODES);
  test("every mode starts with an exhaustive search at a thirty-second of the working size", () => {
    for (const [, plan] of modes) {
      expect(plan.steps[0]).toMatchObject({ level: 5, op: "search", radius: 6 });
      expect(plan.coarsest).toBe(5);
      // Followed by a second search at a sixteenth around it (pans up to 128 working pixels per frame are followed).
      expect(plan.steps[1]).toMatchObject({ level: 4, op: "seek" });
    }
  });
  test("levels run from coarsest to finest without gaps, and only the finest gets the sub-pixel fit", () => {
    for (const [, plan] of modes) {
      plan.steps.forEach((step, i) => {
        if (i) expect(step.level).toBe(plan.steps[i - 1].level - 1);
        expect(!!step.subpixel).toBe(i === plan.steps.length - 1);
      });
      expect(plan.finest).toBe(plan.steps[plan.steps.length - 1].level);
    }
  });
  test("the rescue search runs on the quarter-size refine of Quality only", () => {
    for (const [mode, plan] of modes) {
      const rescued = plan.steps.filter((s) => s.rescue);
      if (mode !== "quality") expect(rescued).toEqual([]);
      else expect(rescued).toEqual([expect.objectContaining({ level: 2, op: "refine", rescue: 16 })]);
    }
  });
  test("every mode regularizes its fields at an eighth, which it searches, and again at its finer finest level", () => {
    for (const [mode, plan] of modes) {
      expect(plan.steps.some((s) => s.level === REGULAR_LEVEL)).toBe(true);
      expect(plan.finest).toBeLessThan(REGULAR_LEVEL);
      // Fast's finest level is a quarter, right under the eighth: fewer steps keep long straight lines smoother.
      expect(plan.regularize).toEqual(mode === "fast" ? { coarse: 6, finest: 4 } : { coarse: 10, finest: 6 });
    }
  });
  test("regularization steps grow with the working height from 360 lines, never shrink below the plan's", () => {
    expect(regularSteps(10, 360)).toBe(10);
    expect(regularSteps(10, 720)).toBe(20);
    expect(regularSteps(6, 540)).toBe(9);
    expect(regularSteps(4, 180)).toBe(4);
  });
});

describe("frame generation content kind", () => {
  // fg-stats.wgsl reads Thresholds.content (byte 28): 1 filmed (no drawing behaviour), 2 drawn (tear check over painted
  // backgrounds, fg-repair.wgsl CEL_DRAWN), 0 undecided.
  test("the content hint's decision maps to the code the statistics pass reads", () => {
    expect(CONTENT_CODE).toEqual({ "": 0, live: 1, animation: 2 });
  });
  test("setContent writes the code once per change, and setLive maps to it", () => {
    const writes: [number, number][] = [];
    const device = { queue: { writeBuffer: (_b: unknown, offset: number, data: Float32Array) => writes.push([offset, data[0]]) } };
    const g = Object.assign(Object.create(FrameGenerator.prototype), { device, thresholds: {}, destroyed: false, content: "" }) as FrameGenerator;
    g.setContent("animation");
    g.setContent("animation");
    g.setLive(true);
    g.setLive(false);
    g.setContent("");
    expect(writes).toEqual([[28, 2], [28, 1], [28, 0]]);
  });
});

// Two screen recordings of 2026-12-11 (docs/ARCHITECTURE.md, Frame generation): confetti along defocused foregrounds
// in filmed video, and held drawings that stepped although the frame made between them was clean.
describe("frame generation rules from the 2026-12-11 recordings", () => {
  test("the soft minimum has one temperature for every stream (filmed video's softening is gone, 2026-12-12)", () => {
    const synth = code(synthWGSL);
    expect(constant(synthWGSL, "TEMPERATURE")).toBe(0.02);
    // The softening blended the misaligned readings of both sides into translucent ghosts along moving actors.
    expect(synth).not.toMatch(/SOFTEN|temperature/);
    // Both soft-minimum weights use the one temperature.
    expect(synth.match(/\/ TEMPERATURE\)/g)).toHaveLength(2);
  });
  test("a held drawing is shown as A only when its frame at ½ tears", () => {
    const hold = code(holdWGSL),
      repair = code(repairWGSL);
    // The hold pass only proposes (flag 2); it never sets the shown-as-A flag itself.
    expect(hold).toMatch(/atomicStore\(&repaired\[2\], 1u\)/);
    expect(hold).not.toMatch(/atomicStore\(&repaired\[0\]/);
    // The repair's decision confirms it with any torn tile, then clears it so later frames follow flag 0.
    expect(constant(repairWGSL, "FEW_HELD")).toBe(1);
    expect(repair).toMatch(/let held = atomicLoad\(&repaired\[2\]\) != 0u && max\(tornTiles, crumbTiles\) >= FEW_HELD;/);
    // Only the pair's first frame (at ½) decides, for every rule (filmed WRECKED included); the later frames follow
    // flag 0 (1 shown as A, 2 made), so a 3× or 4× pair never mixes made frames and A.
    expect(repair).toMatch(/var show = decided == 1u;\s*if \(decided == 0u\) \{\s*show = tore \|\| held \|\| wrecked;\s*atomicStore\(&repaired\[0\], select\(2u, 1u, show\)\);/);
    expect(repair).toMatch(/atomicStore\(&repaired\[2\], 0u\);/);
  });
});

// Frames of a drawn episode, 2026-12-28: faint ink crumbs across a light-to-dark drawing change reached the screen with
// 14 torn tiles. A raised FEW (48) showed a broken subtitle with 34 torn tiles as made.
describe("frame generation tear rule for drawn pictures", () => {
  test("a pair tears on many torn tiles, or on fewer whose step neither frame's contrast nor luma explains", () => {
    const repair = code(repairWGSL);
    expect(constant(repairWGSL, "FEW")).toBe(32);
    expect(constant(repairWGSL, "FEW_CRUMB")).toBe(16);
    expect(constant(repairWGSL, "FEW_BROKEN")).toBe(8);
    expect(repair).toMatch(/if \(own - have > TEAR\) \{ atomicAdd\(&seams, 1u\); \}/);
    expect(repair).toMatch(/if \(own - have > max\(FAINT, have\) && apart >= NOVEL\) \{ atomicAdd\(&crumbSeams, 1u\); \}/);
    expect(repair).toMatch(/\(tornTiles >= select\(FEW, FEW_BROKEN, broken\) \|\| crumbTiles >= select\(FEW_CRUMB, FEW_BROKEN, broken\)\);/);
    // The edges pass keeps the frame's luma beside the strongest step, for the novelty test.
    expect(repair).toMatch(/vec4f\(strongest, tile\[local\.y \* 12 \+ local\.x\], 0\.0, 1\.0\)/);
  });
});

// A screen recording of a filmed movie at 2× Quality, 2026-12-12 (docs/ARCHITECTURE.md, Frame generation, Filmed video).
describe("frame generation rules for filmed video from the 2026-12-12 recording", () => {
  test("filmed video's finest fields are regularized at full strength; drawn and undecided streams follow the cel share", () => {
    const median = code(medianWGSL);
    expect(constant(medianWGSL, "LIVE_STRENGTH")).toBe(1);
    expect(median).toMatch(/if \(ADAPTIVE\) \{ strength = select\(smoothstep\(CEL_FROM, CEL_TO, stats\.cel\), LIVE_STRENGTH, stats\.content == 1\.0\); \}/);
    // Texture keeps its own vector and a failed match keeps its own, for every stream (without them the lab's textured
    // objects moving fast over pans left more artifacts beside them).
    expect(median).toMatch(/if \(mine\.energy < 0\.0\) \{ return Estimate\(mine\.v, vec3f\(0\.0\), mine\.energy\); \}/);
    expect(median).toMatch(/mix\(v, mine\.v, smoothstep\(KEEP_FROM, KEEP_TO, minor\)\)/);
  });
  test("filmed video shows a pair as A only when its frame at ½ tore in a large share of its tiles", () => {
    const repair = code(repairWGSL);
    expect(constant(repairWGSL, "WRECKED")).toBe(0.025);
    expect(repair).toMatch(/let tiles = f32\(\(\(size\.x \+ 7u\) \/ 8u\) \* \(\(size\.y \+ 7u\) \/ 8u\)\);/);
    expect(repair).toMatch(/let wrecked = stats\.content == 1\.0 && tornTiles >= WRECKED \* tiles;/);
    // At the recording's working size (1487 × 619: 186 × 78 tiles) that is 363 torn tiles; its fast action that was made
    // well tore at most 353 (2.43%), its frames that came apart 404–912, its missed cuts (simulated) 704 or more.
    expect(Math.ceil(constant(repairWGSL, "WRECKED") * Math.ceil(1487 / 8) * Math.ceil(619 / 8))).toBe(363);
  });
  test("filmed video's tear check leaves out the strips where the camera's motion brings content in or takes it out", () => {
    const repair = code(repairWGSL);
    expect(constant(repairWGSL, "BORDER")).toBe(8);
    expect(repair).toMatch(/if \(stats\.content == 1\.0\) \{\s*let band = abs\(stats\.motion\) \+ BORDER;\s*inside = all\(vec2f\(p\) >= band\) && all\(vec2f\(p\) < vec2f\(size\) - band\);\s*\}/);
    expect(repair).toMatch(/if \(all\(p < size\) && inside && vectors\[k\]\.w > 0\.5 && own > FAINT\)/);
    // The detect pass reads the pair's statistics (dominant motion, content), bound at 10 as for decide.
    const detect = /detect: d\.createBindGroup\(\{[\s\S]*?\}\),\s*decide:/.exec(frameGenTS)?.[0] ?? "";
    expect(detect).toMatch(/\{ binding: 10, resource: \{ buffer: this\.stats\[set\] \} \}/);
  });
});
