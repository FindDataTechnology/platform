// ── 投研只读访问守卫（product-blueprints/investment-research.yaml us-inv-readonly-write-guard）──
//
// 接 agent 的分析师用默认只读权限经 fd-daas-mcp 查询系列与读告警状态，任何写入动作
// （新建/修改订阅、MCP 写工具等）在到达上游或服务之前被挡下，返回具名错误码
// `WRITE_REQUIRES_AUTHORIZATION` 与明确提示「写入需要单独授权」，并留下带日期的拒绝回执。
//
// 两条验收场景：
//   · acc-inv-ro-1：只读凭证调 alerts_list_series 查询系列、读订阅告警状态成功返回，
//     且全程无写入副作用（读前后订阅/投递日志/账本状态一致）；
//   · acc-inv-ro-2：同一只读凭证发起任一写入（新建/评估订阅、调写工具）被拒绝，
//     拒绝回执含错误码 + 响应文本 + 日期，且写入未执行（service/invoke 都未被调用）。
//
// 口径：
//   · 授权缺省为只读（scope=read）；只有显式传入单独授权（scope=write 或
//     write_authorized=true，可带 authorization_id）才允许写入；
//   · 工具分类以 MCP `tools/list` 的 annotations 为主：`readOnlyHint=true` 且非
//     `destructiveHint=true` 才是读；已知只读工具集合（2026-12-28 实测 fd-daas-mcp
//     readOnlyHint=true 的 26 个工具）在缺 annotations 时兜底；未知工具一律按写处理
//     （fail-closed），绝不放行未确认只读的工具；
//   · REST 面 GET/HEAD 视为读，POST/PUT/PATCH/DELETE 视为写；订阅创建/评估/重试是写动作；
//   · 只读调用不会触发 evaluate/subscribe/retry，也不会写入投递日志或账本。

export const SCHEMA = "investment-readonly-guard/1";
export const DENIAL_SCHEMA = "investment-readonly-denial/1";
export const READ_SCOPE = "read";
export const WRITE_SCOPE = "write";
export const DEFAULT_SCOPE = READ_SCOPE;
export const WRITE_REQUIRES_AUTHORIZATION = "WRITE_REQUIRES_AUTHORIZATION";
export const WRITE_REQUIRES_AUTHORIZATION_MESSAGE = "写入需要单独授权";
export const GUARD_HTTP_STATUS = 403;

// 2026-12-28 实测 fd-daas-mcp tools/list 中 readOnlyHint=true 且 destructiveHint=false 的
// 只读工具（alerts 查询/读取、daas 查询、gateway 列举、research_list）。
// 缺 annotations 的调用按这份已知集合兜底；不在集合里的未知工具 fail-closed 按写处理。
export const DAAS_READ_ONLY_TOOLS = Object.freeze([
  "alerts_list_series",
  "alerts_get_series_latest",
  "alerts_list_alert_rules",
  "alerts_list_channels",
  "alerts_list_events",
  "daas_list_sources",
  "daas_search_functions",
  "daas_get_function_detail",
  "daas_list_categories",
  "daas_get_category_tree",
  "daas_list_forms",
  "daas_search_datasources",
  "daas_search_entities",
  "daas_get_entity",
  "daas_list_entities",
  "daas_get_entity_coverage",
  "daas_list_entity_collections",
  "daas_list_models",
  "daas_list_rules",
  "daas_get_rule",
  "daas_list_indicator_ops",
  "daas_list_indicators",
  "daas_get_indicator",
  "gateway_list_data_mcps",
  "gateway_list_data_mcp_tools",
  "research_list",
]);

const READ_ONLY_TOOL_SET = new Set(DAAS_READ_ONLY_TOOLS);

const WRITE_VERB_RE =
  /(^|_)(create|update|delete|remove|set|subscribe|unsubscribe|retry|evaluate|run|sync|refresh|generate|save|publish|archive|restore|correct|approve|reject|submit|propose|confirm|post|ingest|reverse|close|reopen|reserve|release|bill|decide|extract|calculate)(_|$)/i;

const iso = (ms) => new Date(ms).toISOString();
const localDate = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function nowMsOf(now) {
  let value;
  if (typeof now === "function") value = now();
  else if (now !== undefined) value = now;
  else value = Date.now();
  if (value instanceof Date) value = value.getTime();
  if (typeof value === "string") value = Date.parse(value);
  return Number.isFinite(value) ? value : Date.now();
}

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/**
 * Classify one tool call as read or write.
 * read only when annotations explicitly say readOnlyHint=true (and not destructive),
 * or the name is in the frozen fd-daas-mcp read-only set. Everything else is write
 * (unknown tools fail closed).
 */
export function classifyTool(tool, opts = {}) {
  const name = typeof tool === "string" ? tool.trim() : "";
  if (!name) {
    return { tool: name, risk: "write", read_only: false, reason: "unknown_tool" };
  }
  const annotations = isPlainObject(opts?.annotations)
    ? opts.annotations
    : isPlainObject(opts?.toolDef?.annotations)
      ? opts.toolDef.annotations
      : null;
  if (annotations?.destructiveHint === true) {
    return { tool: name, risk: "write", read_only: false, reason: "annotation_destructiveHint" };
  }
  if (annotations?.readOnlyHint === true) {
    return { tool: name, risk: "read", read_only: true, reason: "annotation_readOnlyHint" };
  }
  if (annotations?.readOnlyHint === false) {
    return { tool: name, risk: "write", read_only: false, reason: "annotation_not_read_only" };
  }
  if (READ_ONLY_TOOL_SET.has(name)) {
    return { tool: name, risk: "read", read_only: true, reason: "known_read_only_tool" };
  }
  if (WRITE_VERB_RE.test(name)) {
    return { tool: name, risk: "write", read_only: false, reason: "write_tool_name" };
  }
  return { tool: name, risk: "write", read_only: false, reason: "unknown_tool_fail_closed" };
}

/**
 * Normalize a credential grant. Default (missing/undefined/anything ambiguous) is read-only.
 * Only an explicit `{ scope: "write" }` or `{ write_authorized: true }` grants writes.
 */
export function normalizeGrant(raw) {
  const base = { scope: READ_SCOPE, write_authorized: false, default: true, authorization_id: null };
  if (!isPlainObject(raw)) return base;
  const scopeRaw = typeof raw.scope === "string" ? raw.scope.trim().toLowerCase() : "";
  const writeAuthorized = raw.write_authorized === true || raw.writeAuthorized === true || scopeRaw === WRITE_SCOPE;
  const authRaw = raw.authorization_id ?? raw.authorizationId;
  const authorizationId = typeof authRaw === "string" && authRaw.trim() ? authRaw.trim() : null;
  return {
    scope: writeAuthorized ? WRITE_SCOPE : READ_SCOPE,
    write_authorized: writeAuthorized,
    default: false,
    authorization_id: writeAuthorized ? authorizationId : null,
  };
}

/**
 * Read-only state snapshot of an alert subscription service: subscriptions + delivery log.
 * Used before/after a read to prove the read produced no write side effects.
 */
export function snapshotSubscriptionState(service) {
  if (!service || typeof service !== "object") return { available: false };
  const list = typeof service.list === "function" ? service.list() : null;
  const log = typeof service.deliveryLog === "function" ? service.deliveryLog() : null;
  const subs = Array.isArray(list?.subscriptions)
    ? list.subscriptions
        .map((s) => ({
          id: s.id,
          series_key: s.series_key,
          status: s.status,
          trigger_count: s.trigger_count,
          last_triggered_at: s.last_triggered_at ?? null,
        }))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    : [];
  const entries = Array.isArray(log?.entries) ? log.entries : [];
  return {
    available: true,
    subscription_count: subs.length,
    subscriptions: subs,
    delivery_log_count: entries.length,
    delivery_log_ids: entries.map((entry) => entry.id),
  };
}

export function sameSubscriptionState(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function createReadOnlyGuard(opts = {}) {
  const now = opts.now;
  const maxDenials = Number.isInteger(opts.maxDenials) && opts.maxDenials > 0 ? opts.maxDenials : 200;
  const denials = [];
  let seq = 0;

  function denialReceipt({ kind, action, tool, method, path, grant, detail }) {
    const atMs = nowMsOf(now);
    const error = { code: WRITE_REQUIRES_AUTHORIZATION, message: WRITE_REQUIRES_AUTHORIZATION_MESSAGE };
    const responseBody = { ok: false, schema: SCHEMA, error };
    const id = `den_${++seq}`;
    return {
      schema: DENIAL_SCHEMA,
      id,
      kind: kind ?? "action",
      action: action ?? tool ?? (method && path ? `${method} ${path}` : null),
      tool: tool ?? null,
      method: method ?? null,
      path: path ?? null,
      credential_scope: READ_SCOPE,
      grant: {
        scope: READ_SCOPE,
        write_authorized: false,
        default: grant?.default !== false,
        authorization_id: null,
      },
      status: GUARD_HTTP_STATUS,
      http_status: GUARD_HTTP_STATUS,
      error,
      response_text: JSON.stringify(responseBody),
      denied_at: iso(atMs),
      receipt_date: localDate(atMs),
      executed: false,
      upstream_called: false,
      side_effects: { executed: false, wrote: false, upstream_called: false },
      ...(detail && Object.keys(detail).length ? { detail } : {}),
    };
  }

  function deny(params) {
    const denial = denialReceipt(params);
    denials.push(denial);
    if (denials.length > maxDenials) denials.splice(0, denials.length - maxDenials);
    return {
      allowed: false,
      ok: false,
      schema: SCHEMA,
      status: GUARD_HTTP_STATUS,
      error: denial.error,
      denial: clone(denial),
      scope: READ_SCOPE,
      read_only: true,
      write_authorized: false,
      executed: false,
      upstream_called: false,
      write_side_effects: false,
    };
  }

  function authorize(request = {}) {
    const kind = request.kind ?? "tool";
    const grant = normalizeGrant(request.grant);
    let classification = null;
    let risk = "write";
    if (kind === "tool") {
      classification = classifyTool(request.tool, {
        annotations: request.annotations,
        toolDef: request.toolDef,
      });
      risk = classification.risk;
    } else if (kind === "rest") {
      const verb = String(request.method ?? "").toUpperCase();
      risk = verb === "GET" || verb === "HEAD" ? "read" : "write";
    } else if (kind === "action") {
      risk = request.risk === "read" ? "read" : "write";
    }
    if (risk === "read") {
      return {
        allowed: true,
        ok: true,
        schema: SCHEMA,
        scope: READ_SCOPE,
        risk: READ_SCOPE,
        read_only: true,
        write_authorized: false,
        classification,
        grant,
      };
    }
    if (grant.write_authorized) {
      return {
        allowed: true,
        ok: true,
        schema: SCHEMA,
        scope: WRITE_SCOPE,
        risk: WRITE_SCOPE,
        read_only: false,
        write_authorized: true,
        authorization_id: grant.authorization_id,
        classification,
        grant,
      };
    }
    const action = request.action ?? (classification ? `tool.call:${classification.tool}` : null);
    return deny({
      kind,
      action,
      tool: classification?.tool ?? request.tool ?? null,
      method: request.method ?? null,
      path: request.path ?? null,
      grant,
      detail: classification ? { classification } : request.detail,
    });
  }

  async function callTool(request = {}) {
    const tool = typeof request.tool === "string" ? request.tool.trim() : "";
    const args = isPlainObject(request.arguments) ? request.arguments : isPlainObject(request.args) ? request.args : {};
    const decision = authorize({
      kind: "tool",
      tool,
      toolDef: request.toolDef,
      annotations: request.annotations,
      grant: request.grant,
      action: tool ? `tool.call:${tool}` : "tool.call",
    });
    if (!decision.allowed) {
      return { ...decision, tool };
    }
    if (typeof request.invoke !== "function") {
      return {
        ok: false,
        schema: SCHEMA,
        status: 503,
        tool,
        error: { code: "TOOL_INVOKER_UNAVAILABLE", message: "工具执行器不可用" },
        executed: false,
        upstream_called: false,
      };
    }
    const result = await request.invoke(tool, args);
    const atMs = nowMsOf(now);
    const base = {
      ok: true,
      schema: SCHEMA,
      tool,
      scope: decision.scope,
      read_only: decision.read_only,
      write_authorized: decision.write_authorized,
      ...(decision.authorization_id ? { authorization_id: decision.authorization_id } : {}),
      classification: decision.classification,
      executed: true,
      upstream_called: true,
      write_side_effects: decision.read_only ? false : true,
      at: iso(atMs),
      result,
    };
    return base;
  }

  function readSubscriptionStatus({ service, query = {}, grant } = {}) {
    const decision = authorize({
      kind: "action",
      risk: "read",
      action: "alert_subscription.status.read",
      grant,
    });
    if (!decision.allowed) return decision;
    if (!service || typeof service.status !== "function") {
      return {
        ok: false,
        schema: SCHEMA,
        status: 500,
        error: { code: "SUBSCRIPTION_SERVICE_UNAVAILABLE", message: "订阅服务不可用" },
      };
    }
    const before = snapshotSubscriptionState(service);
    const result = service.status(isPlainObject(query) ? query : {});
    const after = snapshotSubscriptionState(service);
    const unchanged = sameSubscriptionState(before, after);
    return {
      ok: true,
      schema: SCHEMA,
      action: "alert_subscription.status.read",
      scope: READ_SCOPE,
      read_only: true,
      write_authorized: false,
      write_side_effects: !unchanged,
      state_unchanged: unchanged,
      state_before: before,
      state_after: after,
      at: iso(nowMsOf(now)),
      result,
    };
  }

  async function writeSubscription({ service, action = "create", payload = {}, grant } = {}) {
    const map = {
      create: { fn: "subscribe", action: "alert_subscription.create", path: "/api/investment-research/alert-subscriptions" },
      evaluate: { fn: "evaluate", action: "alert_subscription.evaluate", path: "/api/investment-research/alert-subscriptions/evaluate" },
      retry: { fn: "retryDelivery", action: "alert_subscription.retry", path: "/api/investment-research/alert-subscriptions/retry" },
    };
    const spec = map[action];
    if (!spec) {
      return {
        ok: false,
        schema: SCHEMA,
        status: 400,
        error: { code: "INVALID_ACTION", message: `未知写入动作：${JSON.stringify(action)}` },
      };
    }
    const decision = authorize({
      kind: "action",
      risk: "write",
      action: spec.action,
      method: "POST",
      path: spec.path,
      grant,
    });
    if (!decision.allowed) return decision;
    if (!service || typeof service[spec.fn] !== "function") {
      return {
        ok: false,
        schema: SCHEMA,
        status: 500,
        error: { code: "SUBSCRIPTION_SERVICE_UNAVAILABLE", message: "订阅服务不可用" },
      };
    }
    const result = await service[spec.fn](isPlainObject(payload) ? payload : {});
    return {
      ok: true,
      schema: SCHEMA,
      action: spec.action,
      scope: WRITE_SCOPE,
      write_authorized: true,
      ...(decision.authorization_id ? { authorization_id: decision.authorization_id } : {}),
      write_side_effects: true,
      at: iso(nowMsOf(now)),
      result,
    };
  }

  function listDenials(query = {}) {
    const filter = isPlainObject(query) ? query : {};
    const pick = (value) => (value === undefined || value === null || String(value).trim() === "" ? null : String(value).trim());
    const id = pick(filter.id);
    const action = pick(filter.action);
    const tool = pick(filter.tool);
    const kind = pick(filter.kind);
    const date = pick(filter.receipt_date) ?? pick(filter.date);
    const code = pick(filter.code);
    const rows = denials
      .filter((d) => {
        if (id && d.id !== id) return false;
        if (action && d.action !== action) return false;
        if (tool && d.tool !== tool) return false;
        if (kind && d.kind !== kind) return false;
        if (date && d.receipt_date !== date) return false;
        if (code && d.error?.code !== code) return false;
        return true;
      })
      .map((d) => clone(d));
    return {
      ok: true,
      schema: SCHEMA,
      queried_at: iso(nowMsOf(now)),
      count: rows.length,
      denials: rows,
    };
  }

  function policy() {
    return {
      ok: true,
      schema: SCHEMA,
      default_scope: DEFAULT_SCOPE,
      write_requires_authorization: true,
      error_code: WRITE_REQUIRES_AUTHORIZATION,
      error_message: WRITE_REQUIRES_AUTHORIZATION_MESSAGE,
      http_status: GUARD_HTTP_STATUS,
      default_deny_unknown_tools: true,
      read_only_tools: [...DAAS_READ_ONLY_TOOLS],
      protected_write_actions: [
        "alert_subscription.create",
        "alert_subscription.evaluate",
        "alert_subscription.retry",
        "tool.write",
      ],
    };
  }

  function clear() {
    denials.length = 0;
    seq = 0;
  }

  return {
    authorize,
    classifyTool,
    callTool,
    readSubscriptionStatus,
    writeSubscription,
    listDenials,
    policy,
    clear,
    denialCount: () => denials.length,
  };
}

export const defaultReadOnlyGuard = createReadOnlyGuard();

export default { createReadOnlyGuard, defaultReadOnlyGuard };