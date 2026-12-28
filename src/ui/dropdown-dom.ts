// The same dropdown as `dropdown.tsx` for pages built without React (the compatibility player and the in-player
// toolbar): one trigger button with role="combobox", a listbox in the top layer, the same keys, placement and
// classes. The trigger is as wide as its longest option (hidden copies of every label size it), so choosing
// another option never changes the width of the bar around it.
import { edge, GAP, keyIntent, MARGIN, page, placeMenu, step, triggerMoved, typeahead } from "./dropdown-core";

export interface DomOption {
  value: string;
  /** i18n key for the label (relabelled by localizeTree), or fixed text for names that stay as they are. */
  key?: string;
  text?: string;
}
export interface DropdownHost {
  /**
   * For a document smaller than its menu (the toolbar frame is sized exactly to its controls): called with the
   * room the open menu needs below the trigger before it is placed, resolving once the document has it, and
   * with 0 when it closes. Its window then resizes while the menu is open, which must not close it.
   */
  reserve(height: number): Promise<void>;
}
let count = 0;
const CHEVRON =
  '<svg class="dropdown-chevron" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
const CHECK =
  '<svg class="dropdown-check" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>';

export class DomDropdown {
  readonly root: HTMLDivElement;
  private readonly trigger: HTMLButtonElement;
  private readonly list: HTMLDivElement;
  private readonly shown: HTMLSpanElement;
  private readonly id = `dd${++count}`;
  private readonly flags: boolean[];
  private current = 0;
  private active = -1;
  private opening = false;
  private typed = { text: "", at: 0 };
  private cleanup: (() => void) | undefined;

  constructor(
    private readonly options: readonly DomOption[],
    /** i18n key of the accessible name (relabelled with the page). */
    labelKey: string,
    private readonly onChange: (value: string) => void,
    private readonly host?: DropdownHost,
  ) {
    this.flags = options.map(() => false);
    this.root = document.createElement("div");
    this.root.className = "dropdown";
    this.root.innerHTML = `<button type="button" class="dropdown-trigger" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="${this.id}-list" data-t-aria-label="${labelKey}"><span class="dropdown-value"><span class="current"></span></span>${CHEVRON}</button><div class="dropdown-menu" role="listbox" id="${this.id}-list" tabindex="-1" popover="manual" data-t-aria-label="${labelKey}"></div>`;
    this.trigger = this.root.querySelector("button")!;
    this.list = this.root.querySelector(".dropdown-menu")!;
    this.shown = this.root.querySelector(".current")!;
    const value = this.root.querySelector(".dropdown-value")!;
    const label = (o: DomOption) => {
      const span = document.createElement("span");
      if (o.key) span.dataset.t = o.key;
      else span.textContent = o.text ?? o.value;
      return span;
    };
    options.forEach((o, i) => {
      const option = document.createElement("div");
      option.id = `${this.id}-${i}`;
      option.className = "dropdown-option";
      option.dataset.value = o.value;
      option.setAttribute("role", "option");
      option.innerHTML = CHECK;
      option.append(label(o));
      option.addEventListener("pointermove", () => this.activate(i));
      option.addEventListener("click", () => this.commit(i));
      this.list.append(option);
      const sizer = label(o);
      sizer.className = "sizer";
      sizer.setAttribute("aria-hidden", "true");
      value.append(sizer);
    });
    this.list.addEventListener("pointerdown", (e) => e.preventDefault());
    this.trigger.addEventListener("click", () => (this.isOpen || this.opening ? this.close() : void this.open(this.current)));
    this.trigger.addEventListener("keydown", (e) => this.key(e));
    this.paint();
  }
  get value() {
    return this.options[this.current]?.value ?? "";
  }
  set value(v: string) {
    const i = this.options.findIndex((o) => o.value === v);
    if (i >= 0) this.current = i;
    this.paint();
  }
  set disabled(v: boolean) {
    this.trigger.disabled = v;
    if (v) this.close(false);
  }
  /** Copies the selected option's (possibly relabelled) text into the trigger. */
  paint() {
    const options = [...this.list.children] as HTMLElement[];
    options.forEach((o, i) => o.setAttribute("aria-selected", String(i === this.current)));
    this.shown.textContent = options[this.current]?.querySelector("span")?.textContent ?? "";
  }
  private get isOpen() {
    return this.list.matches(":popover-open");
  }
  private get texts() {
    return [...this.list.children].map((o) => o.textContent ?? "");
  }
  private activate(i: number) {
    this.active = i;
    [...this.list.children].forEach((o, k) => o.toggleAttribute("data-active", k === i));
    if (i >= 0) this.trigger.setAttribute("aria-activedescendant", `${this.id}-${i}`);
    else this.trigger.removeAttribute("aria-activedescendant");
    const option = this.list.children[i] as HTMLElement | undefined;
    if (!option) return;
    if (option.offsetTop < this.list.scrollTop) this.list.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > this.list.scrollTop + this.list.clientHeight)
      this.list.scrollTop = option.offsetTop + option.offsetHeight - this.list.clientHeight;
  }
  private async open(index: number) {
    if (this.trigger.disabled || this.isOpen || this.opening) return;
    const el = this.list;
    this.opening = true;
    // Measured while hidden in the top layer, placed once the room is there: it never flashes elsewhere.
    el.style.visibility = "hidden";
    el.style.maxHeight = "none";
    el.style.minWidth = "0px";
    el.showPopover();
    const natural = { width: el.offsetWidth, height: el.scrollHeight + (el.offsetHeight - el.clientHeight) };
    if (this.host) await this.host.reserve(Math.ceil(natural.height + GAP + MARGIN));
    if (!this.opening || !this.isOpen) return;
    this.opening = false;
    this.root.dataset.open = "";
    this.trigger.setAttribute("aria-expanded", "true");
    const p = placeMenu(this.trigger.getBoundingClientRect(), natural, { width: innerWidth, height: innerHeight });
    Object.assign(el.style, { top: `${p.top}px`, left: `${p.left}px`, minWidth: `${p.minWidth}px`, maxWidth: `${p.maxWidth}px`, maxHeight: `${p.maxHeight}px`, visibility: "" });
    el.dataset.side = p.up ? "up" : "down";
    this.activate(index >= 0 ? index : edge(this.flags, "first"));
    const outside = (e: PointerEvent) => {
      if (!this.root.contains(e.target as Node)) this.close(false);
    };
    // Only a scroll that moved the trigger closes: scroll anchoring scrolls the page without moving it (triggerMoved).
    const placed = this.trigger.getBoundingClientRect();
    const scrolled = (e: Event) => {
      if (!this.list.contains(e.target as Node) && triggerMoved(placed, this.trigger.getBoundingClientRect())) this.close(false);
    };
    const gone = () => this.close(false);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    // A host's frame resizes for the menu itself, so only a page without one closes on resize.
    if (!this.host) addEventListener("resize", gone);
    addEventListener("blur", gone);
    this.cleanup = () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      if (!this.host) removeEventListener("resize", gone);
      removeEventListener("blur", gone);
    };
  }
  close(focus = true) {
    const wasOpen = this.isOpen || this.opening;
    this.opening = false;
    this.cleanup?.();
    this.cleanup = undefined;
    if (this.isOpen) this.list.hidePopover();
    this.list.style.visibility = "";
    delete this.root.dataset.open;
    this.trigger.setAttribute("aria-expanded", "false");
    this.activate(-1);
    if (wasOpen) void this.host?.reserve(0);
    if (focus) this.trigger.focus({ preventScroll: true });
  }
  private commit(i: number) {
    this.close();
    if (i < 0 || i === this.current) return;
    this.current = i;
    this.paint();
    this.onChange(this.value);
  }
  private find(key: string, from: number) {
    const now = performance.now();
    this.typed = { text: (now - this.typed.at < 700 ? this.typed.text : "") + key, at: now };
    return typeahead(this.texts, this.flags, this.typed.text, from);
  }
  private key(e: KeyboardEvent) {
    const open = this.isOpen && !this.opening;
    const intent = keyIntent(e.key, open, e.altKey);
    const flags = this.flags;
    if (intent === "none" || (intent === "tab" && !open)) return;
    if (intent === "tab") return this.close(false);
    e.preventDefault();
    if (intent === "close") {
      e.stopPropagation();
      return this.close();
    }
    if (!open) {
      if (this.opening) return;
      if (intent === "find") {
        const i = this.find(e.key, this.current);
        if (i !== this.current) this.commit(i);
        return;
      }
      return void this.open(e.key === "Home" ? edge(flags, "first") : e.key === "End" ? edge(flags, "last") : this.current);
    }
    if (intent === "commit") return this.commit(this.active);
    const a = this.active;
    this.activate(
      intent === "next" ? step(flags, a, 1)
      : intent === "prev" ? step(flags, a, -1)
      : intent === "first" ? edge(flags, "first")
      : intent === "last" ? edge(flags, "last")
      : intent === "pagedown" ? page(flags, a, 1)
      : intent === "pageup" ? page(flags, a, -1)
      : this.find(e.key, a),
    );
  }
}
