import { gpuDevice, texture } from "../core/device";
import { Enhancement } from "../core/enhancement";
import { DEFAULTS, type Algorithm } from "../shared/settings";
import { fsrcnnxCases, qualityCase, qualityCases, type CaseResult } from "./gpu-quality";
import { frameGenCases, frameGenEngineTimings, frameGenTimings } from "./gpu-framegen";
import { animeCases, cinemaCases, contentHintCases, fastMotionCases, filmedCases, handCases, heldCases, lineArtCases, paintedCases, strictMotionCases, sweepCases } from "./gpu-fastmotion";
import { kodiCases } from "./gpu-kodi";
import { cadenceCases } from "./gpu-cadence";

async function readPixels(device: GPUDevice, tex: GPUTexture) {
  const pitch = Math.ceil((tex.width * 4) / 256) * 256;
  const buffer = device.createBuffer({
    size: pitch * tex.height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer(
    { texture: tex },
    { buffer, bytesPerRow: pitch },
    [tex.width, tex.height],
  );
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(buffer.getMappedRange());
  const pixels = new Uint8Array(tex.width * tex.height * 4);
  for (let y = 0; y < tex.height; y++)
    pixels.set(
      mapped.subarray(y * pitch, y * pitch + tex.width * 4),
      y * tex.width * 4,
    );
  buffer.unmap();
  buffer.destroy();
  return pixels;
}
export async function validateGpu() {
  const { device, adapter } = await gpuDevice();
  const failures: string[] = [];
  device.addEventListener("uncapturederror", (e) =>
    failures.push(e.error.message),
  );
  const width = 128,
    height = 96;
  const source = texture(device, width, height, "Validation source");
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const c = ((x * 7 + y * 11) % 180) + 40;
      pixels.set([c, Math.min(255, c + 20), Math.max(0, c - 20), 255], p);
    }
  device.queue.writeTexture(
    { texture: source },
    pixels,
    { bytesPerRow: width * 4 },
    [width, height],
  );
  const results = [];
  const baseline = texture(device, width * 2, height * 2, "Bilinear reference");
  const plain = new Enhancement(device, width, height, [width * 2, height * 2], {
    ...DEFAULTS,
    quality: "fast",
    strength: 0,
    denoise: 0,
  });
  await plain.initialize("rgba8unorm", true);
  const referenceEncoder = device.createCommandEncoder();
  plain.load(referenceEncoder, source);
  plain.encode(referenceEncoder, baseline);
  device.queue.submit([referenceEncoder.finish()]);
  const reference = await readPixels(device, baseline);
  plain.destroy();
  baseline.destroy();
  for (const algorithm of ["spatial", "anime4k", "fsrcnnx"] as Algorithm[]) {
    const target = texture(
      device,
      width * 2,
      height * 2,
      `Validation ${algorithm}`,
    );
    const engine = new Enhancement(device, width, height, [width * 2, height * 2], {
      ...DEFAULTS,
      algorithm,
      quality: "fast",
      strength: 0.7,
      denoise: 0.2,
      deband: 0.3,
    });
    const start = performance.now();
    try {
      await engine.initialize("rgba8unorm", true);
      const encoder = device.createCommandEncoder();
      engine.load(encoder, source);
      engine.encode(encoder, target);
      device.queue.submit([encoder.finish()]);
      const out = await readPixels(device, target);
      let changed = 0,
        mean = 0,
        opaque = 0;
      for (let y = 0; y < height * 2; y++)
        for (let x = 0; x < width * 2; x++) {
          const p = (y * width * 2 + x) * 4;
          mean += out[p];
          opaque += out[p + 3] === 255 ? 1 : 0;
          if (Math.abs(reference[p] - out[p]) > 2) changed++;
        }
      results.push({
        algorithm,
        outputNonBlack: mean / (width * height * 4) > 5,
        changedPixels: changed,
        opaquePixels: opaque,
        outputPixels: width * height * 4,
        initializationAndReadbackWallMs: performance.now() - start,
      });
    } finally {
      engine.destroy();
      target.destroy();
    }
  }
  source.destroy();
  // Every engine, quality mode and scaling path on deterministic patterns (see gpu-quality.ts).
  const cases: CaseResult[] = [];
  for (const c of qualityCases()) cases.push(await qualityCase(device, c));
  cases.push(...(await fsrcnnxCases(device)));
  // Frame generation: motion midpoints at 2×/3×/4×, static overlays, scene cuts (see gpu-framegen.ts), and
  // fast objects crossing textured backgrounds, with what they uncover and cover (see gpu-fastmotion.ts).
  cases.push(...(await frameGenCases(device)));
  cases.push(...(await fastMotionCases(device)));
  // What block matching finds hardest: small and thin objects, crossings, rotation, scaling, non-rigid motion,
  // pans beyond the search range, cel animation and motion blur (STRICT_SCENES in gpu-fastmotion.ts).
  const strict = await strictMotionCases(device);
  cases.push(...strict.cases);
  // Anime line art (antialiased diagonal outlines and outlined shapes, panning and moving) through frame
  // generation and then Anime4K Quality: outline jaggedness and crumbs against the exact frames (LINE_ART_SCENES).
  const lineArt = await lineArtCases(device);
  cases.push(...lineArt.cases);
  // Compressed anime (8 × 8 blocks with ringing around every line, 4:2:0 chroma) including figures on 2s over a
  // pan, through frame generation and Anime4K Quality: outline jitter, gaps, the worst tiles and confetti
  // (ANIME_CASES).
  const anime = await animeCases(device);
  cases.push(...anime.cases);
  // A real stream's failure rebuilt (measured from a screen recording of a film, 2026-12-10): drawn hands changing
  // pose at night after a hold and on ones, at the film's working size and shown at 1920 × 800 (HAND_SCENES).
  const hands = await handCases(device);
  cases.push(...hands.cases);
  // Filmed video (a screen recording of a filmed movie, 2026-12-11): stand-ins that read as cel to the pair statistics,
  // shown as made once the stream is recognised as filmed, and the switch on a pair that does tear (CINEMA_SCENES);
  // and the content hint that recognises it, through the real thumbnail.
  const cinema = await cinemaCases(device);
  cases.push(...cinema.cases);
  const hint = await contentHintCases(device);
  cases.push(...hint.cases);
  // The content hint's cadence evidence (2026-12-21): the block luma the renderer reads per decoded frame, and bursts of
  // drawings held on twos and threes, motion in every frame and a still picture, labelled by the renderer's meter.
  const cadence = await cadenceCases(device);
  cases.push(...cadence.cases);
  // Drawn animation over painted backgrounds (a donghua, 2026-12-11): the tear repair from CEL_DRAWN once the stream is
  // recognised as drawn, unchanged while undecided and for filmed video.
  const painted = await paintedCases(device);
  cases.push(...painted.cases);
  // From two screen recordings of 2026-12-11: confetti where a defocused foreground sweeps through a filmed picture
  // (since 2026-12-12 reduced by regularizing filmed video's finest fields, not by softening), and held drawings that
  // change only a little, shown as made.
  const sweep = await sweepCases(device);
  cases.push(...sweep.cases);
  const held = await heldCases(device);
  cases.push(...held.cases);
  // From a recording of 2026-12-12: filmed video's tear repair shows only frames that came apart (a missed cut) as A,
  // never a fast pan.
  cases.push(...(await filmedCases(device)));
  // A 24p frame-rate test pattern (2026-12-16): thin white bars scrolling over black at three speeds, and a timecode and a
  // frame counter ticking in place (gpu-kodi.ts), in Quality at 2×, 3× and 4×.
  const kodi = await kodiCases(device);
  cases.push(...kodi.cases);
  // The same timings with the stream marked as filmed video (the live-only regularization and
  // safety net run there).
  const frameGen = [...(await frameGenTimings(device)), ...(await frameGenTimings(device, 40, "live"))];
  const frameGenEngines = await frameGenEngineTimings(device);
  await device.queue.onSubmittedWorkDone();
  return {
    browser: navigator.userAgent,
    adapter: {
      vendor: adapter.info.vendor,
      architecture: adapter.info.architecture,
      device: adapter.info.device,
      description: adapter.info.description,
      isFallbackAdapter: adapter.info.isFallbackAdapter,
    },
    features: [...device.features],
    results,
    cases,
    frameGen,
    frameGenEngines,
    strictMotion: strict.rows,
    lineArt: lineArt.rows,
    anime: anime.rows,
    hands: hands.rows,
    cinema: cinema.rows,
    contentHint: hint.rows,
    cadence: cadence.rows,
    cadenceBlockMs: cadence.blockMs,
    painted: painted.rows,
    sweep: sweep.rows,
    held: held.rows,
    kodi: kodi.rows,
    kodiFilmed: kodi.filmed,
    validationErrors: failures,
  };
}
declare global {
  interface Window {
    webscalyValidateGpu: typeof validateGpu;
  }
}
window.webscalyValidateGpu = validateGpu;
