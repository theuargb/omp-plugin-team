// The activity feed: card events, environment results, schedule runs and owner notices merged newest first. Pure and
// type-only imports, so the hub and the board client bundle both use it.
import type { EnvView } from "../env/types.ts";
import type { CardEvent } from "../hub/events.ts";
import type { Notice } from "../hub/notify.ts";
import type { ScheduleView } from "../schedule/scheduler.ts";

export interface ActivityItem {
  kind: "card" | "env" | "schedule" | "notice";
  at: string;
  actor: string;
  text: string;
  tone: "ok" | "fail" | "info";
  /** Card id, env copy or schedule id the item links to. */
  ref?: string;
}

/** One card event as a line: `move open → handed-off — why`. */
export function cardEventText(e: CardEvent): string {
  const change = e.to ? ` ${e.from ? `${e.from} → ` : ""}${e.to}` : "";
  const extra = (e.recipients ? ` → ${e.recipients.join(", ")}` : "") + (e.fields?.length ? ` ${e.fields.join(", ")}` : "");
  return `${e.op}${change}${extra}${e.note ? ` — ${e.note}` : ""}`;
}

export function buildActivity(
  src: { events: CardEvent[]; envs: EnvView[]; schedules: ScheduleView[]; notices: Notice[] },
  limit: number,
): ActivityItem[] {
  const items: ActivityItem[] = src.events.map((e) => ({ kind: "card", at: e.at, actor: e.actor, text: `${e.id} ${cardEventText(e)}`, tone: "info", ref: e.id }));
  for (const env of src.envs) {
    for (const r of env.recent) {
      items.push({
        kind: "env",
        at: r.at,
        actor: r.by.join(", "),
        text: `${env.copy} ${r.action}${r.target ? ` ${r.target}` : ""}: ${r.result.split("\n")[0]}`,
        tone: r.state === "failed" ? "fail" : "ok",
        ref: env.copy,
      });
    }
  }
  for (const s of src.schedules) {
    for (const run of [s.current, s.last]) {
      if (!run) continue;
      items.push({
        kind: "schedule",
        at: run.takenAt ?? run.at,
        actor: run.by?.label ?? s.role,
        text: `${s.id} ${run.outcome}: ${run.detail}`,
        tone: run.outcome === "skipped" || run.outcome === "ended" ? "fail" : "ok",
        ref: s.id,
      });
    }
  }
  for (const n of src.notices) {
    if (n.kind !== "owner-ping" && n.kind !== "stuck" && n.kind !== "wake") continue;
    items.push({ kind: "notice", at: n.at, actor: "hub", text: `${n.title}: ${n.text}`, tone: n.kind === "wake" ? "fail" : "info" });
  }
  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return items.slice(0, limit);
}
