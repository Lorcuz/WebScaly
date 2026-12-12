import { expect, test } from "vitest";
import { boxError, clipAxes, formsContainingBlock, intersect, orientation } from "../../src/core/overlay-geometry";

test("the visible part of a video is its box cut by every clipping box", () => {
  const video = { left: -100, top: -60, width: 640, height: 360 },
    wrapper = { left: 0, top: 0, width: 400, height: 225 };
  expect(intersect(video, wrapper)).toEqual({ left: 0, top: 0, width: 400, height: 225 });
  // A clip on one axis only leaves the other axis unbounded.
  expect(intersect(video, { left: 0, top: -1e7, width: 400, height: 2e7 })).toEqual({ left: 0, top: -60, width: 400, height: 360 });
  // Boxes that do not meet give an empty box, never a negative size.
  expect(intersect(video, { left: 900, top: 0, width: 10, height: 10 }).width).toBe(0);
  expect(intersect(video, { left: 900, top: 900, width: 10, height: 10 })).toMatchObject({ width: 0, height: 0 });
});

test("the alignment error is the largest difference of any edge or size", () => {
  expect(boxError({ left: 10, top: 20, width: 300, height: 200 }, { left: 10, top: 20, width: 300, height: 200 })).toBe(0);
  expect(boxError({ left: 10, top: 20, width: 300, height: 200 }, { left: 10.5, top: 18, width: 300, height: 201 })).toBe(2);
});

test("containing blocks follow the CSS rules for absolute and fixed descendants", () => {
  // Positioned elements anchor absolute descendants, not fixed ones.
  expect(formsContainingBlock({ position: "relative" }, false)).toBe(true);
  expect(formsContainingBlock({ position: "relative" }, true)).toBe(false);
  expect(formsContainingBlock({ position: "static" }, false)).toBe(false);
  // Transforms, filters, paint or layout containment and will-change anchor both.
  for (const style of [
    { transform: "matrix(1, 0, 0, 1, 0, 0)" },
    { translate: "10px" },
    { scale: "2" },
    { filter: "brightness(1)" },
    { backdropFilter: "blur(1px)" },
    { contain: "paint" },
    { contain: "layout" },
    { contain: "strict" },
    { willChange: "transform" },
    { willChange: "opacity, filter" },
    { containerType: "inline-size" },
    { perspective: "500px" },
  ])
    for (const fixed of [false, true]) expect(formsContainingBlock({ position: "static", ...style }, fixed)).toBe(true);
  // These do not.
  for (const style of [{ transform: "none" }, { contain: "size" }, { willChange: "opacity" }, { containerType: "normal" }, { filter: "none" }])
    expect(formsContainingBlock({ position: "static", ...style }, true)).toBe(false);
});

test("an element clips its content on the axes whose overflow is not visible, or everywhere under paint containment", () => {
  expect(clipAxes({ overflowX: "hidden", overflowY: "hidden" })).toEqual({ x: true, y: true });
  expect(clipAxes({ overflowX: "clip", overflowY: "visible" })).toEqual({ x: true, y: false });
  expect(clipAxes({ overflowX: "visible", overflowY: "visible" })).toEqual({ x: false, y: false });
  expect(clipAxes({ overflowX: "visible", overflowY: "visible", contain: "paint" })).toEqual({ x: true, y: true });
  expect(clipAxes({ overflowX: "visible", overflowY: "visible", contain: "content" })).toEqual({ x: true, y: true });
  // Layout containment alone does not clip.
  expect(clipAxes({ overflowX: "visible", overflowY: "visible", contain: "layout" })).toEqual({ x: false, y: false });
});

test("a mirrored video flips the enhanced picture; a visibly rotated or skewed one is left to the original", () => {
  expect(orientation()).toEqual({ flipX: false, flipY: false, unsupported: false });
  expect(orientation("matrix(1, 0, 0, 1, 30, 12)")).toEqual({ flipX: false, flipY: false, unsupported: false });
  // A plain scale is part of the bounding box: nothing to flip.
  expect(orientation("matrix(1.5, 0, 0, 0.8, 0, 0)")).toEqual({ flipX: false, flipY: false, unsupported: false });
  expect(orientation("matrix(-1, 0, 0, 1, 0, 0)")).toEqual({ flipX: true, flipY: false, unsupported: false });
  expect(orientation("matrix(1, 0, 0, -1, 0, 0)")).toEqual({ flipX: false, flipY: true, unsupported: false });
  // Half turns mirror both axes; a half turn around the vertical axis mirrors left and right (as Chromium computes them).
  expect(orientation("matrix(-1, 0, 0, -1, 0, 0)")).toEqual({ flipX: true, flipY: true, unsupported: false });
  expect(orientation("matrix3d(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1)")).toEqual({ flipX: true, flipY: false, unsupported: false });
  // The individual scale and rotate properties, composed as CSS does; two mirrors cancel.
  expect(orientation("none", "-1 1")).toMatchObject({ flipX: true, flipY: false, unsupported: false });
  expect(orientation("matrix(-1, 0, 0, 1, 0, 0)", "-1")).toMatchObject({ flipX: false, flipY: true });
  expect(orientation("none", "none", "180deg")).toEqual({ flipX: true, flipY: true, unsupported: false });
  expect(orientation("none", "none", "y 180deg")).toEqual({ flipX: true, flipY: false, unsupported: false });
  expect(orientation("none", "none", "1turn")).toMatchObject({ unsupported: false });
  // Layer hints that move nothing on screen keep the overlay (computed strings as Chromium reports them).
  expect(orientation("matrix(1, 0.000174533, -0.000174533, 1, 0, 0)", "none", "none", 640, 360).unsupported).toBe(false); // rotate(0.01deg)
  expect(orientation("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -0.001, 0, 0, 0, 1)").unsupported).toBe(false); // perspective(1000px) translateZ(0)
  expect(orientation("matrix3d(1, 0, 0, 0, 0, 1, 1.74533e-05, 0, 0, -1.74533e-05, 1, 0, 0, 0, 0, 1)").unsupported).toBe(false); // rotateX(0.001deg)
  expect(orientation("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1)").unsupported).toBe(false);
  expect(orientation("none", "none", "0.01deg", 640, 360).unsupported).toBe(false);
  // A rotation, skew or perspective that visibly moves a corner cannot be matched by a rectangle.
  expect(orientation("matrix(0.998, 0.0698, -0.0698, 0.998, 0, 0)", "none", "none", 640, 360).unsupported).toBe(true); // rotate(4deg)
  expect(orientation("matrix(1, 0, 0.2, 1, 0, 0)").unsupported).toBe(true);
  expect(orientation("none", "none", "3deg", 640, 360).unsupported).toBe(true);
  expect(orientation("none", "none", "z 90deg").unsupported).toBe(true);
  expect(orientation("matrix3d(1, 0, 0, -0.0005, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)").unsupported).toBe(true);
  expect(orientation("matrix(0, 0, 0, 1, 0, 0)").unsupported).toBe(true);
});
