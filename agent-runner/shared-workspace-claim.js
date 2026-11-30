// Runner-side claim client for shared workspaces (openspec: shared-agent-workspace).
// The runner holds the claim on the member's behalf and refreshes its heartbeat
// for the life of the member's runtime child; the atomic resolution happens on
// the workspace host (the HTTP service), never here.
//
// Config (env, on the runner):
//   FD_WORKSPACE_SERVICE   base URL, e.g. http://100.64.0.2:15730
//   FD_WORKSPACE_TOKEN     bearer token for that service (tenant-scoped)
// A missing service disables claiming entirely (private-home deployments unchanged).

function cfg() {
  const base = process.env.FD_WORKSPACE_SERVICE;
  if (!base) return null;
  return { base: base.replace(/\/+$/, ""), token: process.env.FD_WORKSPACE_TOKEN || "" };
}

function authHeaders(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// Acquires the claim for (tenant, unit, holder). Returns {ok, reason} — never throws;
// a transport error is reported as {ok:false, reason:"service-unreachable"} so the
// caller can decide (a gated write must not proceed on an unconfirmed claim).
export async function claimUnit({ tenant, unit, holder }) {
  const c = cfg();
  if (!c) return { ok: true, disabled: true };
  try {
    const res = await fetch(`${c.base}/v1/tenants/${encodeURIComponent(tenant)}/claim/${encodeURIComponent(unit)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(c.token) },
      body: JSON.stringify({ holder }),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.status === 200 && body.ok === true, reason: body.reason ?? `http-${res.status}`, holder: body.holder };
  } catch (e) {
    return { ok: false, reason: "service-unreachable", error: String(e?.message || e) };
  }
}

export async function renewUnit({ tenant, unit, holder }) {
  const c = cfg();
  if (!c) return { ok: true, disabled: true };
  try {
    const res = await fetch(`${c.base}/v1/tenants/${encodeURIComponent(tenant)}/renew/${encodeURIComponent(unit)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(c.token) },
      body: JSON.stringify({ holder }),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.status === 200 && body.ok === true };
  } catch {
    return { ok: false };
  }
}

export async function releaseUnit({ tenant, unit, holder }) {
  const c = cfg();
  if (!c) return { ok: true, disabled: true };
  try {
    const res = await fetch(`${c.base}/v1/tenants/${encodeURIComponent(tenant)}/release/${encodeURIComponent(unit)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(c.token) },
      body: JSON.stringify({ holder }),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.status === 200 && body.ok === true };
  } catch {
    return { ok: false };
  }
}

// Default heartbeat: refresh well under the lease TTL (service default 300s).
export const CLAIM_HEARTBEAT_MS = 60_000;