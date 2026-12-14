// Board client: the kanban — columns from config, native drag and drop, a note popover on drop (moves are optimistic).
import { useState } from "react";
import type { BoardCard, BoardData } from "@/api.ts";
import { MessageSquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { fail } from "@/notify.ts";
import { Time } from "@/shell/Time.tsx";
import { byPriority, commentsOf } from "./helpers.ts";
import { RoleAvatar, roleEmoji, SevIcon, type StatusShape, StatusIcon, useStatusShapes } from "./icons.tsx";
import { useMoveCard } from "./useMoveCard.ts";

interface Pending {
  id: string;
  column: string;
  from: string;
  to: string;
  at: string;
  note: string;
}

export function CardBoard({ data, cards, selected, onOpen }: { data: BoardData; cards: BoardCard[]; selected?: string; onOpen: (id: string) => void }) {
  const [over, setOver] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const move = useMoveCard();
  const shapes = useStatusShapes(data);

  const drop = (id: string, column: string) => {
    const c = data.cards.find((x) => x.id === id);
    if (!c || c.column === column) return;
    const to = c.drops[column];
    if (!to) {
      fail(`${c.id} cannot be dropped there`);
      return;
    }
    setPending({ id: c.id, column, from: c.status, to, at: c.at, note: "owner: moved on the board" });
  };
  const confirm = () => {
    if (!pending) return;
    move.mutate({ id: pending.id, to: pending.to, note: pending.note, expectAt: pending.at, column: pending.column });
    setPending(null);
  };

  return (
    <div className="flex min-h-0 flex-1 items-stretch gap-3 overflow-auto p-3">
      {data.columns.map((col) => {
        const inCol = cards.filter((c) => c.column === col.id).sort(byPriority);
        const mixed = new Set(inCol.map((c) => c.status)).size > 1;
        const here = pending?.column === col.id ? pending : null;
        return (
          <div
            key={col.id}
            className={cn(
              "flex min-h-0 max-w-[380px] min-w-[260px] flex-1 basis-[260px] flex-col rounded-lg bg-muted/40",
              over === col.id && "ring-2 ring-primary/60 ring-inset",
            )}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(col.id);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              drop(e.dataTransfer.getData("text/plain"), col.id);
            }}
          >
            <Popover open={!!here} onOpenChange={(o) => !o && setPending(null)}>
              <PopoverTrigger nativeButton={false} render={<div />} className="flex h-10 shrink-0 items-center gap-2 px-3 text-[13px] font-medium">
                <span>{col.label}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{inCol.length}</span>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80">
                {here && (
                  <>
                    <div className="text-[13px]">
                      Move <span className="font-mono">{here.id}</span> {here.from} → {here.to}. Note (why):
                    </div>
                    <Input
                      autoFocus
                      value={here.note}
                      onChange={(e) => setPending({ ...here, note: e.currentTarget.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          confirm();
                        }
                      }}
                    />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setPending(null)}>
                        Cancel
                      </Button>
                      <Button size="sm" onClick={confirm}>
                        Move
                      </Button>
                    </div>
                  </>
                )}
              </PopoverContent>
            </Popover>
            <div className="flex flex-col gap-2 overflow-auto px-2 pb-2">
              {inCol.map((c) => (
                <CardTile
                  key={c.id}
                  data={data}
                  card={c}
                  shape={shapes.get(c.status)}
                  showStatus={mixed}
                  selected={c.id === selected}
                  onOpen={() => onOpen(c.id)}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** A card on the board: id and assignee, title, then only the facts it has (status when the column holds several). */
function CardTile({
  data,
  card: c,
  shape,
  showStatus,
  selected,
  onOpen,
}: {
  data: BoardData;
  card: BoardCard;
  shape?: StatusShape;
  showStatus: boolean;
  selected: boolean;
  onOpen: () => void;
}) {
  const comments = commentsOf(c).length;
  return (
    <div
      draggable
      data-nav-key={c.id}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", c.id)}
      onClick={onOpen}
      className={cn(
        "flex cursor-grab flex-col gap-1.5 rounded-lg border bg-card p-3 text-[13px] hover:border-ring/50 active:cursor-grabbing",
        selected && "border-primary ring-1 ring-primary",
      )}
    >
      <div className="flex items-center gap-2">
        <SevIcon severity={c.severity} />
        <span className="font-mono text-xs text-muted-foreground">{c.id}</span>
        <div className="flex-1" />
        {c.assignee && <RoleAvatar data={data} who={String(c.assignee)} hint="assignee" />}
      </div>
      <div className="leading-snug font-medium">{c.title ? String(c.title) : <span className="text-muted-foreground">(untitled)</span>}</div>
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        {showStatus && (
          <span className="flex items-center gap-1">
            <StatusIcon shape={shape} className="size-3" />
            {c.status}
          </span>
        )}
        {c.ownerPing && <span className="rounded bg-warn/15 px-1.5 leading-5 text-warn">waits on you</span>}
        {c.next && (
          <span className="rounded bg-muted px-1.5 leading-5" title={c.blockedBy.length ? `${c.next} starts once ${c.blockedBy.join(", ")} clear` : undefined}>
            {c.blockedBy.length ? `after ${c.blockedBy.join(", ")} →` : "→"} {roleEmoji(data, c.next)} {c.next}
          </span>
        )}
        {c.flow && <span className="rounded bg-muted px-1.5 leading-5">{String(c.flow)}</span>}
        {comments > 0 && (
          <span className="flex items-center gap-1 tabular-nums">
            <MessageSquareIcon className="size-3" />
            {comments}
          </span>
        )}
        <Time at={c.at} className="ml-auto" />
      </div>
    </div>
  );
}
