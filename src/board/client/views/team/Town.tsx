// The team as an agent-town office: one character per crew slot, kept in sync with the board data.
import { useEffect, useRef } from "react";
import { AgentTown } from "agent-town";
import { type BoardData, type CrewSlot } from "@/api.ts";
import { cardEventText } from "../../../../shared/activity.ts";
import { slotInfo } from "./RoleTile.tsx";

function agentState(data: BoardData, slot: CrewSlot): { status: "typing" | "waiting" | "idle"; message: string } {
  const { live, pending } = slotInfo(data, slot);
  if (live?.busy) return { status: "typing", message: slot.lastEvent ? cardEventText(slot.lastEvent) : "working" };
  if (live && pending > 0) return { status: "waiting", message: `${pending} in inbox` };
  return { status: "idle", message: live ? "" : "not running" };
}

export function Town({ data, onOpen }: { data: BoardData; onOpen: (label: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const town = useRef<AgentTown | null>(null);
  const crew = data.crew;
  const open = useRef(onOpen);
  open.current = onOpen;
  // One desk per slot (small 8, medium 16, large 24). The size is chosen here, not with agent-town's `autoSize`: that
  // resizes on every addAgent, and a resize re-adds every agent one by one, so a crew past 6 recurses until the stack
  // overflows.
  const size = crew.length <= 8 ? "small" : crew.length <= 16 ? "medium" : "large";

  useEffect(() => {
    if (!box.current) return;
    const t = new AgentTown({
      container: box.current,
      environment: "office",
      officeSize: size,
      onAgentClick: (id) => open.current(id),
    });
    town.current = t;
    return () => {
      t.destroy();
      town.current = null;
    };
  }, [size]);

  useEffect(() => {
    const t = town.current;
    if (!t) return;
    const have = new Set(t.getAgents().map((a) => a.id));
    const want = new Set(crew.map((c) => c.label));
    for (const id of have) if (!want.has(id)) t.removeAgent(id);
    for (const slot of crew) {
      const st = agentState(data, slot);
      if (!have.has(slot.label)) t.addAgent({ id: slot.label, name: slot.label, role: data.roles.find((r) => r.name === slot.role)?.tag });
      t.updateAgent(slot.label, st);
    }
  }, [data, crew, size]);

  return <div ref={box} className="h-full min-h-[480px] w-full overflow-hidden" />;
}
