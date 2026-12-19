// All projects, Town: one town per project side by side. Clicking a person or a card switches to that project and opens it there.
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ProjectDot, ProjectScope, projectColor, useScopeBoards, useSwitchProject } from "@/project.ts";
import { teamFacts } from "./RoleTile.tsx";
import { TownScene } from "./TownScene.tsx";

export function AllTowns() {
  const boards = useScopeBoards();
  const switchProject = useSwitchProject();
  const many = boards.length > 1;
  return (
    <div className={many ? "grid min-h-0 flex-1 grid-cols-1 content-start gap-2 overflow-auto p-2 xl:grid-cols-2" : "flex min-h-0 flex-1 flex-col"}>
      {boards.map(({ project, data, error }) => (
        <section
          key={project.id}
          className={`flex min-h-0 flex-col overflow-hidden rounded-md border border-l-4 ${many ? "h-[60vh] min-h-[420px]" : "flex-1"}`}
          style={{ borderLeftColor: projectColor(project) }}
        >
          <header className="flex h-9 shrink-0 items-center gap-2 border-b px-3 text-[13px]">
            <ProjectDot project={project} />
            <span className="font-semibold">{project.name}</span>
            {data && <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{teamFacts(data)}</span>}
            <span className="flex-1" />
            <Button size="xs" variant="outline" onClick={() => switchProject(project.id, "/town")}>
              Open
            </Button>
          </header>
          <div className="min-h-0 flex-1">
            {data ? (
              <ProjectScope id={project.id}>
                <TownScene
                  data={data}
                  onOpen={(label) => {
                    const slot = data.crew.find((c) => c.label === label);
                    if (slot) switchProject(project.id, "/town/$role", { role: slot.role }, { i: slot.instance, tab: "session" });
                  }}
                  onOpenCard={(cardId) => switchProject(project.id, "/cards/$cardId", { cardId })}
                />
              </ProjectScope>
            ) : error ? (
              <Alert variant="destructive" className="m-2 w-auto">
                <AlertDescription>{error.message}</AlertDescription>
              </Alert>
            ) : (
              <Skeleton className="h-full w-full" />
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
