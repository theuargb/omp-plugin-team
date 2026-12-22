// A crew slot row: state dot, inbox count, the card it is on (else its state or last card action); Pause or Play plus
// a ⋯ menu on hover. Shared slot helpers: session actions, open/close the agent pane, tag in the chat, team facts.
import { useNavigate } from "@tanstack/react-router";
import { MoreHorizontalIcon, PauseIcon, PlayIcon } from "lucide-react";
import { useState } from "react";
import { type BoardData, type CrewSlot, type WhoEntry } from "@/api.ts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NO_TMUX, crewAction, pauseSession, playSession, restartSession, startSession, stopSession } from "@/actions.ts";
import { useProject } from "@/project.ts";
import { ConfirmPopover } from "@/shell/ConfirmPopover.tsx";
import { when } from "@/format.ts";
import { PageSummary } from "@/shell/PageBar.tsx";
import { RowActions } from "@/shell/RowActions.tsx";
import { StatusDot } from "@/shell/StatusDot.tsx";
import { Elapsed, Time, useNow } from "@/shell/Time.tsx";
import { cn } from "@/lib/utils.ts";
import type { TeamSearch } from "@/search.ts";
import { cardAction } from "../../../../shared/activity.ts";
import { freshMail } from "./CrewChip.tsx";

export interface SlotInfo {
  live?: WhoEntry;
  ask?: BoardData["asks"][number];
  pending: number;
  kept?: BoardData["roster"][number];
  role?: BoardData["roles"][number];
  starting?: CrewSlot["starting"];
  paused?: string;
}

export function slotInfo(data: BoardData, slot: CrewSlot): SlotInfo {
  const live = data.who.sessions.find((s) => s.label === slot.label);
  // What waits for a role without an instance counts on its first slot.
  const pending = live ? live.pending : data.inbox.filter((i) => i.to === slot.label || (i.to === slot.role && slot.instance === 1)).length;
  return {
    live,
    pending,
    ask: data.asks.find((a) => a.label === slot.label),
    kept: data.roster.find((e) => e.role === slot.role && e.instance === slot.instance),
    role: data.roles.find((r) => r.name === slot.role),
    starting: live ? undefined : slot.starting,
    paused: slot.paused,
  };
}

/** Opens the slot's session without starting a turn: Start (no kept session), or Resume (the roster keeps one). */
export function StartButton({ data, slot }: { data: BoardData; slot: CrewSlot }) {
  const project = useProject();
  const [busy, run] = useBusy();
  const { kept, starting } = slotInfo(data, slot);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={!data.tmux || busy || !!starting}
      title={!data.tmux ? NO_TMUX : (starting?.detail ?? (kept ? `resume session ${kept.sessionId.slice(0, 8)} from ${when(kept.at)}, without starting a turn` : "open a session, without starting a turn"))}
      onClick={run(() => startSession(project, slot.role, slot.instance, false))}
    >
      {starting ? "Starting…" : kept ? "Resume only" : "Start only"}
    </Button>
  );
}

export function NewSessionButton({ data, slot }: { data: BoardData; slot: CrewSlot }) {
  const project = useProject();
  const [busy, run] = useBusy();
  const { kept, starting } = slotInfo(data, slot);
  if (!kept || starting) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={!data.tmux || busy}
      title={data.tmux ? `start a new session for ${kept.label}` : NO_TMUX}
      onClick={run(() => startSession(project, slot.role, slot.instance, true))}
    >
      New session
    </Button>
  );
}

function useBusy(): [boolean, (fn: () => Promise<boolean>) => () => void] {
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<boolean>) => async () => {
    setBusy(true);
    await fn();
    setBusy(false);
  };
  return [busy, (fn) => () => void run(fn)()];
}

/** Why Play is off for the slot, else what it does there. */
function playState(data: BoardData, info: SlotInfo): { off?: string; does: string } {
  const state = slotStatus(info);
  if (info.ask) return { off: "answer its question first", does: "" };
  if (info.live) return { does: state === "working" || state === "retrying" ? "Interrupt and continue" : "Continue" };
  if (!info.starting && !data.tmux) return { off: NO_TMUX, does: "" };
  return { does: info.starting ? "Continue once it is up" : info.kept ? "Resume the session and continue" : "Start a session and continue" };
}

/** Forces the agent on: after a pause, an error, a rate limit or a restart. */
export function PlayButton({ data, slot, label, ...props }: { data: BoardData; slot: CrewSlot; label?: string } & Pick<React.ComponentProps<typeof Button>, "size" | "variant">) {
  const project = useProject();
  const [busy, run] = useBusy();
  const { off, does } = playState(data, slotInfo(data, slot));
  return (
    <Button size="icon-xs" variant="outline" {...props} disabled={busy || !!off} aria-label={`Play ${slot.label}`} title={off ?? does} onClick={run(() => playSession(project, slot.role, slot.instance))}>
      <PlayIcon /> {label}
    </Button>
  );
}

/** Ends the agent's work and holds its messages back until Play; the process stays. */
export function PauseButton({ slot, label, ...props }: { slot: CrewSlot; label?: string } & Pick<React.ComponentProps<typeof Button>, "size" | "variant">) {
  const project = useProject();
  const [busy, run] = useBusy();
  return (
    <Button
      size="icon-xs"
      variant="outline"
      {...props}
      disabled={busy || !!slot.paused}
      aria-label={`Pause ${slot.label}`}
      title="End its turn and hold its messages until Play; the session stays open"
      onClick={run(() => pauseSession(project, slot.role, slot.instance))}
    >
      <PauseIcon /> {label}
    </Button>
  );
}

/** Restart / Shut down of a live session (the agent pane's session tab). */
export function SessionControls({ data, slot }: { data: BoardData; slot: CrewSlot }) {
  const project = useProject();
  const [busy, run] = useBusy();
  return (
    <>
      <Button size="sm" variant="outline" disabled={!data.tmux || busy} title={data.tmux ? "close, then resume the same session" : NO_TMUX} onClick={run(() => restartSession(project, slot.role, slot.instance))}>
        Restart
      </Button>
      <ConfirmPopover title={`Shut down ${slot.label}? Its omp process ends; the session can be resumed.`} action="Shut down" onConfirm={run(() => stopSession(project, slot.role, slot.instance))}>
        <Button size="sm" variant="destructive" disabled={busy}>
          Shut down
        </Button>
      </ConfirmPopover>
    </>
  );
}

/** Play all / Pause all, and the whole crew's sessions in the menu (Team and Town). */
export function CrewBulkActions({ data }: { data: BoardData }) {
  const project = useProject();
  const [busy, run] = useBusy();
  const [stopOpen, setStopOpen] = useState(false);
  const live = data.who.sessions.length;
  const states = data.crew.map((slot) => slotStatus(slotInfo(data, slot)));
  const offline = states.filter((s) => s === "offline").length;
  const held = states.filter((s) => s === "offline" || s === "paused" || s === "error").length;
  const running = data.crew.filter((slot) => !slot.paused && data.who.sessions.some((s) => s.label === slot.label)).length;
  return (
    <div className="relative flex items-center gap-1">
      <Button
        size="xs"
        variant="outline"
        disabled={busy || held === 0}
        title={held ? `continue ${held} paused, failed or closed agent${held === 1 ? "" : "s"}; working ones are left alone` : "every agent is on"}
        onClick={run(() => crewAction(project, "play-all"))}
      >
        <PlayIcon /> Play all
      </Button>
      <Button size="xs" variant="outline" disabled={busy || running === 0} title="end every turn and hold messages; the sessions stay open" onClick={run(() => crewAction(project, "pause-all"))}>
        <PauseIcon /> Pause all
      </Button>
      <ConfirmPopover title={`Shut down all ${live} running session${live === 1 ? "" : "s"}?`} action="Shut down all" open={stopOpen} onOpenChange={setStopOpen} onConfirm={run(() => crewAction(project, "stop-all"))}>
        <button type="button" tabIndex={-1} aria-hidden className="pointer-events-none absolute inset-0" />
      </ConfirmPopover>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="icon-xs" variant="ghost" aria-label="More crew actions" />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuItem disabled={busy || !data.tmux || offline === 0} title={data.tmux ? undefined : NO_TMUX} onClick={run(() => crewAction(project, "start-all"))}>
            Start all without a turn
          </DropdownMenuItem>
          <DropdownMenuItem disabled={busy || live === 0} onClick={() => setStopOpen(true)}>
            Shut down all…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The two pages that show crew slots; both route as `<base>/$role?i=&tab=`. */
export type Base = "/team" | "/town";

export function openSlot(navigate: ReturnType<typeof useNavigate>, base: Base, role: string, i: number, tab: TeamSearch["tab"] = "session") {
  void navigate({ to: `${base}/$role`, params: { role }, search: { i, tab } });
}

export function closeSlot(navigate: ReturnType<typeof useNavigate>, base: Base) {
  void navigate({ to: base });
}

/** Tags `label` in the team chat's message box; on Team the open agent pane stays. */
export function tagInChat(navigate: ReturnType<typeof useNavigate>, base: Base, label: string) {
  if (base === "/team") void navigate({ to: ".", search: (s: Record<string, unknown>) => ({ ...s, to: label }), replace: true });
  else void navigate({ to: "/team", search: { to: label } });
}

/** `8 roles · 6 live · 2 working · 3 pending · 1 locks held`, zero counts left out. */
export function teamFacts(data: BoardData): string {
  const live = data.who.sessions.length;
  const asking = data.asks.length;
  const working = data.who.sessions.filter((s) => s.busy && !data.asks.some((a) => a.label === s.label)).length;
  const paused = data.crew.filter((c) => c.paused).length;
  const pending = data.who.sessions.reduce((n, s) => n + s.pending, 0) + data.who.idleRoles.reduce((n, r) => n + r.pending, 0);
  const held = data.locks.filter((l) => l.holders.length > 0).length;
  return [`${data.roles.length} roles`, live && `${live} live`, asking && `${asking} waiting for you`, working && `${working} working`, paused && `${paused} paused`, pending && `${pending} pending`, held && `${held} locks held`]
    .filter(Boolean)
    .join(" · ");
}

export function TeamSummary({ data }: { data: BoardData }) {
  return <PageSummary>{teamFacts(data)}</PageSummary>;
}

export type SlotState = "offline" | "starting" | "asking" | "paused" | "retrying" | "error" | "working" | "idle";

export function slotStatus(info: SlotInfo): SlotState {
  if (info.ask) return "asking";
  if (info.paused) return "paused";
  if (!info.live) return info.starting ? "starting" : "offline";
  return info.live.problem?.kind ?? (info.live.busy ? "working" : "idle");
}

/** What a start in flight is doing or waiting for, and for how long. */
export function StartProgress({ starting }: { starting: NonNullable<SlotInfo["starting"]> }) {
  return (
    <>
      {starting.detail} · <Elapsed since={starting.since} />
    </>
  );
}

/** What a paused agent's session is doing. */
function PauseProgress({ info }: { info: SlotInfo }) {
  if (info.live?.busy) return <>ending its turn</>;
  return (
    <>
      <Elapsed since={info.paused!} />
      {!info.live && !info.starting && " · not running"}
    </>
  );
}

export function SlotStatus({ info }: { info: SlotInfo }) {
  const state = slotStatus(info);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <StatusDot state={state} />
      {state === "working" && info.live?.busySince && (
        <span className="text-muted-foreground">
          for <Elapsed since={info.live.busySince} />
        </span>
      )}
      {state === "paused" && (
        <span className="text-muted-foreground">
          <PauseProgress info={info} />
        </span>
      )}
      {info.starting && (
        <span className="text-muted-foreground">
          <StartProgress starting={info.starting} />
        </span>
      )}
      {info.live?.problem && state !== "paused" && (
        <span className="min-w-0 truncate text-muted-foreground" title={info.live.problem.text}>
          {info.live.problem.text}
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
        <span title={state === "offline" ? "not running" : (info.starting?.detail ?? state)}>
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
              <>
                <ConfirmPopover
                  title={`Shut down ${slot.label}? Its omp process ends; the session can be resumed.`}
                  action="Shut down"
                  open={stopOpen}
                  onOpenChange={setStopOpen}
                  onConfirm={() => void stopSession(project, slot.role, slot.instance)}
                >
                  <button type="button" tabIndex={-1} aria-hidden className="size-0 p-0" />
                </ConfirmPopover>
                {state === "working" || state === "asking" ? <PauseButton slot={slot} /> : <PlayButton data={data} slot={slot} />}
              </>
            }
            menu={
              <>
                <DropdownMenuItem onClick={() => tagInChat(navigate, base, slot.label)}>Message</DropdownMenuItem>
                {state === "working" ? (
                  <DropdownMenuItem onClick={() => void playSession(project, slot.role, slot.instance)}>Interrupt and continue</DropdownMenuItem>
                ) : (
                  !slot.paused && state !== "asking" && <DropdownMenuItem onClick={() => void pauseSession(project, slot.role, slot.instance)}>Pause</DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                {info.live ? (
                  <>
                    <DropdownMenuItem disabled={!data.tmux} title={data.tmux ? undefined : NO_TMUX} onClick={() => void restartSession(project, slot.role, slot.instance)}>
                      Restart
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setStopOpen(true)}>Shut down…</DropdownMenuItem>
                  </>
                ) : (
                  <DropdownMenuItem disabled={!data.tmux || !!info.starting} title={data.tmux ? undefined : NO_TMUX} onClick={() => void startSession(project, slot.role, slot.instance, false)}>
                    {info.kept ? "Resume" : "Start"} without a turn
                  </DropdownMenuItem>
                )}
                {info.kept && !info.live && (
                  <DropdownMenuItem disabled={!data.tmux || !!info.starting} onClick={() => void startSession(project, slot.role, slot.instance, true)}>
                    New session
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => go("inbox")}>Inbox</DropdownMenuItem>
                <DropdownMenuItem onClick={() => go("prompt")}>Edit prompt</DropdownMenuItem>
                <DropdownMenuItem onClick={() => go("contract")}>Contract</DropdownMenuItem>
              </>
            }
          />
        </div>
      </div>
      <div className="min-w-0 truncate pl-[26px] text-xs text-muted-foreground">
        {info.ask ? (
          <span className="text-warn">Waiting for you · {info.ask.fields[0].question}</span>
        ) : state === "paused" ? (
          <>
            paused · <PauseProgress info={info} />
          </>
        ) : info.live?.problem ? (
          <span className={state === "error" ? "text-fail" : "text-warn"} title={info.live.problem.text}>
            {info.live.problem.text}
          </span>
        ) : info.starting ? (
          <StartProgress starting={info.starting} />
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
            <Elapsed since={slot.lastEvent.at} /> ago · <span className="font-mono">{slot.lastEvent.id}</span> {cardAction(slot.lastEvent)}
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
