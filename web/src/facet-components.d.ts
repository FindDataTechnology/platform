// Type shim while @finddatatechnology/facet-components resolves from SOURCE
// (the vite alias in vite.config.ts) ahead of its bootstrap npm publish. The
// package's real .d.ts files ship in dist once published; delete this file and
// the vite alias together with the dependency flip to ^1.0.0.
//
// This file is the ONLY type surface tsc sees for the package (there is no
// node_modules copy — the dependencies entry would shadow this shim with an
// untyped JS module and silently degrade every prop to any).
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

  export function DataTable<Row = unknown>(props: {
    data?: Row[];
    columns?: DataTableColumn<Row>[];
    testId?: string;
    rowKey?: (row: Row) => string;
    selectedIds?: string[];
    onSelectionChange?: (ids: string[]) => void;
    onRowClick?: (row: Row) => void;
    emptyState?: { title?: string; description?: string; [k: string]: unknown };
    rowActions?: Array<{ label: string; onClick?: (row: Row) => void; [k: string]: unknown }>;
    pagination?: { page: number; pageSize: number; total: number; onPageChange?: (p: number) => void };
    [k: string]: unknown;
  }): React.ReactElement | null;

  export function FilterBar(props: {
    defs?: FilterDef[];
    value?: FilterValues;
    onChange?: (values: FilterValues) => void;
    storageKey?: string;
    testId?: string;
    [k: string]: unknown;
  }): React.ReactElement | null;

  export function MasterDetail<Row = unknown>(props: {
    listConfig?: { columns?: DataTableColumn<Row>[]; data?: Row[]; renderItem?: (row: Row) => React.ReactNode; [k: string]: unknown };
    items?: Row[];
    rowKey?: (row: Row) => string;
    detailMode?: "side" | "overlay" | "inline";
    detailTitle?: (row: Row | null) => React.ReactNode;
    detailContent?: (row: Row | null) => React.ReactNode;
    formFields?: Array<{ key: string; label?: string; type?: string; required?: boolean; [k: string]: unknown }>;
    onCreate?: (values: Record<string, unknown>) => Row | void;
    onUpdate?: (id: string, values: Record<string, unknown>) => Row | void;
    onDelete?: (id: string) => void;
    syncUrl?: boolean;
    testId?: string;
    [k: string]: unknown;
  }): React.ReactElement | null;

  export function BulkActionBar<Row = unknown>(props: {
    count?: number;
    onClear?: () => void;
    actions?: Array<{ label: string; onClick?: (rows: Row[]) => void } & Record<string, unknown>>;
    [k: string]: unknown;
  }): React.ReactElement | null;

  export function ActionMenu<Row = unknown>(props: {
    label?: string;
    items?: Array<{ label: string; onSelect?: (row: Row) => void } & Record<string, unknown>>;
    row?: Row;
    [k: string]: unknown;
  }): React.ReactElement | null;

  export function FormDialog(props: Record<string, unknown>): React.ReactElement | null;
  export function DashboardGrid(props: Record<string, unknown>): React.ReactElement | null;
  export function KPIRow(props: Record<string, unknown>): React.ReactElement | null;
  export function ConfirmDialog(props: Record<string, unknown>): React.ReactElement | null;
  export function EmptyState(props: Record<string, unknown>): React.ReactElement | null;
  export function ErrorState(props: Record<string, unknown>): React.ReactElement | null;
  export function LoadingState(props: Record<string, unknown>): React.ReactElement | null;
}
declare module "@finddatatechnology/facet-components/styles.css";
