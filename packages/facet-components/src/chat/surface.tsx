/**
 * `<ChatSurface>` — the FACET conversation surface wrapper.
 *
 *   import { ChatSurface } from "@finddatatechnology/facet-components/chat";
 *
 * It wraps the one chosen rendering upstream (`@finddatatechnology/chat-kit`,
 * optional peer) so pages never import the library directly, and it is the ONE
 * place that applies `src/chat/contract.mjs`:
 *   - two or more consecutive tool calls collapse into one `<details>` trace
 *     whose status is `error > running > done` (a failed call is never hidden);
 *   - an approval request has exactly one terminal answer (a second click,
 *     even in the same tick, is rejected by the contract and the card locks).
 *
 * Appearance is token-only: every colour references a `--fc-*` variable, so a
 * colour-scheme switch repaints the surface without re-mounting it.
 */

import { Fragment, useMemo, useRef, useState, type CSSProperties } from "react";
import { MessageBubble } from "@finddatatechnology/chat-kit";

import {
  answerApproval,
  createApproval,
  groupToolCalls,
  isTerminal,
  toolGroupStatus,
} from "./contract.mjs";
import type { ApprovalRecord, ApprovalState, ToolCallLike, ToolGroup } from "./contract.mjs";

export type ToolStatus = "running" | "done" | "error";

export interface ChatUserTextItem {
  kind: "user-text";
  id?: string;
  text: string;
}

export interface ChatAssistantTextItem {
  kind: "text";
  id?: string;
  text: string;
}

export interface ChatErrorItem {
  kind: "error";
  id?: string;
  message: string;
}

export interface ChatToolCallItem extends ToolCallLike {
  kind: "tool-call";
  name: string;
  status?: ToolStatus;
  detail?: string;
}

export interface ChatApprovalItem {
  kind: "approval";
  id: string;
  title: string;
  detail?: string | null;
  expiresAt?: number | null;
}

export type ChatSurfaceItem =
  | ChatUserTextItem
  | ChatAssistantTextItem
  | ChatErrorItem
  | ChatToolCallItem
  | ChatApprovalItem;

export interface ChatSurfaceLabels {
  empty: string;
  approve: string;
  deny: string;
  approvalState: Record<ApprovalState, string>;
  toolState: Record<ToolStatus, string>;
  toolGroup: (count: number) => string;
  errorPrefix: string;
}

const DEFAULT_LABELS: ChatSurfaceLabels = {
  empty: "暂无对话",
  approve: "确认",
  deny: "拒绝",
  approvalState: {
    pending: "待确认",
    approved: "已确认",
    denied: "已拒绝",
    expired: "已过期",
  },
  toolState: {
    running: "运行中",
    done: "完成",
    error: "失败",
  },
  toolGroup: (count) => `${count} 次工具调用`,
  errorPrefix: "出错了",
};

export interface ChatSurfaceProps {
  items?: readonly ChatSurfaceItem[];
  /** Fires once per approval with its terminal state (contract-enforced). */
  onApprovalAnswer?: (id: string, state: ApprovalState) => void;
  labels?: Partial<ChatSurfaceLabels>;
  className?: string;
  style?: CSSProperties;
  testId?: string;
  ariaLabel?: string;
}

const STATUS_COLOR: Record<ToolStatus, string> = {
  running: "var(--fc-color-text-muted, inherit)",
  done: "var(--fc-color-success, inherit)",
  error: "var(--fc-color-destructive, inherit)",
};

type GroupedItem = Exclude<ChatSurfaceItem, ChatToolCallItem> | ToolCallItemOrGroup;
type ToolCallItemOrGroup = (ChatToolCallItem & { kind: "tool-call" }) | ToolGroup;

function normaliseStatus(status: unknown): ToolStatus {
  return status === "running" || status === "error" ? status : "done";
}

function ApprovalCard({
  item,
  labels,
  onAnswer,
}: {
  item: ChatApprovalItem;
  labels: ChatSurfaceLabels;
  onAnswer?: (id: string, state: ApprovalState) => void;
}) {
  const [approval, setApproval] = useState<ApprovalRecord>(() =>
    createApproval({
      id: item.id,
      title: item.title,
      detail: item.detail ?? null,
      expiresAt: item.expiresAt ?? null,
    })
  );
  // The contract, not the rendered button, is the authority: two clicks in the
  // same tick both reach the handler before React can disable the button.
  const currentRef = useRef(approval);
  currentRef.current = approval;
  const terminal = isTerminal(approval);

  const respond = (choice: "approved" | "denied") => {
    const current = currentRef.current;
    if (isTerminal(current)) return;
    let next: ApprovalRecord;
    try {
      next = answerApproval(current, choice);
    } catch {
      return; // APPROVAL_ALREADY_ANSWERED / unknown answer: lock, don't flip
    }
    currentRef.current = next;
    setApproval(next);
    onAnswer?.(item.id, next.state);
  };

  return (
    <div
      data-testid="facet-chat-approval"
      data-approval-id={item.id}
      data-state={approval.state}
      style={{
        border: "1px solid var(--fc-color-border, currentColor)",
        borderRadius: "var(--fc-radius-md, 8px)",
        background: "var(--fc-color-surface-raised, transparent)",
        color: "var(--fc-color-text, inherit)",
        padding: "10px 12px",
        margin: "8px 0",
      }}
    >
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", justifyContent: "space-between" }}>
        <strong>{item.title}</strong>
        <span data-testid="facet-chat-approval-state" style={{ fontSize: 12, color: "var(--fc-color-text-muted, inherit)" }}>
          {labels.approvalState[approval.state]}
        </span>
      </div>
      {item.detail ? <p style={{ margin: "6px 0 0", fontSize: 13 }}>{item.detail}</p> : null}
      {!terminal ? (
        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <button
            type="button"
            data-testid="facet-chat-approval-approve"
            onClick={() => respond("approved")}
            style={{
              border: "1px solid var(--fc-color-primary, currentColor)",
              background: "var(--fc-color-primary, transparent)",
              color: "var(--fc-color-on-primary, inherit)",
              borderRadius: "var(--fc-radius-sm, 6px)",
              padding: "4px 12px",
              cursor: "pointer",
            }}
          >
            {labels.approve}
          </button>
          <button
            type="button"
            data-testid="facet-chat-approval-deny"
            onClick={() => respond("denied")}
            style={{
              border: "1px solid var(--fc-color-border, currentColor)",
              background: "transparent",
              color: "var(--fc-color-text, inherit)",
              borderRadius: "var(--fc-radius-sm, 6px)",
              padding: "4px 12px",
              cursor: "pointer",
            }}
          >
            {labels.deny}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ToolRow({ call, labels }: { call: ChatToolCallItem; labels: ChatSurfaceLabels }) {
  const status = normaliseStatus(call.status);
  return (
    <div
      data-testid="facet-chat-tool-call"
      data-status={status}
      style={{ display: "flex", gap: 6, alignItems: "baseline", fontSize: 13, margin: "3px 0" }}
    >
      <code style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}>{call.name}</code>
      {call.detail ? <span style={{ color: "var(--fc-color-text-muted, inherit)" }}>· {call.detail}</span> : null}
      <span style={{ fontSize: 12, color: STATUS_COLOR[status] }}>{labels.toolState[status]}</span>
    </div>
  );
}

function ToolGroupBlock({ group, labels }: { group: ToolGroup; labels: ChatSurfaceLabels }) {
  const status = normaliseStatus(toolGroupStatus(group));
  return (
    <details
      data-testid="facet-chat-tool-group"
      data-status={status}
      open={!group.collapsedByDefault}
      style={{
        border: "1px solid var(--fc-color-border, currentColor)",
        borderRadius: "var(--fc-radius-sm, 6px)",
        padding: "6px 10px",
        margin: "6px 0",
      }}
    >
      <summary data-testid="facet-chat-tool-group-summary" style={{ cursor: "pointer", fontSize: 13 }}>
        {labels.toolGroup(group.calls.length)}{" "}
        <span style={{ color: STATUS_COLOR[status] }}>· {labels.toolState[status]}</span>
      </summary>
      <div style={{ marginTop: 6 }}>
        {group.calls.map((call, index) => (
          <ToolRow
            key={(call as ChatToolCallItem).id ?? `${call.name ?? "tool"}:${index}`}
            call={call as ChatToolCallItem}
            labels={labels}
          />
        ))}
      </div>
    </details>
  );
}

export function ChatSurface({
  items = [],
  onApprovalAnswer,
  labels: labelOverrides,
  className,
  style,
  testId = "facet-chat-surface",
  ariaLabel = "会话",
}: ChatSurfaceProps) {
  const labels: ChatSurfaceLabels = {
    ...DEFAULT_LABELS,
    ...labelOverrides,
    approvalState: { ...DEFAULT_LABELS.approvalState, ...labelOverrides?.approvalState },
    toolState: { ...DEFAULT_LABELS.toolState, ...labelOverrides?.toolState },
  };

  const grouped = useMemo(
    () => groupToolCalls(items as unknown as ToolCallLike[]) as unknown as GroupedItem[],
    [items]
  );

  if (grouped.length === 0) {
    return (
      <div
        className={className}
        style={style}
        data-testid={testId}
        data-chat-surface={items.length === 0 ? "empty" : "ready"}
        role="log"
        aria-label={ariaLabel}
      >
        <div data-testid="facet-chat-empty" style={{ color: "var(--fc-color-text-muted, inherit)", fontSize: 13 }}>
          {labels.empty}
        </div>
      </div>
    );
  }

  return (
    <div
      className={className}
      style={style}
      data-testid={testId}
      data-chat-surface="tokens"
      role="log"
      aria-label={ariaLabel}
    >
      {grouped.map((entry, index) => {
        if (entry.kind === "tool-group") {
          const group = entry as ToolGroup;
          // biome-ignore lint/suspicious/noArrayIndexKey: 工具组是流式追加的，位置即出现顺序；契约里 ToolGroup 只有 calls/summary 没有稳定 id，用索引做 key 不会让状态错位。
          return <ToolGroupBlock key={`group:${index}`} group={group} labels={labels} />;
        }
        const item = entry as ChatSurfaceItem;
        if (item.kind === "tool-call") {
          return <ToolRow key={item.id ?? `tool:${index}`} call={item} labels={labels} />;
        }
        if (item.kind === "approval") {
          return <ApprovalCard key={item.id} item={item} labels={labels} onAnswer={onApprovalAnswer} />;
        }
        if (item.kind === "error") {
          return (
            <div
              key={item.id ?? `error:${index}`}
              data-testid="facet-chat-error"
              role="alert"
              style={{ color: "var(--fc-color-destructive, inherit)", fontSize: 13, margin: "6px 0" }}
            >
              {labels.errorPrefix}：{item.message}
            </div>
          );
        }
        const role = item.kind === "user-text" ? "user" : "assistant";
        return (
          <Fragment key={item.id ?? `${item.kind}:${index}`}>
            <MessageBubble role={role}>
              <span style={{ whiteSpace: "pre-wrap" }}>{item.text}</span>
            </MessageBubble>
          </Fragment>
        );
      })}
    </div>
  );
}
