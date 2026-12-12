// Durable role inbox: messages and wake-ups survive hub and session restarts until a session acks them.
// <stateDir>/inbox.jsonl holds every item, <stateDir>/acks.jsonl every ack; pending = items without an ack.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { DeliveryKind } from "../shared/protocol.ts";
import { isoNow } from "../shared/time.ts";
import type { Session, Sessions } from "./sessions.ts";

export interface InboxItem {
  id: string;
  at: string;
  /** `instance` set: only that instance takes it (kept until it registers). Unset: any instance of the role. */
  to: { role: string; instance?: number };
  kind: DeliveryKind;
  content: string;
  card?: string;
}

const COMPACT_OVER = 5000;
const KEEP_ACKED = 500;

function readLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const out: T[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      // A torn last line (crash mid-append) is dropped.
    }
  }
  return out;
}

export class Inbox {
  private pending = new Map<string, InboxItem>();
  /** Pool item id → key of the session it is assigned to. */
  private assigned = new Map<string, string>();

  constructor(
    private readonly sessions: Sessions,
    private readonly files?: { inbox: string; acks: string },
  ) {
    if (!files) return;
    mkdirSync(dirname(files.inbox), { recursive: true });
    const items = readLines<InboxItem>(files.inbox);
    const acked = new Set(readLines<{ id: string }>(files.acks).map((a) => a.id));
    for (const item of items) if (!acked.has(item.id)) this.pending.set(item.id, item);
    if (items.length > COMPACT_OVER) {
      const keep = [...items.filter((i) => acked.has(i.id)).slice(-KEEP_ACKED), ...this.pending.values()];
      writeFileSync(files.inbox, keep.map((i) => JSON.stringify(i) + "\n").join(""));
    }
  }

  enqueue(input: Omit<InboxItem, "id" | "at">): InboxItem {
    const item: InboxItem = { id: randomUUID(), at: isoNow(), ...input };
    this.pending.set(item.id, item);
    if (this.files) appendFileSync(this.files.inbox, JSON.stringify(item) + "\n");
    this.deliver(item);
    return item;
  }

  /** Who gets the item now: its instance, or the best live session of the role (idle, fewest pending, lowest instance). */
  private deliver(item: InboxItem): Session | undefined {
    if (item.to.instance !== undefined) {
      const target = this.sessions.instance(item.to.role, item.to.instance);
      if (target) this.sessions.wake(target);
      return target;
    }
    const candidates = this.sessions.ofRole(item.to.role);
    if (!candidates.length) return undefined;
    const score = (s: Session) => [s.busy ? 1 : 0, this.forSession(s).length, s.instance];
    candidates.sort((a, b) => {
      const [x, y] = [score(a), score(b)];
      return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
    });
    const target = candidates[0]!;
    this.assigned.set(item.id, target.key);
    this.sessions.wake(target);
    return target;
  }

  /** Re-places pool items whose session is gone (or never had one). */
  rebalance(): void {
    for (const item of this.pending.values()) {
      if (item.to.instance !== undefined) continue;
      const key = this.assigned.get(item.id);
      if (key && this.sessions.all().some((s) => s.key === key)) continue;
      this.assigned.delete(item.id);
      this.deliver(item);
    }
  }

  /** Items the session may take now, oldest first. Unassigned pool items of its role are claimed by it. */
  forSession(session: Session): InboxItem[] {
    const out: InboxItem[] = [];
    for (const item of this.pending.values()) {
      if (item.to.role !== session.role) continue;
      if (item.to.instance !== undefined) {
        if (item.to.instance === session.instance) out.push(item);
        continue;
      }
      const key = this.assigned.get(item.id);
      if (key === session.key) out.push(item);
    }
    return out;
  }

  /** Claims unassigned pool items of the session's role, then returns its items. */
  take(session: Session): InboxItem[] {
    for (const item of this.pending.values()) {
      if (item.to.role === session.role && item.to.instance === undefined && !this.assigned.has(item.id)) {
        this.assigned.set(item.id, session.key);
      }
    }
    return this.forSession(session);
  }

  ack(session: Session, ids: string[]): void {
    const lines: string[] = [];
    for (const id of ids) {
      if (!this.pending.delete(id)) continue;
      this.assigned.delete(id);
      lines.push(JSON.stringify({ id, sessionId: session.sessionId, instance: session.instance, at: isoNow() }) + "\n");
    }
    if (this.files && lines.length) appendFileSync(this.files.acks, lines.join(""));
  }

  pendingForRole(role: string): number {
    let n = 0;
    for (const item of this.pending.values()) if (item.to.role === role) n++;
    return n;
  }

  all(): InboxItem[] {
    return [...this.pending.values()];
  }
}
