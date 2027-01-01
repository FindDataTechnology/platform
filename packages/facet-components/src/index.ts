/**
 * @finddatatechnology/facet-components v1.1.1
 *
 * Paradigm components for work surfaces. Six components, six state primitives
 * and three data hooks, all zero-dependency and themed only through `--fc-*`
 * CSS variables. Import the whole library here, or take a subpath
 * (`/data-table`, `/data-hooks`, …) to keep a bundle to one component.
 */

export const VERSION = "1.1.1";

/* States: the four universal surfaces plus row/bulk actions. */
export {
  ActionMenu,
  BulkActionBar,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
  formatSelectedCount,
  nextMenuIndex,
  resolveConfirmConfig,
  visibleActions,
} from "./ui-states/index";
export type {
  ActionMenuProps,
  BulkActionBarProps,
  ConfirmDialogProps,
  EmptyStateProps,
  ErrorStateProps,
  LoadingStateProps,
  LoadingType,
} from "./ui-states/index";

/* Hooks + URL codec. */
export {
  HttpError,
  createCache,
  createResourceCache,
  normalizeTablePayload,
  useDebounced,
  useFilterSync,
  useResource,
  useServerTable,
} from "./data-hooks/index";
export type {
  FilterKind,
  FilterSpec,
  FilterValues,
  SortDirection,
  TableParams,
  TablePayload,
  UseFilterSyncOptions,
  UseFilterSyncResult,
  UseResourceOptions,
  UseResourceResult,
  UseServerTableOptions,
  UseServerTableResult,
} from "./data-hooks/index";

/* Paradigm components. */
export { DataTable } from "./data-table/index";
export type {
  DataTableColumn,
  DataTableLabels,
  DataTablePagination,
  DataTableProps,
  DataTableSorting,
} from "./data-table/index";

export { FilterBar } from "./filter-bar/index";
export type { FilterBarLabels, FilterBarProps, FilterDef, FilterOption, FilterPreset, FilterType } from "./filter-bar/index";

export { FormDialog } from "./form-dialog/index";
export type { FieldDef, FieldType, FormDialogHandle, FormDialogProps, FormErrors, FormValues, SchemaLike } from "./form-dialog/index";

export { MasterDetail } from "./master-detail/index";
export type { MasterDetailListConfig, MasterDetailProps, MasterDetailShortcut } from "./master-detail/index";

export { DashboardGrid, KPIRow } from "./dashboard-grid/index";
export type {
  DashboardGridProps,
  DashboardWidget,
  DashboardWidgetContext,
  KPIMetric,
  KPIRowProps,
  KPITrend,
  PeriodRange,
  PeriodToken,
} from "./dashboard-grid/index";

/* Shared contract types. */
export type {
  ActionItem,
  ActionVariant,
  CommonLabels,
  ConfirmConfig,
  ControlSize,
  DialogSize,
  EmptyStateConfig,
  ErrorStateConfig,
} from "./internal/types";

/* Surfaces: one renderer for workbench / dashboard / entry / detail. */
export { Surface } from "./surface/surface";
export type { SurfaceAction, SurfaceProps, SurfaceSpec, SurfaceWidgetState } from "./surface/surface";
export {
  SURFACE_KINDS,
  WIDGET_KINDS,
  SurfaceSpecError,
  normalizeSurfaceSpec,
  specDigest,
  surfaceAbilities,
  surfaceWidgets,
  validateSurfaceSpec,
} from "./surface/spec.mjs";

/* Adapters (opt-in). */
export { createTanStackAdapter, resourceQueryOptions, tableQueryKey, tableQueryOptions } from "./adapters/tanstack-query";
export type { QueryLike, QueryOptionsLike, TanStackAdapter, TanStackBindings } from "./adapters/tanstack-query";

/* Workbench runtime: workbench-spec/1 + provider registry (timeline / status-grid / log-viewer / graph / action-form / iframe). */
export { Workbench } from "./workbench/index";
export type {
  WorkbenchAction,
  WorkbenchProvenanceEntry,
  WorkbenchProps,
  WorkbenchSpec,
  WorkbenchUnsupportedInfo,
  WorkbenchWidgetSpec,
  WorkbenchWidgetState,
} from "./workbench/index";
export {
  WORKBENCH_GATES,
  WORKBENCH_PROVIDER_WIDGET_TYPES,
  WORKBENCH_SPEC_SCHEMA,
  WORKBENCH_SURFACES,
  WORKBENCH_WIDGET_TYPES,
  WorkbenchSpecError,
  declaredSourceUrls,
  normalizeWorkbenchSpec,
  validateWorkbenchSpec,
  widgetBindingState,
  workbenchAbilities,
  workbenchGroups,
  workbenchSpecDigest,
  workbenchWidgets,
} from "./workbench/spec.mjs";
export { PROVIDER_TYPES as WORKBENCH_PROVIDER_TYPES, hasProvider, providerTypes, providerView, stateGate } from "./workbench/providers.mjs";
export { createProviderRegistry, getProvider, hasProvider as hasRegisteredProvider, listProviders, registerProvider, unregisterProvider } from "./spec/registry";
export type { ProviderContext, ProviderFn, ProviderView } from "./spec/registry";

export { loadWorkbenchData, wiredWidgetsForData } from "./workbench/data-client";
export type { WorkbenchProvenance, LoadWorkbenchDataOptions, LoadWorkbenchDataResult, WorkbenchWidgetStateLike } from "./workbench/data-client";
