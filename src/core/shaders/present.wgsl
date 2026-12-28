// Final pass at display resolution: contrast-adaptive sharpening, colour
// adjustment, the original/enhanced comparison split and the inspection loupe.
struct Params {
  split: f32, compare: f32, strength: f32, vibrance: f32,
  contrast: f32, brightness: f32,
  // Loupe: centre in 0–1 canvas coordinates, radius as a fraction of the canvas height, zoom (≤ 1 = off).
  loupeX: f32, loupeY: f32, loupeRadius: f32, loupeZoom: f32,
  // 1 = sharpen with RCAS (Spatial Detail), 0 = the contrast-adaptive sharpen below (neural engines).
  rcas: f32, pad1: f32,
}
@group(0) @binding(0) var scaled: texture_2d<f32>;
@group(0) @binding(1) var original: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;
@group(0) @binding(3) var<uniform> params: Params;
struct VertexOutput { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vert(@builtin(vertex_index) index: u32) -> VertexOutput {
  let points = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  let p = points[index];
  return VertexOutput(vec4f(p, 0, 1), vec2f((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5));
}
fn px(p: vec2i, size: vec2i) -> vec3f {
  return textureLoad(scaled, clamp(p, vec2i(0), size - 1), 0).rgb;
}
fn rcasLuma(c: vec3f) -> f32 { return c.b * 0.5 + (c.r * 0.5 + c.g); }
// Largest unsharp gain (at Sharpen 1) and the lobe cap it gives, −KMAX / (4(1 + KMAX)).
const RCAS_KMAX = 6.0;
const RCAS_CAP = RCAS_KMAX / (4.0 * (1.0 + RCAS_KMAX));
// Robust Contrast-Adaptive Sharpening from AMD FidelityFX Super Resolution 1.0 (GPUOpen-Effects/FidelityFX-FSR,
// Copyright (c) 2021 Advanced Micro Devices, Inc., MIT License; see THIRD_PARTY_NOTICES.md), ported to WGSL, with
// its optional noise removal. A negative-lobe sharpen on the 5-tap cross whose size is the most each channel can
// move before clipping, so it never overshoots 0..1; the lobe is also capped (RCAS_CAP, a gain of 6 against AMD's
// 3), so a hard edge moves by at most a few levels. Used after EASU when enlarging and, at 1:1, as the source-resolution sharpen.
fn rcas(p: vec2i, size: vec2i) -> vec3f {
  let e = px(p, size);
  let b = px(p + vec2i(0, -1), size); let d = px(p + vec2i(-1, 0), size);
  let f = px(p + vec2i(1, 0), size); let h = px(p + vec2i(0, 1), size);
  let mn4 = min(min(b, d), min(f, h));
  let mx4 = max(max(b, d), max(f, h));
  let hitMin = min(mn4, e) / (4.0 * max(mx4, vec3f(1e-4)));
  let hitMax = (1.0 - max(mx4, e)) / min(4.0 * mn4 - 4.0, vec3f(-1e-4));
  let lobes = max(-hitMin, hitMax);
  // The Sharpen setting s sets the unsharp gain k = RCAS_KMAX · s^1.4 (out = e + k·(e − mean of the cross) where the
  // clip limits allow it): 2.27 at Quality's 0.5, 1.66 at Balanced's 0.4, 1.11 at Fast's 0.3 and 6 at the top of the
  // slider, so the whole slider range counts. AMD's lobe limit of 0.1875 is a gain of 3. The lobe is −k / (4(1 + k)),
  // so the cap is RCAS_CAP = 0.214; a lobe of −0.25 (unlimited gain, a division by zero) is never reached.
  let k = RCAS_KMAX * pow(clamp(params.strength, 1e-4, 1.0), 1.4);
  let amount = (k / (1.0 + k)) * ((1.0 + RCAS_KMAX) / RCAS_KMAX);
  var lobe = max(-RCAS_CAP, min(max(lobes.r, max(lobes.g, lobes.b)), 0.0)) * amount;
  // Noise removal: a centre that differs from the mean of its cross is more likely noise than detail.
  let bL = rcasLuma(b); let dL = rcasLuma(d); let eL = rcasLuma(e); let fL = rcasLuma(f); let hL = rcasLuma(h);
  var nz = 0.25 * (bL + dL + fL + hL) - eL;
  let range = max(max(max(bL, dL), max(eL, fL)), hL) - min(min(min(bL, dL), min(eL, fL)), hL);
  nz = clamp(abs(nz) / max(range, 1e-4), 0.0, 1.0);
  // Noise floor (not in AMD's version): across a cross whose whole range is a few 8-bit levels there is no detail to
  // bring out, only grain, dither and block steps from compression; fade the sharpen out there so they are not
  // amplified: no sharpen below about 3 levels (0.011), full strength from about 10 levels (0.04).
  let floorGate = smoothstep(0.011, 0.04, range);
  lobe = lobe * (1.0 - 0.5 * nz) * floorGate;
  return clamp((lobe * (b + d + f + h) + e) / (4.0 * lobe + 1.0), vec3f(0.0), vec3f(1.0));
}
fn sharpen(p: vec2i) -> vec3f {
  let size = vec2i(textureDimensions(scaled));
  let c = px(p, size);
  if (params.strength <= 0.0) { return c; }
  if (params.rcas > 0.5) { return rcas(p, size); }
  let n = px(p + vec2i(0, -1), size); let s = px(p + vec2i(0, 1), size);
  let e = px(p + vec2i(1, 0), size); let w = px(p + vec2i(-1, 0), size);
  let lo = min(c, min(min(n, s), min(e, w)));
  let hi = max(c, max(max(n, s), max(e, w)));
  // Less sharpening where local contrast is already high, so strong edges and
  // subtitles do not grow halos while soft texture gains definition.
  let amount = sqrt(clamp(min(lo, 1.0 - hi) / max(hi, vec3f(1e-4)), vec3f(0.0), vec3f(1.0)));
  let k = -amount * (params.strength * 0.2);
  return clamp((c + (n + s + e + w) * k) / (1.0 + 4.0 * k), vec3f(0.0), vec3f(1.0));
}
fn grade(c: vec3f) -> vec3f {
  var x = c + params.brightness * 0.2;
  x = (x - 0.5) * (1.0 + params.contrast * 0.5) + 0.5;
  let l = dot(x, vec3f(0.2126, 0.7152, 0.0722));
  let chroma = clamp(max(x.r, max(x.g, x.b)) - min(x.r, min(x.g, x.b)), 0.0, 1.0);
  // Vibrance lifts muted colours more than already-saturated ones (skin stays natural).
  x = mix(vec3f(l), x, 1.0 + params.vibrance * (1.0 - chroma));
  return clamp(x, vec3f(0.0), vec3f(1.0));
}
fn shade(uv: vec2f, p: vec2i) -> vec3f {
  if (params.compare > 0.5 && uv.x < params.split) {
    return textureSampleLevel(original, linearSampler, uv, 0.0).rgb;
  }
  return grade(sharpen(p));
}
@fragment fn frag(v: VertexOutput) -> @location(0) vec4f {
  if (params.loupeZoom > 1.0) {
    let size = vec2f(textureDimensions(scaled));
    let centre = vec2f(params.loupeX, params.loupeY) * size;
    let radius = params.loupeRadius * size.y;
    let d = distance(v.pos.xy, centre);
    if (d < radius) {
      // Magnified with whole output pixels (nearest), so single-pixel detail and artefacts stay visible.
      let q = centre + (v.pos.xy - centre) / params.loupeZoom;
      // Both sides sample the centre of the same output pixel, so the original side is not smoothed either.
      var c = shade((floor(q) + 0.5) / size, vec2i(floor(q)));
      // A two-tone rim keeps the lens visible on both dark and bright pictures.
      if (d > radius - 2.0) { c = vec3f(1.0); } else if (d > radius - 4.0) { c = vec3f(0.0); }
      return vec4f(c, 1.0);
    }
  }
  return vec4f(shade(v.uv, vec2i(v.pos.xy)), 1.0);
}
