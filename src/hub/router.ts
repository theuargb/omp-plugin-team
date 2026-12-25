// Wake router: turns card changes into inbox items for the role that acts next, and comment pings into pings.
// Keeps the last seen state per card in <stateDir>/router.json; without that file the first tick is a silent baseline.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { OWNER } from "../config/load.ts";
import type { CompiledConfig } from "../config/schema.ts";
import type { DeliveryKind } from "../shared/protocol.ts";
import { nextOwner, parseRecipient, waitsFor } from "../workflow/engine.ts";
import type { Card, Comment } from "../workflow/types.ts";
import type { Inbox } from "./inbox.ts";
import type { Sessions } from "./sessions.ts";

interface Snapshot {
  states: Record<string, string>;
  comments: Record<string, number>;
  /** Card id → what it waits for (`waitsFor`); absent in snapshots written before dependencies. */
  blocked?: Record<string, string[]>;
}

const MAX_TEXT = 600;

function oneLine(text: unknown): string {
  const flat = String(text ?? "").replace(/\r?\n/g, " ⏎ ");
  return flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT)}…` : flat;
}

/** What the router watches per card: a change wakes the next owner. */
export const stateKey = (card: Card) => `${card.status}@${card.at}@${card.assignee ?? ""}`;

export const cardLine = (c: Card) => `- ${c.id} ${c.status} ← ${c.by} ${c.at} · ${c.severity ?? "–"} · ${c.title}${c.note ? ` — ${c.note}` : ""}`;

export class Router {
  private snapshot: Snapshot | undefined;

  constructor(private readonly file?: string) {
    if (file && existsSync(file)) {
      try {
        this.snapshot = JSON.parse(readFileSync(file, "utf8")) as Snapshot;
      } catch {
        this.snapshot = undefined;
      }
    }
  }

  /**
   * Enqueues what changed since the last tick; returns the number of inbox items created. `observe` sees every card
   * whose state key changed (new cards included) once a baseline exists.
   */
  tick(
    config: CompiledConfig,
    cards: Card[],
    sessions: Sessions,
    inbox: Inbox,
    observe?: (card: Card, previous: string | undefined) => void,
  ): number {
    const next: Snapshot = { states: {}, comments: {}, blocked: {} };
    const byId = new Map(cards.map((c) => [c.id, c]));
    const groups = new Map<string, { role: string; instance?: number; kind: DeliveryKind; lines: string[]; card?: string }>();
    const add = (role: string, instance: number | undefined, kind: DeliveryKind, line: string, card: string) => {
      const key = `${role}#${instance ?? ""}:${kind}`;
      const group = groups.get(key) ?? { role, instance, kind, lines: [] };
      group.lines.push(line);
      group.card = group.lines.length === 1 ? card : undefined;
      groups.set(key, group);
    };
    /** The instance that last acted for `role` on the card, if it is live; else the role pool. */
    const stickyInstance = (card: Card, role: string) => {
      const n = card.actors?.[role];
      return n !== undefined && sessions.instance(role, n) ? n : undefined;
    };

    const seen = this.snapshot;
    for (const card of cards) {
      const state = stateKey(card);
      next.states[card.id] = state;
      const comments: Comment[] = Array.isArray(card.comments) ? card.comments : [];
      next.comments[card.id] = comments.length;
      const waiting = waitsFor(config, card, byId);
      if (waiting.length) next.blocked![card.id] = waiting;
      if (!seen) continue;

      for (const comment of comments.slice(seen.comments[card.id] ?? 0)) {
        for (const target of Array.isArray(comment.to) ? comment.to : []) {
          let to: { role: string; instance?: number };
          try {
            to = parseRecipient(config, target);
          } catch {
            continue;
          }
          if (to.role === OWNER || !config.roles.has(to.role)) continue;
          if (to.instance === undefined ? to.role === comment.by : to.role === comment.by && to.instance === comment.byInstance) continue;
          const instance = to.instance ?? stickyInstance(card, to.role);
          add(to.role, instance, "ping", `- ${card.id} · ${card.title} — ${comment.by} ${comment.at}: ${oneLine(comment.text)}`, card.id);
        }
      }

      // A card waiting on dependencies or the owner's tick wakes nobody; the tick the last one clears wakes its next owner.
      const changed = seen.states[card.id] !== state;
      if (changed) observe?.(card, seen.states[card.id]);
      if (waiting.length) continue;
      const cleared = seen.blocked?.[card.id];
      if (!changed && !cleared) continue;
      const owner = nextOwner(config, card);
      if (!owner || (changed && card.by === owner.role)) continue;
      // The hub hands a seeded role its cards one by one (Hub.handOut).
      if (owner.delivery === "wake" && config.roles.get(owner.role)?.seed) continue;
      const dependencies = cleared?.filter((id) => id !== OWNER);
      const why = [dependencies?.length && `dependency cleared: ${dependencies.join(", ")}`, cleared?.includes(OWNER) && "ticked by the owner"].filter(Boolean);
      const line = why.length ? `${cardLine(card)} (${why.join("; ")})` : cardLine(card);
      add(owner.role, stickyInstance(card, owner.role), owner.delivery, line, card.id);
    }

    const dir = config.trackerDir;
    for (const g of groups.values()) {
      const content =
        g.kind === "ping"
          ? `[cards] Pings for you:\n${g.lines.join("\n")}\nAnswer with team_card_comment (to = its author) or act per your prompt; a ping is not a task assignment.`
          : g.kind === "queue"
            ? `[cards] Fixed cards to verify on your next run (${dir}):\n${g.lines.join("\n")}`
            : `[cards] These cards now wait on you (${dir}):\n${g.lines.join("\n")}\nAct on them per your prompt. A message about the same card is the same task, not a second one.`;
      inbox.enqueue({ to: { role: g.role, instance: g.instance }, kind: g.kind, content, card: g.card, from: "cards" });
    }

    this.snapshot = next;
    if (this.file) writeFileSync(this.file, JSON.stringify(next) + "\n");
    return groups.size;
  }
}
