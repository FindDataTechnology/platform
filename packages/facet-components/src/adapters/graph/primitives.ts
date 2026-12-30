/**
 * React Flow primitives for hosts that need custom nodes/edges (FleetCanvas).
 * Import ONLY from a lazily-loaded chunk: this module statically pulls
 * `@xyflow/react`, so putting it on an entry path would defeat the graph
 * adapter's lazy split. Every host still reaches React Flow through the FD
 * component package rather than importing the upstream library directly.
 */
import "@xyflow/react/dist/style.css";

export {
  Background,
  BaseEdge,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  applyNodeChanges,
  getBezierPath,
} from "@xyflow/react";
export type { Edge, EdgeProps, Node, NodeChange, NodeProps } from "@xyflow/react";
