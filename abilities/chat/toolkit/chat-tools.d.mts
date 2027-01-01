export interface ChatSessionSummary {
  id: string;
  title?: string;
  updatedAt?: string;
  createdAt?: string;
  pinned?: boolean;
  [key: string]: unknown;
}

export interface ChatSessionsResponse {
  sessions: ChatSessionSummary[];
  current?: string | null;
}

export interface ChatSessionExportResponse {
  sessionId: string;
  title?: string;
  window: { kind: "all" } | { kind: "last"; n: number };
  totalMessages: number;
  messages: Array<{ role?: string; content?: unknown; [key: string]: unknown }>;
}

export interface ChatToolkit {
  listSessions(args?: { includeAutomated?: boolean }): Promise<ChatSessionsResponse>;
  getSession(args: { sessionId: string }): Promise<Record<string, unknown>>;
  createSession(): Promise<{ id: string }>;
  renameSession(args: { sessionId: string; title: string }): Promise<{ id: string; title: string }>;
  pinSession(args: { sessionId: string; pinned: boolean }): Promise<{ id: string; pinned: boolean }>;
  deleteSession(args: { sessionId: string }): Promise<{ ok: boolean }>;
  exportSession(args: { sessionId: string; window: string }): Promise<ChatSessionExportResponse>;
  invoke(name: string, args?: Record<string, unknown>): Promise<unknown>;
}

export declare class ChatToolkitError extends Error {
  code: string;
  status: number | null;
  constructor(message: string, options?: { code?: string; status?: number | null });
}

export declare const CHAT_TOOLS: ReadonlyArray<Record<string, unknown>>;

export declare function createChatToolkit(options: {
  fetch: typeof fetch;
  baseUrl?: string;
}): ChatToolkit;
