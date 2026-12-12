// Card history: every card write the hub makes (and every status change it notices made outside it) as one line of
// <stateDir>/events.jsonl, indexed by card id in memory.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export interface CardEvent {
  at: string;
  /** Label of the acting session (`implementer#2`, `owner`), or the card's `by` for external changes. */
  actor: string;
  op: "create" | "move" | "comment" | "update" | "external";
  id: string;
  from?: string;
  to?: string;
  note?: string;
  fields?: string[];
  recipients?: string[];
}

export class EventLog {
  private byId = new Map<string, CardEvent[]>();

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
}
