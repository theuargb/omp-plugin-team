// The activity feed: card events, environment results, schedule runs and owner notices merged newest first. Pure and
// type-only imports, so the hub and the board client bundle both use it.
import type { EnvView } from "../env/types.ts";
import type { CardEvent } from "../hub/events.ts";
import type { Notice } from "../hub/notify.ts";
import type { ScheduleView } from "../schedule/scheduler.ts";

export interface ActivityItem {
  kind: "card" | "env" | "schedule" | "notice";
  at: string;
  /** Who did it; empty for a notice, whose `action` is a whole sentence. */
  actor: string;
  /** What `actor` did: `moved open → handed-off`, `commented to review`. */
  action: string;
  /** The note, comment, result or error. */
  detail?: string;
  /** `warn` waits on the owner, `fail` went wrong. */
  tone: "info" | "warn" | "fail";
  /** Card id, env copy or schedule id: what the item is about. */
  ref?: string;
}

/** What happened to one subject (a card, an environment, a schedule, a notice), newest first. */
export interface ActivityGroup<T extends ActivityItem = ActivityItem> {
  key: string;
  /** The subject's newest item. */
  latest: T;
  /** `count`: how often in a row the same actor did the same; `item` is the last time. */
  lines: { item: T; count: number }[];
}

/** One card event as a line: `move open → handed-off — why`. */
export function cardEventText(e: CardEvent): string {
  const change = e.to ? ` ${e.from ? `${e.from} → ` : ""}${e.to}` : "";
  const extra = (e.recipients ? ` → ${e.recipients.join(", ")}` : "") + (e.fields?.length ? ` ${e.fields.join(", ")}` : "");
  return `${e.op}${change}${extra}${e.note ? ` — ${e.note}` : ""}`;
}

/** What the event's actor did to the card, after their name: `moved open → handed-off`. */
export function cardAction(e: CardEvent): string {
  switch (e.op) {
    case "create":
      return `filed as ${e.to}`;
    case "move":
      return `moved ${e.from} → ${e.to}`;
    case "comment":
      return `commented${e.recipients ? ` to ${e.recipients.map((r) => (r === "owner" ? "you" : r)).join(", ")}` : ""}`;
    case "update":
      return e.fields && e.fields.length > 1 ? `edited ${e.fields.length} fields` : `edited ${e.fields?.[0] ?? "the card"}`;
    case "checklist":
      return "changed the checklist";
    case "external":
      return e.to ? `moved ${e.from ? `${e.from} → ` : "to "}${e.to} in the card files` : "edited the card file";
  }
}

const DONE: Record<string, string> = { start: "started", restart: "restarted", stop: "stopped", run: "ran", hold: "held", release: "released" };
const RUN: Record<string, string> = { queued: "was asked to run it", taken: "started the run", done: "finished the run", ended: "closed before the run ended", skipped: "run skipped" };

export function buildActivity(
  src: { events: CardEvent[]; envs: EnvView[]; schedules: ScheduleView[]; notices: Notice[] },
  limit: number,
): ActivityItem[] {
  const items: ActivityItem[] = src.events.map((e) => ({
    kind: "card",
    at: e.at,
    actor: e.actor,
    action: cardAction(e),
    detail: e.note || (e.fields && e.fields.length > 1 ? e.fields.join(", ") : undefined),
    tone: e.op === "comment" && e.actor !== "owner" && e.recipients?.includes("owner") ? "warn" : "info",
    ref: e.id,
  }));
  for (const env of src.envs) {
    for (const r of env.recent) {
      const failed = r.state === "failed";
      const what = r.target ? ` ${r.target}` : "";
      const line = r.result.split("\n")[0]!;
      // A result may open by naming itself: `dev restart for implementer#1: READY`.
      const own = line.startsWith(`${env.copy} ${r.action}`) ? line.indexOf(": ") : -1;
      items.push({
        kind: "env",
        at: r.at,
        actor: r.by.join(", "),
        action: failed ? `could not ${r.action}${what}` : `${DONE[r.action] ?? r.action}${what || (r.action === "run" ? "" : " it")}`,
        detail: (own < 0 ? line : line.slice(own + 2)) || undefined,
        tone: failed ? "fail" : "info",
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
        action: RUN[run.outcome] ?? run.outcome,
        detail: run.detail,
        tone: run.outcome === "skipped" || run.outcome === "ended" ? "fail" : "info",
        ref: s.id,
      });
    }
  }
  const pings = new Set(src.events.filter((e) => e.op === "comment" && e.recipients?.includes("owner")).map((e) => `${e.actor} on ${e.id}`));
  for (const n of src.notices) {
    if (n.kind !== "owner-ping" && n.kind !== "stuck" && n.kind !== "wake") continue;
    // The comment itself is listed under its card.
    if (n.kind === "owner-ping" && pings.has(n.title)) continue;
    items.push({ kind: "notice", at: n.at, actor: "", action: n.title, detail: n.text, tone: n.kind === "wake" ? "fail" : "warn" });
  }
  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return items.slice(0, limit);
}

/** Items (newest first) by what they are about, the subject with the newest item first. */
export function groupActivity<T extends ActivityItem>(items: T[], scope: (item: T) => string = () => ""): ActivityGroup<T>[] {
  const groups = new Map<string, ActivityGroup<T>>();
  for (const item of items) {
    const key = `${scope(item)}:${item.kind}:${item.ref ?? item.action}`;
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { key, latest: item, lines: [] }));
    const last = group.lines.at(-1);
    if (last && last.item.actor === item.actor && last.item.action === item.action) last.count++;
    else group.lines.push({ item, count: 1 });
  }
  return [...groups.values()];
}
