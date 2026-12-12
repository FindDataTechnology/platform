/**
 * Universal UI states — the six primitives every list page needs and every
 * page used to hand-write: empty, loading, error, confirmation, row action menu
 * and the bulk action bar.
 *
 * They are appearance-free: all color, spacing and radius come from `--fc-*`
 * variables, so a host themes them without forking. Interaction states (hover,
 * focus) are tracked in React because `styles.css` intentionally ships no
 * selectors.
 */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties, ReactNode } from "react";
import { Button, IconButton } from "../internal/button";
import { getFocusable, useClickOutside, useFocusTrap } from "../internal/dom";
import { Icon } from "../internal/icons";
import { useFocus, useHover } from "../internal/interaction";
import { MotionStyles, keyframe } from "../internal/motion";
import { Portal } from "../internal/portal";
import { CONTROL_RESET, cx, font, mergeStyle, sp, v } from "../internal/theme";
import type { ActionItem, BulkTarget, CommonLabels, ConfirmConfig } from "../internal/types";

export type {
  ActionItem,
  BulkTarget,
  ConfirmConfig,
  EmptyStateConfig,
  ErrorStateConfig,
} from "../internal/types";

const DEFAULT_LABELS = {
  confirm: "确认",
  cancel: "取消",
  retry: "重试",
  close: "关闭",
  loading: "加载中…",
  clearSelection: "取消选择",
  more: "更多操作",
  details: "技术详情",
  advanced: "高级筛选",
};

/* ────────────────────────────── pure helpers ───────────────────────────── */

/**
 * Keyboard movement inside a menu. Returns the next index, wrapping at both
 * ends; `Home`/`End` jump; any other key leaves the index alone.
 */
export function nextMenuIndex(
  current: number,
  count: number,
  key: string
): number {
  if (count <= 0) return -1;
  switch (key) {
    case "ArrowDown":
      return current < 0 ? 0 : (current + 1) % count;
    case "ArrowUp":
      return current <= 0 ? count - 1 : current - 1;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return current;
  }
}

/** Normalise an action's `confirm` flag into copy, or `null` when it needs none. */
export function resolveConfirmConfig(item: {
  label: ReactNode;
  confirm?: boolean | ConfirmConfig;
}): ConfirmConfig | null {
  if (!item.confirm) return null;
  if (item.confirm === true) {
    return {
      title: `确定要${typeof item.label === "string" ? item.label : "执行"}吗？`,
      description: "此操作不可撤销，请确认后继续。",
      confirmLabel: DEFAULT_LABELS.confirm,
      cancelLabel: DEFAULT_LABELS.cancel,
    };
  }
  return {
    title: item.confirm.title ?? `确定要${typeof item.label === "string" ? item.label : "执行"}吗？`,
    description: item.confirm.description ?? "此操作不可撤销，请确认后继续。",
    confirmLabel: item.confirm.confirmLabel ?? DEFAULT_LABELS.confirm,
    cancelLabel: item.confirm.cancelLabel ?? DEFAULT_LABELS.cancel,
  };
}

/** "已选择 3 项" — overridable so hosts can localise. */
export function formatSelectedCount(
  count: number,
  template?: (count: number) => string
): string {
  if (template) return template(count);
  return `已选择 ${count} 项`;
}

/** Drop hidden/disabled-false entries and give every entry a stable key. */
export function visibleActions<TRow>(
  items: readonly ActionItem<TRow>[],
  row?: TRow
): Array<ActionItem<TRow> & { key: string }> {
  return items.flatMap((item, index) => {
    if (item.hidden?.(row as TRow)) return [];
    return [{ ...item, key: item.key ?? `${index}:${String(item.label)}` }];
  });
}

/* ──────────────────────────────── EmptyState ───────────────────────────── */

export interface EmptyStateProps {
  illustration?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  action?: { label: ReactNode; onClick: () => void; testId?: string } | null;
  secondaryAction?: { label: ReactNode; onClick: () => void; testId?: string } | null;
  size?: "sm" | "md" | "lg";
  className?: string;
  style?: CSSProperties;
  testId?: string;
}

const EMPTY_SCALE = {
  sm: { illustration: 24, title: "md", padding: 3 },
  md: { illustration: 40, title: "lg", padding: 5 },
  lg: { illustration: 56, title: "xl", padding: 7 },
} as const;

export function EmptyState({
  illustration,
  title = "暂无数据",
  description,
  action,
  secondaryAction,
  size = "md",
  className,
  style,
  testId,
}: EmptyStateProps) {
  const scale = EMPTY_SCALE[size];
  return (
    <div
      className={cx("fc-empty", className)}
      data-fc="empty-state"
      data-size={size}
      data-testid={testId}
      style={mergeStyle(
        {
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
          gap: v("empty-gap"),
          padding: `var(--fc-empty-padding)`,
          color: v("empty-description-color"),
          minHeight: size === "sm" ? undefined : sp(scale.padding * 4),
          wordBreak: "break-word",
        },
        style
      )}
    >
      <div
        aria-hidden="true"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: scale.illustration,
          height: scale.illustration,
          color: v("empty-illustration-color"),
        }}
      >
        {illustration ?? <Icon name="inbox" size={scale.illustration} strokeWidth={1.2} />}
      </div>
      <div
        style={{
          color: v("empty-title-color"),
          ...font(scale.title, 600),
          lineHeight: "var(--fc-line-height)",
        }}
      >
        {title}
      </div>
      {description ? (
        <div style={{ ...font("md"), color: v("empty-description-color"), maxWidth: "48ch" }}>
          {description}
        </div>
      ) : null}
      {action || secondaryAction ? (
        <div style={{ display: "flex", gap: sp(1), flexWrap: "wrap", justifyContent: "center" }}>
          {action ? (
            <Button variant="primary" size="sm" onClick={action.onClick} testId={action.testId}>
              {action.label}
            </Button>
          ) : null}
          {secondaryAction ? (
            <Button variant="secondary" size="sm" onClick={secondaryAction.onClick} testId={secondaryAction.testId}>
              {secondaryAction.label}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* ─────────────────────────────── LoadingState ──────────────────────────── */

export type LoadingType = "table" | "card" | "list" | "chart" | "full";

export interface LoadingStateProps {
  type?: LoadingType;
  rows?: number;
  /** Column count for `table`; ignored by the other shapes. */
  columns?: number;
  label?: string;
  /** Widget slots pass their declared height so the skeleton cannot jump. */
  minHeight?: number | string;
  className?: string;
  style?: CSSProperties;
  testId?: string;
}

const SHIMMER: CSSProperties = {
  backgroundImage: `linear-gradient(90deg, ${v("skeleton-bg")} 25%, ${v("skeleton-highlight")} 37%, ${v("skeleton-bg")} 63%)`,
  backgroundSize: "400% 100%",
  borderRadius: v("skeleton-radius"),
};

function Block({
  height = 12,
  width = "100%",
  style,
}: {
  height?: number | string;
  width?: number | string;
  style?: CSSProperties;
}) {
  return (
    <div
      data-fc="skeleton-block"
      style={mergeStyle(SHIMMER, { height, width, animation: keyframe("shimmer", "infinite linear") }, style)}
    />
  );
}

export function LoadingState({
  type = "table",
  rows = 5,
  columns = 4,
  label,
  minHeight,
  className,
  style,
  testId,
}: LoadingStateProps) {
  const count = Math.max(1, Math.min(50, Math.round(rows)));

  if (type === "full") {
    return (
      <div
        className={cx("fc-loading", className)}
        data-fc="loading-state"
        data-type="full"
        role="status"
        aria-live="polite"
        data-testid={testId}
        style={mergeStyle(
          {
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: sp(1.5),
            padding: sp(6),
            minHeight: minHeight ?? 160,
            color: v("color-text-muted"),
            ...font("md"),
          },
          style
        )}
      >
        <Icon
          name="spinner"
          size={22}
          color={v("spinner-color")}
          style={{ animation: keyframe("spin", "infinite linear") }}
        />
        <span>{label ?? DEFAULT_LABELS.loading}</span>
      </div>
    );
  }

  if (type === "card") {
    return (
      <div
        className={cx("fc-loading", className)}
        data-fc="loading-state"
        data-type="card"
        role="status"
        aria-live="polite"
        aria-label={label ?? DEFAULT_LABELS.loading}
        data-testid={testId}
        style={mergeStyle(
          {
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
            gap: v("dashboard-gap"),
            minHeight,
          },
          style
        )}
      >
        {Array.from({ length: count }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: skeleton placeholders are positional and stateless
          <div key={index}
            style={{
              border: `1px solid ${v("color-border")}`,
              borderRadius: v("radius"),
              background: v("color-surface"),
              padding: sp(2),
              display: "flex",
              flexDirection: "column",
              gap: sp(1),
              minHeight: minHeight ? undefined : 96,
              height: minHeight ? "100%" : undefined,
            }}
          >
            <Block height={10} width="45%" />
            <Block height={22} width="65%" />
            <Block height={8} width="80%" />
          </div>
        ))}
      </div>
    );
  }

  if (type === "list") {
    return (
      <div
        className={cx("fc-loading", className)}
        data-fc="loading-state"
        data-type="list"
        role="status"
        aria-live="polite"
        aria-label={label ?? DEFAULT_LABELS.loading}
        data-testid={testId}
        style={mergeStyle({ display: "flex", flexDirection: "column", gap: sp(1.5), minHeight }, style)}
      >
        {Array.from({ length: count }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: skeleton placeholders are positional and stateless
          <div key={index} style={{ display: "flex", alignItems: "center", gap: sp(1.5) }}>
            <Block height={32} width={32} style={{ borderRadius: "var(--fc-radius-pill)" }} />
            <div style={{ display: "flex", flexDirection: "column", gap: sp(0.75), flex: 1 }}>
              <Block height={10} width="40%" />
              <Block height={8} width="70%" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (type === "chart") {
    return (
      <div
        className={cx("fc-loading", className)}
        data-fc="loading-state"
        data-type="chart"
        role="status"
        aria-live="polite"
        aria-label={label ?? DEFAULT_LABELS.loading}
        data-testid={testId}
        style={mergeStyle(
          {
            display: "flex",
            alignItems: "flex-end",
            gap: sp(1),
            height: minHeight ?? 180,
            padding: sp(2),
            border: `1px solid ${v("color-border")}`,
            borderRadius: v("radius"),
          },
          style
        )}
      >
        {Array.from({ length: 8 }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: skeleton placeholders are positional and stateless
          <Block key={index}
            height={`${30 + ((index * 37) % 60)}%`}
            width="100%"
            style={{ borderRadius: "var(--fc-radius-sm) var(--fc-radius-sm) 0 0" }}
          />
        ))}
      </div>
    );
  }

  return (
    <div
      className={cx("fc-loading", className)}
      data-fc="loading-state"
      data-type="table"
      role="status"
      aria-live="polite"
      aria-label={label ?? DEFAULT_LABELS.loading}
      data-testid={testId}
      style={mergeStyle(
        {
          border: `1px solid ${v("table-border")}`,
          borderRadius: v("table-radius"),
          overflow: "hidden",
          minHeight,
          background: v("table-bg"),
        },
        style
      )}
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gap: sp(2),
          padding: `var(--fc-table-header-padding-y) var(--fc-table-header-padding-x)`,
          background: v("table-header-bg"),
        }}
      >
        {Array.from({ length: columns }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: skeleton placeholders are positional and stateless
          <Block key={index} height={8} width={index === 0 ? "55%" : "40%"} />
        ))}
      </div>
      {Array.from({ length: count }, (_, rowIndex) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: skeleton placeholders are positional and stateless
        <div key={rowIndex}
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            gap: sp(2),
            padding: `var(--fc-table-cell-padding-y) var(--fc-table-cell-padding-x)`,
            borderTop: `1px solid ${v("row-border")}`,
            minHeight: "var(--fc-table-row-height)",
            alignItems: "center",
          }}
        >
          {Array.from({ length: columns }, (_, columnIndex) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: skeleton placeholders are positional and stateless
            <Block key={columnIndex} height={10} width={columnIndex === 0 ? "70%" : "50%"} />
          ))}
        </div>
      ))}
    </div>
  );
}

/* ──────────────────────────────── ErrorState ───────────────────────────── */

export interface ErrorStateProps {
  message: ReactNode;
  code?: string | number;
  retryable?: boolean;
  details?: ReactNode;
  onRetry?: () => void;
  onDismiss?: () => void;
  compact?: boolean;
  className?: string;
  style?: CSSProperties;
  testId?: string;
  labels?: Pick<CommonLabels, "retry" | "close">;
}

export function ErrorState({
  message,
  code,
  retryable = true,
  details,
  onRetry,
  onDismiss,
  compact = false,
  className,
  style,
  testId,
  labels,
}: ErrorStateProps) {
  return (
    <div
      className={cx("fc-error", className)}
      data-fc="error-state"
      role="alert"
      data-testid={testId}
      style={mergeStyle(
        {
          display: "flex",
          alignItems: "flex-start",
          gap: v("error-gap"),
          padding: compact ? `${sp(1)} ${sp(1.5)}` : "var(--fc-error-padding)",
          background: v("error-bg"),
          border: `1px solid ${v("error-border")}`,
          borderRadius: v("error-radius"),
          color: v("error-color"),
          ...font("md"),
        },
        style
      )}
    >
      <Icon name="alert" size={16} color={v("error-icon-color")} style={{ marginTop: 2 }} />
      <div style={{ display: "flex", flexDirection: "column", gap: 2, flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 500 }}>{message}</div>
        {code !== undefined ? (
          <div style={{ ...font("xs"), opacity: 0.8, fontFamily: v("font-mono") }}>{String(code)}</div>
        ) : null}
        {details ? (
          <details style={{ color: v("error-details-color"), ...font("xs") }}>
            <summary style={{ cursor: "pointer" }}>{DEFAULT_LABELS.details}</summary>
            <pre style={{ margin: `${sp(0.75)} 0 0`, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {details}
            </pre>
          </details>
        ) : null}
      </div>
      <div style={{ display: "flex", gap: sp(0.75), flex: "0 0 auto" }}>
        {retryable && onRetry ? (
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="refresh" size={13} />}
            onClick={onRetry}
            testId={testId ? `${testId}-retry` : undefined}
          >
            {labels?.retry ?? DEFAULT_LABELS.retry}
          </Button>
        ) : null}
        {onDismiss ? (
          <IconButton
            label={labels?.close ?? DEFAULT_LABELS.close}
            icon={<Icon name="close" size={13} />}
            onClick={onDismiss}
            testId={testId ? `${testId}-dismiss` : undefined}
          />
        ) : null}
      </div>
    </div>
  );
}

/* ────────────────────────────── ConfirmDialog ──────────────────────────── */

export interface ConfirmDialogProps {
  open: boolean;
  title?: ReactNode;
  description?: ReactNode;
  confirmLabel?: ReactNode;
  cancelLabel?: ReactNode;
  variant?: "default" | "destructive";
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  icon?: ReactNode;
  /** Optional host copy for the pending state. */
  pendingLabel?: ReactNode;
  className?: string;
  style?: CSSProperties;
  testId?: string;
}

export function ConfirmDialog({
  open,
  title = "确认操作",
  description,
  confirmLabel,
  cancelLabel,
  variant = "default",
  onConfirm,
  onCancel,
  icon,
  pendingLabel,
  className,
  style,
  testId,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!open) setPending(false);
  }, [open]);

  useFocusTrap(panelRef, open, pending ? undefined : onCancel, confirmRef);

  if (!open) return null;

  const run = async () => {
    try {
      setPending(true);
      await onConfirm();
    } finally {
      setPending(false);
    }
  };

  return (
    <Portal>
      <MotionStyles />
      <div
        data-fc="confirm-overlay"
        data-testid={testId ? `${testId}-overlay` : undefined}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !pending) onCancel();
        }}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: v("z-dialog"),
          background: v("color-overlay"),
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: sp(2),
          animation: keyframe("fade-in"),
        }}
      >
        <div
          ref={panelRef}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={description ? descId : undefined}
          tabIndex={-1}
          className={cx("fc-confirm", className)}
          data-fc="confirm-dialog"
          data-testid={testId}
          data-variant={variant}
          style={mergeStyle(
            {
              width: "min(420px, 100%)",
              background: v("confirm-bg"),
              border: `1px solid ${v("confirm-border")}`,
              borderRadius: v("confirm-radius"),
              padding: v("confirm-padding"),
              boxShadow: v("dialog-shadow"),
              display: "flex",
              flexDirection: "column",
              gap: v("dialog-gap"),
              animation: keyframe("scale-in"),
            },
            style
          )}
        >
          <div style={{ display: "flex", gap: sp(1.5), alignItems: "flex-start" }}>
            {icon ?? (
              <Icon
                name="alert"
                size={18}
                color={variant === "destructive" ? v("color-destructive") : v("color-warning")}
                style={{ marginTop: 2 }}
              />
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: sp(0.75) }}>
              <div id={titleId} style={{ color: v("confirm-title-color"), ...font("lg", 600) }}>
                {title}
              </div>
              {description ? (
                <div id={descId} style={{ color: v("confirm-desc-color"), ...font("md") }}>
                  {description}
                </div>
              ) : null}
            </div>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: v("dialog-footer-gap") }}>
            <Button
              variant="secondary"
              onClick={onCancel}
              disabled={pending}
              testId={testId ? `${testId}-cancel` : undefined}
            >
              {cancelLabel ?? DEFAULT_LABELS.cancel}
            </Button>
            <Button
              ref={confirmRef as never}
              variant={variant === "destructive" ? "destructive" : "primary"}
              loading={pending}
              onClick={() => void run()}
              testId={testId ? `${testId}-confirm` : undefined}
              style={
                variant === "destructive"
                  ? {
                      background: v("confirm-destructive-bg"),
                      color: v("confirm-destructive-fg"),
                    }
                  : undefined
              }
            >
              {pending ? (pendingLabel ?? "处理中…") : (confirmLabel ?? DEFAULT_LABELS.confirm)}
            </Button>
          </div>
        </div>
      </div>
    </Portal>
  );
}

/* ──────────────────────────────── ActionMenu ───────────────────────────── */

export interface ActionMenuProps<TRow = unknown> {
  items: readonly ActionItem<TRow>[];
  row?: TRow;
  /** Accessible name of the trigger. */
  label?: string;
  trigger?: ReactNode;
  align?: "start" | "end";
  placement?: "bottom" | "top";
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  testId?: string;
  /** Controlled open state; omit to let the menu own it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

interface AnchorRect {
  top: number;
  left: number;
  minWidth: number;
}

function useAnchor(open: boolean, triggerRef: React.RefObject<HTMLElement | null>, align: "start" | "end", placement: "bottom" | "top"): AnchorRect {
  const [rect, setRect] = useState<AnchorRect>({ top: 0, left: 0, minWidth: 0 });

  useEffect(() => {
    if (!open) return;
    const measure = () => {
      const node = triggerRef.current;
      if (!node) return;
      const box = node.getBoundingClientRect();
      const menuWidth = 180;
      const left =
        align === "end" ? Math.max(8, box.right - menuWidth) : Math.min(box.left, window.innerWidth - menuWidth - 8);
      const top = placement === "top" ? Math.max(8, box.top - 8) : box.bottom + 6;
      setRect({ top, left, minWidth: Math.max(menuWidth, box.width) });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, align, placement, triggerRef]);

  return rect;
}

interface MenuRowProps {
  label: ReactNode;
  icon?: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  active: boolean;
  confirming: boolean;
  pending: boolean;
  onHover: () => void;
  onActivate: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  confirmLabel: ReactNode;
  cancelLabel: ReactNode;
  testId?: string;
}

function MenuRow({
  label,
  icon,
  destructive,
  disabled,
  active,
  confirming,
  pending,
  onHover,
  onActivate,
  onConfirm,
  onCancel,
  confirmLabel,
  cancelLabel,
  testId,
}: MenuRowProps) {
  const [hovered, hoverHandlers] = useHover(disabled);
  const [focused, focusHandlers] = useFocus();
  const color = destructive ? v("menu-item-destructive-color") : v("menu-item-color");

  if (confirming) {
    return (
      <div
        data-fc="menu-confirm"
        style={{
          display: "flex",
          alignItems: "center",
          gap: sp(0.75),
          padding: `var(--fc-menu-item-padding-y) var(--fc-menu-item-padding-x)`,
        }}
      >
        <span style={{ ...font("sm", 500), color: v("menu-item-color"), flex: 1, whiteSpace: "nowrap" }}>
          {label}?
        </span>
        <Button
          size="sm"
          variant="destructive"
          loading={pending}
          onClick={onConfirm}
          testId={testId ? `${testId}-confirm` : undefined}
        >
          {confirmLabel}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} testId={testId ? `${testId}-cancel` : undefined}>
          {cancelLabel}
        </Button>
      </div>
    );
  }

  return (
    <div
      role="menuitem"
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      data-fc="menu-item"
      data-active={active || undefined}
      data-destructive={destructive || undefined}
      data-testid={testId}
      onMouseEnter={hoverHandlers.onMouseEnter}
      onMouseLeave={hoverHandlers.onMouseLeave}
      onMouseMove={onHover}
      onClick={() => {
        if (!disabled) onActivate();
      }}
      onFocus={focusHandlers.onFocus}
      onBlur={focusHandlers.onBlur}
      style={{
        display: "flex",
        alignItems: "center",
        gap: sp(1),
        padding: `var(--fc-menu-item-padding-y) var(--fc-menu-item-padding-x)`,
        borderRadius: v("radius-sm"),
        color: disabled ? v("menu-item-disabled-color") : color,
        background: active || hovered ? v("menu-item-hover-bg") : "transparent",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.6 : 1,
        whiteSpace: "nowrap",
        outline: "none",
        ...font("sm"),
        ...(focused || active ? { boxShadow: v("focus-ring") } : null),
      }}
    >
      {icon ? <span style={{ display: "flex", width: 14, height: 14 }}>{icon}</span> : null}
      <span style={{ flex: 1 }}>{label}</span>
    </div>
  );
}

export function ActionMenu<TRow = unknown>({
  items,
  row,
  label = DEFAULT_LABELS.more,
  trigger,
  align = "end",
  placement = "bottom",
  disabled = false,
  className,
  style,
  testId,
  open: controlledOpen,
  onOpenChange,
}: ActionMenuProps<TRow>) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;
  const [activeIndex, setActiveIndex] = useState(-1);
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const anchor = useAnchor(open, triggerRef, align, placement);
  const actions = useMemo(() => visibleActions(items, row), [items, row]);

  const setOpenState = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
      if (!next) {
        setActiveIndex(-1);
        setConfirmingKey(null);
      }
    },
    [isControlled, onOpenChange]
  );

  useClickOutside(
    menuRef,
    (event) => {
      if (triggerRef.current?.contains(event.target as Node)) return;
      setOpenState(false);
    },
    open
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpenState(false);
        triggerRef.current?.focus();
        return;
      }
      if (event.key === "Tab") {
        setOpenState(false);
        return;
      }
      if (confirmingKey) return;
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        setActiveIndex((current) => nextMenuIndex(current, actions.length, event.key));
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        if (activeIndex < 0) return;
        const item = actions[activeIndex];
        if (!item || item.disabled) return;
        event.preventDefault();
        activate(item);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  });

  useEffect(() => {
    if (!open) return;
    const node = menuRef.current;
    if (!node) return;
    const target = getFocusable(node)[0];
    target?.focus();
  }, [open]);

  const activate = (item: ActionItem<TRow> & { key: string }) => {
    if (item.confirm) {
      setConfirmingKey(item.key);
      return;
    }
    void Promise.resolve(item.onClick(row as TRow)).then(() => setOpenState(false));
  };

  const confirm = async (item: ActionItem<TRow> & { key: string }) => {
    try {
      setPendingKey(item.key);
      await item.onClick(row as TRow);
      setOpenState(false);
    } finally {
      setPendingKey(null);
    }
  };

  if (actions.length === 0) return null;

  return (
    <div className={cx("fc-menu-anchor", className)} style={mergeStyle({ display: "inline-flex" }, style)} data-testid={testId}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={() => setOpenState(!open)}
        data-fc="menu-trigger"
        data-testid={testId ? `${testId}-trigger` : undefined}
        style={{
          ...CONTROL_RESET,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: "var(--fc-control-height-sm)",
          height: "var(--fc-control-height-sm)",
          borderRadius: v("radius-sm"),
          border: "1px solid transparent",
          background: open ? v("color-surface-hover") : "transparent",
          color: v("color-text-muted"),
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled ? 0.5 : 1,
        }}
      >
        {trigger ?? <Icon name="more" />}
      </button>
      {open ? (
        <Portal>
          <MotionStyles />
          <div
            ref={menuRef}
            role="menu"
            aria-label={label}
            data-fc="menu"
            data-testid={testId ? `${testId}-menu` : undefined}
            style={{
              position: "fixed",
              top: anchor.top,
              left: anchor.left,
              minWidth: anchor.minWidth,
              maxWidth: `calc(100vw - ${sp(2)})`,
              zIndex: v("z-menu"),
              background: v("menu-bg"),
              border: `1px solid ${v("menu-border")}`,
              borderRadius: v("menu-radius"),
              boxShadow: v("menu-shadow"),
              padding: `var(--fc-menu-padding-y)`,
              display: "flex",
              flexDirection: "column",
              gap: v("menu-item-gap"),
              animation: keyframe("scale-in"),
            }}
          >
            {actions.map((item, index) => (
              <div key={item.key}>
                {item.divider ? (
                  <div
                    role="separator"
                    style={{ height: 1, background: v("menu-divider"), margin: `${sp(0.5)} 0` }}
                  />
                ) : null}
                <MenuRow
                  label={item.label}
                  icon={item.icon}
                  destructive={item.variant === "destructive"}
                  disabled={item.disabled}
                  active={index === activeIndex}
                  confirming={confirmingKey === item.key}
                  pending={pendingKey === item.key}
                  onHover={() => setActiveIndex(index)}
                  onActivate={() => activate(item)}
                  onConfirm={() => void confirm(item)}
                  onCancel={() => setConfirmingKey(null)}
                  confirmLabel={DEFAULT_LABELS.confirm}
                  cancelLabel={DEFAULT_LABELS.cancel}
                  testId={item.testId ?? (testId ? `${testId}-item-${index}` : undefined)}
                />
              </div>
            ))}
          </div>
        </Portal>
      ) : null}
    </div>
  );
}

/* ─────────────────────────────── BulkActionBar ─────────────────────────── */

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
  style?: CSSProperties;
  testId?: string;
}

export function BulkActionBar<TRow = unknown>({
  selectedCount,
  selectedIds = [],
  selectedRows = [],
  items,
  onClearSelection,
  labels,
  className,
  style,
  testId,
}: BulkActionBarProps<TRow>) {
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const actions = useMemo(() => visibleActions(items), [items]);

  useEffect(() => {
    if (selectedCount === 0) {
      setConfirmingKey(null);
      setPendingKey(null);
    }
  }, [selectedCount]);

  if (selectedCount <= 0) return null;

  const target: BulkTarget<TRow> = { ids: selectedIds, rows: selectedRows };

  const activate = (item: ActionItem<BulkTarget<TRow>> & { key: string }) => {
    if (item.confirm) {
      setConfirmingKey(item.key);
      return;
    }
    void item.onClick(target);
  };

  const confirm = async (item: ActionItem<BulkTarget<TRow>> & { key: string }) => {
    try {
      setPendingKey(item.key);
      await item.onClick(target);
      setConfirmingKey(null);
    } finally {
      setPendingKey(null);
    }
  };

  return (
    <Portal>
      <MotionStyles />
      <div
        role="region"
        aria-label={formatSelectedCount(selectedCount, labels?.count)}
        data-fc="bulk-bar"
        data-testid={testId}
        className={cx("fc-bulk", className)}
        style={mergeStyle(
          {
            position: "fixed",
            left: "50%",
            bottom: sp(2),
            transform: "translateX(-50%)",
            zIndex: v("z-bulk"),
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: v("bulk-bar-gap"),
            maxWidth: "calc(100vw - 32px)",
            padding: v("bulk-bar-padding"),
            background: v("bulk-bar-bg"),
            border: `1px solid ${v("bulk-bar-border")}`,
            borderRadius: v("bulk-bar-radius"),
            boxShadow: v("bulk-bar-shadow"),
            color: v("bulk-bar-color"),
            animation: keyframe("slide-up"),
          },
          style
        )}
      >
        <span style={{ ...font("sm", 500), color: v("bulk-bar-count-color"), whiteSpace: "nowrap" }}>
          {formatSelectedCount(selectedCount, labels?.count)}
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: sp(0.75), flexWrap: "wrap" }}>
          {actions.map((item) => {
            const confirming = confirmingKey === item.key;
            if (confirming) {
              return (
                <span key={item.key} style={{ display: "inline-flex", alignItems: "center", gap: sp(0.5) }}>
                  <Button
                    size="sm"
                    variant="destructive"
                    loading={pendingKey === item.key}
                    onClick={() => void confirm(item)}
                    testId={testId ? `${testId}-${item.key}-confirm` : undefined}
                  >
                    {labels?.confirm ?? DEFAULT_LABELS.confirm}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmingKey(null)}
                    testId={testId ? `${testId}-${item.key}-cancel` : undefined}
                  >
                    {labels?.cancel ?? DEFAULT_LABELS.cancel}
                  </Button>
                </span>
              );
            }
            return (
              <Button
                key={item.key}
                size="sm"
                variant={item.variant === "destructive" ? "destructive" : "secondary"}
                disabled={item.disabled}
                icon={item.icon}
                onClick={() => activate(item)}
                testId={item.testId ?? (testId ? `${testId}-${item.key}` : undefined)}
              >
                {item.label}
              </Button>
            );
          })}
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="close" size={12} />}
            onClick={onClearSelection}
            testId={testId ? `${testId}-clear` : undefined}
          >
            {labels?.clearSelection ?? DEFAULT_LABELS.clearSelection}
          </Button>
        </div>
      </div>
    </Portal>
  );
}
