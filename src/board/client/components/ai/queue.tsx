// AI Elements "Queue" pattern (render half only): sections of items in a Trace, each section a TraceCollapsible; an
// item with `detail` expands to it.
import { CircleCheckIcon, CircleDashedIcon, CircleXIcon, LoaderIcon } from "lucide-react";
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

export type QueueItemState = "pending" | "running" | "done" | "failed";

export interface QueueItem {
  id: string;
  title: React.ReactNode;
  state: QueueItemState;
  /** Right-hand meta (time, actor). */
  meta?: React.ReactNode;
  /** Expandable body (e.g. a code block). */
  detail?: React.ReactNode;
}

export interface QueueSection {
  title: string;
  items: QueueItem[];
  defaultOpen?: boolean;
}

const ICON: Record<QueueItemState, React.ReactNode> = {
  pending: <CircleDashedIcon />,
  running: <LoaderIcon className="animate-spin" />,
  done: <CircleCheckIcon className="text-ok" />,
  failed: <CircleXIcon className="text-fail" />,
};

function Line({ item }: { item: QueueItem }) {
  return (
    <TraceLine status={item.state === "failed" ? "error" : item.state === "running" ? "running" : undefined} className="max-w-full">
      <TraceIcon>{ICON[item.state]}</TraceIcon>
      <TraceTitle className="text-foreground">{item.title}</TraceTitle>
      {item.meta && <TraceDescription>{item.meta}</TraceDescription>}
    </TraceLine>
  );
}

export function Queue({ sections, empty }: { sections: QueueSection[]; empty?: React.ReactNode }) {
  const shown = sections.filter((s) => s.items.length);
  if (!shown.length) return <>{empty}</>;
  return (
    <Trace className="gap-3">
      {shown.map((s) => (
        <TraceCollapsible key={s.title} defaultOpen={s.defaultOpen ?? true}>
          <TraceCollapsibleTrigger>
            <TraceLine>
              <TraceTitle className="font-medium">{s.title}</TraceTitle>
              <TraceDescription>{s.items.length}</TraceDescription>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <Trace className="gap-1.5">
              {s.items.map((item) =>
                item.detail ? (
                  <TraceCollapsible key={item.id}>
                    <TraceCollapsibleTrigger>
                      <Line item={item} />
                    </TraceCollapsibleTrigger>
                    <TraceCollapsibleContent>{item.detail}</TraceCollapsibleContent>
                  </TraceCollapsible>
                ) : (
                  <div key={item.id}>
                    <Line item={item} />
                  </div>
                ),
              )}
            </Trace>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ))}
    </Trace>
  );
}
