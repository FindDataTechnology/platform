// ── Steward team contract: three-layer entry + owner decision discipline ─────
// (openspec: facet-steward-team, task 1.2 / blueprint us-steward-three-layer-interface)
//
// Pure function leaf module: imports nothing, touches no database, writes no
// ledger. The real runtime wiring (server routes / MCP) is a later change —
// this module owns the judgeable contract only.
//
// Three exported behaviours:
//   1. classifyInbound   — one inbound item → one of the three layers
//                          (team / owner / coordination) and its route.
//                          Layered on the existing contracts instead of a
//                          second set: team traffic goes through
//                          `agent-team-serving` (team-level a2a) or
//                          `agent-fleet-orchestration` (dispatch lane);
//                          owner decisions go through the existing decision
//                          lane (`agent-fleet-decision-lane`); coordination
//                          events always land on a conclusion or the decision
//                          queue (never silently dropped).
//   2. buildDecisionItem — a 拍板项 MUST carry 2–6 structured options AND
//                          traceable evidence. Missing either is refused
//                          (ok:false) — never a half-built item.
//   3. guardOwnerDecision — no owner decision → zero actions; a decision that
//                          is not the owner's → refused (不代拍); an approved
//                          choice outside the item's options → refused.
//   4. admitInbound      — 身份 / 授权 / 配额 at the door: unresolved caller,
//                          caller off the allow-list, missing approval, too
//                          deep, quota exhausted → refused WITH an audit
//                          record (the host persists it; this module writes
//                          nothing). Codes come from the team-serving door's
//                          closed set, so there is no second dialect.
//
// Design notes that must survive edits:
//   - Options follow the existing escalate vocabulary: [{value, label}],
//     2..6 unique non-empty values (server/fleet-decisions.js).
//   - Evidence is a non-empty list of {kind?, ref} entries (or plain strings,
//     normalized to {kind:null, ref}). "缺一拒绝" is a hard refusal, not a
//     warning.
//   - The guard's default is the floor: awaiting a decision is `allowed:false`
//     with an empty `actions` array, never an implicit approval.

export const LAYERS = Object.freeze(["team", "owner", "coordination"]);

export const ACTIONS = Object.freeze({
  team: Object.freeze(["accept", "dispatch", "result"]),
  owner: Object.freeze(["clarify", "decide", "report", "escalate"]),
  coordination: Object.freeze(["reconcile", "archive", "exception"]),
});

export const SEVERITIES = Object.freeze(["low", "normal", "high"]);
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;
export const MAX_QUESTION_CHARS = 500;

// Sender aliases → layer. Canonical is the layer name itself; the aliases are
// the shapes a caller actually has at the edge (a peer team, an a2a envelope,
// the main user, the runtime).
const SOURCE_LAYERS = Object.freeze({
  team: "team",
  "peer-team": "team",
  "external-team": "team",
  external: "team",
  owner: "owner",
  user: "owner",
  "main-user": "owner",
  system: "coordination",
  coordination: "coordination",
});

// Actions are disjoint across layers, so a bare action can name its layer.
const ACTION_LAYERS = Object.freeze(
  Object.fromEntries(LAYERS.flatMap((layer) => ACTIONS[layer].map((action) => [action, layer]))),
);

// The contract each layer/action is routed onto. Existing contract names are
// reused (design D3) so the steward team never becomes a second endpoint.
const ROUTES = Object.freeze({
  "team:accept": Object.freeze({ contract: "agent-team-serving", entry: "team-level-a2a" }),
  "team:dispatch": Object.freeze({ contract: "agent-fleet-orchestration", entry: "dispatch-lane" }),
  "team:result": Object.freeze({ contract: "agent-fleet-orchestration", entry: "dispatch-lane" }),
  "owner:clarify": Object.freeze({ contract: "owner-channel", entry: "conversation" }),
  "owner:report": Object.freeze({ contract: "owner-channel", entry: "conversation" }),
  "owner:decide": Object.freeze({ contract: "agent-fleet-decision-lane", entry: "owner-decision-queue" }),
  "owner:escalate": Object.freeze({ contract: "agent-fleet-decision-lane", entry: "owner-decision-queue" }),
  "coordination:reconcile": Object.freeze({ contract: "coordination-queue", entry: "conclusion-or-decision-queue" }),
  "coordination:archive": Object.freeze({ contract: "coordination-queue", entry: "conclusion-or-decision-queue" }),
  "coordination:exception": Object.freeze({ contract: "coordination-queue", entry: "conclusion-or-decision-queue" }),
});

function token(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Classify ONE inbound item into the three-layer interface.
 *
 * Input: { source?, kind }
 *   source — team | peer-team | external-team | external | owner | user |
 *            main-user | system | coordination (optional if kind names the layer)
 *   kind   — one of ACTIONS[layer]: team {accept, dispatch, result},
 *            owner {clarify, decide, report, escalate},
 *            coordination {reconcile, archive, exception}
 *
 * Returns { ok:true, layer, action, route:{contract, entry}, trace:true }
 * or { ok:false, layer:null, action:null, error } — an unknown or conflicting
 * envelope is refused explicitly, never guessed into a layer.
 */
export function classifyInbound(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, layer: null, action: null, error: "inbound must be an object with source/kind" };
  }
  const sourceRaw = token(input.source);
  const kindRaw = token(input.kind);
  if (!kindRaw) {
    return { ok: false, layer: null, action: null, error: "inbound.kind is required" };
  }
  const kindLayer = ACTION_LAYERS[kindRaw];
  if (!kindLayer) {
    return { ok: false, layer: null, action: null, error: `unknown inbound kind: ${kindRaw}` };
  }
  let sourceLayer = null;
  if (sourceRaw) {
    sourceLayer = SOURCE_LAYERS[sourceRaw];
    if (!sourceLayer) {
      return { ok: false, layer: null, action: null, error: `unknown inbound source: ${sourceRaw}` };
    }
    if (sourceLayer !== kindLayer) {
      return {
        ok: false,
        layer: null,
        action: null,
        error: `source "${sourceRaw}" belongs to layer "${sourceLayer}" but kind "${kindRaw}" belongs to layer "${kindLayer}"`,
      };
    }
  }
  const layer = kindLayer;
  const route = ROUTES[`${layer}:${kindRaw}`];
  if (!route) {
    return { ok: false, layer: null, action: null, error: `no route declared for ${layer}:${kindRaw}` };
  }
  return {
    ok: true,
    layer,
    action: kindRaw,
    route: { contract: route.contract, entry: route.entry },
    trace: true,
  };
}

function normalizeOptions(options) {
  if (!Array.isArray(options)) {
    return { error: `options must be an array of ${MIN_OPTIONS} to ${MAX_OPTIONS} entries` };
  }
  if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) {
    return { error: `options must have ${MIN_OPTIONS} to ${MAX_OPTIONS} entries (got ${options.length})` };
  }
  const out = [];
  const values = new Set();
  for (let i = 0; i < options.length; i += 1) {
    const opt = options[i];
    if (!opt || typeof opt !== "object" || Array.isArray(opt)) {
      return { error: `option[${i}] must be an object with value and label` };
    }
    const value = typeof opt.value === "string" ? opt.value.trim() : "";
    const label = typeof opt.label === "string" ? opt.label.trim() : "";
    if (!value || !label) {
      return { error: `option[${i}] needs a non-empty value and label` };
    }
    if (values.has(value)) {
      return { error: `duplicate option value: ${value}` };
    }
    values.add(value);
    out.push({ value, label });
  }
  return { options: out, values };
}

function normalizeEvidence(evidence) {
  if (evidence === undefined || evidence === null) {
    return { error: "evidence is required — a decision item cannot be raised without traceable evidence" };
  }
  const raw = Array.isArray(evidence) ? evidence : [evidence];
  const out = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      const ref = entry.trim();
      if (!ref) return { error: "evidence entries must be non-empty" };
      out.push({ kind: null, ref });
      continue;
    }
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const ref = typeof entry.ref === "string" ? entry.ref.trim() : "";
      if (!ref) return { error: "each evidence object needs a non-empty ref" };
      const kind = typeof entry.kind === "string" && entry.kind.trim() ? entry.kind.trim() : null;
      out.push({ kind, ref });
      continue;
    }
    return { error: "evidence entries must be non-empty strings or { kind?, ref }" };
  }
  if (out.length === 0) {
    return { error: "evidence is required — a decision item cannot be raised without traceable evidence" };
  }
  return { evidence: out };
}

/**
 * Build (and validate) a 拍板项 for the main user.
 *
 * Input: { id?, question, options, evidence, severity?, recommendation? }
 *   question        — non-empty string, ≤500 chars.
 *   options         — 2..6 entries of { value, label }, values unique.
 *   evidence        — REQUIRED: non-empty string, { kind?, ref }, or a
 *                     non-empty array of either.
 *   severity        — low | normal | high (default "normal").
 *   recommendation  — optional; must name one of the option values.
 *
 * Returns { ok:true, item } with normalized options/evidence, or
 * { ok:false, error }. Any missing half (options out of range, evidence
 * missing/empty) is refused outright.
 */
export function buildDecisionItem(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "decision input must be an object" };
  }
  const question = typeof input.question === "string" ? input.question.trim() : "";
  if (!question) return { ok: false, error: "question is required" };
  if (question.length > MAX_QUESTION_CHARS) {
    return { ok: false, error: `question exceeds ${MAX_QUESTION_CHARS} characters` };
  }

  const opt = normalizeOptions(input.options);
  if (opt.error) return { ok: false, error: opt.error };

  const ev = normalizeEvidence(input.evidence);
  if (ev.error) return { ok: false, error: ev.error };

  const severity = input.severity === undefined || input.severity === null ? "normal" : input.severity;
  if (!SEVERITIES.includes(severity)) {
    return { ok: false, error: `severity must be one of ${SEVERITIES.join(", ")}` };
  }

  let recommendation = null;
  if (input.recommendation !== undefined && input.recommendation !== null) {
    const rec = typeof input.recommendation === "string" ? input.recommendation.trim() : "";
    if (!rec || !opt.values.has(rec)) {
      return { ok: false, error: "recommendation must name one of the option values" };
    }
    recommendation = rec;
  }

  const item = {
    ...(typeof input.id === "string" && input.id.trim() ? { id: input.id.trim() } : {}),
    question,
    options: opt.options,
    evidence: ev.evidence,
    severity,
    recommendation,
  };
  return { ok: true, item };
}

function emptyGuard(extra) {
  return { ok: true, decided: false, allowed: false, actions: [], ...extra };
}

/**
 * Gate any landing/execution behind the owner's actual decision.
 *
 * Input:
 *   item     — a 拍板项 (validated again: 2–6 options + evidence are required
 *              even when a decision is present).
 *   decision — the owner's reply: { by:"owner", kind:"approve"|"reject",
 *              choice?, note? } — or null/undefined when the owner has not
 *              decided yet.
 *
 * Returns:
 *   • no decision       → { ok:true, decided:false, allowed:false, actions:[] }
 *   • owner approve     → { ok:true, decided:true, allowed:true, outcome:"approved",
 *                           choice, actions:[{ type:"apply-owner-decision", ... }] }
 *   • owner reject      → { ok:true, decided:true, allowed:false, outcome:"rejected",
 *                           actions:[] }
 *   • decision not by owner / choice outside options / invalid item / invalid
 *     kind              → { ok:false, decided:false, allowed:false, actions:[],
 *                           error } — never a self-made decision, never a landing.
 */
export function guardOwnerDecision(item, decision) {
  const check = buildDecisionItem(item);
  if (!check.ok) {
    return { ok: false, decided: false, allowed: false, actions: [], error: `invalid decision item: ${check.error}` };
  }
  const validItem = check.item;

  if (decision === undefined || decision === null) {
    return emptyGuard({ reason: "awaiting-owner-decision" });
  }
  if (typeof decision !== "object" || Array.isArray(decision)) {
    return { ok: false, decided: false, allowed: false, actions: [], error: "owner decision must be an object" };
  }

  const by = token(decision.by);
  if (by !== "owner") {
    return {
      ok: false,
      decided: false,
      allowed: false,
      actions: [],
      error: 'only the owner may decide — decision.by must be "owner" (steward must not decide on the owner\'s behalf)',
    };
  }

  const kind = token(decision.kind);
  const note = typeof decision.note === "string" && decision.note.trim() ? decision.note.trim() : null;
  if (kind === "reject") {
    return {
      ok: true,
      decided: true,
      allowed: false,
      outcome: "rejected",
      note,
      actions: [],
    };
  }
  if (kind !== "approve") {
    return {
      ok: false,
      decided: false,
      allowed: false,
      actions: [],
      error: `owner decision kind must be "approve" or "reject" (got ${JSON.stringify(decision.kind ?? null)})`,
    };
  }

  const choice = typeof decision.choice === "string" ? decision.choice.trim() : "";
  const chosen = validItem.options.find((o) => o.value === choice);
  if (!chosen) {
    return {
      ok: false,
      decided: false,
      allowed: false,
      actions: [],
      error: `choice must be one of: ${validItem.options.map((o) => o.value).join(", ")}`,
    };
  }

  return {
    ok: true,
    decided: true,
    allowed: true,
    outcome: "approved",
    choice: chosen.value,
    ...(note ? { note } : {}),
    actions: [
      {
        type: "apply-owner-decision",
        choice: chosen.value,
        label: chosen.label,
        ...(note ? { note } : {}),
      },
    ],
  };
}

// ── Entry admission (身份 / 授权 / 配额 at the door, 拒绝必留痕) ──────────────
//
// The routing table above says *where* an inbound item goes; it does not say
// whether it may come in at all. The spec's a2a scenario is explicit: 身份、
// 授权、配额在入口判定，越权被拒并留痕. A hardcoded `trace: true` is a claim,
// not a record — so admission returns the audit record itself and the host is
// required to persist it (this module still writes nothing; design D2).
//
// The codes are the SAME closed set the existing team-serving door already
// speaks (server/team-serving-policy.js::SERVING_ERROR_CODES), so the steward
// team never becomes a second dialect. Only the ones an entrance gate can
// return are re-used here; `invalid_envelope` is the contract layer's own
// answer to an unclassifiable item (not a serving decision).
export const ADMISSION_CODES = Object.freeze([
  "invalid_envelope",
  "not_found",
  "team_paused",
  "unauthorized",
  "not_listed",
  "needs_approval",
  "depth_exceeded",
  "quota_exceeded",
]);

const QUOTA_FIELDS = Object.freeze(["calls", "tokens", "usd"]);

export const AUDIT_KIND = "steward-team-admission";

function callerSubject(caller) {
  if (!caller || typeof caller !== "object" || Array.isArray(caller)) return "";
  return typeof caller.subject === "string" ? caller.subject.trim() : "";
}

function quotaExhaustedField(quota, usage) {
  if (!quota || typeof quota !== "object" || Array.isArray(quota)) return null;
  const used = usage && typeof usage === "object" && !Array.isArray(usage) ? usage : {};
  for (const field of QUOTA_FIELDS) {
    const limit = quota[`${field}PerDay`];
    if (Number.isFinite(limit) && Number(used[field] ?? 0) >= limit) return field;
  }
  return null;
}

/**
 * Admit (or refuse) ONE inbound item at the steward team's door.
 *
 * Input:
 *   inbound — the envelope `classifyInbound` understands ({ source?, kind }).
 *   caller  — { subject } for the resolved caller; null/absent = unresolved.
 *   entry   — the team's own published facts:
 *             state     "active" | "paused" | "archived" (default "active")
 *             owner     the main user's subject — never gated by its own list
 *             visibility "open" | "listed" (default "listed")
 *             callers   allow-list of subjects (absent/empty = NOBODY, never
 *                       "everyone" — same rule as the team-serving door)
 *             approvals [{ subject, expiresAt? }] for the listed+approval path
 *             quota     { callsPerDay?, tokensPerDay?, usdPerDay? }
 *             usage     { calls?, tokens?, usd? }
 *             maxDepth  delegation bound
 *   depth   — inbound delegation depth (0/absent = a human)
 *   now     — clock injection; defaults to Date.now
 *
 * Returns, in every branch, an `audit` record that names the decision, the
 * caller, the layer/action and the refusal code (never a team internal). The
 * host MUST persist it; admission itself touches no storage.
 */
export function admitInbound(input) {
  const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const nowFn = typeof req.now === "function" ? req.now : Date.now;
  // One clock read: the audit stamp and the approval-expiry comparison must not
  // observe two different instants.
  const nowMs = nowFn();
  const at = new Date(nowMs).toISOString();
  const classified = classifyInbound(req.inbound);
  const subject = callerSubject(req.caller);
  const entry = req.entry && typeof req.entry === "object" && !Array.isArray(req.entry) ? req.entry : {};
  const depth = Number.isFinite(req.depth) ? req.depth : 0;

  const refuse = (code, detail = null) => ({
    ok: false,
    admitted: false,
    code,
    detail,
    audit: {
      kind: AUDIT_KIND,
      at,
      layer: classified.ok ? classified.layer : null,
      action: classified.ok ? classified.action : null,
      caller: subject || null,
      decision: "refused",
      code,
      detail,
      trace: true,
    },
  });

  // 1. An envelope nobody can classify is refused as such — never guessed in.
  if (!classified.ok) return refuse("invalid_envelope", { error: classified.error });

  // 2. A team that is gone or paused has no door. Two facts, two codes.
  if (entry.state === "archived") return refuse("not_found");
  if (entry.state !== undefined && entry.state !== null && entry.state !== "active") {
    return refuse("team_paused");
  }

  // 3. Identity: a stranger learns nothing about the team before proving who
  //    they are.
  if (!subject) return refuse("unauthorized");

  // 4. Authorization. The owner is never gated by its own allow-list (it is
  //    the party paying for it) — same exemption as the team-serving door.
  const isOwner = typeof entry.owner === "string" && entry.owner.trim() === subject;
  if (!isOwner) {
    const allowList = Array.isArray(entry.callers) ? entry.callers : [];
    if (!allowList.includes(subject)) {
      if (entry.visibility === "open") return refuse("not_listed");
      const approvals = Array.isArray(entry.approvals) ? entry.approvals : [];
      const approved = approvals.some(
        (a) =>
          a &&
          typeof a === "object" &&
          typeof a.subject === "string" &&
          a.subject.trim() === subject &&
          (a.expiresAt === undefined || a.expiresAt === null || a.expiresAt > nowMs),
      );
      if (!approved) return refuse("needs_approval");
    }
  }

  // 5. Depth before quota: a chain too deep may not spend the budget just to
  //    be refused one step later.
  if (Number.isFinite(entry.maxDepth) && depth >= entry.maxDepth) {
    return refuse("depth_exceeded", { max: entry.maxDepth });
  }

  // 6. Quota — only the exhausted field is named (a published number), never a
  //    prompt / member / key.
  const exhausted = quotaExhaustedField(entry.quota, entry.usage);
  if (exhausted) return refuse("quota_exceeded", { field: exhausted });

  return {
    ok: true,
    admitted: true,
    code: null,
    route: { contract: classified.route.contract, entry: classified.route.entry },
    audit: {
      kind: AUDIT_KIND,
      at,
      layer: classified.layer,
      action: classified.action,
      caller: subject,
      decision: "admitted",
      code: null,
      detail: null,
      trace: true,
    },
  };
}