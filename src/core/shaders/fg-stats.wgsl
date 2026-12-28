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
// And how much of the picture is cel: the share of A's quarter-size pyramid texels (every other one on each axis)
// that are flat, structure below min(CEL_FLAT, CEL_RELATIVE × the picture's mean structure). Cel animation and line
// art are flat fills between sharp lines; texture is structure everywhere. Relative to the picture's own contrast, a
// dark scene's texture does not count as flat (with CEL_FLAT alone, texture at a quarter of its brightness read 79%
// flat); black texels with no structure (letterbox bars) count neither way. Measured in the lab: cel animation, line
// art and compressed anime 79–87%, with film grain of σ 4/255 79–80% and σ 8/255 66% (at a quarter, grain averages
// out; at half size σ 4 already halved the share); textured scenes 20–31% at any brightness (37% dark and
// letterboxed), a smooth sky gradient 32%. The finest level's regularization (fg-median.wgsl) is as strong as the
// picture is cel: it settles what block matching cannot tell in flat fills and along lines, while textured video,
// which block matching measures well, keeps its fields.
// LIVE: the flat share alone does not tell film from cel. A screen recording of a filmed movie (1920×800, working
// size 1487×619, 2026-12-11) measured 0.43–0.80 on every shot (defocused backgrounds, haze, sand and sky, dark
// interiors), as high as drawn animation; every pair of its fast shots then went to the cel-only tear repair and was
// shown as A (judder), and its finest fields were regularized as if drawn. The content hint (content-hint.ts) looks
// for line art over many seconds; once it has decided the stream is filmed (and never saw line art in it), the CPU
// sets `live`, and the cel share is reported as 0: no held drawings, no whole-frame repair, no finest regularization;
// every frame is shown as made. Against the film's own decoded frames (a frame made at ½ between frames n and n + 2,
// compared with n + 1, five pairs of its fast shots), frames shown as made were 5–7 times closer than A (mean luma
// error 1.3–10.8 against 8.0–15.6 levels); a cross-fade where tiles tore was tried and was further off (+0.3 levels, twice
// the pixels more than 40 levels off) and blocky. Until the hint decides nothing changes.
// DRAWN: the other way round, once the hint has seen line art in most of its samples ("animation"), the CPU sets
// `content` to 2 and the statistics say so (Stats.content): the tear check (fg-repair.wgsl)
// then also applies to drawn pictures with detailed painted backgrounds, whose flat share falls below
// its usual cel threshold (see CEL_DRAWN there). The cel share itself is reported unchanged.
struct Thresholds {
  costRatio: f32,
  costFloor: f32,
  lumaStep: f32,
  certain: f32,
  bad: f32,
  histogram: f32,
  // Working pixels per texel of the field.
  scale: f32,
  // What the content hint (content-hint.ts) has recognised, FrameGenerator.setContent: 0 not yet, 1 filmed video (see
  // LIVE), 2 drawn animation (see DRAWN).
  content: f32,
}
struct Stats {
  cut: u32,
  bad: f32,
  histogram: f32,
  cost: f32,
  // Dominant motion, working pixels.
  motion: vec2f,
  // Share of flat texels among the non-empty ones (see CEL_RELATIVE); 0 in filmed video (see LIVE).
  cel: f32,
  // The content hint's decision as in Thresholds.content: 0 undecided, 1 filmed, 2 drawn.
  content: f32,
}
// A second histogram cut: histograms at least APART apart with only APART_BAD × limits.bad texels bad. Two shots whose
// flat areas the motion search matches (flat red hair to grey metal: 0.13 bad texels, histograms 0.70 apart) slip past
// the rule with limits.bad; without any bad share, a brightness step would be a cut. Mirrored by isSceneCut() in
// src/core/frame-pacing.ts.
const APART = 0.45;
const APART_BAD = 0.4;
const CEL_FLAT = 0.006;
const CEL_RELATIVE = 0.5;
// Texels this dark with this little structure are left out (letterbox bars, black frames).
const EMPTY_LUMA = 0.03;
const EMPTY_STRUCTURE = 0.0005;
// Fixed-point scale for the workgroup's sum of structure.
const FIXED = 65536.0;
// Vector histogram: integer field texels −REACH … REACH on each axis.
const REACH = 16;
const SIDE = 33u;
@group(0) @binding(0) var field: texture_2d<f32>;
@group(0) @binding(1) var lumaA: texture_2d<f32>;
@group(0) @binding(2) var lumaB: texture_2d<f32>;
@group(0) @binding(3) var<uniform> limits: Thresholds;
@group(0) @binding(4) var<storage, read_write> stats: Stats;
// A's quarter-size pyramid level (g = structure).
@group(0) @binding(5) var fine: texture_2d<f32>;

var<workgroup> histA: array<atomic<u32>, 32>;
var<workgroup> histB: array<atomic<u32>, 32>;
var<workgroup> badCount: atomic<u32>;
var<workgroup> costs: array<f32, 256>;
var<workgroup> vectors: array<atomic<u32>, 1089>;
var<workgroup> dominant: atomic<u32>;
var<workgroup> flatCount: atomic<u32>;
var<workgroup> structureSum: atomic<u32>;
var<workgroup> structureCount: atomic<u32>;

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
    atomicStore(&flatCount, 0u);
    atomicStore(&structureSum, 0u);
    atomicStore(&structureCount, 0u);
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
  // The picture's mean structure over its non-empty texels, then how many of them are flat.
  let fineSize = (textureDimensions(fine) + 1u) / 2u;
  let samples = fineSize.x * fineSize.y;
  var structure = 0.0;
  var counted = 0u;
  for (var i = li; i < samples; i += 256u) {
    let f = textureLoad(fine, vec2i(i32(i % fineSize.x), i32(i / fineSize.x)) * 2, 0);
    if (f.r < EMPTY_LUMA && abs(f.g) < EMPTY_STRUCTURE) { continue; }
    structure += abs(f.g);
    counted++;
  }
  atomicAdd(&structureSum, u32(round(structure * FIXED)));
  atomicAdd(&structureCount, counted);
  workgroupBarrier();
  let pictureCount = atomicLoad(&structureCount);
  let flatBelow = min(CEL_FLAT, CEL_RELATIVE * f32(atomicLoad(&structureSum)) / FIXED / f32(max(pictureCount, 1u)));
  var flat = 0u;
  for (var i = li; i < samples; i += 256u) {
    let f = textureLoad(fine, vec2i(i32(i % fineSize.x), i32(i / fineSize.x)) * 2, 0);
    if (f.r < EMPTY_LUMA && abs(f.g) < EMPTY_STRUCTURE) { continue; }
    if (abs(f.g) < flatBelow) { flat++; }
  }
  atomicAdd(&flatCount, flat);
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
    let cut = share >= limits.certain || (share >= limits.bad && apart >= limits.histogram) || (share >= APART_BAD * limits.bad && apart >= APART);
    let cell = atomicLoad(&dominant) & 2047u;
    let motion = vec2f(f32(i32(cell % SIDE) - REACH), f32(i32(cell / SIDE) - REACH)) * limits.scale;
    let content = round(limits.content);
    let cel = select(f32(atomicLoad(&flatCount)) / f32(max(pictureCount, 1u)), 0.0, content == 1.0);
    stats = Stats(select(0u, 1u, cut), share, apart, sum / count, motion, cel, content);
  }
}
