import { gpuDevice, texture } from "../core/device";
import { Enhancement } from "../core/enhancement";
import { DEFAULTS, QUALITIES, tuned, type Algorithm } from "../shared/settings";
import "../ui/styles.css";
import "./gpu-validation";
import { validateGpu } from "./gpu-validation";
import { msg, subscribeLocale, t, text, type Msg } from "../shared/i18n";
import { localizeTree } from "../shared/i18n-dom";
import { startLanguage } from "../ui/i18n-page";
await startLanguage().catch(() => {});
// Labels and progress follow the interface language; measurement reports stay raw JSON.
document.querySelector("#root")!.innerHTML =
  `<main class="lab"><h1 data-t="bench_title"></h1><p data-t="bench_intro"></p><button id="run" class="primary" data-t="bench_run"></button><pre id="result"></pre><canvas id="output" width="1920" height="1080"></canvas><a href="./options.html" data-t="bench_settings"></a></main>`;
const validateButton = document.createElement("button");
validateButton.dataset.t = "bench_validate";
document.querySelector("#run")!.after(validateButton);
let progress: Msg | null = msg("bench_ready");
const showProgress = (m: Msg) => {
  progress = m;
  document.querySelector("#result")!.textContent = text(m);
};
const relabel = () => {
  document.title = t("bench_page_title");
  localizeTree(document.querySelector("#root")!);
  if (progress) document.querySelector("#result")!.textContent = text(progress);
};
relabel();
subscribeLocale(relabel);
validateButton.addEventListener("click", async () => {
  validateButton.disabled = true;
  showProgress(msg("bench_validating"));
  progress = null;
  try {
    document.querySelector("#result")!.textContent = JSON.stringify(
      await validateGpu(),
      null,
      2,
    );
  } catch (e) {
    document.querySelector("#result")!.textContent = String(e);
  } finally {
    validateButton.disabled = false;
  }
});
document.querySelector("#run")!.addEventListener("click", async () => {
  const result = document.querySelector("#result")!;
  (document.querySelector("#run") as HTMLButtonElement).disabled = true;
  const records = [];
  try {
    const { device, adapter } = await gpuDevice();
    const canvas = document.querySelector<HTMLCanvasElement>("#output")!;
    const context = canvas.getContext("webgpu")!;
    context.configure({
      device,
      format: navigator.gpu.getPreferredCanvasFormat(),
      alphaMode: "opaque",
    });
    const input = texture(device, 1280, 720, "Benchmark source");
    const pixels = new Uint8Array(1280 * 720 * 4);
    for (let y = 0; y < 720; y++)
      for (let x = 0; x < 1280; x++) {
        const p = (y * 1280 + x) * 4;
        pixels[p] = (x * 3) % 256;
        pixels[p + 1] = (y * 2) % 256;
        pixels[p + 2] = ((x + y) * 7) % 256;
        pixels[p + 3] = 255;
      }
    device.queue.writeTexture(
      { texture: input },
      pixels,
      { bytesPerRow: 1280 * 4 },
      [1280, 720],
    );
    // Every engine at each quality level, with the sharpening, denoise and deband that level sets.
    for (const algorithm of ["spatial", "anime4k", "fsrcnnx"] as Algorithm[]) for (const quality of QUALITIES) {
      showProgress(msg("bench_running", { engine: algorithm }));
      const engine = new Enhancement(device, 1280, 720, [1920, 1080], { ...DEFAULTS, ...tuned(algorithm, quality) });
      try {
        await engine.initialize(navigator.gpu.getPreferredCanvasFormat(), true);
        const times = [];
        for (let i = 0; i < 95; i++) {
          const start = performance.now();
          const encoder = device.createCommandEncoder();
          engine.load(encoder, input);
          engine.encode(encoder, context.getCurrentTexture());
          device.queue.submit([encoder.finish()]);
          await device.queue.onSubmittedWorkDone();
          if (i >= 5) times.push(performance.now() - start);
        }
        times.sort((a, b) => a - b);
        records.push({
          algorithm,
          quality,
          input: "1280×720",
          output: "1920×1080",
          samples: times.length,
          medianQueueWallMs: times[45],
          p95QueueWallMs: times[85],
        });
      } finally {
        engine.destroy();
      }
    }
    input.destroy();
    context.unconfigure();
    const report = {
      browser: navigator.userAgent,
      adapter: {
        vendor: adapter.info.vendor,
        architecture: adapter.info.architecture,
        description: adapter.info.description,
        isFallbackAdapter: adapter.info.isFallbackAdapter,
      },
      // What the device was created with (shader-f16 is requested when the adapter offers it).
      deviceFeatures: [...device.features],
      conditions:
        "Synthetic texture; sequential queue fences; 5 warmups; no decode or frame generation",
      records,
    };
    progress = null;
    result.textContent = JSON.stringify(report, null, 2);
  } catch (e) {
    progress = null;
    result.textContent = String(e);
  } finally {
    (document.querySelector("#run") as HTMLButtonElement).disabled = false;
  }
});
