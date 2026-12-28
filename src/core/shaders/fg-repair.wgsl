// Frame generation, step 5c: a pair whose generated frame tears is not shown; A is, as for a scene cut.
//
// Drawn animation changes shape from one drawing to the next (a hand closes, an arm sweeps through a stroke). Where
// it does after a hold, fg-hold.wgsl already shows the pair as A; where it does on every frame (animation on ones)
// there was no hold. Motion fields cannot follow a change of shape, every texel finding some plausible match of its
// own, so synthesis builds the frame from pieces of both drawings, cut along edges that neither frame has. This pass
// finds such cuts in the frame just made, per 8 × 8 tile, and if there are enough of them shows A instead (what the
// video shows until B is due):
//   edges:  per decoded frame, how strong its strongest luma step is around each pixel (the largest central
//           difference over the 3 × 3 pixels around it, so an edge a pixel off still counts), and its luma.
//   detect: per tile (one workgroup), the generated pixels whose own luma step exceeds by TEAR what both frames
//           have where the readings took them from (A at x − t·v, B at x + (1 − t)·v, v the readings' mean vector,
//           written by synthesis, of the pixel or of one of its four neighbours: at the edge of a moving object the
//           pixel on the background side has the background's vector, its neighbour the object's): seams between
//           pieces from different places. A tile with SEAMS seams is torn; torn tiles are counted.
//           Faint tears are counted apart, relative to the contrast already there: a step that exceeds the sources'
//           by more than FAINT and by more than the sources' own step (more than twice as strong), on a pixel
//           whose luma is at least NOVEL from what both frames have at those places (a value neither frame has: ink
//           crumbs in a dark or hazy area, too weak for TEAR or too few for FEW). A tile with CRUMB_SEAMS of them
//           is crumbed.
//   decide: one invocation, after detect: whether the pair is shown as A, when it already is (an earlier frame tore),
//           when it is a held drawing that changes (fg-hold.wgsl) and at least FEW_HELD tiles tore, or, in cel
//           pictures, at least FEW tiles tore or FEW_CRUMB are crumbed (FEW_BROKEN of either where the pair's motion
//           breaks with the pair before's, fg-hold.wgsl: a drawing redrawn on every frame); or, in filmed video, at
//           least WRECKED of all tiles tore (a frame that came apart, a missed cut). Writes the repair's workgroups.
//   repair: A over the whole frame, dispatched by decide's count (none when the frame is shown as made).
// A pair is decided once, by the first frame made from it, which is the one at ½ (FrameGenerator.synth makes that frame
// first at 3× and 4×): every frame made from it is then made or A as that frame was, never made frames and A mixed
// (repaired[0]: 0 undecided, 1 shown as A, 2 made). Until 2026-12-16 every later frame could still turn the pair to A:
// in filmed video Fast 3× made the frame at ⅓ and showed A at ⅔ (the 24p test pattern, gpu-kodi.ts), stepping back.
// Measured 2026-12-10 at t = ¼, ½, ¾, every mode, frames made by themselves: drawings of a film changing on ones (an
// arm sweeping, hands; working size 1487×619, shown at 1920×800) 40–168 torn tiles; the lab's replica of the hands on
// ones 12–18 (motion broken: 0.87–0.91 of the sure texels); frames of the film that interpolate cleanly (a slow pan
// over a pool, water) 0–2; the lab's rigid cel shapes moving 36–48 px a frame at most 17, at 1280×720 16, with motion
// broken at most 0.41; its line art and compressed anime 0. Where the torn tiles lie does not tell them apart: the
// rigid cel shapes tore in groups of up to 8 adjacent tiles, the replica's hands and a swimmer's arm in groups of 3–5.
// Textured video is left alone: at the edges of a textured object moving over texture the frames have no edge where the
// object's border is, so correct frames would count seams there (fg-stats.wgsl measures how much of the picture is
// cel). Filmed video only falls back when its frame came apart across a large share of the picture (WRECKED).
struct Stats {
  cut: u32,
  bad: f32,
  histogram: f32,
  cost: f32,
  motion: vec2f,
  // How much of the picture is cel (fg-stats.wgsl).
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
// edges
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var steps: texture_storage_2d<rgba8unorm, write>;
// detect and repair
@group(0) @binding(2) var generated: texture_2d<f32>;
@group(0) @binding(3) var readings: texture_2d<f32>;
@group(0) @binding(4) var stepsA: texture_2d<f32>;
@group(0) @binding(5) var stepsB: texture_2d<f32>;
@group(0) @binding(6) var linearSampler: sampler;
@group(0) @binding(7) var<uniform> params: Params;
// Tiles of the frame being made: [0] torn, [1] crumbed.
@group(0) @binding(8) var<storage, read_write> torn: array<atomic<u32>, 2>;
@group(0) @binding(9) var imageA: texture_2d<f32>;
@group(0) @binding(10) var<storage, read> stats: Stats;
@group(0) @binding(11) var output: texture_storage_2d<rgba16float, write>;
// Whether a frame of this pair was already shown as A (cleared when the pair is analysed): at 3× and 4× the pair's
// later frames are A too, so the picture does not step back and forth.
// [1]: the pair's motion breaks with the pair before's (fg-hold.wgsl): a drawing redrawn on every frame, where fewer
// torn tiles (FEW_BROKEN) show the tear. [2]: a drawing that changes after a hold (fg-hold.wgsl), shown as A when its
// frame at ½ has a torn tile (FEW_HELD); read once, at the decision (the frame at ½ is made first), then cleared.
@group(0) @binding(13) var<storage, read_write> repaired: array<atomic<u32>, 4>;
// The repair's workgroups, written by decide for an indirect dispatch: the whole frame, or none.
@group(0) @binding(14) var<storage, read_write> repairSize: array<u32, 3>;

// A generated pixel's luma step beyond what its sources have (luma units).
const TEAR = 0.04;
// Seams in a tile that make it torn (of 64 pixels).
const SEAMS = 4u;
// Faint tears (see the header): the step beyond the sources', the pixel's distance from both frames' luma (luma
// units), the seams that make a tile crumbed and the crumbed tiles that make a frame torn.
const FAINT = 0.02;
const NOVEL = 0.02;
const CRUMB_SEAMS = 6u;
const FEW_CRUMB = 16.0;
// Torn tiles that make a frame torn, and torn or crumbed tiles in a pair whose motion breaks with the pair before's.
// Measured 2026-12-28 on an anime episode's decoded frames (1280×720): a dark light-to-dark drawing change left ink
// crumbs on screen with 111 crumbed but only 14 torn tiles. FEW stays at 32: at 48 a frame with a broken subtitle
// (34 torn) was shown as made. FEW_BROKEN stays low: the lab's hands on ones over a dark ground tear in only 12–17
// tiles, none crumbed, though a clean camera shake of a held drawing reaches 16–78.
const FEW = 32.0;
const FEW_BROKEN = 8.0;
// Torn tiles that confirm a held drawing's change as a new picture (fg-hold.wgsl): any. Only a frame made without a
// single torn tile is shown as made (in a 2026-12-11 recording of a drawn film and a donghua, 7 of 27 held pairs: a
// mouth opening, a face lowering, splashes and caustics on twos). A small change can tear in one to three tiles (the
// lab's fingers bending a little after a hold: 1–3 torn tiles, outlines broken into 16 pieces), so nothing above 0.
const FEW_HELD = 1.0;
// Cel pictures only (fg-stats.wgsl): from this share of flat texels…
const CEL = 0.45;
// …or from this one once the content hint has recognised the stream as drawn (fg-stats.wgsl, Stats.content 2). Drawn
// films and donghua paint detailed backgrounds (cracked ground, stone, foliage) under drawn characters: a screen
// recording of one (1920×1080, working size 1280×720, 2026-12-11) measured a flat share of 0.43–0.47 on a character
// leaping at the camera over cracked ground, whose frames made by motion tore into collages of both drawings (39–790
// torn tiles, replayed from pairs rebuilt off the recording's upscaled frames, some spanning two decoded frames) and
// were shown as made, because 0.45 is what keeps filmed and textured video out. Once the hint has seen
// line art in most of its samples, that is no longer the question; texture-dominated pictures (the lab's textured
// scenes 0.20–0.31) still stay out.
const CEL_DRAWN = 0.3;
// Filmed video (the content hint's decision, Stats.content 1), whatever its flat share: the pair is shown as A only when
// its frame at ½ tore in at least this share of all tiles (a last resort; the repair above stays off for it). Filmed
// motion is mostly made well, and a frame that is right in most places but has crumbs beside a blurred foreground is
// better made than repeated (a repeat stands the picture still for a frame: judder), so the bar sits well above what
// such frames reach. A screen recording of a filmed movie (FSRCNNX Quality, 2× Quality, 2026-12-12;
// working size 1487×619, 14 508 tiles), replayed on 63 pairs of its decoded frames: easy shots tore 0–0.09% of their
// tiles, moderate motion 0.06–1.64%, fast hand-held action that was made well (crumbs at most, beside blurred
// foregrounds) up to 2.43%; frames that came apart, where A looked better (a whip pan of pure motion blur, an arm swung
// through the frame, a face torn while turning), 2.78–6.29%: 5 of the 63 pairs, single pairs or a whip pan's run.
// Of its 34 cuts, the cut check missed three when the stream played (a collage of two shots reached the screen; on the
// replayed frames it found all 34, its margins being thin: 0.30 bad texels against 0.25); with the check disabled,
// every one of the 34 tore in 4.85–15.96% of its tiles.
const WRECKED = 0.025;
// Filmed video only: the strips along the picture's edges where the camera's motion brings content in or takes it out
// (as wide as the pair's dominant motion plus this many working pixels) are not counted. Only one frame shows them, so a
// frame made right has seams there: a lab pan of 120 px a frame at 640 × 360, made within 0.003 of the exact picture,
// tore in more than WRECKED of its tiles along them.
const BORDER = 8.0;

fn luma(c: vec4f) -> f32 { return dot(c.rgb, vec3f(0.2126, 0.7152, 0.0722)); }

var<workgroup> tile: array<f32, 144>;
var<workgroup> seams: atomic<u32>;
var<workgroup> crumbSeams: atomic<u32>;
// detect: the frame's luma and the readings over the tile with a one-pixel border (10 × 10).
var<workgroup> lumas: array<f32, 100>;
var<workgroup> vectors: array<vec4f, 100>;

// Per decoded frame: the largest central luma difference over the 3 × 3 pixels around each pixel. The 8 × 8
// workgroup loads its tile with a two-pixel border (12 × 12) once.
@compute @workgroup_size(8, 8)
fn edges(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) li: u32) {
  let size = vec2i(textureDimensions(image));
  let origin = vec2i(wg.xy) * 8 - 2;
  for (var k = li; k < 144u; k += 64u) {
    let q = clamp(origin + vec2i(i32(k % 12u), i32(k / 12u)), vec2i(0), size - 1);
    tile[k] = luma(textureLoad(image, q, 0));
  }
  workgroupBarrier();
  let local = vec2i(i32(li % 8u), i32(li / 8u)) + 2;
  let p = vec2i(wg.xy) * 8 + local - 2;
  if (any(p >= size)) { return; }
  var strongest = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let c = local + vec2i(i, j);
      let k = c.y * 12 + c.x;
      let dx = abs(tile[k + 1] - tile[k - 1]);
      let dy = abs(tile[k + 12] - tile[k - 12]);
      strongest = max(strongest, 0.5 * max(dx, dy));
    }
  }
  textureStore(steps, p, vec4f(strongest, tile[local.y * 12 + local.x], 0.0, 1.0));
}

// Per generated frame, one workgroup per 8 × 8 tile: counts the tile as torn and as crumbed (see the header).
@compute @workgroup_size(8, 8)
fn detect(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) li: u32) {
  if (li == 0u) {
    atomicStore(&seams, 0u);
    atomicStore(&crumbSeams, 0u);
  }
  let size = vec2i(textureDimensions(generated));
  let last = size - 1;
  let origin = vec2i(wg.xy) * 8 - 1;
  for (var k = li; k < 100u; k += 64u) {
    let q = clamp(origin + vec2i(i32(k % 10u), i32(k / 10u)), vec2i(0), last);
    lumas[k] = luma(textureLoad(generated, q, 0));
    vectors[k] = textureLoad(readings, q, 0);
  }
  workgroupBarrier();
  let local = vec2i(i32(li % 8u), i32(li / 8u)) + 1;
  let p = origin + local;
  let k = local.y * 10 + local.x;
  // Only synthesized pixels (w: not held, cut or still), and only a step that could be a seam at all.
  let own = 0.5 * max(abs(lumas[k + 1] - lumas[k - 1]), abs(lumas[k + 10] - lumas[k - 10]));
  // Filmed video: not where the camera motion brings content into the picture or takes it out (a strip as wide as the
  // pair's dominant motion along each edge), which only one frame shows, so a frame made right has seams there.
  var inside = true;
  if (stats.content == 1.0) {
    let band = abs(stats.motion) + BORDER;
    inside = all(vec2f(p) >= band) && all(vec2f(p) < vec2f(size) - band);
  }
  if (all(p < size) && inside && vectors[k].w > 0.5 && own > FAINT) {
    let x = vec2f(p);
    let t = params.t;
    let dims = vec2f(size);
    // Where the pixel's own vector and its four neighbours' take it: at the edge of a moving object, the pixel on
    // the background side has the background's vector, its neighbour the object's, along which A and B have it.
    var have = 0.0;
    // How close the pixel's luma comes to what either frame has at those places.
    var apart = 1.0;
    for (var n = 0; n < 5; n++) {
      let v = vectors[k + array<i32, 5>(0, -1, 1, -10, 10)[n]].xy;
      let a = textureSampleLevel(stepsA, linearSampler, (x - t * v + 0.5) / dims, 0.0).rg;
      let b = textureSampleLevel(stepsB, linearSampler, (x + (1.0 - t) * v + 0.5) / dims, 0.0).rg;
      have = max(have, max(a.r, b.r));
      apart = min(apart, min(abs(lumas[k] - a.g), abs(lumas[k] - b.g)));
    }
    if (own - have > TEAR) { atomicAdd(&seams, 1u); }
    if (own - have > max(FAINT, have) && apart >= NOVEL) { atomicAdd(&crumbSeams, 1u); }
  }
  workgroupBarrier();
  if (li == 0u) {
    if (atomicLoad(&seams) >= SEAMS) { atomicAdd(&torn[0], 1u); }
    if (atomicLoad(&crumbSeams) >= CRUMB_SEAMS) { atomicAdd(&torn[1], 1u); }
  }
}

// Once per generated frame (one invocation): whether to show A. The pair's first frame (at ½) decides, from how much of it
// tore; the later ones follow it. Writes the repair's workgroups, so a frame that did not tear costs nothing more
// (read by every pixel, the counters themselves would serialize the whole frame on one address).
@compute @workgroup_size(1)
fn decide() {
  let size = textureDimensions(imageA);
  let tornTiles = f32(atomicLoad(&torn[0]));
  let crumbTiles = f32(atomicLoad(&torn[1]));
  let broken = atomicLoad(&repaired[1]) != 0u;
  let cel = stats.cel >= select(CEL, CEL_DRAWN, stats.content == 2.0);
  let tore = cel && (tornTiles >= select(FEW, FEW_BROKEN, broken) || crumbTiles >= select(FEW_CRUMB, FEW_BROKEN, broken));
  let held = atomicLoad(&repaired[2]) != 0u && max(tornTiles, crumbTiles) >= FEW_HELD;
  // Filmed video: only a frame torn across a large share of its tiles (see WRECKED).
  let tiles = f32(((size.x + 7u) / 8u) * ((size.y + 7u) / 8u));
  let wrecked = stats.content == 1.0 && tornTiles >= WRECKED * tiles;
  let decided = atomicLoad(&repaired[0]);
  var show = decided == 1u;
  if (decided == 0u) {
    show = tore || held || wrecked;
    atomicStore(&repaired[0], select(2u, 1u, show));
  }
  // The held flag decides the frame at ½ only; the later frames follow [0].
  atomicStore(&repaired[2], 0u);
  repairSize[0] = select(0u, (size.x + 7u) / 8u, show);
  repairSize[1] = select(0u, (size.y + 7u) / 8u, show);
  repairSize[2] = 1u;
}

// A over the frame (dispatched by decide's count: only when the frame is replaced).
@compute @workgroup_size(8, 8)
fn repair(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(output);
  if (any(id.xy >= size)) { return; }
  textureStore(output, vec2i(id.xy), textureLoad(imageA, vec2i(id.xy), 0));
}
