// Team page: the role roster as tiles beside a role pane, plus resource locks.
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useBoard } from "@/api.ts";
import { useListNav } from "@/hotkeys.ts";
import { MasterDetail } from "@/shell/MasterDetail.tsx";
import { PageBar } from "@/shell/PageBar.tsx";
import { Locks } from "./Locks.tsx";
import { RolePane } from "./RolePane.tsx";
import { RoleTile, TeamSummary, closeSlot, openSlot } from "./RoleTile.tsx";

export function TeamView() {
  const data = useBoard();
  const navigate = useNavigate();
  const { i, tab } = useSearch({ from: "/team" });
  const { role } = useParams({ strict: false }) as { role?: string };
  const slot = role ? data.crew.find((c) => c.role === role && c.instance === i) : undefined;

  const open = (label: string) => {
    const s = data.crew.find((c) => c.label === label);
    if (s) openSlot(navigate, "/team", s.role, s.instance, tab);
    else closeSlot(navigate, "/team");
  };
  const highlighted = useListNav(data.crew, (c) => c.label, open, slot?.label);

  const list = (
    <div className="flex flex-col gap-6 p-4">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
        {data.crew.map((c) => (
          <RoleTile key={c.label} data={data} slot={c} base="/team" selected={slot?.label === c.label} highlighted={highlighted === c.label} />
        ))}
      </div>
      <section>
        <h3 className="mb-1 px-3 text-xs font-medium text-muted-foreground">Locks</h3>
        <Locks data={data} />
      </section>
      <p className="px-3 text-xs text-muted-foreground">
        Sessions bind with: omp-team start &lt;role&gt;, omp --team-role &lt;role&gt; or /team role &lt;role&gt;; Start opens one in tmux session “{data.tmuxSession}”.
      </p>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <TeamSummary data={data} />
      </PageBar>
      <MasterDetail id="team" list={list} detail={slot ? <RolePane data={data} slot={slot} tab={tab} base="/team" /> : null} />
    </div>
  );
}
