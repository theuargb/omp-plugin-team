// Root layout: top navigation, config/tracker problems, the current page, the activity rail and the ⌘K palette.
// The `project` search param picks one project (its views render inside a ProjectScope) or "all" (overview pages only).
import { useQuery } from "@tanstack/react-query";
import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { boardQuery, projectsQuery } from "../api.ts";
import { useSearchHotkey } from "../hotkeys.ts";
import { ALL, ProjectScope, storedProject, useProject, useSelection } from "../project.ts";
import { ActivityRail } from "./ActivityRail.tsx";
import { CommandPalette } from "./CommandPalette.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { PROJECT_ONLY, type NavPath } from "./nav.ts";
import { TopNav } from "./TopNav.tsx";

const RAIL_KEY = "omp-team.activity";

function Problems({ items }: { items: (string | undefined)[] }) {
  return items
    .filter(Boolean)
    .map((text) => (
      <Alert key={text} variant="destructive" className="mx-3 mt-2 w-auto py-2">
        <AlertDescription className="whitespace-pre-wrap break-words">{text}</AlertDescription>
      </Alert>
    ));
}

const Loading = ({ error }: { error?: Error | null }) => (
  <div className="flex h-screen flex-col gap-2 p-3">
    {error ? <Problems items={[error.message]} /> : <Skeleton className="h-8 w-full" />}
    {!error && <Skeleton className="h-full w-full" />}
  </div>
);

interface ShellProps {
  problems: (string | undefined)[];
  palette: boolean;
  setPalette: (open: boolean) => void;
}

function Shell({ problems, palette, setPalette }: ShellProps) {
  const [rail, setRail] = useState(() => {
    const v = localStorage.getItem(RAIL_KEY);
    return v === null ? window.innerWidth >= 1600 : v === "1";
  });
  const toggleRail = () =>
    setRail((v) => {
      localStorage.setItem(RAIL_KEY, v ? "0" : "1");
      return !v;
    });
  return (
    <div className="flex h-screen min-h-0 flex-col overflow-hidden">
      <TopNav onSearch={() => setPalette(true)} onToggleActivity={toggleRail} activity={rail} />
      <Problems items={problems} />
      <div className="flex min-h-0 flex-1">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Outlet />
        </main>
        {rail && <ActivityRail />}
      </div>
      <CommandPalette open={palette} onOpenChange={setPalette} />
    </div>
  );
}

/** One project: wait for its board, then show the shell with the project's config/tracker problems. */
function ProjectShell(props: Omit<ShellProps, "problems">) {
  const board = useQuery(boardQuery(useProject()));
  const data = board.data;
  if (!data) return <Loading error={board.error} />;
  return <Shell {...props} problems={[board.error?.message, data.configError && `config: ${data.configError}`, data.trackerError && `tracker: ${data.trackerError}`]} />;
}

export function AppShell() {
  const projects = useQuery(projectsQuery);
  const selection = useSelection();
  const navigate = useNavigate();
  const top = useRouterState({ select: (s) => `/${s.location.pathname.split("/")[1] ?? ""}` });
  const [palette, setPalette] = useState(false);
  useHotkeys("mod+k", (e) => (e.preventDefault(), setPalette((v) => !v)), { enableOnFormTags: true });
  useSearchHotkey();

  const list = projects.data;
  const current = list?.find((p) => p.id === selection);
  const unknown = !!list?.length && selection !== ALL && !current;
  const allOnly = selection === ALL && PROJECT_ONLY.includes(top as NavPath);

  useEffect(() => {
    if (!list?.length) return;
    if (unknown) {
      const stored = storedProject();
      const project = list.find((p) => p.id === stored)?.id ?? list[0]!.id;
      void navigate({ to: ".", search: (s: Record<string, unknown>) => ({ ...s, project }), replace: true });
    } else if (allOnly) void navigate({ to: "/town", replace: true });
  }, [list, unknown, allOnly, navigate]);

  useEffect(() => {
    document.title = selection === ALL ? "All projects · omp-team" : `${current?.name ?? "omp-team"}${current ? " · omp-team" : ""}`;
  }, [selection, current]);

  if (!list) return <Loading error={projects.error} />;
  if (list.length === 0)
    return (
      <div className="p-6">
        <EmptyState title="No projects yet — run omp-team start <role> or omp-team hub start inside a project" />
      </div>
    );
  if (unknown || allOnly) return <Loading />;
  const props = { palette, setPalette };
  if (selection === ALL) return <Shell {...props} problems={[projects.error?.message]} />;
  return (
    <ProjectScope id={current!.id}>
      <ProjectShell {...props} />
    </ProjectScope>
  );
}
