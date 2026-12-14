// A crew slot as a compact chip: emoji, label, state dot, inbox count and a pulsing envelope for fresh mail.
import type { BoardData, CrewSlot } from "@/api.ts";
import { StatusDot } from "@/shell/StatusDot.tsx";
import { useNow } from "@/shell/Time.tsx";
import { cn } from "@/lib/utils.ts";
import { slotInfo } from "./RoleTile.tsx";

/** How long a just-sent message shows as an envelope on its recipient. */
export const FRESH_MS = 90_000;

/** The message went to this slot: its label, its role (instance 1 stands for the role), or it took it. */
export function addressedTo(m: BoardData["messages"][number], slot: CrewSlot): boolean {
  return m.to === slot.label || m.takenBy === slot.label || (m.to === slot.role && slot.instance === 1 && !m.takenBy);
}

/** Untaken messages to the slot younger than FRESH_MS. */
export function freshMail(data: BoardData, slot: CrewSlot, now: number): number {
  return data.messages.filter((m) => !m.takenBy && addressedTo(m, slot) && now - Date.parse(m.at) < FRESH_MS).length;
}

export function slotState(data: BoardData, slot: CrewSlot): "working" | "idle" | "offline" {
  const live = data.who.sessions.find((s) => s.label === slot.label);
  return !live ? "offline" : live.busy ? "working" : "idle";
}

export function CrewChip({ data, slot, selected, onOpen }: { data: BoardData; slot: CrewSlot; selected?: boolean; onOpen: (label: string) => void }) {
  useNow();
  const info = slotInfo(data, slot);
  const mail = freshMail(data, slot, Date.now());
  const state = slotState(data, slot);
  return (
    <button
      type="button"
      title={`${slot.label} · ${state === "offline" ? "not running" : state}${slot.focus ? ` · on ${slot.focus}` : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(slot.label);
      }}
      className={cn(
        "nodrag nopan inline-flex max-w-full items-center gap-1 rounded-full border bg-background px-1.5 text-[11px] leading-5 hover:border-primary",
        state === "offline" && "opacity-60",
        selected && "border-primary ring-1 ring-primary",
      )}
    >
      <span className="leading-none">{info.role?.emoji ?? "•"}</span>
      <span className="truncate font-mono">{slot.label}</span>
      <StatusDot state={state} label={null} />
      {info.pending > 0 && <span className="rounded bg-warn/15 px-1 text-warn tabular-nums">{info.pending}</span>}
      {mail > 0 && (
        <span className="animate-pulse text-primary" aria-label={`${mail} new`}>
          ✉
        </span>
      )}
    </button>
  );
}
