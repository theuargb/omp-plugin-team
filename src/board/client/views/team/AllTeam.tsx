// All projects, Team: every project's crew, one section each. Overview only: a row opens that slot in its project.
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { ProjectDot, projectColor, useScopeBoards, useSwitchProject } from "@/project.ts";
import { SlotStatus, slotInfo } from "./RoleTile.tsx";

export function AllTeam() {
  const boards = useScopeBoards();
  const switchProject = useSwitchProject();
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {boards.map(({ project, data, error }) => (
        <section key={project.id} className="border-b">
          <h3 className="sticky top-0 z-10 flex h-8 items-center gap-2 border-l-4 bg-muted/60 px-3 text-xs font-medium backdrop-blur" style={{ borderLeftColor: projectColor(project) }}>
            <ProjectDot project={project} />
            {project.name}
            <span className="font-normal text-muted-foreground">{project.sessions} live</span>
          </h3>
          {data ? (
            <ul>
              {data.crew.map((slot) => {
                const info = slotInfo(data, slot);
                const focus = slot.focus ? data.cards.find((c) => c.id === slot.focus) : undefined;
                return (
                  <li key={slot.label}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-accent/40"
                      onClick={() => switchProject(project.id, "/team/$role", { role: slot.role }, { i: slot.instance, tab: "session" })}
                    >
                      <span className="w-5 shrink-0 text-center leading-none">{info.role?.emoji ?? "•"}</span>
                      <span className="w-40 shrink-0 truncate font-mono font-medium">{slot.label}</span>
                      <SlotStatus info={info} />
                      {focus && <span className="font-mono text-xs text-muted-foreground">{focus.id}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : error ? (
            <Alert variant="destructive" className="m-2 w-auto">
              <AlertDescription>{error.message}</AlertDescription>
            </Alert>
          ) : (
            <Skeleton className="m-2 h-16" />
          )}
        </section>
      ))}
    </div>
  );
}
