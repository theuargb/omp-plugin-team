// Town page: the crew as an agent-town office beside a role pane.
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useBoard } from "@/api.ts";
import { useListNav } from "@/hotkeys.ts";
import { MasterDetail } from "@/shell/MasterDetail.tsx";
import { PageBar } from "@/shell/PageBar.tsx";
import { RolePane } from "./RolePane.tsx";
import { TeamSummary, closeSlot, openSlot } from "./RoleTile.tsx";
import { Town } from "./Town.tsx";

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

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <TeamSummary data={data} />
      </PageBar>
      <MasterDetail id="town" list={<Town data={data} onOpen={onOpen} />} detail={slot ? <RolePane data={data} slot={slot} tab={tab} base="/town" /> : null} />
    </div>
  );
}
