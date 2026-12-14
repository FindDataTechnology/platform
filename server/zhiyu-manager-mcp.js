// ── Zhiyu manager MCP server (stdio) — openspec: copilot-per-surface ─────────
//
// The 智语 copilot's tool面. Three READ tools that call the gateway's room API
// as the cell owner, and four PROPOSE tools that return a structured proposal
// card and write NOTHING. Confirmation happens in the browser against the same
// REST a human form uses (same identity, same validation) — so this server
// never needs a write path, and the copilot-workbench invariant ("reads +
// proposals only") holds by construction.
//
// Why a dedicated MCP instead of the agent calling REST: the cell has no
// general outbound-POST tool, and the room API lives on the GATEWAY, not in the
// cell. The machine credential + actor email are the same seam the IM bridge
// uses (server/zhiyu-im-bridge.js): `x-cloud-gateway-secret` + `x-actor-email`.
//
// Failure discipline: every upstream failure is a structured tool error, never
// a fabricated success. A single-process deployment without a gateway makes
// these tools answer honestly "unavailable" instead of pretending.

import { pathToFileURL } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { fetchWithTimeout } from "../lib/fetch-with-timeout.js";

// stdout carries JSON-RPC; anything else must go to stderr.
console.log = (...args) => console.error(...args);

const GATEWAY_SECRET_HEADER = "x-cloud-gateway-secret";

export function zhiyuBase(env = process.env) {
  const raw = String(env.GATEWAY_INTERNAL_URL || "").trim();
  if (raw) return raw.replace(/\/+$/, "");
  return `http://127.0.0.1:${Number(env.GATEWAY_PORT) || 3080}`;
}

export function zhiyuIdentity(env = process.env) {
  return {
    secret: String(env.CELL_GATEWAY_SECRET || "").trim(),
    actor: String(env.CELL_USER_EMAIL || "").trim().toLowerCase(),
  };
}

const textOut = (text) => ({ content: [{ type: "text", text }] });
const errOut = (message) => ({ content: [{ type: "text", text: `Error: ${message}` }], isError: true });

async function callJson(path, { method = "GET", body, env = process.env } = {}) {
  const { secret, actor } = zhiyuIdentity(env);
  if (!secret || !actor) {
    throw new Error("zhiyu manager is not configured on this deployment (needs CELL_GATEWAY_SECRET and CELL_USER_EMAIL)");
  }
  const res = await fetchWithTimeout(`${zhiyuBase(env)}${path}`, {
    method,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      [GATEWAY_SECRET_HEADER]: secret,
      "x-actor-email": actor,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403) {
    // Shared deployments (AUTH_MODE=logto, no per-user cell) have no identity
    // this child can present. Say THAT — a bare "Authentication required" reads
    // like a broken login instead of "use the on-page list".
    throw new Error(
      "this deployment has no per-user cell identity for the zhiyu gateway; use the room list the host page publishes as context instead",
    );
  }
  if (!res.ok) throw new Error(data?.error || `zhiyu ${method} ${path} → ${res.status}`);
  return data;
}

// ── Proposal builders (pure; exercised by scripts/test-zhiyu-manager-mcp.mjs) ─

function proposal(kind, title, fields, confirm) {
  return { proposal: { kind, title, fields, confirm } };
}

export function proposalCreateRoom({ title, replyCap, dailyBudgetTurns } = {}) {
  const body = {};
  if (title !== undefined) body.title = String(title).trim().slice(0, 120);
  if (replyCap !== undefined && replyCap !== null) body.replyCap = Number(replyCap);
  if (dailyBudgetTurns !== undefined && dailyBudgetTurns !== null) body.dailyBudgetTurns = Number(dailyBudgetTurns);
  const fields = [
    { label: "标题", value: body.title || "(未命名)" },
    ...(body.replyCap !== undefined ? [{ label: "回复上限", value: String(body.replyCap) }] : []),
    ...(body.dailyBudgetTurns !== undefined ? [{ label: "每日预算(回合)", value: String(body.dailyBudgetTurns) }] : []),
  ];
  return proposal("zhiyu.room.create", "创建空间", fields, { method: "POST", path: "/api/zhiyu/rooms", body });
}

export function proposalInvite({ roomId, kind, ref, display, onBehalfOf, historyGrant } = {}) {
  const body = { kind, ref, ...(display ? { display: String(display) } : {}) };
  if (onBehalfOf) body.onBehalfOf = String(onBehalfOf);
  if (historyGrant) body.historyGrant = historyGrant === "full" ? "full" : "join_from";
  const fields = [
    { label: "空间", value: String(roomId) },
    { label: "类型", value: String(kind) },
    { label: "对象", value: String(ref) },
    ...(display ? [{ label: "显示名", value: String(display) }] : []),
    { label: "历史可见", value: body.historyGrant ?? "join_from" },
  ];
  return proposal("zhiyu.room.invite", "邀请成员", fields, {
    method: "POST",
    path: `/api/zhiyu/rooms/${encodeURIComponent(String(roomId))}/invites`,
    body,
  });
}

export function proposalUpdateRoom({ roomId, title, replyCap } = {}) {
  const body = {};
  if (title !== undefined) body.title = String(title).trim().slice(0, 120);
  if (replyCap !== undefined) body.replyCap = replyCap === null ? null : Number(replyCap);
  const fields = [
    { label: "空间", value: String(roomId) },
    ...(body.title !== undefined ? [{ label: "新标题", value: body.title }] : []),
    ...(body.replyCap !== undefined ? [{ label: "回复上限", value: body.replyCap === null ? "部署默认" : String(body.replyCap) }] : []),
  ];
  return proposal("zhiyu.room.update", "调整空间", fields, {
    method: "PATCH",
    path: `/api/zhiyu/rooms/${encodeURIComponent(String(roomId))}`,
    body,
  });
}

export function proposalEndRoom({ roomId } = {}) {
  return proposal(
    "zhiyu.room.end",
    "结束空间",
    [{ label: "空间", value: String(roomId) }],
    { method: "POST", path: `/api/zhiyu/rooms/${encodeURIComponent(String(roomId))}/end`, body: {} },
  );
}

// ── Tool surface ─────────────────────────────────────────────────────────────

const TOOLS = [
  {
    name: "zhiyu_rooms_read",
    description: "List the caller's 智语 rooms (id, title, status, effective reply cap, last activity). Read-only.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "zhiyu_room_read",
    description: "Read one 智语 room: title, status, members (with kind/display), reply cap, daily budget. Read-only.",
    inputSchema: { type: "object", properties: { roomId: { type: "string" } }, required: ["roomId"] },
  },
  {
    name: "zhiyu_notices_read",
    description: "Read the caller's 智语 notifications and pending invites. Read-only.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "zhiyu_propose_create_room",
    description:
      "Propose creating a room. Returns a confirmation card; NOTHING is written until the user confirms it in the UI.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        replyCap: { type: "number", description: "Optional per-message reply cap." },
        dailyBudgetTurns: { type: "number", description: "Optional daily budget in turns." },
      },
    },
  },
  {
    name: "zhiyu_propose_invite",
    description:
      "Propose inviting a user/facade/agent to a room. Returns a confirmation card; nothing is written until confirmed.",
    inputSchema: {
      type: "object",
      properties: {
        roomId: { type: "string" },
        kind: { type: "string", enum: ["user", "facade", "agent"] },
        ref: { type: "string" },
        display: { type: "string" },
        onBehalfOf: { type: "string", description: "Required for kind=facade (the principal)." },
        historyGrant: { type: "string", enum: ["join_from", "full"] },
      },
      required: ["roomId", "kind", "ref"],
    },
  },
  {
    name: "zhiyu_propose_update_room",
    description:
      "Propose renaming a room or changing its reply cap (null = deployment default). Returns a confirmation card.",
    inputSchema: {
      type: "object",
      properties: {
        roomId: { type: "string" },
        title: { type: "string" },
        replyCap: { type: ["number", "null"] },
      },
      required: ["roomId"],
    },
  },
  {
    name: "zhiyu_propose_end_room",
    description: "Propose ending a room. Returns a confirmation card; nothing is written until confirmed.",
    inputSchema: { type: "object", properties: { roomId: { type: "string" } }, required: ["roomId"] },
  },
];

async function callTool(name, args = {}) {
  switch (name) {
    case "zhiyu_rooms_read": {
      const body = await callJson("/api/zhiyu/rooms");
      return textOut(JSON.stringify({ rooms: body?.rooms ?? [] }));
    }
    case "zhiyu_room_read": {
      const body = await callJson(`/api/zhiyu/rooms/${encodeURIComponent(String(args.roomId ?? ""))}`);
      return textOut(JSON.stringify(body));
    }
    case "zhiyu_notices_read": {
      const body = await callJson("/api/zhiyu/notifications");
      return textOut(JSON.stringify(body));
    }
    case "zhiyu_propose_create_room":
      return textOut(JSON.stringify(proposalCreateRoom(args)));
    case "zhiyu_propose_invite":
      return textOut(JSON.stringify(proposalInvite(args)));
    case "zhiyu_propose_update_room":
      return textOut(JSON.stringify(proposalUpdateRoom(args)));
    case "zhiyu_propose_end_room":
      return textOut(JSON.stringify(proposalEndRoom(args)));
    default:
      return errOut(`unknown tool: ${name}`);
  }
}

const server = new Server({ name: "zhiyu-manager", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    return await callTool(req.params.name, req.params.arguments ?? {});
  } catch (err) {
    return errOut(err?.message || String(err));
  }
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
