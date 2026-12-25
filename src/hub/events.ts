// Card history: every card write the hub makes (and every status change it notices made outside it) as one line of
// <stateDir>/events.jsonl, indexed by card id in memory.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export interface CardEvent {
  at: string;
  /** Label of the acting session (`implementer#2`, `owner`), or the card's `by` for external changes. */
  actor: string;
  op: "create" | "move" | "comment" | "update" | "checklist" | "external";
  id: string;
  from?: string;
  to?: string;
  note?: string;
  fields?: string[];
  recipients?: string[];
}

const RECENT = 500;

export class EventLog {
  private byId = new Map<string, CardEvent[]>();
  /** The last RECENT events in chronological order, for the activity feed. */
  private latest: CardEvent[] = [];
  private lastByActor = new Map<string, CardEvent>();

  constructor(private readonly file?: string) {
    if (!file || !existsSync(file)) return;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        this.index(JSON.parse(line) as CardEvent);
      } catch {
        // torn line
      }
    }
  }

  private index(event: CardEvent): void {
    const list = this.byId.get(event.id);
    if (list) list.push(event);
    else this.byId.set(event.id, [event]);
    this.latest.push(event);
    if (this.latest.length > 2 * RECENT) this.latest = this.latest.slice(-RECENT);
    this.lastByActor.set(event.actor, event);
  }

  append(event: CardEvent): void {
    this.index(event);
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, JSON.stringify(event) + "\n");
  }

  /** Newest first. */
  history(id: string): CardEvent[] {
    return [...(this.byId.get(id) ?? [])].reverse();
  }

  /** The newest `limit` events across all cards, newest first (at most RECENT). */
  recent(limit: number): CardEvent[] {
    const out: CardEvent[] = [];
    const stop = Math.max(0, this.latest.length - Math.min(limit, RECENT));
    for (let i = this.latest.length - 1; i >= stop; i--) out.push(this.latest[i]!);
    return out;
  }

  /** The newest event a label (`implementer#2`, `owner`) made. */
  lastBy(actor: string): CardEvent | undefined {
    return this.lastByActor.get(actor);
  }
}
