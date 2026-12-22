// The team's group chat: what every agent said and which files it edited (one message per turn, from its omp session),
// the messages between agents and the owner, and the owner's message box. Opens at the newest message; older ones load
// while scrolling up.
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, FilePenIcon, MessagesSquareIcon, ReplyIcon } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { BoardData, ChatItem, CrewSlot, FileEdit, Turn } from "@/api.ts";
import { Button } from "@/components/ui/button";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
  useMessageScrollerScrollable,
} from "@/components/ui/message-scroller";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useProject } from "@/project.ts";
import { dayLabel } from "@/format.ts";
import { Elapsed, Time } from "@/shell/Time.tsx";
import { AskForm } from "./AskForm.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { PlayButton, chip, openSlot, slotInfo, slotStatus, tagInChat } from "./RoleTile.tsx";
import { chatKey, useChat } from "./useChat.ts";

const OWNER = "owner";

/** `all`, `messages` (without what agents say in their own sessions) or an agent's label. */
export type ChatFilter = string;

/** Items an agent's filter keeps: what it wrote and what went to it or its role. */
function passes(item: ChatItem, filter: ChatFilter): boolean {
  if (filter === "all") return true;
  if (filter === "messages") return item.kind !== "turn";
  const role = filter.split("#")[0]!;
  if (item.kind === "terminal") return item.to === filter;
  return item.from === filter || (item.kind === "message" && item.to.some((t) => t === filter || t === role));
}

export function TeamChat({ data, filter }: { data: BoardData; filter: ChatFilter }) {
  const project = useProject();
  const { page, error, retry, older, loadOlder } = useChat(project, data.who.sessions.some((s) => s.busy));
  const items = useMemo(() => page?.items.filter((i) => passes(i, filter)) ?? [], [page?.items, filter]);

  /** Each agent's newest turn: only that one can be running, or stopped on an error. */
  const newest = useMemo(() => {
    const out = new Map<string, string>();
    for (const i of page?.items ?? []) if (i.kind === "turn") out.set(i.from, chatKey(i));
    return out;
  }, [page?.items]);

  return (
    <section aria-label="Team chat" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {page ? (
        <MessageScrollerProvider key={filter} autoScroll defaultScrollPosition="end">
          <MessageScroller className="min-h-0 flex-1">
            <MessageScrollerViewport preserveScrollOnPrepend>
              {/* Not in the content: the scroller keeps the view in place only when a message is its first child. */}
              <Older page={page.before} older={older} load={loadOlder} />
              <MessageScrollerContent className="gap-0 px-4 pt-8 pb-3">
                {items.length === 0 && page.before === undefined && (
                  <div className="m-auto flex max-w-80 flex-col items-center gap-2 text-center text-sm text-muted-foreground">
                    <MessagesSquareIcon className="size-8 stroke-1" />
                    {filter === "all" ? "Nothing said yet. Tag an agent with @ below; what agents write and edit in their sessions shows up here." : "Nothing here with this filter."}
                  </div>
                )}
                {items.map((item, n) => {
                  const day = dayLabel(item.at);
                  const key = chatKey(item);
                  return (
                    <MessageScrollerItem key={key} messageId={key}>
                      {(n === 0 || dayLabel(items[n - 1]!.at) !== day) && (
                        <div className="flex items-center gap-3 py-3 text-xs font-medium text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">{day}</div>
                      )}
                      <Row data={data} item={item} newest={item.kind === "turn" && newest.get(item.from) === key} />
                    </MessageScrollerItem>
                  );
                })}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <Unread items={items} />
          </MessageScroller>
        </MessageScrollerProvider>
      ) : error ? (
        <div className="m-auto flex flex-col items-center gap-2 text-sm">
          <p className="text-fail">{error.message}</p>
          <Button size="sm" variant="outline" onClick={() => void retry()}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col justify-end gap-5 overflow-hidden px-4 py-3" aria-label="Loading the chat">
          {[24, 14, 32, 18].map((h, n) => (
            <div key={n} className="flex gap-3">
              <Skeleton className="size-8 shrink-0 rounded-lg" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="w-full max-w-xl" style={{ height: h * 4 }} />
              </div>
            </div>
          ))}
        </div>
      )}
      {page && error && <p className="shrink-0 px-4 py-1 text-xs text-fail">The chat could not refresh: {error.message}</p>}
      {page?.failed.map((f) => (
        <p key={f.label} className="shrink-0 px-4 py-1 text-xs text-warn">
          The history of {f.label} could not be read: {f.error}
        </p>
      ))}
      {data.asks.length > 0 && (
        <div className="flex max-h-[45%] shrink-0 flex-col gap-2 overflow-auto border-t px-4 py-3 text-[13px]">
          {data.asks.map((ask) => (
            <AskForm key={ask.id} ask={ask} />
          ))}
        </div>
      )}
      <ChatComposer key={project} data={data} />
    </section>
  );
}

/** At the top of the list: loads the page before once it comes near the view. */
function Older({ page, older, load }: { page?: number; older: { loading: boolean; error?: string }; load: () => Promise<void> }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || page === undefined || older.error) return;
    const root = el.closest("[data-slot=message-scroller-viewport]");
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && void load(), { root, rootMargin: "800px 0px 0px 0px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [page, older.error, load]);
  if (page === undefined) return null;
  return (
    <div ref={ref} className="absolute inset-x-0 top-0 z-10 flex h-8 items-center justify-center gap-2 text-xs text-muted-foreground">
      {older.error ? (
        <>
          <span className="text-fail">{older.error}</span>
          <Button size="xs" variant="outline" onClick={() => void load()}>
            Try again
          </Button>
        </>
      ) : (
        "Loading older messages…"
      )}
    </div>
  );
}

/** Back to the newest message, with how many arrived while the owner read older ones; sending goes there too. */
function Unread({ items }: { items: ChatItem[] }) {
  const away = useMessageScrollerScrollable().end;
  const last = items.at(-1)?.at ?? "";
  const [read, setRead] = useState(last);
  if (!away && read !== last) setRead(last);
  const { scrollToEnd } = useMessageScroller();
  const seen = useRef(last);
  useEffect(() => {
    if (items.some((i) => i.kind === "message" && i.from === OWNER && i.at > seen.current)) scrollToEnd({ behavior: "smooth" });
    seen.current = last;
  }, [items, last, scrollToEnd]);
  const count = away ? items.filter((i) => i.at > read).length : 0;
  return (
    <MessageScrollerButton size={count ? "sm" : "icon-sm"} className={cn("left-1/2", count > 0 && "rounded-full px-3")}>
      {count ? `${count} new` : undefined}
    </MessageScrollerButton>
  );
}

const Text = memo(function Text({ text }: { text: string }) {
  return (
    <div className="markdown wrap-break-word">
      <Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ node: _, ...props }) => <a {...props} target="_blank" rel="noreferrer" /> }}>
        {text}
      </Markdown>
    </div>
  );
});

const isLong = (text: string) => text.length > 1400 || text.split("\n").length > 18;

/** A message's text; a long one is cut until opened. */
function Body({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const cut = !all && isLong(text);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <div className={cn("w-full min-w-0", cut && "max-h-72 overflow-hidden mask-b-from-80%")}>
        <Text text={text} />
      </div>
      {isLong(text) && (
        <Button size="xs" variant="ghost" className="-ml-2 text-muted-foreground" onClick={() => setAll(!all)}>
          {all ? "Show less" : "Show all"}
        </Button>
      )}
    </div>
  );
}

function CardChip({ id }: { id: string }) {
  return (
    <Link to="/cards/$cardId" params={{ cardId: id }} className={cn(chip, "font-mono hover:text-foreground")}>
      {id}
    </Link>
  );
}

/** Where the owner's message is with one recipient: undefined once a session took it. */
function waiting(data: BoardData, to: string, itemId: string): string | undefined {
  if (!data.inbox.some((i) => i.id === itemId)) return undefined;
  const slots = data.crew.filter((c) => c.label === to || c.role === to);
  if (slots.every((s) => s.paused)) return "waits until you play it";
  return slots.some((c) => data.who.sessions.some((s) => s.label === c.label)) ? "waiting" : "waits until it runs";
}

function Row({ data, item, newest }: { data: BoardData; item: ChatItem; newest: boolean }) {
  if (item.kind === "terminal" || (item.kind === "message" && item.from === OWNER)) return <Mine data={data} item={item} />;
  return <Theirs data={data} item={item} newest={newest} />;
}

function Mine({ data, item }: { data: BoardData; item: Extract<ChatItem, { kind: "terminal" | "message" }> }) {
  const states = item.kind === "message" ? item.items.map((i) => ({ to: i.to, state: waiting(data, i.to, i.id) })) : [];
  const held = states.filter((s) => s.state);
  return (
    <div className="flex flex-col items-end gap-1 py-2 pl-16">
      <div className="flex flex-wrap items-center justify-end gap-1.5 text-xs text-muted-foreground">
        {(item.kind === "message" ? item.to : [item.to]).map((t) => (
          <span key={t} className="font-mono text-primary">
            @{t}
          </span>
        ))}
        {item.kind === "message" && item.card && <CardChip id={item.card} />}
        <Time at={item.at} />
      </div>
      <div className="max-w-full rounded-xl bg-primary/10 px-3 py-2">
        <Body text={item.text} />
      </div>
      <div className="text-xs text-muted-foreground">
        {item.kind === "terminal" ? (
          `typed in ${item.to}'s session`
        ) : held.length ? (
          <span className="text-warn">{states.length === 1 ? held[0]!.state : held.map((s) => `${s.to}: ${s.state}`).join(" · ")}</span>
        ) : (
          "delivered"
        )}
      </div>
    </div>
  );
}

function Theirs({ data, item, newest }: { data: BoardData; item: Extract<ChatItem, { kind: "turn" | "message" }>; newest: boolean }) {
  const navigate = useNavigate();
  const slot = data.crew.find((c) => c.label === item.from);
  const info = slot && slotInfo(data, slot);
  const toOwner = item.kind === "message" && item.to.includes(OWNER);
  const running = item.kind === "turn" && newest && item.turn.open && !!info?.live?.busy;
  return (
    <article className={cn("group/msg relative flex gap-3 rounded-lg px-2 py-2", toOwner ? "my-1 bg-warn/10 ring-1 ring-warn/30 ring-inset" : "hover:bg-muted/40")}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-base leading-none">{info?.role?.emoji ?? "•"}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <header className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
          {slot ? (
            <button type="button" className="font-mono text-[13px] font-semibold text-foreground hover:underline" onClick={() => openSlot(navigate, "/team", slot.role, slot.instance)}>
              {item.from}
            </button>
          ) : (
            <span className="font-mono text-[13px] font-semibold text-foreground">{item.from}</span>
          )}
          {item.kind === "message" && (
            <>
              <span>to</span>
              {item.to.map((t) => (
                <span key={t} className={cn("font-mono", t === OWNER ? "font-medium text-warn" : "text-primary")}>
                  {t === OWNER ? "you" : `@${t}`}
                </span>
              ))}
              {item.card && <CardChip id={item.card} />}
            </>
          )}
          <Time at={item.at} />
          {running && (
            <span className="flex items-center gap-1.5 text-primary">
              <span className="size-1.5 animate-pulse rounded-full bg-primary" />
              working <Elapsed since={item.turn.start} />
            </span>
          )}
          {item.kind === "turn" && item.turn.aborted && <span>· interrupted</span>}
        </header>
        {item.kind === "message" ? <Body text={item.text} /> : <TurnBody turn={item.turn} />}
        {item.kind === "turn" && item.turn.error && (
          <div className="flex items-start gap-2 rounded-md bg-fail/10 px-2.5 py-1.5 text-xs text-fail">
            <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">{item.turn.error}</span>
            {newest && slot && info && slotStatus(info) !== "working" && <PlayButton data={data} slot={slot} size="xs" label="Play" />}
          </div>
        )}
      </div>
      {slot && (
        <Button
          size="icon-xs"
          variant="outline"
          aria-label={`Reply to ${slot.label}`}
          title={`Tag ${slot.label} in your message`}
          className="absolute top-1.5 right-1.5 opacity-0 group-focus-within/msg:opacity-100 group-hover/msg:opacity-100"
          onClick={() => tagInChat(navigate, "/team", slot.label)}
        >
          <ReplyIcon />
        </Button>
      )}
    </article>
  );
}

/** The turn's last text; its earlier messages and its files open in place. */
function TurnBody({ turn }: { turn: Turn }) {
  const [notes, setNotes] = useState(false);
  const [files, setFiles] = useState(false);
  const edited = turn.files.filter((f) => !f.byCommand);
  const sum = (key: "added" | "removed") => edited.reduce((n, f) => n + (f[key] ?? 0), 0);
  return (
    <>
      {turn.notes.length > 0 && (
        <Toggle open={notes} onToggle={() => setNotes(!notes)}>
          {turn.notes.length} earlier message{turn.notes.length === 1 ? "" : "s"} in this turn{turn.open && ", still running"}
        </Toggle>
      )}
      {notes && (
        <ol className="flex flex-col gap-2.5 border-l-2 pl-3">
          {turn.notes.map((n, i) => (
            <li key={i} className="min-w-0">
              <Time at={n.at} className="text-[11px] text-muted-foreground" />
              <Text text={n.text} />
            </li>
          ))}
        </ol>
      )}
      {turn.text && <Body text={turn.text} />}
      {turn.files.length > 0 && (
        <Toggle open={files} onToggle={() => setFiles(!files)}>
          <FilePenIcon className="size-3.5" />
          {edited.length > 0 ? (
            <>
              {edited.length} file{edited.length === 1 ? "" : "s"} edited <Counts added={sum("added")} removed={sum("removed")} />
            </>
          ) : (
            `${turn.commandFiles} file${turn.commandFiles === 1 ? "" : "s"} changed by commands`
          )}
        </Toggle>
      )}
      {files && <Files turn={turn} edited={edited} />}
    </>
  );
}

function Files({ turn, edited }: { turn: Turn; edited: FileEdit[] }) {
  const byCommand = turn.files.slice(edited.length);
  return (
    <div className="flex flex-col gap-0.5 rounded-md border px-2.5 py-1.5 font-mono text-xs">
      {edited.map((f) => (
        <FileRow key={f.path} file={f} />
      ))}
      {byCommand.length > 0 && (
        <>
          {edited.length > 0 && <p className="pt-1.5 font-sans text-muted-foreground">Changed by commands ({turn.commandFiles})</p>}
          {byCommand.map((f) => (
            <FileRow key={f.path} file={f} />
          ))}
          {turn.commandFiles > byCommand.length && <p className="font-sans text-muted-foreground">and {turn.commandFiles - byCommand.length} more</p>}
        </>
      )}
    </div>
  );
}

/** Links to Sources when the file is in the project folder. */
function FileRow({ file }: { file: FileEdit }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      {file.source ? (
        <Link to="/sources" search={{ file: file.source }} className="min-w-0 truncate hover:underline" title={file.path}>
          {file.path}
        </Link>
      ) : (
        <span className="min-w-0 truncate" title={file.path}>
          {file.path}
        </span>
      )}
      <Counts added={file.added} removed={file.removed} />
    </div>
  );
}

function Counts({ added, removed }: { added?: number; removed?: number }) {
  if (added === undefined || removed === undefined || (!added && !removed)) return null;
  return (
    <span className="shrink-0 tabular-nums">
      <span className="text-ok">+{added}</span> <span className="text-fail">−{removed}</span>
    </span>
  );
}

function Toggle({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-expanded={open} className="flex items-center gap-1.5 self-start rounded text-xs text-muted-foreground hover:text-foreground" onClick={onToggle}>
      <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} />
      {children}
    </button>
  );
}
