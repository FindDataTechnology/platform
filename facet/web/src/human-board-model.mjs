// Pure view model for the usable tide board (openspec tide-board-usable 1.1).
// No React, no fetch: every rule here is testable with node --test.
// The server remains the only judge — this file only groups, labels and links
// what /api/tide/{attention,activity,stories} already returned.

const NO_GATE = "无判词记录";
const UNKNOWN_HEARTBEAT = "判据源状态未知";

const isCi = (id) => /^ci(?:$|[\s:.\-/(])/i.test(String(id ?? "").trim());

/** Epoch ms from an epoch number or an ISO timestamp; null when unreadable. */
function epochOf(value) {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n > 0 ? n : null;
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** Ledger ids are shown without the bl- prefix, but keep the full id for actions. */
export function shortTaskId(taskId) {
  return String(taskId ?? "").replace(/^bl-/, "");
}

/** Latest gate verdict's open checks, truncated to the server's own reason text. */
function reasonTextOf(verdict) {
  const open = Array.isArray(verdict?.open) ? verdict.open : [];
  const fromOpen = open
    .map((c) => {
      const id = c?.id ?? "?";
      const reason = c?.reason == null ? "" : String(c.reason).slice(0, 80);
      return reason ? `${id}: ${reason}` : String(id);
    })
    .filter(Boolean);
  if (fromOpen.length) return fromOpen.join(" · ");
  const missing = Array.isArray(verdict?.missing) ? verdict.missing : [];
  if (missing.length) return missing.map((m) => String(m)).join(" · ");
  return "";
}

/** Card face missing line; no gate record is stated, never left blank. */
export function missingTextOf(item) {
  return reasonTextOf(item?.verdict) || NO_GATE;
}

/** Needs links come from the ledger row; never invented from card ordering. */
export function cardOf(item, { needsByTask = {} } = {}) {
  const taskId = String(item?.taskId ?? "");
  const needs = needsByTask[taskId] ?? item?.needs ?? [];
  return {
    taskId,
    shortId: shortTaskId(taskId),
    changeId: item?.changeId ?? null,
    role: item?.role ?? item?.kind ?? "—",
    status: item?.status ?? "unknown",
    ageMs: item?.ageMs ?? null,
    missing: missingTextOf(item),
    needs: Array.isArray(needs) ? [...needs] : [],
    needsState: needsByTask[taskId] ? "declared" : needsStateOf(item),
  };
}

/**
 * One card's event timeline, newest first. The activity page is bounded
 * (change-wide, newest 200), so the card's latest gate can fall outside it;
 * `gateHint` is the attention row's own verdict snapshot (same ledger, gate
 * time + reasons) and is shown as the gate row when the page lacks the event.
 * `hasGate` is honest: no gate event and no hint means no verdict — callers
 * must not show a guessed one. `visible` keeps the first 20 rows but always
 * includes the latest gate.
 */
export function cardTimelineOf(taskId, events = [], gateHint = null) {
  const rows = (Array.isArray(events) ? events : [])
    .filter((e) => String(e?.taskId ?? "") === String(taskId ?? ""))
    .map((e) => ({
      id: e?.id ?? null,
      at: Number(e?.at) || 0,
      kind: e?.kind ?? "—",
      verdict: e?.verdict ?? null,
      reason: e?.reason ?? null,
      outcome: e?.outcome ?? null,
    }))
    .sort((a, b) => (b.at - a.at) || (Number(b.id) - Number(a.id)));
  const fetchedGate = rows.find((e) => e.kind === "task.gate" && e.verdict) ?? null;
  const hintVerdict =
    gateHint && (gateHint.verdict != null || reasonTextOf(gateHint))
      ? {
          id: null,
          at: epochOf(gateHint.settledAt) ?? 0,
          kind: "task.gate",
          verdict: gateHint.verdict ?? null,
          reason: reasonTextOf(gateHint) || null,
          outcome: null,
          source: "verdict",
        }
      : null;
  const latestGate = fetchedGate ?? hintVerdict;
  const all = hintVerdict && !fetchedGate
    ? [...rows, hintVerdict].sort((a, b) => (b.at - a.at) || (Number(b.id) - Number(a.id)))
    : rows;
  const visible = all.slice(0, 20);
  // The gate is older than everything shown; swapping it into the tail keeps
  // the at-desc order while guaranteeing the verdict is on screen.
  if (latestGate && !visible.includes(latestGate)) visible.splice(visible.length - 1, 1, latestGate);
  return { events: all, visible, hasGate: Boolean(latestGate), latestGate };
}

/** Params for the activity API. `since` is an absolute ms timestamp. */
export function activityParamsOf({ change = null, windowMs = null, now = Date.now() } = {}) {
  const params = {};
  const trimmed = change == null ? "" : String(change).trim();
  if (trimmed) params.change = trimmed;
  if (Number.isFinite(windowMs) && windowMs > 0) params.since = Number(now) - windowMs;
  return params;
}

/**
 * Both activity filters compose on the rows the API returned. The server's own
 * semantics (buildActivityFeed): `total` is the UNTRUNCATED count under the same
 * filters, `count` is the page (limit default 100, ceiling 200). The number the
 * reader sees MUST equal the rows rendered: `consistent` is false only when the
 * two filters changed what matched, not when the page is simply shorter than the
 * backlog (that is `truncated`, and it is said out loud).
 * Empty filters restore the full feed.
 */
export function activityFeedOf(events = [], { change = null, since = null, total = null, limit = null } = {}) {
  const changeId = change == null ? "" : String(change).trim();
  const sinceMs = since == null || since === "" ? null : Number(since);
  const rows = (Array.isArray(events) ? events : []).filter((e) => {
    if (changeId && String(e?.changeId ?? "") !== changeId) return false;
    // Server keeps rows strictly after `since` (buildActivityFeed) — matching it
    // is what makes the local count agree with the server's total.
    if (sinceMs != null && Number.isFinite(sinceMs) && !(Number(e?.at) > sinceMs)) return false;
    return true;
  });
  const serverTotal = Number.isFinite(Number(total)) ? Number(total) : null;
  const pageLimit = Number.isFinite(Number(limit)) ? Number(limit) : null;
  const truncated = serverTotal != null && rows.length >= (pageLimit ?? rows.length) && serverTotal > rows.length;
  return {
    events: rows,
    count: rows.length,
    total: serverTotal,
    truncated,
    consistent: serverTotal == null || rows.length === serverTotal || truncated,
  };
}

/**
 * D4: an expanded wait section renders one page at a time (default 50 rows).
 * Out-of-range offsets clamp to whole pages instead of silently showing fewer.
 */
export function pageOf(items = [], { offset = 0, size = 50 } = {}) {
  const rows = Array.isArray(items) ? items : [];
  const pageSize = Number.isFinite(Number(size)) && Number(size) > 0 ? Number(size) : 50;
  const start = Math.max(0, Math.min(rows.length, Math.floor(Number(offset) || 0)));
  return {
    items: rows.slice(start, start + pageSize),
    offset: start,
    total: rows.length,
    hasMore: start + pageSize < rows.length,
  };
}

/** Story panel data: changes, verdict text, scenario coverage, activity link. */
export function storyDetailOf(story) {
  const changes = (Array.isArray(story?.changes) ? story.changes : []).filter(Boolean).map(String);
  const open = Array.isArray(story?.scenarios?.open) ? story.scenarios.open.filter(Boolean).map(String) : [];
  const total = Number(story?.scenarios?.total) || 0;
  const covered = Number(story?.scenarios?.covered) || 0;
  return {
    storyId: story?.storyId ?? null,
    title: story?.title ?? story?.storyId ?? "—",
    verdict: story?.verdict ?? null,
    declaredStatus: story?.declaredStatus ?? null,
    // Blueprint rows carry reasons as { message } objects (tide-blueprint.mjs
    // reads r.message); render the text, never the raw object ([object Object]).
    reasons: Array.isArray(story?.reasons)
      ? story.reasons.filter(Boolean).map((r) => (r?.message ?? String(r)))
      : [],
    changes,
    coverage: { total, covered, open, noEvidence: open.map((id) => `${id}: 无证据`) },
    activityHref: changes.length
      ? `#/fleets?view=activity&change=${encodeURIComponent(changes[0])}`
      : null,
  };
}

/** "最新判词 X 分钟前" — unknown time must never be rendered as 0 minutes. */
function heartbeatOf(lastVerdictAt, now = Date.now()) {
  const at = epochOf(lastVerdictAt);
  return at != null
    ? `最新判词 ${Math.max(0, Math.round((Number(now) - at) / 60000))} 分钟前`
    : UNKNOWN_HEARTBEAT;
}

export function waitLineOf(count, lastVerdictAt, now = Date.now()) {
  return `等 CI 判词 · ${count} 张 · ${heartbeatOf(lastVerdictAt, now)}`;
}

/**
 * The wait row names what the cards are actually waiting for: a card whose only
 * missing check is `ci` waits for the CI snapshot, an awaiting-verdict/queued
 * card waits for the reader to judge it at all. A mixed bucket says both counts,
 * so the row never labels a non-CI backlog as "等 CI 判词".
 */
export function waitLabelOf({ ci = 0, snapshot = 0 } = {}, lastVerdictAt = null, now = Date.now()) {
  const count = Number(ci) + Number(snapshot);
  const kind = ci && snapshot ? "等判词" : ci ? "等 CI 判词" : "等快照判词";
  const detail = ci && snapshot ? `${count} 张（CI ${ci} · 快照 ${snapshot}）` : `${count} 张`;
  return `${kind} · ${detail} · ${heartbeatOf(lastVerdictAt, now)}`;
}

/** Newest gate time across the attention rows (`settledAt` arrives as ISO). */
export function latestVerdictAtOf(items = []) {
  let best = null;
  for (const item of Array.isArray(items) ? items : []) {
    const at = epochOf(item?.verdict?.settledAt);
    if (at != null && (best == null || at > best)) best = at;
  }
  return best;
}

const isAwaiting = (item) =>
  item?.status === "awaiting-verdict" || item?.awaiting === "verdict" ||
  ["queued", "offered", "ready"].includes(item?.status);

const missingIds = (item) => [
  ...(Array.isArray(item?.verdict?.missing) ? item.verdict.missing : []),
  ...((Array.isArray(item?.verdict?.open) ? item.verdict.open : []).map((c) => c?.id)),
  ...(Array.isArray(item?.missing) ? item.missing : []),
].filter((id) => id != null);

/**
 * Which debt bucket a row belongs to, on the shapes /api/tide/attention really
 * sends (gateSnapshotOf): `no-gate` = the judge has never run for this card
 * (verdict is null — 133 of them on the production ledger), `ci-only` = every
 * open check is the CI snapshot, `real-debt` = something a human owns,
 * `no-debt` = a verdict exists that says all checks pass while the card still
 * sits blocked (a contradiction, so it must not be folded into "等判词").
 */
function debtOf(item) {
  if (item?.verdict == null) return "no-gate";
  const ids = missingIds(item);
  if (!ids.length) return "no-debt";
  return ids.some((id) => !isCi(id)) ? "real-debt" : "ci-only";
}

/** First screen: act (real debt) / watch (running) / wait (folded to one row). */
export function splitAttention(items = [], { now = Date.now(), lastVerdictAt = null } = {}) {
  const rows = Array.isArray(items) ? items : [];
  const act = [], watch = [], wait = [];
  let ciCount = 0, snapshotCount = 0;
  for (const item of rows) {
    const status = item?.status ?? "";
    if (status === "running") { watch.push(item); continue; }
    if (status === "failed") { act.push(item); continue; }
    if (status === "blocked") {
      const debt = debtOf(item);
      if (debt === "ci-only") { wait.push(item); ciCount++; }
      else if (debt === "no-gate") { wait.push(item); snapshotCount++; }
      else act.push(item);
      continue;
    }
    if (isAwaiting(item)) { wait.push(item); snapshotCount++; }
    // done and unknown states are not first-screen work.
  }
  const actChanges = new Map();
  for (const item of act) {
    const key = item?.changeId ?? item?.taskId ?? "—";
    actChanges.set(key, (actChanges.get(key) ?? 0) + 1);
  }
  const waitRow = wait.length
    ? {
        count: wait.length,
        ci: ciCount,
        snapshot: snapshotCount,
        label: waitLabelOf({ ci: ciCount, snapshot: snapshotCount }, lastVerdictAt, now),
        collapsed: true,
        items: wait,
      }
    : null;
  return {
    act: { items: act, groups: [...actChanges].map(([changeId, count]) => ({ changeId, count })) },
    watch: { items: watch, count: watch.length },
    wait: waitRow,
    total: rows.length,
  };
}

/**
 * `task_ledger.needs` is the only source for a card's chain (spec), and the
 * attention face does not project that column — so "no needs on the row" is not
 * the same fact as "this card has no predecessors". `unprojected` must render as
 * a stated gap, never as an empty chain the reader trusts.
 */
export function needsStateOf(item) {
  if (!item || !Object.hasOwn(item, "needs")) return "unprojected";
  const needs = item.needs;
  if (!Array.isArray(needs)) return "unprojected";
  return needs.length ? "declared" : "none";
}

/**
 * Write buttons follow server posture only. A read-only board still lists the
 * candidate actions (`enabled:false` + server reason) — the entry must be
 * visibly disabled, never hidden into "no such feature".
 */
export function cardActionsOf(item, posture) {
  const available = posture?.available === true;
  const actions = ["failed", "blocked"].includes(item?.status) ? ["rework", "ask"] : [];
  return {
    available,
    reason: available ? null : (posture?.reason ?? "—"),
    actions,
    enabled: available,
  };
}
