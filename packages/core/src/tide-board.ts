// How a tide-board row is shown on a phone (round 20).
//
// The board page is the one route every client reads the SAME payload from:
// `/api/tide/tasks` answers with the raw ledger — 2330 tasks on the instance we
// probed, `updatedAt` as epoch milliseconds, `status` as the ledger's own word
// (`blocked` / `cancelled` / `env_gated_pending` …). The page printed all of
// that verbatim, so a phone showed rows like
//
//   bl-tide-offer-claim-window--merge | … | blocked | block | — | 1798399402371
//
// — a 13-digit number where a time belongs, English machine words in a Chinese
// UI, and 735 `cancelled` rows that the status filter could not even select
// (the filter list was hand-written and missed it). None of that is a crash;
// it is the "looks fine in a fixture, looks like raw JSON on a phone" kind of
// defect. The rules live here so the page cannot drift back, and the parity
// gate can check the page instead of trusting it.

import { readTimestamp, timestampMs } from "./mobile-time";

export const TIDE_BOARD_SCHEMA = "tide-board-view/1";

/** Filter options in display order. `cancelled` is here because the real ledger
 *  has 735 of them; a filter that cannot select a status the data contains is
 *  an invisible wall. */
export const TIDE_BOARD_STATUSES = [
  "all",
  "queued",
  "offered",
  "running",
  "ready",
  "blocked",
  "done",
  "failed",
  "cancelled",
] as const;

/** Gate verdicts the ledger actually emits (counted on the live payload:
 *  pass 1327 / null 668 / unknown 186 / block 100 / fail 45 / env_gated_pending 4). */
export const TIDE_BOARD_VERDICTS = ["pass", "block", "fail", "unknown", "env_gated_pending"] as const;

const KNOWN_STATUS: ReadonlySet<string> = new Set(TIDE_BOARD_STATUSES.filter((s) => s !== "all"));
const KNOWN_VERDICT: ReadonlySet<string> = new Set(TIDE_BOARD_VERDICTS);

/** i18n key for a ledger status word, or null when we ship no word for it. */
export function tideBoardStatusKey(status: unknown): string | null {
  const s = typeof status === "string" ? status.trim().toLowerCase() : "";
  return KNOWN_STATUS.has(s) ? `tideBoard.statuses.${s}` : null;
}

/** i18n key for a gate verdict word, or null when we ship no word for it. */
export function tideBoardVerdictKey(verdict: unknown): string | null {
  const v = typeof verdict === "string" ? verdict.trim().toLowerCase() : "";
  return KNOWN_VERDICT.has(v) ? `tideBoard.verdicts.${v}` : null;
}

/** Anything stamped before 2000 is not a time a person can read: the live ledger
 *  has rows whose `updatedAt` is 200 (ms). Rendering "1970-01-01" would be
 *  technically true and practically a lie about when something happened. */
const EARLIEST_PLAUSIBLE_MS = Date.UTC(2000, 0, 1);

/** Human time for the `updated` column: HH:MM today, MM-DD HH:MM this year,
 *  YYYY-MM-DD for older rows, "—" when there is no usable stamp. */
export function tideBoardTimeLabel(value: unknown, now: Date = new Date()): string {
  const ms = timestampMs(value);
  if (ms === null || ms < EARLIEST_PLAUSIBLE_MS) return "—";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return hhmm;
  if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface TideBoardShot {
  path: string;
  check: string | null;
  assertion: string | null;
  step: number | null;
}

export interface TideBoardRow {
  taskId: string;
  changeId: string | null;
  /** Raw ledger word — kept so an unknown status still shows something. */
  status: string;
  /** i18n key, or null (page falls back to `status`). */
  statusKey: string | null;
  gateVerdict: string | null;
  gateKey: string | null;
  /** ISO string, or null when the ledger has no usable stamp. */
  updatedAt: string | null;
  /** Epoch ms for numeric sorting; null sorts last. */
  updatedAtMs: number | null;
  updatedLabel: string;
  evidenceShots: TideBoardShot[];
}

function readString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim() !== "") return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

function readShots(raw: unknown): TideBoardShot[] {
  if (!Array.isArray(raw)) return [];
  const out: TideBoardShot[] = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    if (r.kind !== "screenshot") continue;
    const path = readString(r.path);
    if (!path) continue;
    out.push({
      path,
      check: readString(r.check),
      assertion: readString(r.assertion),
      step: typeof r.step === "number" && Number.isFinite(r.step) ? r.step : null,
    });
  }
  return out;
}

/** Normalize whatever `/api/tide/tasks` returned (rows array or `{tasks}`) into
 *  display rows. Rows without a taskId are dropped: a row nobody can name is
 *  not something a person can act on. */
export function normalizeTideBoard(raw: unknown, now: Date = new Date()): TideBoardRow[] {
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { tasks?: unknown }).tasks)
      ? ((raw as { tasks: unknown[] }).tasks)
      : [];
  const rows: TideBoardRow[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const taskId = readString(r.taskId, r.task_id, r.id);
    if (!taskId) continue;
    const statusRaw = readString(r.status) ?? "";
    const verdictRaw = readString(r.gateVerdict, r.gate_verdict);
    const stampIso = readTimestamp(r.updatedAt, r.updated_at, r.updated);
    const stampMs = stampIso === null ? null : Date.parse(stampIso);
    const plausibleMs = stampMs !== null && stampMs >= EARLIEST_PLAUSIBLE_MS ? stampMs : null;
    rows.push({
      taskId,
      changeId: readString(r.changeId, r.change_id, r.change),
      status: statusRaw,
      statusKey: tideBoardStatusKey(statusRaw),
      gateVerdict: verdictRaw,
      gateKey: tideBoardVerdictKey(verdictRaw),
      updatedAt: plausibleMs === null ? null : stampIso,
      updatedAtMs: plausibleMs,
      updatedLabel: tideBoardTimeLabel(stampIso, now),
      evidenceShots: readShots(r.evidence),
    });
  }
  return rows;
}

export type TideBoardSortKey = "taskId" | "updatedAt";

/** Sort rows for the table. A row with no usable stamp sorts LAST in either
 *  direction: "unknown" is not "the oldest". */
export function sortTideBoardRows(
  rows: TideBoardRow[],
  key: TideBoardSortKey | null,
  dir: "asc" | "desc",
): TideBoardRow[] {
  if (!key) return rows;
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === "updatedAt") {
      if (a.updatedAtMs === null && b.updatedAtMs === null) return 0;
      if (a.updatedAtMs === null) return 1;
      if (b.updatedAtMs === null) return -1;
      return (a.updatedAtMs - b.updatedAtMs) * sign;
    }
    return a.taskId.localeCompare(b.taskId) * sign;
  });
}

/** How many rows the phone board asks for per request (round 22). The server
 *  accepts up to 200 per page; 20 is roughly one phone screenful and keeps the
 *  first paint from waiting for the whole ledger (2330 rows / 516KB and
 *  12–44s on the live instance before the server batched its evidence query). */
export const TIDE_BOARD_PAGE_SIZE = 20;

export interface TideBoardPage {
  rows: TideBoardRow[];
  /** Rows matching the filter on the server (`total` in the payload); falls
   *  back to the rows we got when an older server sends no total. */
  total: number;
  /** Rows in this response. */
  loaded: number;
  /** True when the server says there are more rows after these. A page with
   *  zero rows can never have more (that would be a "load more" that loads
   *  nothing, forever). */
  hasMore: boolean;
}

/** Read a `/api/tide/tasks` response as a page: the rows, plus how much of the
 *  ledger this is. An older server that ignores limit/offset answers with
 *  every row and no total — read as one complete page (hasMore=false), never
 *  as a fake "0 more". */
export function normalizeTideBoardPage(raw: unknown, now: Date = new Date()): TideBoardPage {
  const rows = normalizeTideBoard(raw, now);
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawTotal =
    typeof r.total === "number" && Number.isFinite(r.total)
      ? r.total
      : typeof r.count === "number" && Number.isFinite(r.count)
        ? r.count
        : null;
  const total = rawTotal === null ? rows.length : Math.max(rawTotal, rows.length);
  const hasMore = typeof r.hasMore === "boolean" ? r.hasMore && rows.length > 0 : total > rows.length;
  return { rows, total, loaded: rows.length, hasMore };
}

/** Append a freshly loaded page to what the board already shows. Keyed by
 *  taskId: a row that shifted between two page reads must not show twice
 *  (new rows landing at the top of "latest updated" is normal). */
export function appendTideBoardRows(existing: TideBoardRow[], incoming: TideBoardRow[]): TideBoardRow[] {
  const seen = new Set(existing.map((row) => row.taskId));
  return [...existing, ...incoming.filter((row) => !seen.has(row.taskId))];
}
