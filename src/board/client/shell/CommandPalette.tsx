// ⌘K: jump to any view or card, and run the owner's actions (message, pause, play and restart agents, env actions, schedules, theme).
import { useNavigate } from "@tanstack/react-router";
import { LayersIcon } from "lucide-react";
import { useState } from "react";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  NO_TMUX,
  crewAction,
  envAction,
  pauseSession,
  playSession,
  restartSession,
  runSchedule,
  setNewCardOpen,
  startSession,
  stopSession,
} from "../actions.ts";
import { useBoard } from "../api.ts";
import { ALL, ProjectDot, useProject, useProjects, useScopeBoards, useSelectProject, useSelection } from "../project.ts";
import { setTheme } from "../theme.ts";
import { navItems } from "./nav.ts";

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const selection = useSelection();
  const boards = useScopeBoards().flatMap((b) => (b.data ? [b.data] : []));
  const projects = useProjects();
  const select = useSelectProject();
  const [confirm, setConfirm] = useState<{ label: string; run: () => void } | null>(null);
  const close = () => {
    setConfirm(null);
    onOpenChange(false);
  };
  const run = (fn: () => unknown) => () => {
    close();
    void fn();
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={(v) => {
        if (!v) setConfirm(null);
        onOpenChange(v);
      }}
      title="Command palette"
      description="Search cards, views and actions"
    >
      <Command
        onKeyDown={(e) => {
          if (confirm && e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setConfirm(null);
          }
        }}
      >
        {confirm ? (
          <>
            <CommandInput placeholder={`${confirm.label}? ↵ to confirm, Esc to go back`} />
            <CommandList>
              <CommandGroup>
                <CommandItem value={confirm.label} onSelect={run(confirm.run)} className="text-destructive">
                  {confirm.label}
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </>
        ) : (
          <>
            <CommandInput placeholder="Search or run…" />
            <CommandList>
              <CommandEmpty>Nothing matches.</CommandEmpty>
              <CommandGroup heading="Projects">
                <CommandItem value="project All projects" onSelect={run(() => select(ALL))}>
                  <LayersIcon />
                  All projects
                </CommandItem>
                {projects.map((p) => (
                  <CommandItem key={p.id} value={`project ${p.name}`} onSelect={run(() => select(p.id))}>
                    <ProjectDot project={p} />
                    {p.name}
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandGroup heading="Navigate">
                {navItems(boards, selection === ALL).map((item) => (
                  <CommandItem key={item.to} value={`go ${item.label}`} onSelect={run(() => navigate({ to: item.to }))}>
                    <item.icon />
                    {item.label}
                  </CommandItem>
                ))}
              </CommandGroup>
              {selection !== ALL && <ProjectCommands run={run} setConfirm={setConfirm} />}
              <CommandGroup heading="Theme">
                {(["light", "dark", "system"] as const).map((m) => (
                  <CommandItem key={m} value={`theme ${m}`} onSelect={run(() => setTheme(m))}>
                    Theme: {m}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </>
        )}
      </Command>
    </CommandDialog>
  );
}

/** The selected project's cards, sessions, environments and schedules (not offered in All projects). */
function ProjectCommands({ run, setConfirm }: { run: (fn: () => unknown) => () => void; setConfirm: (c: { label: string; run: () => void }) => void }) {
  const data = useBoard();
  const project = useProject();
  const navigate = useNavigate();
  return (
    <>
              <CommandGroup heading="Cards">
                <CommandItem
                  value="new card"
                  onSelect={run(() => {
                    void navigate({ to: "/cards" });
                    setNewCardOpen(true);
                  })}
                >
                  New card
                </CommandItem>
                {data.cards.map((c) => (
                  <CommandItem
                    key={c.id}
                    value={`${c.id} — ${String(c.title ?? "")}`}
                    onSelect={run(() => navigate({ to: "/cards/$cardId", params: { cardId: c.id } }))}
                  >
                    <span className="font-mono text-xs">{c.id}</span>
                    <span className="truncate">{String(c.title ?? "")}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{c.status}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandGroup heading="Team">
                {data.crew.flatMap((slot) => {
                  const { role, instance, label } = slot;
                  const live = data.who.sessions.some((s) => s.label === label);
                  const kept = data.roster.some((e) => e.role === role && e.instance === instance);
                  const item = (name: string, onSelect: () => void, needsTmux = false) => {
                    const off = needsTmux && !data.tmux;
                    return (
                      <CommandItem key={name} value={name} disabled={off} onSelect={onSelect}>
                        {name}
                        {off && <span className="ml-auto text-xs text-muted-foreground">{NO_TMUX}</span>}
                      </CommandItem>
                    );
                  };
                  const pane = (tab: "prompt" | "contract") => run(() => navigate({ to: "/team/$role", params: { role }, search: { i: instance, tab } }));
                  return [
                    item(`Message ${label}`, run(() => navigate({ to: "/team", search: { to: label } }))),
                    item(`Play ${label}`, run(() => playSession(project, role, instance)), !live),
                    ...(slot.paused ? [] : [item(`Pause ${label}`, run(() => pauseSession(project, role, instance)))]),
                    ...(live
                      ? [
                          item(`Restart ${label}`, run(() => restartSession(project, role, instance)), true),
                          item(`Shut down ${label}`, () => setConfirm({ label: `Shut down ${label}`, run: () => void stopSession(project, role, instance) })),
                        ]
                      : slot.starting
                        ? []
                        : [item(`${kept ? "Resume" : "Start"} ${label} without a turn`, run(() => startSession(project, role, instance, false)), true)]),
                    // The prompt belongs to the role, not to an instance.
                    ...(instance === 1 ? [item(`Edit prompt of ${role}`, pane("prompt")), item(`Contract of ${role}`, pane("contract"))] : []),
                  ];
                })}
                <CommandItem value="Play all agents" onSelect={run(() => crewAction(project, "play-all"))}>
                  Play all agents
                </CommandItem>
                <CommandItem value="Pause all agents" onSelect={run(() => crewAction(project, "pause-all"))}>
                  Pause all agents
                </CommandItem>
                {data.who.sessions.length > 0 && (
                  <CommandItem value="Shut down all sessions" onSelect={() => setConfirm({ label: "Shut down all sessions", run: () => void crewAction(project, "stop-all") })}>
                    Shut down all sessions…
                  </CommandItem>
                )}
              </CommandGroup>
              {data.environments.length > 0 && (
                <CommandGroup heading="Environments">
                  {data.environments.flatMap((e) => [
                    <CommandItem key={`${e.copy}-start`} value={`Start ${e.copy}`} onSelect={run(() => envAction(project, e.copy, { action: "start" }))}>
                      Start {e.copy}
                    </CommandItem>,
                    <CommandItem key={`${e.copy}-restart`} value={`Restart ${e.copy}`} onSelect={run(() => envAction(project, e.copy, { action: "restart" }))}>
                      Restart {e.copy}
                    </CommandItem>,
                    <CommandItem
                      key={`${e.copy}-stop`}
                      value={`Stop ${e.copy}`}
                      onSelect={() => setConfirm({ label: `Stop ${e.copy}`, run: () => void envAction(project, e.copy, { action: "stop" }) })}
                    >
                      Stop {e.copy}…
                    </CommandItem>,
                    ...e.tasks.map((t) => (
                      <CommandItem
                        key={`${e.copy}-task-${t.name}`}
                        value={`Run ${t.name} on ${e.copy}`}
                        onSelect={run(() => envAction(project, e.copy, { action: "run", task: t.name }))}
                      >
                        Run {t.name} on {e.copy}
                      </CommandItem>
                    )),
                  ])}
                </CommandGroup>
              )}
              {data.schedules.length > 0 && (
                <CommandGroup heading="Schedules">
                  {data.schedules.map((s) => (
                    <CommandItem key={s.id} value={`Run ${s.id} now`} onSelect={run(() => runSchedule(project, s.id))}>
                      Run {s.id} now
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
    </>
  );
}
