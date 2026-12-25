// The team chat: messages between the owner and the agents (<stateDir>/chat.jsonl) merged by time with what every
// agent said and edited in its own session (read from the omp session files, only as far back as a page needs).
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { getSessionsDir } from "@oh-my-pi/pi-utils/dirs";
import { Mutex } from "../shared/mutex.ts";
import type { InboxItem } from "./inbox.ts";
import { Transcript, type TranscriptItem, type Turn } from "./transcript.ts";

export interface ChatMessage {
  id: string;
  /** ISO, with milliseconds. */
  at: string;
  /** Labels: `implementer#2`, `owner`. */
  from: string;
  to: string[];
  text: string;
  card?: string;
  /** The inbox item of each recipient; none for the owner. */
  items: { to: string; id: string }[];
}

export type ChatItem =
  | ({ kind: "message" } & ChatMessage)
  | { kind: "turn"; id: string; at: string; from: string; turn: Turn }
  /** Typed by the owner into the session itself. */
  | { kind: "terminal"; id: string; at: string; to: string; text: string };

export interface ChatPage {
  /** Oldest first. */
  items: ChatItem[];
  /** Pass as `before` for the page before this one; absent at the start of the history. */
  before?: number;
  /** Sessions whose history could not be read. */
  failed: { label: string; error: string }[];
}

/** One omp session of a crew slot. */
export interface ChatSource {
  label: string;
  sessionId: string;
  cwd: string;
  /** Its own start in milliseconds: a forked context repeats its seed's turns, which are older. */
  from?: number;
}

/** A message inbox item (as it is delivered to the agent) back to the message the sender wrote. */
function fromInbox(item: InboxItem, toLabel: string): ChatMessage {
  const [head = "", ...rest] = item.content.split("\n");
  const m = /^\[team\] (.+?) → .+?: (.*)$/.exec(head);
  const text = [m?.[2] ?? head, ...rest.slice(0, -1)].join("\n");
  const suffix = item.card ? ` (card ${item.card})` : "";
  return {
    id: item.id,
    at: new Date(item.at).toISOString(),
    from: item.from ?? m?.[1] ?? "hub",
    to: [toLabel],
    text: suffix && text.endsWith(suffix) ? text.slice(0, -suffix.length) : text,
    card: item.card,
    items: [{ to: toLabel, id: item.id }],
  };
}

export class ChatLog {
  /** Oldest first. */
  readonly messages: ChatMessage[] = [];

  /** `inbox`: the messages kept before the chat existed, taken over once. */
  constructor(
    private readonly file: string | undefined,
    inbox: () => { item: InboxItem; to: string }[],
  ) {
    if (!file) return;
    if (!existsSync(file)) {
      this.messages = inbox().map(({ item, to }) => fromInbox(item, to));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, this.messages.map((m) => JSON.stringify(m) + "\n").join(""));
      return;
    }
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      try {
        this.messages.push(JSON.parse(line) as ChatMessage);
      } catch {
        // torn line
      }
    }
  }

  append(input: Omit<ChatMessage, "id" | "at">): ChatMessage {
    const message = { id: randomUUID(), at: new Date().toISOString(), ...input };
    this.messages.push(message);
    if (this.file) appendFileSync(this.file, JSON.stringify(message) + "\n");
    return message;
  }
}

/** omp's file of a session id: `<sessions>/<cwd bucket>/<start>_<id>.jsonl`. (omp's own lookup module takes seconds to load.) */
export async function locateSession(sessionId: string): Promise<string | undefined> {
  if (!/^[\w-]+$/.test(sessionId)) return undefined;
  const files = new Bun.Glob(`*/*_${sessionId}.jsonl`).scan({ cwd: getSessionsDir(), absolute: true });
  for await (const path of files) return path;
  return undefined;
}

const MAX_PAGE = 200;

export class ChatFeed {
  private readonly transcripts = new Map<string, Transcript>();
  /** Requests share the transcripts' read positions. */
  private readonly mutex = new Mutex();

  constructor(
    private readonly root: string,
    private readonly log: ChatLog,
    private readonly sources: () => ChatSource[],
    private readonly locate: (sessionId: string) => Promise<string | undefined>,
  ) {}

  /**
   * The newest `limit` items, of those older than `before`; with `since`, instead everything from that moment on.
   * Both are milliseconds.
   */
  page(query: { limit: number; before?: number; since?: number }): Promise<ChatPage> {
    return this.mutex.run(async () => {
      const limit = Math.min(MAX_PAGE, Math.max(1, Math.floor(query.limit) || 1));
      const { before = Number.POSITIVE_INFINITY, since } = query;
      const failed: ChatPage["failed"] = [];
      const open: { source: ChatSource; transcript: Transcript }[] = [];
      const read = async (source: ChatSource, fn: () => Promise<void>) => {
        try {
          await fn();
        } catch (error) {
          failed.push({ label: source.label, error: (error as Error).message });
        }
      };
      await Promise.all(
        this.sources().map((source) =>
          read(source, async () => {
            const transcript = await this.transcript(source);
            if (transcript) open.push({ source, transcript });
          }),
        ),
      );
      for (;;) {
        const items = [
          ...this.log.messages.map((m) => ({ at: Date.parse(m.at), item: { kind: "message", ...m } as ChatItem })),
          ...open.flatMap(({ source, transcript }) =>
            transcript.items().flatMap((i) => (source.from !== undefined && i.at < source.from ? [] : [{ at: i.at, item: chatItem(source, i) }])),
          ),
        ]
          .filter((i) => i.at < before && (since === undefined || i.at >= since))
          .sort((a, b) => a.at - b.at);
        // Items of one moment stay on one page, else the next page would skip them.
        const cutoff = since ?? items.at(-limit)?.at ?? Number.NEGATIVE_INFINITY;
        const behind = open.filter(({ source, transcript }) => transcript.horizon >= cutoff && !transcript.complete && !failed.some((f) => f.label === source.label));
        if (behind.length) {
          await Promise.all(behind.map(({ source, transcript }) => read(source, () => transcript.extend())));
          continue;
        }
        const page = items.filter((i) => i.at >= cutoff);
        const more = page.length < items.length || open.some(({ transcript }) => !transcript.complete);
        return { items: page.map((i) => i.item), before: since === undefined && more ? page[0]?.at : undefined, failed };
      }
    });
  }

  /** The session's transcript, up to date; undefined while omp has written no file for it. */
  private async transcript(source: ChatSource): Promise<Transcript | undefined> {
    const known = this.transcripts.get(source.sessionId);
    if (known && (await known.refresh())) return known;
    this.transcripts.delete(source.sessionId);
    const path = await this.locate(source.sessionId);
    if (!path) return undefined;
    const transcript = new Transcript(path, source.cwd, this.root);
    if (!(await transcript.refresh())) return undefined;
    this.transcripts.set(source.sessionId, transcript);
    return transcript;
  }
}

function chatItem(source: ChatSource, item: TranscriptItem): ChatItem {
  const at = new Date(item.at).toISOString();
  if (item.kind === "terminal") return { kind: "terminal", id: item.id, at, to: source.label, text: item.text };
  return { kind: "turn", id: item.id, at, from: source.label, turn: item.turn };
}
