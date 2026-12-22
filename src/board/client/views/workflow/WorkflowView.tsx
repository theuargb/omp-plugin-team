// Workflow page: the statuses and the moves between them, with the agents on the status of their card; filtered like
// Cards. A status opens its cards, an agent opens on Team.
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { CardsToolbar } from "../cards/CardsToolbar.tsx";
import { useCards } from "../cards/CardsView.tsx";
import { NewCardDialog } from "../cards/NewCardDialog.tsx";
import { openSlot } from "../team/RoleTile.tsx";
import { EdgeRolesFilter, WorkflowFlow } from "./WorkflowFlow.tsx";

export function WorkflowView() {
  const { data, search, setSearch, shown } = useCards("/workflow");
  const navigate = useNavigate();
  /** Draw only the transitions these roles may make; empty = all. */
  const [roles, setRoles] = useState<string[]>([]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CardsToolbar data={data} search={search} shown={shown} setSearch={setSearch} tools={<EdgeRolesFilter data={data} roles={roles} onChange={setRoles} />} />
      <WorkflowFlow
        data={data}
        cards={shown}
        roles={roles}
        onOpenSlot={(label) => {
          const s = data.crew.find((c) => c.label === label);
          if (s) openSlot(navigate, "/team", s.role, s.instance);
        }}
        onPickStatus={(status) => void navigate({ to: "/cards", search: (s) => ({ ...s, status }) })}
      />
      <NewCardDialog data={data} />
    </div>
  );
}
