// Chat ability toolkit (ADR-0038): host injects fetch + baseUrl, the toolkit
// wraps the shared /api/chat-history REST lane. Components stay pure; packs
// reference this ability instead of re-implementing session APIs.

export class ChatToolkitError extends Error {
  constructor(message, { code = "CHAT_TOOLKIT_ERROR", status = null } = {}) {
    super(message);
    this.name = "ChatToolkitError";
    this.code = code;
    this.status = status;
  }
}

function requireFetch(fetchImpl) {
  if (typeof fetchImpl !== "function") {
    throw new ChatToolkitError("Chat toolkit requires a host-injected fetch implementation", {
      code: "CHAT_TOOLKIT_FETCH_REQUIRED",
    });
  }
  return fetchImpl;
}

function requireSessionId(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ChatToolkitError("sessionId is required", { code: "CHAT_TOOL_ARG_REQUIRED" });
  }
  return value.trim();
}

const EXPORT_WINDOW_RE = /^last:(\d+)$/;

function normalizeExportWindow(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (raw === "all") return "all";
  const match = EXPORT_WINDOW_RE.exec(raw);
  if (match) {
    const n = Number(match[1]);
    if (n >= 1 && n <= 1000) return raw;
  }
  throw new ChatToolkitError("window must be 'all' or 'last:<1..1000>'", {
    code: "CHAT_TOOL_ARG_INVALID",
  });
}

function joinUrl(baseUrl, path) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  return `${base}${path}`;
}

export const CHAT_TOOLS = Object.freeze([
  {
    name: "chat_sessions_list",
    description: "列出当前用户可见的对话会话（可按 includeAutomated 返回自动化回合会话）",
    input: {
      type: "object",
      properties: {
        includeAutomated: { type: "boolean" },
      },
    },
    output: { type: "object", required: ["sessions"] },
    permission: "chat:read",
    example: "chat_sessions_list({ includeAutomated: false })",
    evaluation: "contract test: GET /api/chat-history/sessions",
  },
  {
    name: "chat_session_get",
    description: "读取指定会话详情与消息列表",
    input: { type: "object", required: ["sessionId"], properties: { sessionId: { type: "string" } } },
    output: { type: "object", required: ["id"] },
    permission: "chat:read",
    example: "chat_session_get({ sessionId })",
    evaluation: "contract test: GET /api/chat-history/sessions/:id",
  },
  {
    name: "chat_session_create",
    description: "新建会话并返回会话 id",
    input: { type: "object", properties: {} },
    output: { type: "object", required: ["id"] },
    permission: "chat:write",
    example: "chat_session_create()",
    evaluation: "contract test: POST /api/chat-history/sessions",
  },
  {
    name: "chat_session_rename",
    description: "重命名会话标题",
    input: {
      type: "object",
      required: ["sessionId", "title"],
      properties: { sessionId: { type: "string" }, title: { type: "string" } },
    },
    output: { type: "object", required: ["id", "title"] },
    permission: "chat:write",
    example: "chat_session_rename({ sessionId, title: '周会纪要' })",
    evaluation: "contract test: PATCH /api/chat-history/sessions/:id {title}",
  },
  {
    name: "chat_session_pin",
    description: "置顶或取消置顶会话",
    input: {
      type: "object",
      required: ["sessionId", "pinned"],
      properties: { sessionId: { type: "string" }, pinned: { type: "boolean" } },
    },
    output: { type: "object", required: ["id", "pinned"] },
    permission: "chat:write",
    example: "chat_session_pin({ sessionId, pinned: true })",
    evaluation: "contract test: PATCH /api/chat-history/sessions/:id {pinned}",
  },
  {
    name: "chat_session_delete",
    description: "删除会话（当前活动会话会被服务端拒绝并返回 409）",
    input: { type: "object", required: ["sessionId"], properties: { sessionId: { type: "string" } } },
    output: { type: "object", required: ["ok"] },
    permission: "chat:delete",
    example: "chat_session_delete({ sessionId })",
    evaluation: "contract test: DELETE /api/chat-history/sessions/:id",
  },
  {
    name: "chat_session_export",
    description: "导出会话消息窗口（window=all 或 last:1..1000）",
    input: {
      type: "object",
      required: ["sessionId", "window"],
      properties: { sessionId: { type: "string" }, window: { type: "string" } },
    },
    output: { type: "object", required: ["sessionId", "messages"] },
    permission: "chat:read",
    example: "chat_session_export({ sessionId, window: 'last:20' })",
    evaluation: "contract test: GET /api/chat-history/sessions/:id/export",
  },
]);

export function createChatToolkit({ fetch: fetchImpl, baseUrl = "" } = {}) {
  const doFetch = requireFetch(fetchImpl);

  async function requestJson(method, path, { body = undefined } = {}) {
    const init = {
      method,
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await doFetch(joinUrl(baseUrl, path), init);
    } catch (error) {
      throw new ChatToolkitError(`Chat request failed: ${error?.message || error}`, {
        code: "CHAT_TOOLKIT_NETWORK",
      });
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const message = payload?.error || `Chat request failed with HTTP ${response.status}`;
      throw new ChatToolkitError(message, {
        code: payload?.code || "CHAT_TOOLKIT_HTTP_ERROR",
        status: response.status,
      });
    }
    if (payload === null || typeof payload !== "object") {
      throw new ChatToolkitError("Chat API returned a non-JSON body", {
        code: "CHAT_TOOLKIT_RESPONSE_INVALID",
        status: response.status,
      });
    }
    return payload;
  }

  const toolkit = {
    async listSessions(args = {}) {
      const includeAutomated = args?.includeAutomated === true;
      const query = includeAutomated ? "?includeAutomated=1" : "";
      const payload = await requestJson("GET", `/api/chat-history/sessions${query}`);
      if (!Array.isArray(payload.sessions)) {
        throw new ChatToolkitError("Chat sessions response missing sessions[]", {
          code: "CHAT_TOOLKIT_RESPONSE_INVALID",
        });
      }
      return payload;
    },

    async getSession({ sessionId } = {}) {
      const id = requireSessionId(sessionId);
      return requestJson("GET", `/api/chat-history/sessions/${encodeURIComponent(id)}`);
    },

    async createSession() {
      return requestJson("POST", "/api/chat-history/sessions");
    },

    async renameSession({ sessionId, title } = {}) {
      const id = requireSessionId(sessionId);
      if (typeof title !== "string" || title.trim() === "") {
        throw new ChatToolkitError("title is required", { code: "CHAT_TOOL_ARG_REQUIRED" });
      }
      return requestJson("PATCH", `/api/chat-history/sessions/${encodeURIComponent(id)}`, {
        body: { title },
      });
    },

    async pinSession({ sessionId, pinned } = {}) {
      const id = requireSessionId(sessionId);
      if (typeof pinned !== "boolean") {
        throw new ChatToolkitError("pinned must be a boolean", { code: "CHAT_TOOL_ARG_INVALID" });
      }
      return requestJson("PATCH", `/api/chat-history/sessions/${encodeURIComponent(id)}`, {
        body: { pinned },
      });
    },

    async deleteSession({ sessionId } = {}) {
      const id = requireSessionId(sessionId);
      return requestJson("DELETE", `/api/chat-history/sessions/${encodeURIComponent(id)}`);
    },

    async exportSession({ sessionId, window } = {}) {
      const id = requireSessionId(sessionId);
      const normalized = normalizeExportWindow(window);
      const query = `?window=${encodeURIComponent(normalized)}`;
      return requestJson(
        "GET",
        `/api/chat-history/sessions/${encodeURIComponent(id)}/export${query}`,
      );
    },

    async invoke(name, args = {}) {
      switch (name) {
        case "chat_sessions_list":
          return toolkit.listSessions(args);
        case "chat_session_get":
          return toolkit.getSession(args);
        case "chat_session_create":
          return toolkit.createSession();
        case "chat_session_rename":
          return toolkit.renameSession(args);
        case "chat_session_pin":
          return toolkit.pinSession(args);
        case "chat_session_delete":
          return toolkit.deleteSession(args);
        case "chat_session_export":
          return toolkit.exportSession(args);
        default:
          throw new ChatToolkitError(`Unknown chat tool: ${name}`, { code: "CHAT_TOOL_UNKNOWN" });
      }
    },
  };

  return Object.freeze(toolkit);
}
