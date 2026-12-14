// A role slot tile: status, inbox count, last card action, branch; Start/Resume or Message plus a ⋯ menu.
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { type BoardData, type CrewSlot, type WhoEntry } from "@/api.ts";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { NO_TMUX, startSession } from "@/actions.ts";
import { localWhen, when } from "@/format.ts";
import { PageSummary } from "@/shell/PageBar.tsx";
import { RowActions } from "@/shell/RowActions.tsx";
import { StatusDot } from "@/shell/StatusDot.tsx";
import { Time, useNow } from "@/shell/Time.tsx";
import { cn } from "@/lib/utils.ts";
import type { TeamSearch } from "@/search.ts";
import { cardEventText } from "../../../../shared/activity.ts";

export interface SlotInfo {
  live?: WhoEntry;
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
    kept: data.roster.find((e) => e.role === slot.role && e.instance === slot.instance),
    role: data.roles.find((r) => r.name === slot.role),
  };
}

/** Start (no kept session), or Resume (the roster keeps one); `New` is offered separately via `NewSessionButton`. */
export function StartButton({ data, slot, size = "xs", variant = "default" }: { data: BoardData; slot: CrewSlot; size?: "xs" | "sm"; variant?: "default" | "ghost" | "outline" }) {
  const [busy, setBusy] = useState(false);
  const { kept } = slotInfo(data, slot);
  const go = async (fresh: boolean) => {
    setBusy(true);
    await startSession(slot.role, slot.instance, fresh);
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
        await startSession(slot.role, slot.instance, true);
        setBusy(false);
      }}
    >
      New
    </Button>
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
  const working = data.who.sessions.filter((s) => s.busy).length;
  const pending = data.who.sessions.reduce((n, s) => n + s.pending, 0) + data.who.idleRoles.reduce((n, r) => n + r.pending, 0);
  const held = data.locks.filter((l) => l.holders.length > 0).length;
  return [`${data.roles.length} roles`, live && `${live} live`, working && `${working} working`, pending && `${pending} pending`, held && `${held} locks held`]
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

export function SlotStatus({ info }: { info: SlotInfo }) {
  if (!info.live) return <StatusDot state="offline" />;
  if (info.live.busy)
    return (
      <span className="inline-flex items-center gap-1.5">
        <StatusDot state="working" />
        {info.live.busySince && (
          <span className="text-muted-foreground">
            for <Elapsed since={info.live.busySince} />
          </span>
        )}
      </span>
    );
  return <StatusDot state="idle" />;
}

export const chip = "rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground";

export function RoleTile({ data, slot, selected, highlighted, base }: { data: BoardData; slot: CrewSlot; selected: boolean; highlighted: boolean; base: Base }) {
  const navigate = useNavigate();
  const info = slotInfo(data, slot);
  const go = (tab?: TeamSearch["tab"]) => openSlot(navigate, base, slot.role, slot.instance, tab);
  return (
    <div
      data-nav-key={slot.label}
      role="button"
      tabIndex={0}
      onClick={() => go()}
      onKeyDown={(e) => e.key === "Enter" && go()}
      className={cn(
        "group/row flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg border bg-card p-3 text-[13px] hover:bg-accent/40",
        selected && "bg-accent",
        highlighted && "ring-1 ring-inset ring-ring",
      )}
    >
      <div className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-2xl leading-none">{info.role?.emoji ?? "•"}</div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-mono font-medium">{slot.label}</span>
            {info.role?.tag && <span className={chip}>{info.role.tag}</span>}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-xs">
            <SlotStatus info={info} />
          </div>
        </div>
        {info.pending > 0 && (
          <span className="rounded bg-warn/15 px-1.5 text-[11px] leading-5 text-warn tabular-nums" title="undelivered inbox">
            {info.pending} inbox
          </span>
        )}
      </div>
      <div className="min-w-0 truncate text-xs text-muted-foreground">
        {slot.lastEvent ? (
          <>
            {cardEventText(slot.lastEvent)} · <Time at={slot.lastEvent.at} />
          </>
        ) : (
          "no card activity yet"
        )}
      </div>
      <div className="flex items-center gap-2">
        {slot.branch && <span className={cn(chip, "min-w-0 truncate font-mono")}>{slot.branch}</span>}
        <div className="ml-auto">
          <RowActions
            always
            primary={
              info.live ? (
                <Button size="xs" variant="outline" onClick={() => go("message")}>
                  Message
                </Button>
              ) : (
                <StartButton data={data} slot={slot} variant="outline" />
              )
            }
            menu={
              <>
                {info.kept && (
                  <DropdownMenuItem disabled={!data.tmux} onClick={() => void startSession(slot.role, slot.instance, true)}>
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
    </div>
  );
}
