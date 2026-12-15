// ⌘K: jump to any view or card, and run the owner's actions (start/stop sessions, env actions, schedules, theme).
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  NO_TMUX,
  envAction,
  interruptSession,
  restartSession,
  runSchedule,
  setNewCardOpen,
  startAllSessions,
  startSession,
  stopAllSessions,
  stopSession,
} from "../actions.ts";
import { useBoard } from "../api.ts";
import { setTheme } from "../theme.ts";
import { navItems } from "./nav.ts";

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const data = useBoard();
  const navigate = useNavigate();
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
              <CommandGroup heading="Navigate">
                {navItems(data).map((item) => (
                  <CommandItem key={item.to} value={`go ${item.label}`} onSelect={run(() => navigate({ to: item.to }))}>
                    <item.icon />
                    {item.label}
                  </CommandItem>
                ))}
              </CommandGroup>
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
                {data.crew
                  .filter((slot) => !data.who.sessions.some((s) => s.role === slot.role && s.instance === slot.instance))
                  .map((slot) => {
                    const kept = data.roster.some((e) => e.role === slot.role && e.instance === slot.instance);
                    const label = `${kept ? "Resume" : "Start"} ${slot.label}`;
                    return (
                      <CommandItem
                        key={slot.label}
                        value={label}
                        disabled={!data.tmux}
                        keywords={data.tmux ? undefined : [NO_TMUX]}
                        onSelect={run(() => startSession(slot.role, slot.instance, false))}
                      >
                        {label}
                        {!data.tmux && <span className="ml-auto text-xs text-muted-foreground">{NO_TMUX}</span>}
                      </CommandItem>
                    );
                  })}
                {data.who.sessions.length < data.crew.length && (
                  <CommandItem value="Start all sessions" disabled={!data.tmux} keywords={data.tmux ? undefined : [NO_TMUX]} onSelect={run(startAllSessions)}>
                    Start all sessions
                    {!data.tmux && <span className="ml-auto text-xs text-muted-foreground">{NO_TMUX}</span>}
                  </CommandItem>
                )}
                {data.who.sessions.length > 0 && (
                  <CommandItem value="Stop all sessions" onSelect={() => setConfirm({ label: "Stop all sessions", run: () => void stopAllSessions() })}>
                    Stop all sessions…
                  </CommandItem>
                )}
                {data.who.sessions.flatMap((s) => [
                  <CommandItem
                    key={`${s.label}-restart`}
                    value={`Restart ${s.label}`}
                    disabled={!data.tmux}
                    keywords={data.tmux ? undefined : [NO_TMUX]}
                    onSelect={run(() => restartSession(s.role, s.instance))}
                  >
                    Restart {s.label}
                    {!data.tmux && <span className="ml-auto text-xs text-muted-foreground">{NO_TMUX}</span>}
                  </CommandItem>,
                  ...(s.busy
                    ? [
                        <CommandItem key={`${s.label}-interrupt`} value={`Interrupt ${s.label}`} onSelect={run(() => interruptSession(s.role, s.instance))}>
                          Interrupt {s.label}
                        </CommandItem>,
                      ]
                    : []),
                  <CommandItem
                    key={`${s.label}-stop`}
                    value={`Stop ${s.label}`}
                    onSelect={() => setConfirm({ label: `Stop ${s.label}`, run: () => void stopSession(s.role, s.instance) })}
                  >
                    Stop {s.label}…
                  </CommandItem>,
                ])}
                {data.roles.map((r) => (
                  <CommandItem
                    key={r.name}
                    value={`Message ${r.name}`}
                    onSelect={run(() => navigate({ to: "/team/$role", params: { role: r.name }, search: { tab: "message" } }))}
                  >
                    Message {r.name}
                  </CommandItem>
                ))}
              </CommandGroup>
              {data.environments.length > 0 && (
                <CommandGroup heading="Environments">
                  {data.environments.flatMap((e) => [
                    <CommandItem key={`${e.copy}-start`} value={`Start ${e.copy}`} onSelect={run(() => envAction(e.copy, { action: "start" }))}>
                      Start {e.copy}
                    </CommandItem>,
                    <CommandItem key={`${e.copy}-restart`} value={`Restart ${e.copy}`} onSelect={run(() => envAction(e.copy, { action: "restart" }))}>
                      Restart {e.copy}
                    </CommandItem>,
                    <CommandItem
                      key={`${e.copy}-stop`}
                      value={`Stop ${e.copy}`}
                      onSelect={() => setConfirm({ label: `Stop ${e.copy}`, run: () => void envAction(e.copy, { action: "stop" }) })}
                    >
                      Stop {e.copy}…
                    </CommandItem>,
                    ...e.tasks.map((t) => (
                      <CommandItem
                        key={`${e.copy}-task-${t.name}`}
                        value={`Run ${t.name} on ${e.copy}`}
                        onSelect={run(() => envAction(e.copy, { action: "run", task: t.name }))}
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
                    <CommandItem key={s.id} value={`Run ${s.id} now`} onSelect={run(() => runSchedule(s.id))}>
                      Run {s.id} now
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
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
