// Right rail: everything that happened, newest first, grouped by day (card events, env results, schedule runs, owner notices).
import { useQueries } from "@tanstack/react-query";
import { BellIcon, ClockIcon, ServerIcon, SquareKanbanIcon, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { type ActivityItem, type ProjectView, projectApi } from "../api.ts";
import { ALL, ProjectDot, useScopeBoards, useSelection, useSwitchProject } from "../project.ts";
import { Time } from "./Time.tsx";

type Kind = ActivityItem["kind"];
type Row = ActivityItem & { project: ProjectView };

const KINDS: Kind[] = ["card", "env", "schedule", "notice"];
const KINDS_KEY = "omp-team.activity.kinds";
const ICON: Record<Kind, LucideIcon> = { card: SquareKanbanIcon, env: ServerIcon, schedule: ClockIcon, notice: BellIcon };
const TONE: Record<ActivityItem["tone"], string> = { ok: "text-ok", fail: "text-fail", info: "text-muted-foreground" };

const storedKinds = (): Kind[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KINDS_KEY) ?? "null");
    return Array.isArray(v) ? v : [...KINDS];
  } catch {
    return [...KINDS];
  }
};

const dayKey = (iso: string) => new Date(iso).toDateString();

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return "Today";
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

export function ActivityRail() {
  const switchProject = useSwitchProject();
  const all = useSelection() === ALL;
  const [kinds, setKinds] = useState(storedKinds);
  const projects = useScopeBoards().map((b) => b.project);
  const feeds = useQueries({
    queries: projects.map((p) => ({
      queryKey: ["activity", p.id],
      queryFn: async () => (await projectApi<{ items: ActivityItem[] }>(p.id, "GET", "activity?limit=200")).items,
    })),
  });
  const items: Row[] = feeds
    .flatMap((f, n) => (f.data ?? []).map((item) => ({ ...item, project: projects[n]! })))
    .filter((i) => kinds.includes(i.kind))
    .sort((a, b) => b.at.localeCompare(a.at));
  const toggle = (k: Kind) => {
    const next = kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k];
    setKinds(next);
    localStorage.setItem(KINDS_KEY, JSON.stringify(next));
  };
  const open = (i: Row) => {
    if (!i.ref) return;
    if (i.kind === "card") switchProject(i.project.id, "/cards/$cardId", { cardId: i.ref });
    else if (i.kind === "env") switchProject(i.project.id, "/envs/$copy", { copy: i.ref });
    else if (i.kind === "schedule") switchProject(i.project.id, "/schedules/$id", { id: i.ref });
  };

  // Items arrive newest first; start a new group whenever the day changes.
  const days: { label: string; items: Row[] }[] = [];
  for (const i of items) {
    const last = days.at(-1);
    if (last && dayKey(last.items[0]!.at) === dayKey(i.at)) last.items.push(i);
    else days.push({ label: dayLabel(i.at), items: [i] });
  }

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <span className="text-sm font-medium">Activity</span>
        <div className="ml-auto flex items-center gap-0.5">
          {KINDS.map((k) => {
            const Icon = ICON[k];
            const on = kinds.includes(k);
            return (
              <button
                key={k}
                type="button"
                aria-pressed={on}
                title={`${on ? "Hide" : "Show"} ${k} events`}
                onClick={() => toggle(k)}
                className={cn(
                  "flex h-6 items-center gap-1 rounded px-1.5 text-[11px] outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  on ? "bg-accent text-foreground" : "text-muted-foreground/60 hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="size-3" />
                {k}
              </button>
            );
          })}
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {days.length ? (
          days.map((d) => (
            <section key={d.label}>
              <h3 className="sticky top-0 z-10 flex h-8 items-center bg-muted/40 px-3 text-xs font-medium backdrop-blur">
                {d.label}
                <span className="ml-1.5 font-normal text-muted-foreground">{d.items.length}</span>
              </h3>
              <ul>
                {d.items.map((i, n) => {
                  const Icon = ICON[i.kind];
                  const clickable = !!i.ref && i.kind !== "notice";
                  return (
                    <li key={`${i.project.id}-${i.at}-${n}`}>
                      <button
                        type="button"
                        disabled={!clickable}
                        className="flex w-full items-start gap-2 px-3 py-1.5 text-left text-xs enabled:hover:bg-muted/50"
                        onClick={() => open(i)}
                      >
                        {all && <ProjectDot project={i.project} className="mt-1.5" />}
                        <Icon className={cn("mt-0.5 size-3.5 shrink-0", TONE[i.tone])} />
                        <span className="line-clamp-2 min-w-0 flex-1 break-words">
                          <span className="text-muted-foreground">{i.actor} </span>
                          {i.ref && i.text.startsWith(`${i.ref} `) ? (
                            <>
                              <span className="font-mono">{i.ref}</span>
                              {i.text.slice(i.ref.length)}
                            </>
                          ) : (
                            i.text
                          )}
                        </span>
                        <Time at={i.at} className="mt-0.5 shrink-0 text-muted-foreground" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        ) : (
          <p className="p-4 text-sm text-muted-foreground">No activity yet — card moves, environment results and schedule runs show up here</p>
        )}
      </ScrollArea>
    </aside>
  );
}
