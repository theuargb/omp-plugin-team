// React Flow node positions and edge routes from dagre (shared by the workflow graph and the env canvas).
import dagre from "@dagrejs/dagre";
import { type Edge, type Node, Position } from "@xyflow/react";

export const NODE_W = 180;
export const NODE_H = 56;

export interface Point {
  x: number;
  y: number;
}

/** Where dagre runs an edge between the nodes: its bends, its label's centre, and whether it points backwards. */
export interface Route {
  points: Point[];
  label?: Point;
  back: boolean;
}

export const routeKey = (source: string, target: string) => `${source}\u0000${target}`;

export function layout<N extends Node, E extends Edge>(
  nodes: N[],
  edges: E[],
  dir: "LR" | "TB",
  /** Room to keep for an edge's label; dagre places labels clear of nodes and other edges. */
  labelSize?: (e: E) => { width: number; height: number } | undefined,
): { nodes: N[]; routes: Map<string, Route> } {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: dir, nodesep: 40, ranksep: 64, edgesep: 24 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.id, { width: n.width ?? NODE_W, height: n.height ?? NODE_H });
  for (const e of edges) if (e.source !== e.target) g.setEdge(e.source, e.target, { ...labelSize?.(e), labelpos: "c" });
  dagre.layout(g);
  // Built-in node types place their handles from these; custom nodes place their own.
  const [sourcePosition, targetPosition] = dir === "LR" ? [Position.Right, Position.Left] : [Position.Bottom, Position.Top];
  const routes = new Map<string, Route>();
  for (const { v, w } of g.edges()) {
    const e = g.edge(v, w);
    const a = g.node(v);
    const b = g.node(w);
    routes.set(routeKey(v, w), {
      points: e.points ?? [],
      label: e.width ? { x: e.x!, y: e.y! } : undefined,
      back: dir === "LR" ? b.x < a.x : b.y < a.y,
    });
  }
  return {
    nodes: nodes.map((n) => {
      const p = g.node(n.id);
      return { ...n, sourcePosition, targetPosition, position: { x: p.x - (n.width ?? NODE_W) / 2, y: p.y - (n.height ?? NODE_H) / 2 } };
    }),
    routes,
  };
}

/** A smooth path through route points: straight runs joined by rounded corners at each bend. */
export function smoothPath(points: Point[]): string {
  if (points.length < 2) return "";
  const [first, ...rest] = points;
  let d = `M${first!.x},${first!.y}`;
  for (let i = 0; i < rest.length - 1; i++) {
    const p = rest[i]!;
    const q = rest[i + 1]!;
    d += ` Q${p.x},${p.y} ${(p.x + q.x) / 2},${(p.y + q.y) / 2}`;
  }
  const last = rest.at(-1)!;
  return `${d} L${last.x},${last.y}`;
}
