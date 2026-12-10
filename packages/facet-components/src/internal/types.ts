/**
 * Shared contract types. These are the nouns every paradigm component speaks:
 * an action (row or bulk), an empty/error configuration, a confirm prompt.
 * Keeping them in one place is what lets `DataTable`, `ActionMenu`,
 * `BulkActionBar` and `MasterDetail` compose without adapters.
 */

import type { ReactNode } from "react";

export type ActionVariant = "default" | "destructive";

/** Copy overrides for the confirmation step of a destructive action. */
export interface ConfirmConfig {
  title?: ReactNode;
  description?: ReactNode;
  confirmLabel?: ReactNode;
  cancelLabel?: ReactNode;
}

/**
 * One actionable entry. `confirm` may be `true` (use the default copy) or an
 * object with host copy — either way the handler only fires after confirmation.
 */
export interface ActionItem<TRow = unknown> {
  /** Stable identity for React; falls back to `label`. */
  key?: string;
  label: ReactNode;
  icon?: ReactNode;
  variant?: ActionVariant;
  disabled?: boolean;
  confirm?: boolean | ConfirmConfig;
  onClick: (row: TRow) => void | Promise<void>;
  /** Render a separator above this entry. */
  divider?: boolean;
  hidden?: (row: TRow) => boolean;
  /** Appended to the host's `data-testid` prefix. */
  testId?: string;
}

/** Themed empty-slot description used by tables, widgets and detail panes. */
export interface EmptyStateConfig {
  illustration?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  action?: { label: ReactNode; onClick: () => void } | null;
  secondaryAction?: { label: ReactNode; onClick: () => void } | null;
}

export interface ErrorStateConfig {
  message: ReactNode;
  code?: string | number;
  retryable?: boolean;
  details?: ReactNode;
  onRetry?: () => void;
  onDismiss?: () => void;
}

/** What a bulk action receives: the ids, and the rows behind them. */
export interface BulkTarget<TRow = unknown> {
  ids: string[];
  rows: TRow[];
}

export type ControlSize = "sm" | "md" | "lg";
export type DialogSize = "sm" | "md" | "lg" | "xl" | "full";

/** Localised copy a host may override; defaults are Chinese, as the family is. */
export interface CommonLabels {
  confirm?: string;
  cancel?: string;
  clear?: string;
  close?: string;
  retry?: string;
  loading?: string;
}
