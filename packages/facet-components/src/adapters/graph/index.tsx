/**
 * FACET graph adapter — the only approved path to a node/edge canvas.
 *
 *   import { GraphCanvas } from "@finddatatechnology/facet-components/adapters/graph";
 *
 * `@xyflow/react` is an optional peer (~62.8KB gzip): importing this subpath is
 * fine from a lazy route chunk (the library loads on mount via dynamic import),
 * never from the entry chunk. Appearance comes from the one direction that can
 * follow a theme switch: `--fc-*` tokens → `resolveTokens` → `xyflowTheme` →
 * React Flow's own `--xy-*` CSS variables. No colour literal lives here.
 */

import "@xyflow/react/dist/style.css";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { EmptyState, ErrorState, LoadingState } from "../../ui-states/index";
import { xyflowTheme } from "../../theme-bridge/index.mjs";
import { useFacetTokens } from "../echarts/tokens";

type GraphRuntime = typeof import("@xyflow/react");

/** Minimal structural node/edge shapes: hosts keep their own richer fields. */
export interface GraphCanvasNode {
  id: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
  style?: CSSProperties;
  [key: string]: unknown;
}

export interface GraphCanvasEdge {
  id: string;
  source: string;
  target: string;
  [key: string]: unknown;
}

export interface GraphCanvasProps {
  nodes: GraphCanvasNode[];
  edges: GraphCanvasEdge[];
  height?: number | string;
  fitView?: boolean;
  nodesDraggable?: boolean;
  nodesConnectable?: boolean;
  elementsSelectable?: boolean;
  showBackground?: boolean;
  showControls?: boolean;
  onNodeClick?: (node: { id: string }) => void;
  loading?: boolean;
  error?: string | null;
  empty?: string | null;
  className?: string;
  style?: CSSProperties;
  testId?: string;
  ariaLabel?: string;
}

function errorMessage(cause: unknown): string {
  if (cause && typeof cause === "object" && "message" in cause) {
    return String((cause as { message?: unknown }).message ?? cause);
  }
  return String(cause);
}

export function GraphCanvas({
  nodes,
  edges,
  height = 360,
  fitView = false,
  nodesDraggable = true,
  nodesConnectable = false,
  elementsSelectable = true,
  showBackground = true,
  showControls = true,
  onNodeClick,
  loading = false,
  error = null,
  empty = null,
  className,
  style,
  testId = "facet-graph",
  ariaLabel,
}: GraphCanvasProps) {
  const [runtime, setRuntime] = useState<GraphRuntime | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const tokens = useFacetTokens();
  const themeKey = JSON.stringify(tokens);
  const onNodeClickRef = useRef(onNodeClick);
  onNodeClickRef.current = onNodeClick;

  useEffect(() => {
    if (runtime || runtimeError) return undefined;
    let alive = true;
    void import("@xyflow/react")
      .then((mod) => {
        if (alive) setRuntime(() => mod);
      })
      .catch((cause) => {
        if (alive) setRuntimeError(`GRAPH_RUNTIME_UNAVAILABLE: ${errorMessage(cause)}`);
      });
    return () => {
      alive = false;
    };
  }, [runtime, runtimeError]);

  const theme = useMemo(() => {
    const parsed = JSON.parse(themeKey) as Record<string, string>;
    if (!parsed["color-surface"]) return null;
    try {
      return xyflowTheme(parsed) as {
        background: string;
        node: { background: string; border: string; color: string };
        edge: { stroke: string; label: string };
        selection: { outline: string };
      };
    } catch {
      return null;
    }
  }, [themeKey]);

  const frame: CSSProperties = {
    height: typeof height === "number" ? `${height}px` : height,
    width: "100%",
    position: "relative",
    ...style,
  };

  const themeVars: CSSProperties = theme
    ? ({
        "--xy-background-color": theme.background,
        "--xy-background-pattern-color": theme.edge.stroke,
        "--xy-node-background-color": theme.node.background,
        "--xy-node-border": `1px solid ${theme.node.border}`,
        "--xy-node-color": theme.node.color,
        "--xy-edge-stroke": theme.edge.stroke,
        "--xy-edge-stroke-selected": theme.selection.outline,
        "--xy-edge-label-color": theme.edge.label,
        "--xy-selection-border": `1px dashed ${theme.selection.outline}`,
        "--xy-controls-button-background-color": theme.node.background,
        "--xy-controls-button-color": theme.node.color,
        "--xy-controls-button-border-color": theme.node.border,
        "--xy-handle-background-color": theme.node.background,
        "--xy-handle-border-color": theme.node.border,
      } as CSSProperties)
    : {};

  if (error) {
    return (
      <div style={frame} className={className} data-testid={testId}>
        <ErrorState message={error} />
      </div>
    );
  }
  if (loading || (!runtime && !runtimeError)) {
    return (
      <div style={frame} className={className} data-testid={testId}>
        <LoadingState type="chart" minHeight={height} />
      </div>
    );
  }
  if (runtimeError) {
    return (
      <div style={frame} className={className} data-testid={testId}>
        <ErrorState message={runtimeError} code="GRAPH_RUNTIME_UNAVAILABLE" />
      </div>
    );
  }
  if (empty || nodes.length === 0) {
    return (
      <div style={frame} className={className} data-testid={testId}>
        <EmptyState description={empty ?? undefined} />
      </div>
    );
  }

  const { ReactFlow, Background, Controls } = runtime!;
  return (
    <div
      style={{ ...frame, ...themeVars }}
      className={className}
      data-testid={testId}
      role="img"
      aria-label={ariaLabel ?? "graph"}
      data-graph-theme={theme ? "facet" : "default"}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        fitView={fitView}
        nodesDraggable={nodesDraggable}
        nodesConnectable={nodesConnectable}
        elementsSelectable={elementsSelectable}
        onNodeClick={
          onNodeClickRef.current
            ? (_event: unknown, node: { id: string }) => onNodeClickRef.current?.({ id: node.id })
            : undefined
        }
      >
        {showBackground ? <Background /> : null}
        {showControls ? <Controls showInteractive={false} /> : null}
      </ReactFlow>
    </div>
  );
}
