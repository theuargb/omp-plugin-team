// Team page: the crew list (config order) beside the workflow graph with the agents on the status of their card,
// filtered like Cards; below the graph the message lane and the locks; the role pane beside it.
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { useDefaultLayout } from "react-resizable-panels";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useListNav } from "@/hotkeys.ts";
import { MasterDetail } from "@/shell/MasterDetail.tsx";
import { CardsToolbar } from "../cards/CardsToolbar.tsx";
import { useCards } from "../cards/CardsView.tsx";
import { NewCardDialog } from "../cards/NewCardDialog.tsx";
import { Locks } from "./Locks.tsx";
import { MessagesLane } from "./MessagesLane.tsx";
import { RolePane } from "./RolePane.tsx";
import { CrewBulkActions, CrewRow, closeSlot, openSlot, teamFacts } from "./RoleTile.tsx";
import { EdgeRolesFilter, WorkflowFlow } from "./WorkflowFlow.tsx";

type Lane = "messages" | "locks";

export function TeamView() {
  const { data, search, setSearch, shown } = useCards("/team");
  const navigate = useNavigate();
  const { i, tab } = useSearch({ from: "/team" });
  const { role } = useParams({ strict: false }) as { role?: string };
  const slot = role ? data.crew.find((c) => c.role === role && c.instance === i) : undefined;
  const [lane, setLane] = useState<Lane>("messages");
  /** Draw only the transitions these roles may make; empty = all. */
  const [roles, setRoles] = useState<string[]>([]);

  const open = useCallback(
    (label: string) => {
      const s = data.crew.find((c) => c.label === label);
      if (s) openSlot(navigate, "/team", s.role, s.instance, tab);
      else closeSlot(navigate, "/team");
    },
    [data.crew, navigate, tab],
  );
  const highlighted = useListNav(data.crew, (c) => c.label, open, slot?.label);
  const split = useDefaultLayout({ id: "omp-team.layout.team-lanes", panelIds: ["graph", "lanes"], storage: localStorage });

  const list = (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-64 shrink-0 flex-col gap-0.5 overflow-auto border-r p-1.5">
        <div className="flex items-center px-2 pt-0.5 pb-1">
          <span className="text-xs font-medium text-muted-foreground">Crew</span>
          <div className="flex-1" />
          <CrewBulkActions data={data} />
        </div>
        {data.crew.map((c) => (
          <CrewRow key={c.label} data={data} slot={c} base="/team" selected={slot?.label === c.label} highlighted={highlighted === c.label} />
        ))}
        <p className="mt-2 px-2 text-[11px] text-muted-foreground">
          Sessions bind with omp-team start &lt;role&gt;, omp --team-role &lt;role&gt; or /team role &lt;role&gt;; Start opens one in tmux session “{data.tmuxSession}”.
        </p>
      </aside>
    <ResizablePanelGroup orientation="vertical" className="min-h-0 min-w-0 flex-1" defaultLayout={split.defaultLayout} onLayoutChanged={split.onLayoutChanged}>
      <ResizablePanel id="graph" defaultSize="70" minSize="30" className="flex min-h-0 flex-col">
        <WorkflowFlow
          data={data}
          cards={shown}
          roles={roles}
          selected={slot?.label}
          onOpenSlot={open}
          onPickStatus={(status) => void navigate({ to: "/cards", search: (s) => ({ ...s, status }) })}
        />
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="lanes" defaultSize="30" minSize="15" className="flex min-h-0 flex-col">
      <Tabs value={lane} onValueChange={(v) => setLane(v as Lane)} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList variant="line" className="shrink-0 px-2">
          <TabsTrigger value="messages">Messages</TabsTrigger>
          <TabsTrigger value="locks">Locks</TabsTrigger>
        </TabsList>
        <TabsContent value="messages" className="min-h-0 overflow-auto">
          <MessagesLane data={data} onOpenSlot={open} />
        </TabsContent>
        <TabsContent value="locks" className="min-h-0 overflow-auto p-1">
          <Locks data={data} />
        </TabsContent>
      </Tabs>
      </ResizablePanel>
    </ResizablePanelGroup>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CardsToolbar
        data={data}
        search={search}
        shown={shown}
        setSearch={setSearch}
        tools={<EdgeRolesFilter data={data} roles={roles} onChange={setRoles} />}
        summary={teamFacts(data)}
      />
      <MasterDetail id="team" list={list} detail={slot ? <RolePane data={data} slot={slot} tab={tab} base="/team" /> : null} />
      <NewCardDialog data={data} />
    </div>
  );
}
