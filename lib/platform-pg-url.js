// ── Platform 组件共享 PG 连接解析（壹座 Platform 流）─────────────────────────
//
// 与 lib/tide-pg-url.js 同一口径：URL 优先，离散 PG_* 变量兜底；测试 runner 下
// 强制 SQLite（除非显式 PLATFORM_ALLOW_PG_IN_TESTS=1），避免单测误写共享库。
//
// 环境变量优先级（URL 形态）：
//   PLATFORM_PG_URI → PLATFORM_PG_URL → PG_URL → DAAS_DATABASE_URL
//   → PG_DATABASE_URL → FD_OPEN_DATA_MCP_DATABASE_URL
// 离散变量：PLATFORM_PG_HOST / PG_HOST、PLATFORM_PG_PORT / PG_PORT、
//   PLATFORM_PG_DATABASE / PG_DATABASE、PLATFORM_PG_USER / PG_USER、
//   PLATFORM_PG_PASSWORD / PG_PASSWORD。
//
// 隔离规则（role + database + schema，一个 PG 实例）：
//   role=platform db=platform；schema 按数据域推导：
//     全局：main / trace / fleets / clusters / blueprints / task_flows / packs
//     cell：cell_<id>（app.db）、cell_<id>_trace、cell_<id>_fleets、
//           cell_<id>_clusters、cell_<id>_blueprints、cell_<id>_task_flows
//   cell 标识取自 CELL_ID 环境变量（hosted cell 运行时由 supervisor 注入）。

/** 平台数据域 → 全局 schema 名。 */
export const GLOBAL_SCHEMAS = Object.freeze({
  main: "main",
  trace: "trace",
  fleets: "fleets",
  clusters: "clusters",
  blueprints: "blueprints",
  task_flows: "task_flows",
  packs: "packs",
  kf: "kf",
  // FACET task-thread store (`facet/task-threads.js`) — must NOT share `main`
  // with the platform's own `main.thread_messages` (surface/thread_key shape):
  // the two tables have different columns and collided on PG (2026-12-26).
  threads: "threads",
});

const PG_URL_ENV_NAMES = Object.freeze([
  "PLATFORM_PG_URI",
  "PLATFORM_PG_URL",
  "PG_URL",
  "DAAS_DATABASE_URL",
  "PG_DATABASE_URL",
  "FD_OPEN_DATA_MCP_DATABASE_URL",
]);

/** 显式 SQLite 止血阀（仅测试夹具有效）：PLATFORM_DB_BACKEND=sqlite / DB_BACKEND=sqlite。 */
export function sqliteBackendForced(env = process.env) {
  const sw = String(env.PLATFORM_DB_BACKEND ?? env.DB_BACKEND ?? "").trim().toLowerCase();
  return sw === "sqlite";
}

/**
 * SQLite 只允许作为测试夹具后端（2026-12-26 用户裁决：本地/运行时全部走 PG）。
 * 两条显式测试通道：
 *   · node --test（NODE_TEST_CONTEXT，且未设 PLATFORM_REQUIRE_PG_IN_TESTS=1）
 *   · 浏览器/桌面 e2e 等独立测试驱动显式设置 PLATFORM_ALLOW_SQLITE_TESTS=1
 * 未配置 PG 的普通进程两条都不满足，必须 fail-closed，不能静默回退 SQLite。
 */
export function sqliteTestMode(env = process.env) {
  if (String(env.PLATFORM_ALLOW_SQLITE_TESTS ?? "") === "1") return true;
  return Boolean(env.NODE_TEST_CONTEXT) && String(env.PLATFORM_REQUIRE_PG_IN_TESTS ?? "") !== "1";
}

/** 测试 runner 下默认不连 PG（与 tide 流同一护栏）。 */
function pgDisabledForTests(env = process.env) {
  return Boolean(env.NODE_TEST_CONTEXT) && String(env.PLATFORM_ALLOW_PG_IN_TESTS ?? "") !== "1";
}

/** 离散 PG_* 变量拼出的 URL；缺 host/database 时返回 null。 */
function urlFromDiscreteVars(env) {
  const host = env.PLATFORM_PG_HOST || env.PG_HOST;
  const database = env.PLATFORM_PG_DATABASE || env.PG_DATABASE;
  if (!host || !database) return null;
  const port = env.PLATFORM_PG_PORT || env.PG_PORT || "5432";
  const user = env.PLATFORM_PG_USER || env.PG_USER || "";
  const pass = env.PLATFORM_PG_PASSWORD || env.PG_PASSWORD || "";
  const auth = user
    ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ""}@`
    : "";
  return `postgresql://${auth}${host}:${port}/${database}`;
}

/**
 * 解析平台 PG 连接串；未配置（或被测试护栏/止血阀压过）时返回 null。
 * 注意：返回的是库级 URL，schema 由 pgUrlWithSchema() 按数据域追加 search_path。
 */
export function platformPgUrl(env = process.env) {
  if (sqliteBackendForced(env)) return null;
  if (pgDisabledForTests(env)) return null;
  for (const name of PG_URL_ENV_NAMES) {
    const v = env[name];
    if (v !== undefined && String(v).trim() !== "") return String(v).trim();
  }
  return urlFromDiscreteVars(env);
}

/** cell id（env.CELL_ID），空串表示全局主库。 */
export function cellIdOf(env = process.env) {
  return String(env.CELL_ID ?? "").trim();
}

/**
 * 数据域 → schema 名。
 * @param {string} kind main|trace|fleets|clusters|blueprints|task_flows|packs
 * @param {string} [cellId] 显式 cell id；缺省读 env.CELL_ID
 */
export function schemaFor(kind, cellId, env = process.env) {
  const cid = (cellId ?? cellIdOf(env)).trim();
  if (!cid) return GLOBAL_SCHEMAS[kind] ?? GLOBAL_SCHEMAS.main;
  switch (kind) {
    case "main": return `cell_${cid}`;
    case "trace": return `cell_${cid}_trace`;
    case "fleets": return `cell_${cid}_fleets`;
    case "clusters": return `cell_${cid}_clusters`;
    case "blueprints": return `cell_${cid}_blueprints`;
    // 与既有 cell schema 命名对齐：taskflows（无下划线）、packs。
    case "task_flows": return `cell_${cid}_taskflows`;
    case "packs": return `cell_${cid}_packs`;
    case "kf": return `cell_${cid}_kf`;
    case "threads": return `cell_${cid}_threads`;
    default: return `cell_${cid}`;
  }
}

/**
 * 在库级 URL 上追加 `search_path=<schema>`（PG options 连接参数）。
 * 桥接 worker 持有的是单连接，search_path 必须在连接建立时确定；
 * 不同 schema 推导出不同 URL，pg-sync 的连接键据此隔离桥接。
 */
export function pgUrlWithSchema(url, schema) {
  const u = new URL(url);
  // search_path 末位保留 public：pg_trgm 等扩展只装在 public（每库一次，无法按
  // schema 各装一份），其函数/操作类（gin_trgm_ops、%、similarity 等）必须在
  // search_path 内可解析。public 里 0 张业务表，不破坏 role+schema 隔离。
  const add = `-c search_path=${schema},public`;
  const prev = u.searchParams.get("options");
  u.searchParams.set("options", prev ? `${prev} ${add}` : add);
  return u.toString();
}

/**
 * 三态后端判定（与 db.js resolveDbBackend 同口径，判不出不是通过）：
 *   · pg    —— PG URL 已配置，url 原样带出（脱敏只在日志侧做）
 *   · sqlite—— 仅测试夹具模式（NODE_TEST_CONTEXT / PLATFORM_ALLOW_SQLITE_TESTS=1）
 *   · error —— 运行时缺 PG URL / DB_BACKEND=sqlite / 声称 pg 却无 URL
 *
 * 2026-12-26 用户裁决：FACET/Platform 本地部署也走 PostgreSQL，运行时不再保留
 * SQLite 静默回退。SQLite 只作为测试夹具与一次性迁入源。
 */
export function resolvePlatformBackend(env = process.env, { kind = "main", cellId } = {}) {
  const sw = String(env.PLATFORM_DB_BACKEND ?? env.DB_BACKEND ?? "").trim().toLowerCase();
  const schema = schemaFor(kind, cellId, env);
  const testMode = sqliteTestMode(env);

  // Facet 生产/独立库只注入 FACET_PG_URI（role=facet, db=facet）；它自己的
  // db.js/main 同样走 PG（schema=main），不能因为没写 PLATFORM_PG_URI 就
  // fail-closed。只对 kind=main 兜底，避免平台其它域误连 facet 库。
  const facetFallback =
    kind === "main" && !sqliteBackendForced(env) && !pgDisabledForTests(env)
      ? env.FACET_PG_URI || env.FACET_PG_URL || null
      : null;
  const url = platformPgUrl(env) || facetFallback;
  if (url) return { backend: "pg", url, schema, reason: null };

  if (sw === "pg") {
    return {
      backend: "error",
      url: null,
      schema,
      reason: `DB_BACKEND=pg 但没有任何 PG URL（${PG_URL_ENV_NAMES.join(" / ")} 均为空）——判不出，拒绝静默回退`,
    };
  }

  if (sw === "sqlite") {
    if (testMode) {
      return {
        backend: "sqlite",
        url: null,
        schema,
        reason: "测试夹具模式：DB_BACKEND=sqlite（仅测试允许；运行时 SQLite 已移除）",
      };
    }
    return {
      backend: "error",
      url: null,
      schema,
      reason: `SQLite 后端已从运行时移除（DB_BACKEND=sqlite 不再生效）；请配置 PostgreSQL URL（${PG_URL_ENV_NAMES.join(" / ")}）`,
    };
  }

  if (testMode) {
    return {
      backend: "sqlite",
      url: null,
      schema,
      reason: `测试夹具模式：未设置 PG URL（${PG_URL_ENV_NAMES.join(" / ")} 均缺失）；仅测试允许 SQLite`,
    };
  }

  return {
    backend: "error",
    url: null,
    schema,
    reason: `PostgreSQL 必需：未设置 PG URL（${PG_URL_ENV_NAMES.join(" / ")} 均为空）；本地/运行时不再回退 SQLite。请运行 npm run local:pg:init 或在 .env 设置 PLATFORM_PG_URI=postgresql://...@127.0.0.1:5432/platform`,
  };
}

export { PG_URL_ENV_NAMES };
