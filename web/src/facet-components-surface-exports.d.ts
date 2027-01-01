// Surface runtime exports added to @finddatatechnology/facet-components after
// the published 1.1.0 type bundle. The host compiles the package source through
// Vite; this declares the two new root exports for `tsc --noEmit` until the
// package is republished.
import type { ReactElement } from "react";
import "@finddatatechnology/facet-components";

declare module "@finddatatechnology/facet-components" {
  export interface WorkbenchActionLike {
    id: string;
    ability: string;
    op: string;
    widgetId?: string;
    [key: string]: unknown;
  }
  export interface WorkbenchPropsLike {
    spec: Record<string, unknown>;
    abilities?: readonly string[];
    data?: Record<string, unknown>;
    states?: Record<string, unknown>;
    provenance?: Record<string, unknown>;
    onAction?: (action: WorkbenchActionLike) => void;
  }
  export interface LoadWorkbenchDataResultLike {
    data: Record<string, unknown>;
    states: Record<string, unknown>;
    provenance: Record<string, unknown>;
  }
  export function Workbench(props: WorkbenchPropsLike): ReactElement | null;
  export function loadWorkbenchData(spec: unknown, options?: unknown): Promise<LoadWorkbenchDataResultLike>;
}
