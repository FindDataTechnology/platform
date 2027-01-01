// Pure checks for ops story us-single-point-freedom
// (openspec/changes/archive/2026-12-26-platform-single-node-unpin).
//
// The story has two halves that must stay testable without touching the live
// cluster in unit tests:
//   1. the platform manifest must not pin a single host via
//      nodeSelector.kubernetes.io/hostname; it must use a label selector;
//   2. the selector must leave the platform schedulable on another Ready node
//      when the current node is cordoned / tainted, and the public endpoint
//      must answer 200.
//
// Pure functions consume already-read manifest text / k8s list JSON so the
// same logic drives fixtures, the story probe and the live cluster probe.

export const HOSTNAME_KEY = "kubernetes.io/hostname";

function unquote(s) {
  const t = String(s ?? "").trim();
  return /^(['"]).*\1$/.test(t) ? t.slice(1, -1) : t;
}

/** Drop a trailing YAML comment without touching `#` inside a quoted scalar. */
export function stripYamlComment(line) {
  const src = String(line ?? "");
  let out = "";
  let quote = null;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      out += ch;
      if (ch === quote && src[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(src[i - 1]))) break;
    out += ch;
  }
  return out.trimEnd();
}

function parseInlineMap(text) {
  const entries = {};
  const body = text.trim().replace(/^\{|\}$/g, "");
  for (const part of body.split(",")) {
    const m = part.match(/^\s*([^:]+?)\s*:\s*(.*?)\s*$/);
    if (m && m[1]) entries[unquote(m[1])] = unquote(m[2]);
  }
  return entries;
}

/** All uncommented `nodeSelector:` blocks in a manifest, with their entries. */
export function parseNodeSelectors(manifestText) {
  const lines = String(manifestText ?? "").split(/\r?\n/);
  const selectors = [];
  for (let i = 0; i < lines.length; i += 1) {
    const code = stripYamlComment(lines[i]);
    if (!code.trim()) continue;
    const head = code.match(/^(\s*)nodeSelector:\s*(.*)$/);
    if (!head) continue;
    const baseIndent = head[1].length;
    const rest = head[2].trim();
    const entries = rest.startsWith("{") ? parseInlineMap(rest) : {};
    if (!rest.startsWith("{")) {
      for (let j = i + 1; j < lines.length; j += 1) {
        const raw = stripYamlComment(lines[j]);
        if (!raw.trim()) continue;
        const indent = raw.match(/^\s*/)[0].length;
        if (indent <= baseIndent) break;
        const m = raw.match(/^\s*([^\s:][^:]*?):\s*(.*)$/);
        if (m) entries[unquote(m[1])] = unquote(m[2]);
      }
    }
    selectors.push({ line: i + 1, entries });
  }
  return selectors;
}

function selectorProblem(selector, label) {
  const problems = [];
  for (const [k, v] of Object.entries(selector ?? {})) {
    if (k === HOSTNAME_KEY) problems.push(`${label} 含单节点 hostname 固定值（${HOSTNAME_KEY}=${v}）`);
  }
  if (!Object.keys(selector ?? {}).length) problems.push(`${label} 为空`);
  return problems;
}

/**
 * Check the platform manifest (and optionally the live deployment selector)
 * for a single-hostname nodeSelector pin.
 */
export function evaluatePlatformManifest(manifestText, { liveSelector = null } = {}) {
  const problems = [];
  const selectors = parseNodeSelectors(manifestText);
  if (!selectors.length) problems.push("platform 清单缺 nodeSelector");
  for (const s of selectors) {
    for (const p of selectorProblem(s.entries, `nodeSelector(line ${s.line})`)) problems.push(p);
  }
  const selector = selectors[0]?.entries ?? null;
  if (liveSelector && typeof liveSelector === "object") {
    for (const p of selectorProblem(liveSelector, "live deploy nodeSelector")) problems.push(p);
    if (selector && !problems.length) {
      const liveKeys = Object.keys(liveSelector).sort();
      const manifestKeys = Object.keys(selector).sort();
      const same = JSON.stringify(liveKeys) === JSON.stringify(manifestKeys)
        && liveKeys.every((k) => String(liveSelector[k]) === String(selector[k]));
      if (!same) problems.push(`live nodeSelector ${JSON.stringify(liveSelector)} 与清单 ${JSON.stringify(selector)} 不一致`);
    }
  }
  return { ok: problems.length === 0, problems, selectors, selector };
}

function nodeName(node) {
  return node?.metadata?.name ?? node?.name ?? "";
}
function nodeLabels(node) {
  return node?.metadata?.labels ?? node?.labels ?? {};
}
function nodeSpec(node) {
  return node?.spec ?? {};
}
function nodeReady(node) {
  const cond = (node?.status?.conditions ?? node?.conditions ?? []).find((c) => c?.type === "Ready");
  return cond?.status === "True" || cond?.status === true;
}
function blockingTaints(node) {
  return (nodeSpec(node).taints ?? []).filter((t) => t && (t.effect === "NoSchedule" || t.effect === "NoExecute"));
}

export function selectorMatches(selector, labels) {
  return Object.entries(selector ?? {}).every(([k, v]) => String(labels?.[k]) === String(v));
}

export function isNodeSchedulable(node) {
  return nodeReady(node) && !nodeSpec(node).unschedulable && blockingTaints(node).length === 0;
}

/** Nodes whose labels match the selector, split into schedulable vs blocked. */
export function matchingNodes(nodes, selector) {
  const list = Array.isArray(nodes) ? nodes : (nodes?.items ?? []);
  const labelled = [];
  const schedulable = [];
  for (const n of list) {
    if (!selectorMatches(selector, nodeLabels(n))) continue;
    const name = nodeName(n);
    if (!name) continue;
    labelled.push(name);
    if (isNodeSchedulable(n)) schedulable.push(name);
  }
  return { labelled, schedulable };
}

export function platformPods(pods) {
  const list = Array.isArray(pods) ? pods : (pods?.items ?? []);
  return list.filter((p) => {
    const labels = p?.metadata?.labels ?? {};
    if (labels["app.kubernetes.io/name"] !== undefined) return labels["app.kubernetes.io/name"] === "platform";
    return /^platform-/.test(String(p?.metadata?.name ?? ""));
  });
}

/**
 * Evaluate the failover invariant over manifest/selector + nodes + pods (+ HTTP).
 *
 * Acceptance shape (us-single-point-freedom.A1):
 *   - nodeSelector is label-based, never kubernetes.io/hostname;
 *   - at least two nodes carry the selector labels (the designated host pool);
 *   - a platform pod is Running on a schedulable Ready node matching the selector;
 *   - the original node going out leaves another Ready node (either currently
 *     schedulable as the takeover target, or the already-out labelled node
 *     proves a completed failover);
 *   - the public /api/config endpoint answers 200.
 */
export function evaluatePlatformFreedom({
  manifestText = null,
  selector = null,
  liveSelector = null,
  nodes = null,
  pods = null,
  httpStatus = null,
} = {}) {
  const problems = [];
  let effective = selector && typeof selector === "object" ? selector : null;
  if (manifestText != null) {
    const m = evaluatePlatformManifest(manifestText, { liveSelector });
    if (!m.ok) problems.push(...m.problems);
    effective = m.selector ?? effective;
  } else if (liveSelector && typeof liveSelector === "object") {
    problems.push(...selectorProblem(liveSelector, "live deploy nodeSelector"));
    effective = liveSelector;
  } else if (effective) {
    problems.push(...selectorProblem(effective, "nodeSelector"));
  } else {
    problems.push("缺少 nodeSelector 选择器");
  }

  let labelled = [];
  let schedulable = [];
  if (effective && Object.keys(effective).length) {
    ({ labelled, schedulable } = matchingNodes(nodes, effective));
  }
  if (labelled.length < 2) problems.push(`匹配 nodeSelector ${JSON.stringify(effective)} 的打标签节点 ${labelled.length} 个（需 ≥2）`);
  if (schedulable.length < 1) problems.push(`匹配 nodeSelector ${JSON.stringify(effective)} 的可调度 Ready 节点 0 个`);

  const pList = platformPods(pods);
  const running = pList.filter((p) => p?.status?.phase === "Running" && p?.spec?.nodeName && schedulable.includes(p.spec.nodeName));
  if (!running.length) {
    const shape = pList.map((p) => `${p?.metadata?.name ?? "?"}:${p?.status?.phase ?? "?"}@${p?.spec?.nodeName ?? "-"}`);
    problems.push(`platform pod 未在匹配选择器的可调度 Ready 节点 Running${shape.length ? `（${shape.join(", ")}）` : "（无 platform pod）"}`);
  }
  const podNodes = [...new Set(running.map((p) => p.spec.nodeName))];
  const failoverNodes = schedulable.filter((n) => !podNodes.includes(n));
  const outLabelledNodes = labelled.filter((n) => !schedulable.includes(n));
  if (podNodes.length && !failoverNodes.length && !outLabelledNodes.length) {
    problems.push(`原节点 ${podNodes.join(",")} 出局（taint/cordon）后无其他可接管节点（匹配=${labelled.join(",") || "无"}）`);
  }

  if (httpStatus !== null && httpStatus !== undefined && Number(httpStatus) !== 200) {
    problems.push(`公网 /api/config HTTP ${httpStatus} ≠ 200`);
  }
  return {
    ok: problems.length === 0,
    problems,
    selector: effective ?? null,
    labelledNodes: labelled,
    schedulableNodes: schedulable,
    podNodes,
    failoverNodes,
    outLabelledNodes,
  };
}