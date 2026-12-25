// What team_card_get prints: the card as compact text instead of JSON.
import type { Card, ChecklistItem } from "../workflow/types.ts";

/** Newest comments printed in full; older ones get one line each. */
const FULL_COMMENTS = 3;
const SHORT = 150;

export function checklistLine(item: ChecklistItem): string {
  const state = item.todo ? (item.done ? "done" : "to implement") : item.owner ? "not to build" : "waits for owner";
  return `${item.id} [${state}] ${item.text}`;
}

export function cardText(card: Card, allComments: boolean): string {
  const { id, title, status, severity, by, at, note, assignee, flow, checklist = [], comments = [], actors: _actors, startedAt, ...fields } = card;
  const facts = [status, severity, flow && `flow ${flow}`, assignee && `@${assignee}`, `by ${by} ${at}`, startedAt && `started ${startedAt}`];
  const out = [`${id} · ${title}`, facts.filter(Boolean).join(" · ")];
  if (note) out.push(`note: ${note}`);
  if (checklist.length) out.push("", "checklist:", ...checklist.map(checklistLine));
  const entries = Object.entries(fields);
  if (entries.length) out.push("", ...entries.map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`));
  if (comments.length) {
    out.push("", `comments (${comments.length}):`);
    const full = allComments ? 0 : comments.length - FULL_COMMENTS;
    comments.forEach((c, i) => {
      const to = c.to?.length ? ` → ${c.to.join(", ")}` : "";
      const flat = c.text.replace(/\s+/g, " ");
      const text = i >= full ? c.text : flat.length > SHORT ? `${flat.slice(0, SHORT)}…` : flat;
      out.push(`- ${c.by}${c.byInstance ? `#${c.byInstance}` : ""} ${c.at}${to}: ${text}`);
    });
    if (full > 0) out.push(`(older comments shortened; comments: "all" prints them)`);
  }
  return out.join("\n");
}
