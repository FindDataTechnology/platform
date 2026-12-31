// ── Offline honesty shared by mini program / native app ─────────────────────
//
// Blueprint S-mobile-offline-honest: 断网时看到的是「离线」而不是空列表或
// 错误数据；写入类动作进待发队列并显式标注；恢复后按序重放，重复提交被幂等
// 拦下。
//
// Before this module both app clients had no notion of connectivity at all: a
// failed fetch fell straight into the "加载失败" branch, so an airplane-mode
// phone looked exactly like a broken server. Nothing cached, nothing timestamped,
// no queue.
//
// Design rules that make the honest behaviour testable:
//   • Storage is injected (`MobileStore`), so Taro storage in the mini program,
//     AsyncStorage in the native app and localStorage in tests share one rule
//     set — no second copy of "how old is too old".
//   • A cache entry carries `savedAt`; a missing/corrupt entry is `null`, never
//     an empty list, so the page can say "没有缓存" instead of showing zero
//     items.
//   • `probeConnectivity` only claims "offline" when the request actually threw
//     (transport error). A timeout is `unknown` and a non-2xx answer is still
//     `online` (the server answered, it just said no).
//   • Replay is strictly FIFO and stops on the first transport error, keeping
//     the rest queued. 409/412 is `duplicate` — the server resolves decisions
//     first-writer-wins, so a replay of an already-applied ruling must read as
//     "已被先裁定" and not as a failure.
//
// Pure logic + injected I/O: no React, no client detection, no transport.

export const MOBILE_OFFLINE_SCHEMA = "mobile-offline/1";
export const OUTBOX_STORAGE_KEY = "mobile-offline/outbox";
/** Default for "网络探测多久算问不出来" (unknown, not offline). */
export const CONNECTIVITY_TIMEOUT_MS = 4000;

/** Cache key for one read surface, e.g. `mobile-offline/cache/inbox`. */
export function cacheStorageKey(scope: string): string {
  return `mobile-offline/cache/${scope}`;
}

export type ConnectivityState = "online" | "offline" | "unknown";

/** Minimal key/value storage any client can satisfy (sync or async). */
export interface MobileStore {
  get(key: string): string | null | undefined | Promise<string | null | undefined>;
  set(key: string, value: string): void | Promise<void>;
  remove?(key: string): void | Promise<void>;
}

export interface CachedRead<T> {
  data: T;
  /** Epoch ms when the data was read from the server. */
  savedAt: number;
}

interface CacheEnvelope<T> {
  schema: string;
  savedAt: number;
  data: T;
}

/**
 * Persist one successful read. Always stamps `savedAt` so a later offline view
 * can say when the data is from — a cache without a timestamp is worthless for
 * honesty.
 */
export async function writeCache<T>(
  store: MobileStore,
  key: string,
  data: T,
  now: number = Date.now(),
): Promise<void> {
  const envelope: CacheEnvelope<T> = { schema: MOBILE_OFFLINE_SCHEMA, savedAt: now, data };
  await store.set(key, JSON.stringify(envelope));
}

/**
 * Read one cached payload. Returns `null` for missing / unparsable / wrong
 * schema / non-numeric `savedAt` — a corrupt cache must never look like data.
 */
export async function readCache<T>(store: MobileStore, key: string): Promise<CachedRead<T> | null> {
  const raw = await store.get(key);
  if (typeof raw !== "string" || raw.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const envelope = parsed as Partial<CacheEnvelope<T>> | null;
  if (!envelope || typeof envelope !== "object") return null;
  if (envelope.schema !== MOBILE_OFFLINE_SCHEMA) return null;
  if (typeof envelope.savedAt !== "number" || !Number.isFinite(envelope.savedAt)) return null;
  if (!("data" in envelope)) return null;
  return { data: envelope.data as T, savedAt: envelope.savedAt };
}

/** Human age of a cached read: 「刚刚」/「12 分钟前」/「3 小时前」/「2 天前」. */
export function cacheAgeLabel(savedAt: number, now: number = Date.now()): string {
  const delta = Math.max(0, now - savedAt);
  const minutes = Math.floor(delta / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/**
 * Banner text for the offline state. `""` means "draw nothing" — an unknown
 * connectivity is not a claim either way, so it stays silent instead of
 * guessing "离线".
 */
export function offlineBannerText(
  state: ConnectivityState,
  savedAt: number | null | undefined,
  now: number = Date.now(),
): string {
  if (state !== "offline") return "";
  if (typeof savedAt === "number" && Number.isFinite(savedAt)) {
    return `离线 · 下面是${cacheAgeLabel(savedAt, now)}读取的数据，写入会进入待发队列`;
  }
  return "离线 · 这里还没有缓存（联网后才能读取），不会把空当成没有";
}

/** The only shape a probe needs from a client transport: it answered, or it threw. */
export interface ProbeFetch {
  (url: string, init: { method: string }): Promise<{ status: number }>;
}

/**
 * One reachability probe. Claims `offline` ONLY when the request threw
 * (transport failure). A timeout is `unknown`; any HTTP answer is `online`.
 */
export async function probeConnectivity(opts: {
  url: string;
  fetchImpl?: ProbeFetch;
  timeoutMs?: number;
}): Promise<ConnectivityState> {
  const doFetch = opts.fetchImpl;
  if (typeof doFetch !== "function") return "unknown";
  const timeoutMs = opts.timeoutMs ?? CONNECTIVITY_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const raced = await Promise.race([
      doFetch(opts.url, { method: "GET" }).then(
        (): ConnectivityState => "online",
        (): ConnectivityState => "offline",
      ),
      timeout,
    ]);
    return raced === "timeout" ? "unknown" : raced;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── Outbox ──────────────────────────────────────────────────────────────────

export interface OutboxAction {
  /** Stable client id: `<itemRef>:<op>` style. Dedupe key. */
  id: string;
  /** Human label used by the pending list ("同意 · 某条裁决"). */
  label: string;
  endpoint: string;
  method: string;
  body?: unknown;
  /** Epoch ms when it was queued while offline. */
  queuedAt: number;
}

export type ReplayOutcome = "applied" | "duplicate" | "failed" | "pending";

export interface ReplayResult {
  id: string;
  outcome: ReplayOutcome;
  status: number | null;
  detail: string;
}

/**
 * Append an action, keeping FIFO order. Re-queueing the same id is a no-op
 * (returns a new array with the original order intact) — tapping "同意" twice
 * while offline must not produce two rulings.
 */
export function enqueueOutbox(queue: OutboxAction[], action: OutboxAction): OutboxAction[] {
  if (queue.some((a) => a.id === action.id)) return queue.slice();
  return [...queue, action];
}

export function outboxPending(queue: OutboxAction[]): number {
  return queue.length;
}

/**
 * Outcome of one replayed response. 409/412 is `duplicate`: the server already
 * holds a ruling (first-writer-wins), which is exactly "重复提交被幂等拦下".
 */
export function classifyReplayOutcome(status: number): Exclude<ReplayOutcome, "pending"> {
  if (status >= 200 && status < 300) return "applied";
  if (status === 409 || status === 412) return "duplicate";
  return "failed";
}

/**
 * Replay a queue in order. Stops at the first transport error and keeps that
 * action plus everything after it queued (`pending`). Terminal answers (2xx,
 * 409/412, other status) leave the queue; the caller persists `remaining`.
 */
export async function replayOutbox(opts: {
  queue: OutboxAction[];
  send: (action: OutboxAction) => Promise<{ status: number; data?: unknown }>;
  onResult?: (result: ReplayResult) => void;
}): Promise<{ results: ReplayResult[]; remaining: OutboxAction[] }> {
  const results: ReplayResult[] = [];
  const queue = opts.queue.slice();
  let index = 0;
  for (; index < queue.length; index += 1) {
    const action = queue[index];
    if (!action) break;
    let response: { status: number; data?: unknown };
    try {
      response = await opts.send(action);
    } catch (err) {
      const detail = err instanceof Error && err.message ? err.message : String(err);
      for (let rest = index; rest < queue.length; rest += 1) {
        const pendingAction = queue[rest];
        if (!pendingAction) continue;
        const pending: ReplayResult = {
          id: pendingAction.id,
          outcome: "pending",
          status: null,
          detail,
        };
        results.push(pending);
        opts.onResult?.(pending);
      }
      return { results, remaining: queue.slice(index) };
    }
    const outcome = classifyReplayOutcome(response.status);
    const body = response.data as { error?: unknown } | null | undefined;
    const detail =
      typeof body?.error === "string" && body.error ? body.error : `HTTP ${response.status}`;
    const result: ReplayResult = { id: action.id, outcome, status: response.status, detail };
    results.push(result);
    opts.onResult?.(result);
  }
  return { results, remaining: [] };
}

/** Parse the persisted queue; anything unusable is dropped, never invented. */
export function parseOutbox(raw: string | null | undefined): OutboxAction[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: OutboxAction[] = [];
  for (const row of parsed) {
    const action = row as Partial<OutboxAction> | null;
    if (!action || typeof action !== "object") continue;
    if (typeof action.id !== "string" || !action.id) continue;
    if (typeof action.endpoint !== "string" || !action.endpoint) continue;
    if (typeof action.method !== "string" || !action.method) continue;
    if (typeof action.queuedAt !== "number" || !Number.isFinite(action.queuedAt)) continue;
    out.push({
      id: action.id,
      label: typeof action.label === "string" ? action.label : action.id,
      endpoint: action.endpoint,
      method: action.method,
      body: action.body,
      queuedAt: action.queuedAt,
    });
  }
  return out;
}

export function serializeOutbox(queue: OutboxAction[]): string {
  return JSON.stringify(queue);
}
