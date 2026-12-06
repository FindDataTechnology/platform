// ChatHeader — the session header chrome, driven by an injected slice.
//
// Same rule as Composer: the component never reads a host store. The host (or
// its store-backed wrapper) passes the active session's title, the read-only
// runtime label, the bound cluster and callbacks. With no title there is no
// active session, so nothing renders.
//
// Debounce lives with the host: Enter or blur commits here, and a host that
// wants keystroke debouncing calls the same `onRename`.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

export interface ChatHeaderSlice {
  /** Active session title. Empty/undefined hides the header. */
  title?: string | null;
  /** Read-only runtime label (agent preset / model). */
  presetLabel?: string;
}

export interface ChatHeaderCluster {
  name: string;
  /** Tooltip; falls back to `name`. */
  title?: string;
}

export interface ChatHeaderLabels {
  editTitle?: string;
  rename?: string;
  cancel?: string;
  sessionActions?: string;
}

export interface ChatHeaderProps {
  slice: ChatHeaderSlice;
  boundCluster?: ChatHeaderCluster | null;
  onRename?: (title: string) => void;
  onOpenMenu?: () => void;
  /** Host-owned controls (assistant picker, file button…). */
  actions?: ReactNode;
  labels?: ChatHeaderLabels;
  className?: string;
}

export function ChatHeader({
  slice,
  boundCluster,
  onRename,
  onOpenMenu,
  actions,
  labels,
  className = "",
}: ChatHeaderProps) {
  const title = slice.title?.trim() ? slice.title : null;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title ?? "");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(title ?? "");
    setEditing(false);
  }, [title]);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  if (!title) return null;

  const commit = () => {
    const next = draft.trim();
    setEditing(false);
    if (next && next !== title) onRename?.(next);
    else setDraft(title);
  };
  const cancel = () => {
    setDraft(title);
    setEditing(false);
  };

  return (
    <header data-testid="chat-header" className={`fd-chat-header ${className}`.trim()}>
      <div className="fd-chat-header-title">
        {editing ? (
          <>
            <input
              ref={inputRef}
              type="text"
              value={draft}
              maxLength={200}
              data-testid="chat-header-title-input"
              aria-label={labels?.rename ?? "rename session"}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancel();
                }
              }}
            />
            <button
              type="button"
              data-testid="chat-header-title-confirm"
              aria-label={labels?.rename ?? "rename session"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={commit}
            >
              ✓
            </button>
            <button
              type="button"
              data-testid="chat-header-title-cancel"
              aria-label={labels?.cancel ?? "cancel"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={cancel}
            >
              ✕
            </button>
          </>
        ) : (
          <button
            type="button"
            data-testid="chat-header-title"
            aria-label={labels?.editTitle ?? "edit title"}
            onClick={() => setEditing(true)}
          >
            <span>{title}</span>
            <span aria-hidden="true">✎</span>
          </button>
        )}
      </div>

      <div className="fd-chat-header-actions">
        {boundCluster && (
          <span data-testid="chat-header-cluster" title={boundCluster.title ?? boundCluster.name}>
            {boundCluster.name}
          </span>
        )}
        {slice.presetLabel && <span data-testid="agent-preset-label">{slice.presetLabel}</span>}
        {actions}
        {onOpenMenu && (
          <button
            type="button"
            data-testid="chat-header-overflow"
            aria-label={labels?.sessionActions ?? "session actions"}
            aria-haspopup="menu"
            onClick={onOpenMenu}
          >
            ⋯
          </button>
        )}
      </div>
    </header>
  );
}
