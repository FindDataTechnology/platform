// facet/connector-dashboard-routes.js — FACET's own Connector Ability board.
//
// The connector board is a FACET-native read projection over the connector
// Ability, the caller's token-free connector accounts, the Pack binding ledger,
// and (when the caller holds a live connector credential) the tenant-scoped
// connector runtime. It is NOT a proxy for the upstream OpenConnector console:
// every payload here is projected, token-free, and safe to show in a browser.
//
// Two endpoints, each independently degradable:
//   GET /api/connector/dashboard       local FACET facts (ability, accounts, ledger)
//   GET /api/connector/tenant-overview tenant facts (connections, runs, catalog)
//
// Unknown is never rendered as zero: a missing credential or an unreachable
// runtime comes back as `{ state: "unknown", code }`, with no fabricated counts.

import { connectorAbilityDescriptor } from "../lib/connector-ability.js";
import * as connectorCredentials from "../connector-credentials.js";
import * as connectorBindings from "../connector-bindings.js";
import * as db from "../db.js";

export const CONNECTOR_RUN_LIMIT = 50;

export const BINDING_STATUSES = Object.freeze([
  "satisfied",
  "missing",
  "stale",
  "unmapped",
  "undetermined",
  "unwired",
  "deprecated",
]);

const NEEDS_ACTION = new Set(["missing", "stale", "unmapped", "undetermined", "unwired"]);

function operationLabel(value) {
  if (typeof value === "string") return value.trim() || null;
  if (value && typeof value === "object") {
    for (const key of ["operationType", "operation", "action", "actionId"]) {
      if (typeof value[key] === "string" && value[key].trim()) return value[key].trim();
    }
  }
  return null;
}

export function normalizeOperations(operations) {
  if (!Array.isArray(operations)) return [];
  return [...new Set(operations.map(operationLabel).filter(Boolean))];
}

/** Browser-safe projection of one ledger row (no connection IDs or tokens). */
export function projectBindingRow(row) {
  return {
    packId: typeof row?.packId === "string" ? row.packId : "",
    packVersion: row?.packVersion ?? null,
    bindingKey: typeof row?.bindingKey === "string" ? row.bindingKey : "",
    provider: typeof row?.provider === "string" ? row.provider : null,
    operations: normalizeOperations(row?.operations),
    connectionName: typeof row?.connectionName === "string" ? row.connectionName : null,
    status: typeof row?.status === "string" && row.status ? row.status : "undetermined",
    optional: !!row?.optional,
    role: typeof row?.role === "string" && row.role ? row.role : null,
    grantedAt: row?.grantedAt ?? null,
    updatedAt: row?.updatedAt ?? null,
  };
}

export function summarizeBindings(rows) {
  const byStatus = Object.fromEntries(BINDING_STATUSES.map((status) => [status, 0]));
  const packs = new Map();
  let satisfied = 0;
  let needsAction = 0;
  let optionalUnmet = 0;
  let activeTotal = 0;

  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(byStatus, row.status)) byStatus[row.status] += 1;
    else byStatus.other = (byStatus.other ?? 0) + 1;

    // A deprecated row is ledger history (the pack dropped the binding); it is
    // listed for context but never counted as an unmet requirement.
    if (row.status === "deprecated") continue;
    activeTotal += 1;
    let pack = packs.get(row.packId);
    if (!pack) {
      pack = { packId: row.packId, total: 0, satisfied: 0, needsAction: 0 };
      packs.set(row.packId, pack);
    }
    pack.total += 1;
    if (row.status === "satisfied") {
      satisfied += 1;
      pack.satisfied += 1;
      continue;
    }
    if (NEEDS_ACTION.has(row.status)) {
      if (row.optional) {
        optionalUnmet += 1;
      } else {
        needsAction += 1;
        pack.needsAction += 1;
      }
    }
  }

  return {
    total: rows.length,
    activeTotal,
    satisfied,
    needsAction,
    optionalUnmet,
    satisfactionRate: activeTotal > 0 ? satisfied / activeTotal : null,
    byStatus,
    packs: [...packs.values()].sort((a, b) => a.packId.localeCompare(b.packId)),
  };
}

function normalizeHttpUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Project one tenant connection summary; never pass arbitrary profile fields. */
export function projectTenantConnection(connection) {
  const profile = connection?.profile && typeof connection.profile === "object" ? connection.profile : {};
  const displayName =
    typeof profile.displayName === "string"
      ? profile.displayName
      : typeof connection?.displayName === "string"
        ? connection.displayName
        : null;
  return {
    service: typeof connection?.service === "string" ? connection.service : "",
    connectionName: typeof connection?.connectionName === "string" ? connection.connectionName : "",
    configured: !!connection?.configured,
    authType: typeof connection?.authType === "string" ? connection.authType : null,
    isDefault: !!(connection?.default ?? connection?.isDefault),
    displayName,
    virtual: !!connection?.virtual,
  };
}

/** Project one tenant run view: no input/output bodies, error bounded. */
export function projectTenantRun(run) {
  const duration = Number(run?.durationMs);
  const errorMessage = typeof run?.errorMessage === "string" ? run.errorMessage : null;
  return {
    startedAt: typeof run?.startedAt === "string" ? run.startedAt : null,
    durationMs: Number.isFinite(duration) && duration >= 0 ? Math.round(duration) : 0,
    ok: !!run?.ok,
    service: typeof run?.service === "string" ? run.service : null,
    actionId: typeof run?.actionId === "string" ? run.actionId : null,
    caller: typeof run?.caller === "string" ? run.caller : null,
    connectionName: typeof run?.connectionName === "string" ? run.connectionName : null,
    errorCode: typeof run?.errorCode === "string" ? run.errorCode : null,
    errorMessage: errorMessage ? errorMessage.slice(0, 240) : null,
    patName: typeof run?.patName === "string" ? run.patName : "",
  };
}

export function summarizeRuns(rows) {
  const ok = rows.filter((row) => row.ok).length;
  const durations = rows.map((row) => row.durationMs).filter((value) => Number.isFinite(value) && value >= 0);
  return {
    sampleSize: rows.length,
    ok,
    failed: rows.length - ok,
    successRate: rows.length > 0 ? ok / rows.length : null,
    avgDurationMs: durations.length > 0 ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : null,
    latestAt: rows[0]?.startedAt ?? null,
  };
}

export function projectProvider(provider) {
  const categories = Array.isArray(provider?.categories)
    ? provider.categories
        .map((category) => (typeof category === "string" ? category : category?.id ?? category?.displayName ?? null))
        .filter((category) => typeof category === "string" && category.trim())
    : [];
  const scenario =
    typeof provider?.scenario === "string"
      ? provider.scenario
      : provider?.scenario && typeof provider.scenario === "object"
        ? provider.scenario.name ?? provider.scenario.id ?? null
        : null;
  return {
    service: typeof provider?.service === "string" ? provider.service : "",
    displayName: typeof provider?.displayName === "string" ? provider.displayName : provider?.service ?? "",
    categories: [...new Set(categories)],
    scenario: typeof scenario === "string" ? scenario : null,
    authTypes: Array.isArray(provider?.authTypes)
      ? [...new Set(provider.authTypes.filter((type) => typeof type === "string"))]
      : [],
    homepageUrl: normalizeHttpUrl(provider?.homepageUrl),
  };
}

function failureCode(result, fallback = "unavailable") {
  return typeof result?.code === "string" && result.code ? result.code : fallback;
}

function unknownPart(code) {
  return { state: "unknown", code: code || "unavailable" };
}

function arrayFromBody(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.connections)) return body.connections;
  if (Array.isArray(body?.runs)) return body.runs;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body?.providers)) return body.providers;
  return null;
}

function safeOrigin(readOrigin) {
  try {
    const origin = readOrigin?.();
    return typeof origin === "string" && /^https?:\/\//i.test(origin) ? origin.replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}

/** Local FACET projection: ability + token-free accounts + binding ledger. */
export function buildLocalDashboard({ email, ability, origin, credentials, bindings, database }) {
  const dbReady = typeof database?.isDbReady === "function" ? !!database.isDbReady() : false;
  let accounts = [];
  let bindingsRows = [];
  let roleMappings = [];
  // Accounts can live in the device vault (local custody) and stay readable
  // even when the platform database is unavailable; the ledger below still
  // requires the database.
  try {
    accounts = (credentials.listForClient(email) || []).map((account) => ({
      slot: account.slot,
      connected: !!account.connected,
      stale: !!account.stale,
      active: !!account.active,
      updatedAt: account.updatedAt ?? null,
      custody: account.custody === "local" ? "local" : "cloud",
    }));
  } catch {
    accounts = [];
  }
  if (dbReady) {
    bindingsRows = (bindings.listBindings(email) || []).map(projectBindingRow);
    if (typeof database.listConnectorRoleMappings === "function") {
      roleMappings = (database.listConnectorRoleMappings(email) || []).map((row) => ({
        role: row.role,
        provider: row.provider,
        updatedAt: row.updatedAt ?? null,
      }));
    }
  }
  const status = ability?.status && typeof ability.status === "object" ? ability.status : {};
  const connectorUrl = origin || (typeof status.origin === "string" ? status.origin : null);
  const bindingSummary = summarizeBindings(bindingsRows);
  return {
    sampledAt: new Date().toISOString(),
    ability,
    connector: {
      provider: ability?.selectedProvider ?? null,
      configured: !!status.configured,
      origin: connectorUrl,
      mcpEndpoint: typeof status.mcpEndpoint === "string" ? status.mcpEndpoint : connectorUrl ? `${connectorUrl}/mcp` : null,
      meUrl: connectorUrl ? `${connectorUrl.replace(/\/+$/, "")}/me` : null,
      credentialRef: typeof status.credentialRef === "string" ? status.credentialRef : null,
    },
    store: dbReady ? { ready: true } : { ready: false, reason: "db_unavailable" },
    accounts,
    custodySummary: {
      local: accounts.filter((account) => account.custody === "local").length,
      cloud: accounts.filter((account) => account.custody === "cloud").length,
      defaultCustody:
        typeof credentials.defaultCustody === "function" ? credentials.defaultCustody(email) : "cloud",
    },
    activeAccountSlot: accounts.find((account) => account.active && account.connected)?.slot ?? accounts.find((account) => account.active)?.slot ?? null,
    bindings: bindingsRows,
    bindingSummary,
    roleMappings,
  };
}

function unknownOverview({ connectorUrl, code }) {
  return {
    connections: { ...unknownPart(code), rows: [] },
    runs: { ...unknownPart(code), rows: [], summary: null, limit: CONNECTOR_RUN_LIMIT },
    providers: { ...unknownPart(code), rows: [], total: null },
  };
}

/**
 * Tenant projection over the connector runtime. Each part degrades
 * independently: a failed `/v1/providers` never hides working connections,
 * and no part ever turns an outage into an empty success.
 */
export async function collectTenantOverview({ client, connectorUrl = null } = {}) {
  const sampledAt = new Date().toISOString();
  if (!client) {
    const code = connectorUrl ? "no_credential" : "connector_not_configured";
    return {
      ok: true,
      sampledAt,
      connectorUrl,
      state: "unknown",
      code,
      ...unknownOverview({ connectorUrl, code }),
    };
  }

  const call = async (fn, fallback) => {
    try {
      const result = await fn();
      return result && typeof result === "object" ? result : { ok: false, code: "unexpected_response" };
    } catch {
      return { ok: false, code: fallback };
    }
  };

  const [connectionsRes, runsRes, providersRes] = await Promise.all([
    call(
      () =>
        typeof client.connections === "function"
          ? client.connections()
          : { ok: false, code: "unsupported" },
      "unavailable",
    ),
    call(
      () => (typeof client.runs === "function" ? client.runs(CONNECTOR_RUN_LIMIT) : { ok: false, code: "unsupported" }),
      "unavailable",
    ),
    call(
      () =>
        typeof client.providers === "function"
          ? client.providers()
          : { ok: false, code: "unsupported" },
      "unavailable",
    ),
  ]);

  let connections;
  if (!connectionsRes.ok) {
    connections = { ...unknownPart(failureCode(connectionsRes)), rows: [] };
  } else {
    const raw = Array.isArray(connectionsRes.body?.connections) ? connectionsRes.body.connections : null;
    if (!raw) {
      connections = { ...unknownPart("unexpected_response"), rows: [] };
    } else {
      connections = {
        state: "ok",
        code: null,
        rows: raw.map(projectTenantConnection).filter((row) => row.service),
      };
    }
  }

  let runs;
  if (!runsRes.ok) {
    runs = { ...unknownPart(failureCode(runsRes)), rows: [], summary: null, limit: CONNECTOR_RUN_LIMIT };
  } else {
    const raw = Array.isArray(runsRes.body?.runs) ? runsRes.body.runs : null;
    if (!raw) {
      runs = { ...unknownPart("unexpected_response"), rows: [], summary: null, limit: CONNECTOR_RUN_LIMIT };
    } else {
      const rows = raw
        .map(projectTenantRun)
        .sort((a, b) => {
          const left = a.startedAt ? Date.parse(a.startedAt) : 0;
          const right = b.startedAt ? Date.parse(b.startedAt) : 0;
          return right - left;
        });
      runs = { state: "ok", code: null, rows, summary: summarizeRuns(rows), limit: CONNECTOR_RUN_LIMIT };
    }
  }

  let providers;
  if (!providersRes.ok) {
    providers = { ...unknownPart(failureCode(providersRes)), rows: [], total: null };
  } else {
    const raw = arrayFromBody(providersRes.body);
    if (!raw) {
      providers = { ...unknownPart("unexpected_response"), rows: [], total: null };
    } else {
      const rows = raw
        .map(projectProvider)
        .filter((row) => row.service)
        .sort((a, b) => (a.displayName || a.service).localeCompare(b.displayName || b.service));
      providers = { state: "ok", code: null, rows, total: rows.length };
    }
  }

  const parts = [connections, runs, providers];
  const okCount = parts.filter((part) => part.state === "ok").length;
  const state = okCount === parts.length ? "ok" : okCount === 0 ? "unknown" : "partial";
  const code = state === "ok" ? null : parts.find((part) => part.state !== "ok")?.code ?? "unavailable";
  return { ok: true, sampledAt, connectorUrl, state, code, connections, runs, providers };
}

export function registerConnectorDashboardRoutes(
  app,
  {
    resolveUser,
    fetchImpl = fetch,
    getAbility = connectorAbilityDescriptor,
    credentials = connectorCredentials,
    bindings = connectorBindings,
    database = db,
    readOrigin = connectorBindings.connectorOrigin,
    tenantClientFactory = (email) => connectorBindings.tenantClient(email, { fetchImpl }),
  } = {},
) {
  const emailOf = (req, res) => {
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    const email = typeof user?.email === "string" ? user.email.trim() : "";
    if (!email) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return email;
  };

  app.get("/api/connector/dashboard", (req, res) => {
    const email = emailOf(req, res);
    if (!email) return;
    let ability;
    try {
      ability = getAbility();
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err?.code || "connector_ability_unavailable",
        message: String(err?.message || err),
      });
      return;
    }
    try {
      res.setHeader("cache-control", "no-store");
      res.json({
        ok: true,
        ...buildLocalDashboard({
          email,
          ability,
          origin: safeOrigin(readOrigin),
          credentials,
          bindings,
          database,
        }),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: "connector_dashboard_unavailable",
        message: String(err?.message || err),
      });
    }
  });

  app.get("/api/connector/tenant-overview", async (req, res) => {
    const email = emailOf(req, res);
    if (!email) return;
    const origin = safeOrigin(readOrigin);
    let client = null;
    try {
      client = tenantClientFactory(email);
    } catch {
      client = null;
    }
    try {
      const payload = await collectTenantOverview({ client, connectorUrl: origin });
      res.setHeader("cache-control", "no-store");
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: "connector_tenant_overview_unavailable",
        message: String(err?.message || err),
      });
    }
  });
}