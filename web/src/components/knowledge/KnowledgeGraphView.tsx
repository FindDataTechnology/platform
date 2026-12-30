// Lazy knowledge link graph (openspec: knowledge-onboarding-upkeep 4.2).
// @xyflow/react rides this chunk only; the workspace falls back to the list
// when the graph cannot render or the bundle is too large.

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Background, Controls, ReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { KnowledgeGraph } from "@platform/core";

const EDGE_BOUND = 400;

export default function KnowledgeGraphView({
  graph,
  onOpen,
}: {
  graph: KnowledgeGraph;
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { nodes, edges } = useMemo(() => {
    const items = graph.nodes.slice(0, 200);
    const positions = new Map<string, { x: number; y: number }>();
    items.forEach((n, i) => {
      const angle = (2 * Math.PI * i) / Math.max(1, items.length);
      positions.set(n.id, { x: 260 * Math.cos(angle), y: 260 * Math.sin(angle) });
    });
    return {
      nodes: items.map((n) => ({
        id: n.id,
        data: { label: `${n.title || n.id}\n${n.type || ""}` },
        position: positions.get(n.id)!,
        style: {
          border: n.status === "deprecated"
            ? "1px dashed var(--color-muted-foreground)"
            : "1px solid var(--color-border)",
          borderRadius: 8,
          padding: 6,
          fontSize: 11,
          width: 150,
        },
      })),
      edges: graph.edges
        .filter((e) => positions.has(e.from) && positions.has(e.to))
        .slice(0, EDGE_BOUND)
        .map((e, i) => ({ id: `e${i}`, source: e.from, target: e.to, animated: false })),
    };
  }, [graph]);

  if (graph.nodes.length > 200) {
    return (
      <div className="rounded border border-border p-4 text-xs text-muted-foreground">
        {t("knowledge.graphTooLarge", { count: graph.nodes.length })}
      </div>
    );
  }

  return (
    <div className="h-[420px] rounded border border-border">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        fitView
        onNodeClick={(_e, node) => onOpen(node.id)}
        nodesDraggable
        nodesConnectable={false}
        elementsSelectable
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
