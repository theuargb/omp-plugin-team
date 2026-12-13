// Resource locks as compact rows: state dot, name, scope, held count, holders and waiters on one muted line.
import { type BoardData } from "@/api.ts";
import { EmptyState } from "@/shell/EmptyState.tsx";
import { StatusDot } from "@/shell/StatusDot.tsx";
import { Time } from "@/shell/Time.tsx";

type Holder = { label: string; pid: number; since: string; command: string };

function HolderLine({ h, prefix }: { h: Holder; prefix: string }) {
  return (
    <div className="truncate text-xs text-muted-foreground">
      {prefix} <span className="text-foreground">{h.label}</span> · pid <span className="font-mono">{h.pid}</span> · <Time at={h.since} /> ·{" "}
      <code className="font-mono">{h.command}</code>
    </div>
  );
}

export function Locks({ data }: { data: BoardData }) {
  if (!data.locks.length)
    return <EmptyState title="No resources" description={<>add <code>resources</code> to .agents/team.jsonc</>} />;
  return (
    <div className="divide-y rounded-lg border">
      {data.locks.map((l) => (
        <div key={l.resource} className="flex items-start gap-3 px-3 py-2 text-[13px]">
          <div className="pt-0.5">
            <StatusDot state={l.holders.length ? "running" : "stopped"} label={l.holders.length ? "held" : "free"} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="font-mono font-medium">{l.resource}</span>
              <span className="rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground">{l.scope}</span>
              {l.description && <span className="min-w-0 truncate text-xs text-muted-foreground">{l.description}</span>}
            </div>
            {l.holders.map((h) => (
              <HolderLine key={`h${h.slot}`} h={h} prefix={`slot ${h.slot}:`} />
            ))}
            {l.waiting.map((w, i) => (
              <HolderLine key={`w${i}`} h={w} prefix="waiting:" />
            ))}
          </div>
          <span className="text-xs tabular-nums text-muted-foreground">
            {l.holders.length}/{l.capacity}
          </span>
        </div>
      ))}
    </div>
  );
}
