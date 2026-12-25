// Text views of environment copies for agents (team_env) and the CLI. Dependency-free: the omp extension imports it.
import type { EnvView } from "./types.ts";

export const hhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** `qa, business` */
export const names = (list: { label: string }[]) => list.map((r) => r.label).join(", ");

/** `dev  web running pid 12 api starting  http://…  serving implementer#1@abc123+dirty  hold qa: … until 14:05  queue 1` */
export function envLine(v: EnvView): string {
  const parts = [v.copy, v.services.map((s) => `${s.name} ${s.phase}${s.pid ? ` pid ${s.pid}` : ""}`).join(" ")];
  if (v.url) parts.push(v.url);
  const waiting = v.queue.find((q) => q.state === "waiting");
  if (v.source) {
    const still = waiting && v.services.some((s) => s.phase === "running") ? "still " : "";
    parts.push(`${still}serving ${v.source.label}@${v.source.commit}${v.source.dirty ? "+dirty" : ""}`);
  }
  if (waiting) parts.push(`${waiting.action}${waiting.target ? ` ${waiting.target}` : ""} from ${waiting.from} waiting for a slot`);
  if (v.hold) {
    const { holders, reason, until, turn } = v.hold;
    parts.push(`${turn ? `turn of ${names(holders)}` : `hold ${names(holders)}: ${reason}`} until ${hhmm(until)}`);
  }
  if (v.queue.length) parts.push(`queue ${v.queue.length}`);
  return parts.join("  ");
}

/** One copy in detail: services, tasks, queue, recent operations, what the viewer may do. */
export function envDetail(v: EnvView): string {
  const out = [envLine(v)];
  if (v.description) out.push(v.description);
  out.push("", "Services:");
  for (const s of v.services) {
    const needs = s.dependsOn.length ? ` (needs ${s.dependsOn.join(", ")})` : "";
    out.push(`- ${s.name}${needs}: ${s.phase}${s.pid ? ` pid ${s.pid}` : ""}${s.since ? ` since ${hhmm(s.since)}` : ""}${s.detail ? ` — ${s.detail}` : ""}`);
  }
  if (v.tasks.length) {
    out.push("", "Tasks:");
    for (const t of v.tasks) {
      const last = t.last ? ` (last ${hhmm(t.last.at)}: ${t.last.ok ? "ok" : `failed${t.last.exitCode !== undefined ? ` exit ${t.last.exitCode}` : ""}`})` : "";
      out.push(`- ${t.name}${t.description ? ` — ${t.description}` : ""}${last}`);
    }
  }
  if (v.queue.length) {
    out.push("", "Queue:");
    for (const q of v.queue) {
      out.push(`- ${q.id} ${q.action}${q.target ? ` ${q.target}` : ""} from ${q.from} by ${q.by.join(", ")}: ${q.state}${q.progress ? ` — ${q.progress}` : ""}`);
    }
  }
  if (v.recent.length) {
    out.push("", "Recent:");
    for (const r of v.recent) out.push(`- ${hhmm(r.at)} ${r.action}${r.target ? ` ${r.target}` : ""} by ${r.by.join(", ")}: ${r.state} — ${r.result.split("\n")[0]}`);
  }
  out.push("", `You may: ${v.may ? v.may.join(", ") || "status and logs only" : "everything (owner)"}`);
  return out.join("\n");
}
