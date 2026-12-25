// Board client: display helpers shared by the views.

/** Card keys the workflow engine owns (never edited as fields). */
export const RESERVED = [
  "id",
  "status",
  "by",
  "at",
  "note",
  "comments",
  "actors",
  "checklist",
  "startedAt",
  "next",
  "column",
  "drops",
  "ownerPing",
  "ownerWaits",
  "blockedBy",
];

/** UTC timestamp as `YYYY-MM-DD HH:MM`. */
export const when = (v: unknown): string => (v ? String(v).replace("T", " ").replace(/:\d\dZ$/, "") : "");

/** Local time (cron fires in the hub's local time, so schedule times show local). */
export const localWhen = (v: string | number): string =>
  new Date(v).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Severity → status colour token (`text-fail`, `bg-warn`, …). */
export const sevColor = (s: string | undefined): "fail" | "warn" | "idle" => (/1$/.test(s ?? "") ? "fail" : /2$/.test(s ?? "") ? "warn" : "idle");

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" });

/** `now`, `12 sec. ago`, `in 3 hr.`, `2 days ago`. */
export function ago(iso: string, now: number): string {
  const diff = (new Date(iso).getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), "second");
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  return rtf.format(Math.round(diff / 86400), "day");
}

/** `Today`, `Yesterday`, else the date. */
export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return "Today";
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
