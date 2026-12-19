// Environments: sections per env holding a grid of copy cards, a per-copy detail pane, and a bottom logs panel
// addressed by the URL.
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { projectApi, useBoard } from "@/api";
import { useProject } from "@/project";
import type { EnvView } from "@/api";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useListNav } from "@/hotkeys";
import { EmptyState } from "@/shell/EmptyState";
import { MasterDetail } from "@/shell/MasterDetail";
import { PageBar, PageSummary } from "@/shell/PageBar";
import { WithLogs } from "@/shell/WithLogs";
import { EnvCard } from "./EnvRow.tsx";
import { EnvPane } from "./EnvPane.tsx";
import { aggregate, parseLog } from "./useEnvAction.ts";

export function EnvsView() {
  const project = useProject();
  const envs = useBoard().environments;
  const search = useSearch({ from: "/envs" });
  const { copy } = useParams({ strict: false }) as { copy?: string };
  const navigate = useNavigate();
  const selected = envs.find((e) => e.copy === copy);

  const open = (c: string) =>
    c
      ? void navigate({ to: "/envs/$copy", params: { copy: c }, search })
      : void navigate({ to: "/envs", search: { ...search, log: "" } });
  const setLog = (c: string, log: string) => void navigate({ to: "/envs/$copy", params: { copy: c }, search: { ...search, log } });
  const highlighted = useListNav(envs, (e) => e.copy, open, copy);

  const byEnv = new Map<string, EnvView[]>();
  for (const e of envs) byEnv.set(e.env, [...(byEnv.get(e.env) ?? []), e]);
  const logOpen = !!selected && !!search.log;
  const target = parseLog(search.log);

  const states = envs.map(aggregate);
  const running = states.filter((s) => s === "running").length;
  const failed = states.filter((s) => s === "failed").length;
  const facts = [`${envs.length} ${envs.length === 1 ? "copy" : "copies"}`, running > 0 && `${running} running`, failed > 0 && `${failed} failed`].filter(
    (f): f is string => !!f,
  );

  const list = envs.length ? (
    <div className="flex flex-col gap-4 p-3">
      {[...byEnv].map(([env, copies]) => (
        <section key={env} className="flex flex-col gap-2">
          <h2 className="flex items-baseline gap-2 px-0.5 text-xs">
            <span className="font-mono font-medium text-foreground">{env}</span>
            {copies[0]?.description && <span className="min-w-0 truncate text-muted-foreground">{copies[0].description}</span>}
          </h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(17.5rem,1fr))] gap-3">
            {copies.map((e) => (
              <EnvCard
                key={e.copy}
                env={e}
                selected={e.copy === copy}
                highlighted={e.copy === highlighted}
                onOpen={() => open(e.copy)}
                onLogs={(log) => setLog(e.copy, log)}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  ) : (
    <div className="p-3">
      <EmptyState title="No environments — add `environments` to .agents/team.jsonc" description="Each environment declares services and tasks the team can start, restart and run." />
    </div>
  );

  const detail = selected && (
    <EnvPane
      env={selected}
      tab={search.tab}
      onTab={(tab) => void navigate({ to: "/envs/$copy", params: { copy: selected.copy }, search: { ...search, tab } })}
      onLogs={(log) => setLog(selected.copy, log)}
      onClose={() => open("")}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {envs.length > 0 && (
        <PageBar>
          <PageSummary>
            {facts.map((f, i) => (
              <span key={f} className="flex items-center gap-1.5">
                {i > 0 && <span className="text-border">·</span>}
                {f}
              </span>
            ))}
          </PageSummary>
        </PageBar>
      )}
      <WithLogs
        open={logOpen}
        title={selected ? `${selected.copy} · ${target.name}` : ""}
        sourceKey={["env", project, copy ?? "", search.log]}
        source={() =>
          projectApi<{ file: string; text: string }>(project, "GET",
            `env/logs?copy=${encodeURIComponent(selected?.copy ?? "")}&${target.kind}=${encodeURIComponent(target.name)}&lines=500`,
          )
        }
        actions={
          selected && (
            <NativeSelect size="sm" value={search.log} onChange={(ev) => setLog(selected.copy, ev.currentTarget.value)}>
              {selected.services.map((s) => (
                <NativeSelectOption key={`s${s.name}`} value={s.name}>
                  service {s.name}
                </NativeSelectOption>
              ))}
              {selected.tasks.map((t) => (
                <NativeSelectOption key={`t${t.name}`} value={`task:${t.name}`}>
                  task {t.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )
        }
        onClose={() => void navigate({ to: "/envs/$copy", params: { copy: copy ?? "" }, search: { ...search, log: "" } })}
      >
        <MasterDetail id="envs" list={list} detail={detail} />
      </WithLogs>
    </div>
  );
}
