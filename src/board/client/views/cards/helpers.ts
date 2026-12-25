// Board client: Cards helpers — filter predicate, priority sort, localStorage-backed state.
import { useCallback, useState } from "react";
import type { BoardCard } from "@/api.ts";
import type { CardsSearch } from "@/search.ts";

export type Filters = Pick<CardsSearch, "q" | "prefix" | "waits" | "next" | "assignee" | "status">;
export const FILTER_KEYS = ["q", "prefix", "waits", "next", "assignee", "status"] as const;
export const NO_FILTERS: Filters = { q: "", prefix: "", waits: "", next: "", assignee: "", status: "" };

export const hasFilters = (f: Filters): boolean => FILTER_KEYS.some((k) => f[k] !== "");

export function visible(cards: BoardCard[], f: Filters): BoardCard[] {
  const q = f.q.toLowerCase();
  return cards.filter(
    (c) =>
      (!f.prefix || c.id.startsWith(`${f.prefix}-`)) &&
      (!q || `${c.id} ${c.title}`.toLowerCase().includes(q)) &&
      (!f.waits || waitsOnOwner(c)) &&
      (!f.next || (f.next === "-" ? c.next === null : c.next === f.next)) &&
      (!f.assignee || (f.assignee === "-" ? !c.assignee : c.assignee === f.assignee)) &&
      (!f.status || c.status === f.status),
  );
}

/** A comment asks the owner, or the checklist waits for his ticks. */
export const waitsOnOwner = (c: BoardCard): boolean => c.ownerPing || c.ownerWaits;

/** What holds the card back, for "after …" and "once … clear". */
export const blockedText = (c: BoardCard): string => c.blockedBy.map((id) => (id === "owner" ? "your tick" : id)).join(", ");

/** Cards waiting on the owner first, then severity, then most recent. */
export const byPriority = (a: BoardCard, b: BoardCard): number =>
  Number(waitsOnOwner(b)) - Number(waitsOnOwner(a)) ||
  String(a.severity ?? "~").localeCompare(String(b.severity ?? "~")) ||
  String(b.at).localeCompare(String(a.at));

export const commentsOf = (c: BoardCard) => (Array.isArray(c.comments) ? c.comments : []).filter((x) => x && typeof x === "object");

/** `useState` persisted as JSON in localStorage. */
export function useStored<T>(key: string, init: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? init : (JSON.parse(raw) as T);
    } catch {
      return init;
    }
  });
  const set = useCallback(
    (v: T) => {
      setValue(v);
      localStorage.setItem(key, JSON.stringify(v));
    },
    [key],
  );
  return [value, set];
}
