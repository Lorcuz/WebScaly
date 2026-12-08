// Frame generation, step 4: scene-cut statistics for one frame pair, in a single workgroup over the 1/8-scale
// forward field. A texel is "bad" when its motion-compensated cost stays high relative to its texture, its
// brightness jumps after compensation, or its vector disagrees with both the right and the lower neighbour
// (a different scene has no consistent motion, so the best matches scatter, while pans, fades and brightness
// changes keep a smooth field); the cut decision combines the share of bad texels with the distance
// between the two frames' 32-bin luma histograms. The thresholds come from src/core/frame-pacing.ts
// (CUT_THRESHOLDS) and the rule mirrors isSceneCut() there.
// It also finds the dominant motion: the most common vector of the field (a 2D histogram over ±16 texels).
// Synthesis takes it as the background's motion where content is uncovered or covered, since a moving
// object's own vectors differ from it (a still camera) and a tracked subject's do too (a pan).
struct Thresholds {
  costRatio: f32,
  costFloor: f32,
  lumaStep: f32,
  certain: f32,
  bad: f32,
  histogram: f32,
  // Working pixels per texel of the field.
  scale: f32,
  pad: f32,
}
struct Stats {
  cut: u32,
  bad: f32,
  histogram: f32,
  cost: f32,
  // Dominant motion, working pixels.
  motion: vec2f,
  pad: vec2f,
}
// Vector histogram: integer field texels −REACH … REACH on each axis.
const REACH = 16;
const SIDE = 33u;
@group(0) @binding(0) var field: texture_2d<f32>;
@group(0) @binding(1) var lumaA: texture_2d<f32>;
@group(0) @binding(2) var lumaB: texture_2d<f32>;
@group(0) @binding(3) var<uniform> limits: Thresholds;
@group(0) @binding(4) var<storage, read_write> stats: Stats;

var<workgroup> histA: array<atomic<u32>, 32>;
var<workgroup> histB: array<atomic<u32>, 32>;
var<workgroup> badCount: atomic<u32>;
var<workgroup> costs: array<f32, 256>;
var<workgroup> vectors: array<atomic<u32>, 1089>;
var<workgroup> dominant: atomic<u32>;

fn bin(v: f32) -> u32 {
  return min(u32(clamp(v, 0.0, 1.0) * 32.0), 31u);
}
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_index) li: u32) {
  if (li < 32u) {
    atomicStore(&histA[li], 0u);
    atomicStore(&histB[li], 0u);
  }
  if (li == 0u) {
    atomicStore(&badCount, 0u);
    atomicStore(&dominant, 0u);
  }
  for (var k = li; k < SIDE * SIDE; k += 256u) { atomicStore(&vectors[k], 0u); }
  workgroupBarrier();
  let size = textureDimensions(field);
  let n = size.x * size.y;
  let last = vec2i(size) - 1;
  var total = 0.0;
  for (var i = li; i < n; i += 256u) {
    let p = vec2i(i32(i % size.x), i32(i / size.x));
    let f = textureLoad(field, p, 0);
    let a = textureLoad(lumaA, p, 0).r;
    let matched = textureLoad(lumaB, clamp(p + vec2i(round(f.xy / limits.scale)), vec2i(0), last), 0).r;
    let v = f.xy / limits.scale;
    let right = textureLoad(field, min(p + vec2i(1, 0), last), 0).xy / limits.scale;
    let down = textureLoad(field, min(p + vec2i(0, 1), last), 0).xy / limits.scale;
    let scattered = min(length(v - right), length(v - down)) > 1.5;
    let bad = f.z > limits.costRatio * f.w + limits.costFloor || abs(a - matched) > limits.lumaStep || scattered;
    if (bad) { atomicAdd(&badCount, 1u); }
    atomicAdd(&histA[bin(a)], 1u);
    atomicAdd(&histB[bin(textureLoad(lumaB, p, 0).r)], 1u);
    total += f.z;
    let cell = vec2u(clamp(vec2i(round(v)), vec2i(-REACH), vec2i(REACH)) + REACH);
    atomicAdd(&vectors[cell.y * SIDE + cell.x], 1u);
  }
  costs[li] = total;
  workgroupBarrier();
  // The fullest cell: count in the high bits, cell index in the low 11.
  var mine = 0u;
  for (var k = li; k < SIDE * SIDE; k += 256u) { mine = max(mine, (atomicLoad(&vectors[k]) << 11u) | k); }
  atomicMax(&dominant, mine);
  workgroupBarrier();
  if (li == 0u) {
    let count = f32(max(n, 1u));
    var apart = 0.0;
    for (var k = 0u; k < 32u; k++) {
      apart += abs(f32(atomicLoad(&histA[k])) - f32(atomicLoad(&histB[k])));
    }
    apart = 0.5 * apart / count;
    var sum = 0.0;
    for (var k = 0u; k < 256u; k++) { sum += costs[k]; }
    let share = f32(atomicLoad(&badCount)) / count;
    let cut = share >= limits.certain || (share >= limits.bad && apart >= limits.histogram);
    let cell = atomicLoad(&dominant) & 2047u;
    let motion = vec2f(f32(i32(cell % SIDE) - REACH), f32(i32(cell / SIDE) - REACH)) * limits.scale;
    stats = Stats(select(0u, 1u, cut), share, apart, sum / count, motion, vec2f(0.0));
  }
}
