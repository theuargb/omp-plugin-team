// Right rail: what happened, newest first: by day, then by what it is about (a card, an environment, a schedule), so a
// card's moves and comments read as one story.
import { useQueries } from "@tanstack/react-query";
import { BellIcon, ClockIcon, ServerIcon, SquareKanbanIcon, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { type ActivityGroup, groupActivity } from "../../../shared/activity.ts";
import { type ActivityItem, type BoardData, type ProjectView, projectApi } from "../api.ts";
import { dayLabel } from "../format.ts";
import { ALL, ProjectDot, useScopeBoards, useSelection, useSwitchProject } from "../project.ts";
import { Elapsed } from "./Time.tsx";

type Row = ActivityItem & { project: ProjectView; board?: BoardData };

const FILTERS = [
  { value: "all", label: "All", keep: () => true },
  { value: "cards", label: "Cards", keep: (i: ActivityItem) => i.kind === "card" },
  { value: "envs", label: "Environments", keep: (i: ActivityItem) => i.kind === "env" },
  { value: "you", label: "Needs you", keep: (i: ActivityItem) => i.tone !== "info" },
] as const;
const STORE = "omp-team.activity.filter";
const ICON: Record<ActivityItem["kind"], LucideIcon> = { card: SquareKanbanIcon, env: ServerIcon, schedule: ClockIcon, notice: BellIcon };
const TONE: Record<ActivityItem["tone"], string> = { info: "", warn: "text-warn", fail: "text-fail" };
/** Lines a subject shows before it is opened. */
const SHOWN = 2;

export function ActivityRail() {
  const all = useSelection() === ALL;
  const [picked, setPicked] = useState(() => localStorage.getItem(STORE));
  const filter = FILTERS.find((f) => f.value === picked) ?? FILTERS[0];
  const boards = useScopeBoards();
  const feeds = useQueries({
    queries: boards.map(({ project: p }) => ({
      queryKey: ["activity", p.id],
      queryFn: async () => (await projectApi<{ items: ActivityItem[] }>(p.id, "GET", "activity?limit=200")).items,
    })),
  });
  const items: Row[] = feeds
    .flatMap((f, n) => (f.data ?? []).map((item) => ({ ...item, project: boards[n]!.project, board: boards[n]!.data })))
    .filter(filter.keep)
    .sort((a, b) => b.at.localeCompare(a.at));

  // Items arrive newest first; start a new day whenever it changes.
  const days: { label: string; items: Row[] }[] = [];
  for (const i of items) {
    const label = dayLabel(i.at);
    const last = days.at(-1);
    if (last?.label === label) last.items.push(i);
    else days.push({ label, items: [i] });
  }

  return (
    <aside aria-label="Activity" className="flex w-88 shrink-0 flex-col border-l">
      <div className="flex shrink-0 flex-col gap-1.5 border-b px-3 py-2">
        <span className="text-sm font-medium">Activity</span>
        <ToggleGroup
          size="sm"
          spacing={0}
          variant="outline"
          aria-label="Show"
          value={[filter.value]}
          onValueChange={(v) => {
            if (!v[0]) return;
            setPicked(v[0]);
            localStorage.setItem(STORE, v[0]);
          }}
        >
          {FILTERS.map((f) => (
            <ToggleGroupItem key={f.value} value={f.value} className="text-xs">
              {f.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {days.map((d) => (
          <section key={d.label}>
            <h3 className="sticky top-0 z-10 border-b bg-background px-3 py-1.5 text-xs font-medium text-muted-foreground">{d.label}</h3>
            <ul className="divide-y">
              {groupActivity(d.items, (i) => i.project.id).map((g) => (
                <Subject key={g.key} group={g} project={all} />
              ))}
            </ul>
          </section>
        ))}
        {days.length === 0 && (
          <p className="p-4 text-sm text-muted-foreground">
            {filter.value === "you" ? "Nothing needs you." : "No activity yet: card moves, environment results and schedule runs show up here."}
          </p>
        )}
      </ScrollArea>
    </aside>
  );
}

function Subject({ group, project }: { group: ActivityGroup<Row>; project: boolean }) {
  const switchProject = useSwitchProject();
  const [open, setOpen] = useState(false);
  const { latest, lines } = group;
  const { ref, kind, board } = latest;
  const Icon = ICON[kind];
  const card = kind === "card" ? board?.cards.find((c) => c.id === ref) : undefined;
  const go =
    ref === undefined
      ? undefined
      : () => {
          if (kind === "card") switchProject(latest.project.id, "/cards/$cardId", { cardId: ref });
          else if (kind === "env") switchProject(latest.project.id, "/envs/$copy", { copy: ref });
          else switchProject(latest.project.id, "/schedules/$id", { id: ref });
        };
  const shown = open ? lines : lines.slice(0, SHOWN);
  const hidden = lines.length - SHOWN;
  return (
    <li className="px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[13px]">
        {project && <ProjectDot project={latest.project} />}
        <Icon className={cn("size-3.5 shrink-0 text-muted-foreground", TONE[latest.tone])} />
        {go ? (
          <button type="button" className="flex min-w-0 items-baseline gap-1.5 text-left hover:underline" title={card ? String(card.title ?? "") : undefined} onClick={go}>
            <span className={cn("shrink-0 font-medium", kind === "card" && "font-mono text-xs")}>{ref}</span>
            {card && <span className="truncate font-medium">{String(card.title ?? "")}</span>}
          </button>
        ) : (
          <span className={cn("min-w-0 truncate font-medium", TONE[latest.tone])} title={latest.action}>
            {latest.action}
          </span>
        )}
        <Elapsed since={latest.at} className="ml-auto shrink-0 pl-1 text-xs text-muted-foreground" />
      </div>
      {card && <div className="pl-5 text-xs text-muted-foreground">now {card.status}</div>}
      <ul className="mt-1 flex flex-col gap-1.5 pl-5 text-xs">
        {shown.map(({ item, count }, n) => (
          <li key={n} className="min-w-0">
            {item.actor && (
              <div className="flex items-baseline gap-1.5">
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="font-medium">{item.actor === "owner" ? "you" : item.actor}</span> <span className={cn(TONE[item.tone])}>{item.action}</span>
                  {count > 1 && <span className="text-muted-foreground"> ×{count}</span>}
                </span>
                {n > 0 && <Elapsed since={item.at} className="shrink-0 text-muted-foreground" />}
              </div>
            )}
            {item.detail && (
              <p className={cn("text-muted-foreground wrap-anywhere", !open && "line-clamp-2")} title={open ? undefined : item.detail}>
                {item.detail}
              </p>
            )}
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <button type="button" aria-expanded={open} className="mt-1 pl-5 text-xs text-muted-foreground hover:text-foreground" onClick={() => setOpen(!open)}>
          {open ? "Show less" : `${hidden} earlier`}
        </button>
      )}
    </li>
  );
}
