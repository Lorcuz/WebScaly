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
