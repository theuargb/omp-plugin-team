// Header project switcher: the selected project (or All projects) with the hub's live state; the menu lists every
// project with its live sessions, waiting asks and config problems.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangleIcon, CheckIcon, ChevronDownIcon, LayersIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { api, type DaemonHealth } from "../api.ts";
import { useLiveFeed } from "../live.ts";
import { ALL, ProjectDot, useProjects, useSelectProject, useSelection } from "../project.ts";

export function ProjectSwitcher() {
  const projects = useProjects();
  const selection = useSelection();
  const select = useSelectProject();
  const live = useLiveFeed();
  const health = useQuery({ queryKey: ["health"], queryFn: () => api<DaemonHealth>("GET", "health"), staleTime: 60_000 });
  const current = projects.find((p) => p.id === selection);
  const all = selection === ALL;
  const sessions = projects.reduce((n, p) => n + p.sessions, 0);
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger render={<DropdownMenuTrigger className="flex h-8 min-w-0 shrink-0 items-center gap-2 rounded-md px-2 outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring" />}>
          <span className={cn("flex shrink-0 items-center", !live && "animate-pulse")}>
            {all || !current ? <LayersIcon className="size-4" /> : <ProjectDot project={current} className="size-2" />}
          </span>
          <span className="truncate font-semibold tracking-tight">{all ? "All projects" : (current?.name ?? "…")}</span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </TooltipTrigger>
        <TooltipContent>
          {live ? "hub live" : "reconnecting…"}
          {health.data && ` · v${health.data.version}`}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" className="w-96">
        <DropdownMenuItem onClick={() => select(ALL)}>
          <LayersIcon />
          <span className="flex-1">All projects</span>
          {sessions > 0 && <span className="text-xs text-muted-foreground tabular-nums">{sessions} live</span>}
          {all && <CheckIcon />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {projects.map((p) => {
          const error = p.configError || p.trackerError;
          return (
            <DropdownMenuItem key={p.id} onClick={() => select(p.id)}>
              <ProjectDot project={p} />
              <span className="shrink-0 font-medium">{p.name}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={p.root}>
                {p.root}
              </span>
              {error && (
                <span title={error} className="shrink-0">
                  <AlertTriangleIcon className="size-3.5 text-fail" />
                </span>
              )}
              {p.asks > 0 && <span className="rounded bg-warn/15 px-1 text-[11px] leading-4 text-warn tabular-nums">{p.asks}</span>}
              {p.sessions > 0 && <span className="rounded bg-muted px-1 text-[11px] leading-4 text-muted-foreground tabular-nums">{p.sessions}</span>}
              {selection === p.id && <CheckIcon />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
