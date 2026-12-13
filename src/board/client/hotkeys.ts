// Board client: keyboard navigation. j/k (↓/↑) move a highlight through a list, Enter opens it, Esc closes the pane;
// `/` focuses the view's search field. Off inside form fields.
import { useEffect, useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";

export function useListNav<T>(items: T[], key: (t: T) => string, open: (k: string) => void, selected?: string): string | undefined {
  const [hi, setHi] = useState<string | undefined>(selected);
  useEffect(() => {
    if (selected) setHi(selected);
  }, [selected]);
  const keys = items.map(key);
  const move = (d: number) => {
    if (!keys.length) return;
    const i = hi === undefined ? -1 : keys.indexOf(hi);
    const next = keys[Math.max(0, Math.min(keys.length - 1, i < 0 ? (d > 0 ? 0 : keys.length - 1) : i + d))]!;
    setHi(next);
    document.querySelector(`[data-nav-key="${CSS.escape(next)}"]`)?.scrollIntoView({ block: "nearest" });
  };
  useHotkeys(["j", "down"], (e) => (e.preventDefault(), move(1)), [hi, keys.join("\n")]);
  useHotkeys(["k", "up"], (e) => (e.preventDefault(), move(-1)), [hi, keys.join("\n")]);
  useHotkeys("enter", () => hi !== undefined && keys.includes(hi) && open(hi), [hi, keys.join("\n"), open]);
  useHotkeys("escape", () => open(""), [open]);
  return hi;
}

/** `/` focuses the element marked `data-search` in the current view. */
export function useSearchHotkey(): void {
  useHotkeys("slash", (e) => {
    const el = document.querySelector<HTMLElement>("[data-search]");
    if (!el) return;
    e.preventDefault();
    el.focus();
  });
}
