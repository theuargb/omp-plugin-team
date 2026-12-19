// Board client: Reports from team.jsonc `reports`: run logs (counts per status, failing tests, delete a run) and
// report folders (files newest first with a viewer).
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { MoreHorizontalIcon } from "lucide-react";
import { projectApi, useBoard, type RunCard } from "@/api";
import { useProject } from "@/project";
import { act } from "@/notify";
import { TestResults } from "@/components/ai/test-results";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import { useListNav } from "@/hotkeys";
import { ConfirmPopover } from "@/shell/ConfirmPopover";
import { EmptyState } from "@/shell/EmptyState";
import { MasterDetail } from "@/shell/MasterDetail";
import { PageBar, PageSummary } from "@/shell/PageBar";
import { Time } from "@/shell/Time";
import { cn } from "@/lib/utils";
import { FilesReport } from "./FilesReport";

const FAIL = new Set(["failed", "broken"]);

export function ReportsView() {
  const project = useProject();
  const data = useBoard();
  const params = useParams({ strict: false }) as { id?: string };
  const navigate = useNavigate();
  const report = data.reports.find((r) => r.id === params.id) ?? data.reports[0];
  const runs = useQuery({
    queryKey: ["reports", project, report?.id],
    queryFn: async () => (await projectApi<{ runs: RunCard[] }>(project, "GET", `reports/${encodeURIComponent(report!.id)}`)).runs,
    enabled: report?.kind === "allure-history",
  });
  const pick = (id: string) => id && void navigate({ to: "/reports/$id", params: { id }, search: (s) => s });
  const highlighted = useListNav(data.reports, (r) => r.id, pick, report?.id);
  if (!report) return null;

  const remove = (uuid: string) =>
    void act(async () => {
      await projectApi(project, "POST", `reports/${encodeURIComponent(report.id)}/delete`, { uuid });
      return "run deleted";
    });

  const list = (
    <div className="flex flex-col divide-y">
      {data.reports.map((r) => (
        <button
          key={r.id}
          type="button"
          data-nav-key={r.id}
          onClick={() => pick(r.id)}
          className={cn(
            "flex h-9 shrink-0 items-center gap-3 px-3 text-left text-[13px] hover:bg-muted/50",
            r.id === report.id && "bg-accent",
            r.id === highlighted && "ring-1 ring-inset ring-ring",
          )}
        >
          <span className="min-w-0 flex-1 truncate">{r.title}</span>
          <span className="shrink-0 font-mono text-xs text-muted-foreground">{r.kind === "files" ? "files" : "runs"}</span>
        </button>
      ))}
    </div>
  );

  const failedRuns = runs.data?.filter((r) => r.failing.length > 0).length ?? 0;
  const detail =
    report.kind === "files" ? (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-11 shrink-0 items-center gap-2 border-b px-3">
          <h2 className="min-w-0 truncate text-base font-semibold">{report.title}</h2>
        </div>
        <FilesReport key={report.id} report={report.id} />
      </div>
    ) : (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b px-3">
        <h2 className="min-w-0 truncate text-base font-semibold">{report.title}</h2>
        {runs.data && runs.data.length > 0 && (
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            {runs.data.length} runs
            {failedRuns > 0 && <span className="rounded bg-fail/15 px-1.5 text-[11px] leading-5 text-fail">{failedRuns} failing</span>}
          </span>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-3">
        {runs.error && <p className="text-sm text-fail">{runs.error.message}</p>}
        {runs.data?.length === 0 && <EmptyState title="no runs yet" />}
        {runs.data && runs.data.length > 0 && (
          <TestResults
            runs={runs.data.map((r) => ({
              id: r.uuid,
              failed: r.failing.length > 0,
              title: r.name,
              meta: (
                <>
                  {r.timestamp ? <Time at={new Date(r.timestamp).toISOString()} /> : null}
                  {Object.entries(r.counts)
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([status, n]) => (
                      <span
                        key={status}
                        className={cn(
                          "rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground",
                          status === "passed" && "bg-ok/15 text-ok",
                          FAIL.has(status) && "bg-fail/15 text-fail",
                        )}
                      >
                        {status} {n}
                      </span>
                    ))}
                </>
              ),
              actions: (
                <ConfirmPopover title="Delete this run from the report?" action="Delete" onConfirm={() => remove(r.uuid)}>
                  <Button size="icon-xs" variant="ghost" aria-label="Delete run">
                    <MoreHorizontalIcon />
                  </Button>
                </ConfirmPopover>
              ),
              detail:
                r.failing.length > 0 ? (
                  <CodeBlock size="sm" className="mt-1">
                    <CodeBlockContent wrap>{r.failing.join("\n")}</CodeBlockContent>
                  </CodeBlock>
                ) : undefined,
            }))}
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <PageSummary>
          <span>{data.reports.length} reports</span>
        </PageSummary>
      </PageBar>
      <MasterDetail id="reports" list={list} detail={detail} />
    </div>
  );
}
