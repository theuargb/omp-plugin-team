// Team page: the workflow as a graph — a node per status (its shown card count, who its cards wait on, and the live
// agents working a card there), an edge per (from, to) pair labelled with the roles allowed to make the move (animated
// while a card just took it), and a lobby of the agents not on a card. Clicking a node opens Cards filtered to it.
import "@xyflow/react/dist/style.css";
import {
  BaseEdge,
  Background,
  Controls,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
} from "@xyflow/react";
import { WaypointsIcon } from "lucide-react";
import { createContext, useContext, useMemo } from "react";
import type { BoardCard, BoardData, CrewSlot } from "@/api.ts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { layout, NODE_H, NODE_W, type Route, routeKey, smoothPath } from "@/flow/layout.ts";
import { cn } from "@/lib/utils";
import { useAutoFit } from "@/flow/useAutoFit.ts";
import { useNow } from "@/shell/Time.tsx";
import { type StatusShape, StatusIcon, useStatusShapes } from "../cards/icons.tsx";
import { CrewChip, slotState } from "./CrewChip.tsx";

interface StatusData extends Record<string, unknown> {
  id: string;
  count: number;
  description?: string;
  /** Roles that may move a card here from any status / from here to any status (drawn as text, not N edges). */
  anyIn: string[];
  anyOut: string[];
  shape?: StatusShape;
  /** Live slots whose focus card has this status. */
  agents: CrewSlot[];
  /** Next role → cards of this status waiting on it, most first. */
  waiting: [string, number][];
}
interface PairData extends Record<string, unknown> {
  by: string[];
  when: string[];
  /** Cards that just took this edge (newest first). */
  moved?: string[];
  /** dagre's route; edges pointing back (rework: changes → in-progress) are dashed. */
  route?: Route;
}
type StatusNode = Node<StatusData, "status">;
type PairEdge = Edge<PairData, "pair">;

/** Node views read the board and the slot handlers from here (React Flow node data stays plain). */
const CrewContext = createContext<{ data: BoardData; selected?: string; onOpenSlot: (label: string) => void } | null>(null);

const NODE_WIDTH = 200;
const NODE_HEIGHT = NODE_H + 64;
const MAX_CHIPS = 4;
/** How long a move animates its edge. */
const MOVE_MS = 120_000;

function StatusNodeView({ data }: NodeProps<StatusNode>) {
  const crew = useContext(CrewContext)!;
  const liveRoles = new Set(crew.data.who.sessions.map((s) => s.role));
  const body = (
    <div
      className={cn(
        "flex h-full cursor-pointer flex-col justify-center gap-0.5 rounded-lg border bg-card px-3 text-[13px] hover:border-primary",
        data.agents.some((a) => slotState(crew.data, a) === "working") && "border-primary/60",
      )}
    >
      <span className="flex items-center gap-1.5 truncate font-medium">
        <StatusIcon shape={data.shape} />
        {data.id}
      </span>
      <span className="text-xs tabular-nums text-muted-foreground">
        {data.count} {data.count === 1 ? "card" : "cards"}
      </span>
      {data.waiting.length > 0 && (
        <span className="truncate text-[11px] text-muted-foreground">
          waits on:{" "}
          {data.waiting.map(([role, n], i) => (
            <span key={role} className={cn(!liveRoles.has(role) && "text-warn")} title={liveRoles.has(role) ? undefined : `no live ${role} session`}>
              {i > 0 && " · "}
              {role} {n}
            </span>
          ))}
        </span>
      )}
      {data.anyIn.length > 0 && <span className="truncate text-[11px] text-muted-foreground">any → here: {data.anyIn.join(", ")}</span>}
      {data.anyOut.length > 0 && <span className="truncate text-[11px] text-muted-foreground">here → any: {data.anyOut.join(", ")}</span>}
      {data.agents.length > 0 && (
        <span className="flex min-w-0 flex-wrap items-center gap-1 pt-0.5">
          {data.agents.slice(0, MAX_CHIPS).map((a) => (
            <CrewChip key={a.label} data={crew.data} slot={a} selected={crew.selected === a.label} onOpen={crew.onOpenSlot} />
          ))}
          {data.agents.length > MAX_CHIPS && <span className="text-[11px] text-muted-foreground">+{data.agents.length - MAX_CHIPS}</span>}
        </span>
      )}
    </div>
  );
  return (
    <>
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      {data.description ? (
        <Tooltip>
          <TooltipTrigger render={<div className="h-full" />}>{body}</TooltipTrigger>
          <TooltipContent>{data.description}</TooltipContent>
        </Tooltip>
      ) : (
        <div className="h-full">{body}</div>
      )}
      <Handle type="source" position={Position.Right} className="!opacity-0" />
    </>
  );
}

/** Label box dagre keeps clear (11 px text, 4 px padding each side). */
const labelSize = (e: PairEdge) => ({ width: e.data!.by.join(", ").length * 6.2 + 12, height: 18 });

/** Edge label text: the roles, then the cards that just took the edge (at most two). */
const edgeLabel = (d: PairData | undefined) =>
  `${d?.by.join(", ") ?? ""}${d?.moved?.length ? ` · ${d.moved.slice(0, 2).join(", ")}${d.moved.length > 2 ? "…" : ""}` : ""}`;

function PairEdgeView({ id, sourceX, sourceY, targetX, targetY, markerEnd, data, animated }: EdgeProps<PairEdge>) {
  const route = data?.route;
  const points = route?.points.length ? route.points : [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }];
  const path = smoothPath(points);
  const mid = route?.label ?? points[Math.floor(points.length / 2)]!;
  const label = (
    <span
      className={cn(
        "nodrag nopan pointer-events-auto rounded border bg-background px-1 text-[11px] leading-4 text-muted-foreground",
        route?.back && "border-dashed",
        animated && "border-primary text-primary",
      )}
    >
      {edgeLabel(data)}
    </span>
  );
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        className={cn(
          "!stroke-muted-foreground/45",
          route?.back && "[stroke-dasharray:4_4]",
          animated && "!stroke-primary [stroke-dasharray:6_4] [animation:dashdraw_0.6s_linear_infinite]",
        )}
      />
      <EdgeLabelRenderer>
        <div style={{ position: "absolute", transform: `translate(-50%, -50%) translate(${mid.x}px, ${mid.y}px)` }}>
          {data?.when.length ? (
            <Tooltip>
              <TooltipTrigger render={<div />}>{label}</TooltipTrigger>
              <TooltipContent className="whitespace-pre-line">{data.when.join("\n")}</TooltipContent>
            </Tooltip>
          ) : (
            label
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

const nodeTypes = { status: StatusNodeView };
const edgeTypes = { pair: PairEdgeView };

/** The whole crew by state (the graph's node chips are tiny at fit zoom); `placed` = the status node a slot sits on. */
function Lobby({ data, placed, selected, onOpenSlot }: { data: BoardData; placed: Map<string, string>; selected?: string; onOpenSlot: (label: string) => void }) {
  const groups = [
    ["working", data.crew.filter((c) => slotState(data, c) === "working")],
    ["idle", data.crew.filter((c) => slotState(data, c) === "idle")],
    ["off", data.crew.filter((c) => slotState(data, c) === "offline")],
  ] as const;
  return (
    <div className="flex flex-col gap-2 text-[11px]">
      {groups.map(
        ([name, slots]) =>
          slots.length > 0 && (
            <div key={name} className="flex flex-col gap-1">
              <span className="text-muted-foreground">
                {name} · {slots.length}
              </span>
              <span className="flex flex-col items-start gap-1">
                {slots.map((s) => (
                  <span key={s.label} className="flex items-center gap-1.5">
                    <CrewChip data={data} slot={s} selected={selected === s.label} onOpen={onOpenSlot} />
                    {placed.has(s.label) && (
                      <span className="truncate text-muted-foreground" title="the card it works on">
                        {s.focus} · {placed.get(s.label)}
                      </span>
                    )}
                  </span>
                ))}
              </span>
            </div>
          ),
      )}
    </div>
  );
}

function transitionRoles(workflow: BoardData["workflow"]): string[] {
  return [...new Set(workflow.transitions.flatMap((t) => t.by))].sort();
}

/** Toolbar menu narrowing the graph's edges to the transitions some roles may make. */
export function EdgeRolesFilter({ data, roles, onChange }: { data: BoardData; roles: string[]; onChange: (roles: string[]) => void }) {
  const all = useMemo(() => transitionRoles(data.workflow), [data.workflow]);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant={roles.length ? "secondary" : "ghost"} className={cn(!roles.length && "text-muted-foreground")} />}>
        <WaypointsIcon /> {roles.length ? `Transitions by ${roles.join(", ")}` : "Transitions"}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Show transitions made by</DropdownMenuLabel>
          {all.map((r) => (
            <DropdownMenuCheckboxItem key={r} checked={roles.includes(r)} onCheckedChange={(v) => onChange(v ? [...roles, r] : roles.filter((x) => x !== r))}>
              {r}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        {roles.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onChange([])}>All roles</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function WorkflowFlow({
  data,
  cards,
  roles,
  onPickStatus,
  onOpenSlot,
  selected,
}: {
  data: BoardData;
  cards: BoardCard[];
  /** Draw only transitions these roles may make; empty = all. */
  roles: string[];
  onPickStatus: (status: string) => void;
  onOpenSlot: (label: string) => void;
  selected?: string;
}) {
  const now = useNow();
  const fit = useAutoFit<HTMLDivElement>();
  const shapes = useStatusShapes(data);
  const { workflow } = data;

  const shown = (by: string[]) => !roles.length || by.some((r) => roles.includes(r));
  /** Transitions from or to every status ("*" in the config) would draw an edge to every node; they become node text. */
  const all = workflow.statuses.length;
  const wild = useMemo(() => {
    const anyIn = new Map<string, Set<string>>();
    const anyOut = new Map<string, Set<string>>();
    const anyAny = new Set<string>();
    const add = (m: Map<string, Set<string>>, k: string, by: string[]) => {
      const s = m.get(k) ?? new Set<string>();
      for (const r of by) if (shown([r])) s.add(r);
      m.set(k, s);
    };
    for (const t of workflow.transitions) {
      const fromAll = t.from.length === all;
      const toAll = t.to.length === all;
      if (fromAll && toAll) {
        for (const r of t.by) if (shown([r])) anyAny.add(r);
      } else if (fromAll) {
        for (const to of t.to) add(anyIn, to, t.by);
      } else if (toAll) {
        for (const from of t.from) add(anyOut, from, t.by);
      }
    }
    return { anyIn, anyOut, anyAny: [...anyAny] };
  }, [workflow, all, roles]); // eslint-disable-line react-hooks/exhaustive-deps
  /** One edge per (from, to) pair, merging transitions. */
  const pairs = useMemo(() => {
    const m = new Map<string, PairEdge>();
    for (const t of workflow.transitions) {
      if (t.from.length === all || t.to.length === all) continue;
      for (const from of t.from) {
        for (const to of t.to) {
          if (from === to) continue;
          const id = `${from}\u0000${to}`;
          const e = m.get(id) ?? {
            id,
            source: from,
            target: to,
            type: "pair" as const,
            markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
            data: { by: [], when: [] },
          };
          for (const r of t.by) if (!e.data!.by.includes(r)) e.data!.by.push(r);
          if (t.when && !e.data!.when.includes(t.when)) e.data!.when.push(t.when);
          m.set(id, e);
        }
      }
    }
    return [...m.values()];
  }, [workflow, all]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of cards) m.set(c.status, (m.get(c.status) ?? 0) + 1);
    return m;
  }, [cards]);
  /** Status → next role → count. */
  const waiting = useMemo(() => {
    const m = new Map<string, Map<string, number>>();
    for (const c of cards) {
      if (!c.next) continue;
      const by = m.get(c.status) ?? new Map<string, number>();
      by.set(c.next, (by.get(c.next) ?? 0) + 1);
      m.set(c.status, by);
    }
    return m;
  }, [cards]);
  /** Status → live slots whose focus card (among the shown cards) has it. */
  const agents = useMemo(() => {
    const status = new Map(cards.map((c) => [c.id, c.status]));
    const live = new Set(data.who.sessions.map((s) => s.label));
    const m = new Map<string, CrewSlot[]>();
    for (const slot of data.crew) {
      const s = slot.focus && live.has(slot.label) ? status.get(slot.focus) : undefined;
      if (s) m.set(s, [...(m.get(s) ?? []), slot]);
    }
    return m;
  }, [cards, data.crew, data.who]);
  const placedSlots = useMemo(() => new Map([...agents].flatMap(([status, slots]) => slots.map((s) => [s.label, status] as const))), [agents]);
  /** Edge id → cards that took it within MOVE_MS, newest first. */
  const moved = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const e of data.moves) {
      if (e.op !== "move" || !e.from || !e.to || now - Date.parse(e.at) > MOVE_MS) continue;
      const id = `${e.from}\u0000${e.to}`;
      const list = m.get(id) ?? [];
      if (!list.includes(e.id)) list.push(e.id);
      m.set(id, list);
    }
    return m;
  }, [data.moves, now]);

  // Layout from the full edge set so nodes and routes stay put while the role filter changes. Statuses without a
  // pair edge (parked, closed: reached only through any-status moves) would stack in dagre's first rank; they go on
  // a shelf under the graph instead, so the graph stays wide and readable.
  const placed = useMemo(() => {
    const linked = new Set(pairs.flatMap((e) => [e.source, e.target]));
    const node = (s: (typeof workflow.statuses)[number]): StatusNode => ({
      id: s.id,
      type: "status",
      position: { x: 0, y: 0 },
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      data: { id: s.id, count: 0, description: s.description, anyIn: [], anyOut: [], agents: [], waiting: [] },
    });
    const out = layout<StatusNode, PairEdge>(workflow.statuses.filter((s) => linked.has(s.id)).map(node), pairs, "LR", labelSize);
    const bottom = Math.max(0, ...out.nodes.map((n) => n.position.y + NODE_HEIGHT));
    const left = Math.min(0, ...out.nodes.map((n) => n.position.x));
    const shelf = workflow.statuses
      .filter((s) => !linked.has(s.id))
      .map((s, i) => ({ ...node(s), position: { x: left + i * (NODE_WIDTH + 24), y: bottom + 48 } }));
    return { nodes: [...out.nodes, ...shelf], routes: out.routes };
  }, [workflow, pairs]);
  const nodes = useMemo(
    () =>
      placed.nodes.map((n) => ({
        ...n,
        data: {
          ...n.data,
          count: counts.get(n.id) ?? 0,
          anyIn: [...(wild.anyIn.get(n.id) ?? [])],
          anyOut: [...(wild.anyOut.get(n.id) ?? [])],
          shape: shapes.get(n.id),
          agents: agents.get(n.id) ?? [],
          waiting: [...(waiting.get(n.id) ?? [])].sort((a, b) => b[1] - a[1]),
        },
      })),
    [placed, counts, wild, shapes, agents, waiting],
  );
  const edges = useMemo(
    () =>
      pairs
        .filter((e) => shown(e.data!.by))
        .map((e) => {
          const cardsMoved = moved.get(e.id);
          return { ...e, animated: !!cardsMoved, data: { ...e.data!, moved: cardsMoved, route: placed.routes.get(routeKey(e.source, e.target)) } };
        }),
    [pairs, roles, placed, moved], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const crew = useMemo(() => ({ data, selected, onOpenSlot }), [data, selected, onOpenSlot]);

  return (
    <CrewContext.Provider value={crew}>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
          <div className="w-56 shrink-0 overflow-auto border-r p-2">
            <Lobby data={data} placed={placedSlots} selected={selected} onOpenSlot={onOpenSlot} />
          </div>
          <div ref={fit.ref} className="min-w-0 flex-1">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          className="!bg-background"
          nodesDraggable={false}
          nodesConnectable={false}
          onNodeClick={(_e, n) => onPickStatus(n.id)}
          {...fit.props}
          minZoom={0.2}
          proOptions={{ hideAttribution: true }}
        >
          <Background />
          <Controls showInteractive={false} />
          {wild.anyAny.length > 0 && (
            <Panel position="top-right" className="text-xs text-muted-foreground">
              any → any: {wild.anyAny.join(", ")}
            </Panel>
          )}
        </ReactFlow>
          </div>
        </div>
      </div>
    </CrewContext.Provider>
  );
}
