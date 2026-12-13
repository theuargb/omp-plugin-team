// Board client: Schedules (list rows + detail pane + bottom run log).
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import cronstrue from "cronstrue";
import { XIcon } from "lucide-react";
import { api, useBoard, type ScheduleView } from "@/api";
import { runSchedule } from "@/actions";
import { useListNav } from "@/hotkeys";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState } from "@/shell/EmptyState";
import { MasterDetail } from "@/shell/MasterDetail";
import { PageBar, PageSummary } from "@/shell/PageBar";
import { RowActions } from "@/shell/RowActions";
import { StatusDot } from "@/shell/StatusDot";
import { Time } from "@/shell/Time";
import { WithLogs } from "@/shell/WithLogs";
import { localWhen } from "@/format";
import { cn } from "@/lib/utils";

const bad = (s: ScheduleView) => s.last?.outcome === "failed" || s.last?.outcome === "skipped";
const hasLog = (s: ScheduleView) => !!(s.running || s.last?.log);
const firstLine = (t: string) => t.trim().split("\n")[0] ?? "";

function dotState(s: ScheduleView) {
  return s.running ? "running" : bad(s) ? "failed" : s.last ? "done" : "queued";
}

function human(cron: string): string {
  try {
    return cronstrue.toString(cron, { use24HourTimeFormat: true, verbose: false });
  } catch {
    return cron;
  }
}

const chip = "inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground";

/** Last-run outcome as a status chip. */
function Outcome({ s }: { s: ScheduleView }) {
  if (s.running) return <span className="inline-flex shrink-0 rounded bg-ok/15 px-1.5 text-[11px] leading-5 text-ok">running</span>;
  if (!s.last) return null;
  return (
    <span className={cn("inline-flex shrink-0 rounded px-1.5 text-[11px] leading-5", bad(s) ? "bg-fail/15 text-fail" : "bg-ok/15 text-ok")}>
      {s.last.outcome}
    </span>
  );
}

function Cron({ cron, className }: { cron: string; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className={cn("truncate", className)} />}>{human(cron)}</TooltipTrigger>
      <TooltipContent>
        <span className="font-mono">{cron}</span>
      </TooltipContent>
    </Tooltip>
  );
}

export function SchedulesView() {
  const data = useBoard();
  const { id: selected } = useParams({ strict: false }) as { id?: string };
  const { log } = useSearch({ from: "/schedules" });
  const navigate = useNavigate();
  const list = data.schedules;
  const sel = list.find((s) => s.id === selected);
  const emoji = (role: string) => data.roles.find((r) => r.name === role)?.emoji;

  const openId = (id: string) =>
    id ? void navigate({ to: "/schedules/$id", params: { id }, search: { log } }) : void navigate({ to: "/schedules", search: { log: false } });
  const showLog = (id: string, on = true) =>
    void navigate({ to: "/schedules/$id", params: { id }, search: { log: on } });
  const highlighted = useListNav(list, (s) => s.id, openId, selected);

  if (list.length === 0) {
    return <EmptyState title="No schedules" description="add `schedules` to .agents/team.jsonc" />;
  }

  const running = list.filter((s) => s.running).length;
  const nextS = list.filter((s) => s.next).sort((a, b) => a.next!.localeCompare(b.next!))[0];
  const lastFail = list.filter((s) => s.last && bad(s)).sort((a, b) => b.last!.at.localeCompare(a.last!.at))[0];

  const rows = (
    <div className="flex flex-col divide-y">
      {list.map((s) => (
        <div
          key={s.id}
          role="button"
          tabIndex={0}
          data-nav-key={s.id}
          onClick={() => openId(s.id)}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.click()}
          className={cn(
            "group/row flex h-9 shrink-0 cursor-pointer items-center gap-3 px-3 text-[13px] hover:bg-muted/50",
            s.id === selected && "bg-accent",
            s.id === highlighted && "ring-1 ring-inset ring-ring",
          )}
        >
          <StatusDot state={dotState(s)} label={null} />
          <span className="shrink-0 font-mono">{s.id}</span>
          <span className="flex min-w-0 max-w-[45%] shrink items-center gap-1.5 text-xs text-muted-foreground">
            <Cron cron={s.cron} />
            <span className={chip}>
              {emoji(s.role)} {s.role}
            </span>
          </span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{firstLine(s.prompt)}</span>
          <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
            {s.enabled && s.next ? (
              <span>
                next <Time at={s.next} />
              </span>
            ) : (
              <span>off</span>
            )}
            {(s.running || s.last) && (
              <span className="flex items-center gap-1.5">
                <Outcome s={s} />
                {!s.running && s.last && <Time at={s.last.at} />}
              </span>
            )}
          </span>
          <RowActions
            primary={
              <Button size="xs" variant="ghost" onClick={() => void runSchedule(s.id)}>
                Run now
              </Button>
            }
            menu={hasLog(s) ? <DropdownMenuItem onClick={() => showLog(s.id)}>Log</DropdownMenuItem> : undefined}
          />
        </div>
      ))}
    </div>
  );

  const fact = (label: string, value: React.ReactNode) => (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </>
  );

  const detail = sel && (
    <div className="flex flex-col gap-4 p-4 text-[13px]">
      <div className="flex items-center gap-2">
        <StatusDot state={dotState(sel)} label={null} />
        <h2 className="min-w-0 flex-1 truncate font-mono text-base font-semibold">{sel.id}</h2>
        <Button size="sm" variant="outline" onClick={() => void runSchedule(sel.id)}>
          Run now
        </Button>
        {hasLog(sel) && (
          <Button size="sm" variant="ghost" onClick={() => showLog(sel.id)}>
            Log
          </Button>
        )}
        <Button size="icon-xs" variant="ghost" aria-label="Close" onClick={() => openId("")}>
          <XIcon />
        </Button>
      </div>

      <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5">
        {fact(
          "Role",
          <span className={chip}>
            {emoji(sel.role)} {sel.role}
          </span>,
        )}
        {fact(
          "Schedule",
          <>
            {human(sel.cron)} <span className="font-mono text-xs text-muted-foreground">{sel.cron}</span>
          </>,
        )}
        {fact("State", sel.enabled ? "enabled" : "disabled")}
        {sel.enabled && sel.next && fact("Next run", <><Time at={sel.next} /> <span className="text-muted-foreground">· {localWhen(sel.next)}</span></>)}
        {sel.running &&
          fact(
            "Running",
            <>
              pid <span className="font-mono">{sel.running.pid}</span> since {localWhen(sel.running.since)}
            </>,
          )}
        {!sel.running &&
          sel.last &&
          fact(
            "Last run",
            <span className="inline-flex items-center gap-1.5">
              <Outcome s={sel} /> <Time at={sel.last.at} />
            </span>,
          )}
        {!sel.running && sel.last?.exitCode !== undefined && fact("Exit code", <span className="font-mono">{sel.last.exitCode}</span>)}
        {!sel.running && sel.last?.trigger && fact("Trigger", sel.last.trigger)}
        {!sel.running && sel.last?.endedAt && fact("Ended", localWhen(sel.last.endedAt))}
        {!sel.running && !sel.last && fact("Last run", <span className="text-muted-foreground">never ran</span>)}
      </dl>

      {!sel.running && sel.last?.detail && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-xs font-medium text-muted-foreground">Last run detail</h3>
          <p className={cn("whitespace-pre-wrap break-words", bad(sel) && "text-fail")}>{sel.last.detail}</p>
        </section>
      )}

      <section className="flex flex-col gap-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">Prompt</h3>
        <p className="whitespace-pre-wrap break-words rounded-lg border bg-card p-3">{sel.prompt}</p>
      </section>
    </div>
  );

  const content = (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <PageSummary>
          <span>{list.length} schedules</span>
          <span>·</span>
          <span>{running} running</span>
          {nextS && (
            <>
              <span>·</span>
              <span>
                next: <span className="font-mono text-foreground">{nextS.id}</span> <Time at={nextS.next!} />
              </span>
            </>
          )}
          {lastFail && (
            <>
              <span>·</span>
              <span>
                last failure: <span className="font-mono text-foreground">{lastFail.id}</span> <Time at={lastFail.last!.at} />
              </span>
            </>
          )}
        </PageSummary>
      </PageBar>
      <MasterDetail id="schedules" list={rows} detail={detail} />
    </div>
  );

  const logOpen = log && !!sel;
  return (
    <WithLogs
      open={logOpen}
      title={sel ? `${sel.id}` : ""}
      sourceKey={["schedule", selected ?? ""]}
      poll={!!sel?.running}
      source={() => api<{ file: string; text: string }>("GET", `schedules/${encodeURIComponent(selected ?? "")}/log`).then((o) => ({ file: o.file, text: o.text || "(empty)" }))}
      onClose={() => showLog(selected ?? "", false)}
    >
      {content}
    </WithLogs>
  );
}
