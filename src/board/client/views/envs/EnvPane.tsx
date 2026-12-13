// Detail pane for one environment copy: header (name, state, source, URL, actions), then Services / Canvas / Tasks / Ops.
import { ChevronRightIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { EnvView } from "@/api";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { EnvsSearch } from "@/search";
import { cn } from "@/lib/utils";
import { ConfirmPopover } from "@/shell/ConfirmPopover";
import { EmptyState } from "@/shell/EmptyState";
import { RowActions } from "@/shell/RowActions";
import { type DotState, StatusDot, phaseDot } from "@/shell/StatusDot";
import { Time } from "@/shell/Time";
import { EnvCanvas } from "./EnvCanvas.tsx";
import { EnvActions, EnvFacts } from "./EnvRow.tsx";
import { aggregate, useEnvAction } from "./useEnvAction.ts";

const ROW = "group/row flex h-9 items-center gap-3 px-3 text-[13px] hover:bg-muted/50";

export function EnvPane({
  env: e,
  tab,
  onTab,
  onLogs,
  onClose,
}: {
  env: EnvView;
  tab: EnvsSearch["tab"];
  onTab: (t: EnvsSearch["tab"]) => void;
  onLogs: (log: string) => void;
  onClose: () => void;
}) {
  const state = aggregate(e);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 border-b p-3">
        <div className="flex items-center gap-2">
          <StatusDot state={state} label={null} className="text-sm" />
          <h2 className="min-w-0 truncate font-mono text-base font-semibold">{e.copy}</h2>
          <span className="text-xs text-muted-foreground">{state}</span>
          {e.owner && <span className="rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground">{e.owner}</span>}
          <div className="ml-auto flex items-center gap-1">
            <EnvActions env={e} onLogs={onLogs} />
            <Button size="icon-xs" variant="ghost" aria-label="Close" onClick={onClose}>
              <XIcon />
            </Button>
          </div>
        </div>
        {(e.source || e.url || e.hold) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <EnvFacts env={e} />
          </div>
        )}
      </div>
      <Tabs value={tab} onValueChange={(v) => onTab(v as EnvsSearch["tab"])} className="min-h-0 flex-1 gap-0">
        <TabsList variant="line" className="px-3">
          <TabsTrigger value="services">Services</TabsTrigger>
          <TabsTrigger value="canvas">Canvas</TabsTrigger>
          <TabsTrigger value="tasks">Tasks</TabsTrigger>
          <TabsTrigger value="ops">Ops{e.queue.length > 0 && ` · ${e.queue.length}`}</TabsTrigger>
        </TabsList>
        <TabsContent value="services" className="min-h-0 overflow-auto py-1">
          <Services env={e} onLogs={onLogs} />
        </TabsContent>
        <TabsContent value="canvas" className="min-h-0 overflow-auto">
          {e.services.length ? <EnvCanvas env={e} onLogs={onLogs} /> : <EmptyState title="No services" description="This environment defines no services." />}
        </TabsContent>
        <TabsContent value="tasks" className="min-h-0 overflow-auto py-1">
          <Tasks env={e} onLogs={onLogs} />
        </TabsContent>
        <TabsContent value="ops" className="min-h-0 overflow-auto p-3">
          <Ops env={e} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Services({ env: e, onLogs }: { env: EnvView; onLogs: (log: string) => void }) {
  const run = useEnvAction(e.copy);
  const [stopping, setStopping] = useState("");
  if (!e.services.length) return <EmptyState title="No services" description="This environment defines no services." />;
  return (
    <ul>
      {e.services.map((s) => (
        <li key={s.name} className={ROW}>
          <StatusDot state={phaseDot(s.phase)} label={null} />
          <span className="font-mono">{s.name}</span>
          {s.phase !== "running" && <span className={cn("text-xs", s.phase === "failed" ? "text-fail" : "text-muted-foreground")}>{s.phase}</span>}
          {s.pid !== undefined && <span className="font-mono text-xs text-muted-foreground">pid {s.pid}</span>}
          {s.since && <Time at={s.since} className="text-xs text-muted-foreground" />}
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={s.detail}>
            {s.detail}
          </span>
          <RowActions
            primary={
              <>
                <ConfirmPopover
                  title={`Stop ${s.name}?`}
                  action="Stop"
                  open={stopping === s.name}
                  onOpenChange={(o) => setStopping(o ? s.name : "")}
                  onConfirm={() => run.mutate({ action: "stop", service: s.name })}
                >
                  <button type="button" tabIndex={-1} aria-hidden className="size-0 p-0" />
                </ConfirmPopover>
                <Button size="xs" variant="ghost" onClick={() => onLogs(s.name)}>
                  Logs
                </Button>
              </>
            }
            menu={
              <>
                <DropdownMenuItem onClick={() => run.mutate({ action: "start", service: s.name })}>Start</DropdownMenuItem>
                <DropdownMenuItem onClick={() => run.mutate({ action: "restart", service: s.name })}>Restart</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setStopping(s.name)}>Stop</DropdownMenuItem>
              </>
            }
          />
        </li>
      ))}
    </ul>
  );
}

function Tasks({ env: e, onLogs }: { env: EnvView; onLogs: (log: string) => void }) {
  const run = useEnvAction(e.copy);
  if (!e.tasks.length) return <EmptyState title="No tasks" description="This environment defines no tasks." />;
  return (
    <ul>
      {e.tasks.map((t) => (
        <li key={t.name} className={ROW}>
          <StatusDot state={t.last ? (t.last.ok ? "done" : "failed") : "queued"} label={null} />
          <span className="font-mono">{t.name}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{t.description}</span>
          {t.last && (
            <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
              {t.last.exitCode !== undefined && !t.last.ok && <span className="font-mono text-fail">exit {t.last.exitCode}</span>}
              <Time at={t.last.at} />
            </span>
          )}
          <RowActions
            primary={
              <Button size="xs" variant="ghost" onClick={() => run.mutate({ action: "run", task: t.name })}>
                Run
              </Button>
            }
            menu={<DropdownMenuItem onClick={() => onLogs(`task:${t.name}`)}>Logs</DropdownMenuItem>}
          />
        </li>
      ))}
    </ul>
  );
}

const opDot = (s: string): DotState => (s === "failed" ? "failed" : s === "done" ? "done" : s === "running" ? "working" : "queued");
const opLabel = (o: { action: string; target?: string }) => `${o.action}${o.target ? ` ${o.target}` : ""}`;

function Ops({ env: e }: { env: EnvView }) {
  const recent = [...e.recent].sort((a, b) => b.at.localeCompare(a.at));
  if (!e.queue.length && !recent.length)
    return <EmptyState title="No operations" description="Start, restart or run a task; queued and finished operations show up here." />;
  return (
    <ol className="flex flex-col">
      {e.queue.map((q) => (
        <TimelineItem key={q.id} dot={opDot(q.state)}>
          <div className="flex items-baseline gap-2 text-[13px]">
            <span className="font-medium">{opLabel(q)}</span>
            <span className="text-xs text-muted-foreground">
              {q.state}
              {q.progress ? ` · ${q.progress}` : ""} · by {q.by.join(", ")}
            </span>
          </div>
        </TimelineItem>
      ))}
      {recent.map((r, i) => (
        <RecentOp key={`${r.at}-${i}`} op={r} />
      ))}
    </ol>
  );
}

function RecentOp({ op: r }: { op: EnvView["recent"][number] }) {
  const [open, setOpen] = useState(false);
  return (
    <TimelineItem dot={opDot(r.state)}>
      <button type="button" className="flex w-full items-baseline gap-2 text-left text-[13px]" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="font-medium">{opLabel(r)}</span>
        <span className="text-xs text-muted-foreground">by {r.by.join(", ")}</span>
        <Time at={r.at} className="ml-auto text-xs text-muted-foreground" />
        <ChevronRightIcon className={cn("size-3 shrink-0 self-center text-muted-foreground transition-transform", open && "rotate-90")} />
      </button>
      {open ? (
        <pre className="mt-1.5 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-2 font-mono text-xs">{r.result || "(empty)"}</pre>
      ) : (
        r.result && <p className="mt-0.5 truncate text-xs text-muted-foreground">{r.result.split("\n")[0]}</p>
      )}
    </TimelineItem>
  );
}

/** A vertical timeline entry: a status glyph on the rail, content to the right. */
function TimelineItem({ dot, children }: { dot: DotState; children: React.ReactNode }) {
  return (
    <li className="relative py-2 pl-6 before:absolute before:bottom-[-0.5rem] before:left-[5px] before:top-7 before:w-px before:bg-border last:before:hidden">
      <span className="absolute left-0 top-2 flex h-5 w-3 items-center justify-center text-sm">
        <StatusDot state={dot} label={null} />
      </span>
      {children}
    </li>
  );
}
