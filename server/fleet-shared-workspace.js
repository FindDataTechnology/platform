// Fleet shared workspace — the CELL's turn-time claim client.
//
// land-fleet-workspace-on-run-domain 5.3: a run-domain fleet may declare
// `workspace {root, members[]}`. Its members execute as persona turns on the
// cell's shared dsh child, NOT on a per-deployment runner, so the claim must
// happen here, at the turn boundary:
//
//   resolve the fleet's declaration  → claim ONE unit on the real workspace
//   service → point the turn's cwd at the declared root → release in finally.
//
// The lease contract is the service's (fd-workspace-mcp):
//   POST /v1/tenants/<tenant>/claim/<unit>   {holder}
//   POST /v1/tenants/<tenant>/renew/<unit>   {holder}
//   POST /v1/tenants/<tenant>/release/<unit> {holder}
//   GET  /v1/tenants/<tenant>/status/<unit>
//   GET  /v1/claims                            (aggregate; machine detail)
//
// Tenant = the fleet owner's email (the disk belongs to the account), unit = the
// disk itself (`deriveSharedWorkspaceUnit(root)` — one unit per directory, so a
// second declaration of the same root can never claim a lease of its own),
// holder = `cell:<cellId>:<memberId>` so the machine detail can tell WHICH
// cell/member holds it. Fail-closed: a declared workspace whose service is
// unreachable or already claimed refuses the turn instead of silently running
// somewhere else.

import fs from "node:fs";
import path from "node:path";
import { getFleetDatabase } from "./routes/fleets-db.js";
import { deriveSharedWorkspaceUnit } from "../lib/agent-serving.js";

export const CLAIM_HEARTBEAT_MS = 60_000;
const CLAIM_TIMEOUT_MS = 5_000;

function cellIdOf(env) {
  return String(env.CELL_ID || "").trim() || "local";
}

export function holderForMember(memberId, env = process.env) {
  return `cell:${cellIdOf(env)}:${memberId}`;
}

// Resolve the declaration for THIS turn. null = the fleet declares no
// workspace (the byte-identical legacy path). An object with `error` is a
// declaration that cannot be honored — the caller must refuse the turn.
export function resolveTurnFleetWorkspace(job, { db = null, env = process.env } = {}) {
  const fleetId = job?.sourceTag?.fleetId ?? null;
  const memberId = job?.sourceTag?.memberId ?? null;
  if (!fleetId || !memberId) return null;
  let fleet = null;
  try {
    fleet = (db ?? getFleetDatabase())?.getFleet?.(fleetId) ?? null;
  } catch {
    return null; // no fleet row (unit tests / hand-built jobs) — legacy path
  }
  const declared = fleet?.workspace;
  if (!declared || typeof declared.root !== "string" || !declared.root.trim()) return null;
  const members = Array.isArray(declared.members) ? declared.members.map(String) : [];
  // `members` present = an allow-list; a member outside it does not share.
  if (members.length > 0 && !members.includes(memberId)) return null;
  const tenant = String(fleet?.ownerEmail ?? "").trim().toLowerCase();
  if (!tenant) {
    return { error: "fleet owner email missing — the shared disk has no tenant", code: "workspace_tenant_missing" };
  }
  const root = path.resolve(declared.root.trim());
  const allowedRoot = String(env.WORKSPACE_ROOT || "").trim();
  if (allowedRoot) {
    const base = path.resolve(allowedRoot);
    if (root !== base && !root.startsWith(`${base}${path.sep}`)) {
      return { error: `workspace root ${root} is outside WORKSPACE_ROOT ${base}`, code: "workspace_root_outside" };
    }
  }
  // unit = the DISK, never the fleet: the claim lives at
  // `/v1/tenants/<tenant>/claim/<unit>`, so a key that carries the fleet id puts
  // two locks on one directory the moment two fleets of one owner point at the
  // same root — or the moment a desktop seat (which loads the row without a
  // fleet id) shares that root with the fleet (`lib/agent-serving.js` derives the
  // same key, so turn and runner never lock the same disk twice).
  return { fleetId, memberId, root, tenant, unit: deriveSharedWorkspaceUnit(root), members };
}

// Minimal service client. Returns null when the deployment has no workspace
// service configured — the caller then refuses a declared workspace.
export function createWorkspaceServiceClient({ env = process.env, doFetch = fetch } = {}) {
  const base = String(env.WORKSPACE_SERVICE_URL || "").replace(/\/+$/, "");
  if (!base) return null;
  const token = String(env.WORKSPACE_SERVICE_TOKEN || "").trim();
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  async function call(method, urlPath, body = null) {
    const r = await doFetch(`${base}${urlPath}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(CLAIM_TIMEOUT_MS),
    });
    let parsed = null;
    try {
      parsed = await r.json();
    } catch {
      parsed = null;
    }
    return { status: r.status, body: parsed };
  }
  const unitPath = (tenant, unit, action) =>
    `/v1/tenants/${encodeURIComponent(tenant)}/${action}/${encodeURIComponent(unit)}`;
  return {
    base,
    claim: (tenant, unit, holder) => call("POST", unitPath(tenant, unit, "claim"), { holder }),
    renew: (tenant, unit, holder) => call("POST", unitPath(tenant, unit, "renew"), { holder }),
    release: (tenant, unit, holder) => call("POST", unitPath(tenant, unit, "release"), { holder }),
    status: (tenant, unit) => call("GET", unitPath(tenant, unit, "status")),
    claims: () => call("GET", "/v1/claims"),
  };
}

// Claim one unit for one turn. Creates the declared root (the member writes
// there) before claiming — a disk that does not exist yet is still the same
// a-priori shared area, not a reason to run elsewhere.
export async function claimSharedWorkspaceForTurn(spec, { env = process.env, doFetch = fetch } = {}) {
  const client = createWorkspaceServiceClient({ env, doFetch });
  if (!client) {
    return { ok: false, code: "workspace_service_unconfigured", error: "WORKSPACE_SERVICE_URL is not set on this cell" };
  }
  try {
    fs.mkdirSync(spec.root, { recursive: true, mode: 0o755 });
  } catch (e) {
    return { ok: false, code: "workspace_root_unwritable", error: `cannot create ${spec.root}: ${e?.message || e}` };
  }
  const holder = holderForMember(spec.memberId, env);
  let r;
  try {
    r = await client.claim(spec.tenant, spec.unit, holder);
  } catch (e) {
    return { ok: false, code: "workspace_unreachable", error: `workspace service unreachable: ${e?.message || e}` };
  }
  if (r.status === 200 && r.body?.ok === true) {
    return { ok: true, holder, tenant: spec.tenant, unit: spec.unit, root: spec.root, claim: r.body };
  }
  if (r.status === 409) {
    const current = r.body?.holder?.owner ?? r.body?.holder ?? null;
    return { ok: false, code: "workspace_unit_claimed", holder: current, error: `unit ${spec.unit} is held by ${current || "another member"}` };
  }
  if (r.status === 401) {
    return { ok: false, code: "workspace_unauthorized", error: "workspace service rejected the cell token (401)" };
  }
  return { ok: false, code: "workspace_unavailable", error: `workspace service answered ${r.status}` };
}

// Renew the lease while the turn runs (stall threshold is 120s; one beat per
// 60s keeps the claim `running` for the whole round). Never throws.
export function startWorkspaceHeartbeat({ tenant, unit, holder, env = process.env, doFetch = fetch, onError = null, intervalMs = CLAIM_HEARTBEAT_MS } = {}) {
  const client = createWorkspaceServiceClient({ env, doFetch });
  if (!client) return { stop: () => {} };
  const timer = setInterval(() => {
    void client
      .renew(tenant, unit, holder)
      .then((r) => {
        if (r?.status !== 200 || r.body?.ok !== true) onError?.(`renew answered ${r?.status}`);
      })
      .catch((e) => onError?.(e?.message || String(e)));
  }, intervalMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

export async function releaseSharedWorkspace({ tenant, unit, holder, env = process.env, doFetch = fetch } = {}) {
  const client = createWorkspaceServiceClient({ env, doFetch });
  if (!client) return { ok: false, error: "workspace service unconfigured" };
  try {
    const r = await client.release(tenant, unit, holder);
    return { ok: r.status === 200 && r.body?.ok === true, status: r.status, body: r.body };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

// Release all workspace claims held by a specific cell (holder prefix `cell:<cellId>:`).
// Fire-and-forget friendly: never throws, logs errors.
export async function releaseAllClaimsForCell(cellId, { env = process.env, doFetch = fetch } = {}) {
  const client = createWorkspaceServiceClient({ env, doFetch });
  if (!client) return { ok: true, skipped: true, reason: "workspace service unconfigured" };
  try {
    const claimsRes = await client.claims();
    if (claimsRes.status !== 200 || !Array.isArray(claimsRes.body)) {
      return { ok: false, error: `claims query failed: ${claimsRes.status}` };
    }
    const prefix = `cell:${cellId}:`;
    const cellClaims = claimsRes.body.filter((c) => typeof c?.holder?.owner === "string" && c.holder.owner.startsWith(prefix));
    if (cellClaims.length === 0) return { ok: true, released: 0, total: 0 };
    const results = await Promise.allSettled(
      cellClaims.map((c) => client.release(c.tenant, c.unit, c.holder.owner))
    );
    const released = results.filter((r) => r.status === "fulfilled" && r.value.status === 200 && r.value.body?.ok === true).length;
    return { ok: true, released, total: cellClaims.length };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}
