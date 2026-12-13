// AI Elements "Test Results" pattern (render half only): one TraceCollapsible per run, summary line with counts, the
// failures inside.
import { CircleCheckIcon, CircleXIcon } from "lucide-react";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";

export interface TestRun {
  id: string;
  failed: boolean;
  title: React.ReactNode;
  /** Count chips, time. */
  meta?: React.ReactNode;
  /** Shown beside the summary line (e.g. a ⋯ menu). */
  actions?: React.ReactNode;
  /** The expanded body; absent: the run does not expand. */
  detail?: React.ReactNode;
}

function Summary({ run }: { run: TestRun }) {
  return (
    <TraceLine status={run.failed ? "error" : undefined}>
      <TraceIcon>{run.failed ? <CircleXIcon className="text-fail" /> : <CircleCheckIcon className="text-ok" />}</TraceIcon>
      <TraceTitle className="text-foreground">{run.title}</TraceTitle>
      {run.meta && <TraceDescription className="flex items-center gap-1.5">{run.meta}</TraceDescription>}
    </TraceLine>
  );
}

export function TestResults({ runs }: { runs: TestRun[] }) {
  return (
    <Trace className="gap-1">
      {runs.map((run) => (
        <div key={run.id} className="group/run flex items-start gap-2 rounded-md border px-2 py-1.5">
          {run.detail ? (
            <TraceCollapsible className="min-w-0 flex-1">
              <TraceCollapsibleTrigger>
                <Summary run={run} />
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>{run.detail}</TraceCollapsibleContent>
            </TraceCollapsible>
          ) : (
            <div className="min-w-0 flex-1">
              <Summary run={run} />
            </div>
          )}
          {run.actions}
        </div>
      ))}
    </Trace>
  );
}
