// Resamples the enhanced picture to the display size.
// mode 0: bilinear (Fast), 1: Catmull-Rom bicubic (Balanced),
// 2: Lanczos-2 with partial anti-ringing (Quality),
// 3: edge-adaptive upscaling (Spatial Detail): AMD FidelityFX Super Resolution 1.0 "EASU", ported to WGSL.
//    Copyright (c) 2021 Advanced Micro Devices, Inc. FidelityFX FSR (GPUOpen-Effects/FidelityFX-FSR) is
//    distributed under the MIT License; see THIRD_PARTY_NOTICES.md. Its sharpening half (RCAS) is in present.wgsl.
// reduce (display smaller than the enhanced picture): 0 four-tap box, 1 Lanczos-2, 2 Catmull-Rom, 3 Mitchell-Netravali;
// 1–3 are widened by the reduction ratio (a proper low-pass for the smaller grid) and anti-ringed.
struct Params { mode: u32, reduce: u32, pad1: u32, pad2: u32 }
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var output: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var linearSampler: sampler;
@group(0) @binding(3) var<uniform> params: Params;
fn load(p: vec2i, size: vec2i) -> vec3f {
  return textureLoad(image, clamp(p, vec2i(0), size - 1), 0).rgb;
}
fn catmull(x: f32) -> f32 {
  let a = abs(x);
  if (a < 1.0) { return (1.5 * a - 2.5) * a * a + 1.0; }
  if (a < 2.0) { return ((-0.5 * a + 2.5) * a - 4.0) * a + 2.0; }
  return 0.0;
}
fn lanczos2(x: f32) -> f32 {
  let a = abs(x);
  if (a < 1e-5) { return 1.0; }
  if (a >= 2.0) { return 0.0; }
  let px = 3.14159265 * a;
  return 2.0 * sin(px) * sin(px * 0.5) / (px * px);
}
fn weight(x: f32) -> f32 {
  if (params.mode == 2u) { return lanczos2(x); }
  return catmull(x);
}
fn mitchell(x: f32) -> f32 {
  // B = C = 1/3.
  let a = abs(x);
  if (a < 1.0) { return (7.0 * a * a * a - 12.0 * a * a + 16.0 / 3.0) / 6.0; }
  if (a < 2.0) { return (-7.0 / 3.0 * a * a * a + 12.0 * a * a - 20.0 * a + 32.0 / 3.0) / 6.0; }
  return 0.0;
}
fn reduceWeight(x: f32) -> f32 {
  if (params.reduce == 1u) { return lanczos2(x); }
  if (params.reduce == 2u) { return catmull(x); }
  return mitchell(x);
}
const REDUCE_ANTIRING = 0.65;
// Reduction with a kernel widened by 1 / ratio (each output pixel integrates its whole footprint). Ringing is pulled
// back towards the range of the input texels under the kernel's main lobe (closer than one output pixel).
fn reduce(uv: vec2f, size: vec2i, insize: vec2i) -> vec3f {
  let ratio = min(vec2f(size) / vec2f(insize), vec2f(1.0));
  let scale = max(ratio, vec2f(0.25));
  let pos = uv * vec2f(insize) - 0.5;
  let reach = 2.0 / scale;
  var sum = vec3f(0.0);
  var total = 0.0;
  var lo = vec3f(1.0);
  var hi = vec3f(0.0);
  if (all(scale >= vec2f(0.75))) {
    // Down to three quarters (1440 → 1080) every tap lies within floor(pos) − 2 … + 3: a fixed 6 × 6 loop the
    // compiler unrolls. Taps beyond the kernel's reach get a weight of 0.
    let base = vec2i(floor(pos)) - 2;
    for (var j = 0; j < 6; j++) {
      let dy = (f32(base.y + j) - pos.y) * scale.y;
      let wy = reduceWeight(dy);
      for (var i = 0; i < 6; i++) {
        let dx = (f32(base.x + i) - pos.x) * scale.x;
        let w = reduceWeight(dx) * wy;
        let s = load(base + vec2i(i, j), insize);
        sum += s * w;
        total += w;
        if (abs(dx) < 1.0 && abs(dy) < 1.0) { lo = min(lo, s); hi = max(hi, s); }
      }
    }
  } else {
    let lo0 = vec2i(ceil(pos - reach));
    let hi0 = vec2i(floor(pos + reach));
    for (var y = lo0.y; y <= hi0.y; y++) {
      let dy = (f32(y) - pos.y) * scale.y;
      let wy = reduceWeight(dy);
      for (var x = lo0.x; x <= hi0.x; x++) {
        let dx = (f32(x) - pos.x) * scale.x;
        let w = reduceWeight(dx) * wy;
        let s = load(vec2i(x, y), insize);
        sum += s * w;
        total += w;
        if (abs(dx) < 1.0 && abs(dy) < 1.0) { lo = min(lo, s); hi = max(hi, s); }
      }
    }
  }
  let c = sum / total;
  return mix(c, clamp(c, lo, hi), REDUCE_ANTIRING);
}
fn linear(uv: vec2f) -> vec3f {
  return textureSampleLevel(image, linearSampler, uv, 0.0).rgb;
}
// ---- EASU: 12 taps around the output position, reshaped along the local edge direction ----
//    b c
//  e f g h
//  i j k l
//    n o
// Edge detection uses a cheap luma (b * 0.5 + r * 0.5 + g); the colour is then reconstructed from the same taps
// with a rotated, stretched Lanczos-2 lobe. The result is clamped to the four nearest texels (f g j k), so the
// upscale itself never rings; RCAS in present.wgsl adds the (limited) sharpening afterwards.
fn easuLuma(c: vec3f) -> f32 { return c.b * 0.5 + (c.r * 0.5 + c.g); }
// Direction and edge-strength contribution of one of the four bilinear neighbours, weighted by w.
fn easuSet(w: f32, lA: f32, lB: f32, lC: f32, lD: f32, lE: f32) -> vec3f {
  let dirX = lD - lB;
  var lenX = clamp(abs(dirX) / max(max(abs(lD - lC), abs(lC - lB)), 1e-9), 0.0, 1.0);
  lenX = lenX * lenX;
  let dirY = lE - lA;
  var lenY = clamp(abs(dirY) / max(max(abs(lE - lC), abs(lC - lA)), 1e-9), 0.0, 1.0);
  lenY = lenY * lenY;
  return vec3f(dirX * w, dirY * w, (lenX + lenY) * w);
}
fn easuTap(off: vec2f, dir: vec2f, len: vec2f, lob: f32, clp: f32, c: vec3f) -> vec4f {
  // Rotate the offset into the edge frame, stretch it, and take the squared distance (clamped to the window).
  var v = vec2f(off.x * dir.x + off.y * dir.y, off.x * -dir.y + off.y * dir.x);
  v = v * len;
  let d2 = min(v.x * v.x + v.y * v.y, clp);
  // Polynomial approximation of Lanczos-2 whose negative lobe moves with 'lob' (no sin, no sqrt).
  var wB = 0.4 * d2 - 1.0;
  var wA = lob * d2 - 1.0;
  wB = wB * wB;
  wA = wA * wA;
  wB = 1.5625 * wB - 0.5625;
  let w = wB * wA;
  return vec4f(c * w, w);
}
fn easu(pos: vec2f, insize: vec2i) -> vec3f {
  let fp = floor(pos);
  let pp = pos - fp;
  let o = vec2i(fp);
  let b = load(o + vec2i(0, -1), insize);
  let c = load(o + vec2i(1, -1), insize);
  let e = load(o + vec2i(-1, 0), insize);
  let f = load(o, insize);
  let g = load(o + vec2i(1, 0), insize);
  let h = load(o + vec2i(2, 0), insize);
  let i = load(o + vec2i(-1, 1), insize);
  let j = load(o + vec2i(0, 1), insize);
  let k = load(o + vec2i(1, 1), insize);
  let l = load(o + vec2i(2, 1), insize);
  let n = load(o + vec2i(0, 2), insize);
  let q = load(o + vec2i(1, 2), insize);
  let bL = easuLuma(b); let cL = easuLuma(c); let eL = easuLuma(e); let fL = easuLuma(f);
  let gL = easuLuma(g); let hL = easuLuma(h); let iL = easuLuma(i); let jL = easuLuma(j);
  let kL = easuLuma(k); let lL = easuLuma(l); let nL = easuLuma(n); let qL = easuLuma(q);
  var acc = easuSet((1.0 - pp.x) * (1.0 - pp.y), bL, eL, fL, gL, jL);
  acc += easuSet(pp.x * (1.0 - pp.y), cL, fL, gL, hL, kL);
  acc += easuSet((1.0 - pp.x) * pp.y, fL, iL, jL, kL, nL);
  acc += easuSet(pp.x * pp.y, gL, jL, kL, lL, qL);
  var dir = acc.xy;
  var len = acc.z;
  let dirSq = dot(dir, dir);
  var rsq = inverseSqrt(max(dirSq, 1e-12));
  if (dirSq < 1.0 / 32768.0) { rsq = 1.0; dir.x = 1.0; }
  dir = dir * rsq;
  len = len * 0.5;
  len = len * len;
  // Stretch the kernel: 1 along an axis, sqrt(2) on a diagonal; narrower across the edge, wider along it.
  let stretch = dot(dir, dir) / max(abs(dir.x), abs(dir.y));
  let len2 = vec2f(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  // The window grows from +-sqrt(2) on flat areas to just beyond 2 on edges.
  let lob = 0.5 + ((0.25 - 0.04) - 0.5) * len;
  let clp = 1.0 / lob;
  let lo = min(min(f, g), min(j, k));
  let hi = max(max(f, g), max(j, k));
  var sum = easuTap(vec2f(0.0, -1.0) - pp, dir, len2, lob, clp, b);
  sum += easuTap(vec2f(1.0, -1.0) - pp, dir, len2, lob, clp, c);
  sum += easuTap(vec2f(-1.0, 1.0) - pp, dir, len2, lob, clp, i);
  sum += easuTap(vec2f(0.0, 1.0) - pp, dir, len2, lob, clp, j);
  sum += easuTap(vec2f(0.0, 0.0) - pp, dir, len2, lob, clp, f);
  sum += easuTap(vec2f(-1.0, 0.0) - pp, dir, len2, lob, clp, e);
  sum += easuTap(vec2f(1.0, 1.0) - pp, dir, len2, lob, clp, k);
  sum += easuTap(vec2f(2.0, 1.0) - pp, dir, len2, lob, clp, l);
  sum += easuTap(vec2f(2.0, 0.0) - pp, dir, len2, lob, clp, h);
  sum += easuTap(vec2f(1.0, 0.0) - pp, dir, len2, lob, clp, g);
  sum += easuTap(vec2f(1.0, 2.0) - pp, dir, len2, lob, clp, q);
  sum += easuTap(vec2f(0.0, 2.0) - pp, dir, len2, lob, clp, n);
  return min(hi, max(lo, sum.rgb / sum.w));
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let size = textureDimensions(output);
  if (any(gid.xy >= size)) { return; }
  let insize = vec2i(textureDimensions(image));
  let uv = (vec2f(gid.xy) + 0.5) / vec2f(size);
  var c: vec3f;
  if (any(vec2i(size) < insize) && params.reduce != 0u) {
    c = reduce(uv, vec2i(size), insize);
  } else if (any(vec2i(size) < insize)) {
    // Reduction (for example a 2x neural result on a smaller player): a
    // four-tap box keeps the learned detail without aliasing.
    let o = 0.25 / vec2f(size);
    c = (linear(uv + vec2f(-o.x, -o.y)) + linear(uv + vec2f(o.x, -o.y)) +
      linear(uv + vec2f(-o.x, o.y)) + linear(uv + vec2f(o.x, o.y))) * 0.25;
  } else if (params.mode == 0u) {
    c = linear(uv);
  } else if (params.mode == 3u) {
    c = easu(uv * vec2f(insize) - 0.5, insize);
  } else {
    let pos = uv * vec2f(insize) - 0.5;
    let base = vec2i(floor(pos));
    let f = pos - floor(pos);
    var sum = vec3f(0.0);
    var total = 0.0;
    var lo = vec3f(1.0);
    var hi = vec3f(0.0);
    for (var j = -1; j <= 2; j++) {
      let wy = weight(f32(j) - f.y);
      for (var i = -1; i <= 2; i++) {
        let w = weight(f32(i) - f.x) * wy;
        let s = load(base + vec2i(i, j), insize);
        sum += s * w;
        total += w;
        if (i >= 0 && i <= 1 && j >= 0 && j <= 1) { lo = min(lo, s); hi = max(hi, s); }
      }
    }
    c = sum / total;
    // Lanczos rings around hard edges; pull most of the overshoot back inside
    // the four nearest source pixels while keeping some of its crispness.
    if (params.mode == 2u) { c = mix(c, clamp(c, lo, hi), 0.65); }
  }
  textureStore(output, vec2i(gid.xy), vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), 1.0));
}
