// Board client: the project selection. The URL's `project` search param is `all` or a project id; below a
// ProjectScope the single selected project is available to every view (useProject), in All mode only the overview
// pages render and each one reads boards through useScopeBoards.
import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { createContext, createElement, useContext } from "react";
import { type BoardData, boardQuery, type ProjectView, projectsQuery } from "./api.ts";

export const ALL = "all";
const STORE = "omp-team.project";
export const storedProject = (): string | null => localStorage.getItem(STORE);

export const ProjectContext = createContext<string | null>(null);

export function ProjectScope({ id, children }: { id: string; children: React.ReactNode }) {
  return createElement(ProjectContext.Provider, { value: id }, children);
}

export function useProject(): string {
  const id = useContext(ProjectContext);
  if (id === null) throw new Error("useProject outside a project scope");
  return id;
}

export function useSelection(): string | undefined {
  return useRouterState({ select: (s) => (s.location.search as { project?: string }).project });
}

export function useProjects(): ProjectView[] {
  return useQuery(projectsQuery).data ?? [];
}

export const PROJECT_COLORS = ["#3b82f6", "#f97316", "#22c55e", "#a855f7", "#ec4899", "#14b8a6", "#eab308", "#ef4444"];
export const projectColor = (p: Pick<ProjectView, "color">): string => PROJECT_COLORS[p.color % PROJECT_COLORS.length]!;

export function ProjectDot({ project, className }: { project: ProjectView; className?: string }) {
  return createElement("span", { className: `inline-block size-2 shrink-0 rounded-full ${className ?? ""}`, style: { background: projectColor(project) } });
}

/** The selected project's board, or every project's in All mode. */
export function useScopeBoards(): { project: ProjectView; data?: BoardData; error?: Error }[] {
  const projects = useProjects();
  const selection = useSelection();
  const shown = selection === ALL ? projects : projects.filter((p) => p.id === selection);
  const results = useQueries({ queries: shown.map((p) => boardQuery(p.id)) });
  return shown.map((project, i) => ({ project, data: results[i]!.data, error: results[i]!.error ?? undefined }));
}

/** Select `id` (a project or ALL), then go to `to` (default: the current top-level page) with `params`/`search`. */
export function useSwitchProject() {
  const navigate = useNavigate();
  const top = useRouterState({ select: (s) => `/${s.location.pathname.split("/")[1] ?? ""}` });
  return (id: string, to?: string, params?: Record<string, string>, search?: Record<string, unknown>) => {
    if (id !== ALL) localStorage.setItem(STORE, id);
    // biome-ignore lint/suspicious/noExplicitAny: the target route is chosen at runtime
    void (navigate as any)({ to: to ?? top, params, search: (s: Record<string, unknown>) => ({ ...s, ...search, project: id }) });
  };
}

const OVERVIEW = ["/cards", "/team", "/town"];

/** The switcher's rule: stay on the current top-level page; All keeps only the pages that have an overview. */
export function useSelectProject() {
  const switchProject = useSwitchProject();
  const top = useRouterState({ select: (s) => `/${s.location.pathname.split("/")[1] ?? ""}` });
  return (id: string) => switchProject(id, id === ALL && !OVERVIEW.includes(top) ? "/town" : top, undefined, top === "/sources" ? { file: undefined } : undefined);
}
