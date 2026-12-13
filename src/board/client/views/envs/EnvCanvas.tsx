// Service dependency canvas for one copy: a node per service, edges dependency → dependent.
import { Background, Controls, type Edge, type Node, ReactFlow } from "@xyflow/react";
import { useAutoFit } from "@/flow/useAutoFit.ts";
import "@xyflow/react/dist/style.css";
import { useMemo } from "react";
import type { EnvView } from "@/api";
import { layout, NODE_H, NODE_W } from "@/flow/layout";
import { StatusDot, phaseDot } from "@/shell/StatusDot";
import { Time } from "@/shell/Time";

export function EnvCanvas({ env: e, onLogs }: { env: EnvView; onLogs: (service: string) => void }) {
  const { nodes, edges } = useMemo(() => {
    const ns: Node[] = e.services.map((s) => ({
      id: s.name,
      position: { x: 0, y: 0 },
      width: NODE_W,
      height: NODE_H,
      draggable: false,
      data: {
        label: (
          <div className="flex flex-col gap-0.5 text-left text-xs">
            <div className="flex items-center gap-1.5">
              <StatusDot state={phaseDot(s.phase)} label={null} />
              <span className="font-mono font-medium">{s.name}</span>
            </div>
            <div className="text-muted-foreground">
              {s.pid !== undefined && <span className="font-mono">pid {s.pid}</span>}
              {s.pid !== undefined && s.since && " · "}
              {s.since && <Time at={s.since} />}
            </div>
          </div>
        ),
      },
      style: { width: NODE_W, height: NODE_H, padding: 8, borderRadius: 6, background: "var(--card)", color: "var(--card-foreground)", border: "1px solid var(--border)" },
    }));
    const names = new Set(e.services.map((s) => s.name));
    const es: Edge[] = e.services.flatMap((s) =>
      s.dependsOn.filter((d) => names.has(d)).map((d) => ({ id: `${d}->${s.name}`, source: d, target: s.name })),
    );
    return { nodes: layout(ns, es, "LR").nodes, edges: es };
  }, [e.services]);
  const fit = useAutoFit<HTMLDivElement>();
  return (
    <div ref={fit.ref} className="h-80 min-h-64 border-b">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        {...fit.props}
        nodesDraggable={false}
        nodesConnectable={false}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, n) => onLogs(n.id)}
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
