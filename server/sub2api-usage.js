// ── 萬星词元 usage attribution (run-card-bridge) ─────────────────────────────
//
// The billing truth for a turn is sub2api's `usage_logs.actual_cost`. The admin
// door is GET /api/v1/admin/usage with `x-api-key: admin-…`; the user door
// (/api/v1/usage) is JWT-scoped and is only a fallback for deployments where
// the platform holds a user session token.
//
// add-payment-ledger-infrastructure 2.4: the admin door's credential belongs to
// fd-payments (the credential boundary, `fd-payments/src/gateway-admin.js`).
// This module asks that port for rows and never attaches `x-api-key` itself;
// the wire (path / query order / key) is unchanged, pinned by
// scripts/test-sub2api-usage.mjs.
//
// A task card has no run id, so attribution is by execution window: each usage
// row is assigned to the one card whose [first history time, last history
// time] contains it. If a row falls in more than one card's window, it is NOT
// attributed to either — a double count is worse than an unknown.
//
// The board must never wait on this read: fresh cache returns immediately, a
// stale cache returns the old rows and refreshes in the background, and a cold
// read waits at most `maxWaitMs` (default 1.5s) before returning unknown. The
// in-flight fetch continues and fills the cache for the next poll.
//
// Failures (no key, unreachable, non-200) leave the cache empty; the board then
// shows USD as unknown. This module never invents a number.
import { createGatewayAdmin } from "../fd-payments/src/index.js";

const DAY_MS = 86_400_000;
const DEFAULT_TTL_MS = Number(process.env.USAGE_CACHE_TTL_MS) > 0 ? Number(process.env.USAGE_CACHE_TTL_MS) : 5 * 60_000;
const DEFAULT_MAX_WAIT_MS = Number(process.env.USAGE_MAX_WAIT_MS) > 0 ? Number(process.env.USAGE_MAX_WAIT_MS) : 1500;

// Attribution by execution window is only sound when the deployment meters its
// LLM calls through sub2api. A BYO-provider deployment has no rows to read, and
// a mixed deployment could attribute someone else's calls to a card. The mode
// is explicit: `USAGE_METERING=none` always wins; otherwise the admin key is
// the signal that this process can see the billing plane.
export function meteringMode(env = process.env) {
  if (env.USAGE_METERING === "none") return "none";
  if (env.USAGE_METERING === "sub2api") return "sub2api";
  return env.SUB2API_ADMIN_KEY ? "sub2api" : "none";
}

export function adminUsageEndpoint(env = process.env) {
  const base = String(env.SUB2API_BASE_URL || "http://127.0.0.1:32080").replace(/\/+$/, "");
  return `${base}/api/v1/admin/usage`;
}

// User-session door; kept for deployments that authenticate as a user rather
// than with the admin key.
export function usageEndpoint(llmBase) {
  const url = new URL(llmBase);
  return `${url.origin}/api/v1/usage`;
}

// ── settlement lag ───────────────────────────────────────────────────────────
//
// A usage row is written when the provider REQUEST completes, which is after
// the turn's last history entry — the card's window ends too early to contain
// it. `SETTLE_GRACE_MS` extends each window's end so those rows can still be
// attributed, without extending it so far that a later card's rows leak in.
// Overlap between two cards is still refused (ambiguous), so the grace can
// never turn into a double count.
const SETTLE_GRACE_MS = Number(process.env.USAGE_SETTLE_GRACE_MS) > 0
  ? Number(process.env.USAGE_SETTLE_GRACE_MS)
  : 5 * 60_000;

export function cardWindow(card) {
  const times = (card.history ?? [])
    .map((entry) => Date.parse(entry?.time ?? ""))
    .filter((t) => Number.isFinite(t));
  let window = null;
  if (times.length) window = { start: Math.min(...times), end: Math.max(...times) };
  else {
    const start = Date.parse(card.flow?.stakedAt ?? "");
    const end = Date.parse(card.flow?.verdict?.at ?? "");
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) window = { start, end };
  }
  if (!window) return null;
  return { start: window.start, end: window.end + SETTLE_GRACE_MS };
}

export function attributeUsage(rows, cards) {
  const windows = cards
    .map((card) => ({ id: card.id, window: cardWindow(card) }))
    .filter((entry) => entry.window);
  const out = new Map();
  for (const { id } of windows) out.set(id, { usd: 0, rows: 0, ambiguous: false, models: new Set() });

  for (const row of rows ?? []) {
    const at = Date.parse(row?.created_at ?? "");
    const cost = Number(row?.actual_cost);
    if (!Number.isFinite(at) || !Number.isFinite(cost)) continue;
    const hits = windows.filter(({ window }) => at >= window.start && at <= window.end);
    if (hits.length === 1) {
      const entry = out.get(hits[0].id);
      entry.usd += cost;
      entry.rows += 1;
      if (typeof row?.model === "string" && row.model) entry.models.add(row.model);
    } else if (hits.length > 1) {
      // Ambiguous: refuse to attribute rather than count it twice.
      for (const { id } of hits) out.get(id).ambiguous = true;
    }
  }

  for (const entry of out.values()) {
    entry.model = entry.models.size === 1 ? [...entry.models][0] : null;
    delete entry.models;
  }
  for (const [id, entry] of out) {
    if (entry.rows === 0 && !entry.ambiguous) out.delete(id);
  }
  return out;
}

function usagePageReader(env, fetchImpl) {
  // Credential boundary: the admin port resolves the key (env or explicit
  // config) inside fd-payments and attaches it; this module only asks "can the
  // billing plane be reached from here?" via describe(), never the key value.
  const admin = createGatewayAdmin({ fetchImpl }, { env });
  if (admin.describe().configured) {
    // Same wire as before — path, query order, x-api-key.
    return (params) => admin.readUsageRows({ ...params, sortBy: "created_at", sortOrder: "desc" });
  }
  if (env.LLM_BASE_URL && env.LLM_API_KEY) {
    return async ({ startDate, endDate, page, pageSize, signal }) => {
      const params = new URLSearchParams({
        start_date: startDate,
        end_date: endDate,
        page: String(page),
        page_size: String(pageSize),
        sort_by: "created_at",
        sort_order: "desc",
      });
      const response = await fetchImpl(`${usageEndpoint(env.LLM_BASE_URL)}?${params}`, {
        headers: { authorization: `Bearer ${env.LLM_API_KEY}`, accept: "application/json" },
        signal,
      });
      if (!response.ok) throw new Error(`usage HTTP ${response.status}`);
      const doc = await response.json().catch(() => ({}));
      const data = doc?.data ?? doc;
      return { items: Array.isArray(data?.items) ? data.items : [], pages: Number(data?.pages ?? 1) };
    };
  }
  throw new Error("no usage credentials: set SUB2API_ADMIN_KEY (preferred) or LLM_BASE_URL+LLM_API_KEY");
}

export async function readUsageWindow({ start, end, env = process.env, fetchImpl = fetch, maxPages = 10 } = {}) {
  const readPage = usagePageReader(env, fetchImpl);
  // The server's day filter uses the deployment's own timezone (rows come back
  // with a +08:00 offset), so a UTC day boundary silently drops a whole day.
  // Send a padded range and filter on the exact instants below instead.
  const pad = 2 * DAY_MS;
  const startDate = new Date(start - pad).toISOString().slice(0, 10);
  const endDate = new Date(end + pad).toISOString().slice(0, 10);

  const rows = [];
  // Newest first: the rows we want are the recent ones, and an ascending crawl
  // that stops at maxPages would return the OLDEST page and never reach them.
  for (let page = 1; page <= maxPages; page += 1) {
    const { items, pages } = await readPage({
      startDate,
      endDate,
      page,
      pageSize: 100,
      signal: AbortSignal.timeout(15_000),
    });
    // Stop as soon as this page has walked past the window's start — anything
    // older cannot fall inside it.
    let passedStart = false;
    for (const item of items) {
      const at = Date.parse(item?.created_at ?? "");
      if (Number.isFinite(at) && at < start) passedStart = true;
    }
    rows.push(...items);
    if (items.length < 100 || passedStart || page >= Number(pages ?? 1)) break;
  }
  return rows.filter((row) => {
    const at = Date.parse(row?.created_at ?? "");
    return Number.isFinite(at) && at >= start && at <= end;
  });
}

// ── read cache ───────────────────────────────────────────────────────────────
//
// Keyed by day span. Fresh → immediate. Stale → old rows now, refresh in the
// background. Cold → wait at most `maxWaitMs`, then return unknown while the
// in-flight fetch keeps going. Concurrent callers share one promise. Failures
// are not cached, so a transient outage recovers on the next read.
const usageCache = new Map();

export function clearUsageCacheForTests() {
  usageCache.clear();
}

function timeoutValue(ms) {
  return new Promise((resolve) => setTimeout(() => resolve([]), ms));
}

export async function readUsageWindowCached({
  start,
  end,
  env = process.env,
  fetchImpl = fetch,
  ttlMs = DEFAULT_TTL_MS,
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
} = {}) {
  const key = `${new Date(start).toISOString().slice(0, 10)}:${new Date(end).toISOString().slice(0, 10)}`;
  const now = Date.now();
  const hit = usageCache.get(key);

  if (hit?.rows && now - hit.at < ttlMs) return hit.rows;
  if (hit?.rows) {
    // Stale: serve what we have, refresh in the background.
    refresh(key, { start, end, env, fetchImpl });
    return hit.rows;
  }
  if (hit?.pending) return Promise.race([hit.pending, timeoutValue(maxWaitMs)]);

  const pending = refresh(key, { start, end, env, fetchImpl });
  return Promise.race([pending, timeoutValue(maxWaitMs)]);
}

function refresh(key, opts) {
  const pending = readUsageWindow(opts)
    .then((rows) => {
      usageCache.set(key, { at: Date.now(), rows });
      return rows;
    })
    .catch(() => {
      usageCache.delete(key);
      return [];
    });
  usageCache.set(key, { at: Date.now(), pending });
  return pending;
}
