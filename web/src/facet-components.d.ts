// Type shim while @finddatatechnology/facet-components resolves from SOURCE
// (the vite alias in vite.config.ts) ahead of its bootstrap npm publish. The
// package's real .d.ts files ship in dist once published; delete this file and
// the vite alias together with the dependency flip to ^1.0.0.
//
// This file is the ONLY type surface tsc sees for the package (there is no
// node_modules copy — a `file:` dependencies entry would shadow this shim with
// an untyped JS module and silently degrade every prop to `any`; that is why
// 5878594 dropped the entry).
//
// The declarations below mirror packages/facet-components/src v1.0.0. Keep them
// in sync: a prop the kit grows but the shim lacks makes every consumer fail
// `npm --prefix web run typecheck` until the shim catches up.

declare module "@finddatatechnology/facet-components" {
  import type * as React from "react";

  export const VERSION: string;

  /* ── shared contract types (src/internal/types.ts) ─────────────────────── */

  export type ActionVariant = "default" | "destructive";
  export type ControlSize = "sm" | "md" | "lg";
  export type DialogSize = "sm" | "md" | "lg" | "xl" | "full";

  export interface ConfirmConfig {
    title?: React.ReactNode;
    description?: React.ReactNode;
    confirmLabel?: React.ReactNode;
    cancelLabel?: React.ReactNode;
  }

  export interface ActionItem<TRow = unknown> {
    key?: string;
    label: React.ReactNode;
    icon?: React.ReactNode;
    variant?: ActionVariant;
    disabled?: boolean;
    confirm?: boolean | ConfirmConfig;
    onClick: (row: TRow) => void | Promise<void>;
    divider?: boolean;
    hidden?: (row: TRow) => boolean;
    testId?: string;
  }

  interface BulkTarget<TRow = unknown> {
    ids: string[];
    rows: TRow[];
  }

  export interface EmptyStateConfig {
    illustration?: React.ReactNode;
    title?: React.ReactNode;
    description?: React.ReactNode;
    action?: { label: React.ReactNode; onClick: () => void } | null;
    secondaryAction?: { label: React.ReactNode; onClick: () => void } | null;
  }

  export interface ErrorStateConfig {
    message: React.ReactNode;
    code?: string | number;
    retryable?: boolean;
    details?: React.ReactNode;
    onRetry?: () => void;
    onDismiss?: () => void;
  }

  export interface CommonLabels {
    confirm?: string;
    cancel?: string;
    clear?: string;
    close?: string;
    retry?: string;
    loading?: string;
  }

  /* ── data-hooks vocabulary the components speak ────────────────────────── */

  export type SortDirection = "asc" | "desc";
  export type FilterValues = Record<string, unknown>;
  export type FilterKind =
    | "text"
    | "select"
    | "multi-select"
    | "date-range"
    | "number-range"
    | "boolean";
  interface DateRange {
    start: string | null;
    end: string | null;
  }
  interface NumberRange {
    min: number | null;
    max: number | null;
  }

  /* ── DataTable (src/data-table) ────────────────────────────────────────── */

  export interface DataTableColumn<T> {
    key: string;
    header: React.ReactNode;
    accessor?: (row: T) => unknown;
    render?: (
      row: T,
      context: { index: number; column: DataTableColumn<T> },
    ) => React.ReactNode;
    width?: number | string;
    minWidth?: number | string;
    align?: "left" | "center" | "right";
    sortable?: boolean;
    /** Render values with the monospace stack (ids, keys, slugs). */
    mono?: boolean;
    hideBelow?: number;
    testId?: string;
  }

  export interface DataTablePagination {
    page: number;
    pageSize: number;
    total: number;
    onPageChange: (page: number, pageSize: number) => void;
    pageSizeOptions?: number[];
    hideSummary?: boolean;
  }

  export interface DataTableSorting {
    sortKey?: string | null;
    sortDirection?: SortDirection | null;
    onSortChange: (key: string, direction: SortDirection | null) => void;
  }

  export interface DataTableLabels {
    empty?: React.ReactNode;
    loading?: string;
    retry?: string;
    pageSize?: (size: number) => string;
    summary?: (from: number, to: number, total: number) => string;
    selectAll?: string;
    selectRow?: (label: string) => string;
    more?: string;
    previous?: string;
    next?: string;
  }

  export interface DataTableProps<T> {
    columns: readonly DataTableColumn<T>[];
    data: readonly T[];
    rowKey: (row: T) => string;
    loading?: boolean;
    error?: ErrorStateConfig | null;
    emptyState?: EmptyStateConfig;
    pagination?: DataTablePagination;
    sorting?: DataTableSorting;
    rowActions?: readonly ActionItem<T>[];
    bulkActions?: readonly ActionItem<BulkTarget<T>>[];
    selectedIds?: readonly string[];
    onSelectionChange?: (ids: string[], rows: T[]) => void;
    onRowClick?: (row: T) => void;
    activeRowId?: string | null;
    filterBar?: React.ReactNode;
    toolbar?: React.ReactNode;
    caption?: React.ReactNode;
    virtualized?: boolean;
    rowHeight?: number;
    maxHeight?: number | string;
    density?: "compact" | "cozy";
    labels?: DataTableLabels;
    testId?: string;
    className?: string;
    style?: React.CSSProperties;
    fill?: boolean;
  }

  export function DataTable<T>(props: DataTableProps<T>): React.ReactElement | null;

  /* ── FilterBar (src/filter-bar) ────────────────────────────────────────── */

  export type FilterType = FilterKind;

  export interface FilterOption {
    label: React.ReactNode;
    value: string;
    disabled?: boolean;
    count?: number;
    testId?: string;
  }

  type PresetToken =
    | "today"
    | "yesterday"
    | "last-7d"
    | "last-30d"
    | "this-week"
    | "last-week"
    | "this-month"
    | "last-month"
    | "custom";

  export interface FilterPreset {
    label: React.ReactNode;
    value: PresetToken | unknown;
  }

  export interface FilterDef {
    key: string;
    label: React.ReactNode;
    type: FilterType;
    options?: FilterOption[];
    placeholder?: string;
    defaultValue?: unknown;
    advanced?: boolean;
    asyncOptions?: (search: string) => Promise<FilterOption[]>;
    presets?: FilterPreset[];
    debounceMs?: number;
    width?: number | string;
    help?: React.ReactNode;
    trueLabel?: React.ReactNode;
    falseLabel?: React.ReactNode;
    testId?: string;
  }

  export interface FilterBarLabels {
    clearAll?: React.ReactNode;
    advanced?: React.ReactNode;
    collapse?: React.ReactNode;
    all?: React.ReactNode;
    searchOptions?: string;
    loadingOptions?: string;
    emptyOptions?: string;
    presets?: React.ReactNode;
  }

  export interface FilterBarProps {
    filters: readonly FilterDef[];
    value?: FilterValues;
    defaultValue?: FilterValues;
    onChange?: (values: FilterValues) => void;
    urlSync?: boolean;
    syncMode?: "push" | "replace";
    debounceMs?: number;
    storageKey?: string;
    labels?: FilterBarLabels;
    showPills?: boolean;
    showClear?: boolean;
    className?: string;
    style?: React.CSSProperties;
    testId?: string;
  }

  export function FilterBar(props: FilterBarProps): React.ReactElement | null;

  /* ── FormDialog (src/form-dialog) ──────────────────────────────────────── */

  export type FieldType =
    | "text"
    | "textarea"
    | "select"
    | "number"
    | "date"
    | "boolean"
    | "file"
    | "array";

  interface FieldOption {
    label: React.ReactNode;
    value: string;
    disabled?: boolean;
  }

  interface FieldValidation {
    pattern?: string | RegExp;
    min?: number;
    max?: number;
    minLength?: number;
    maxLength?: number;
    message?: string;
  }

  export type FormValues = Record<string, unknown>;
  export type FormErrors = Record<string, string>;

  interface SchemaIssue {
    path?: Array<string | number>;
    message?: string;
  }

  interface SchemaError {
    issues?: SchemaIssue[];
  }

  export interface SchemaLike {
    safeParse: (value: unknown) => {
      success: boolean;
      data?: unknown;
      error?: SchemaError;
    };
  }

  export interface FieldDef {
    key: string;
    label: React.ReactNode;
    type: FieldType;
    placeholder?: string;
    help?: React.ReactNode;
    required?: boolean;
    validation?: FieldValidation;
    options?: FieldOption[];
    visibleWhen?: (values: FormValues) => boolean;
    asyncValidate?: (value: unknown, values: FormValues) => Promise<string | null>;
    /** `type: "array"` — the shape of one repeatable item. */
    fields?: FieldDef[];
    itemLabel?: (index: number) => React.ReactNode;
    addLabel?: React.ReactNode;
    minItems?: number;
    maxItems?: number;
    disabled?: boolean;
    colSpan?: 1 | 2;
    testId?: string;
  }

  export interface FormDialogHandle {
    reset: () => void;
    submit: () => void;
    focus: () => void;
  }

  export interface FormDialogProps {
    open: boolean;
    title: React.ReactNode;
    description?: React.ReactNode;
    fields: readonly FieldDef[];
    initialValues?: FormValues;
    schema?: SchemaLike;
    onSubmit: (values: FormValues) => Promise<unknown> | unknown;
    onSuccess?: (response: unknown) => void;
    onCancel: () => void;
    size?: DialogSize;
    submitLabel?: React.ReactNode;
    cancelLabel?: React.ReactNode;
    pendingLabel?: React.ReactNode;
    submitError?: React.ReactNode;
    onDismissSubmitError?: () => void;
    showReset?: boolean;
    resetOnClose?: boolean;
    disabled?: boolean;
    footerExtra?: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
    testId?: string;
    labels?: {
      pendingValidate?: string;
      reset?: string;
      arrayAdd?: string;
      arrayRemove?: string;
      arrayUp?: string;
      arrayDown?: string;
    };
  }

  export const FormDialog: React.ForwardRefExoticComponent<
    FormDialogProps & React.RefAttributes<FormDialogHandle>
  >;

  /* ── MasterDetail (src/master-detail) ──────────────────────────────────── */

  export type MasterDetailListConfig<T> = Omit<
    DataTableProps<T>,
    "rowKey" | "selectedIds" | "onSelectionChange" | "onRowClick" | "activeRowId"
  >;

  export interface MasterDetailProps<T> {
    listConfig: MasterDetailListConfig<T>;
    rowKey: (row: T) => string;
    basePath?: string;
    detailParam?: string;
    syncUrl?: boolean;
    onNavigate?: (url: string) => void;
    detailContent?: (
      row: T | null,
      context: { edit: () => void; close: () => void },
    ) => React.ReactNode;
    detailTitle?: (row: T | null) => React.ReactNode;
    emptyDetail?: React.ReactNode;
    formFields?: readonly FieldDef[];
    formSchema?: SchemaLike;
    formSize?: DialogSize;
    onCreate?: (values: FormValues) => Promise<T> | T;
    onUpdate?: (id: string, values: FormValues) => Promise<T> | T;
    onDelete?: (id: string) => Promise<void> | void;
    optimistic?: boolean;
    createLabel?: React.ReactNode;
    editLabel?: React.ReactNode;
    deleteLabel?: React.ReactNode;
    closeLabel?: React.ReactNode;
    deleteDescription?: (row: T | null) => React.ReactNode;
    breakpoint?: number;
    detailMode?: "auto" | "side" | "drawer";
    drawerWidth?: number | string;
    shortcuts?: boolean;
    showShortcutHints?: boolean;
    testId?: string;
    className?: string;
    style?: React.CSSProperties;
  }

  export function MasterDetail<T>(props: MasterDetailProps<T>): React.ReactElement | null;

  /* ── DashboardGrid + KPIRow (src/dashboard-grid) ───────────────────────── */

  export type PeriodToken = "today" | "this-week" | "this-month" | "custom";

  export interface PeriodRange {
    /** ISO instant, inclusive. */
    start: string;
    /** ISO instant, inclusive. */
    end: string;
  }

  export interface KPITrend {
    dir: "up" | "down" | "neutral";
    pct?: number;
    label?: React.ReactNode;
  }

  export interface KPIMetric {
    key?: string;
    label: React.ReactNode;
    value: React.ReactNode;
    trend?: KPITrend;
    prefix?: React.ReactNode;
    suffix?: React.ReactNode;
    /** Series for the inline sparkline; 2+ points. */
    sparkline?: readonly number[];
    action?: { label: React.ReactNode; onClick?: () => void; href?: string };
    hint?: React.ReactNode;
  }

  export interface KPIRowProps {
    metrics: readonly KPIMetric[];
    columns?: 1 | 2 | 3 | 4;
    className?: string;
    style?: React.CSSProperties;
    testId?: string;
  }

  export interface DashboardWidgetContext {
    refresh: () => void;
    token: number;
    period: PeriodRange | null;
  }

  export interface DashboardWidget {
    id: string;
    title?: React.ReactNode;
    component: React.ReactNode | ((context: DashboardWidgetContext) => React.ReactNode);
    colSpan?: number;
    rowSpan?: number;
    minHeight?: number | string;
    refreshInterval?: number;
    loading?: boolean;
    error?: ErrorStateConfig | null;
    empty?: boolean;
    emptyState?: EmptyStateConfig;
    toolbar?: React.ReactNode;
    testId?: string;
  }

  export interface DashboardGridProps {
    widgets: readonly DashboardWidget[];
    columns?: number;
    gap?: string;
    reorderable?: boolean;
    storageKey?: string;
    onLayoutChange?: (order: string[], widgets: DashboardWidget[]) => void;
    periodSelector?: boolean;
    period?: PeriodToken | null;
    onPeriodChange?: (token: PeriodToken, range: PeriodRange) => void;
    periodSyncUrl?: boolean;
    className?: string;
    style?: React.CSSProperties;
    testId?: string;
  }

  export function KPIRow(props: KPIRowProps): React.ReactElement | null;
  export function DashboardGrid(props: DashboardGridProps): React.ReactElement | null;

  /* ── UI states (src/ui-states) ─────────────────────────────────────────── */

  export interface EmptyStateProps {
    illustration?: React.ReactNode;
    title?: React.ReactNode;
    description?: React.ReactNode;
    action?: { label: React.ReactNode; onClick: () => void; testId?: string } | null;
    secondaryAction?: { label: React.ReactNode; onClick: () => void; testId?: string } | null;
    size?: "sm" | "md" | "lg";
    className?: string;
    style?: React.CSSProperties;
    testId?: string;
  }

  export type LoadingType = "table" | "card" | "list" | "chart" | "full";

  export interface LoadingStateProps {
    type?: LoadingType;
    rows?: number;
    columns?: number;
    label?: string;
    minHeight?: number | string;
    className?: string;
    style?: React.CSSProperties;
    testId?: string;
  }

  export interface ErrorStateProps {
    message: React.ReactNode;
    code?: string | number;
    retryable?: boolean;
    details?: React.ReactNode;
    onRetry?: () => void;
    onDismiss?: () => void;
    compact?: boolean;
    className?: string;
    style?: React.CSSProperties;
    testId?: string;
    labels?: Pick<CommonLabels, "retry" | "close">;
  }

  export interface ConfirmDialogProps {
    open: boolean;
    title?: React.ReactNode;
    description?: React.ReactNode;
    confirmLabel?: React.ReactNode;
    cancelLabel?: React.ReactNode;
    variant?: "default" | "destructive";
    onConfirm: () => void | Promise<void>;
    onCancel: () => void;
    icon?: React.ReactNode;
    pendingLabel?: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
    testId?: string;
  }

  export interface ActionMenuProps<TRow = unknown> {
    items: readonly ActionItem<TRow>[];
    row?: TRow;
    /** Accessible name of the trigger. */
    label?: string;
    trigger?: React.ReactNode;
    align?: "start" | "end";
    placement?: "bottom" | "top";
    disabled?: boolean;
    className?: string;
    style?: React.CSSProperties;
    testId?: string;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
  }

  export interface BulkActionBarProps<TRow = unknown> {
    selectedCount: number;
    selectedIds?: string[];
    selectedRows?: TRow[];
    items: ReadonlyArray<ActionItem<BulkTarget<TRow>>>;
    onClearSelection: () => void;
    labels?: {
      count?: (count: number) => string;
      clearSelection?: string;
      confirm?: string;
      cancel?: string;
    };
    className?: string;
    style?: React.CSSProperties;
    testId?: string;
  }

  export function EmptyState(props: EmptyStateProps): React.ReactElement | null;
  export function LoadingState(props: LoadingStateProps): React.ReactElement | null;
  export function ErrorState(props: ErrorStateProps): React.ReactElement | null;
  export function ConfirmDialog(props: ConfirmDialogProps): React.ReactElement | null;
  export function ActionMenu<TRow = unknown>(
    props: ActionMenuProps<TRow>,
  ): React.ReactElement | null;
  export function BulkActionBar<TRow = unknown>(
    props: BulkActionBarProps<TRow>,
  ): React.ReactElement | null;
}

declare module "@finddatatechnology/facet-components/styles.css";
