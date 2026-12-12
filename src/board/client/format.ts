// Board client: display helpers shared by the tabs.

/** Card keys the workflow engine owns (never edited as fields). */
export const RESERVED = ["id", "status", "by", "at", "note", "comments", "actors", "next", "column", "drops", "ownerPing"];

/** UTC timestamp as `YYYY-MM-DD HH:MM`. */
export const when = (v: unknown): string => (v ? String(v).replace("T", " ").replace(/:\d\dZ$/, "") : "");

/** Local time (cron fires in the hub's local time, so schedule times show local). */
export const localWhen = (v: string | number): string =>
  new Date(v).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export const sevColor = (s: string | undefined): string => (/1$/.test(s ?? "") ? "red" : /2$/.test(s ?? "") ? "orange" : "gray");

export const wrap = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;
