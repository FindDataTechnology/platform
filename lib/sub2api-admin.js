// ── sub2api admin/billing client (add-agent-platform-ops D1; revised by
// revise-billing-key-acquisition) ────────────────────────────────────────────
//
// add-payment-ledger-infrastructure 5.2: this client is now an **fd-payments
// internal dependency** — the only importer is
// `fd-payments/src/gateway-admin.js` (the credential boundary). Business
// modules (turn-pricing / market / packs / packs-internal-routes /
// agent-runner) take the port from fd-payments and never name SUB2API_* keys.
// Keep the method shapes below frozen while that boundary is in force: the
// port forwards them verbatim (parity is pinned by
// fd-payments/test/gateway-admin.test.mjs).
//
// The platform's single door into the sub2api billing plane (ADR-0011). Live
// facts baked into the shapes (probed 2026-10-02/03 against the production
// fork; upstream Wei-Shaw/sub2api v0.2.x):
//   • envelope {code:0, message, data} — nonzero code is a failure;
//   • x-api-key: admin-… authenticates /api/v1/admin/*;
//   • NO admin-side key creation exists (whole v0.2.x) — keys are minted by
//     the deployer in their own panel session (Logto SSO) and pasted into the
//     deploy request; the platform holds no sub2api passwords;
//   • GET /api/v1/admin/users?search=X matches email/username/notes AND the
//     user's API key VALUES (substring) — one endpoint serves both the
//     by-email account resolution and the pasted-key ownership check;
//   • GET /v1/models with the pasted key is auth-only-ish: model list is
//     built locally, but the full billing gate (balance/group/quota) runs —
//     zero-cost liveness probe;
//   • manual recharge = POST /api/v1/admin/users/:id/balance with an
//     Idempotency-Key header (no redeem-code endpoint).
// Every call takes an injectable fetchImpl; without SUB2API_ADMIN_KEY the
// client reports degraded() and callers fall back to the pre-③ behavior.

const DEFAULT_BASE = process.env.SUB2API_BASE_URL || "http://127.0.0.1:32080";

export function createSub2apiClient({ baseUrl = DEFAULT_BASE, adminKey = process.env.SUB2API_ADMIN_KEY || "", fetchImpl = null } = {}) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  const doFetch = fetchImpl ?? ((path, init = {}) => fetch(base + path, init));
  const degraded = () => !adminKey;

  async function call(path, { method = "GET", body, headers = {}, signal } = {}) {
    const res = await doFetch(path, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(adminKey ? { "x-api-key": adminKey } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    });
    let doc = null;
    try {
      doc = await res.json();
    } catch { /* non-JSON error body */ }
    if (!res.ok || (doc && typeof doc.code === "number" && doc.code !== 0)) {
      const message = doc?.message || `sub2api ${method} ${path} failed (${res.status})`;
      throw Object.assign(new Error(message), { status: res.ok ? 502 : res.status, body: doc });
    }
    return doc?.data ?? doc;
  }

  return {
    degraded,

    // Startup/ops self-check: the admin key must list users.
    async selfCheck() {
      if (degraded()) return { ok: false, reason: "SUB2API_ADMIN_KEY not configured" };
      try {
        await call("/api/v1/admin/users?page=1&page_size=1");
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: e.message };
      }
    },

    // The deployer's REAL sub2api account, resolved by email via the admin
    // API (their panel/OIDC login auto-provisions on first sign-in). The
    // platform never creates accounts and never holds a sub2api password —
    // keys arrive from the deploy flow: pasted, or minted server-side via
    // createUserApiKey below (auto-billing-key).
    async findUserByEmail(email) {
      const listed = await call(`/api/v1/admin/users?search=${encodeURIComponent(email)}&page=1&page_size=50`);
      const hit = (listed?.items ?? []).find((u) => u.email === email);
      return hit ? { userId: hit.id, email: hit.email } : null;
    },

    // Service-side mint (add-harness-selection sibling: auto-billing-key):
    // the platform's admin credential creates a key for a deployer, so a
    // deployment never needs a pasted sk-. One key per deployed agent keeps
    // model cost attributable per agent.
    async createUserApiKey({ userId, name, groupId = null }) {
      if (degraded()) throw Object.assign(new Error("SUB2API_ADMIN_KEY not configured"), { status: 503 });
      const body = { name: String(name || "wanxing").slice(0, 64) };
      if (groupId != null) body.group_id = Number(groupId);
      const out = await call(`/api/v1/admin/users/${Number(userId)}/api-keys`, { method: "POST", body });
      const key = out?.key;
      if (typeof key !== "string" || !/^sk-/.test(key)) {
        throw Object.assign(new Error("sub2api minted a key but the response carried no sk- value"), { status: 502 });
      }
      return { key, id: out?.id ?? null, name: out?.name ?? body.name };
    },

    // Service-side cleanup (auto-billing-key): a deploy that minted a key and
    // then failed deletes it rather than leaving an orphan.
    async deleteUserApiKey(id) {
      if (degraded()) return false;
      await call(`/api/v1/admin/api-keys/${Number(id)}`, { method: "DELETE" });
      return true;
    },

    // Ownership check for a pasted key: the admin search matches key VALUES,
    // so the hit set is the key's holder. Exactly one hit = resolvable;
    // zero (stale/foreign gateway) or several (ambiguous) = not provable.
    async findUserByKey(key) {
      const listed = await call(`/api/v1/admin/users?search=${encodeURIComponent(key)}&page=1&page_size=50`);
      const items = listed?.items ?? [];
      if (items.length !== 1) return null;
      return { userId: items[0].id, email: items[0].email ?? null };
    },

    // Liveness probe for a pasted key: GET /v1/models builds its list
    // locally (no upstream spend) but runs the full billing gate, so a 2xx
    // proves the key exists, is active, and its account/group are usable.
    // Non-2xx returns the gateway's own code/message (INSUFFICIENT_BALANCE,
    // INVALID_KEY, …) — no key material ever comes back.
    async probeKeyLiveness(key) {
      let res;
      try {
        res = await doFetch("/v1/models", {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(5000),
        });
      } catch (e) {
        return { ok: false, status: 0, code: null, message: `probe unreachable: ${e.message}` };
      }
      const doc = await res.json().catch(() => null);
      if (res.ok) return { ok: true, status: res.status, code: null, message: null };
      return {
        ok: false,
        status: res.status,
        code: doc?.code ?? null,
        message: doc?.message || `liveness probe failed (${res.status})`,
      };
    },

    // Lane list for a deployment key (agent-service-config D2): GET /v1/models
    // builds its list locally from the key's group binding — no upstream
    // spend, full billing gate — so a 2xx body IS the model set this key is
    // authorized to run. Non-2xx raises with the gateway's code/message.
    async listKeyModels(key) {
      const res = await doFetch("/v1/models", {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(5000),
      });
      const doc = await res.json().catch(() => null);
      if (!res.ok) {
        throw Object.assign(new Error(doc?.message || `models probe failed (${res.status})`), {
          status: res.status,
          code: doc?.code ?? null,
        });
      }
      const ids = Array.isArray(doc?.data) ? doc.data.map((m) => m?.id).filter((id) => typeof id === "string") : [];
      return [...new Set(ids)];
    },

    async readUser(userId) {
      const u = await call(`/api/v1/admin/users/${userId}`);
      return { balance: Number(u?.balance ?? 0), status: u?.status ?? null, email: u?.email ?? null };
    },

    // ── Turn pricing reads (add-turn-pricing) — read-only, ADR-0024 只增不改 ──

    // Per-token model price from the pricing catalog. found:false when the
    // model is not priced upstream (never a guess — callers record honest
    // absence). Shapes (channel_handler.go GetModelDefaultPricing):
    //   { found, input_price, output_price, cache_write_price (nullable —
    //   models without cache breakdown), cache_write_1h_price (nullable),
    //   cache_read_price, reasoning_effort_multipliers }
    async readModelPricing(model) {
      const doc = await call(`/api/v1/admin/channels/model-pricing?model=${encodeURIComponent(String(model))}`);
      if (!doc?.found) return { found: false };
      return {
        found: true,
        inputPrice: Number(doc.input_price),
        outputPrice: Number(doc.output_price),
        cacheWritePrice: doc.cache_write_price == null ? null : Number(doc.cache_write_price),
        cacheReadPrice: doc.cache_read_price == null ? null : Number(doc.cache_read_price),
        effortMultipliers: doc.reasoning_effort_multipliers ?? null,
      };
    },

    // Group list (rate_multiplier is the group's cost multiplier over the
    // model default — v1 estimates do NOT apply it; the reconciliation factor
    // surfaces it instead).
    async listGroups() {
      const items = await call("/api/v1/admin/groups");
      const list = Array.isArray(items) ? items : (Array.isArray(items?.items) ? items.items : []);
      return list.map((g) => ({ id: g?.id, name: g?.name ?? null, rateMultiplier: Number(g?.rate_multiplier ?? 1) }));
    },

    // The billing TRUTH for today (S3/S5: sub2api is the only billing source;
    // platform estimates never impersonate it). Shape (usage_log_types.go):
    // stats[userId] = { user_id, today_actual_cost, total_actual_cost }.
    async readUserUsageToday(userId) {
      const doc = await call("/api/v1/admin/dashboard/users-usage", {
        method: "POST",
        body: { user_ids: [Number(userId)] },
      });
      const stat = doc?.stats?.[String(userId)] ?? doc?.stats?.[Number(userId)] ?? null;
      return stat ? { todayActualCost: Number(stat.today_actual_cost ?? 0), totalActualCost: Number(stat.total_actual_cost ?? 0) } : null;
    },

    // One page of raw usage rows (add-payment-ledger-infrastructure 2.4): the
    // per-turn attribution read (`server/sub2api-usage.js`) used to attach the
    // admin key itself. The wire is unchanged — same path, same query order,
    // same x-api-key — only the credential's owner moved behind the port.
    // Shape (usage_log_types.go): { items: [{ created_at, actual_cost,
    // request_id, model, … }], pages }. `signal` aborts a hung page read.
    async readUsageRows({ startDate, endDate, page = 1, pageSize = 100, sortBy = "created_at", sortOrder = "desc", signal } = {}) {
      const query = new URLSearchParams({
        start_date: String(startDate),
        end_date: String(endDate),
        page: String(page),
        page_size: String(pageSize),
        sort_by: String(sortBy),
        sort_order: String(sortOrder),
      });
      const doc = await call(`/api/v1/admin/usage?${query}`, { headers: { accept: "application/json" }, signal });
      return {
        items: Array.isArray(doc?.items) ? doc.items : [],
        pages: Number(doc?.pages ?? 1),
      };
    },

    // ── Ciyuan infra read-only overview (facet-ciyuan-infra-v0.1) ──────────
    // These are read-only projections over existing admin routes; they never
    // expose credentials and never add a second billing/usage truth.
    async readDashboardStats({ signal } = {}) {
      return call("/api/v1/admin/dashboard/stats", {
        headers: { accept: "application/json" },
        signal,
      });
    },

    async readOpsOverview({ signal } = {}) {
      return call("/api/v1/admin/ops/dashboard/overview", {
        headers: { accept: "application/json" },
        signal,
      });
    },

    async listGroupsOverview({ signal } = {}) {
      const items = await call("/api/v1/admin/groups", {
        headers: { accept: "application/json" },
        signal,
      });
      const list = Array.isArray(items) ? items : (Array.isArray(items?.items) ? items.items : []);
      return list.map((g) => ({
        id: g?.id ?? null,
        name: g?.name ?? null,
        platform: g?.platform ?? null,
        status: g?.status ?? null,
        isExclusive: g?.is_exclusive ?? null,
        rateMultiplier: g?.rate_multiplier == null ? null : Number(g.rate_multiplier),
      }));
    },

    async listAccounts({ page = 1, pageSize = 50, lite = true, signal } = {}) {
      const query = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
        lite: lite ? "true" : "false",
      });
      const doc = await call(`/api/v1/admin/accounts?${query}`, {
        headers: { accept: "application/json" },
        signal,
      });
      const items = Array.isArray(doc?.items) ? doc.items : [];
      return {
        items: items.map((a) => ({
          id: a?.id ?? null,
          name: a?.name ?? null,
          platform: a?.platform ?? null,
          type: a?.type ?? null,
          status: a?.status ?? null,
          schedulable: a?.schedulable ?? null,
          priority: a?.priority ?? null,
          concurrency: a?.concurrency ?? null,
          rateMultiplier: a?.rate_multiplier == null ? null : Number(a.rate_multiplier),
        })),
        total: Number(doc?.total ?? items.length),
        page: Number(doc?.page ?? page),
        pageSize: Number(doc?.page_size ?? pageSize),
        pages: Number(doc?.pages ?? 1),
      };
    },

    // Day-one recharge (operator manual): Idempotency-Key guarded. The live
    // body is UpdateBalanceRequest {balance, operation} (probed 2026-10-02:
    // both fields required; operation "add" credits the amount).
    async adjustBalance({ userId, amountUsd, operation = "add", idempotencyKey }) {
      return call(`/api/v1/admin/users/${userId}/balance`, {
        method: "POST",
        headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
        body: { balance: Number(amountUsd), operation },
      });
    },
  };
}
