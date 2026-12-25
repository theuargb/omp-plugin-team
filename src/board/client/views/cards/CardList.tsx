// Board client: the card list — Linear-style rows grouped by status / next / assignee, collapsible groups, properties
// chosen in the Display menu. A property shows only when the card has a value for it.
import { ChevronRightIcon, MessageSquareIcon } from "lucide-react";
import { Fragment, useMemo } from "react";
import type { BoardCard, BoardData } from "@/api.ts";
import { useListNav } from "@/hotkeys.ts";
import { cn } from "@/lib/utils";
import type { CardsSearch } from "@/search.ts";
import { Time } from "@/shell/Time.tsx";
import type { Property } from "./CardsToolbar.tsx";
import { CardChips, ChecklistRows } from "./Checklist.tsx";
import { blockedText, byPriority, commentsOf, useStored } from "./helpers.ts";
import { RoleAvatar, roleEmoji, SevIcon, type StatusShape, StatusIcon, useStatusShapes } from "./icons.tsx";

const NONE = "";

const groupValue = (c: BoardCard, group: CardsSearch["group"]): string =>
  group === "status" ? c.status : group === "next" ? (c.next ?? NONE) : group === "assignee" ? (c.assignee ?? NONE) : "";

interface Group {
  key: string;
  value: string;
  cards: BoardCard[];
}

function GroupHeader({
  data,
  group,
  value,
  count,
  open,
  shape,
  onToggle,
}: {
  data: BoardData;
  group: CardsSearch["group"];
  value: string;
  count: number;
  open: boolean;
  shape?: StatusShape;
  onToggle: () => void;
}) {
  const label = value || (group === "next" ? "Nobody next" : "Unassigned");
  return (
    <button
      type="button"
      className="sticky top-0 z-10 flex h-8 w-full items-center gap-2 border-b bg-muted/60 px-3 text-left text-xs font-medium backdrop-blur hover:bg-muted"
      onClick={onToggle}
    >
      <ChevronRightIcon className={cn("size-3.5 text-muted-foreground transition-transform", open && "rotate-90")} />
      {group === "status" ? <StatusIcon shape={shape} /> : value ? <span className="w-3.5 text-center">{roleEmoji(data, value)}</span> : null}
      <span>{label}</span>
      <span className="text-muted-foreground tabular-nums">{count}</span>
    </button>
  );
}

function CardRow({
  data,
  card: c,
  show,
  shape,
  selected,
  highlighted,
  onOpen,
}: {
  data: BoardData;
  card: BoardCard;
  show: (p: Property) => boolean;
  shape?: StatusShape;
  selected: boolean;
  highlighted: boolean;
  onOpen: () => void;
}) {
  const comments = commentsOf(c).length;
  return (
    <div
      role="button"
      tabIndex={-1}
      data-nav-key={c.id}
      onClick={onOpen}
      className={cn(
        "group/row flex h-9 cursor-pointer items-center gap-3 border-b border-border/60 px-3 text-[13px] hover:bg-muted/50",
        selected && "bg-accent hover:bg-accent",
        highlighted && "ring-1 ring-ring ring-inset",
      )}
    >
      {show("severity") && <SevIcon severity={c.severity} />}
      {show("id") && <span className="w-[4.5rem] shrink-0 font-mono text-xs text-muted-foreground">{c.id}</span>}
      {show("status") && <StatusIcon shape={shape} />}
      <span className="min-w-0 flex-1 truncate">
        {c.title ? String(c.title) : <span className="text-muted-foreground">(untitled)</span>}
      </span>
      <CardChips card={c} />
      {show("flow") && c.flow && <span className="shrink-0 rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground">{String(c.flow)}</span>}
      {show("next") && c.next && (
        <span
          className="flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground"
          title={c.blockedBy.length ? `next: ${c.next}, after ${blockedText(c)}` : `next: ${c.next}`}
        >
          <span className="text-muted-foreground/70">{c.blockedBy.length ? `after ${blockedText(c)} →` : "→"}</span>
          {roleEmoji(data, c.next)} {c.next}
        </span>
      )}
      {show("comments") && comments > 0 && (
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
          <MessageSquareIcon className="size-3.5" />
          {comments}
        </span>
      )}
      {show("by") && c.by && <span className="shrink-0 text-xs text-muted-foreground">{c.by}</span>}
      {show("assignee") && c.assignee && <RoleAvatar data={data} who={String(c.assignee)} hint="assignee" />}
      {show("updated") && <Time at={c.at} className="w-16 shrink-0 text-right text-xs text-muted-foreground" />}
    </div>
  );
}

export function CardList({
  data,
  cards,
  group,
  hidden,
  selected,
  onOpen,
}: {
  data: BoardData;
  cards: BoardCard[];
  group: CardsSearch["group"];
  hidden: Property[];
  selected?: string;
  /** `""` closes the pane. */
  onOpen: (id: string) => void;
}) {
  const shapes = useStatusShapes(data);
  const [collapsed, setCollapsed] = useStored<string[]>("omp-team.cards.collapsed", []);

  /** Groups: statuses in workflow order, others alphabetical with the empty group last; cards by priority. */
  const groups = useMemo((): Group[] => {
    const by = new Map<string, BoardCard[]>();
    for (const c of cards) {
      const v = groupValue(c, group);
      by.set(v, [...(by.get(v) ?? []), c]);
    }
    const keys = [...by.keys()].sort((a, b) =>
      group === "status" ? data.statuses.indexOf(a) - data.statuses.indexOf(b) : a === NONE ? 1 : b === NONE ? -1 : a.localeCompare(b),
    );
    return keys.map((value) => ({ key: `${group}:${value}`, value, cards: by.get(value)!.sort(byPriority) }));
  }, [cards, group, data.statuses]);

  const visibleCards = groups.flatMap((g) => (group === "none" || !collapsed.includes(g.key) ? g.cards : []));
  const hi = useListNav(visibleCards, (c) => c.id, onOpen, selected);
  const show = (p: Property) => !hidden.includes(p);
  const toggle = (key: string) => setCollapsed(collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key]);

  const row = (c: BoardCard) => (
    <Fragment key={c.id}>
      <CardRow
        data={data}
        card={c}
        show={show}
        shape={shapes.get(c.status)}
        selected={c.id === selected}
        highlighted={c.id === hi && c.id !== selected}
        onOpen={() => onOpen(c.id)}
      />
      {show("checklist") && <ChecklistRows card={c} onOpen={() => onOpen(c.id)} />}
    </Fragment>
  );

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {group === "none"
        ? visibleCards.map(row)
        : groups.map((g) => {
            const open = !collapsed.includes(g.key);
            return (
              <section key={g.key}>
                <GroupHeader
                  data={data}
                  group={group}
                  value={g.value}
                  count={g.cards.length}
                  open={open}
                  shape={shapes.get(g.value)}
                  onToggle={() => toggle(g.key)}
                />
                {open && g.cards.map(row)}
              </section>
            );
          })}
    </div>
  );
}
