// abilities/meeting/toolkit/meeting-tools.mjs
//
// Platform meeting toolkit surface (ADR-0038): host injects fetch + current
// user/tenant context (same-origin credentials), the toolkit stays free of any
// pack route or private state. It wraps the existing shared voice-capture lane
// API that desktop, 智语 and live-stage all use; it never re-implements capture
// slicing or minutes generation locally.

export const MEETING_TOOLKIT_ID = "meeting-capture-tools";

export class MeetingToolkitError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "MeetingToolkitError";
    this.code = code;
    this.status = details.status ?? null;
    this.detail = details.detail ?? null;
  }
}

export const MEETING_TOOLS = Object.freeze([
  {
    name: "meeting_capture_start",
    description: "为当前会议创建一段分片录音 capture（host 注入当前用户与租户；不传成员 id）",
    input: { type: "object", properties: { title: { type: "string" }, meetingId: { type: "string" }, speakerMode: { type: "string", enum: ["session", "shared"] } } },
    output: { type: "object", required: ["capture"], description: "{ capture: VoiceCapture }" },
    permission: "meeting:capture",
    example: "meeting_capture_start({ title: '周会', meetingId, speakerMode: 'session' })",
    evaluation: "契约测试验证 POST /api/voice/captures 的请求体与 capture 返回。",
  },
  {
    name: "meeting_capture_bind",
    description: "把当前用户这一路 capture 绑定到会议席位（服务端判定参会资格）",
    input: { type: "object", required: ["meetingId", "captureId"], properties: { meetingId: { type: "string" }, captureId: { type: "string" } } },
    output: { type: "object", description: "{ participant: { memberRef, captureId, state } }" },
    permission: "meeting:capture",
    example: "meeting_capture_bind({ meetingId, captureId })",
    evaluation: "契约测试验证 POST /api/zhiyu/meetings/:id/capture 只在显式入会绑定后记录归属。",
  },
  {
    name: "meeting_capture_list",
    description: "读取当前用户可见的会议/语音 capture 列表",
    input: { type: "object", properties: {} },
    output: { type: "object", description: "{ captures: VoiceCapture[] }" },
    permission: "meeting:read",
    example: "meeting_capture_list()",
    evaluation: "契约测试验证 GET /api/voice/captures 的 owner-scoped 读取面。",
  },
  {
    name: "meeting_capture_get",
    description: "读取单个 capture 的合并文本与分片状态",
    input: { type: "object", required: ["captureId"], properties: { captureId: { type: "string" } } },
    output: { type: "object", description: "{ capture, chunks }" },
    permission: "meeting:read",
    example: "meeting_capture_get({ captureId })",
    evaluation: "契约测试验证 GET /api/voice/captures/:id 的读取结果原样返回。",
  },
  {
    name: "meeting_capture_finish",
    description: "结束 capture 并合并已完成分片的逐字稿",
    input: { type: "object", required: ["captureId"], properties: { captureId: { type: "string" } } },
    output: { type: "object", description: "{ capture, segments, already }" },
    permission: "meeting:capture",
    example: "meeting_capture_finish({ captureId })",
    evaluation: "契约测试验证 POST /api/voice/captures/:id/finish 幂等收尾。",
  },
  {
    name: "meeting_minutes_generate",
    description: "把已结束 capture 转成结构化 AI 纪要（markdown 为可编辑交付文本）",
    input: { type: "object", required: ["captureId"], properties: { captureId: { type: "string" }, regenerate: { type: "boolean" }, language: { type: "string", enum: ["zh-CN", "en"] } } },
    output: { type: "object", required: ["minutes"], description: "{ minutes: CaptureMinutes }" },
    permission: "meeting:minutes",
    example: "meeting_minutes_generate({ captureId, language: 'zh-CN' })",
    evaluation: "契约测试验证 POST /api/voice/captures/:id/minutes 请求及缺少 minutes 时 fail-closed。",
  },
  {
    name: "meeting_room_send",
    description: "经用户显式确认，把逐字稿和可选纪要发送到智语房间",
    input: { type: "object", required: ["captureId", "roomId"], properties: { captureId: { type: "string" }, roomId: { type: "string" }, minutesMarkdown: { type: "string" } } },
    output: { type: "object", description: "{ ok, roomId, messages?, minutesSent? }" },
    permission: "meeting:send",
    example: "meeting_room_send({ captureId, roomId, minutesMarkdown })",
    evaluation: "契约测试验证 POST /api/voice/captures/:id/zhiyu-room 携带 confirm:true。",
  },
]);

function requireString(value, name, code = "MEETING_TOOL_ARG_REQUIRED") {
  if (typeof value !== "string" || !value.trim()) {
    throw new MeetingToolkitError(code, `缺少参数 ${name}`);
  }
  return value.trim();
}

function enc(value) {
  return encodeURIComponent(value);
}

/**
 * Create the platform meeting toolkit bound to a host-injected fetch.
 * The host owns auth/tenant context and must pass same-origin credentials.
 */
export function createMeetingToolkit({ fetch: fetchImpl, baseUrl = "", meetingId: defaultMeetingId = null } = {}) {
  if (typeof fetchImpl !== "function") {
    throw new MeetingToolkitError("MEETING_TOOLKIT_FETCH_REQUIRED", "createMeetingToolkit 需要宿主注入 fetch");
  }
  const base = typeof baseUrl === "string" ? baseUrl.replace(/\/+$/, "") : "";

  async function requestJson(pathname, init = {}) {
    let response;
    try {
      response = await fetchImpl(`${base}${pathname}`, {
        credentials: "same-origin",
        ...init,
      });
    } catch (error) {
      throw new MeetingToolkitError("MEETING_TOOLKIT_NETWORK", `请求失败：${error?.message || error}`);
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      const code = typeof body?.code === "string" && body.code ? body.code : `http_${response.status}`;
      const message = typeof body?.message === "string" && body.message ? body.message : `meeting API ${response.status}`;
      throw new MeetingToolkitError("MEETING_TOOLKIT_HTTP_ERROR", message, { status: response.status, detail: body?.detail ?? body });
    }
    if (!body || typeof body !== "object") {
      throw new MeetingToolkitError("MEETING_TOOLKIT_RESPONSE_INVALID", "meeting API 返回了非 JSON 对象");
    }
    return body;
  }

  const jsonInit = (message, payload) => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? {}),
    ...(message ? {} : {}),
  });

  const methods = {
    async meeting_capture_start(args = {}) {
      const body = {};
      if (args.title !== undefined) body.title = String(args.title);
      if (args.ttlMs !== undefined) body.ttlMs = args.ttlMs;
      if (args.minutesBudget !== undefined) body.minutesBudget = args.minutesBudget;
      if (args.usdBudget !== undefined) body.usdBudget = args.usdBudget;
      if (args.retainAudioMs !== undefined) body.retainAudioMs = args.retainAudioMs;
      body.speakerMode = args.speakerMode === "shared" ? "shared" : "session";
      const meetingId = args.meetingId ?? defaultMeetingId;
      if (meetingId) body.meetingId = String(meetingId);
      return requestJson("/api/voice/captures", jsonInit(null, body));
    },
    async meeting_capture_bind(args = {}) {
      const meetingId = requireString(args.meetingId ?? defaultMeetingId, "meetingId");
      const captureId = requireString(args.captureId, "captureId");
      return requestJson(`/api/zhiyu/meetings/${enc(meetingId)}/capture`, jsonInit(null, { captureId }));
    },
    async meeting_capture_list() {
      return requestJson("/api/voice/captures", { method: "GET" });
    },
    async meeting_capture_get(args = {}) {
      const captureId = requireString(args.captureId, "captureId");
      return requestJson(`/api/voice/captures/${enc(captureId)}`, { method: "GET" });
    },
    async meeting_capture_finish(args = {}) {
      const captureId = requireString(args.captureId, "captureId");
      return requestJson(`/api/voice/captures/${enc(captureId)}/finish`, jsonInit(null, {}));
    },
    async meeting_minutes_generate(args = {}) {
      const captureId = requireString(args.captureId, "captureId");
      const body = {};
      if (args.regenerate === true) body.regenerate = true;
      if (args.language === "zh-CN" || args.language === "en") body.language = args.language;
      const out = await requestJson(`/api/voice/captures/${enc(captureId)}/minutes`, jsonInit(null, body));
      if (!out.minutes || typeof out.minutes.markdown !== "string") {
        throw new MeetingToolkitError("meeting_minutes_invalid", "minutes API 返回缺少 markdown", { status: 502, detail: out });
      }
      return out;
    },
    async meeting_room_send(args = {}) {
      const captureId = requireString(args.captureId, "captureId");
      const roomId = requireString(args.roomId, "roomId");
      const minutesMarkdown = typeof args.minutesMarkdown === "string" ? args.minutesMarkdown.trim() : "";
      return requestJson(`/api/voice/captures/${enc(captureId)}/zhiyu-room`, jsonInit(null, {
        roomId,
        confirm: true,
        ...(minutesMarkdown ? { minutesMarkdown } : {}),
      }));
    },
  };

  return {
    id: MEETING_TOOLKIT_ID,
    tools: MEETING_TOOLS,
    methods,
    async invoke(name, args = {}) {
      const fn = methods[name];
      if (typeof fn !== "function") throw new MeetingToolkitError("MEETING_TOOL_UNKNOWN", `未声明的会议工具：${String(name)}`);
      return fn(args);
    },
  };
}
