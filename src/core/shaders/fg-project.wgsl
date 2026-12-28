// Frame generation, step 5a: where moving content is at time t. Synthesis (step 5b) gathers its motion
// candidates from the field texels at each pixel, which only knows motion that starts or ends there: a small or
// thin object moving further than its own size crosses pixels that are background in both frames, and no field
// texel there carries its vector. This pass projects both final fields forward to time t (a texel of A at p
// with vector v is at p + t·v; a texel of B at q with backward vector w is at q + (1 − t)·w) and keeps, per
// field texel, the vector that lands there with the highest priority: the one furthest from the pair's dominant
// motion, i.e. foreground over background, the way depth orders projected motion in game frame interpolation.
// Only vectors that survive the round trip and differ from the dominant motion are projected: the background
// needs no projection (its own texels already propose its motion everywhere it is).
// Packing: priority (field texels from the dominant motion, 1–255) in the top 8 bits, then x and y of the
// vector in quarter pixels, 12 bits each, offset by 2048 (±512 working pixels). 0 means nothing landed.
override SCALE: f32 = 2.0;
struct Stats {
  cut: u32,
  bad: f32,
  histogram: f32,
  cost: f32,
  motion: vec2f,
  // How much of the picture is cel (fg-stats.wgsl; used by fg-median.wgsl).
  cel: f32,
  // The content hint's decision (fg-stats.wgsl): 0 undecided, 1 filmed, 2 drawn.
  content: f32,
}
struct Params {
  t: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
}
@group(0) @binding(0) var forward: texture_2d<f32>;
@group(0) @binding(1) var backward: texture_2d<f32>;
@group(0) @binding(2) var<storage, read> stats: Stats;
@group(0) @binding(3) var<uniform> params: Params;
@group(0) @binding(4) var<storage, read_write> landed: array<atomic<u32>>;
// Content that changes in place (fg-hold.wgsl, IN_PLACE: b) does not move: its vectors are a repeated glyph's alias, and
// projected they drew pieces of it beside it (stray ink around a counter's changing digits). [3] says the map is for
// this pair.
@group(0) @binding(5) var continuity: texture_2d<f32>;
@group(0) @binding(6) var<storage, read> pairFlags: array<u32, 4>;

fn land(at: vec2f, v: vec2f, size: vec2u) {
  let q = vec2i(floor((at + 0.5) / SCALE));
  if (any(q < vec2i(0)) || any(q >= vec2i(size))) { return; }
  let priority = u32(clamp(length(v - stats.motion) / SCALE, 1.0, 255.0));
  let x = u32(clamp(round(v.x * 4.0) + 2048.0, 0.0, 4095.0));
  let y = u32(clamp(round(v.y * 4.0) + 2048.0, 0.0, 4095.0));
  atomicMax(&landed[u32(q.y) * size.x + u32(q.x)], (priority << 24u) | (x << 12u) | y);
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(forward);
  if (any(id.xy >= size) || stats.cut != 0u) { return; }
  let p = vec2i(id.xy);
  if (pairFlags[3] != 0u && textureLoad(continuity, p, 0).b >= 0.5) { return; }
  let centre = (vec2f(p) + 0.5) * SCALE - 0.5;
  let t = params.t;
  let f = textureLoad(forward, p, 0);
  if (f.z < SCALE && length(f.xy - stats.motion) > SCALE) { land(centre + t * f.xy, f.xy, size); }
  let b = textureLoad(backward, p, 0);
  if (b.z < SCALE && length(b.xy + stats.motion) > SCALE) { land(centre + (1.0 - t) * b.xy, -b.xy, size); }
}
