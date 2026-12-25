// All projects, Cards: every project's cards in one table, newest first, each tagged with its project. Overview only:
// a row opens the card in its project. "Active only" keeps cards that wait on someone.
import { useMemo, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ProjectDot, useScopeBoards, useSwitchProject } from "@/project.ts";
import { Time } from "@/shell/Time.tsx";
import { CardChips } from "./Checklist.tsx";
import { waitsOnOwner } from "./helpers.ts";

export function AllCards() {
  const boards = useScopeBoards();
  const switchProject = useSwitchProject();
  const [active, setActive] = useState(true);
  const [q, setQ] = useState("");
  const loading = boards.some((b) => !b.data && !b.error);
  const errors = boards.filter((b) => b.error);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return boards
      .flatMap(({ project, data }) =>
        (data?.cards ?? []).map((card) => ({ project, card, down: !!card.next && !data!.who.sessions.some((s) => s.role === card.next) })),
      )
      .filter(({ card }) => (!active || card.next !== null || waitsOnOwner(card)) && (!needle || `${card.id} ${card.title ?? ""}`.toLowerCase().includes(needle)))
      .sort((a, b) => String(b.card.at).localeCompare(String(a.card.at)));
  }, [boards, active, q]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b px-3">
        <Input data-search value={q} onChange={(e) => setQ(e.currentTarget.value)} placeholder="Filter by id or title…" className="h-8 w-64" />
        <label className="flex items-center gap-1.5 text-[13px]">
          <Checkbox checked={active} onCheckedChange={(v) => setActive(v === true)} />
          Active only
        </label>
        <span className="text-xs text-muted-foreground tabular-nums">{rows.length} cards</span>
      </div>
      {errors.map((b) => (
        <Alert key={b.project.id} variant="destructive" className="mx-3 mt-2 w-auto py-2">
          <AlertDescription>
            {b.project.name}: {b.error!.message}
          </AlertDescription>
        </Alert>
      ))}
      <div className="min-h-0 flex-1 overflow-auto">
        {loading && !rows.length ? (
          <Skeleton className="m-3 h-32" />
        ) : (
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 z-10 bg-muted/60 text-left text-xs font-medium text-muted-foreground backdrop-blur">
              <tr>
                <th className="px-3 py-1.5">Project</th>
                <th className="px-3 py-1.5">Card</th>
                <th className="px-3 py-1.5">Title</th>
                <th className="px-3 py-1.5">Status</th>
                <th className="px-3 py-1.5">Next</th>
                <th className="px-3 py-1.5">Updated</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ project, card, down }) => (
                <tr
                  key={`${project.id}/${card.id}`}
                  className="cursor-pointer border-b border-border/60 hover:bg-muted/50"
                  onClick={() => switchProject(project.id, "/cards/$cardId", { cardId: card.id })}
                >
                  <td className="px-3 py-1.5">
                    <span className="flex items-center gap-2 whitespace-nowrap">
                      <ProjectDot project={project} />
                      {project.name}
                    </span>
                  </td>
                  <td className="px-3 py-1.5 font-mono text-xs whitespace-nowrap text-muted-foreground">{card.id}</td>
                  <td className="w-full max-w-0 px-3 py-1.5">
                    <span className="flex items-center gap-2">
                      <span className="truncate">{card.title ? String(card.title) : <span className="text-muted-foreground">(untitled)</span>}</span>
                      <CardChips card={card} />
                    </span>
                  </td>
                  <td className="px-3 py-1.5 whitespace-nowrap">{card.status}</td>
                  <td className={cn("px-3 py-1.5 whitespace-nowrap", down ? "text-warn" : "text-muted-foreground")} title={down ? `no live ${card.next} session` : undefined}>
                    {card.next ? `${card.next} →` : ""}
                  </td>
                  <td className="px-3 py-1.5 whitespace-nowrap">{card.at && <Time at={String(card.at)} className="text-muted-foreground" />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
