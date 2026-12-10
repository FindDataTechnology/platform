// Type shim while @finddatatechnology/facet-components resolves from SOURCE
// (the vite alias in vite.config.ts) ahead of its bootstrap npm publish. The
// package's real .d.ts files ship in dist once published; delete this file and
// the vite alias together with the dependency flip to ^1.0.0.
declare module "@finddatatechnology/facet-components" {
  import type * as React from "react";
  export const VERSION: string;
  export type DataTableColumn<T = Record<string, unknown>> = {
    key: string;
    header?: string;
    title?: string;
    sortable?: boolean;
    mono?: boolean;
    align?: "left" | "center" | "right";
    render?: (row: T) => React.ReactNode;
    [k: string]: unknown;
  };
  export type FilterDef = Record<string, unknown>;
  export type FilterValues = Record<string, unknown>;
  export function ActionMenu<Row = unknown>(props: {
    label?: string;
    items?: Array<{ label: string; onSelect?: (row: Row) => void } & Record<string, unknown>>;
    row?: Row;
    [k: string]: unknown;
  }): React.ReactElement | null;
  export function BulkActionBar<Row = unknown>(props: {
    count?: number;
    onClear?: () => void;
    actions?: Array<{ label: string; onClick?: (rows: Row[]) => void } & Record<string, unknown>>;
    [k: string]: unknown;
  }): React.ReactElement | null;
  export const ConfirmDialog: React.ComponentType<Record<string, unknown>>;
  export const DashboardGrid: React.ComponentType<Record<string, unknown>>;
  // Generic passthrough: the real component is DataTable<Row>; the shim must
  // accept the type argument the consumer writes.
  export function DataTable<Row = unknown>(props: Record<string, unknown> & { data?: Row[]; columns?: DataTableColumn<Row>[]; [k: string]: unknown }): React.ReactElement | null;
  export const EmptyState: React.ComponentType<Record<string, unknown>>;
  export const ErrorState: React.ComponentType<Record<string, unknown>>;
  export const FilterBar: React.ComponentType<Record<string, unknown>>;
  export const FormDialog: React.ComponentType<Record<string, unknown>>;
  export function KPIRow<Row = unknown>(props: Record<string, unknown> & { [k: string]: unknown }): React.ReactElement | null;
  export const LoadingState: React.ComponentType<Record<string, unknown>>;
  export function MasterDetail<Row = unknown>(props: {
    list?: { data?: Row[]; renderItem?: (row: Row) => React.ReactNode; [k: string]: unknown };
    detail?: (row: Row | null) => React.ReactNode;
    rowKey?: (row: Row) => string;
    detailTitle?: (row: Row | null) => React.ReactNode;
    testId?: string;
    [k: string]: unknown;
  }): React.ReactElement | null;
}
declare module "@finddatatechnology/facet-components/styles.css";
