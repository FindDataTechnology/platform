// ── PG connection string resolution for the tide ledger ─────────────────────
//
// 2026-12-19 实测根因：这里过去只认 `DAAS_DATABASE_URL` / `FD_OPEN_DATA_MCP_
// DATABASE_URL` / `PG_DATABASE_URL` 三个 **URL** 变量，但工作区根 `.env` 里只有
// 离散的 `PG_HOST` / `PG_PORT` / `PG_USER` / `PG_PASSWORD` / `PG_DATABASE`——
// 于是 `pgUrl()` 永远返回 null，整个泵静默走 SQLite（367MB、8.7 万事件、20+ 并发
// 写者），这正是长时间停摆的真正土壤。现在补上「离散变量拼 URL」这条路：
// 有 URL 用 URL，没有就用 PG_* 拼。
//
// 单独成模块（不依赖 better-sqlite3 / wave-ledger）：直连 SQLite 的那些 CLI
// 脚本（tide-inspect / tide-archive-sweep / tide.mjs findings 等）只想知道
// 「现在是不是 PG 后端」，不该为此把整个台账模块拖进来。

/**
 * 解析 PG 连接串；没有配置 PG 时返回 null（= 继续走 SQLite）。
 */
export function pgUrl(env = process.env) {
  const explicit = env.DAAS_DATABASE_URL
    || env.FD_OPEN_DATA_MCP_DATABASE_URL
    || env.PG_DATABASE_URL
    || env.TIDE_PG_URL;
  if (explicit) return explicit;
  // TIDE_PG_* 优先于通用 PG_*：工作区根 .env 的 PG_DATABASE=fd_open_data 是**数据源
  // 仓库**，台账绝不能写进去（两套表的命名空间会混）。所以 tide 用独立的库名。
  const host = env.TIDE_PG_HOST || env.PG_HOST;
  const database = env.TIDE_PG_DATABASE || (env.TIDE_PG_HOST ? null : env.PG_DATABASE);
  if (!host || !database) return null;
  const port = env.TIDE_PG_PORT || env.PG_PORT || "5432";
  const user = env.TIDE_PG_USER || env.PG_USER || "";
  const pass = env.TIDE_PG_PASSWORD || env.PG_PASSWORD || "";
  const auth = user ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ""}@` : "";
  return `postgresql://${auth}${host}:${port}/${database}`;
}

/** True when a PG ledger backend is configured (the default switch reads this). */
export function isPgBackend(env = process.env) {
  return Boolean(pgUrl(env));
}