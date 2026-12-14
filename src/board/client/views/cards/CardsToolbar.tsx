// The Cards/Board/Workflow toolbar: one Filter menu (facets as submenus) whose choices show as removable chips, a
// "waiting on you" toggle, the search box, the page's summary, its Display menu (list) and New card.
import { BellIcon, ListFilterIcon, PlusIcon, SlidersHorizontalIcon } from "lucide-react";
import type { BoardCard, BoardData } from "@/api.ts";
import { setNewCardOpen } from "@/actions.ts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { CardsSearch } from "@/search.ts";
import { FilterChip, PageBar, PageSummary, SearchBox } from "@/shell/PageBar.tsx";
import { type Filters, NO_FILTERS } from "./helpers.ts";
import { roleEmoji, StatusIcon, useStatusShapes } from "./icons.tsx";

type Facet = "status" | "next" | "assignee" | "prefix";

export const PROPERTIES = ["severity", "id", "status", "next", "assignee", "comments", "updated", "flow", "by"] as const;
export type Property = (typeof PROPERTIES)[number];

function facetOptions(data: BoardData, facet: Facet): { value: string; label: string; icon?: React.ReactNode }[] {
  const roles = data.roles.map((r) => ({ value: r.name, label: r.name, icon: <span className="w-4 text-center">{r.emoji}</span> }));
  switch (facet) {
    case "status":
      return data.statuses.map((s) => ({ value: s, label: s }));
    case "next":
      return [...roles, { value: "-", label: "nobody" }];
    case "assignee":
      return [{ value: "-", label: "unassigned" }, ...roles];
    case "prefix":
      return Object.entries(data.prefixes).map(([p, role]) => ({ value: p, label: `${p} · ${role}` }));
  }
}

const FACET_LABEL: Record<Facet, string> = { status: "Status", next: "Next", assignee: "Assignee", prefix: "Prefix" };

function chipValue(data: BoardData, facet: Facet, value: string): string {
  if (value === "-") return facet === "next" ? "nobody" : "unassigned";
  if (facet === "next" || facet === "assignee") return `${roleEmoji(data, value)} ${value}`.trim();
  return value;
}

export function CardsToolbar({
  data,
  search,
  shown,
  setSearch,
  display,
  tools,
  summary,
}: {
  data: BoardData;
  search: CardsSearch;
  /** Cards after the filters. */
  shown: BoardCard[];
  setSearch: (patch: Partial<CardsSearch>) => void;
  /** The list's Display menu (group by, properties); absent on Board/Team. */
  display?: React.ReactNode;
  /** The page's own controls after the search box. */
  tools?: React.ReactNode;
  /** The page's facts before the card count. */
  summary?: React.ReactNode;
}) {
  const shapes = useStatusShapes(data);
  const facets: Facet[] = ["status", "next", "assignee", "prefix"];
  const active = facets.filter((f) => search[f]);
  const waiting = data.cards.filter((c) => c.ownerPing).length;
  const filtered = active.length > 0 || !!search.q || !!search.waits;

  return (
    <PageBar>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="sm" variant="ghost" className="text-muted-foreground" />}>
          <ListFilterIcon /> Filter
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-48">
          {facets.map((facet) => (
            <DropdownMenuSub key={facet}>
              <DropdownMenuSubTrigger>
                {FACET_LABEL[facet]}
                {search[facet] && <span className="ml-auto truncate pl-2 text-xs text-muted-foreground">{chipValue(data, facet, search[facet])}</span>}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-80 w-56 overflow-auto">
                <DropdownMenuRadioGroup value={search[facet]} onValueChange={(v) => setSearch({ [facet]: String(v) })}>
                  <DropdownMenuRadioItem value="">any</DropdownMenuRadioItem>
                  {facetOptions(data, facet).map((o) => (
                    <DropdownMenuRadioItem key={o.value} value={o.value}>
                      {facet === "status" ? <StatusIcon shape={shapes.get(o.value)} /> : o.icon}
                      {o.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem checked={!!search.waits} onCheckedChange={(v) => setSearch({ waits: v ? "me" : "" })}>
            Waiting on you
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {active.map((f) => (
        <FilterChip
          key={f}
          label={FACET_LABEL[f]}
          value={
            <span className="inline-flex items-center gap-1">
              {f === "status" && <StatusIcon shape={shapes.get(search[f])} className="size-3" />}
              {chipValue(data, f, search[f])}
            </span>
          }
          onClear={() => setSearch({ [f]: "" })}
        />
      ))}
      {waiting > 0 && (
        <Button
          size="sm"
          variant={search.waits ? "secondary" : "ghost"}
          className={cn(!search.waits && "text-warn")}
          aria-pressed={!!search.waits}
          onClick={() => setSearch({ waits: search.waits ? "" : "me" })}
        >
          <BellIcon /> {waiting} waiting on you
        </Button>
      )}
      {filtered && (
        <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setSearch({ ...NO_FILTERS } satisfies Filters)}>
          Clear
        </Button>
      )}
      <SearchBox value={search.q} onChange={(q) => setSearch({ q })} placeholder="Search cards" />
      {tools}
      <PageSummary>
        {summary && <span>{summary} ·</span>}
        {filtered ? `${shown.length} of ${data.cards.length} cards` : `${data.cards.length} cards`}
      </PageSummary>
      {display}
      <Button size="sm" onClick={() => setNewCardOpen(true)}>
        <PlusIcon /> New card
      </Button>
    </PageBar>
  );
}

const GROUPS: { value: CardsSearch["group"]; label: string }[] = [
  { value: "status", label: "Status" },
  { value: "next", label: "Next" },
  { value: "assignee", label: "Assignee" },
  { value: "none", label: "No grouping" },
];

export function DisplayMenu({
  group,
  onGroup,
  hidden,
  onHidden,
}: {
  group: CardsSearch["group"];
  onGroup: (g: CardsSearch["group"]) => void;
  hidden: Property[];
  onHidden: (h: Property[]) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant="outline" />}>
        <SlidersHorizontalIcon /> Display
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 p-2">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Group by</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={group} onValueChange={(v) => onGroup(v as CardsSearch["group"])}>
            {GROUPS.map((g) => (
              <DropdownMenuRadioItem key={g.value} value={g.value}>
                {g.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Properties</DropdownMenuLabel>
          <div className="flex flex-wrap gap-1 px-1.5 pb-1">
            {PROPERTIES.map((p) => {
              const on = !hidden.includes(p);
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={on}
                  className={cn(
                    "rounded-md border px-1.5 py-0.5 text-xs",
                    on ? "border-transparent bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => onHidden(on ? [...hidden, p] : hidden.filter((h) => h !== p))}
                >
                  {p}
                </button>
              );
            })}
          </div>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
