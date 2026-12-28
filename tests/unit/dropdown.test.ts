import { describe, expect, it } from "vitest";
import { edge, GAP, keyIntent, MARGIN, page, placeMenu, step, triggerMoved, typeahead } from "../../src/ui/dropdown-core";

const box = (left: number, top: number, width = 200, height = 34) => ({ left, top, width, right: left + width, bottom: top + height });

describe("light dismiss on scroll", () => {
  it("closes only when the trigger moved on screen, not when scroll anchoring kept it still", () => {
    // Scroll anchoring: the page scrolled 18 px to make up for a caption that grew above, the trigger stayed put.
    expect(triggerMoved(box(20, 560), box(20, 560))).toBe(false);
    expect(triggerMoved(box(20, 560), box(20, 560.6))).toBe(false);
    // The reader scrolled the page or the column behind the menu.
    expect(triggerMoved(box(20, 560), box(20, 520))).toBe(true);
    expect(triggerMoved(box(20, 560), box(-30, 560))).toBe(true);
  });
});

describe("menu placement", () => {
  it("opens below the trigger when the menu fits there", () => {
    const p = placeMenu(box(20, 100), { width: 180, height: 200 }, { width: 1280, height: 800 });
    expect(p.up).toBe(false);
    expect(p.top).toBe(134 + GAP);
    expect(p.left).toBe(20);
    // Never narrower than the trigger.
    expect(p.minWidth).toBe(200);
    expect(p.maxHeight).toBe(800 - 134 - GAP - MARGIN);
  });
  it("flips above near the bottom of a 600 px popup and stays inside it", () => {
    const p = placeMenu(box(20, 520), { width: 200, height: 300 }, { width: 360, height: 600 });
    expect(p.up).toBe(true);
    expect(p.top).toBeGreaterThanOrEqual(MARGIN);
    expect(p.top + Math.min(300, p.maxHeight)).toBeLessThanOrEqual(520 - GAP);
  });
  it("scrolls instead of leaving the viewport when neither side fits", () => {
    const viewport = { width: 1280, height: 400 };
    const p = placeMenu(box(20, 150), { width: 200, height: 900 }, viewport);
    const room = p.up ? 150 - GAP - MARGIN : 400 - 184 - GAP - MARGIN;
    expect(p.maxHeight).toBe(room);
    expect(p.up ? p.top : p.top + p.maxHeight).toBeGreaterThanOrEqual(MARGIN);
    expect(p.up ? p.top + p.maxHeight : p.top + p.maxHeight).toBeLessThanOrEqual(400 - MARGIN + 0.001);
  });
  it("keeps a wide menu inside the viewport horizontally", () => {
    const p = placeMenu(box(300, 100, 120), { width: 260, height: 100 }, { width: 380, height: 600 });
    expect(p.left + 260).toBeLessThanOrEqual(380 - MARGIN);
    expect(p.left).toBeGreaterThanOrEqual(MARGIN);
    expect(p.maxWidth).toBe(380 - 2 * MARGIN);
  });
  it("prefers below when a short menu fits on neither side but below has more room", () => {
    const p = placeMenu(box(20, 40), { width: 200, height: 400 }, { width: 800, height: 300 });
    expect(p.up).toBe(false);
  });
});

describe("keyboard movement", () => {
  const flags = [false, true, false, false, true];
  it("skips disabled options and stops at the ends", () => {
    expect(step(flags, 0, 1)).toBe(2);
    expect(step(flags, 2, -1)).toBe(0);
    expect(step(flags, 3, 1)).toBe(3);
    expect(step(flags, 0, -1)).toBe(0);
    expect(step(flags, -1, 1)).toBe(0);
    expect(step([], 0, 1)).toBe(-1);
  });
  it("finds the first and last enabled option", () => {
    expect(edge(flags, "first")).toBe(0);
    expect(edge(flags, "last")).toBe(3);
    expect(edge([true, true], "first")).toBe(-1);
  });
  it("pages several options at a time", () => {
    const many = Array.from({ length: 20 }, () => false);
    expect(page(many, 0, 1)).toBe(8);
    expect(page(many, 15, 1)).toBe(19);
    expect(page(many, 3, -1)).toBe(0);
  });
  it("maps keys to the combobox pattern's actions", () => {
    expect(keyIntent("ArrowDown", false)).toBe("open");
    expect(keyIntent("Enter", false)).toBe("open");
    expect(keyIntent(" ", false)).toBe("open");
    expect(keyIntent("Escape", false)).toBe("none");
    expect(keyIntent("d", false)).toBe("find");
    expect(keyIntent("ArrowDown", true)).toBe("next");
    expect(keyIntent("ArrowUp", true)).toBe("prev");
    expect(keyIntent("ArrowUp", true, true)).toBe("commit");
    expect(keyIntent("Enter", true)).toBe("commit");
    expect(keyIntent("Escape", true)).toBe("close");
    expect(keyIntent("Home", true)).toBe("first");
    expect(keyIntent("End", true)).toBe("last");
    expect(keyIntent("Tab", true)).toBe("tab");
    expect(keyIntent("Shift", true)).toBe("none");
  });
});

describe("type to find", () => {
  const labels = ["English", "Deutsch", "Español", "Français", "Italiano", "日本語", "Polski", "Português (Brasil)", "Português (Portugal)"];
  const none = labels.map(() => false);
  it("jumps to the first option that starts with the typed text", () => {
    expect(typeahead(labels, none, "po", 0)).toBe(6);
    expect(typeahead(labels, none, "port", 0)).toBe(7);
    expect(typeahead(labels, none, "日", 0)).toBe(5);
  });
  it("cycles through options with the same first letter when it is typed again", () => {
    expect(typeahead(labels, none, "p", 6)).toBe(7);
    expect(typeahead(labels, none, "pp", 7)).toBe(8);
    expect(typeahead(labels, none, "p", 8)).toBe(6);
  });
  it("keeps the current option when nothing matches or an option is disabled", () => {
    expect(typeahead(labels, none, "zz", 2)).toBe(2);
    const flags = labels.map((_, i) => i === 1);
    expect(typeahead(labels, flags, "d", 0)).toBe(0);
  });
});
