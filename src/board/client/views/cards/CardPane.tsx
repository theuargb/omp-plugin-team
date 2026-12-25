// Board client: the card detail pane (move, assign, fields, comments, history) and its raw field editor.
import { useQuery } from "@tanstack/react-query";
import { BracesIcon, EyeIcon, XIcon } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { projectApi, type BoardCard, type BoardData, type CardEvent } from "@/api.ts";
import { useProject } from "@/project.ts";
import { ChatThread, PromptInput } from "@/components/ai/chat.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Trace, TraceDescription, TraceLine, TraceTitle } from "@/components/ui/trace";
import { RESERVED } from "@/format.ts";
import { act, fail } from "@/notify.ts";
import { Time } from "@/shell/Time.tsx";
import { cardEventText } from "../../../../shared/activity.ts";
import { Checklist } from "./Checklist.tsx";
import { blockedText, commentsOf } from "./helpers.ts";
import { roleEmoji, SevIcon, StatusIcon, useStatusShapes } from "./icons.tsx";
import { useMoveCard } from "./useMoveCard.ts";

/** Fields shown in the pane's own controls rather than the field list. */
const SHOWN = ["title", "severity", "assignee", "flow"];

const fieldsOf = (c: BoardCard) => Object.fromEntries(Object.entries(c).filter(([k]) => !RESERVED.includes(k)));

export function CardPane({ data, card, onClose }: { data: BoardData; card: BoardCard; onClose: () => void }) {
  const project = useProject();
  /** Raw field editing: the card as it was when editing started (its `at` guards the save) and the edited JSON. */
  const [raw, setRaw] = useState<{ base: BoardCard; text: string } | null>(null);

  const save = (edit: { base: BoardCard; text: string }) =>
    act(async () => {
      let edited: unknown;
      try {
        edited = JSON.parse(edit.text);
      } catch {
        throw new Error("not valid JSON");
      }
      if (typeof edited !== "object" || edited === null || Array.isArray(edited)) throw new Error("fields must be a JSON object");
      const before = fieldsOf(edit.base);
      const set: Record<string, unknown> = {};
      const unset: string[] = [];
      for (const [k, v] of Object.entries(edited)) {
        if (RESERVED.includes(k)) throw new Error(`${k} is engine-owned`);
        if (JSON.stringify(v) !== JSON.stringify(before[k])) set[k] = v;
      }
      for (const k of Object.keys(before)) if (!(k in edited)) unset.push(k);
      if (!Object.keys(set).length && !unset.length) return "nothing changed";
      await projectApi(project, "POST", "cards/update", { id: edit.base.id, set, unset, expectAt: edit.base.at });
      setRaw(null);
      return `saved ${edit.base.id}`;
    });

  return (
    <div className="flex min-h-0 flex-col">
      <div className="sticky top-0 z-10 flex h-11 shrink-0 items-center gap-2 border-b bg-background px-4">
        <span className="font-mono text-xs text-muted-foreground">{card.id}</span>
        <div className="flex-1" />
        <Button size="xs" variant="ghost" onClick={() => setRaw(raw ? null : { base: card, text: JSON.stringify(fieldsOf(card), null, 2) })}>
          {raw ? <EyeIcon /> : <BracesIcon />}
          {raw ? "Card view" : "Edit fields"}
        </Button>
        {raw && (
          <Button size="xs" onClick={() => void save(raw)}>
            Save fields
          </Button>
        )}
        <Button size="icon-xs" variant="ghost" aria-label="Close" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="px-4 py-4">
        {raw ? (
          <Textarea
            value={raw.text}
            onChange={(e) => setRaw({ ...raw, text: e.currentTarget.value })}
            rows={24}
            spellCheck={false}
            className="font-mono text-xs"
          />
        ) : (
          <CardBody key={card.id} data={data} card={card} />
        )}
      </div>
    </div>
  );
}

function CardBody({ data, card: c }: { data: BoardData; card: BoardCard }) {
  const project = useProject();
  const comments = commentsOf(c);
  const lastAgent = [...comments].reverse().find((x) => x.by !== "owner")?.by;
  const shapes = useStatusShapes(data);
  /** Status picked in the Status menu, waiting for its note. */
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const [moveNote, setMoveNote] = useState("");
  const [text, setText] = useState("");
  const [to, setTo] = useState<string[]>(() => {
    const preset = lastAgent || c.next;
    return preset ? [preset] : [];
  });
  const history = useQuery({
    queryKey: ["history", project, c.id],
    queryFn: async () => (await projectApi<{ events: CardEvent[] }>(project, "GET", `cards/${encodeURIComponent(c.id)}/history`)).events,
  });
  const moveCard = useMoveCard();
  const fields = Object.entries(c).filter(([k]) => !RESERVED.includes(k) && !SHOWN.includes(k));
  // A move elsewhere (or an optimistic one) changes the card's status; drop a half-written move.
  useEffect(() => setMoveTo(null), [c.status]);

  const move = () => {
    const note = moveNote.trim();
    if (!moveTo) return;
    if (moveTo === c.status) return fail(`${c.id} is already ${moveTo}`);
    if (!note) return fail("a status change needs a note");
    moveCard.mutate({ id: c.id, to: moveTo, note, expectAt: c.at }, { onSuccess: () => (setMoveNote(""), setMoveTo(null)) });
  };
  const assign = (assignTo: string) =>
    act(async () => {
      await projectApi(project, "POST",
        "cards/update",
        assignTo ? { id: c.id, set: { assignee: assignTo }, expectAt: c.at } : { id: c.id, unset: ["assignee"], expectAt: c.at },
      );
      return c.id + (assignTo ? ` assigned to ${assignTo}` : " unassigned");
    });
  const send = () =>
    act(async () => {
      const body = text.trim();
      if (!body) throw new Error("comment is empty");
      await projectApi(project, "POST", "cards/comment", { id: c.id, text: body, to });
      setText("");
      return `commented on ${c.id}`;
    });

  const prop = "flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[13px]";
  const role = (r: string) => `${roleEmoji(data, r)} ${r}`.trim();

  return (
    <div className="flex flex-col gap-5 text-[13px]">
      <h2 className="text-lg leading-snug font-semibold tracking-tight">{c.title ? String(c.title) : "(untitled)"}</h2>
      <dl className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5">
        <dt className="text-xs text-muted-foreground">Status</dt>
        <dd>
          <DropdownMenu>
            <DropdownMenuTrigger render={<button type="button" className={`${prop} hover:bg-accent`} />}>
              <StatusIcon shape={shapes.get(moveTo ?? c.status)} />
              {moveTo ? (
                <>
                  <span className="text-muted-foreground line-through">{c.status}</span> → {moveTo}
                </>
              ) : (
                c.status
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-52">
              <DropdownMenuRadioGroup value={moveTo ?? c.status} onValueChange={(v) => setMoveTo(v === c.status ? null : String(v))}>
                {data.statuses.map((s) => (
                  <DropdownMenuRadioItem key={s} value={s}>
                    <StatusIcon shape={shapes.get(s)} />
                    {s}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </dd>
        {moveTo && (
          <dd className="col-start-2 flex items-center gap-2 py-1">
            <Input
              autoFocus
              className="h-7 flex-1"
              placeholder={`why ${moveTo}? (required)`}
              value={moveNote}
              onChange={(e) => setMoveNote(e.currentTarget.value)}
              onKeyDown={(e) => (e.key === "Enter" ? move() : e.key === "Escape" && (e.stopPropagation(), setMoveTo(null)))}
            />
            <Button size="sm" onClick={move}>
              Move
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setMoveTo(null)}>
              Cancel
            </Button>
          </dd>
        )}
        <dt className="text-xs text-muted-foreground">Assignee</dt>
        <dd>
          <DropdownMenu>
            <DropdownMenuTrigger render={<button type="button" className={`${prop} hover:bg-accent`} />}>
              {c.assignee ? role(String(c.assignee)) : <span className="text-muted-foreground">Unassigned</span>}
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-52">
              <DropdownMenuRadioGroup value={String(c.assignee ?? "")} onValueChange={(v) => void assign(String(v))}>
                <DropdownMenuRadioItem value="">Unassigned</DropdownMenuRadioItem>
                {data.roles.map((r) => (
                  <DropdownMenuRadioItem key={r.name} value={r.name}>
                    <span className="w-4 text-center">{r.emoji}</span>
                    {r.name}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </dd>
        <dt className="text-xs text-muted-foreground">Next</dt>
        <dd className={prop}>
          {c.next ? role(c.next) : <span className="text-muted-foreground">nobody</span>}
          {c.next && c.blockedBy.length > 0 && <span className="text-muted-foreground"> after {blockedText(c)}</span>}
        </dd>
        {c.severity && (
          <>
            <dt className="text-xs text-muted-foreground">Severity</dt>
            <dd className={prop}>
              <SevIcon severity={c.severity} />
              {String(c.severity)}
            </dd>
          </>
        )}
        {c.flow && (
          <>
            <dt className="text-xs text-muted-foreground">Flow</dt>
            <dd className={prop}>{String(c.flow)}</dd>
          </>
        )}
        <dt className="text-xs text-muted-foreground">Updated</dt>
        <dd className={`${prop} text-muted-foreground`}>
          {role(c.by)} · <Time at={c.at} />
        </dd>
      </dl>
      {c.note && (
        <blockquote className="border-l-2 pl-3 whitespace-pre-wrap break-words text-muted-foreground">{c.note}</blockquote>
      )}
      {data.checklists && <Checklist card={c} />}
      {fields.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">Fields</h3>
          <Fields entries={fields} />
        </section>
      )}
      <h3 className="text-xs font-medium text-muted-foreground">Comments {comments.length > 0 && <span className="tabular-nums">{comments.length}</span>}</h3>
      <ChatThread
        entries={comments.map((cm, i) => ({
          id: String(i),
          mine: cm.by === "owner",
          author: `${cm.by}${cm.byInstance ? `#${cm.byInstance}` : ""}`,
          tags:
            Array.isArray(cm.to) && cm.to.length > 0 ? (
              <>
                <span className="text-muted-foreground">→</span>
                {cm.to.map((r) => (
                  <Badge key={r} variant={r === "owner" ? "default" : "outline"} className={r === "owner" ? "bg-warn text-background" : undefined}>
                    {r}
                  </Badge>
                ))}
              </>
            ) : undefined,
          meta: <Time at={cm.at} />,
          text: cm.text,
        }))}
      />
      <PromptInput
        value={text}
        onChange={setText}
        onSubmit={() => void send()}
        placeholder="Comment (Ctrl+Enter sends)"
        submitLabel="Comment"
        footer={
          <>
            <span className="text-xs text-muted-foreground">to</span>
            {data.roles.map((r) => (
              <label key={r.name} className="flex items-center gap-1 text-xs">
                <Checkbox
                  checked={to.includes(r.name)}
                  onCheckedChange={(on) => setTo(on ? [...to, r.name] : to.filter((x) => x !== r.name))}
                />
                {r.name}
              </label>
            ))}
          </>
        }
      />
      <h3 className="text-xs font-medium text-muted-foreground">History</h3>
      {history.isPending ? (
        <div className="text-xs text-muted-foreground">loading…</div>
      ) : history.error ? (
        <div className="text-xs text-fail">{history.error.message}</div>
      ) : history.data.length ? (
        <Trace className="gap-1">
          {history.data.map((e, i) => (
            <div key={i}>
              <TraceLine className="w-full items-start text-xs">
                <TraceDescription className="w-20 pt-px">
                  <Time at={e.at} />
                </TraceDescription>
                <TraceTitle className="whitespace-normal break-words">
                  <b className="font-medium text-foreground">{e.actor}</b> {cardEventText(e)}
                </TraceTitle>
              </TraceLine>
            </div>
          ))}
        </Trace>
      ) : (
        <div className="text-xs text-muted-foreground">no recorded changes yet (history starts with this hub version)</div>
      )}
    </div>
  );
}

function Fields({ entries, nested }: { entries: [string, unknown][]; nested?: boolean }) {
  return (
    <div className={`grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3.5 gap-y-1.5 ${nested ? "border-l-2 pl-2" : ""}`}>
      {entries.map(([k, v]) => (
        <Fragment key={k}>
          <span className="text-xs text-muted-foreground">{k}</span>
          <div className="min-w-0">
            <Value v={v} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function Value({ v }: { v: unknown }): ReactNode {
  if (v === null || v === undefined || v === "") return <span className="text-muted-foreground">—</span>;
  if (typeof v === "string") return <span className="whitespace-pre-wrap break-words">{v}</span>;
  if (Array.isArray(v)) {
    if (!v.length) return <span className="text-muted-foreground">none</span>;
    if (v.every((x) => x === null || (typeof x !== "object" && String(x).length <= 40))) {
      return (
        <div className="flex flex-wrap gap-1">
          {v.map((x, i) => (
            <Badge key={i} variant="outline">
              {String(x ?? "")}
            </Badge>
          ))}
        </div>
      );
    }
    return (
      <ul className="list-disc pl-4">
        {v.map((x, i) => (
          <li key={i}>
            <Value v={x} />
          </li>
        ))}
      </ul>
    );
  }
  if (typeof v === "object") return <Fields entries={Object.entries(v)} nested />;
  return <span>{String(v)}</span>;
}
