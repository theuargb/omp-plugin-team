// One status glyph + short word for every state the console shows (services, sessions, schedules, ops).
import { cn } from "@/lib/utils";

export type DotState = "running" | "starting" | "stopping" | "stopped" | "failed" | "asking" | "working" | "paused" | "retrying" | "error" | "idle" | "offline" | "queued" | "done";

const STYLE: Record<DotState, [glyph: string, cls: string, word?: string]> = {
  running: ["●", "text-ok"],
  starting: ["◐", "text-warn"],
  stopping: ["◐", "text-warn"],
  stopped: ["○", "text-idle"],
  failed: ["✕", "text-fail"],
  asking: ["?", "text-warn", "waiting for you"],
  working: ["●", "text-primary animate-pulse"],
  paused: ["‖", "text-warn font-bold"],
  retrying: ["◐", "text-warn", "waiting to retry"],
  error: ["✕", "text-fail", "stopped on an error"],
  idle: ["●", "text-ok"],
  offline: ["○", "text-idle", "not running"],
  queued: ["○", "text-idle"],
  done: ["●", "text-ok"],
};

/** `label` replaces the word; `label={null}` shows the glyph alone. */
export function StatusDot({ state, label, className }: { state: DotState; label?: React.ReactNode | null; className?: string }) {
  const [glyph, cls, word] = STYLE[state];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap", className)}>
      <span aria-hidden className={cn("text-[0.85em] leading-none", cls)}>
        {glyph}
      </span>
      {label !== null && <span>{label ?? word ?? state}</span>}
    </span>
  );
}

/** Env service phase → dot state (phases are the same words). */
export const phaseDot = (phase: string): DotState =>
  phase === "running" || phase === "starting" || phase === "stopping" || phase === "failed" ? phase : "stopped";
