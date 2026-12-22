// What an agent said and which files it changed, read from its omp session file (`<stem>.jsonl`) and change log
// (`<stem>/changes.jsonl`). Session files reach 100+ MB: both are read backwards in chunks, only as far as asked, and
// forwards from the last known end. The only file that knows omp's session format; lines it does not understand are skipped.
import { type FileHandle, open } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";

export interface FileEdit {
  /** Relative to the session's working directory; absolute outside it. */
  path: string;
  /** Relative to the team root, for files inside it. */
  source?: string;
  /** Unset when omp stored the edit outside the log. */
  added?: number;
  removed?: number;
  /** Changed only by shell commands or scripts (a rebase, a formatter), not by an edit of the agent. */
  byCommand: boolean;
}

export interface Turn {
  start: string;
  end: string;
  /** The session's newest entry is a tool call: running while the session is live and busy, else cut off. */
  open: boolean;
  /** The last non-empty text. */
  text: string;
  /** Every earlier text of the turn, complete. */
  notes: { at: string; text: string }[];
  error?: string;
  aborted?: boolean;
  /** Edited files, then the first files changed only by commands. */
  files: FileEdit[];
  /** How many files only commands changed. */
  commandFiles: number;
}

/** `at`: milliseconds; a turn's is its end. `text` of a terminal item: what the owner typed into the session. */
export type TranscriptItem = { id: string; at: number } & ({ kind: "turn"; turn: Turn } | { kind: "terminal"; text: string });

interface Entry {
  id: string;
  at: number;
  role: "assistant" | "user";
  text: string;
  stop?: string;
  error?: string;
}

interface Change {
  at: number;
  path: string;
  tool: string;
  added?: number;
  removed?: number;
}

const CHUNK = 1 << 20;
const NEWLINE = 10;
const HEAD_BYTES = 300;
const CHAT_LINE = /"message":\{"role":"(?:assistant|user)"/;
const DELIVERY = "[omp-team] Automated delivery";

/** Files changed only by commands a turn lists: one rebase touches thousands. */
const COMMAND_FILES = 50;

/** An append-only line file read from its end: `items` holds what the loaded range parsed to, oldest first. */
class TailFile<T> {
  items: T[] = [];
  /** The loaded range; both ends are line starts. */
  private from = 0;
  private to = 0;
  private ino?: number;

  constructor(
    readonly path: string,
    private readonly parse: (line: Buffer) => T | undefined,
  ) {}

  /** Everything before the loaded range is read. */
  get complete(): boolean {
    return this.from === 0;
  }

  /** Reads what was appended; starts over when the file was replaced or cut. False: there is no such file. */
  async refresh(): Promise<boolean> {
    let file: FileHandle;
    try {
      file = await open(this.path, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.items = [];
      this.from = this.to = 0;
      this.ino = undefined;
      return false;
    }
    try {
      const { ino, size } = await file.stat();
      if (ino !== this.ino || size < this.to) {
        this.items = [];
        this.ino = ino;
        this.from = this.to = await lastLineStart(file, size);
        return true;
      }
      while (this.to < size) {
        const bytes = await lines(file, this.to, size);
        if (!bytes.length) break;
        this.items.push(...this.parseLines(bytes));
        this.to += bytes.length;
      }
      return true;
    } finally {
      await file.close();
    }
  }

  /** Loads the chunk before the loaded range. */
  async extend(): Promise<void> {
    if (this.complete) return;
    const file = await open(this.path, "r");
    try {
      for (let size = CHUNK; ; size *= 2) {
        const start = Math.max(0, this.from - size);
        const bytes = await read(file, start, this.from);
        // A chunk that starts inside a line drops that part; a line longer than the chunk needs a bigger one.
        const cut = start === 0 ? 0 : bytes.indexOf(NEWLINE) + 1;
        if (start !== 0 && (cut === 0 || cut === bytes.length)) continue;
        this.items = [...this.parseLines(bytes.subarray(cut)), ...this.items];
        this.from = start + cut;
        return;
      }
    } finally {
      await file.close();
    }
  }

  private parseLines(bytes: Buffer): T[] {
    const out: T[] = [];
    for (let at = 0; at < bytes.length; ) {
      const end = bytes.indexOf(NEWLINE, at);
      const stop = end < 0 ? bytes.length : end;
      try {
        const item = this.parse(bytes.subarray(at, stop));
        if (item) out.push(item);
      } catch {
        // not a line of the format this reader knows
      }
      at = stop + 1;
    }
    return out;
  }
}

async function read(file: FileHandle, start: number, end: number): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(end - start);
  let filled = 0;
  while (filled < bytes.length) {
    const { bytesRead } = await file.read(bytes, filled, bytes.length - filled, start + filled);
    if (!bytesRead) break;
    filled += bytesRead;
  }
  return bytes.subarray(0, filled);
}

/** Whole lines from `start`, about a chunk of them; empty when only a torn last line is there. */
async function lines(file: FileHandle, start: number, size: number): Promise<Buffer> {
  for (let want = CHUNK; ; want *= 2) {
    const end = Math.min(size, start + want);
    const bytes = await read(file, start, end);
    const cut = bytes.lastIndexOf(NEWLINE) + 1;
    if (cut || end === size) return bytes.subarray(0, cut);
  }
}

async function lastLineStart(file: FileHandle, size: number): Promise<number> {
  for (let end = size; end > 0; end -= CHUNK) {
    const start = Math.max(0, end - CHUNK);
    const at = (await read(file, start, Math.min(end, size))).lastIndexOf(NEWLINE);
    if (at >= 0) return start + at + 1;
  }
  return 0;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((p: { type?: unknown; text?: unknown }) => p?.type === "text" && typeof p.text === "string")
    .map((p: { text: string }) => p.text)
    .join("\n\n")
    .trim();
}

/** Tool results and custom entries make up most of the file: only user and assistant lines are decoded. */
function parseEntry(line: Buffer): Entry | undefined {
  if (!CHAT_LINE.test(line.toString("latin1", 0, HEAD_BYTES))) return undefined;
  const entry = JSON.parse(line.toString("utf8"));
  if (entry.type !== "message") return undefined;
  const m = entry.message;
  const at = Date.parse(entry.timestamp);
  if (typeof entry.id !== "string" || Number.isNaN(at)) return undefined;
  const failed = m.stopReason === "error";
  return { id: entry.id, at, role: m.role, text: textOf(m.content), stop: m.stopReason, error: failed ? String(m.errorMessage ?? "the model request failed") : undefined };
}

function parseChange(line: Buffer): Change | undefined {
  const c = JSON.parse(line.toString("utf8"));
  if (c.type !== "change" || typeof c.at !== "number" || typeof c.path !== "string") return undefined;
  const change: Change = { at: c.at, path: c.path, tool: String(c.tool) };
  if (Array.isArray(c.edit)) {
    change.added = change.removed = 0;
    for (const [, removed, added] of c.edit as [number, number, string[]][]) {
      change.removed += removed;
      change.added += added.length;
    }
  }
  return change;
}

/** An error is no end: omp retries, and the turn goes on with the next assistant message. */
const endsTurn = (e: Entry) => e.role === "user" || (e.stop !== "toolUse" && e.stop !== "error");

export class Transcript {
  private readonly entries: TailFile<Entry>;
  private readonly changes: TailFile<Change>;
  private cached?: { entries: number; first?: Entry; changes: number; items: TranscriptItem[] };

  constructor(
    readonly path: string,
    private readonly cwd: string,
    private readonly root: string,
  ) {
    this.entries = new TailFile(path, parseEntry);
    this.changes = new TailFile(`${path.slice(0, -".jsonl".length)}/changes.jsonl`, parseChange);
  }

  /** Picks up what was appended. False: the session file is gone. */
  async refresh(): Promise<boolean> {
    if (!(await this.entries.refresh())) return false;
    await this.changes.refresh();
    if (!this.entries.items.length) await this.extend();
    else await this.reachChanges();
    return true;
  }

  /** The start of the session is loaded. */
  get complete(): boolean {
    return this.entries.complete;
  }

  /** Every item newer than this is loaded (milliseconds). */
  get horizon(): number {
    if (this.complete) return Number.NEGATIVE_INFINITY;
    const first = this.entries.items.findIndex(endsTurn);
    // No turn boundary yet: the newest entry's own turn is still incomplete.
    return this.entries.items.at(first < 0 ? -1 : first)?.at ?? Number.POSITIVE_INFINITY;
  }

  /** Loads older entries. */
  async extend(): Promise<void> {
    const before = this.entries.items.length;
    while (!this.complete && this.entries.items.length === before) await this.entries.extend();
    await this.reachChanges();
  }

  private async reachChanges(): Promise<void> {
    const horizon = this.horizon;
    while (!this.changes.complete && !((this.changes.items[0]?.at ?? Number.POSITIVE_INFINITY) <= horizon)) await this.changes.extend();
  }

  /** The complete loaded items, oldest first. */
  items(): TranscriptItem[] {
    const key = { entries: this.entries.items.length, first: this.entries.items[0], changes: this.changes.items.length };
    const c = this.cached;
    if (c && c.entries === key.entries && c.first === key.first && c.changes === key.changes) return c.items;
    const items = this.fold();
    this.cached = { ...key, items };
    return items;
  }

  private fold(): TranscriptItem[] {
    const entries = this.entries.items;
    const floor = this.horizon;
    let i = 0;
    if (!this.complete) {
      const boundary = entries.findIndex(endsTurn);
      if (boundary < 0) return [];
      // The boundary entry belongs to the part not loaded, unless it is a prompt: that stands alone.
      i = entries[boundary]!.role === "user" ? boundary : boundary + 1;
    }
    const out: TranscriptItem[] = [];
    let change = this.changes.items.findIndex((c) => c.at > floor);
    if (change < 0) change = this.changes.items.length;
    let turn: Entry[] = [];
    const close = () => {
      const last = turn.at(-1);
      if (!last) return;
      const open = last === entries.at(-1) && last.stop === "toolUse";
      const from = change;
      while (change < this.changes.items.length && (open || this.changes.items[change]!.at <= last.at)) change++;
      const files = this.files(this.changes.items.slice(from, change));
      const commandFiles = files.filter((f) => f.byCommand).length;
      const texts = turn.filter((e) => e.text);
      const text = texts.pop();
      // Only what the turn ended on: an error omp retried past is not one.
      if (text || last.error || files.length) {
        out.push({
          kind: "turn",
          id: turn[0]!.id,
          at: last.at,
          turn: {
            start: iso(turn[0]!.at),
            end: iso(last.at),
            open,
            text: text?.text ?? "",
            notes: texts.map((e) => ({ at: iso(e.at), text: e.text })),
            error: last.error,
            aborted: last.stop === "aborted" || undefined,
            files: files.slice(0, files.length - commandFiles + COMMAND_FILES),
            commandFiles,
          },
        });
      }
      turn = [];
    };
    for (; i < entries.length; i++) {
      const e = entries[i]!;
      if (e.role === "assistant") {
        turn.push(e);
        if (endsTurn(e)) close();
        continue;
      }
      close();
      if (e.text && !e.text.startsWith(DELIVERY) && !e.text.startsWith("<")) out.push({ kind: "terminal", id: e.id, at: e.at, text: e.text });
    }
    close();
    return out;
  }

  private files(changes: Change[]): FileEdit[] {
    const byPath = new Map<string, FileEdit>();
    for (const c of changes) {
      const byCommand = c.tool === "bash" || c.tool === "eval";
      const seen = byPath.get(c.path);
      if (!seen) {
        const inRoot = relative(this.root, c.path);
        const inCwd = relative(this.cwd, c.path);
        byPath.set(c.path, {
          path: outside(inCwd) ? c.path : inCwd,
          source: outside(inRoot) ? undefined : inRoot,
          added: c.added,
          removed: c.removed,
          byCommand,
        });
        continue;
      }
      seen.added = seen.added === undefined || c.added === undefined ? undefined : seen.added + c.added;
      seen.removed = seen.removed === undefined || c.removed === undefined ? undefined : seen.removed + c.removed;
      seen.byCommand &&= byCommand;
    }
    return [...byPath.values()].sort((a, b) => Number(a.byCommand) - Number(b.byCommand) || a.path.localeCompare(b.path));
  }
}

const outside = (path: string) => path.startsWith("..") || isAbsolute(path);
const iso = (ms: number) => new Date(ms).toISOString();
