// Board client: the workflow as a graph — a node per status (with its shown card count), an edge per (from, to) pair
// labelled with the roles allowed to make the move. Clicking a node filters the list to that status.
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
  Position,
  ReactFlow,
} from "@xyflow/react";
import { useMemo, useState } from "react";
import type { BoardCard, BoardData } from "@/api.ts";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { layout, NODE_H, NODE_W, type Route, routeKey, smoothPath } from "@/flow/layout.ts";
import { cn } from "@/lib/utils";
import { useAutoFit } from "@/flow/useAutoFit.ts";
import { type StatusShape, StatusIcon, useStatusShapes } from "./icons.tsx";

interface StatusData extends Record<string, unknown> {
  id: string;
  count: number;
  description?: string;
  /** Roles that may move a card here from any status / from here to any status (drawn as text, not N edges). */
  anyIn: string[];
  anyOut: string[];
  shape?: StatusShape;
}
interface PairData extends Record<string, unknown> {
  by: string[];
  when: string[];
  /** dagre's route; edges pointing back (rework: changes → in-progress) are dashed. */
  route?: Route;
}
type StatusNode = Node<StatusData, "status">;
type PairEdge = Edge<PairData, "pair">;

function StatusNodeView({ data }: NodeProps<StatusNode>) {
  const body = (
    <div className="flex h-full cursor-pointer flex-col justify-center gap-0.5 rounded-lg border bg-card px-3 text-[13px] hover:border-primary">
      <span className="flex items-center gap-1.5 truncate font-medium">
        <StatusIcon shape={data.shape} />
        {data.id}
      </span>
      <span className="text-xs tabular-nums text-muted-foreground">
        {data.count} {data.count === 1 ? "card" : "cards"}
      </span>
      {data.anyIn.length > 0 && <span className="truncate text-[11px] text-muted-foreground">any → here: {data.anyIn.join(", ")}</span>}
      {data.anyOut.length > 0 && <span className="truncate text-[11px] text-muted-foreground">here → any: {data.anyOut.join(", ")}</span>}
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

function PairEdgeView({ id, sourceX, sourceY, targetX, targetY, markerEnd, data }: EdgeProps<PairEdge>) {
  const route = data?.route;
  const points = route?.points.length ? route.points : [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }];
  const path = smoothPath(points);
  const mid = route?.label ?? points[Math.floor(points.length / 2)]!;
  const label = (
    <span
      className={cn(
        "nodrag nopan pointer-events-auto rounded border bg-background px-1 text-[11px] leading-4 text-muted-foreground",
        route?.back && "border-dashed",
      )}
    >
      {data?.by.join(", ")}
    </span>
  );
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        className={cn("!stroke-muted-foreground/45", route?.back && "[stroke-dasharray:4_4]")}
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

export function WorkflowFlow({ data, cards, onPickStatus }: { data: BoardData; cards: BoardCard[]; onPickStatus: (status: string) => void }) {
  const [roles, setRoles] = useState<string[]>([]);
  const fit = useAutoFit<HTMLDivElement>();
  const shapes = useStatusShapes(data);
  const { workflow } = data;

  const allRoles = useMemo(() => [...new Set(workflow.transitions.flatMap((t) => t.by))].sort(), [workflow]);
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

  // Layout from the full edge set so nodes and routes stay put while the role filter changes.
  const placed = useMemo(
    () =>
      layout<StatusNode, PairEdge>(
        workflow.statuses.map((s) => ({
          id: s.id,
          type: "status" as const,
          position: { x: 0, y: 0 },
          width: NODE_W,
          height: NODE_H + 20,
          data: { id: s.id, count: 0, description: s.description, anyIn: [], anyOut: [] },
        })),
        pairs,
        "LR",
        labelSize,
      ),
    [workflow, pairs],
  );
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
        },
      })),
    [placed, counts, wild, shapes],
  );
  const edges = useMemo(
    () =>
      pairs
        .filter((e) => shown(e.data!.by))
        .map((e) => ({ ...e, data: { ...e.data!, route: placed.routes.get(routeKey(e.source, e.target)) } })),
    [pairs, roles, placed], // eslint-disable-line react-hooks/exhaustive-deps
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
        <span>roles</span>
        <ToggleGroup multiple size="sm" variant="outline" spacing={0} value={roles} onValueChange={(v) => setRoles(v as string[])}>
          {allRoles.map((r) => (
            <ToggleGroupItem key={r} value={r} className="px-2 text-xs">
              {r}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {roles.length > 0 && <span>transitions by the selected roles · none selected shows all</span>}
        {wild.anyAny.length > 0 && <span className="ml-auto">any → any: {wild.anyAny.join(", ")}</span>}
      </div>
      <div ref={fit.ref} className="min-h-[360px] flex-1">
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
        </ReactFlow>
      </div>
    </div>
  );
}
