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
  /** Sender label (`implementer#2`, `owner`), or `cards` / `schedule` / `env` for hub-made items; unset on old items. */
  from?: string;
}

export interface Taken {
  instance: number;
  at: string;
}

const COMPACT_OVER = 5000;
const KEEP_ACKED = 500;
/** Items kept for the board's message lane, acked or not. */
const RECENT_ITEMS = 100;

export function readLines<T>(path: string): T[] {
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
  /** The newest RECENT_ITEMS items, oldest first, and who took (acked) them. */
  private recent: InboxItem[] = [];
  private taken = new Map<string, Taken>();
  /** Item id → key of the session that was handed it and has not acked it yet. */
  private offered = new Map<string, string>();

  /**
   * `onStranded`: an item was placed (enqueue, rebalance) with no live session to take it. `isPaused`: the slot's
   * session takes nothing now.
   */
  constructor(
    private readonly sessions: Sessions,
    private readonly files?: { inbox: string; acks: string },
    private readonly onStranded?: (item: InboxItem) => void,
    private readonly isPaused: (slot: { role: string; instance: number }) => boolean = () => false,
  ) {
    if (!files) return;
    mkdirSync(dirname(files.inbox), { recursive: true });
    const items = readLines<InboxItem>(files.inbox);
    const acks = readLines<{ id: string; instance?: number; at?: string }>(files.acks);
    const acked = new Set(acks.map((a) => a.id));
    for (const item of items) if (!acked.has(item.id)) this.pending.set(item.id, item);
    this.recent = items.slice(-RECENT_ITEMS);
    const kept = new Set(this.recent.map((i) => i.id));
    for (const a of acks) if (kept.has(a.id) && a.instance !== undefined && a.at) this.taken.set(a.id, { instance: a.instance, at: a.at });
    if (items.length > COMPACT_OVER) {
      const keep = [...items.filter((i) => acked.has(i.id)).slice(-KEEP_ACKED), ...this.pending.values()];
      writeFileSync(files.inbox, keep.map((i) => JSON.stringify(i) + "\n").join(""));
    }
  }

  enqueue(input: Omit<InboxItem, "id" | "at">): InboxItem {
    const item: InboxItem = { id: randomUUID(), at: isoNow(), ...input };
    this.pending.set(item.id, item);
    this.recent.push(item);
    if (this.recent.length > RECENT_ITEMS) this.taken.delete(this.recent.shift()!.id);
    if (this.files) appendFileSync(this.files.inbox, JSON.stringify(item) + "\n");
    this.deliver(item);
    return item;
  }

  /**
   * Who gets the item now: its instance, or the best live session of the role that is not paused (idle, fewest pending,
   * lowest instance). With every live one paused it waits.
   */
  private deliver(item: InboxItem): Session | undefined {
    if (item.to.instance !== undefined) {
      const target = this.sessions.instance(item.to.role, item.to.instance);
      if (target) this.sessions.wake(target);
      else this.onStranded?.(item);
      return target;
    }
    const live = this.sessions.ofRole(item.to.role);
    if (!live.length) {
      this.onStranded?.(item);
      return undefined;
    }
    const candidates = live.filter((s) => !this.isPaused(s));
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

  /** Re-places pool items whose session is gone or paused (or never had one); reports items of a stopped instance as stranded. */
  rebalance(): void {
    for (const item of this.pending.values()) {
      if (item.to.instance !== undefined) {
        if (!this.sessions.instance(item.to.role, item.to.instance)) this.onStranded?.(item);
        continue;
      }
      const key = this.assigned.get(item.id);
      // What a paused session was already handed stays its own.
      if (key && this.sessions.all().some((s) => s.key === key && (!this.isPaused(s) || this.offered.get(item.id) === key))) continue;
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
    const items = this.forSession(session);
    for (const item of items) this.offered.set(item.id, session.key);
    return items;
  }

  ack(session: Session, ids: string[]): void {
    const lines: string[] = [];
    const at = isoNow();
    for (const id of ids) {
      if (!this.pending.delete(id)) continue;
      this.assigned.delete(id);
      this.offered.delete(id);
      if (this.recent.some((i) => i.id === id)) this.taken.set(id, { instance: session.instance, at });
      lines.push(JSON.stringify({ id, sessionId: session.sessionId, instance: session.instance, at }) + "\n");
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

  /** The recent items, newest first, with who took each one. */
  history(): { item: InboxItem; taken?: Taken }[] {
    const out: { item: InboxItem; taken?: Taken }[] = [];
    for (let i = this.recent.length - 1; i >= 0; i--) {
      const item = this.recent[i]!;
      out.push({ item, taken: this.taken.get(item.id) });
    }
    return out;
  }
}
