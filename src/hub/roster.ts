// Which omp session each role instance resumes (`omp-team start`, the board's Resume, scheduled runs). One omp
// session belongs to one slot; the last session that bound a slot owns it. The slot's earlier sessions are kept for
// the team chat's history.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isoNow } from "../shared/time.ts";

export interface RosterEntry {
  role: string;
  instance: number;
  sessionId: string;
  at: string;
  /** The working directory the session was bound in (absent: the team root). */
  cwd?: string;
  /** Cards this context worked (absent: a session from before contexts were counted, or an adopted one). */
  cards?: string[];
}

interface SlotSession {
  sessionId: string;
  at: string;
  cwd?: string;
  cards?: string[];
}

/** Without `sessionId` the slot only has history (its session was forgotten or moved to another slot). */
type Stored = Record<string, Partial<SlotSession> & { previous?: SlotSession[] }>;

const KEEP_PREVIOUS = 20;

const slot = (role: string, instance: number) => `${role}#${instance}`;

export class Roster {
  private entries: Stored = {};

  constructor(private readonly file?: string) {
    if (!file || !existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) this.entries = raw as Stored;
    } catch (error) {
      console.error(`roster: ${file} unreadable, starting empty: ${(error as Error).message}`);
    }
  }

  get(role: string, instance: number): RosterEntry | undefined {
    const e = this.entries[slot(role, instance)];
    return e?.sessionId && e.at ? { role, instance, sessionId: e.sessionId, at: e.at, cwd: e.cwd, ...(e.cards && { cards: e.cards }) } : undefined;
  }

  /** `fresh`: a session new to the slot starts with no cards worked (seeded roles). */
  set(role: string, instance: number, sessionId: string, cwd?: string, fresh = false): void {
    const key = slot(role, instance);
    let changed = false;
    for (const [k, e] of Object.entries(this.entries)) {
      if (k !== key && e.sessionId === sessionId) {
        if (e.previous) this.entries[k] = { previous: e.previous };
        else delete this.entries[k];
        changed = true;
      }
    }
    const entry = this.entries[key];
    if (entry?.sessionId !== sessionId || (cwd !== undefined && entry.cwd !== cwd)) {
      const same = entry?.sessionId === sessionId;
      const previous = same ? entry.previous : retired(entry)?.filter((s) => s.sessionId !== sessionId);
      const cards = same ? entry.cards : fresh ? [] : undefined;
      this.entries[key] = { sessionId, at: (same && entry.at) || isoNow(), ...(cwd !== undefined && { cwd }), ...(cards && { cards }), ...(previous?.length && { previous }) };
      changed = true;
    }
    if (changed) this.save();
  }

  /** The slot's current context works `id`. */
  addCard(role: string, instance: number, id: string): void {
    const cards = this.entries[slot(role, instance)]?.cards;
    if (!cards || cards.includes(id)) return;
    cards.push(id);
    this.save();
  }

  forget(role: string, instance: number): boolean {
    const key = slot(role, instance);
    const entry = this.entries[key];
    if (!entry?.sessionId) return false;
    this.entries[key] = { previous: retired(entry) };
    this.save();
    return true;
  }

  all(): RosterEntry[] {
    return this.slots()
      .flatMap(({ role, instance }) => this.get(role, instance) ?? [])
      .sort((a, b) => a.role.localeCompare(b.role) || a.instance - b.instance);
  }

  /** Every session a slot ever ran, current and earlier. */
  history(): RosterEntry[] {
    return this.slots().flatMap(({ key, role, instance }) => (retired(this.entries[key]) ?? []).map((s) => ({ role, instance, ...s })));
  }

  private slots(): { key: string; role: string; instance: number }[] {
    return Object.keys(this.entries).map((key) => {
      const at = key.lastIndexOf("#");
      return { key, role: key.slice(0, at), instance: Number(key.slice(at + 1)) };
    });
  }

  private save(): void {
    if (this.file) writeFileSync(this.file, JSON.stringify(this.entries, null, 1) + "\n");
  }
}

/** The slot's sessions once its current one is no longer current, oldest first. */
function retired(entry: Stored[string] | undefined): SlotSession[] | undefined {
  if (!entry?.sessionId || !entry.at) return entry?.previous;
  const { sessionId, at, cwd, cards } = entry;
  return [...(entry.previous ?? []), { sessionId, at, ...(cwd !== undefined && { cwd }), ...(cards && { cards }) }].slice(-KEEP_PREVIOUS);
}
