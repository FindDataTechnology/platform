/**
 * DataTable — the list half of every admin page.
 *
 * Everything is declared: columns, pagination, sorting, row actions, bulk
 * actions, states. The component owns no data fetching; pair it with
 * `useServerTable` and the wiring is two props. Row actions and the bulk bar are
 * the same `ActionItem` shape the rest of the package speaks, so a destructive
 * action confirms itself without page-level code.
 *
 * Layout is a real `<table>` with `role="grid"`: screen readers get row/column
 * semantics for free, and `virtualized` swaps the rendered row window while the
 * total height stays honest.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "../internal/icons";
import { useHover } from "../internal/interaction";
import { MotionStyles } from "../internal/motion";
import { cx, font, mergeStyle, sp, v } from "../internal/theme";
import type { ActionItem, BulkTarget, EmptyStateConfig, ErrorStateConfig } from "../internal/types";
import { ActionMenu, BulkActionBar, EmptyState, ErrorState, LoadingState } from "../ui-states/index";
import { ariaSort, nextSortDirection, pageCount, pageRange, pageWindow } from "./pagination";
import type { PageItem } from "./pagination";
import {
  allSelected,
  isSelected,
  someSelected,
  togglePage,
  toggleSelected,
} from "./selection";
import { clampRowIndex, visibleWindow } from "./virtualizer";
import { columnsForViewport } from "./responsive";
import type { SortDirection } from "../data-hooks/query";

export type { PageItem } from "./pagination";
export { nextSortDirection, pageCount, pageRange, pageWindow } from "./pagination";
export { allSelected, someSelected, togglePage, toggleSelected } from "./selection";
export { visibleWindow } from "./virtualizer";
export { columnsForViewport } from "./responsive";

export interface DataTableColumn<T> {
  key: string;
  header: ReactNode;
  accessor?: (row: T) => unknown;
  render?: (row: T, context: { index: number; column: DataTableColumn<T> }) => ReactNode;
  width?: number | string;
  minWidth?: number | string;
  align?: "left" | "center" | "right";
  sortable?: boolean;
  /** Render values with the monospace stack (ids, keys, slugs). */
  mono?: boolean;
  /** Hide the column under this viewport width, in px. */
  hideBelow?: number;
  testId?: string;
}

export interface DataTablePagination {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number, pageSize: number) => void;
  pageSizeOptions?: number[];
  /** Hide the "n–m of total" summary. */
  hideSummary?: boolean;
}

export interface DataTableSorting {
  sortKey?: string | null;
  sortDirection?: SortDirection | null;
  onSortChange: (key: string, direction: SortDirection | null) => void;
}

export interface DataTableLabels {
  empty?: ReactNode;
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
  /** Controlled selection. Omit and pass `onSelectionChange` to stay internal. */
  selectedIds?: readonly string[];
  onSelectionChange?: (ids: string[], rows: T[]) => void;
  onRowClick?: (row: T) => void;
  /** Highlights the row open in a detail pane. */
  activeRowId?: string | null;
  /** A composed `<FilterBar/>` (or anything else) above the table. */
  filterBar?: ReactNode;
  toolbar?: ReactNode;
  caption?: ReactNode;
  virtualized?: boolean;
  rowHeight?: number;
  maxHeight?: number | string;
  density?: "compact" | "cozy";
  labels?: DataTableLabels;
  testId?: string;
  className?: string;
  style?: CSSProperties;
  /** Fill the frame's height instead of sizing to rows. */
  fill?: boolean;
}

const DENSITY_HEIGHT = { compact: 36, cozy: 44 } as const;

function defaultCellValue(row: unknown, key: string): unknown {
  if (row && typeof row === "object") return (row as Record<string, unknown>)[key];
  return undefined;
}

export function DataTable<T>({
  columns,
  data,
  rowKey,
  loading = false,
  error = null,
  emptyState,
  pagination,
  sorting,
  rowActions,
  bulkActions,
  selectedIds,
  onSelectionChange,
  onRowClick,
  activeRowId = null,
  filterBar,
  toolbar,
  caption,
  virtualized = false,
  rowHeight,
  maxHeight = 520,
  density = "cozy",
  labels,
  testId,
  className,
  style,
  fill = false,
}: DataTableProps<T>) {
  const height = rowHeight ?? DENSITY_HEIGHT[density];
  const [internalSelection, setInternalSelection] = useState<string[]>([]);
  const [focusIndex, setFocusIndex] = useState(-1);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());

  const selectable = Boolean(onSelectionChange);
  const selection = selectedIds ? [...selectedIds] : internalSelection;
  const pageIds = useMemo(() => data.map((row) => rowKey(row)), [data, rowKey]);
  const hasRowActions = Boolean(rowActions && rowActions.length > 0);
  const hasResponsiveColumns = columns.some((column) => column.hideBelow !== undefined);
  const viewportWidth = useResponsiveViewportWidth(hasResponsiveColumns);
  const visibleColumns = useMemo(
    () => (hasResponsiveColumns ? columnsForViewport(columns, viewportWidth) : columns),
    [columns, hasResponsiveColumns, viewportWidth]
  );
  const columnCount = visibleColumns.length + (selectable ? 1 : 0) + (hasRowActions ? 1 : 0);

  const commit = useCallback(
    (ids: string[]) => {
      if (!selectedIds) setInternalSelection(ids);
      const chosen = new Set(ids);
      onSelectionChange?.(
        ids,
        data.filter((row) => chosen.has(rowKey(row)))
      );
    },
    [data, onSelectionChange, rowKey, selectedIds]
  );

  const toggleRow = useCallback(
    (row: T) => {
      const id = rowKey(row);
      commit(selectedIds ? toggleSelected(selection, id) : toggleSelected(internalSelection, id));
    },
    [commit, internalSelection, rowKey, selectedIds, selection]
  );

  const toggleAll = useCallback(() => {
    commit(selectedIds ? togglePage(selection, pageIds) : togglePage(internalSelection, pageIds));
  }, [commit, internalSelection, pageIds, selectedIds, selection]);

  useEffect(() => {
    if (!virtualized) return;
    const node = scrollRef.current;
    if (!node) return;
    const measure = () => setViewportHeight(node.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [virtualized]);

  const rowWindow = useMemo(
    () => visibleWindow(scrollTop, viewportHeight || Number(maxHeight) || 520, height, data.length),
    [scrollTop, viewportHeight, maxHeight, height, data.length]
  );

  const rows: Array<{ row: T; index: number }> = virtualized
    ? data
        .slice(rowWindow.start, rowWindow.end)
        .map((row, offset) => ({ row, index: rowWindow.start + offset }))
    : data.map((row, index) => ({ row, index }));

  const focusRow = (index: number) => {
    setFocusIndex(index);
    const row = data[index];
    if (!row) return;
    const node = rowRefs.current.get(rowKey(row));
    node?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTableSectionElement>) => {
    if (data.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = clampRowIndex(focusIndex + delta, data.length);
      focusRow(next);
      if (virtualized) {
        const node = scrollRef.current;
        if (node) {
          const top = next * height;
          if (top < node.scrollTop) node.scrollTop = top;
          else if (top + height > node.scrollTop + node.clientHeight) {
            node.scrollTop = top + height - node.clientHeight;
          }
        }
      }
      return;
    }
    if (event.key === " " && selectable && focusIndex >= 0) {
      const row = data[focusIndex];
      if (!row) return;
      event.preventDefault();
      toggleRow(row);
      return;
    }
    if (event.key === "Enter" && focusIndex >= 0 && hasRowActions) {
      const row = data[focusIndex];
      if (!row) return;
      event.preventDefault();
      setOpenMenuId(rowKey(row));
      return;
    }
    if (event.key === "Escape" && openMenuId) {
      setOpenMenuId(null);
    }
  };

  const ariaRowCount = pagination?.total ?? data.length;
  const summary = pagination
    ? pageRange(pagination.page, pagination.pageSize, pagination.total)
    : { from: 0, to: 0 };
  const summaryText =
    labels?.summary?.(summary.from, summary.to, pagination?.total ?? 0) ??
    `第 ${summary.from}–${summary.to} 条 / 共 ${pagination?.total ?? data.length} 条`;

  const stateCell = (() => {
    if (error) {
      return (
        <ErrorState
          message={error.message}
          code={error.code}
          details={error.details}
          retryable={error.retryable}
          onRetry={error.onRetry}
          onDismiss={error.onDismiss}
          labels={{ retry: labels?.retry }}
          testId={testId ? `${testId}-error` : undefined}
          style={{ margin: sp(2) }}
        />
      );
    }
    if (loading && data.length === 0) {
      return (
        <LoadingState
          type="table"
          rows={Math.min(pagination?.pageSize ?? 8, 10)}
          columns={Math.max(1, visibleColumns.length)}
          label={labels?.loading}
          testId={testId ? `${testId}-loading` : undefined}
          style={{ border: "none" }}
        />
      );
    }
    if (data.length === 0) {
      return (
        <EmptyState
          illustration={emptyState?.illustration}
          title={emptyState?.title ?? labels?.empty ?? "暂无数据"}
          description={emptyState?.description}
          action={emptyState?.action}
          secondaryAction={emptyState?.secondaryAction}
          size="sm"
          testId={testId ? `${testId}-empty` : undefined}
          style={{ padding: "var(--fc-table-state-padding)" }}
        />
      );
    }
    return null;
  })();

  return (
    <div
      className={cx("fc-table", className)}
      data-fc="data-table"
      data-testid={testId}
      style={mergeStyle(
        {
          display: "flex",
          flexDirection: "column",
          gap: v("table-toolbar-gap"),
          minWidth: 0,
          height: fill ? "100%" : undefined,
        },
        style
      )}
    >
      <MotionStyles />
      {filterBar || toolbar ? (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "flex-end",
            justifyContent: "space-between",
            gap: v("table-toolbar-gap"),
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: v("table-toolbar-gap"), flex: 1, minWidth: 0 }}>
            {filterBar}
          </div>
          {toolbar ? <div style={{ display: "flex", gap: sp(1), alignItems: "center" }}>{toolbar}</div> : null}
        </div>
      ) : null}

      <div
        ref={scrollRef}
        onScroll={virtualized ? (event) => setScrollTop(event.currentTarget.scrollTop) : undefined}
        style={{
          position: "relative",
          overflow: "auto",
          maxHeight: fill ? undefined : maxHeight,
          height: fill ? "100%" : undefined,
          border: `1px solid ${v("table-border")}`,
          borderRadius: v("table-radius"),
          background: v("table-bg"),
        }}
      >
        <table
          role="grid"
          aria-rowcount={ariaRowCount}
          aria-colcount={columnCount}
          aria-busy={loading || undefined}
          style={{
            width: "100%",
            borderCollapse: "separate",
            borderSpacing: 0,
            tableLayout: "fixed",
            ...font("md"),
          }}
        >
          {caption ? (
            <caption
              style={{
                captionSide: "top",
                textAlign: "left",
                padding: `${sp(1)} var(--fc-table-cell-padding-x)`,
                color: v("cell-muted-color"),
                ...font("sm"),
              }}
            >
              {caption}
            </caption>
          ) : null}
          <colgroup>
            {selectable ? <col style={{ width: 40 }} /> : null}
            {visibleColumns.map((column) => (
              <col
                key={column.key}
                style={{ width: column.width, minWidth: column.minWidth }}
              />
            ))}
            {hasRowActions ? <col style={{ width: 52 }} /> : null}
          </colgroup>
          <thead style={{ position: "sticky", top: 0, zIndex: 2 }}>
            <tr role="row">
              {selectable ? (
                <th
                  role="columnheader"
                  scope="col"
                  style={{
                    width: 40,
                    padding: `var(--fc-table-header-padding-y) var(--fc-table-header-padding-x)`,
                    background: v("table-header-bg"),
                    borderBottom: `1px solid ${v("table-border")}`,
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label={labels?.selectAll ?? "全选本页"}
                    checked={allSelected(selection, pageIds)}
                    ref={(node) => {
                      if (node) node.indeterminate = someSelected(selection, pageIds);
                    }}
                    onChange={toggleAll}
                    disabled={pageIds.length === 0}
                    data-testid={testId ? `${testId}-select-all` : undefined}
                  />
                </th>
              ) : null}
              {visibleColumns.map((column) => {
                const sorted = sorting && sorting.sortKey === column.key ? sorting.sortDirection ?? null : null;
                return (
                  <th
                    key={column.key}
                    role="columnheader"
                    scope="col"
                    aria-sort={column.sortable ? ariaSort(column.key, sorting?.sortKey, sorting?.sortDirection) : undefined}
                    onClick={
                      column.sortable && sorting
                        ? () => {
                            const isCurrent = sorting.sortKey === column.key;
                            sorting.onSortChange(
                              column.key,
                              nextSortDirection(sorting.sortDirection ?? null, isCurrent)
                            );
                          }
                        : undefined
                    }
                    style={{
                      padding: `var(--fc-table-header-padding-y) var(--fc-table-header-padding-x)`,
                      background: v("table-header-bg"),
                      borderBottom: `1px solid ${v("table-border")}`,
                      color: v("table-header-color"),
                      textAlign: column.align ?? "left",
                      cursor: column.sortable && sorting ? "pointer" : "default",
                      userSelect: "none",
                      whiteSpace: "nowrap",
                      ...font("xs", 600),
                      textTransform: "uppercase",
                      letterSpacing: "0.02em",
                    }}
                    data-testid={column.testId ? `${column.testId}-header` : undefined}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: sp(0.5) }}>
                      {column.header}
                      {column.sortable && sorting ? (
                        <Icon
                          name={sorted === "desc" ? "chevron-down" : "arrow-up"}
                          size={10}
                          color={sorted ? v("sort-active-color") : v("sort-color")}
                          style={{
                            opacity: sorted ? 1 : 0.45,
                            transform: sorted === "desc" ? "none" : "none",
                          }}
                        />
                      ) : null}
                    </span>
                  </th>
                );
              })}
              {hasRowActions ? (
                <th
                  role="columnheader"
                  scope="col"
                  aria-label={labels?.more ?? "操作"}
                  style={{
                    width: 52,
                    padding: `var(--fc-table-header-padding-y) var(--fc-table-header-padding-x)`,
                    background: v("table-header-bg"),
                    borderBottom: `1px solid ${v("table-border")}`,
                  }}
                />
              ) : null}
            </tr>
          </thead>
          <tbody onKeyDown={onKeyDown}>
            {stateCell ? (
              <tr role="row">
                <td role="gridcell" colSpan={Math.max(1, columnCount)} style={{ padding: 0 }}>
                  {stateCell}
                </td>
              </tr>
            ) : null}

            {virtualized && !stateCell && rowWindow.offsetY > 0 ? (
              <tr aria-hidden="true" style={{ height: rowWindow.offsetY }}>
                <td colSpan={columnCount} style={{ padding: 0, border: "none" }} />
              </tr>
            ) : null}

            {!stateCell &&
              rows.map(({ row, index }) => {
                const id = rowKey(row);
                return (
                  <Row
                    key={id}
                    row={row}
                    index={index}
                    id={id}
                    columns={visibleColumns}
                    height={height}
                    selectable={selectable}
                    selected={isSelected(selection, id)}
                    active={activeRowId === id}
                    focused={focusIndex === index}
                    rowActions={rowActions}
                    menuOpen={openMenuId === id}
                    onMenuOpenChange={(next) => setOpenMenuId(next ? id : null)}
                    onToggle={() => toggleRow(row)}
                    onActivate={() => onRowClick?.(row)}
                    registerRef={(node) => {
                      if (node) rowRefs.current.set(id, node);
                      else rowRefs.current.delete(id);
                    }}
                    labels={labels}
                    testId={testId}
                  />
                );
              })}

            {virtualized && !stateCell && rowWindow.totalHeight - rowWindow.offsetY - rows.length * height > 0 ? (
              <tr
                aria-hidden="true"
                style={{ height: rowWindow.totalHeight - rowWindow.offsetY - rows.length * height }}
              >
                <td colSpan={columnCount} style={{ padding: 0, border: "none" }} />
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {pagination ? (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: sp(1.5),
          }}
        >
          <div style={{ color: v("pagination-summary-color"), ...font("sm") }}>
            {pagination.hideSummary ? null : summaryText}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: v("pagination-gap") }}>
            <Pager pagination={pagination} labels={labels} testId={testId} />
            <label style={{ display: "inline-flex", alignItems: "center", gap: sp(0.5), color: v("pagination-color"), ...font("sm") }}>
              <select
                aria-label="每页条数"
                value={pagination.pageSize}
                onChange={(event) => pagination.onPageChange(1, Number(event.target.value))}
                style={{
                  height: "var(--fc-pagination-size)",
                  borderRadius: v("pagination-radius"),
                  border: `1px solid ${v("pagination-border")}`,
                  background: v("pagination-bg"),
                  color: v("pagination-color"),
                  padding: `0 ${sp(0.5)}`,
                  ...font("sm"),
                }}
              >
                {(pagination.pageSizeOptions ?? [10, 20, 50, 100]).map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      ) : null}

      {selectable && bulkActions && bulkActions.length > 0 ? (
        <BulkActionBar
          selectedCount={selection.length}
          selectedIds={selection}
          selectedRows={data.filter((row) => selection.includes(rowKey(row)))}
          items={bulkActions}
          onClearSelection={() => commit([])}
          labels={{ count: (count) => `已选择 ${count} 项` }}
          testId={testId ? `${testId}-bulk` : undefined}
        />
      ) : null}
    </div>
  );
}

function useResponsiveViewportWidth(enabled: boolean): number | null {
  const [width, setWidth] = useState<number | null>(() =>
    enabled && typeof window !== "undefined" ? window.innerWidth : null
  );
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onResize = () => setWidth(window.innerWidth);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [enabled]);
  return enabled ? width : null;
}

interface RowProps<T> {
  row: T;
  index: number;
  id: string;
  columns: readonly DataTableColumn<T>[];
  height: number;
  selectable: boolean;
  selected: boolean;
  active: boolean;
  focused: boolean;
  rowActions?: readonly ActionItem<T>[];
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  onToggle: () => void;
  onActivate?: () => void;
  registerRef: (node: HTMLTableRowElement | null) => void;
  labels?: DataTableLabels;
  testId?: string;
}

function Row<T>({
  row,
  index,
  id,
  columns,
  height,
  selectable,
  selected,
  active,
  focused,
  rowActions,
  menuOpen,
  onMenuOpenChange,
  onToggle,
  onActivate,
  registerRef,
  labels,
  testId,
}: RowProps<T>) {
  const [hovered, hoverHandlers] = useHover();
  const background = selected ? v("row-selected-bg") : hovered ? v("row-hover-bg") : v("row-bg");

  return (
    <tr
      role="row"
      ref={registerRef}
      tabIndex={focused ? 0 : -1}
      aria-selected={selectable ? selected : undefined}
      data-fc="table-row"
      data-state={selected ? "selected" : active ? "active" : undefined}
      data-testid={testId ? `${testId}-row-${index}` : undefined}
      onMouseEnter={hoverHandlers.onMouseEnter}
      onMouseLeave={hoverHandlers.onMouseLeave}
      onClick={onActivate}
      style={{
        height,
        background: active ? v("row-selected-bg") : background,
        outline: focused ? `2px solid ${v("sort-active-color")}` : "none",
        outlineOffset: focused ? -2 : undefined,
        cursor: onActivate ? "pointer" : "default",
        transition: "background var(--fc-transition)",
      }}
    >
      {selectable ? (
        <td
          role="gridcell"
          style={{
            padding: `var(--fc-table-cell-padding-y) var(--fc-table-cell-padding-x)`,
            borderBottom: `1px solid ${v("row-border")}`,
            width: 40,
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <input
            type="checkbox"
            aria-label={
              labels?.selectRow?.(String(id)) ?? `选择 ${String(id)}`
            }
            checked={selected}
            onChange={onToggle}
            data-testid={testId ? `${testId}-select-${index}` : undefined}
          />
        </td>
      ) : null}

      {columns.map((column) => (
        <td
          key={column.key}
          role="gridcell"
          data-testid={column.testId ? `${column.testId}-cell-${index}` : undefined}
          style={{
            padding: `var(--fc-table-cell-padding-y) var(--fc-table-cell-padding-x)`,
            borderBottom: `1px solid ${v("row-border")}`,
            color: v("cell-color"),
            textAlign: column.align ?? "left",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            ...(column.mono ? { fontFamily: v("cell-mono-font") } : null),
          }}
        >
          {column.render
            ? column.render(row, { index, column })
            : renderValue(column.accessor ? column.accessor(row) : defaultCellValue(row, column.key))}
        </td>
      ))}

      {rowActions && rowActions.length > 0 ? (
        <td
          role="gridcell"
          style={{
            padding: `var(--fc-table-cell-padding-y) var(--fc-table-cell-padding-x)`,
            borderBottom: `1px solid ${v("row-border")}`,
            width: 52,
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <ActionMenu
            items={rowActions}
            row={row}
            label={labels?.more ?? "更多操作"}
            open={menuOpen}
            onOpenChange={onMenuOpenChange}
            testId={testId ? `${testId}-menu-${index}` : undefined}
          />
        </td>
      ) : null}
    </tr>
  );
}

function renderValue(value: unknown): ReactNode {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "string" || typeof value === "number") return value;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

interface PagerProps {
  pagination: DataTablePagination;
  labels?: DataTableLabels;
  testId?: string;
}

function Pager({ pagination, labels, testId }: PagerProps) {
  const last = pageCount(pagination.total, pagination.pageSize);
  const items = pageWindow(pagination.page, pagination.total, pagination.pageSize);

  const go = (page: number) => {
    const next = Math.min(Math.max(1, page), last);
    if (next !== pagination.page) pagination.onPageChange(next, pagination.pageSize);
  };

  const buttonStyle = (disabled: boolean, activeStyle = false): CSSProperties => ({
    minWidth: v("pagination-size"),
    height: v("pagination-size"),
    padding: `0 ${sp(0.75)}`,
    borderRadius: v("pagination-radius"),
    border: `1px solid ${activeStyle ? "transparent" : v("pagination-border")}`,
    background: activeStyle ? v("pagination-active-bg") : v("pagination-bg"),
    color: disabled
      ? v("pagination-disabled-color")
      : activeStyle
        ? v("pagination-active-color")
        : v("pagination-color"),
    cursor: disabled ? "not-allowed" : "pointer",
    ...font("sm"),
  });

  return (
    <div role="navigation" aria-label="分页" style={{ display: "flex", alignItems: "center", gap: v("pagination-gap") }}>
      <button
        type="button"
        aria-label={labels?.previous ?? "上一页"}
        onClick={() => go(pagination.page - 1)}
        disabled={pagination.page <= 1}
        style={buttonStyle(pagination.page <= 1)}
        data-testid={testId ? `${testId}-page-prev` : undefined}
      >
        ‹
      </button>
      {items.map((item: PageItem) =>
        typeof item === "number" ? (
          <button
            key={item}
            type="button"
            aria-current={item === pagination.page ? "page" : undefined}
            onClick={() => go(item)}
            style={buttonStyle(false, item === pagination.page)}
            data-testid={testId ? `${testId}-page-${item}` : undefined}
          >
            {item}
          </button>
        ) : (
          <span key={item} aria-hidden="true" style={{ color: v("pagination-color"), padding: `0 ${sp(0.25)}` }}>
            …
          </span>
        )
      )}
      <button
        type="button"
        aria-label={labels?.next ?? "下一页"}
        onClick={() => go(pagination.page + 1)}
        disabled={pagination.page >= last}
        style={buttonStyle(pagination.page >= last)}
        data-testid={testId ? `${testId}-page-next` : undefined}
      >
        ›
      </button>
    </div>
  );
}
