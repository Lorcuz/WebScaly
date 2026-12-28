/**
 * The parts of WebScaly's dropdown (a select-only combobox, WAI-ARIA 1.2) that need no DOM: where the menu
 * opens, which option a key moves to, and type-to-find. Shared by the React component (`dropdown.tsx`) and the
 * compatibility player's plain-DOM one, and unit-tested on their own.
 */

export interface Box {
  top: number;
  left: number;
  bottom: number;
  right: number;
  width: number;
}
export interface Placement {
  top: number;
  left: number;
  /** At least the trigger's width; never wider than the viewport allows. */
  minWidth: number;
  maxWidth: number;
  /** The space the menu may use before it scrolls. */
  maxHeight: number;
  /** Whether the menu opens above the trigger (not enough room below and more above). */
  up: boolean;
}
/**
 * Whether the trigger moved on screen since the menu was placed (more than `tolerance` px on either axis). An open
 * menu closes when the page behind it is scrolled, but not every scroll event is the reader's: Chrome's scroll
 * anchoring scrolls the page by itself to keep what is on screen still when content above it changes size (Settings'
 * preview caption gains a line when the preview reports its graphics backend, 18 px in the stacked layout), and then
 * the trigger has not moved at all. Closing on that event closed menus right after they opened.
 */
export function triggerMoved(before: Pick<Box, "top" | "left">, after: Pick<Box, "top" | "left">, tolerance = 1): boolean {
  return Math.abs(after.top - before.top) > tolerance || Math.abs(after.left - before.left) > tolerance;
}
/** Space kept between the trigger and the menu, and between the menu and the viewport's edges. */
export const GAP = 4;
export const MARGIN = 8;
/** A menu shorter than this opens on the side with more room even if it would have to scroll. */
const MIN_ROWS_HEIGHT = 120;

/**
 * Below the trigger when the whole menu fits there (or there is at least as much room below as above), else
 * above it; in either case no taller than the room on that side, so it never leaves the viewport (Settings'
 * column, the 600 px popup, a short window). Horizontally it starts at the trigger and shifts left to stay
 * inside the viewport.
 */
export function placeMenu(trigger: Box, menu: { width: number; height: number }, viewport: { width: number; height: number }): Placement {
  const below = viewport.height - trigger.bottom - GAP - MARGIN;
  const above = trigger.top - GAP - MARGIN;
  const up = menu.height > below && above > below && above >= Math.min(menu.height, MIN_ROWS_HEIGHT);
  const room = Math.max(0, up ? above : below);
  const height = Math.min(menu.height, room);
  const maxWidth = Math.max(0, viewport.width - 2 * MARGIN);
  const width = Math.min(Math.max(menu.width, trigger.width), maxWidth);
  const left = Math.max(MARGIN, Math.min(trigger.left, viewport.width - MARGIN - width));
  return {
    top: up ? trigger.top - GAP - height : trigger.bottom + GAP,
    left,
    minWidth: Math.min(trigger.width, maxWidth),
    maxWidth,
    maxHeight: room,
    up,
  };
}

/** The next enabled option from `from` in `delta`'s direction; stays put at either end (no wrapping). */
export function step(disabled: readonly boolean[], from: number, delta: number): number {
  const n = disabled.length;
  if (!n) return -1;
  let i = from < 0 ? (delta > 0 ? -1 : n) : from;
  for (let k = 0; k < n; k++) {
    i += Math.sign(delta) || 1;
    if (i < 0 || i >= n) break;
    if (!disabled[i]) return i;
  }
  return from >= 0 && from < n && !disabled[from] ? from : edge(disabled, delta > 0 ? "last" : "first");
}
/** The first or last enabled option (-1 when every option is disabled). */
export function edge(disabled: readonly boolean[], which: "first" | "last"): number {
  if (which === "first") return disabled.findIndex((d) => !d);
  for (let i = disabled.length - 1; i >= 0; i--) if (!disabled[i]) return i;
  return -1;
}
/** Several options down or up (Page Down / Page Up), clamped to the enabled ends. */
export function page(disabled: readonly boolean[], from: number, delta: number, size = 8): number {
  let i = from;
  for (let k = 0; k < size; k++) {
    const next = step(disabled, i, delta);
    if (next === i) break;
    i = next;
  }
  return i;
}

/**
 * Type-to-find: the first enabled option after `from` whose label starts with `query` (plain toLowerCase, so
 * Turkish İ/ı rules never apply), wrapping around; a repeated single letter cycles through the options starting with it.
 */
export function typeahead(labels: readonly string[], disabled: readonly boolean[], query: string, from: number): number {
  const q = query.toLowerCase();
  if (!q) return from;
  const n = labels.length;
  const same = [...q].every((c) => c === q[0]);
  // While the same letter is typed again, start after the current option; otherwise include it.
  const start = same && q.length > 1 ? from + 1 : q.length > 1 ? from : from + 1;
  const needle = same ? q[0] : q;
  for (let k = 0; k < n; k++) {
    const i = (((start + k) % n) + n) % n;
    if (!disabled[i] && labels[i].toLowerCase().trimStart().startsWith(needle)) return i;
  }
  return from;
}

export type KeyIntent = "open" | "close" | "commit" | "next" | "prev" | "first" | "last" | "pagedown" | "pageup" | "find" | "tab" | "none";
/** What a key does on the trigger, closed or open (the listbox itself never takes focus). */
export function keyIntent(key: string, open: boolean, alt = false): KeyIntent {
  if (!open) {
    if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === " " || (alt && key === "ArrowDown")) return "open";
    if (key === "Home" || key === "End") return "open";
    return key.length === 1 && key !== " " ? "find" : "none";
  }
  switch (key) {
    case "Escape":
      return "close";
    case "Enter":
    case " ":
      return "commit";
    case "ArrowDown":
      return alt ? "none" : "next";
    case "ArrowUp":
      return alt ? "commit" : "prev";
    case "Home":
      return "first";
    case "End":
      return "last";
    case "PageDown":
      return "pagedown";
    case "PageUp":
      return "pageup";
    case "Tab":
      return "tab";
    default:
      return key.length === 1 ? "find" : "none";
  }
}
