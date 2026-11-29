// DOM helpers for pages and overlays that are not React: text is set with text nodes, never innerHTML.
import { parseRich, plain, t, type Key, type RichPart } from "./i18n";

/** Replaces an element's content with a translated message; `{param}` slots take text or nodes. */
export function setRich(element: Element, source: string, params: Record<string, string | number | Node> = {}) {
  const build = (parts: RichPart[]): Node[] =>
    parts.map((part) => {
      if ("text" in part) return document.createTextNode(part.text);
      if ("bold" in part) {
        const b = document.createElement("b");
        b.append(...build(part.bold));
        return b;
      }
      const value = params[part.param];
      if (value === undefined) return document.createTextNode(`{${part.param}}`);
      return typeof value === "object" ? value.cloneNode(true) : document.createTextNode(String(value));
    });
  element.replaceChildren(...build(parseRich(source)));
}
const ATTRIBUTES = ["aria-label", "title", "placeholder", "data-help"] as const;
/**
 * Fills elements marked with `data-t="key"` (text) and `data-t-aria-label`, `data-t-title`,
 * `data-t-placeholder` or `data-t-data-help` (attributes). Safe to call again after a language change.
 */
export function localizeTree(root: ParentNode) {
  for (const element of root.querySelectorAll<HTMLElement>("[data-t]"))
    element.textContent = plain(t(element.dataset.t as Key));
  for (const name of ATTRIBUTES)
    for (const element of root.querySelectorAll<HTMLElement>(`[data-t-${name}]`))
      element.setAttribute(name, plain(t(element.getAttribute(`data-t-${name}`) as Key)));
}
