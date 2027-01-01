// Chat ability composite panel (ADR-0038): sessions sidebar + Thread + composer
// shell. All data and callbacks are injected by the host; no network or
// pack-private state lives here.
import { useState, type ReactNode } from "react";
import { Thread, type ChatThreadMessage } from "./Thread";

export interface ChatPanelSession {
  id: string;
  title?: string;
  updatedAt?: string;
  pinned?: boolean;
}

export interface ChatPanelProps {
  title?: string;
  sessions?: ChatPanelSession[];
  activeSessionId?: string;
  onSelectSession?: (id: string) => void;
  onOpenSession?: (id: string) => void;
  onNewSession?: () => void;
  newLabel?: string;
  openLabel?: string;
  emptyLabel?: string;
  loading?: boolean;
  loadingLabel?: string;
  error?: string;
  messages?: ChatThreadMessage[];
  showThread?: boolean;
  threadLoading?: boolean;
  threadEmptyLabel?: string;
  onSend?: (text: string) => void;
  placeholder?: string;
  sendLabel?: string;
  children?: ReactNode;
  className?: string;
}

export function ChatPanel({
  title = "对话",
  sessions,
  activeSessionId,
  onSelectSession,
  onOpenSession,
  onNewSession,
  newLabel = "新对话",
  openLabel = "打开",
  emptyLabel = "暂无会话",
  loading = false,
  loadingLabel = "加载中…",
  error,
  messages,
  showThread = false,
  threadLoading = false,
  threadEmptyLabel = "暂无消息",
  onSend,
  placeholder = "输入消息…",
  sendLabel = "发送",
  children,
  className = "",
}: ChatPanelProps) {
  const [draft, setDraft] = useState("");
  const showList = Array.isArray(sessions);
  const showThreadArea = showThread || messages !== undefined;

  function handleSubmit(event: { preventDefault: () => void }) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !onSend) return;
    onSend(text);
    setDraft("");
  }

  return (
    <section data-testid="chat-panel" className={`rounded-lg border border-slate-200 bg-white p-3 ${className}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        {onNewSession ? (
          <button
            type="button"
            data-testid="chat-panel-new"
            onClick={onNewSession}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-700"
          >
            {newLabel}
          </button>
        ) : null}
      </div>

      {error ? (
        <div role="alert" data-testid="chat-panel-error" className="mt-2 rounded-md bg-red-50 px-2 py-1 text-xs text-red-700">
          {error}
        </div>
      ) : null}

      {showList ? (
        <div className="mt-2">
          {loading ? (
            <div data-testid="chat-panel-loading" className="text-xs text-slate-500">
              {loadingLabel}
            </div>
          ) : sessions.length === 0 ? (
            <div data-testid="chat-panel-empty" className="text-xs text-slate-500">
              {emptyLabel}
            </div>
          ) : (
            <ul data-testid="chat-sessions-list" className="space-y-1">
              {sessions.map((session) => (
                <li
                  key={session.id}
                  data-testid={`chat-session-${session.id}`}
                  data-active={session.id === activeSessionId ? "true" : "false"}
                  className="flex items-center justify-between gap-2 rounded-md border border-slate-200 px-2 py-1 text-xs"
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left text-slate-800"
                    onClick={() => {
                      if (onSelectSession) onSelectSession(session.id);
                      else if (onOpenSession) onOpenSession(session.id);
                    }}
                  >
                    {session.pinned ? "★ " : ""}
                    {session.title || "未命名对话"}
                  </button>
                  {onOpenSession ? (
                    <button
                      type="button"
                      data-testid={`chat-session-open-${session.id}`}
                      onClick={() => onOpenSession(session.id)}
                      className="shrink-0 text-slate-500 underline"
                    >
                      {openLabel}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {showThreadArea ? (
        <div className="mt-3">
          <Thread
            messages={messages}
            loading={threadLoading}
            loadingLabel={loadingLabel}
            emptyLabel={threadEmptyLabel}
          />
        </div>
      ) : null}

      {children ? <div className="mt-3">{children}</div> : null}

      {onSend ? (
        <form data-testid="chat-panel-composer" onSubmit={handleSubmit} className="mt-3 flex gap-2">
          <input
            data-testid="chat-panel-input"
            value={draft}
            placeholder={placeholder}
            onChange={(event) => setDraft(event.target.value)}
            className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 text-sm"
          />
          <button
            type="submit"
            data-testid="chat-panel-send"
            className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-700"
          >
            {sendLabel}
          </button>
        </form>
      ) : null}
    </section>
  );
}
