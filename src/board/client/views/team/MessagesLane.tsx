// The message lane: recent inbox items (team messages, card wake-ups, pings, schedule and env envelopes), newest
// first, with who sent them, who they went to and whether a session took them.
import { useNavigate } from "@tanstack/react-router";
import type { BoardData } from "@/api.ts";
import { Time } from "@/shell/Time.tsx";
import { cn } from "@/lib/utils.ts";
import { chip } from "./RoleTile.tsx";

const KIND_TONE: Record<string, string> = {
  message: "bg-primary/10 text-primary",
  wake: "bg-warn/15 text-warn",
  queue: "bg-muted text-muted-foreground",
  ping: "bg-ok/15 text-ok",
};

export function MessagesLane({ data, onOpenSlot }: { data: BoardData; onOpenSlot: (label: string) => void }) {
  const navigate = useNavigate();
  const crew = new Set(data.crew.map((c) => c.label).concat(data.roles.map((r) => r.name)));
  const who = (label: string) =>
    crew.has(label) ? (
      <button type="button" className="font-mono hover:underline" onClick={() => onOpenSlot(label)}>
        {label}
      </button>
    ) : (
      <span className="font-mono text-muted-foreground">{label}</span>
    );
  if (!data.messages.length)
    return <p className="p-4 text-sm text-muted-foreground">No messages yet — team_send messages, card wake-ups and pings show up here</p>;
  return (
    <ul className="divide-y text-xs">
      {data.messages.map((m) => (
        <li key={m.id} className="flex min-w-0 items-center gap-2 px-3 py-1.5">
          <Time at={m.at} className="w-20 shrink-0 text-muted-foreground" />
          <span className="flex shrink-0 items-center gap-1">
            {who(m.from)} <span className="text-muted-foreground">→</span> {who(m.to)}
          </span>
          <span className={cn(chip, KIND_TONE[m.kind])}>{m.kind}</span>
          {m.card && (
            <button type="button" className={cn(chip, "font-mono hover:text-foreground")} onClick={() => void navigate({ to: "/cards/$cardId", params: { cardId: m.card! } })}>
              {m.card}
            </button>
          )}
          <span className="min-w-0 flex-1 truncate" title={m.text}>
            {m.text}
          </span>
          {m.takenBy ? (
            <span className="shrink-0 text-muted-foreground">
              taken by {who(m.takenBy)} · <Time at={m.takenAt!} />
            </span>
          ) : (
            <span className="shrink-0 text-warn">pending</span>
          )}
        </li>
      ))}
    </ul>
  );
}
