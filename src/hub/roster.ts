// Which omp session each role instance resumes (`omp-team start`, the board's Resume, scheduled runs). One omp
// session belongs to one slot; the last session that bound a slot owns it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isoNow } from "../shared/time.ts";

export interface RosterEntry {
  role: string;
  instance: number;
  sessionId: string;
  at: string;
  /** The working directory the session was bound in (absent: the team root). */
  cwd?: string;
}

type Stored = Record<string, { sessionId: string; at: string; cwd?: string }>;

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
    return e ? { role, instance, sessionId: e.sessionId, at: e.at, cwd: e.cwd } : undefined;
  }

  set(role: string, instance: number, sessionId: string, cwd?: string): void {
    const key = slot(role, instance);
    let changed = false;
    for (const [k, e] of Object.entries(this.entries)) {
      if (k !== key && e.sessionId === sessionId) {
        delete this.entries[k];
        changed = true;
      }
    }
    const entry = this.entries[key];
    if (entry?.sessionId !== sessionId || (cwd !== undefined && entry.cwd !== cwd)) {
      this.entries[key] = { sessionId, at: entry?.sessionId === sessionId ? entry.at : isoNow(), ...(cwd !== undefined && { cwd }) };
      changed = true;
    }
    if (changed) this.save();
  }

  forget(role: string, instance: number): boolean {
    const key = slot(role, instance);
    if (!(key in this.entries)) return false;
    delete this.entries[key];
    this.save();
    return true;
  }

  all(): RosterEntry[] {
    return Object.entries(this.entries)
      .map(([key, e]) => {
        const at = key.lastIndexOf("#");
        return { role: key.slice(0, at), instance: Number(key.slice(at + 1)), sessionId: e.sessionId, at: e.at, cwd: e.cwd };
      })
      .sort((a, b) => a.role.localeCompare(b.role) || a.instance - b.instance);
  }

  private save(): void {
    if (this.file) writeFileSync(this.file, JSON.stringify(this.entries, null, 1) + "\n");
  }
}
