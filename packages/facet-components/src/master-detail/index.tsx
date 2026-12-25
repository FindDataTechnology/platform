/**
 * MasterDetail — the canonical list + detail page.
 *
 * One component: a `DataTable` on the left, a detail pane on the right (or a
 * drawer under 1024px), selection reflected in the URL, and create/edit/delete
 * wired through `FormDialog` and `ConfirmDialog`. The page supplies data and
 * handlers; it supplies no layout, no state machine and no confirmation copy.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Button, IconButton } from "../internal/button";
import { useFocusTrap, useMediaQuery } from "../internal/dom";
import { Icon } from "../internal/icons";
import { MotionStyles, keyframe } from "../internal/motion";
import { Portal } from "../internal/portal";
import { cx, font, mergeStyle, radius, sp, v } from "../internal/theme";
import type { DialogSize } from "../internal/types";
import { DataTable, type DataTableProps } from "../data-table/index";
import { ConfirmDialog, EmptyState } from "../ui-states/index";
import { FormDialog, type FieldDef, type FormValues, type SchemaLike } from "../form-dialog/index";
import { readSelection, selectionUrl } from "./url-state";
import { isTypingTarget, shortcutFor, shortcutHint } from "./shortcuts";

export type { MasterDetailShortcut } from "./shortcuts";
export { shortcutFor, shortcutHint, isTypingTarget } from "./shortcuts";
export { detailPath, idFromPath, readSelection, selectionUrl } from "./url-state";

export type MasterDetailListConfig<T> = Omit<
  DataTableProps<T>,
  "rowKey" | "selectedIds" | "onSelectionChange" | "onRowClick" | "activeRowId"
>;

export interface MasterDetailProps<T> {
  listConfig: MasterDetailListConfig<T>;
  rowKey: (row: T) => string;
  /** Path prefix for deep links, e.g. `/keys`. Omit to use `?id=`. */
  basePath?: string;
  detailParam?: string;
  syncUrl?: boolean;
  /** Let the host router own navigation instead of `history.pushState`. */
  onNavigate?: (url: string) => void;
  detailContent?: (row: T | null, context: { edit: () => void; close: () => void }) => ReactNode;
  detailTitle?: (row: T | null) => ReactNode;
  emptyDetail?: ReactNode;
  formFields?: readonly FieldDef[];
  formSchema?: SchemaLike;
  formSize?: DialogSize;
  onCreate?: (values: FormValues) => Promise<T> | T;
  onUpdate?: (id: string, values: FormValues) => Promise<T> | T;
  onDelete?: (id: string) => Promise<void> | void;
  optimistic?: boolean;
  createLabel?: ReactNode;
  editLabel?: ReactNode;
  deleteLabel?: ReactNode;
  closeLabel?: ReactNode;
  /** Row label for the confirmation prompt. */
  deleteDescription?: (row: T | null) => ReactNode;
  breakpoint?: number;
  detailMode?: "auto" | "side" | "drawer";
  drawerWidth?: number | string;
  shortcuts?: boolean;
  showShortcutHints?: boolean;
  testId?: string;
  className?: string;
  style?: CSSProperties;
}

export function MasterDetail<T>({
  listConfig,
  rowKey,
  basePath,
  detailParam = "id",
  syncUrl = true,
  onNavigate,
  detailContent,
  detailTitle,
  emptyDetail,
  formFields,
  formSchema,
  formSize = "md",
  onCreate,
  onUpdate,
  onDelete,
  createLabel,
  editLabel,
  deleteLabel,
  closeLabel,
  deleteDescription,
  breakpoint = 1024,
  detailMode = "auto",
  drawerWidth,
  shortcuts = true,
  showShortcutHints = false,
  testId,
  className,
  style,
}: MasterDetailProps<T>) {
  const isWide = useMediaQuery(`(min-width: ${breakpoint}px)`);
  const mode = detailMode === "auto" ? (isWide ? "side" : "drawer") : detailMode;

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (!syncUrl || typeof window === "undefined") return null;
    return readSelection({ pathname: window.location.pathname, search: window.location.search }, basePath, detailParam);
  });
  const [formMode, setFormMode] = useState<"create" | "edit" | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const rows = listConfig.data;
  const selectedRow = useMemo(
    () => (selectedId ? rows.find((row) => rowKey(row) === selectedId) ?? null : null),
    [rows, rowKey, selectedId]
  );

  const writeUrl = useCallback(
    (id: string | null) => {
      if (!syncUrl || typeof window === "undefined") return;
      const next = selectionUrl(
        { pathname: window.location.pathname, search: window.location.search },
        basePath,
        id,
        detailParam
      );
      const here = `${window.location.pathname}${window.location.search}`;
      if (next === here) return;
      if (onNavigate) {
        onNavigate(next);
        return;
      }
      window.history.pushState(null, "", next);
    },
    [basePath, detailParam, onNavigate, syncUrl]
  );

  const select = useCallback(
    (id: string | null) => {
      setSelectedId(id);
      writeUrl(id);
    },
    [writeUrl]
  );

  useEffect(() => {
    if (!syncUrl || typeof window === "undefined") return;
    const onPop = () => {
      setSelectedId(
        readSelection({ pathname: window.location.pathname, search: window.location.search }, basePath, detailParam)
      );
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [basePath, detailParam, syncUrl]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      // `?id=` is the fallback: clean it up when the host switched to paths.
      if (basePath && selectedId === null && window.location.search.includes(`${detailParam}=`)) {
        writeUrl(null);
      }
    }
  }, [basePath, detailParam, selectedId, writeUrl]);

  const openCreate = useCallback(() => {
    if (!formFields || formFields.length === 0) return;
    setFormMode("create");
  }, [formFields]);

  const openEdit = useCallback(() => {
    if (!selectedRow || !formFields || formFields.length === 0) return;
    setFormMode("edit");
  }, [formFields, selectedRow]);

  const askDelete = useCallback(() => {
    if (selectedId) setConfirmingDelete(true);
  }, [selectedId]);

  const closeDetail = useCallback(() => select(null), [select]);

  const confirmDelete = useCallback(async () => {
    if (!selectedId || !onDelete) return;
    try {
      setDeleting(true);
      await onDelete(selectedId);
      setConfirmingDelete(false);
      select(null);
    } finally {
      setDeleting(false);
    }
  }, [onDelete, select, selectedId]);

  const submitForm = useCallback(
    async (values: FormValues) => {
      if (formMode === "create" && onCreate) {
        const created = await onCreate(values);
        setFormMode(null);
        if (created && typeof created === "object") {
          const id = rowKey(created);
          if (id) select(id);
        }
        return created;
      }
      if (formMode === "edit" && selectedId && onUpdate) {
        const updated = await onUpdate(selectedId, values);
        setFormMode(null);
        return updated;
      }
      return undefined;
    },
    [formMode, onCreate, onUpdate, rowKey, select, selectedId]
  );

  useEffect(() => {
    if (!shortcuts || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (isTypingTarget(event.target)) return;
      const action = shortcutFor(event.key, {
        detailOpen: selectedId !== null,
        rowSelected: selectedId !== null,
        editing: formMode !== null || confirmingDelete,
        modifier: event.metaKey || event.ctrlKey || event.altKey,
      });
      if (!action) return;
      if (action === "new") {
        event.preventDefault();
        openCreate();
      } else if (action === "edit") {
        event.preventDefault();
        openEdit();
      } else if (action === "delete") {
        event.preventDefault();
        askDelete();
      } else if (action === "close") {
        event.preventDefault();
        closeDetail();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [askDelete, closeDetail, confirmingDelete, formMode, openCreate, openEdit, selectedId, shortcuts]);

  useFocusTrap(drawerRef, mode === "drawer" && selectedId !== null && formMode === null, closeDetail);

  const detailBody = selectedRow ? (
    detailContent ? (
      detailContent(selectedRow, { edit: openEdit, close: closeDetail })
    ) : (
      <DefaultDetail columns={listConfig.columns} row={selectedRow} />
    )
  ) : formMode === "create" ? (
    <EmptyState title="填写表单以创建" size="sm" />
  ) : (
    emptyDetail ?? <EmptyState title="选择一个条目查看详情" description="从左侧列表中选择一行。" size="sm" />
  );

  const toolbar = (
    <div style={{ display: "flex", alignItems: "center", gap: v("md-toolbar-gap") }}>
      {listConfig.toolbar}
      {formFields && formFields.length > 0 ? (
        <Button
          variant="primary"
          size="sm"
          icon={<Icon name="plus" size={12} />}
          onClick={openCreate}
          testId={testId ? `${testId}-create` : undefined}
        >
          {createLabel ?? "新建"}
        </Button>
      ) : null}
    </div>
  );

  const detailPanel = (
    <section
      data-fc="md-detail"
      aria-label="详情"
      style={{
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        background: v("md-panel-bg"),
        border: `1px solid ${v("md-divider")}`,
        borderRadius: v("md-panel-radius"),
        padding: v("md-panel-padding"),
        gap: sp(1.5),
        height: mode === "side" ? "auto" : "100%",
        overflow: "auto",
      }}
    >
      <header style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: sp(1) }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ color: v("color-text"), ...font("lg", 600), overflow: "hidden", textOverflow: "ellipsis" }}>
            {detailTitle ? detailTitle(selectedRow) : selectedRow ? rowTitle(selectedRow, rowKey) : "详情"}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          {selectedRow && formFields && formFields.length > 0 ? (
            <Button size="sm" variant="secondary" onClick={openEdit} testId={testId ? `${testId}-edit` : undefined}>
              {editLabel ?? "编辑"}
            </Button>
          ) : null}
          {selectedRow && onDelete ? (
            <Button
              size="sm"
              variant="destructive"
              onClick={askDelete}
              testId={testId ? `${testId}-delete` : undefined}
            >
              {deleteLabel ?? "删除"}
            </Button>
          ) : null}
          <IconButton
            label={typeof closeLabel === "string" ? closeLabel : "关闭"}
            icon={<Icon name="close" size={13} />}
            onClick={closeDetail}
            testId={testId ? `${testId}-close` : undefined}
            style={{ width: 28, height: 28 }}
          />
        </div>
      </header>
      <div style={{ display: "flex", flexDirection: "column", gap: sp(1), minWidth: 0 }}>{detailBody}</div>
      {showShortcutHints ? <ShortcutHints /> : null}
    </section>
  );

  return (
    <div
      ref={rootRef}
      className={cx("fc-master-detail", className)}
      data-fc="master-detail"
      data-mode={mode}
      data-testid={testId}
      style={mergeStyle(
        {
          display: mode === "side" ? "grid" : "block",
          gridTemplateColumns:
            mode === "side"
              ? `minmax(0, 1fr) minmax(var(--fc-md-detail-min-width), ${drawerWidth ?? "var(--fc-md-drawer-width)"})`
              : undefined,
          gap: v("md-gap"),
          alignItems: "start",
        },
        style
      )}
    >
      <MotionStyles />
      <div style={{ minWidth: 0 }}>
        <DataTable<T>
          {...listConfig}
          rowKey={rowKey}
          toolbar={toolbar}
          activeRowId={selectedId}
          onRowClick={(row) => select(rowKey(row))}
          testId={testId ? `${testId}-list` : listConfig.testId}
        />
      </div>

      {mode === "side" ? detailPanel : null}

      {mode === "drawer" && selectedId !== null ? (
        <Portal>
          <div
            data-fc="md-drawer-overlay"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeDetail();
            }}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: v("z-drawer"),
              background: v("color-overlay"),
              display: "flex",
              justifyContent: "flex-end",
              animation: keyframe("fade-in"),
            }}
          >
            <div
              ref={drawerRef}
              role="dialog"
              aria-modal="true"
              aria-label="详情"
              tabIndex={-1}
              style={{
                width: `min(${drawerWidth ?? "var(--fc-md-drawer-width)"}, 100vw)`,
                maxWidth: "100vw",
                height: "100%",
                background: v("color-surface-raised"),
                borderLeft: `1px solid ${v("md-divider")}`,
                boxShadow: v("shadow-lg"),
                padding: v("md-panel-padding"),
                overflow: "auto",
                animation: keyframe("slide-up"),
              }}
            >
              {detailPanel}
            </div>
          </div>
        </Portal>
      ) : null}

      <FormDialog
        open={formMode !== null}
        title={formMode === "create" ? (createLabel ?? "新建") : (editLabel ?? "编辑")}
        fields={formFields ?? []}
        schema={formSchema}
        size={formSize}
        initialValues={formMode === "edit" && selectedRow ? rowAsValues(selectedRow) : undefined}
        onSubmit={submitForm}
        onSuccess={() => setFormMode(null)}
        onCancel={() => setFormMode(null)}
        submitLabel={formMode === "create" ? (createLabel ?? "创建") : "保存"}
        testId={testId ? `${testId}-form` : undefined}
      />

      <ConfirmDialog
        open={confirmingDelete}
        title={`确定要${typeof deleteLabel === "string" ? deleteLabel : "删除"}吗？`}
        description={
          deleteDescription
            ? deleteDescription(selectedRow)
            : "此操作不可撤销，删除后该条目将从列表中移除。"
        }
        variant="destructive"
        confirmLabel={deleteLabel ?? "删除"}
        onConfirm={confirmDelete}
        onCancel={() => setConfirmingDelete(false)}
        pendingLabel={deleting ? "删除中…" : undefined}
        testId={testId ? `${testId}-confirm` : undefined}
      />
    </div>
  );
}

function rowTitle<T>(row: T, rowKey: (row: T) => string): string {
  if (row && typeof row === "object") {
    const record = row as Record<string, unknown>;
    for (const key of ["title", "name", "label", "slug", "id"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value;
    }
  }
  return rowKey(row);
}

function rowAsValues<T>(row: T): FormValues {
  if (row && typeof row === "object") return { ...(row as Record<string, unknown>) };
  return {};
}

function DefaultDetail<T>({
  columns,
  row,
}: {
  columns: DataTableProps<T>["columns"];
  row: T;
}) {
  return (
    <dl
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(96px, max-content) minmax(0, 1fr)",
        gap: `${sp(1)} ${sp(2)}`,
        margin: 0,
      }}
    >
      {columns.map((column) => {
        const value = column.render
          ? column.render(row, { index: 0, column })
          : column.accessor
            ? column.accessor(row)
            : (row as Record<string, unknown>)[column.key];
        return (
          <div key={column.key} style={{ display: "contents" }}>
            <dt style={{ color: v("md-kv-label-color"), ...font("sm") }}>{column.header}</dt>
            <dd style={{ margin: 0, color: v("color-text"), ...font("sm"), wordBreak: "break-word" }}>
              {value === null || value === undefined || value === "" ? "—" : (value as ReactNode)}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function ShortcutHints() {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: sp(1), paddingTop: sp(1), borderTop: `1px solid ${v("md-divider")}` }}>
      {shortcutHint().map((hint) => (
        <span key={hint.keys} style={{ display: "inline-flex", alignItems: "center", gap: 4, color: v("md-shortcut-color"), ...font("xs") }}>
          <kbd
            style={{
              padding: "1px 4px",
              borderRadius: radius(0.5),
              border: `1px solid ${v("md-divider")}`,
              background: v("color-surface-muted"),
              fontFamily: v("font-mono"),
              fontSize: "var(--fc-font-size-xs)",
            }}
          >
            {hint.keys}
          </kbd>
          {hint.action}
        </span>
      ))}
    </div>
  );
}
