// Chat ability headless-ish Thread primitive (ADR-0038): pure rendering, the
// host owns data fetching, auth, tenancy, routing and persistence.
import type { ReactNode } from "react";

export interface ChatThreadMessage {
  id?: string;
  role?: "user" | "assistant" | "system" | string;
  content?: ReactNode;
  name?: string;
  createdAt?: string;
}

export interface ThreadProps {
  messages?: ChatThreadMessage[];
  loading?: boolean;
  loadingLabel?: string;
  emptyLabel?: string;
  renderMessage?: (message: ChatThreadMessage, index: number) => ReactNode;
  className?: string;
}

export function Thread({
  messages = [],
  loading = false,
  loadingLabel = "加载中…",
  emptyLabel = "暂无消息",
  renderMessage,
  className = "",
}: ThreadProps) {
  if (loading) {
    return (
      <div data-testid="chat-thread-loading" className={`text-xs text-slate-500 ${className}`}>
        {loadingLabel}
      </div>
    );
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    return (
      <div data-testid="chat-thread-empty" className={`text-xs text-slate-500 ${className}`}>
        {emptyLabel}
      </div>
    );
  }
  return (
    <ol data-testid="chat-thread" className={`space-y-2 ${className}`}>
      {messages.map((message, index) => {
        const role = message.role || "assistant";
        return (
          <li
            key={message.id ?? `${role}-${index}`}
            data-testid={`chat-thread-message-${index}`}
            data-role={role}
            className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800"
          >
            {renderMessage ? (
              renderMessage(message, index)
            ) : (
              <>
                <span className="mr-2 text-xs font-medium text-slate-500">
                  {message.name || (role === "user" ? "用户" : role === "system" ? "系统" : "助手")}
                </span>
                <span>{message.content}</span>
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}
