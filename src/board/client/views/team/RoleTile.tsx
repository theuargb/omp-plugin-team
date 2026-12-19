// A crew slot row: state dot, inbox count, the card it is on (else its state or last card action); Start/Resume or
// Message plus a ⋯ menu on hover. Shared slot helpers (open/close the role pane, Start, team facts).
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { type BoardData, type CrewSlot, type WhoEntry } from "@/api.ts";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { NO_TMUX, interruptSession, restartSession, startAllSessions, startSession, stopAllSessions, stopSession } from "@/actions.ts";
import { useProject } from "@/project.ts";
import { ConfirmPopover } from "@/shell/ConfirmPopover.tsx";
import { localWhen, when } from "@/format.ts";
import { PageSummary } from "@/shell/PageBar.tsx";
import { RowActions } from "@/shell/RowActions.tsx";
import { StatusDot } from "@/shell/StatusDot.tsx";
import { Time, useNow } from "@/shell/Time.tsx";
import { cn } from "@/lib/utils.ts";
import type { TeamSearch } from "@/search.ts";
import { cardEventText } from "../../../../shared/activity.ts";
import { freshMail } from "./CrewChip.tsx";

export interface SlotInfo {
  live?: WhoEntry;
  ask?: BoardData["asks"][number];
  pending: number;
  kept?: BoardData["roster"][number];
  role?: BoardData["roles"][number];
}

export function slotInfo(data: BoardData, slot: CrewSlot): SlotInfo {
  const live = data.who.sessions.find((s) => s.label === slot.label);
  const pending = live ? live.pending : slot.instance === 1 ? (data.who.idleRoles.find((i) => i.role === slot.role)?.pending ?? 0) : 0;
  return {
    live,
    pending,
    ask: data.asks.find((a) => a.label === slot.label),
    kept: data.roster.find((e) => e.role === slot.role && e.instance === slot.instance),
    role: data.roles.find((r) => r.name === slot.role),
  };
}

/** Start (no kept session), or Resume (the roster keeps one); `New` is offered separately via `NewSessionButton`. */
export function StartButton({ data, slot, size = "xs", variant = "default" }: { data: BoardData; slot: CrewSlot; size?: "xs" | "sm"; variant?: "default" | "ghost" | "outline" }) {
  const project = useProject();
  const [busy, setBusy] = useState(false);
  const { kept } = slotInfo(data, slot);
  const go = async (fresh: boolean) => {
    setBusy(true);
    await startSession(project, slot.role, slot.instance, fresh);
    setBusy(false);
  };
  return (
    <Button
      size={size}
      variant={variant}
      disabled={!data.tmux || busy}
      title={!data.tmux ? NO_TMUX : kept ? `resume session ${kept.sessionId.slice(0, 8)} from ${when(kept.at)}` : undefined}
      onClick={(e) => {
        e.stopPropagation();
        void go(false);
      }}
    >
      {kept ? "Resume" : "Start"}
    </Button>
  );
}

export function NewSessionButton({ data, slot, size = "xs" }: { data: BoardData; slot: CrewSlot; size?: "xs" | "sm" }) {
  const project = useProject();
  const [busy, setBusy] = useState(false);
  const { kept } = slotInfo(data, slot);
  if (!kept) return null;
  return (
    <Button
      size={size}
      variant="outline"
      disabled={!data.tmux || busy}
      title={data.tmux ? `start a new session for ${kept.label}` : NO_TMUX}
      onClick={async () => {
        setBusy(true);
        await startSession(project, slot.role, slot.instance, true);
        setBusy(false);
      }}
    >
      New
    </Button>
  );
}

/** Interrupt / Restart / Stop of a live session (the role pane's session tab). */
export function SessionControls({ data, slot, live }: { data: BoardData; slot: CrewSlot; live: WhoEntry }) {
  const project = useProject();
  const [busy, setBusy] = useState<string | null>(null);
  const run = (name: string, fn: () => Promise<boolean>) => async () => {
    setBusy(name);
    await fn();
    setBusy(null);
  };
  return (
    <>
      <Button size="sm" variant="outline" disabled={!live.busy || busy !== null} title={live.busy ? "end the current turn" : "idle"} onClick={run("interrupt", () => interruptSession(project, slot.role, slot.instance))}>
        Interrupt
      </Button>
      <Button size="sm" variant="outline" disabled={!data.tmux || busy !== null} title={data.tmux ? "stop, then resume the same session" : NO_TMUX} onClick={run("restart", () => restartSession(project, slot.role, slot.instance))}>
        {busy === "restart" ? "Restarting…" : "Restart"}
      </Button>
      <ConfirmPopover title={`Stop ${slot.label}?`} action="Stop" onConfirm={run("stop", () => stopSession(project, slot.role, slot.instance))}>
        <Button size="sm" variant="destructive" disabled={busy !== null}>
          Stop
        </Button>
      </ConfirmPopover>
    </>
  );
}

/** Start every slot that is not running / stop every live session (Team and Town). */
export function CrewBulkActions({ data }: { data: BoardData }) {
  const project = useProject();
  const [busy, setBusy] = useState(false);
  const live = data.who.sessions.length;
  const offline = data.crew.length - live;
  const run = (fn: () => Promise<boolean>) => async () => {
    setBusy(true);
    await fn();
    setBusy(false);
  };
  return (
    <div className="flex items-center gap-1">
      <Button
        size="xs"
        variant="outline"
        disabled={!data.tmux || busy || offline === 0}
        title={!data.tmux ? NO_TMUX : `start or resume ${offline} slot${offline === 1 ? "" : "s"} in tmux session “${data.tmuxSession}”`}
        onClick={run(() => startAllSessions(project))}
      >
        {busy ? "Starting…" : "Start all"}
      </Button>
      <ConfirmPopover title={`Stop all ${live} running session${live === 1 ? "" : "s"}?`} action="Stop all" onConfirm={run(() => stopAllSessions(project))}>
        <Button size="xs" variant="outline" disabled={busy || live === 0}>
          Stop all
        </Button>
      </ConfirmPopover>
    </div>
  );
}

/** The two pages that show crew slots; both route as `<base>/$role?i=&tab=`. */
export type Base = "/team" | "/town";

export function openSlot(navigate: ReturnType<typeof useNavigate>, base: Base, role: string, i: number, tab: TeamSearch["tab"] = "session") {
  const search = { i, tab };
  // Team keeps its card filters across slot changes.
  if (base === "/team") void navigate({ to: "/team/$role", params: { role }, search: (s) => ({ ...s, ...search }) });
  else void navigate({ to: "/town/$role", params: { role }, search });
}

export function closeSlot(navigate: ReturnType<typeof useNavigate>, base: Base) {
  if (base === "/team") void navigate({ to: "/team", search: true });
  else void navigate({ to: "/town" });
}

/** `8 roles · 6 live · 2 working · 3 pending · 1 locks held`, zero counts left out. */
export function teamFacts(data: BoardData): string {
  const live = data.who.sessions.length;
  const asking = data.asks.length;
  const working = data.who.sessions.filter((s) => s.busy && !data.asks.some((a) => a.label === s.label)).length;
  const pending = data.who.sessions.reduce((n, s) => n + s.pending, 0) + data.who.idleRoles.reduce((n, r) => n + r.pending, 0);
  const held = data.locks.filter((l) => l.holders.length > 0).length;
  return [`${data.roles.length} roles`, live && `${live} live`, asking && `${asking} waiting for you`, working && `${working} working`, pending && `${pending} pending`, held && `${held} locks held`]
    .filter(Boolean)
    .join(" · ");
}

export function TeamSummary({ data }: { data: BoardData }) {
  return <PageSummary>{teamFacts(data)}</PageSummary>;
}

/** Compact duration since `since` ("45s", "12m", "3h"), title = exact time. */
export function Elapsed({ since }: { since: string }) {
  const now = useNow();
  const s = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  const text = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
  return (
    <span title={localWhen(since)} className="tabular-nums">
      {text}
    </span>
  );
}

export function slotStatus(info: SlotInfo): "offline" | "asking" | "working" | "idle" {
  return !info.live ? "offline" : info.ask ? "asking" : info.live.busy ? "working" : "idle";
}

export function SlotStatus({ info }: { info: SlotInfo }) {
  const state = slotStatus(info);
  return (
    <span className="inline-flex items-center gap-1.5">
      <StatusDot state={state} />
      {state === "working" && info.live?.busySince && (
        <span className="text-muted-foreground">
          for <Elapsed since={info.live.busySince} />
        </span>
      )}
    </span>
  );
}

export const chip = "rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground";

export function CrewRow({ data, slot, selected, highlighted, base }: { data: BoardData; slot: CrewSlot; selected: boolean; highlighted: boolean; base: Base }) {
  const project = useProject();
  const navigate = useNavigate();
  const now = useNow();
  const info = slotInfo(data, slot);
  const go = (tab?: TeamSearch["tab"]) => openSlot(navigate, base, slot.role, slot.instance, tab);
  const state = slotStatus(info);
  const focus = slot.focus ? data.cards.find((c) => c.id === slot.focus) : undefined;
  const mail = freshMail(data, slot, now);
  const [stopOpen, setStopOpen] = useState(false);
  return (
    <div
      data-nav-key={slot.label}
      role="button"
      tabIndex={0}
      onClick={() => go()}
      onKeyDown={(e) => e.key === "Enter" && go()}
      title={slot.branch ? `branch ${slot.branch}` : undefined}
      className={cn(
        "group/row relative flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-[13px] hover:bg-accent/40",
        selected && "bg-accent",
        highlighted && "ring-1 ring-inset ring-ring",
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="w-5 shrink-0 text-center leading-none">{info.role?.emoji ?? "•"}</span>
        <span className={cn("min-w-0 truncate font-mono font-medium", state === "offline" && "text-muted-foreground")}>{slot.label}</span>
        <span title={state === "offline" ? "not running" : state}>
          <StatusDot state={state} label={null} />
        </span>
        {state === "offline" && info.role?.whenStopped === "start" && (
          <span className="shrink-0 text-[11px] text-muted-foreground" title="starts on wake: a card wake, message or ping starts this session">
            on wake
          </span>
        )}
        {info.pending > 0 && (
          <span className="rounded bg-warn/15 px-1 text-[11px] leading-4 text-warn tabular-nums" title="undelivered inbox">
            {info.pending}
          </span>
        )}
        {mail > 0 && (
          <span className="animate-pulse text-xs text-primary" aria-label={`${mail} new`}>
            ✉
          </span>
        )}
        {/* Over the row's right edge on hover, so hidden actions never cut the label short. */}
        <div className="absolute top-1 right-1 rounded-md group-focus-within/row:bg-background group-hover/row:bg-background">
          <RowActions
            primary={
              info.live ? (
                <>
                  <ConfirmPopover title={`Stop ${slot.label}?`} action="Stop" open={stopOpen} onOpenChange={setStopOpen} onConfirm={() => void stopSession(project, slot.role, slot.instance)}>
                    <button type="button" tabIndex={-1} aria-hidden className="size-0 p-0" />
                  </ConfirmPopover>
                  <Button size="xs" variant="outline" onClick={() => go("message")}>
                    Message
                  </Button>
                </>
              ) : (
                <StartButton data={data} slot={slot} variant="outline" />
              )
            }
            menu={
              <>
                {info.live && (
                  <>
                    <DropdownMenuItem disabled={!info.live.busy} onClick={() => void interruptSession(project, slot.role, slot.instance)}>
                      Interrupt turn
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={!data.tmux} title={data.tmux ? undefined : NO_TMUX} onClick={() => void restartSession(project, slot.role, slot.instance)}>
                      Restart
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setStopOpen(true)}>Stop…</DropdownMenuItem>
                    <DropdownMenuSeparator />
                  </>
                )}
                {info.kept && !info.live && (
                  <DropdownMenuItem disabled={!data.tmux} onClick={() => void startSession(project, slot.role, slot.instance, true)}>
                    New session
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => go("message")}>Message</DropdownMenuItem>
                <DropdownMenuItem onClick={() => go("inbox")}>Inbox</DropdownMenuItem>
                <DropdownMenuItem onClick={() => go("contract")}>Contract</DropdownMenuItem>
              </>
            }
          />
        </div>
      </div>
      <div className="min-w-0 truncate pl-[26px] text-xs text-muted-foreground">
        {info.ask ? (
          <span className="text-warn">Waiting for you · {info.ask.fields[0].question}</span>
        ) : focus ? (
          <>
            on <span className="font-mono">{focus.id}</span> · {focus.status}
            {info.live?.busySince && (
              <>
                {" "}
                · <Elapsed since={info.live.busySince} />
              </>
            )}
          </>
        ) : info.live?.busySince ? (
          <>
            working · <Elapsed since={info.live.busySince} />
          </>
        ) : slot.lastEvent ? (
          <>
            {cardEventText(slot.lastEvent)} · <Time at={slot.lastEvent.at} />
          </>
        ) : state === "offline" ? (
          "not running"
        ) : (
          "no card activity yet"
        )}
      </div>
    </div>
  );
}
