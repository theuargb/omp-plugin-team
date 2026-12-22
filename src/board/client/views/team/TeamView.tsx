// Team page: the crew list (config order), the team chat in the centre, the selected agent's pane beside it. Locks open
// from the page bar.
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { LockIcon } from "lucide-react";
import { useCallback, useState } from "react";
import { useBoard } from "@/api.ts";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useListNav } from "@/hotkeys.ts";
import { MasterDetail } from "@/shell/MasterDetail.tsx";
import { PageBar } from "@/shell/PageBar.tsx";
import { Locks } from "./Locks.tsx";
import { RolePane } from "./RolePane.tsx";
import { CrewBulkActions, CrewRow, TeamSummary, closeSlot, openSlot } from "./RoleTile.tsx";
import { type ChatFilter, TeamChat } from "./TeamChat.tsx";

export function TeamView() {
  const data = useBoard();
  const navigate = useNavigate();
  const { i, tab } = useSearch({ from: "/team" });
  const { role } = useParams({ strict: false }) as { role?: string };
  const slot = role ? data.crew.find((c) => c.role === role && c.instance === i) : undefined;
  const [picked, setFilter] = useState<ChatFilter>("all");
  const filter = picked === "messages" || data.crew.some((c) => c.label === picked) ? picked : "all";

  const open = useCallback(
    (label: string) => {
      const s = data.crew.find((c) => c.label === label);
      if (s) openSlot(navigate, "/team", s.role, s.instance, tab);
      else closeSlot(navigate, "/team");
    },
    [data.crew, navigate, tab],
  );
  const highlighted = useListNav(data.crew, (c) => c.label, open, slot?.label);
  const held = data.locks.filter((l) => l.holders.length > 0).length;

  const list = (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-64 shrink-0 flex-col gap-0.5 overflow-auto border-r p-1.5">
        <div className="flex items-center justify-between px-2 pt-0.5 pb-1">
          <span className="text-xs font-medium text-muted-foreground">Crew</span>
          <CrewBulkActions data={data} />
        </div>
        {data.crew.map((c) => (
          <CrewRow key={c.label} data={data} slot={c} base="/team" selected={slot?.label === c.label} highlighted={highlighted === c.label} />
        ))}
      </aside>
      <TeamChat data={data} filter={filter} />
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <NativeSelect size="sm" aria-label="Show in the chat" value={filter} onChange={(e) => setFilter(e.currentTarget.value)}>
          <NativeSelectOption value="all">Everything</NativeSelectOption>
          <NativeSelectOption value="messages">Messages only</NativeSelectOption>
          {data.crew.map((c) => (
            <NativeSelectOption key={c.label} value={c.label}>
              {c.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <TeamSummary data={data} />
        <Popover>
          <PopoverTrigger render={<Button size="sm" variant="outline" />}>
            <LockIcon /> Locks {held > 0 && <span className="rounded bg-muted px-1 text-[11px] leading-4 tabular-nums">{held}</span>}
          </PopoverTrigger>
          <PopoverContent align="end" className="max-h-[70vh] w-[34rem] overflow-auto">
            <Locks data={data} />
          </PopoverContent>
        </Popover>
      </PageBar>
      <MasterDetail id="team" list={list} detail={slot ? <RolePane data={data} slot={slot} tab={tab} base="/team" /> : null} />
    </div>
  );
}
