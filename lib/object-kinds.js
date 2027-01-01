// ── Object kind registry (openspec: object-lens-foundation) ─────────────────
//
// The single address authority for everything a board/flow may point at. Same
// posture as console-blocks-spec.js / board-spec.js: ZERO DEPENDENCIES (the
// gateway imports it, the browser bundles it, no express/DB/server code).
//
// A declaration is DATA, not configuration: `url` here is the ADDRESS SHAPE
// (a template with :fleetId/:id), not an endpoint to call; `actions` name
// existing lane endpoints but the read face NEVER executes them. Forbidden
// keys are rejected at every depth (except the sanctioned top-level `url`
// address shape) so a declaration cannot smuggle a query, script or secret.

export const OBJECT_KINDS = Object.freeze({
  fleet: {
    idShape: "fleetId",
    summary: Object.freeze({ name: 60, state: 16 }),
    url: "/fleets/:id",
    actions: Object.freeze([]),
  },
  run: {
    idShape: "runId",
    summary: Object.freeze({ runId: 40, status: 16, turns: 8 }),
    url: "/fleets/:fleetId?focus=run:<id>",
    actions: Object.freeze([{ name: "inspect", risk: "read", endpoint: "GET /api/fleets/:fleetId/runs/:id" }]),
  },
  turn: {
    idShape: "turnId",
    summary: Object.freeze({ turnId: 40, status: 16, memberTitle: 40, edgeKind: 24 }),
    url: "/fleets/:fleetId?focus=turn:<id>",
    actions: Object.freeze([{ name: "inspect", risk: "read", endpoint: "GET /api/fleets/:fleetId/turns" }]),
  },
  decision: {
    idShape: "d_*",
    summary: Object.freeze({ question: 80, severity: 16, state: 16, memberTitle: 40, suggestedDeadline: 40 }),
    url: "/fleets/:fleetId?focus=decision:<id>",
    actions: Object.freeze([
      { name: "inspect", risk: "read", endpoint: "GET /api/fleets/:fleetId/decisions" },
      { name: "approve", risk: "owner-write", endpoint: "POST /api/fleets/:fleetId/decisions/:id/approve" },
    ]),
  },
  report: {
    idShape: "r_*",
    summary: Object.freeze({ id: 40, summary: 140, memberTitle: 40, source: 16 }),
    url: "/fleets/:fleetId?focus=report:<id>",
    actions: Object.freeze([{ name: "inspect", risk: "read", endpoint: "GET /api/fleets/:fleetId/reports" }]),
  },
  "input-request": {
    idShape: "ir_*",
    summary: Object.freeze({ id: 40, title: 80, state: 16 }),
    url: "/fleets/:fleetId?focus=input-request:<id>",
    actions: Object.freeze([{ name: "inspect", risk: "read", endpoint: "GET /api/input-requests/:id" }]),
  },
  artifact: {
    idShape: "artifactRef",
    summary: Object.freeze({ id: 120, turnId: 40 }),
    url: "/fleets/:fleetId?focus=artifact:<id>",
    actions: Object.freeze([{ name: "inspect", risk: "read", endpoint: "GET /api/files?root=workbench&turn=:turnId" }]),
  },
  agent: {
    idShape: "memberId|presetId",
    summary: Object.freeze({ id: 60, title: 60, targetKind: 16, status: 16 }),
    url: "/fleets/:fleetId?focus=agent:<id>",
    actions: Object.freeze([{ name: "inspect", risk: "read", endpoint: "GET /api/fleets/:fleetId/members/:id" }]),
  },
  deployment: {
    idShape: "agentId",
    summary: Object.freeze({ id: 60, name: 60, mode: 16, endpoint: 120 }),
    url: "/fleets/:fleetId?focus=deployment:<id>",
    actions: Object.freeze([{ name: "inspect", risk: "read", endpoint: "GET /api/catalog" }]),
  },
  // redesign-tide-workbench D5: the workbench's four blocks link to projects,
  // sessions, scheduled tasks, flow cards, machines and library resources. Each
  // kind keeps the same address authority (url template, capped summary) so a
  // link can be generated without the page growing its own URL format.
  project: {
    idShape: "projectId",
    summary: Object.freeze({ id: 60, name: 60, backingPath: 120, owner: 80, createdAt: 40 }),
    url: "/projects?focus=project:<id>",
    actions: Object.freeze([]),
  },
  session: {
    idShape: "sessionId",
    summary: Object.freeze({ id: 60, title: 80, createdAt: 40, updatedAt: 40 }),
    url: "/chat/<id>",
    actions: Object.freeze([]),
  },
  task: {
    idShape: "taskId",
    summary: Object.freeze({ id: 60, title: 80, status: 16, state: 16, prompt: 120 }),
    url: "/tasks?focus=task:<id>",
    actions: Object.freeze([]),
  },
  "flow-card": {
    idShape: "flowCardId",
    summary: Object.freeze({ id: 60, title: 80, state: 16, stationId: 40, flowId: 40 }),
    url: "/flows?focus=flow-card:<id>",
    actions: Object.freeze([]),
  },
  machine: {
    idShape: "deviceId",
    summary: Object.freeze({ deviceId: 60, label: 60, presence: 24, lastSeenAt: 40 }),
    url: "/machines?focus=machine:<id>",
    actions: Object.freeze([]),
  },
  resource: {
    idShape: "resourceId",
    summary: Object.freeze({ id: 60, title: 80, type: 24, createdAt: 40 }),
    url: "/resources?focus=resource:<id>",
    actions: Object.freeze([]),
  },
});

export const OBJECT_KIND_IDS = Object.freeze(Object.keys(OBJECT_KINDS));

// `url` is the one sanctioned key: on a kind entry it is an address TEMPLATE.
// Anywhere else (and every other key below) it is configuration smuggling.
export const FORBIDDEN_OBJECT_KEYS = Object.freeze([
  "uri",
  "query",
  "sql",
  "script",
  "credential",
  "token",
  "apiKey",
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function walk(value, path, errors) {
  if (Array.isArray(value)) {
    value.forEach((child, i) => { walk(child, `${path}[${i}]`, errors); });
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const at = path ? `${path}.${key}` : key;
    if (FORBIDDEN_OBJECT_KEYS.includes(key) || (key === "url" && path !== "")) {
      errors.push(`${at}: forbidden declaration key '${key}'`);
      continue;
    }
    walk(child, at, errors);
  }
}

function checkKind(kind, entry, errors) {
  if (!isPlainObject(entry)) {
    errors.push(`${kind}: entry must be an object`);
    return;
  }
  const allowed = ["idShape", "summary", "url", "actions"];
  for (const key of Object.keys(entry)) {
    if (!allowed.includes(key)) errors.push(`${kind}.${key}: unknown declaration key`);
  }
  if (typeof entry.idShape !== "string" || !entry.idShape) errors.push(`${kind}.idShape: required string`);
  if (typeof entry.url !== "string" || !entry.url) errors.push(`${kind}.url: required address shape`);
  if (!isPlainObject(entry.summary) || Object.keys(entry.summary).length === 0) {
    errors.push(`${kind}.summary: required field/cap map`);
  } else {
    for (const [field, cap] of Object.entries(entry.summary)) {
      if (!Number.isInteger(cap) || cap < 1) errors.push(`${kind}.summary.${field}: cap must be a positive integer`);
    }
  }
  if (!Array.isArray(entry.actions)) errors.push(`${kind}.actions: required array`);
  for (const action of entry.actions ?? []) {
    if (!isPlainObject(action)) {
      errors.push(`${kind}.actions: each action must be an object`);
      continue;
    }
    for (const key of Object.keys(action)) {
      if (!["name", "risk", "endpoint"].includes(key)) errors.push(`${kind}.actions.${key}: unknown declaration key`);
    }
    for (const key of ["name", "risk", "endpoint"]) {
      if (typeof action[key] !== "string" || !action[key]) errors.push(`${kind}.actions.${key}: required string`);
    }
  }
  // The top-level `url` is the address shape; everything nested is data only.
  for (const [key, child] of Object.entries(entry)) {
    if (key !== "url") walk(child, `${kind}.${key}`, errors);
  }
}

/** Returns the list of declaration errors (empty = valid). */
export function validateRegistry(registry = OBJECT_KINDS) {
  const errors = [];
  if (!isPlainObject(registry)) return ["registry: must be an object"];
  for (const [kind, entry] of Object.entries(registry)) checkKind(kind, entry, errors);
  return errors;
}

/** Throws with the offending key path when a declaration is invalid. */
export function assertRegistry(registry = OBJECT_KINDS) {
  const errors = validateRegistry(registry);
  if (errors.length) throw new Error(`object kind registry: ${errors.join("; ")}`);
  return registry;
}

export function assertKnownKind(kind) {
  if (!Object.hasOwn(OBJECT_KINDS, kind)) {
    throw new Error(`unknown object kind '${kind}' (known: ${OBJECT_KIND_IDS.join(", ")})`);
  }
  return kind;
}

/**
 * The ONE summary projection. Every entry point and the read face call this:
 * the declared field subset and char caps are the same object everywhere.
 */
export function projectSummary(kind, raw) {
  assertKnownKind(kind);
  const spec = OBJECT_KINDS[kind];
  const out = {};
  for (const [field, cap] of Object.entries(spec.summary)) {
    const value = raw?.[field] ?? null;
    out[field] = typeof value === "string" && value.length > cap ? value.slice(0, cap) : value;
  }
  return out;
}
