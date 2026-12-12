/**
 * Geometry rules the overlay follows to sit exactly over the video it enhances, whatever the page's CSS does
 * around it. Pure functions over computed-style values, so they are unit tested without a browser.
 */

/** A rectangle in client (viewport) coordinates. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The overlap of two boxes; an empty overlap has zero width or height. */
export function intersect(a: Box, b: Box): Box {
  const left = Math.max(a.left, b.left),
    top = Math.max(a.top, b.top),
    right = Math.min(a.left + a.width, b.left + b.width),
    bottom = Math.min(a.top + a.height, b.top + b.height);
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/** The largest coordinate difference between two boxes (0 when they coincide). */
export function boxError(a: Box, b: Box): number {
  return Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width), Math.abs(a.height - b.height));
}

/** The style values these rules read (a CSSStyleDeclaration from getComputedStyle satisfies it). */
export interface StyleFacts {
  position?: string;
  transform?: string;
  translate?: string;
  rotate?: string;
  scale?: string;
  perspective?: string;
  filter?: string;
  backdropFilter?: string;
  contain?: string;
  willChange?: string;
  containerType?: string;
  contentVisibility?: string;
  overflowX?: string;
  overflowY?: string;
}
const set = (v: string | undefined, none = "none") => !!v && v !== none;
const CONTAINS = /\b(paint|layout|strict|content)\b/;
const WILL = /\b(transform|perspective|filter|translate|rotate|scale|backdrop-filter|contain)\b/;

/**
 * Whether an element is the containing block of its absolutely positioned descendants (`fixed` false) or of
 * its fixed descendants (`fixed` true): a positioned element (absolute only), or one with a transform,
 * perspective, filter, layout or paint containment, or a will-change naming one of those.
 */
export function formsContainingBlock(s: StyleFacts, fixed: boolean): boolean {
  return (
    (!fixed && set(s.position, "static")) ||
    set(s.transform) ||
    set(s.translate) ||
    set(s.rotate) ||
    set(s.scale) ||
    set(s.perspective) ||
    set(s.filter) ||
    set(s.backdropFilter) ||
    CONTAINS.test(s.contain ?? "") ||
    WILL.test(s.willChange ?? "") ||
    set(s.containerType, "normal") ||
    s.contentVisibility === "auto" ||
    s.contentVisibility === "hidden"
  );
}

/** Which axes an element clips its content in (overflow other than visible, or paint containment). */
export function clipAxes(s: StyleFacts): { x: boolean; y: boolean } {
  const paint = /\b(paint|strict|content)\b/.test(s.contain ?? "") || s.contentVisibility === "auto" || s.contentVisibility === "hidden";
  return {
    x: paint || (!!s.overflowX && s.overflowX !== "visible"),
    y: paint || (!!s.overflowY && s.overflowY !== "visible"),
  };
}

/** How the overlay can match the video element's own transform. */
export interface Orientation {
  flipX: boolean;
  flipY: boolean;
  /** Rotated, skewed or turned in 3D: a rectangle over its bounding box would not match the picture. */
  unsupported: boolean;
}
const EPS = 1e-6;
const turnsOf = (angle: string) =>
  angle.endsWith("deg")
    ? parseFloat(angle) / 360
    : angle.endsWith("grad")
      ? parseFloat(angle) / 400
      : angle.endsWith("rad")
        ? parseFloat(angle) / (2 * Math.PI)
        : angle.endsWith("turn")
          ? parseFloat(angle)
          : NaN;
/**
 * The video's own transform, from its computed `transform` and its individual `scale` and `rotate`
 * properties (applied as CSS does: transform first, then scale, then rotate). Translation and scaling are
 * already part of its bounding box; a mirror (a negative scale, or a half turn) flips the enhanced picture.
 * A rotation, skew or perspective that moves any corner of the `width` × `height` box by more than a pixel
 * cannot be matched by a rectangle and is unsupported. Smaller ones are layer hints that leave the picture
 * where it is (`rotate(0.01deg)`, `perspective(1000px) translateZ(0)`), and the overlay keeps working.
 * Ancestors' transforms need nothing: the overlay sits beside the video and shares them.
 */
export function orientation(transform = "none", scale = "none", rotate = "none", width = 1920, height = 1080): Orientation {
  const w = Math.max(1, width),
    h = Math.max(1, height),
    values = (text: string) => text.slice(text.indexOf("(") + 1, text.lastIndexOf(")")).split(",").map((n) => Number(n.trim()));
  // The linear part: x' = a·x + c·y, y' = b·x + d·y.
  let a = 1,
    b = 0,
    c = 0,
    d = 1,
    unsupported = false;
  if (transform.startsWith("matrix3d(")) {
    const m = values(transform);
    if (m.length !== 16 || m.some((n) => !Number.isFinite(n))) unsupported = true;
    else {
      // A flat element has z = 0: only the x and y columns and the perspective row reach the screen.
      [a, b, c, d] = [m[0], m[1], m[4], m[5]];
      if (m[15] <= EPS || (Math.abs(m[3]) * w + Math.abs(m[7]) * h) * Math.max(w, h) > m[15]) unsupported = true;
      else [a, b, c, d] = [a / m[15], b / m[15], c / m[15], d / m[15]];
    }
  } else if (transform.startsWith("matrix(")) {
    const m = values(transform);
    if (m.length !== 6 || m.some((n) => !Number.isFinite(n))) unsupported = true;
    else [a, b, c, d] = m;
  } else if (transform !== "none" && transform !== "") unsupported = true;
  if (scale && scale !== "none") {
    const [sx, sy = sx] = scale.trim().split(/\s+/).map(Number);
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) unsupported = true;
    else [a, c, b, d] = [sx * a, sx * c, sy * b, sy * d];
  }
  if (rotate && rotate !== "none") {
    // "45deg", "z 45deg", "x 180deg" or "0 0 1 45deg".
    const parts = rotate.trim().split(/\s+/),
      turns = turnsOf(parts.pop() ?? ""),
      axis = parts.length === 3 ? parts.map(Number) : parts[0] === "x" ? [1, 0, 0] : parts[0] === "y" ? [0, 1, 0] : [0, 0, 1],
      cos = Math.cos(turns * 2 * Math.PI),
      sin = Math.sin(turns * 2 * Math.PI);
    if (!Number.isFinite(turns) || axis.some((n) => !Number.isFinite(n))) unsupported = true;
    else if (!axis[0] && !axis[1] && axis[2]) {
      const s = Math.sign(axis[2]) * sin;
      [a, c, b, d] = [cos * a - s * b, cos * c - s * d, s * a + cos * b, s * c + cos * d];
    } else if (!axis[1] && !axis[2] && axis[0]) [b, d] = [cos * b, cos * d];
    else if (!axis[0] && !axis[2] && axis[1]) [a, c] = [cos * a, cos * c];
    else if (Math.abs(sin) * Math.max(w, h) > 1 || cos < 0) unsupported = true;
  }
  // How far a turn or a skew moves a corner of the box away from where its bounding box puts it.
  if (Math.abs(b) * w + Math.abs(c) * h > 1 || Math.abs(a) <= EPS || Math.abs(d) <= EPS) unsupported = true;
  return { flipX: a < 0, flipY: d < 0, unsupported };
}
