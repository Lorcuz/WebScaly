import { describe, expect, it } from "vitest";
import {
  animationScore,
  ContentHint,
  contentEvidence,
  LINE_DRAWN,
  LINE_SCALE,
  lineArt,
  NO_EVIDENCE,
  recommendEngine,
} from "../../src/core/content-hint";
import { DONGHUA, DONGHUA_2, DRAWN_FILM, DRAWN_FILM_2, FILMED_MOVIE_2, FILMED_MOVIE_3 } from "./fixtures/content-hint-recordings";
import * as WORKING from "./fixtures/content-hint-working";
import * as CADENCED from "./fixtures/content-hint-cadence";
import type { Cadence } from "../../src/core/cadence";

const W = 96,
  H = 54;
function frame(pixel: (x: number, y: number) => [number, number, number], line = 0) {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) data.set([...pixel(x, y), Math.round(line * 255)], (y * W + x) * 4);
  return data;
}
// Deterministic pseudo-random texture standing in for camera grain.
let seed = 7;
const noise = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const drawn = (score = 0.9, line = 0.2) => ({ score, line });
const filmed = (score = 0.85, line = 0.001) => ({ score, line });
/**
 * Per-second evidence (animation score, line-art share in %) measured through Enhancement.thumbnail() on a screen
 * recording of a filmed movie (1487×619 working frames, 100 s; -1: a near-black frame, no evidence). Its flat desert,
 * sky, haze and defocused shots score as high as cartoons; only the line-art share tells it apart.
 */
const FILMED_MOVIE: [number, number][] = [[0.65,0.0001],[0.66,0.0016],[0.68,0.0016],[0.64,0.0008],[0.69,0.0019],[0.67,0.0054],[0.68,0.004],[0.69,0.0023],[0.77,0.0003],[0.79,0.0003],[0.79,0],[0.66,0.0008],[0.68,0.0008],[0.66,0.0008],[0.66,0.0008],[0.52,0.0008],[0.53,0.0008],[0.51,0.0008],[0.53,0.0008],[0.84,0.003],[0.98,0.0015],[0.98,0.0119],[0.98,0.0274],[0.98,0.0355],[0.98,0.0392],[0.98,0.0439],[0.74,0.0027],[0.73,0.0006],[0.75,0.0003],[0.77,0.0005],[0.77,0.001],[0.75,0.0015],[0.76,0.0004],[0.76,0.0004],[0.75,0.0148],[0.76,0.0001],[-1,0],[0.9,0],[0.93,0],[0.92,0.0005],[0.94,0.0008],[0.97,0.0011],[0.98,0.0015],[0.98,0.0007],[0.98,0],[0.86,0.0007],[0.95,0.0001],[0.96,0.0003],[0.85,0.0032],[0.93,0.0001],[0.81,0.0018],[0.74,0.0001],[0.81,0.0003],[0.82,0.0011],[0.82,0.0024],[0.77,0],[0.64,0.0008],[0.64,0.0009],[0.68,0.0022],[0.66,0.0048],[0.63,0.0056],[0.59,0.0153],[0.59,0.0124],[0.59,0.0137],[0.59,0.0161],[0.58,0.0151],[0.6,0.0039],[0.6,0.0031],[0.84,0.0023],[0.88,0.003],[0.89,0.003],[0.89,0.0049],[0.86,0.0003],[0.87,0.0004],[0.87,0.0011],[0.9,0.0006],[0.97,0.0005],[0.91,0.0004],[0.94,0.0003],[0.93,0.0003],[0.93,0.0033],[0.9,0.0016],[0.7,0.0014],[0.7,0.0007],[0.73,0.0007],[0.84,0.0007],[0.89,0],[0.83,0.0008],[0.79,0.0016],[0.82,0.0015],[0.81,0.0008],[0.79,0.0005],[0.85,0.0049],[0.9,0.0061],[0.98,0.003],[0.98,0.0032],[0.98,0.0046],[0.98,0.0007],[0.98,0.0013],[0.98,0.0037]];

/**
 * The same measure on a screen recording of drawn animation (1487×619 working frames, 107 s, one a
 * second): outlines in most shots, but a pool and night scenes with almost none for up to six seconds at a time.
 */
const DRAWN_SERIES: [number, number][] = [[0.91,0.043],[0.91,0.0415],[0.93,0.0307],[0.7,0.1213],[0.9,0.3552],[0.9,0.3178],[0.9,0.3183],[0.79,0.3386],[0.88,0.1176],[0.82,0.4741],[0.83,0.5013],[0.67,0.4619],[0.8,0.3763],[0.8,0],[0.92,0.3427],[0.98,0.2599],[0.98,0.249],[0.82,0.0006],[0.79,0.0168],[0.74,0.0355],[0.81,0.021],[0.47,0.2078],[0.95,0.0047],[0.95,0.0049],[0.94,0.0045],[0.85,0.0018],[0.81,0.0003],[0.71,0.0047],[0.82,0.0155],[0.77,0.0469],[0.52,0.0526],[0.59,0.0649],[0.57,0.0843],[0.57,0.0452],[0.66,0.1381],[0.67,0.1581],[0.54,0.4798],[0.54,0.5371],[0.46,0.2602],[0.47,0.0052],[0.76,0.0004],[0.77,0],[0.58,0.0452],[0.8,0.0073],[0.8,0],[0.49,0.1509],[0.46,0.0891],[0.69,0.0134],[0.5,0.0257],[0.5,0.1054],[0.68,0.1304],[0.65,0.1333],[0.78,0.4742],[0.68,0.1835],[0.7,0.3083],[0.68,0.07],[0.68,0.1053],[0.82,0.0552],[0.72,0.0486],[0.74,0.0223],[0.73,0.009],[0.72,0.1216],[0.85,0.0194],[0.57,0.0291],[0.78,0.136],[0.81,0.2664],[0.79,0.2106],[0.86,0.2323],[0.78,0.0601],[0.79,0.0933],[0.68,0.0696],[0.72,0.0818],[0.72,0.1845],[0.68,0.201],[0.86,0.0001],[0.7,0.003],[0.71,0.0004],[0.8,0],[0.51,0.0775],[0.51,0.0759],[0.52,0.0933],[0.56,0.2101],[0.57,0.2739],[0.54,0.299],[0.54,0.3155],[0.57,0.325],[0.55,0.3215],[0.55,0.2805],[0.81,0],[0.8,0.0004],[0.74,0.0106],[0.85,0.05],[0.87,0.0412],[0.9,0.0432],[0.88,0.0481],[0.65,0.2614],[0.66,0.3028],[0.69,0.3694],[0.54,0.2475],[0.61,0.3203],[0.63,0.3173],[0.62,0.2908],[0.63,0.2908],[0.63,0.302],[0.49,0.0287],[0.5,0.0286],[0.66,0.0464]];
const replay = (series: [number, number][], start: number, each?: (value: ContentHint["value"], t: number) => void) => {
  const hint = new ContentHint();
  let t = start,
    decidedAt = -1;
  // The renderer samples every second until a decision, then every three seconds.
  while (t < series.length) {
    const [score, line] = series[t];
    const value = hint.observe(score < 0 ? NO_EVIDENCE : { score, line });
    each?.(value, t);
    if (value && decidedAt < 0) decidedAt = t - start;
    t += hint.decided ? 3 : 1;
  }
  return { hint, decidedAt };
};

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
    expect(contentEvidence(frame(() => [2, 2, 2], 1), W, H)).toBe(NO_EVIDENCE);
    // A real mid-grey score is evidence, not the sentinel.
    expect(NO_EVIDENCE).toBeNull();
  });
  it("respects padded row strides", () => {
    const stride = 512,
      padded = new Uint8Array(stride * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) padded.set([200, 100, 50, 255], y * stride + x * 4);
    expect(animationScore(padded, W, H, stride)).toBeGreaterThan(0.6);
    expect(lineArt(padded, W, H, stride)).toBeCloseTo(100 / LINE_SCALE, 5);
  });
  it("reads the line-art share from the thumbnail's alpha and leaves the subtitle rows out", () => {
    expect(lineArt(frame(() => [120, 120, 120], 0), W, H)).toBe(0);
    // Alpha 1 = a tenth of the block on lines.
    expect(lineArt(frame(() => [120, 120, 120], 1), W, H)).toBeCloseTo(10, 5);
    // Lines only in the bottom fifth (subtitles' letters) do not count.
    const subtitles = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) subtitles.set([120, 120, 120, y >= Math.ceil(H * 0.8) ? 255 : 0], (y * W + x) * 4);
    expect(lineArt(subtitles, W, H)).toBe(0);
    const evidence = contentEvidence(frame(() => [120, 120, 120], 0.05), W, H);
    expect(evidence?.line).toBeCloseTo(0.5, 1);
  });
  it("needs line art, not only flat pictures, before it calls a video animation", () => {
    const film = new ContentHint();
    // As flat and crisp as cel, but without line art: a film's sky, sand and defocused backgrounds.
    for (let i = 0; i < 12; i++) expect(film.observe(filmed(0.95))).not.toBe("animation");
    expect(film.value).toBe("live");
    const cartoon = new ContentHint();
    for (let i = 0; i < 3; i++) expect(cartoon.observe(drawn())).toBe("");
    expect(cartoon.observe(drawn())).toBe("animation");
    expect(cartoon.decided).toBe(true);
  });
  it("never takes a filmed movie for animation and recognises it within seconds, from any starting point", () => {
    let worst = 0;
    for (let start = 0; start < FILMED_MOVIE.length - 20; start++) {
      const { hint, decidedAt } = replay(FILMED_MOVIE, start, (value, t) => expect(value, `start ${start} s, at ${t} s`).not.toBe("animation"));
      expect(hint.value).toBe("live");
      worst = Math.max(worst, decidedAt);
    }
    // 17 s before LINE_SOME (2026-12-11): a sample of 0.044% line art now delays the decision by two seconds.
    expect(worst).toBeLessThanOrEqual(19);
  });
  it("never takes drawn animation for film, from any starting point, and recognises it", () => {
    let decided = 0,
      starts = 0;
    for (let start = 0; start < DRAWN_SERIES.length - 10; start++) {
      const { hint } = replay(DRAWN_SERIES, start, (value, t) => expect(value, `start ${start} s, at ${t} s`).not.toBe("live"));
      starts++;
      if (hint.value === "animation") decided++;
    }
    // Only starts in the last few seconds run out of samples before deciding.
    expect(decided).toBeGreaterThanOrEqual(starts - 2);
  });
  it("does not call drawn animation live in a long stretch without outlines (night, water)", () => {
    const hint = new ContentHint();
    for (let i = 0; i < 6; i++) hint.observe(drawn());
    expect(hint.value).toBe("animation");
    // About two minutes without line art (one sample every three seconds): still animation.
    for (let i = 0; i < 39; i++) expect(hint.observe(filmed(0.8, 0))).toBe("animation");
    // Then the video has changed (a film after a cartoon intro).
    expect(hint.observe(filmed(0.8, 0))).toBe("live");
    // From the start, ten samples without line art are needed (an outline-free opening scene of a cartoon is shorter).
    hint.reset();
    for (let i = 0; i < 9; i++) expect(hint.observe(filmed(0.8, 0))).toBe("");
    expect(hint.observe(filmed(0.8, 0))).toBe("live");
    // One drawn frame keeps "live" away again for as long.
    hint.observe(drawn(0.9, LINE_DRAWN));
    for (let i = 0; i < 20; i++) hint.observe(filmed(0.8, 0));
    expect(hint.value).toBe("live");
  });
  it("starts with no answer, and an outline-free start of a cartoon does not decide live while lines were seen", () => {
    const hint = new ContentHint();
    hint.observe(drawn());
    for (let i = 0; i < 8; i++) expect(hint.observe(filmed(0.8, 0))).toBe("");
  });
  it("skips frames without evidence instead of letting fades and credits dilute the answer", () => {
    const hint = new ContentHint();
    for (let i = 0; i < 4; i++) hint.observe(drawn());
    expect(hint.value).toBe("animation");
    // A long dark scene or end credits: no evidence, no change.
    for (let i = 0; i < 20; i++) expect(hint.observe(NO_EVIDENCE)).toBe("animation");
  });
  it("does not decide on mixed evidence (an intro or title card between scenes)", () => {
    const hint = new ContentHint();
    // Fewer than half the samples drawn, the rest neither drawn nor free of lines: no answer either way.
    for (const s of [filmed(0.8, 0.03), drawn(), filmed(0.8, 0.03), filmed(0.8, 0.03), drawn(), filmed(0.8, 0.03), filmed(0.8, 0.03), drawn()])
      expect(hint.observe(s)).toBe("");
    // Drawn half the time but not flat and crisp on average: no answer either.
    hint.reset();
    for (const s of [drawn(), filmed(0.3, 0.03), drawn(), filmed(0.3, 0.03), drawn(), filmed(0.3, 0.03), drawn(), filmed(0.3, 0.03)])
      expect(hint.observe(s)).toBe("");
    hint.reset();
    expect(hint.value).toBe("");
    expect(hint.decided).toBe(false);
  });
  it("suggests FSRCNNX for camera footage on Anime4K, only on WebGPU, and never suggests Anime4K", () => {
    // "animation" is not certain enough to push Anime4K (camera footage read as drawn: see the working-frame replay).
    for (const current of ["spatial", "fsrcnnx", "anime4k"] as const) expect(recommendEngine("animation", current, "WebGPU")).toBeUndefined();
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

/**
 * The 2026-12-11 recordings (tests/unit/fixtures/content-hint-recordings.ts): frame generation's behaviour for drawings
 * depends on this decision (FrameGenerator.setContent: "live" turns it off, "animation" extends the tear check to drawn
 * pictures over painted backgrounds), so neither stream may ever be taken for the other, from any starting second.
 */
describe("content hint on the 2026-12-11 recordings", () => {
  it("calls the filmed movie live within ten seconds and never animation", () => {
    expect(replay(FILMED_MOVIE_2, 0).decidedAt).toBeLessThanOrEqual(10);
    const times: number[] = [];
    for (let start = 0; start < FILMED_MOVIE_2.length - 30; start++) {
      const { hint, decidedAt } = replay(FILMED_MOVIE_2, start, (value, t) => expect(value, `start ${start} s, at ${t} s`).not.toBe("animation"));
      expect(hint.value, `start ${start} s`).toBe("live");
      times.push(decidedAt);
    }
    times.sort((a, b) => a - b);
    expect(times[times.length >> 1]).toBeLessThanOrEqual(10);
    // Started just before a frame with faint lines (0.092% at 320 s), it waits LINE_MEMORY samples after it.
    expect(times[times.length - 1]).toBeLessThanOrEqual(50);
  });
  it("never calls the drawn film or the donghua live, and recognises both as animation", () => {
    for (const [name, series, within] of [["drawn film", DRAWN_FILM, 25], ["donghua", DONGHUA, 5]] as const) {
      expect(replay(series, 0).decidedAt, name).toBeLessThanOrEqual(within);
      let decided = 0,
        starts = 0;
      for (let start = 0; start < series.length - 30; start++) {
        const { hint } = replay(series, start, (value, t) => expect(value, `${name}: start ${start} s, at ${t} s`).not.toBe("live"));
        starts++;
        if (hint.value === "animation") decided++;
      }
      expect(decided, name).toBe(starts);
    }
  });
});

/**
 * Two later recordings of 2026-12-11 (a filmed movie at 4× that "looked the same or worse", and a drawn film followed
 * by a donghua). The question was whether the line-art veto kept the film undecided, where frame generation still
 * applies its behaviour for drawings: it does not. Its line art stays under 0.03% (LINE_SOME) in every sample, so
 * nothing resets the count, and it is called live after ten samples from any start.
 */
describe("content hint on the later 2026-12-11 recordings", () => {
  it("calls the filmed movie live after ten samples from any start, never animation", () => {
    for (let start = 0; start < FILMED_MOVIE_3.length - 12; start++) {
      const { hint, decidedAt } = replay(FILMED_MOVIE_3, start, (value, t) => expect(value, `start ${start} s, at ${t} s`).not.toBe("animation"));
      expect(hint.value, `start ${start} s`).toBe("live");
      // The tenth sample from the start (index 9) decides.
      expect(decidedAt, `start ${start} s`).toBe(9);
    }
    expect(Math.max(...FILMED_MOVIE_3.map(([, line]) => line))).toBeLessThan(0.03);
  });
  it("never calls the drawn film or the donghua live", () => {
    for (const [name, series, within] of [["drawn film", DRAWN_FILM_2, 20], ["donghua", DONGHUA_2, 4]] as const) {
      expect(replay(series, 0).decidedAt, name).toBeLessThanOrEqual(within);
      for (let start = 0; start < series.length - 30; start++) {
        const { hint } = replay(series, start, (value, t) => expect(value, `${name}: start ${start} s, at ${t} s`).not.toBe("live"));
        expect(hint.value, `${name}: start ${start} s`).toBe("animation");
      }
    }
  });
});

/**
 * Clips replayed through the real renderer on its working frames (tests/unit/fixtures/content-hint-working.ts), at the
 * full working size and at the 720-line bound. Camera footage with thin dark structures against flat areas (station
 * trusses against the Earth, branches against the sky) passes LINE_DRAWN more often than an outlined drawn series, so
 * the hint calls it animation from many starts; that answer must never become an Anime4K suggestion.
 */
describe("content hint on working frames (2026-12-19)", () => {
  const STEP: Record<string, number> = { PAINTED_CARTOON_FULL: 2, PAINTED_CARTOON_BOUNDED: 2 };
  const series = WORKING as unknown as Record<string, [number, number][]>;
  // Every starting sample, sampled as the renderer does (every second until a decision, then every three seconds).
  const each = (name: string, visit: (value: ContentHint["value"], start: number, t: number) => void) => {
    const data = series[name],
      step = STEP[name] ?? 1;
    for (let start = 0; start < data.length; start++) {
      const hint = new ContentHint();
      for (let t = start; t < data.length; t += Math.max(1, Math.round((hint.decided ? 3 : 1) / step))) {
        const [score, line] = data[t];
        visit(hint.observe(score < 0 ? NO_EVIDENCE : { score, line }), start, t);
      }
    }
  };
  const camera = ["NATURE_FILM", "SPACE_FOOTAGE", "SHORT_FILM"].flatMap((n) => [`${n}_FULL`, `${n}_BOUNDED`]);
  it("never suggests Anime4K on camera footage, from any starting second, with any engine in use", () => {
    let animation = 0;
    for (const name of camera)
      each(name, (value, start, t) => {
        if (value === "animation") animation++;
        for (const current of ["spatial", "fsrcnnx"] as const)
          expect(recommendEngine(value, current, "WebGPU"), `${name}: start ${start}, at ${t}`).toBeUndefined();
      });
    // The hint does take this footage for animation (what made the old suggestion appear); only the suggestion is gone.
    expect(animation).toBeGreaterThan(0);
  });
  it("suggests FSRCNNX for camera footage on Anime4K, and never for drawn clips at the size Anime4K works at", () => {
    let offered = 0;
    each("SHORT_FILM_BOUNDED", (value) => {
      if (recommendEngine(value, "anime4k", "WebGPU") === "fsrcnnx") offered++;
    });
    expect(offered).toBeGreaterThan(0);
    // Anime4K works at the 720-line bound: there no drawn clip is ever called live.
    for (const name of ["PAINTED_CARTOON_BOUNDED", "OUTLINED_SERIES_BOUNDED"])
      each(name, (value, start, t) => {
        expect(value, `${name}: start ${start}, at ${t}`).not.toBe("live");
        expect(recommendEngine(value, "anime4k", "WebGPU")).toBeUndefined();
      });
  });
});

describe("content hint with cadence bursts", () => {
  const drawnSample = { score: 0.9, line: 0.2 },
    filmSample = { score: 0.8, line: 0.001 };
  it("tells frame generation drawn content while undecided once held drawings were seen recently", () => {
    const hint = new ContentHint();
    // No evidence yet, or only continuous and static bursts: nothing.
    expect(hint.frameGenContent).toBe("");
    hint.observeCadence("continuous");
    hint.observeCadence("static");
    expect(hint.frameGenContent).toBe("");
    // A held burst: drawn for frame generation, while the hint itself (suggestions, diagnostics) stays undecided.
    expect(hint.observeCadence("held")).toBe("");
    expect(hint.value).toBe("");
    expect(hint.frameGenContent).toBe("animation");
    // Until HELD_MEMORY bursts have passed without another held one.
    for (let i = 0; i < 119; i++) hint.observeCadence("continuous");
    expect(hint.frameGenContent).toBe("animation");
    hint.observeCadence("continuous");
    expect(hint.frameGenContent).toBe("");
    // A decision always wins: live after film evidence once the held burst is no longer recent.
    for (let i = 0; i < 12; i++) hint.observe(filmSample);
    expect(hint.value).toBe("live");
    expect(hint.frameGenContent).toBe("live");
    // Continuous motion that disproves drawn content (no held burst since the start) keeps it undecided.
    const camera = new ContentHint();
    for (let i = 0; i < 8; i++) camera.observeCadence("continuous");
    expect(camera.frameGenContent).toBe("");
  });
  it("ends a live decision at the first held burst and keeps live away while held drawings were seen recently", () => {
    const hint = new ContentHint();
    for (let i = 0; i < 12; i++) hint.observe(filmSample);
    expect(hint.value).toBe("live");
    expect(hint.observeCadence("held")).toBe("");
    // The same film evidence does not decide live again while the held burst is recent (HELD_MEMORY bursts).
    for (let i = 0; i < 30; i++) {
      hint.observe(filmSample);
      hint.observeCadence("continuous");
    }
    expect(hint.value).toBe("");
    for (let i = 0; i < 120; i++) hint.observeCadence("static");
    hint.observe(filmSample);
    expect(hint.value).toBe("live");
  });
  it("does not decide animation from line art alone when every frame changes and no drawing was ever held", () => {
    const hint = new ContentHint();
    for (let i = 0; i < 4; i++) hint.observeCadence("continuous");
    for (let i = 0; i < 12; i++) hint.observe(drawnSample);
    expect(hint.value).toBe("");
    // The evidence still counts as a decision for the sampling pace (LINE_MEMORY spans the same time).
    expect(hint.decided).toBe(true);
    // One held burst lifts the veto for the rest of the source.
    hint.observeCadence("held");
    expect(hint.observe(drawnSample)).toBe("animation");
    for (let i = 0; i < 300; i++) hint.observeCadence("continuous");
    expect(hint.observe(drawnSample)).toBe("animation");
  });
  it("withdraws a line-art animation once continuous motion disproves it, and keeps its decided pace", () => {
    const hint = new ContentHint();
    for (let i = 0; i < 6; i++) hint.observe(drawnSample);
    expect(hint.value).toBe("animation");
    for (let i = 0; i < 3; i++) expect(hint.observeCadence("continuous")).toBe("animation");
    expect(hint.observeCadence("continuous")).toBe("");
    expect(hint.decided).toBe(true);
    // Static and unclear bursts prove nothing either way.
    const still = new ContentHint();
    for (let i = 0; i < 20; i++) still.observeCadence(i % 2 ? "static" : "unclear");
    for (let i = 0; i < 6; i++) still.observe(drawnSample);
    expect(still.value).toBe("animation");
  });
  it("turns a live decision that line art contradicts into undecided even while the cadence vetoes animation", () => {
    const hint = new ContentHint();
    for (let i = 0; i < 12; i++) {
      hint.observe(filmSample);
      hint.observeCadence("continuous");
    }
    expect(hint.value).toBe("live");
    for (let i = 0; i < 8; i++) hint.observe(drawnSample);
    expect(hint.value).toBe("");
  });
  it("forgets cadence evidence on reset (a new source)", () => {
    const hint = new ContentHint();
    hint.observeCadence("held");
    for (let i = 0; i < 4; i++) hint.observeCadence("continuous");
    hint.reset();
    for (let i = 0; i < 4; i++) hint.observeCadence("continuous");
    for (let i = 0; i < 6; i++) hint.observe(drawnSample);
    expect(hint.value).toBe("");
    expect(hint.decided).toBe(true);
    hint.reset();
    expect(hint.decided).toBe(false);
  });
});

describe("content hint on cadence replays (2026-12-21, release workbench clips through the real renderer)", () => {
  const CODE: Record<string, Cadence> = { h: "held", c: "continuous", s: "static", u: "unclear" };
  /**
   * Replays a recording from `start`: a sample every second until a decision, then every three (as the renderer),
   * and the cadence burst of every second (the renderer starts one a second).
   */
  function replay(r: CADENCED.CadenceRecording, start: number, cadence: boolean) {
    const hint = new ContentHint(),
      timeline: string[] = [];
    let next = start,
      value: ContentHint["value"] = "";
    for (let t = start; t < r.evidence.length; t++) {
      if (t === next) {
        const [score, line] = r.evidence[t];
        value = hint.observe(score < 0 ? NO_EVIDENCE : { score, line });
        next = t + (hint.decided ? 3 : 1);
      }
      if (cadence && CODE[r.cadence[t]]) value = hint.observeCadence(CODE[r.cadence[t]]);
      timeline.push(value);
    }
    return timeline;
  }
  /** From every starting second: starts that ever reach `value`, and the share of all replayed seconds spent in it. */
  function measure(r: CADENCED.CadenceRecording, value: string, cadence: boolean) {
    let starts = 0,
      time = 0,
      total = 0;
    for (let s = 0; s < r.evidence.length; s++) {
      const tl = replay(r, s, cadence);
      if (tl.includes(value)) starts++;
      time += tl.filter((v) => v === value).length;
      total += tl.length;
    }
    return { starts, share: time / total };
  }
  const sizes = ["FULL", "BOUNDED"] as const;
  it("measures no held burst on camera footage and some on every drawn clip", () => {
    for (const size of sizes) {
      for (const name of ["SPACE_FOOTAGE", "NATURE_FILM", "SHORT_FILM"])
        expect((CADENCED as Record<string, CADENCED.CadenceRecording>)[`${name}_${size}`].cadence, name).not.toContain("h");
      for (const name of ["PAINTED_CARTOON", "OUTLINED_SERIES_A", "OUTLINED_SERIES_B"])
        expect([...(CADENCED as Record<string, CADENCED.CadenceRecording>)[`${name}_${size}`].cadence].filter((c) => c === "h").length, name).toBeGreaterThanOrEqual(10);
    }
  });
  it("takes camera footage for animation far less often than line art alone did", () => {
    for (const size of sizes)
      for (const name of ["SPACE_FOOTAGE", "NATURE_FILM", "SHORT_FILM"]) {
        const r = (CADENCED as Record<string, CADENCED.CadenceRecording>)[`${name}_${size}`];
        const before = measure(r, "animation", false),
          after = measure(r, "animation", true);
        // Measured: 0–2.2% of the time after, 0.9–81.5% before (line art alone).
        expect(after.share, `${name} ${size}`).toBeLessThanOrEqual(0.025);
        expect(after.starts, `${name} ${size}`).toBeLessThanOrEqual(before.starts);
        if (before.share > 0.2) expect(after.share, `${name} ${size}`).toBeLessThan(before.share / 10);
      }
  });
  it("never takes a drawn clip for film more often or for longer than line art alone did", () => {
    for (const size of sizes)
      for (const name of ["PAINTED_CARTOON", "OUTLINED_SERIES_A", "OUTLINED_SERIES_B"]) {
        const r = (CADENCED as Record<string, CADENCED.CadenceRecording>)[`${name}_${size}`];
        const before = measure(r, "live", false),
          after = measure(r, "live", true);
        expect(after.starts, `${name} ${size}`).toBeLessThanOrEqual(before.starts);
        expect(after.share, `${name} ${size}`).toBeLessThanOrEqual(before.share);
      }
    // The painted cartoon at its full working size, taken for film most of the time by line art alone (93.6%), is now
    // released from it by its held bursts (24.1%).
    const painted = measure(CADENCED.PAINTED_CARTOON_FULL, "live", true);
    expect(painted.share).toBeLessThan(0.3);
  });
  it("still recognises the outlined drawn series as animation most of the time at the 720-line bound", () => {
    for (const name of ["OUTLINED_SERIES_A_BOUNDED", "OUTLINED_SERIES_B_BOUNDED"] as const)
      expect(measure(CADENCED[name], "animation", true).share, name).toBeGreaterThan(0.8);
  });
});
