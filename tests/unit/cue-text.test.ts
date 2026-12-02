import { describe, expect, it } from "vitest";
import { cueText } from "../../src/core/cue-text";

describe("caption cue text", () => {
  it("uses the browser's conversion when the cue has one", () => {
    const fragment = { textContent: "Hello world" } as DocumentFragment;
    expect(cueText({ text: "<i>Hello</i> world", getCueAsHTML: () => fragment })).toBe("Hello world");
  });
  it("drops WebVTT markup from raw cue text", () => {
    expect(cueText({ text: "<v Bob>Hello <i>there</i>, <c.loud>friend</c></v>" })).toBe("Hello there, friend");
    expect(cueText({ text: "Line one\nLine two" })).toBe("Line one\nLine two");
    expect(cueText({})).toBe("");
  });
  it("never leaves a tag behind, whatever the nesting (CodeQL js/incomplete-multi-character-sanitization)", () => {
    for (const text of ["<scr<i>ipt>alert(1)", "<script", "<<script>script>x", "a <b>bold", "<img src=x onerror=alert(1)", "x > y < z"]) {
      const out = cueText({ text });
      expect(out, text).not.toMatch(/[<>]/);
    }
    expect(cueText({ text: "<scr<i>ipt>alert(1)" })).toBe("iptalert(1)");
  });
});
