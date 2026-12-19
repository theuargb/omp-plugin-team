// Town page: the crew as an isometric office (a room per active board column) beside a role pane; columns where no
// card waits on anyone are listed above it with their card counts.
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useBoard } from "@/api.ts";
import { useListNav } from "@/hotkeys.ts";
import { MasterDetail } from "@/shell/MasterDetail.tsx";
import { PageBar } from "@/shell/PageBar.tsx";
import { RolePane } from "./RolePane.tsx";
import { CrewBulkActions, TeamSummary, chip, closeSlot, openSlot } from "./RoleTile.tsx";
import { TownScene } from "./TownScene.tsx";

export function TownView() {
  const data = useBoard();
  const navigate = useNavigate();
  const { i, tab } = useSearch({ from: "/town" });
  const { role } = useParams({ strict: false }) as { role?: string };
  const slot = role ? data.crew.find((c) => c.role === role && c.instance === i) : undefined;

  // Esc closes the pane (j/k move a highlight that only the Roster page draws).
  useListNav(data.crew, (c) => c.label, (label) => {
    const s = data.crew.find((c) => c.label === label);
    if (s) openSlot(navigate, "/town", s.role, s.instance, tab);
    else closeSlot(navigate, "/town");
  }, slot?.label);

  const onOpen = (label: string) => {
    const s = data.crew.find((c) => c.label === label);
    if (s) openSlot(navigate, "/town", s.role, s.instance, tab);
  };
  const archive = data.columns.filter((c) => !c.active);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        {archive.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>Archive</span>
            {archive.map((c) => (
              <Link key={c.id} to="/board" className={`${chip} hover:text-foreground`}>
                {c.label} {data.cards.filter((card) => card.column === c.id).length}
              </Link>
            ))}
          </div>
        )}
        <TeamSummary data={data} />
        <CrewBulkActions data={data} />
      </PageBar>
      <MasterDetail
        id="town"
        list={<TownScene data={data} onOpen={onOpen} onOpenCard={(cardId) => void navigate({ to: "/cards/$cardId", params: { cardId } })} selected={slot?.label} />}
        detail={slot ? <RolePane data={data} slot={slot} tab={tab} base="/town" /> : null}
      />
    </div>
  );
}
