// ── Console block builders (openspec: add-pack-console) ──────────────────────
//
// One builder per console block. A builder is a PURE projection over reads the
// caller already has: it never opens a DB, never resolves a target and never
// fetches — the route hands in `db`, the member views and the params.
//
// Why injection instead of importing the fleet route: `memberView` lives in
// `server/routes/fleets.js` together with `resolveTarget` (which `server.js`
// consumes through `resolveFleetTarget`). Importing the route module from here
// would make the route ↔ builder pair a cycle and would drag `dsh-profile.js`
// into this module's import graph — the exact shape of the env-freeze incident
// (a new top-level import reordering module-level constants). So the route
// injects `memberView`, and this module only depends on the DB handle it is
// given. Extracting `memberView` into its own module is a later, separate move.
//
// Absence discipline: a block with no data returns `state: "absent"` plus a
// machine-readable reason. It NEVER fabricates a row, a zero or an estimate —
// "no reports yet" and "zero deliverables" are opposite readings on a console
// a human acts on.

import { reportTimelineEntry } from "../fleet-reports.js";
// Zero-dependency module (no imports of its own): safe to pull in here.
import { expandedEdges } from "../fleet-orchestration.js";
// The SAME acceptance projection the detail page reads — one function, so an
// assertion's kind is named identically on the market page and on a console.
import { deriveAcceptance } from "../../lib/team-derivation.js";
// The ONE wave projection (cluster lanes / reviews / posts / completed /
// metrics / stale). The console block reuses it instead of keeping a second,
// narrower shape: `server/workbench/index.js` only imports the same wave
// ledger this module already imports, so this adds no new module to the
// import graph (no reorder/env-freeze risk).
import { buildWaveView } from "../workbench/index.js";

/**
 * The declared contract, or null when the pack declares neither half.
 *
 * `surface` decides exposure HERE, on the server (D3): the public page must not
 * be able to render what the response never carried. `monitoring.notify` names
 * an internal channel and is dropped on the share surface; acceptance carries no
 * rubric at all (deriveAcceptance never projects it).
 */
function contractOf(manifest, surface) {
  if (!manifest || typeof manifest !== "object") return null;
  const acceptance = deriveAcceptance(manifest);
  const mon = manifest.monitoring && typeof manifest.monitoring === "object" ? manifest.monitoring : null;
  if (acceptance.length === 0 && !mon) return null;

  let monitoring = null;
  if (mon) {
    monitoring = {
      anomaly_criteria: Array.isArray(mon.anomaly_criteria) ? mon.anomaly_criteria.filter((c) => typeof c === "string" && c.trim()) : [],
      escalate: {
        threshold: typeof mon.escalate?.threshold === "string" ? mon.escalate.threshold : "",
        severity_default: typeof mon.escalate?.severity_default === "string" ? mon.escalate.severity_default : null,
      },
    };
    // The internal channel is platform-only; the share surface gets the rules
    // without the routing target.
    if (surface !== "share" && typeof mon.notify === "string") monitoring.notify = mon.notify;
  }
  return { acceptance, ...(monitoring ? { monitoring } : {}) };
}

// Stripped from every block when the caller asks for the share surface. The
// console spec forbids the public page from carrying model/roster/tool-face
// information; stripping happens HERE so a new block cannot forget it.
export const SHARE_STRIPPED_MEMBER_FIELDS = [
  "model",
  "fallbackModel",
  "effectiveModel",
  "modelNotice",
  "effort",
  "contextBudget",
  "carrier",
  "inputPolicy",
  "effectiveInputPolicy",
  "taskId",
  "lastTurn",
  "failureStreak",
  "failingSince",
  "lastErrorKind",
  "consecutiveFailures",
];

const DEFAULT_STREAM_LIMIT = 8;
const DEFAULT_DECISION_LIMIT = 5;

function clampLimit(value, fallback, max) {
  return Number.isInteger(value) && value > 0 ? Math.min(value, max) : fallback;
}

function absent(reason) {
  return { state: "absent", absentReason: reason };
}

function ready(data) {
  return { state: "ready", data };
}

// The team roster: who is on duty and what each post last reported. This is the
// console's headline block — deliberately narrower than the owner cockpit's
// canvas (no orchestration edges, no drawer payloads).
function buildTeam({ fleet, members, now, surface }) {
  if (!members.length) return absent("no_members");
  const statusCounts = {};
  for (const m of members) statusCounts[m.status] = (statusCounts[m.status] ?? 0) + 1;
  const roster = members.map((m) => {
    const post = {
      id: m.id,
      title: m.title,
      // 模板 ref（merge-member-status-into-linked-console 5.2）：跨域对齐的稳定键。
      ref: m.ref ?? null,
      parentId: m.parentId,
      targetKind: m.target?.kind ?? null,
      status: m.status,
      statusReason: m.statusReason ?? null,
      kpiSlots: m.kpiSlots ?? [],
      cadence: m.cadence ?? null,
      latestReportAt: m.latestReport?.at ?? null,
      missedRounds: m.missedRounds ?? 0,
      skippedRounds: m.skippedRounds ?? 0,
      // Runtime role state (genome/organs), same read the cockpit uses. The
      // share surface never carries it — genome pack ids are internal config.
      roleState: surface === "share" ? null : m.roleState ?? null,
    };
    if (surface === "share") {
      for (const field of SHARE_STRIPPED_MEMBER_FIELDS) delete post[field];
    }
    return post;
  });
  return ready({
    fleet: { id: fleet.id, name: fleet.name, state: fleet.state },
    statusCounts,
    members: roster,
    sampledAt: now,
  });
}

// The daily stream: each post's newest report, missing posts first — the same
// ordering rule the cockpit's stream uses (a silent post is the interesting
// one). Rows come from the shared timeline mapper so the console and the drawer
// cannot disagree about a row's shape.
function buildStream({ members, params, now }) {
  const limit = clampLimit(params?.limit, DEFAULT_STREAM_LIMIT, 20);
  const rows = members
    .map((m) => ({
      memberId: m.id,
      title: m.title,
      status: m.status,
      report: m.latestReport?.at ? m.latestReport : null,
    }))
    .sort((a, b) => {
      if (a.status === "missing" && b.status !== "missing") return -1;
      if (b.status === "missing" && a.status !== "missing") return 1;
      return (b.report?.at ?? 0) - (a.report?.at ?? 0);
    })
    .slice(0, limit);
  if (!rows.some((r) => r.report)) return absent("no_reports");
  return ready({
    entries: rows.map((r) => ({
      memberId: r.memberId,
      title: r.title,
      status: r.status,
      report: r.report ? reportTimelineEntry({ ...r.report, createdAt: r.report.at, metrics: r.report.slots ?? [] }) : null,
    })),
    sampledAt: now,
  });
}

// KPI wall: declared slots across the roster, each with its latest value and
// the system-computed trend. A slot nobody reported is absent, not zero.
function buildKpi({ members, now }) {
  const bySlot = new Map();
  for (const m of members) {
    for (const slot of m.latestReport?.slots ?? []) {
      const row = bySlot.get(slot.key) ?? {
        key: slot.key,
        label: slot.label,
        unit: slot.unit ?? null,
        posts: [],
      };
      row.posts.push({ memberId: m.id, title: m.title, value: slot.value, trend: slot.trend ?? null });
      bySlot.set(slot.key, row);
    }
  }
  if (!bySlot.size) return absent("no_reported_kpis");
  return ready({ slots: [...bySlot.values()], sampledAt: now });
}

// Decision banner: open items, severity first then closest to policy expiry —
// the same ordering the cockpit applies, reached through the same fields.
function buildDecisions({ db, fleet, members, params, now }) {
  const limit = clampLimit(params?.limit, DEFAULT_DECISION_LIMIT, 20);
  const policy = fleet.decisionPolicy ?? { expiryHours: 72 };
  const expiryMs = policy.expiryHours > 0 ? policy.expiryHours * 3600_000 : null;
  let items = db
    .listDecisions({ fleetId: fleet.id, state: "open" })
    .map((item) => ({
      id: item.id,
      severity: item.severity,
      memberId: item.memberId,
      memberTitle: members.find((m) => m.id === item.memberId)?.title ?? null,
      // Decision rows carry `question` (the db column); `summary` is kept as
      // a fallback for rows written by other lanes.
      summary: item.question ?? item.summary ?? item.title ?? null,
      // The answerable choices, so a client can send `choice` (the run domain's
      // validateResolution requires it for approve). Absent/empty = binary.
      options: Array.isArray(item.options) ? item.options : [],
      submittedAt: item.submittedAt,
      expiresAt: expiryMs ? item.submittedAt + expiryMs : null,
    }));
  if (params?.severity === "high") items = items.filter((i) => i.severity === "high");
  const sev = { high: 0, normal: 1, low: 2 };
  items.sort((a, b) => {
    if (sev[a.severity] !== sev[b.severity]) return sev[a.severity] - sev[b.severity];
    return (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity);
  });
  if (!items.length) return absent("no_open_decisions");
  return ready({ open: items.length, items: items.slice(0, limit), sampledAt: now });
}

// Spend: the projection the owner spend endpoint already serves. Absent when
// the fleet has recorded no runs at all — an unpriced window stays null inside
// a readable block (honest absence inside data, not a fabricated zero).
function buildSpend({ db, fleet, params, now }) {
  const window = params?.window ?? "7d";
  const projection = db.spendProjection(fleet.id, { now });
  const all = projection.allTime ?? {};
  if (!(all.runs > 0) && !(all.turns > 0)) return absent("no_run_records");
  const selected = window === "24h" || window === "30d" ? window : "7d";
  return ready({
    window: selected,
    ...projection.windows[selected],
    allTime: all,
    baseline: projection.baseline,
    sampledAt: projection.sampledAt ?? now,
  });
}

// Orchestration: the DECLARED structure plus its read-time expansion. Absent
// when the fleet declared none — "no edges declared" is a legitimate state.
function buildOrchestration({ fleet, members, now }) {
  const declared = fleet.orchestration ?? null;
  if (!declared) return absent("not_declared");
  let expanded = null;
  try {
    // Declared edges plus the implicit report edges the org tree implies —
    // the same derivation the cockpit renders.
    expanded = expandedEdges({ members, orchestration: declared });
  } catch {
    // A malformed declaration must not take the page down; the block reports
    // the honest reason and the rest of the console still renders.
    return absent("declaration_unreadable");
  }
  return ready({ declared, expanded, sampledAt: now });
}

// Wave (潮汐波次泳道, add-tide-coding-domain 4.5): the latest open wave for this
// fleet, projected read-only. The projection itself is shared with the workbench
// view (`buildWaveView`): cluster lanes, hold locks, escalation inbox, per-change
// reviews, live posts, completed lanes, the review distribution and staleness.
// Keeping one projection is the point — the console block and any other wave
// reading must never disagree about a wave.
//
// Absent when the fleet has never opened a wave: "no wave yet" is a legitimate
// state and must never render as an empty green dashboard. An unreadable store
// is a DIFFERENT state (`declaration_unreadable`) — never collapsed into it.
function buildWave({ db, fleet, surface, now }) {
  let view;
  try {
    // `db` lets the projection read the fleet's live posts/turn state; the
    // wave ledger itself stays behind the single fleet-scoped lookup.
    view = buildWaveView({ fleetId: fleet.id, now, db });
  } catch {
    // A wave store that cannot be read is not "no wave" — say which it is.
    return absent("declaration_unreadable");
  }
  if (!view?.wave) return absent("not_declared");

  // The console wire shape stays flat where it always was (`holder` is the
  // agent string the console block declares), and gains the full projection:
  // per-cluster `reviews`, plus `posts` / `completed` / `metrics` / `stale`.
  const clusters = view.clusters.map((c) => ({
    clusterId: c.clusterId,
    changeIds: c.changeIds,
    sharedFiles: c.sharedFiles,
    width: c.width,
    status: c.status,
    holder: c.holder?.agent ?? null,
    holderRole: c.holder?.role ?? null,
    holderBranch: c.holder?.branch ?? null,
    holderStartedAt: c.holder?.startedAt ?? null,
    holderRunningMs: c.holder?.runningMs ?? null,
    reviews: c.reviews,
  }));

  // Share surface: a post's executor (harness) and spend are internal facts —
  // the same discipline buildTeam applies to a member's model fields.
  const posts =
    surface === "share"
      ? view.posts.map(({ harness, tokens, ...rest }) => rest)
      : view.posts;

  return ready({
    waveId: view.wave.waveId,
    fleetId: fleet.id,
    capacity: view.wave.capacity,
    wipLimit: view.wave.wipLimit,
    wipUsed: view.wave.wipUsed,
    status: view.wave.status,
    clusterCount: view.wave.clusterCount,
    mergedCount: view.wave.mergedCount,
    openEscalations: view.wave.openEscalations,
    blockingEscalations: view.wave.blockingEscalations,
    startedAt: view.wave.startedAt,
    runningMs: view.wave.runningMs,
    clusters,
    escalations: view.escalations,
    posts,
    completed: view.completed,
    metrics: view.metrics,
    stale: view.wave.stale,
    sampledAt: now,
  });
}

export const CONSOLE_BLOCK_BUILDERS = {
  team: buildTeam,
  stream: buildStream,
  kpi: buildKpi,
  decisions: buildDecisions,
  spend: buildSpend,
  orchestration: buildOrchestration,
  wave: buildWave,
};

/**
 * Assemble the console view model for one fleet and one surface.
 *
 * `section` is the pack's validated `console` declaration. Blocks not declared
 * for this surface are omitted entirely (server-side cut — the response never
 * carries their titles or data).
 */
export function buildConsoleViewModel({
  section,
  surface = "platform",
  db,
  fleet,
  tasks = new Map(),
  model = null,
  now = Date.now(),
  memberView,
  /** The team's installed pack manifest — the source both `console` and the
   *  contract fields are read from. Only these two static sections are read
   *  here; nothing else in the manifest reaches this view. */
  installedManifest = null,
}) {
  const blocks = Array.isArray(section?.blocks) ? section.blocks : [];

  // The declared contract rides BESIDE the reading blocks (surface-team-contract-
  // on-console D1). It is not a block: a block is a projection of runtime state,
  // and putting a static declaration through that pipeline would give "where does
  // this come from" two answers.
  const contract = contractOf(installedManifest, surface);
  // Derive the member views ONCE per request: every block reads the same
  // snapshot, so a block boundary can never show two different member states.
  const members = db
    .listMembers(fleet.id)
    .map((m) => memberView(db, fleet, m, tasks, { now, model }));
  // Role states ride alongside the roster (add-pack-console: role-state on the
  // team block) — one read per request, same snapshot discipline.
  const roleByMember = new Map(db.listRoleStates(fleet.id).map((r) => [r.memberId, r]));
  for (const m of members) m.roleState = roleByMember.get(m.id) ?? null;

  const out = [];
  for (const entry of blocks) {
    const surfaces = Array.isArray(entry.surfaces) && entry.surfaces.length ? entry.surfaces : ["platform", "share"];
    if (!surfaces.includes(surface)) continue; // server-side cut
    const builder = CONSOLE_BLOCK_BUILDERS[entry.block];
    if (!builder) {
      out.push({ block: entry.block, state: "absent", absentReason: "unknown_block" });
      continue;
    }
    const result = builder({
      db,
      fleet,
      members,
      tasks,
      model,
      params: entry.params ?? {},
      surface,
      now,
    });
    out.push({ block: entry.block, ...result });
  }

  return {
    v: 1,
    fleet: { id: fleet.id, name: fleet.name, state: fleet.state },
    surface,
    headline: resolveHeadline(section?.headline, out),
    blocks: out,
    // The declared contract (surface-team-contract-on-console). Beside `blocks`,
    // never inside them: blocks read runtime state, while acceptance/monitoring
    // are a declaration frozen at publish time. Absent entirely when the pack
    // declares neither — an empty object would read as "checked, found nothing".
    ...(contract ? { contract } : {}),
    sampledAt: now,
  };
}

// `headline` names "<block>.<field>" inside a declared block. Resolved against
// the assembled blocks: an absent headline block yields null (never 0), and a
// missing field yields null with no fallback guess.
function resolveHeadline(headline, blocks) {
  if (typeof headline !== "string") return null;
  const dot = headline.indexOf(".");
  if (dot <= 0) return null;
  const blockId = headline.slice(0, dot);
  const field = headline.slice(dot + 1);
  const block = blocks.find((b) => b.block === blockId);
  if (!block || block.state !== "ready") return { block: blockId, field, value: null };
  const value = field.split(".").reduce((acc, key) => (acc && typeof acc === "object" ? acc[key] : undefined), block.data);
  return { block: blockId, field, value: value === undefined ? null : value };
}
