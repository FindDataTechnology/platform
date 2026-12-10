// Type shim while @finddatatechnology/facet-components resolves from SOURCE
// (the vite alias in vite.config.ts) ahead of its bootstrap npm publish. The
// package's real .d.ts files ship in dist once published; delete this file and
// the vite alias together with the dependency flip to ^1.0.0.
declare module "@finddatatechnology/facet-components" {
  import type * as React from "react";
  export const VERSION: string;
  export type DataTableColumn<T = Record<string, unknown>> = { key: string; title?: string; render?: (row: T) => React.ReactNode } & Record<string, unknown>;
  export type FilterDef = Record<string, unknown>;
  export type FilterValues = Record<string, unknown>;
  export const ActionMenu: React.ComponentType<Record<string, unknown>>;
  export const BulkActionBar: React.ComponentType<Record<string, unknown>>;
  export const ConfirmDialog: React.ComponentType<Record<string, unknown>>;
  export const DashboardGrid: React.ComponentType<Record<string, unknown>>;
  export const DataTable: React.ComponentType<Record<string, unknown>>;
  export const EmptyState: React.ComponentType<Record<string, unknown>>;
  export const ErrorState: React.ComponentType<Record<string, unknown>>;
  export const FilterBar: React.ComponentType<Record<string, unknown>>;
  export const FormDialog: React.ComponentType<Record<string, unknown>>;
  export const KPIRow: React.ComponentType<Record<string, unknown>>;
  export const LoadingState: React.ComponentType<Record<string, unknown>>;
  export const MasterDetail: React.ComponentType<Record<string, unknown>>;
}
declare module "@finddatatechnology/facet-components/styles.css";
