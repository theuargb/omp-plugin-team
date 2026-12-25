// The app's one header row: project + hub status, the page tabs (icon + label, grouped), ⌘K, pings, activity, theme,
// accounts.
import { Link, useRouterState } from "@tanstack/react-router";
import { BellIcon, MonitorIcon, MoonIcon, PanelRightIcon, SearchIcon, SunIcon } from "lucide-react";
import { Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ALL, ProjectDot, useScopeBoards, useSelection, useSwitchProject } from "../project.ts";
import { useTheme } from "../theme.ts";
import { waitsOnOwner } from "../views/cards/helpers.ts";
import { Accounts } from "./Accounts.tsx";
import { navGroups } from "./nav.ts";
import { ProjectSwitcher } from "./ProjectSwitcher.tsx";
import { Time } from "./Time.tsx";

const TONE = { warn: "bg-warn/15 text-warn", fail: "bg-fail/15 text-fail" } as const;

function Pages() {
  const boards = useScopeBoards().flatMap((b) => (b.data ? [b.data] : []));
  const all = useSelection() === ALL;
  const path = useRouterState({ select: (s) => s.location.pathname });
  return (
    <nav className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
      {navGroups(boards, all).map((group, g) => (
        <Fragment key={g}>
          {g > 0 && <span className="mx-1.5 h-4 w-px shrink-0 bg-border" />}
          {group.map((item) => {
            const active = path === item.to || path.startsWith(`${item.to}/`);
            const base = "flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium transition-colors";
            const body = (
              <>
                <item.icon className="size-4" />
                <span className="hidden xl:inline">{item.label}</span>
                {!!item.count && (
                  <span className={cn("rounded px-1 text-[11px] leading-4 tabular-nums", item.tone ? TONE[item.tone] : "bg-muted text-muted-foreground")}>
                    {item.count}
                  </span>
                )}
              </>
            );
            if (item.disabled)
              return (
                <Tooltip key={item.to}>
                  <TooltipTrigger render={<span className={cn(base, "cursor-not-allowed text-muted-foreground/50")} />}>{body}</TooltipTrigger>
                  <TooltipContent>Pick a project</TooltipContent>
                </Tooltip>
              );
            return (
              <Tooltip key={item.to}>
                <TooltipTrigger
                  render={
                    <Link
                      to={item.to}
                      className={cn(
                        base,
                        active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                      )}
                    />
                  }
                >
                  {body}
                </TooltipTrigger>
                <TooltipContent className="xl:hidden">{item.label}</TooltipContent>
              </Tooltip>
            );
          })}
        </Fragment>
      ))}
    </nav>
  );
}

function OwnerPings() {
  const boards = useScopeBoards();
  const all = useSelection() === ALL;
  const switchProject = useSwitchProject();
  const [open, setOpen] = useState(false);
  const asks = boards.flatMap((b) => (b.data?.asks ?? []).map((ask) => ({ project: b.project, ask }))).sort((a, b) => a.ask.at.localeCompare(b.ask.at));
  const pings = boards.flatMap((b) => (b.data?.cards ?? []).filter(waitsOnOwner).map((card) => ({ project: b.project, card })));
  const count = pings.length + asks.length;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Waiting on you" className="relative" />}>
        <BellIcon />
        {count > 0 && <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-warn px-1 text-[10px] leading-4 font-semibold text-background">{count}</span>}
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70vh] w-96 gap-0 overflow-auto p-1">
        <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Waiting on you</div>
        {asks.map(({ project, ask }) => (
          <button
            key={`${project.id}-${ask.id}`}
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-accent"
            onClick={() => {
              setOpen(false);
              switchProject(project.id, "/team/$role", { role: ask.role }, { i: ask.instance, tab: "session" });
            }}
          >
            {all && <ProjectDot project={project} />}
            <span className="font-mono text-xs text-warn">{ask.label}</span>
            <span className="min-w-0 flex-1 truncate">{ask.fields[0].question}</span>
            <Time at={ask.at} className="text-xs text-muted-foreground" />
          </button>
        ))}
        {pings.map(({ project, card: c }) => (
          <button
            key={`${project.id}-${c.id}`}
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-accent"
            onClick={() => {
              setOpen(false);
              switchProject(project.id, "/cards/$cardId", { cardId: c.id });
            }}
          >
            {all && <ProjectDot project={project} />}
            <span className="font-mono text-xs text-muted-foreground">{c.id}</span>
            <span className="min-w-0 flex-1 truncate">{String(c.title ?? "")}</span>
            {c.at && <Time at={String(c.at)} className="text-xs text-muted-foreground" />}
          </button>
        ))}
        {count === 0 && <div className="px-2 py-3 text-[13px] text-muted-foreground">Nothing waits on you.</div>}
      </PopoverContent>
    </Popover>
  );
}

function ThemeToggle() {
  const [mode, setMode] = useTheme();
  const next = mode === "system" ? "light" : mode === "light" ? "dark" : "system";
  const Icon = mode === "system" ? MonitorIcon : mode === "light" ? SunIcon : MoonIcon;
  return (
    <Button size="icon-sm" variant="ghost" aria-label={`Theme: ${mode} (switch to ${next})`} title={`theme: ${mode}`} onClick={() => setMode(next)}>
      <Icon />
    </Button>
  );
}

export function TopNav({ onSearch, onToggleActivity, activity }: { onSearch: () => void; onToggleActivity: () => void; activity: boolean }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
      <ProjectSwitcher />
      <span className="h-4 w-px shrink-0 bg-border" />
      <Pages />
      <div className="flex-1" />
      <Button variant="outline" size="sm" className="w-56 shrink-0 justify-start gap-2 text-muted-foreground" onClick={onSearch}>
        <SearchIcon />
        <span className="flex-1 text-left">Search or run…</span>
        <Kbd>⌘K</Kbd>
      </Button>
      <OwnerPings />
      <Button size="icon-sm" variant={activity ? "secondary" : "ghost"} aria-label="Toggle activity" aria-pressed={activity} onClick={onToggleActivity}>
        <PanelRightIcon />
      </Button>
      <ThemeToggle />
      <Accounts />
    </header>
  );
}
