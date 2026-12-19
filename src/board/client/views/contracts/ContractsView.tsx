// Board client: Contracts (what each role's session is told), rendered as markdown or raw.
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { projectApi, useBoard } from "@/api";
import { useProject } from "@/project";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useListNav } from "@/hotkeys";
import { MasterDetail } from "@/shell/MasterDetail";
import { PageBar, PageSummary } from "@/shell/PageBar";
import { cn } from "@/lib/utils";

export function ContractsView() {
  const project = useProject();
  const data = useBoard();
  const params = useParams({ strict: false }) as { role?: string };
  const { raw } = useSearch({ from: "/contracts" });
  const navigate = useNavigate();
  const role = data.roles.find((r) => r.name === params.role)?.name ?? data.roles[0]?.name;
  const contract = useQuery({
    queryKey: ["contract", project, role],
    queryFn: () => projectApi<string>(project, "GET", `contract/${encodeURIComponent(role!)}`),
    enabled: !!role,
  });
  const pick = (name: string) => name && void navigate({ to: "/contracts/$role", params: { role: name }, search: (s) => s });
  const highlighted = useListNav(data.roles, (r) => r.name, pick, role);
  if (!role) return null;

  const current = data.roles.find((r) => r.name === role)!;
  const list = (
    <div className="flex flex-col divide-y">
      {data.roles.map((r) => (
        <button
          key={r.name}
          type="button"
          data-nav-key={r.name}
          onClick={() => pick(r.name)}
          className={cn(
            "flex h-9 shrink-0 items-center gap-3 px-3 text-left text-[13px] hover:bg-muted/50",
            r.name === role && "bg-accent",
            r.name === highlighted && "ring-1 ring-inset ring-ring",
          )}
        >
          <span className="w-5 shrink-0 text-center">{r.emoji}</span>
          <span className="shrink-0">{r.tag}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{r.name}</span>
          {r.maxInstances > 1 && (
            <span className="shrink-0 rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground">×{r.maxInstances}</span>
          )}
        </button>
      ))}
    </div>
  );

  const text = contract.data ?? "";
  const detail = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b px-3">
        <h2 className="min-w-0 truncate text-base font-semibold">
          {current.emoji} {current.tag}
        </h2>
        <span className="font-mono text-xs text-muted-foreground">{current.name}</span>
        <ToggleGroup
          variant="outline"
          size="sm"
          className="ml-auto"
          value={[raw ? "raw" : "rendered"]}
          onValueChange={(v) => v[0] && void navigate({ to: "/contracts/$role", params: { role }, search: { raw: v[0] === "raw" } })}
        >
          <ToggleGroupItem value="rendered">Rendered</ToggleGroupItem>
          <ToggleGroupItem value="raw">Raw</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {contract.error ? (
          <p className="text-sm text-fail">{contract.error.message}</p>
        ) : raw ? (
          <CodeBlock size="sm">
            <CodeBlockContent wrap>{text}</CodeBlockContent>
          </CodeBlock>
        ) : (
          <div className="markdown">
            <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <span className="text-xs text-muted-foreground">What each role's session is told: its contract, assembled from the team config.</span>
        <PageSummary>
          <span>{data.roles.length} roles</span>
        </PageSummary>
      </PageBar>
      <MasterDetail id="contracts" list={list} detail={detail} />
    </div>
  );
}
