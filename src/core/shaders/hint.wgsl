// Box-filtered thumbnail of the working frame for the content-type estimate (src/core/content-hint.ts).
// rgb: the thumbnail's colour. a: how much of the block under the texel is line art, measured on the working frame
// itself (at 96 × 54 every line is gone): the share of its pixels that lie on a dark line at most 3 px wide between
// flat areas, times LINE_SCALE (so 1 = a tenth of the block or more). A pixel is on one when it is at least INK darker
// than both pixels 2 px away along one axis, those two match (they differ by less than half the line's depth), and each
// is flat towards the outside (within FLANK of the pixel 3 px away). Drawn outlines separate flat fills. Filmed video
// has dark lines too (grooves, cables, hair, subtitles' letters), but on texture, grain or a gradient: in a screen
// recording of a filmed movie (1487×619, 2026-12-11) 0.001% of the pixels at the median and 0.044% at most passed
// (without the flatness test up to 0.18%).
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var output: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var linearSampler: sampler;

const INK = 0.08;
const FLANK = 0.03;
const LINE_SCALE = 10.0;

fn luma(p: vec2i, last: vec2i) -> f32 {
  return dot(clamp(textureLoad(image, clamp(p, vec2i(0), last), 0).rgb, vec3f(0.0), vec3f(1.0)), vec3f(0.2126, 0.7152, 0.0722));
}
fn across(p: vec2i, d: vec2i, c: f32, last: vec2i) -> bool {
  let a = luma(p - 2 * d, last);
  let b = luma(p + 2 * d, last);
  let side = min(a, b);
  return c < side - INK && abs(a - b) < 0.5 * (side - c) && abs(luma(p - 3 * d, last) - a) < FLANK &&
    abs(luma(p + 3 * d, last) - b) < FLANK;
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let size = textureDimensions(output);
  if (any(gid.xy >= size)) { return; }
  let texel = 1.0 / vec2f(size);
  let uv = (vec2f(gid.xy) + 0.5) * texel;
  let o = texel * 0.25;
  let c = (textureSampleLevel(image, linearSampler, uv + vec2f(-o.x, -o.y), 0.0) +
    textureSampleLevel(image, linearSampler, uv + vec2f(o.x, -o.y), 0.0) +
    textureSampleLevel(image, linearSampler, uv + vec2f(-o.x, o.y), 0.0) +
    textureSampleLevel(image, linearSampler, uv + vec2f(o.x, o.y), 0.0)) * 0.25;
  let full = vec2i(textureDimensions(image));
  let last = full - 1;
  let lo = vec2i(gid.xy) * full / vec2i(size);
  let to = max(lo + 1, (vec2i(gid.xy) + 1) * full / vec2i(size));
  var lines = 0u;
  for (var y = lo.y; y < to.y; y++) {
    for (var x = lo.x; x < to.x; x++) {
      let p = vec2i(x, y);
      let l = luma(p, last);
      if (across(p, vec2i(1, 0), l, last) || across(p, vec2i(0, 1), l, last)) { lines++; }
    }
  }
  let area = f32((to.x - lo.x) * (to.y - lo.y));
  textureStore(output, vec2i(gid.xy), vec4f(c.rgb, min(1.0, f32(lines) / area * LINE_SCALE)));
}
