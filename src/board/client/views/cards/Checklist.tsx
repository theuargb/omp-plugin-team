// Board client: a card's checklist. The pane section (tick to implement, tick done, add, edit, delete) and the chips
// card lists show: done / ticked, and how many items wait for the owner's decision.
import { PencilIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { projectApi, type BoardCard } from "@/api.ts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { act } from "@/notify.ts";
import { useProject } from "@/project.ts";

type Item = NonNullable<BoardCard["checklist"]>[number];

/** Not ticked, and the owner has not said no to it. */
const undecided = (item: Item) => !item.todo && !item.owner;

export function CardChips({ card: c }: { card: BoardCard }) {
  const items = c.checklist ?? [];
  const ticked = items.filter((i) => i.todo);
  const decide = c.ownerWaits ? items.filter(undecided).length : 0;
  const warn = "shrink-0 rounded bg-warn/15 px-1.5 text-[11px] leading-5 text-warn";
  return (
    <>
      {(c.ownerPing || (c.ownerWaits && !decide)) && <span className={warn}>waits on you</span>}
      {decide > 0 && <span className={warn}>{decide} to decide</span>}
      {ticked.length > 0 && (
        <span className="shrink-0 rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground tabular-nums" title="checklist: done / to implement">
          {ticked.filter((i) => i.done).length}/{ticked.length}
        </span>
      )}
    </>
  );
}

/** Sends a checklist change; `done`: the toast on success. */
type ChangeChecklist = (body: Record<string, unknown>, done: string) => Promise<unknown>;

interface TickProps {
  item: Item;
  change: ChangeChecklist;
  className?: string;
}

function useChange(card: BoardCard): ChangeChecklist {
  const project = useProject();
  return (body, done) =>
    act(async () => {
      await projectApi(project, "POST", "cards/checklist", { id: card.id, ...body });
      return done;
    });
}

/** Undecided items first. */
const ordered = (items: Item[]) => [...items.filter(undecided), ...items.filter((i) => !undecided(i))];

function TodoTick({ item: i, change, className }: TickProps) {
  return (
    <Checkbox
      className={cn("border-muted-foreground/50", className)}
      title="to implement"
      aria-label={`Item ${i.id}: to implement`}
      checked={i.todo}
      onCheckedChange={(on) => void change(on ? { todo: [i.id] } : { untodo: [i.id] }, `${on ? "ticked" : "unticked"} item ${i.id}`)}
    />
  );
}

function DoneTick({ item: i, change, className }: TickProps) {
  return (
    <Checkbox
      className={cn("border-muted-foreground/50", className)}
      title="done"
      aria-label={`Item ${i.id}: done`}
      checked={i.done}
      disabled={!i.todo}
      onCheckedChange={(on) => void change(on ? { done: [i.id] } : { undone: [i.id] }, `item ${i.id} ${on ? "done" : "not done"}`)}
    />
  );
}

const itemText = (i: Item) => cn("min-w-0 break-words", i.done && "text-muted-foreground line-through", !i.todo && !undecided(i) && "text-muted-foreground");

/** The checklist under a card's row in the list, while an item is undecided or unfinished; after that its chip is enough. */
export function ChecklistRows({ card, onOpen }: { card: BoardCard; onOpen: () => void }) {
  const change = useChange(card);
  const items = card.checklist ?? [];
  if (!items.some((i) => undecided(i) || (i.todo && !i.done))) return null;
  return (
    <div className="border-b border-border/60 py-1 pr-3 pl-[8.75rem] text-[13px]" role="group" aria-label={`${card.id} checklist`}>
      {ordered(items).map((i) => (
        <div key={i.id} className={cn("flex items-start gap-2.5 rounded px-2 py-1", undecided(i) && "bg-warn/10")}>
          <TodoTick item={i} change={change} className="mt-0.5" />
          <span className={cn(itemText(i), "flex-1 cursor-pointer")} onClick={onOpen}>
            {items.length === 1 && i.text === card.title ? <span className="text-muted-foreground">the whole card</span> : i.text}
          </span>
          {i.todo && (
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] leading-5 text-muted-foreground">
              done <DoneTick item={i} change={change} />
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function Checklist({ card }: { card: BoardCard }) {
  const change = useChange(card);
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  const items = card.checklist ?? [];
  const open = items.filter(undecided);
  const rows = ordered(items);
  const add = () => {
    const line = text.trim();
    if (!line) return;
    setText("");
    void change({ add: [line] }, `added to ${card.id}`);
  };
  const saveEdit = () => {
    if (!editing) return;
    const { id, text: edited } = editing;
    setEditing(null);
    if (edited.trim() && edited.trim() !== items.find((i) => i.id === id)?.text) void change({ edit: [{ id, text: edited }] }, `edited item ${id}`);
  };

  return (
    <section className="flex flex-col gap-1.5" aria-label="Checklist">
      <div className="flex h-6 items-center gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">Checklist</h3>
        {open.length > 1 && (
          <Button size="xs" variant="outline" onClick={() => void change({ todo: open.map((i) => i.id) }, `ticked ${open.length} items`)}>
            Tick all {open.length} new
          </Button>
        )}
      </div>
      {rows.length > 0 && (
        <div className="grid grid-cols-[max-content_max-content_minmax(0,1fr)_max-content] items-start gap-x-3">
          <span className="text-[11px] text-muted-foreground">To implement</span>
          <span className="text-[11px] text-muted-foreground">Done</span>
          <span />
          <span />
          {rows.map((i) => (
            <div key={i.id} className={cn("group/item col-span-4 grid grid-cols-subgrid items-start rounded py-1", undecided(i) && "bg-warn/10")}>
              <TodoTick item={i} change={change} className="mt-0.5 justify-self-center" />
              <DoneTick item={i} change={change} className="mt-0.5 justify-self-center" />
              {editing?.id === i.id ? (
                <Input
                  autoFocus
                  className="h-7"
                  aria-label={`Item ${i.id}: text`}
                  value={editing.text}
                  onChange={(e) => setEditing({ id: i.id, text: e.currentTarget.value })}
                  onBlur={saveEdit}
                  onKeyDown={(e) => (e.key === "Enter" ? saveEdit() : e.key === "Escape" && (e.stopPropagation(), setEditing(null)))}
                />
              ) : (
                <span className={itemText(i)}>
                  {i.text} <span className="text-[11px] text-muted-foreground">{i.by}</span>
                </span>
              )}
              <span className="flex opacity-0 group-hover/item:opacity-100 focus-within:opacity-100">
                <Button size="icon-xs" variant="ghost" aria-label={`Edit item ${i.id}`} onClick={() => setEditing({ id: i.id, text: i.text })}>
                  <PencilIcon />
                </Button>
                <Button size="icon-xs" variant="ghost" aria-label={`Delete item ${i.id}`} onClick={() => void change({ remove: [i.id] }, `deleted item ${i.id}`)}>
                  <Trash2Icon />
                </Button>
              </span>
            </div>
          ))}
        </div>
      )}
      <Input
        className="h-7"
        aria-label="Add a checklist item"
        placeholder="Add an item (Enter)"
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
      />
    </section>
  );
}
