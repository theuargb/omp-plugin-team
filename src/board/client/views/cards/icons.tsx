// Card glyphs: status as a progress ring derived from the workflow, severity as signal bars, roles as emoji avatars.
import { UserIcon } from "lucide-react";
import { useMemo } from "react";
import type { BoardData } from "@/api.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { sevColor } from "@/format.ts";
import { cn } from "@/lib/utils";

/**
 * Where a status sits on the workflow's main path: `progress` (share of the way from the first status to the end),
 * `done` (on the path, no way out), or `side` (only reachable through any-status moves: parked, dropped, superseded).
 */
export type StatusShape = { kind: "progress"; frac: number } | { kind: "done" } | { kind: "side" };

export function statusShapes(workflow: BoardData["workflow"]): Map<string, StatusShape> {
  const ids = workflow.statuses.map((s) => s.id);
  const all = ids.length;
  const out = new Map<string, Set<string>>(ids.map((id) => [id, new Set()]));
  for (const t of workflow.transitions) {
    if (t.from.length === all || t.to.length === all) continue;
    for (const f of t.from) for (const to of t.to) if (f !== to) out.get(f)?.add(to);
  }
  const dist = new Map<string, number>();
  if (ids[0]) dist.set(ids[0], 0);
  const queue = ids[0] ? [ids[0]] : [];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const n of out.get(cur) ?? []) {
      if (dist.has(n)) continue;
      dist.set(n, dist.get(cur)! + 1);
      queue.push(n);
    }
  }
  const max = Math.max(1, ...dist.values());
  return new Map(
    ids.map((id): [string, StatusShape] => {
      const d = dist.get(id);
      if (d === undefined) return [id, { kind: "side" }];
      if (d > 0 && !out.get(id)?.size) return [id, { kind: "done" }];
      return [id, { kind: "progress", frac: d / max }];
    }),
  );
}

export const useStatusShapes = (data: BoardData) => useMemo(() => statusShapes(data.workflow), [data.workflow]);

/** 14 px ring: empty at the start, filling along the path, a check when done, dashed when off the path. */
export function StatusIcon({ shape, className }: { shape: StatusShape | undefined; className?: string }) {
  const s = shape ?? { kind: "side" as const };
  const color =
    s.kind === "done" ? "text-ok" : s.kind === "side" ? "text-muted-foreground" : s.frac === 0 ? "text-muted-foreground" : "text-warn";
  return (
    <svg viewBox="0 0 14 14" className={cn("size-3.5 shrink-0", color, className)} aria-hidden>
      {s.kind === "done" ? (
        <>
          <circle cx="7" cy="7" r="6.5" fill="currentColor" />
          <path d="M4.2 7.2 6.1 9l3.7-4" fill="none" stroke="var(--background)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={s.kind === "side" ? "2 1.8" : undefined} />
          {s.kind === "progress" && s.frac > 0 && (
            <circle
              cx="7"
              cy="7"
              r="2.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="5"
              strokeDasharray={`${(s.frac * 2 * Math.PI * 2.5).toFixed(2)} 100`}
              transform="rotate(-90 7 7)"
            />
          )}
        </>
      )}
    </svg>
  );
}

/** Signal bars: three for severity …1, two for …2, one for any other value, dashes when unset. */
export function SevIcon({ severity, className }: { severity: unknown; className?: string }) {
  const s = typeof severity === "string" ? severity : "";
  const tone = sevColor(s);
  const level = !s ? 0 : tone === "fail" ? 3 : tone === "warn" ? 2 : 1;
  const icon = (
    <svg viewBox="0 0 14 14" className={cn("size-3.5 shrink-0", level === 3 ? "text-fail" : "text-foreground/70", className)} aria-hidden>
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={1.5 + i * 4}
          y={level ? 10 - i * 3.5 : 6.25}
          width="3"
          height={level ? 2.5 + i * 3.5 : 1.5}
          rx="0.75"
          fill="currentColor"
          opacity={level === 0 ? 0.45 : i < level ? 1 : 0.2}
        />
      ))}
    </svg>
  );
  if (!s) return icon;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{icon}</TooltipTrigger>
      <TooltipContent>severity {s}</TooltipContent>
    </Tooltip>
  );
}

/** A role (or `role#2` label, or `owner`) as an emoji avatar with its name in a tooltip. */
export function RoleAvatar({ data, who, hint, className }: { data: BoardData; who: string; hint?: string; className?: string }) {
  const role = data.roles.find((r) => r.name === who.split("#")[0]);
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className={cn("inline-flex size-5 shrink-0 items-center justify-center rounded-full border bg-muted text-[11px] leading-none", className)} />}
      >
        {role ? role.emoji : <UserIcon className="size-3 text-muted-foreground" />}
      </TooltipTrigger>
      <TooltipContent>{hint ? `${hint}: ${who}` : who}</TooltipContent>
    </Tooltip>
  );
}

export const roleEmoji = (data: BoardData, who: string): string => data.roles.find((r) => r.name === who.split("#")[0])?.emoji ?? "";
