// WebScaly's dropdown, used everywhere an extension page offers one choice from a list (Settings, Setup). A
// select-only combobox (WAI-ARIA 1.2): focus stays on the trigger button, the menu is a listbox in the top layer
// (popover="manual"), so no scrolling column, card or the popup's 600 px can clip it, and it opens below or
// above the trigger by the room there (`placeMenu`). Chrome 121 is the minimum, so neither the customizable
// <select> (base-select) nor CSS anchor positioning can do this yet.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { IconCheck, IconChevronDown } from "@tabler/icons-react";
import { edge, keyIntent, page, placeMenu, step, triggerMoved, typeahead } from "./dropdown-core";

export interface DropdownOption<T extends string | number> {
  value: T;
  /** What the option shows (and, unless `text` says otherwise, what type-to-find matches). */
  label: ReactNode;
  /** Plain text for type-to-find and the trigger's accessible value when `label` is not a string. */
  text?: string;
  /** The option's language, when its label is in another one (the language menu). */
  lang?: string;
  disabled?: boolean;
}

export function Dropdown<T extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  help,
  className = "",
}: {
  /** The accessible name (shown elsewhere, or only to screen readers). */
  label: string;
  value: T;
  options: readonly DropdownOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** Help shown on hover or focus (`data-help`, see help.ts). */
  help?: string;
  className?: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const typed = useRef({ text: "", at: 0 });
  const selected = options.findIndex((o) => o.value === value);
  const flags = options.map((o) => !!o.disabled);
  const texts = options.map((o) => o.text ?? (typeof o.label === "string" ? o.label : String(o.value)));

  const close = useCallback((focus = true) => {
    setOpen(false);
    const el = list.current;
    if (el?.matches(":popover-open")) el.hidePopover();
    if (focus) trigger.current?.focus({ preventScroll: true });
  }, []);
  const show = (index: number) => {
    if (disabled) return;
    setActive(index >= 0 ? index : edge(flags, "first"));
    setOpen(true);
  };
  const commit = (index: number) => {
    const option = options[index];
    close();
    if (option && !option.disabled && option.value !== value) onChange(option.value);
  };

  // Opened: into the top layer, then measured and placed against the trigger and the viewport.
  useLayoutEffect(() => {
    const el = list.current,
      button = trigger.current;
    if (!open || !el || !button) return;
    if (!el.matches(":popover-open")) el.showPopover();
    el.style.maxHeight = "none";
    el.style.minWidth = "0px";
    const natural = { width: el.offsetWidth, height: el.scrollHeight + (el.offsetHeight - el.clientHeight) };
    const p = placeMenu(button.getBoundingClientRect(), natural, { width: innerWidth, height: innerHeight });
    Object.assign(el.style, {
      top: `${p.top}px`,
      left: `${p.left}px`,
      minWidth: `${p.minWidth}px`,
      maxWidth: `${p.maxWidth}px`,
      maxHeight: `${p.maxHeight}px`,
    });
    el.dataset.side = p.up ? "up" : "down";
  }, [open]);
  // The active option stays in view inside the menu (the menu scrolls, never the page behind it).
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el || active < 0) return;
    const option = el.children[active] as HTMLElement | undefined;
    if (!option) return;
    if (option.offsetTop < el.scrollTop) el.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > el.scrollTop + el.clientHeight)
      el.scrollTop = option.offsetTop + option.offsetHeight - el.clientHeight;
  }, [open, active]);
  // While open: a press elsewhere, a scroll behind the menu that moves its trigger, a resize or leaving the window closes it.
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!trigger.current?.contains(target) && !list.current?.contains(target)) close(false);
    };
    // Only a scroll that moved the trigger closes: scroll anchoring scrolls the page without moving it (triggerMoved).
    const placed = trigger.current?.getBoundingClientRect();
    const scrolled = (e: Event) => {
      const now = trigger.current?.getBoundingClientRect();
      if (!list.current?.contains(e.target as Node) && (!placed || !now || triggerMoved(placed, now))) close(false);
    };
    const gone = () => close(false);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    addEventListener("resize", gone);
    addEventListener("blur", gone);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      removeEventListener("resize", gone);
      removeEventListener("blur", gone);
    };
  }, [open, close]);
  // A dropdown that disappears while open (its page or row unmounts) leaves nothing in the top layer.
  useEffect(() => () => {
    if (list.current?.matches(":popover-open")) list.current.hidePopover();
  }, []);

  const find = (key: string, from: number) => {
    const now = performance.now();
    typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + key, at: now };
    return typeahead(texts, flags, typed.current.text, from);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const intent = keyIntent(e.key, open, e.altKey);
    if (intent === "none" || (intent === "tab" && !open)) return;
    if (intent === "tab") {
      // Tab leaves the control as it is and moves on.
      close(false);
      return;
    }
    e.preventDefault();
    if (intent === "close") {
      // Escape closes only the menu, never a dialog or page around it.
      e.stopPropagation();
      close();
      return;
    }
    if (!open) {
      if (intent === "find") {
        const i = find(e.key, selected);
        if (i !== selected && i >= 0) onChange(options[i].value);
        return;
      }
      show(e.key === "Home" ? edge(flags, "first") : e.key === "End" ? edge(flags, "last") : selected >= 0 ? selected : edge(flags, "first"));
      return;
    }
    if (intent === "commit") return commit(active);
    const next =
      intent === "next" ? step(flags, active, 1)
      : intent === "prev" ? step(flags, active, -1)
      : intent === "first" ? edge(flags, "first")
      : intent === "last" ? edge(flags, "last")
      : intent === "pagedown" ? page(flags, active, 1)
      : intent === "pageup" ? page(flags, active, -1)
      : find(e.key, active);
    setActive(next);
  };

  const current = options[selected];
  return (
    <div className={`dropdown ${className}`} data-open={open || undefined}>
      <button
        ref={trigger}
        type="button"
        className="dropdown-trigger"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
        disabled={disabled}
        data-help={help}
        onClick={() => (open ? close() : show(selected))}
        onKeyDown={onKeyDown}
      >
        <span className="dropdown-value" lang={current?.lang}>
          {current?.label ?? ""}
        </span>
        <IconChevronDown className="dropdown-chevron" size={15} stroke={1.8} aria-hidden="true" />
      </button>
      <div
        ref={list}
        id={listId}
        className="dropdown-menu"
        role="listbox"
        aria-label={label}
        tabIndex={-1}
        {...({ popover: "manual" } as object)}
        // Pressing an option must not move focus off the trigger (which would close the menu first).
        onPointerDown={(e) => e.preventDefault()}
      >
        {options.map((o, i) => (
          <div
            key={String(o.value)}
            id={`${id}-${i}`}
            role="option"
            className="dropdown-option"
            data-value={String(o.value)}
            aria-selected={i === selected}
            aria-disabled={o.disabled || undefined}
            data-active={(open && i === active) || undefined}
            lang={o.lang}
            onPointerMove={() => !o.disabled && active !== i && setActive(i)}
            onClick={() => !o.disabled && commit(i)}
          >
            <IconCheck className="dropdown-check" size={15} stroke={2} aria-hidden="true" />
            <span>{o.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
