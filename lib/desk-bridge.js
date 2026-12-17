// ── 自建 desk 桥：替换 Chatwoot（2026-12-17）──
//
// 为什么：chatwoot 的 web/sidekiq 镜像在 docker.io（chatwoot/chatwoot:v4.19.0），
// 舰队节点没有 docker.io 源 → 每次重启必失败，desk.finddatatech.cloud 长期 503。
// 而 facet 自己已有完整的会话面（facet/task-threads.js + task-thread-routes.js）：
// 线程存储、inbox、claim/release、SSE。用它替换 chatwoot 是同一底座上的
// 「自建客服面」，也从部署面去掉了唯一一个外部镜像依赖。
//
// 对外契约与 lib/chatwoot-bridge.js 逐函数同名同形（ensureContact /
// openConversation / handoffToChatwoot），调用方零改动：
//   · Chatwoot contact      → facet 线程里的「访客身份」（origin + identifier）
//   · Chatwoot conversation → facet 线程（一张支撑卡上的 thread）
//   · Chatwoot assignee     → facet 线程的 ownership（human 认领）
//
// 失败语义照抄原桥：配置缺失 fail-closed 且可解释，绝不猜测目标。

const DEFAULT_BASE = "http://facet.fd-prod.svc.cluster.local:3000";

function baseUrl(bot) {
  const raw = typeof bot?.base === "string" && bot.base.trim() ? bot.base.trim() : DEFAULT_BASE;
  return raw.replace(/\/+$/, "");
}

async function call(fetchImpl, url, { method = "GET", body = null, token = null, timeoutMs = 10_000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = { accept: "application/json" };
    if (body !== null) headers["content-type"] = "application/json";
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetchImpl(url, {
      method,
      headers,
      body: body === null ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let doc = null;
    try { doc = text ? JSON.parse(text) : null; } catch { doc = { raw: text }; }
    if (!res.ok) {
      const detail = doc?.error ?? doc?.message ?? `HTTP ${res.status}`;
      throw new Error(`desk ${method} ${url} → ${res.status}: ${detail}`);
    }
    return doc;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 确保访客身份在场。自建 desk 没有独立「联系人」表——身份由线程消息的
 * origin 承载，故这一步改问「该 identifier 的线程是否存在」，返回其首条
 * 线程的 id 作为 contactId 等价物（不存在时返回 synthetic id，供后续开线程）。
 */
export async function ensureContact({ base = null, token = null, identifier, name = null, fetchImpl = globalThis.fetch, bot = null } = {}) {
  const id = String(identifier ?? "").trim();
  if (!id) throw new Error("desk ensureContact: identifier 为空——不能猜一个访客");
  const root = baseUrl(base ? { base } : bot);
  const doc = await call(fetchImpl, `${root}/api/tide/threads?origin=${encodeURIComponent(id)}`, { token });
  const threads = Array.isArray(doc?.threads) ? doc.threads : [];
  const first = threads[0];
  return {
    contactId: first?.taskId ?? `visitor:${id}`,
    identifier: id,
    name: name ?? null,
    exists: threads.length > 0,
  };
}

/**
 * 在支撑卡上开一条线程（Chatwoot conversation 的等价物）。
 * summary 作为首条 human 消息写入——「AI 已经知道的东西」原样交给接手人。
 */
export async function openConversation({ base = null, token = null, taskId, identifier, summary = null, fetchImpl = globalThis.fetch, bot = null } = {}) {
  const tid = String(taskId ?? "").trim();
  if (!tid) throw new Error("desk openConversation: 缺支撑卡 taskId——自建 desk 以卡为线程宿主，不猜");
  const root = baseUrl(base ? { base } : bot);
  const body = {
    message: {
      kind: "human",
      body: String(summary ?? `访客 ${identifier ?? "?"} 需要人工接手`),
      meta: { origin: identifier ?? null, bridgedFrom: "chatwoot-bridge-shim" },
    },
  };
  const doc = await call(fetchImpl, `${root}/api/tide/tasks/${encodeURIComponent(tid)}/thread`, { method: "POST", body, token });
  return { conversationId: tid, messageId: doc?.message?.id ?? null };
}

/**
 * 把非 desk 的会话交给人工：开线程 + 认领（ownership → human）。
 * 与原桥同名同语义，多了一个 taskId（自建 desk 以卡为宿主）。
 */
export async function handoffToChatwoot({ taskId = null, identifier = null, summary = null, assignee = "human", fetchImpl = globalThis.fetch, token = null, base = null, bot = null } = {}) {
  const opened = await openConversation({ base, token, taskId, identifier, summary, fetchImpl, bot });
  const root = baseUrl(base ? { base } : bot);
  const claimed = await call(fetchImpl, `${root}/api/tide/tasks/${encodeURIComponent(opened.conversationId)}/thread/claim`, {
    method: "POST",
    body: { owner: "human", assignee, note: "handoff from chatwoot bridge" },
    token,
  });
  return {
    conversationId: opened.conversationId,
    messageId: opened.messageId,
    ownership: claimed?.ownership ?? "human",
    backend: "facet-desk",
  };
}
