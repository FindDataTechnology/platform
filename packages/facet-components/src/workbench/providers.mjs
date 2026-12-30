/**
 * Widget provider view-models.
 *
 * Each provider turns `{ widget, data, state, sources }` into a plain view-model —
 * still no React, still no requests. `<Workbench>` renders the view-model through
 * `providers.tsx`; the tests in `test/workbench-providers.test.mjs` pin the
 * loading / empty / error contract of every provider without a DOM.
 *
 * Rule: a provider never fetches. Data arrives from the host (`data`), status
 * arrives from the host (`state`), and the only "network-adjacent" provider —
 * `iframe` — refuses to render a url that is not registered in `spec.sources`,
 * reporting `SOURCE_NOT_DECLARED` with `requested: false`.
 */

export const PROVIDER_TYPES = ["timeline", "status-grid", "log-viewer", "graph", "action-form", "iframe"];

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" ? value.trim() : "");

/** Host-supplied tri-state wins over data: loading → error → empty → ready. */
export function stateGate(state) {
  if (!isObject(state)) return null;
  if (state.loading) return { status: "loading" };
  if (state.error) {
    const reason =
      typeof state.error === "string"
        ? state.error
        : text(state.error.reason) || text(state.error.message) || "加载失败";
    return { status: "error", reason, code: isObject(state.error) && text(state.error.code) ? state.error.code : undefined };
  }
  if (state.empty) {
    const reason = typeof state.empty === "string" ? state.empty : text(state.empty.reason) || "暂无数据";
    return { status: "empty", reason };
  }
  return null;
}

const emptyReason = (state, fallback) => (isObject(state?.empty) && text(state.empty.reason)) || text(state?.empty) || fallback;

function timelineView({ widget, data, state }) {
  const gate = stateGate(state);
  if (gate) return { type: "timeline", ...gate };
  const items = (Array.isArray(data) ? data : []).map((item, index) => ({
    id: text(item?.id) || `t${index + 1}`,
    time: text(item?.time) || text(item?.at),
    title: text(item?.title) || text(item?.name) || "",
    detail: text(item?.detail) || text(item?.description) || "",
    tone: text(item?.tone) || "neutral",
  }));
  if (items.length === 0) {
    return { type: "timeline", status: "empty", reason: emptyReason(state, text(widget?.emptyText) || "暂无事件") };
  }
  return { type: "timeline", status: "ready", items };
}

function statusGridView({ widget, data, state }) {
  const gate = stateGate(state);
  if (gate) return { type: "status-grid", ...gate };
  const items = (Array.isArray(data) ? data : []).map((item, index) => ({
    id: text(item?.id) || text(item?.name) || `s${index + 1}`,
    name: text(item?.name) || text(item?.label) || text(item?.id) || `#${index + 1}`,
    status: text(item?.status) || "unknown",
    detail: text(item?.detail) || text(item?.message) || "",
  }));
  if (items.length === 0) {
    return { type: "status-grid", status: "empty", reason: emptyReason(state, text(widget?.emptyText) || "暂无状态") };
  }
  const counts = {};
  for (const item of items) counts[item.status] = (counts[item.status] ?? 0) + 1;
  return { type: "status-grid", status: "ready", items, counts };
}

function logViewerView({ widget, data, state }) {
  const gate = stateGate(state);
  if (gate) return { type: "log-viewer", ...gate };
  const raw = Array.isArray(data) ? data : Array.isArray(data?.lines) ? data.lines : [];
  const lines = raw.map((line) =>
    typeof line === "string"
      ? line
      : `${text(line?.time) || text(line?.at)} ${text(line?.level)} ${text(line?.message) || text(line?.text)}`.trim()
  );
  if (lines.length === 0) {
    return { type: "log-viewer", status: "empty", reason: emptyReason(state, text(widget?.emptyText) || "暂无日志") };
  }
  return { type: "log-viewer", status: "ready", lines };
}

function graphView({ widget, data, state }) {
  const gate = stateGate(state);
  if (gate) return { type: "graph", ...gate };
  const nodes = (Array.isArray(data?.nodes) ? data.nodes : []).map((node, index) => ({
    id: text(node?.id) || `n${index + 1}`,
    label: text(node?.label) || text(node?.name) || text(node?.id) || `#${index + 1}`,
  }));
  const ids = new Set(nodes.map((node) => node.id));
  const edges = (Array.isArray(data?.edges) ? data.edges : [])
    .map((edge) => ({ from: text(edge?.from) || text(edge?.source), to: text(edge?.to) || text(edge?.target), label: text(edge?.label) }))
    .filter((edge) => ids.has(edge.from) && ids.has(edge.to));
  if (nodes.length === 0) {
    return { type: "graph", status: "empty", reason: emptyReason(state, text(widget?.emptyText) || "暂无关系数据") };
  }
  return { type: "graph", status: "ready", nodes, edges };
}

function actionFormView({ widget, data, state }) {
  const gate = stateGate(state);
  if (gate) return { type: "action-form", ...gate };
  const fields = (Array.isArray(widget?.fields) ? widget.fields : []).map((field, index) => ({
    name: text(field?.name) || `field${index + 1}`,
    label: text(field?.label) || text(field?.name) || `字段 ${index + 1}`,
    kind: text(field?.kind) || "text",
    required: field?.required === true,
    placeholder: text(field?.placeholder),
    options: Array.isArray(field?.options) ? field.options : undefined,
  }));
  return {
    type: "action-form",
    status: "ready",
    fields,
    action: {
      id: text(widget?.action?.id) || text(widget?.id),
      ability: text(widget?.action?.ability) || text(widget?.ability),
      op: text(widget?.action?.op) || text(widget?.op),
      gate: text(widget?.action?.gate) || text(widget?.gate) || "dashboard.run",
      confirm: widget?.action?.confirm === true || widget?.confirm === true,
      label: text(widget?.submitLabel) || text(widget?.action?.label) || "提交",
    },
    values: isObject(data) ? data : {},
  };
}

function iframeView({ widget, state, sources }) {
  const gate = stateGate(state);
  if (gate) return { type: "iframe", ...gate, requested: false };
  const url = text(widget?.url);
  const registered = Array.isArray(sources) ? sources : sources instanceof Set ? [...sources] : [];
  const allowed = Boolean(url) && registered.some((entry) => String(entry).trim() === url);
  if (!allowed) {
    return {
      type: "iframe",
      status: "error",
      code: "SOURCE_NOT_DECLARED",
      reason: `iframe 来源未在 spec.sources 注册：${url || "(missing url)"}`,
      url: url || null,
      requested: false,
    };
  }
  return { type: "iframe", status: "ready", url, requested: true };
}

const BUILDERS = {
  timeline: timelineView,
  "status-grid": statusGridView,
  "log-viewer": logViewerView,
  graph: graphView,
  "action-form": actionFormView,
  iframe: iframeView,
};

/** Build the view-model for one provider widget; unknown types ⇒ null (caller renders unsupported). */
export function providerView(type, context = {}) {
  const builder = BUILDERS[type];
  if (!builder) return null;
  return builder(context);
}

export function hasProvider(type) {
  return Boolean(BUILDERS[type]);
}

export function providerTypes() {
  return [...PROVIDER_TYPES];
}
