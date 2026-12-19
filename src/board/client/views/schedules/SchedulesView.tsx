// Board client: Schedules (list rows + detail pane). A run goes queued → taken (by a role session) → done.
import { useNavigate, useParams } from "@tanstack/react-router";
import cronstrue from "cronstrue";
import { XIcon } from "lucide-react";
import { useBoard, type ScheduleView } from "@/api";
import { runSchedule } from "@/actions";
import { useProject } from "@/project";
import { useListNav } from "@/hotkeys";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState } from "@/shell/EmptyState";
import { MasterDetail } from "@/shell/MasterDetail";
import { PageBar, PageSummary } from "@/shell/PageBar";
import { RowActions } from "@/shell/RowActions";
import { StatusDot } from "@/shell/StatusDot";
import { Time } from "@/shell/Time";
import { localWhen } from "@/format";
import { cn } from "@/lib/utils";

const bad = (s: ScheduleView) => s.last?.outcome === "skipped" || s.last?.outcome === "ended";
const firstLine = (t: string) => t.trim().split("\n")[0] ?? "";

function dotState(s: ScheduleView) {
  return s.current?.outcome === "taken" ? "working" : s.current ? "queued" : bad(s) ? "failed" : s.last ? "done" : "queued";
}

function human(cron: string): string {
  try {
    return cronstrue.toString(cron, { use24HourTimeFormat: true, verbose: false });
  } catch {
    return cron;
  }
}

const chip = "inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground";

/** Outcome of the run in flight, else of the last run, as a status chip. */
function Outcome({ s }: { s: ScheduleView }) {
  if (s.current) return <span className="inline-flex shrink-0 rounded bg-ok/15 px-1.5 text-[11px] leading-5 text-ok">{s.current.outcome}</span>;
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
  const project = useProject();
  const data = useBoard();
  const { id: selected } = useParams({ strict: false }) as { id?: string };
  const navigate = useNavigate();
  const list = data.schedules;
  const sel = list.find((s) => s.id === selected);
  const emoji = (role: string) => data.roles.find((r) => r.name === role)?.emoji;

  const openId = (id: string) => (id ? void navigate({ to: "/schedules/$id", params: { id } }) : void navigate({ to: "/schedules" }));
  const highlighted = useListNav(list, (s) => s.id, openId, selected);

  if (list.length === 0) {
    return <EmptyState title="No schedules" description="add `schedules` to .agents/team.jsonc" />;
  }

  const inFlight = list.filter((s) => s.current).length;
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
            {(s.current ?? s.last) && (
              <span className="flex items-center gap-1.5">
                <Outcome s={s} />
                <Time at={(s.current ?? s.last)!.at} />
              </span>
            )}
          </span>
          <RowActions
            primary={
              <Button size="xs" variant="ghost" onClick={() => void runSchedule(project, s.id)}>
                Run now
              </Button>
            }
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
        <Button size="sm" variant="outline" onClick={() => void runSchedule(project, sel.id)}>
          Run now
        </Button>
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
        {fact("When stopped", sel.whenStopped === "start" ? "start the role" : "skip the run")}
        {sel.enabled && sel.next && fact("Next run", <><Time at={sel.next} /> <span className="text-muted-foreground">· {localWhen(sel.next)}</span></>)}
        {sel.current &&
          fact(
            "Current run",
            <span className="flex flex-col gap-0.5">
              <span className="inline-flex items-center gap-1.5">
                <Outcome s={sel} /> since <Time at={sel.current.at} />
                {sel.current.takenAt && (
                  <>
                    · taken <Time at={sel.current.takenAt} />
                  </>
                )}
              </span>
              <span>{sel.current.detail}</span>
            </span>,
          )}
        {sel.last &&
          fact(
            "Last run",
            <span className={cn("inline-flex items-center gap-1.5 rounded px-1.5 text-[11px] leading-5", bad(sel) ? "bg-fail/15 text-fail" : "bg-ok/15 text-ok")}>
              {sel.last.outcome}
            </span>,
          )}
        {sel.last && fact("Fired", <><Time at={sel.last.at} /> <span className="text-muted-foreground">· {sel.last.trigger}</span></>)}
        {sel.last?.endedAt && fact("Ended", localWhen(sel.last.endedAt))}
        {!sel.current && !sel.last && fact("Last run", <span className="text-muted-foreground">never ran</span>)}
      </dl>

      {sel.last?.detail && (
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

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <PageSummary>
          <span>{list.length} schedules</span>
          <span>·</span>
          <span>{inFlight} in progress</span>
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
}
