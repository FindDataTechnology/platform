// The scheduled-task list a caller actually needs (fix-cron-list-scope).
//
// Measured on the deployment: one cell held **816 tasks, 658 of them fleet
// materializations** (a cadence per post). `cron_list` shipped every one as a
// line — 112KB per call, the largest single tool result on the fleet — and 80%
// of it was posts' cadence rows that the fleet surface (`fleet_list` /
// `fleet_spec_read`) already owns.
//
// So the list is scoped, paged, and always says what it left out:
//   scope=user  (default) — the operator's own tasks: what "my scheduled tasks"
//                means, and what this tool is for;
//   scope=fleet           — only fleet materializations (troubleshooting a post's
//                cadence without the rest of the noise);
//   scope=all             — both, for an audit.
// Nothing is hidden silently: the header always states the totals and the scope.
//
// Pure and exported so it has a test face (the MCP module spawns a stdio server
// at import and cannot be imported by a test).

export const CRON_LIST_LIMIT = 30;
export const CRON_LIST_MAX = 200;
export const CRON_SCOPES = ["user", "fleet", "all"];

export function isFleetTask(job) {
  return Boolean(job?.sourceTag?.fleetId);
}

// 本轮会话占窗口多少（expose-cron-session-occupancy）。
//
// 两个数都是运行时量出来的：`promptTokens` 是该回合出现过的最大 prompt
// （input + cacheRead 的高水位），`contextWindow` 是 `request/context` 解析出的真窗口。
// 缺一就没有比例——**返回 null 而不是 0**：`0` 会被读成「空会话」，而真相是「不知道」。
//
// `typeof !== "number"` 必须走在 `Number.isFinite` 前面：`Number(null) === 0` 会让
// 「没有这个字段」算出一个 0%（本仓已经在这条上栽过，见 history-kinds 的 89.7%）。
export function sessionOccupancy(row) {
  const prompt = row?.promptTokens;
  const window = row?.contextWindow;
  if (typeof prompt !== "number" || typeof window !== "number") return null;
  if (!Number.isFinite(prompt) || !Number.isFinite(window)) return null;
  if (window <= 0 || prompt <= 0) return null;
  return { promptTokens: prompt, contextWindow: window, ratio: prompt / window };
}

// `session 83% of 128000`。取整向下：99.6% 显示成 100% 会让人以为已经爆了。
// 不可得返回 null（调用方必须让它整段不出现，而不是打一个占位符）。
export function sessionOccupancyLabel(row) {
  const occ = sessionOccupancy(row);
  if (!occ) return null;
  return `session ${Math.floor(occ.ratio * 100)}% of ${occ.contextWindow}`;
}

export function shapeCronList(jobs = [], { scope = "user", limit = null, offset = 0 } = {}) {
  const all = Array.isArray(jobs) ? jobs : [];
  const fleet = all.filter(isFleetTask);
  const user = all.filter((j) => !isFleetTask(j));
  const pool = scope === "fleet" ? fleet : scope === "all" ? all : user;

  const requested = Number(limit);
  const cap = Number.isFinite(requested) && requested > 0 ? Math.min(Math.floor(requested), CRON_LIST_MAX) : CRON_LIST_LIMIT;
  const start = Number.isFinite(Number(offset)) && Number(offset) > 0 ? Math.floor(Number(offset)) : 0;
  const page = pool.slice(start, start + cap);

  // The header carries the accounting in every case, so a scoped or paged view
  // can never read as "this is everything".
  const parts = [`${pool.length} task(s) in scope=${scope}`];
  if (scope !== "all") parts.push(`${all.length} total: ${user.length} operator, ${fleet.length} fleet-materialized`);
  else parts.push(`${user.length} operator, ${fleet.length} fleet-materialized`);
  const range = page.length ? `${start + 1}-${start + page.length} of ${pool.length}` : `none of ${pool.length}`;
  const truncated = start + page.length < pool.length;
  return {
    jobs: page,
    total: pool.length,
    allTotal: all.length,
    userTotal: user.length,
    fleetTotal: fleet.length,
    offset: start,
    limit: cap,
    truncated,
    header: `${parts.join(" · ")} — showing ${range}${truncated ? ` (next offset ${start + page.length})` : ""}.`,
  };
}
