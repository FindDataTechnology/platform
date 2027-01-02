// ── Platform / FACET local PostgreSQL bootstrap ─────────────────────────────
//
// 2026-12-26 用户裁决：FACET/Platform 本地部署也走 PostgreSQL（同一台本机 PG
// 实例，role + database + schema 逻辑隔离），运行时不再静默回退 SQLite。
//
// 本地/桌面/管家启动前统一调用 ensurePlatformPgReady()：
//   · 未配置 PG URL（PLATFORM_PG_* / FACET_PG_* / PG_*）→ 明确报错退出，不落 .db
//   · 连不上本机 PG → 明确报错（含脱敏地址与检查指引）
//   · 连上后幂等执行 pg_trgm 扩展 + scripts/platform-pg-migrate.sql
//   · 测试夹具模式（NODE_TEST_CONTEXT / PLATFORM_ALLOW_SQLITE_TESTS=1）跳过
//
// 不负责创建 OS 级 PostgreSQL 实例；本机只保留一个 PG 实例，由系统/部署提供。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { platformPgUrl, sqliteTestMode, PG_URL_ENV_NAMES } from "./platform-pg-url.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PLATFORM_PG_MIGRATE_SQL = path.join(ROOT, "scripts", "platform-pg-migrate.sql");
export const FACET_PG_MIGRATE_SQL = path.join(ROOT, "scripts", "facet-pg-migrate.sql");

export const PLATFORM_PG_REQUIRED_MESSAGE =
  "PostgreSQL 是本地 FACET/Platform 的必需后端：未配置 PG URL" +
  `（${PG_URL_ENV_NAMES.join(" / ")} / FACET_PG_URI / FACET_PG_URL 均为空）。` +
  "请先启动本机 PostgreSQL，并在 .env / settings.json 设置 " +
  "PLATFORM_PG_URI=postgresql://<user>:<password>@127.0.0.1:5432/platform，" +
  "再运行 npm run local:pg:init 初始化 schema。";

/** 脱敏连接串里的口令（日志/报错不落凭据）。 */
export function redactPgUrl(url) {
  return String(url ?? "").replace(/:\/\/([^:/@]+):[^@/]*@/, "://$1:***@");
}

/**
 * 本地 bootstrap 目标：平台 URL 优先（platform SQL，FACET 内嵌走 platform schema），
 * 其次 FACET 独立车道 URL（facet SQL，schema = packs/fleets/...）。
 */
export function resolveBootstrapTarget(env = process.env) {
  const platformUrl = platformPgUrl(env);
  if (platformUrl) return { kind: "platform", url: platformUrl, sqlPath: PLATFORM_PG_MIGRATE_SQL, sqlPaths: [PLATFORM_PG_MIGRATE_SQL] };
  const facetUrl = env.FACET_PG_URI || env.FACET_PG_URL || null;
  if (facetUrl) {
    // FACET 独立库同时承载平台 schema（main/fleets/...，由 db.js 运行时再跑一次
    // platform 基线）和 facet 自己的 packs/studio_docs/...。必须先跑完整 platform
    // 基线，再补 facet 表：反过来会让 facet 的精简 fleets 表抢先建出来，platform
    // 基线后续 ALTER/INDEX 报 column does not exist。
    return {
      kind: "facet",
      url: facetUrl,
      sqlPath: PLATFORM_PG_MIGRATE_SQL,
      sqlPaths: [PLATFORM_PG_MIGRATE_SQL, FACET_PG_MIGRATE_SQL],
    };
  }
  return null;
}

/** 本地 bootstrap 使用的 PG URL（保留给 CLI/调用方）。 */
export function resolveBootstrapPgUrl(env = process.env) {
  return resolveBootstrapTarget(env)?.url || null;
}

/**
 * 迁移期间的锁等待上限（毫秒）。
 *
 * 背景（2027-01-02 线上实测）：云端 PG 上有一个卡住的 `pg_dump`（COPY ... TO STDOUT
 * 的客户端不再读，后端停在 idle in transaction）长期持有表的 AccessShareLock。
 * 基线 DDL 的 ALTER TABLE 于是无条件排队等待，进程既不报错也不 listen，
 * 健康探针判死 → 反复重启 → 每一轮新进程又往锁队列里再加一个等待者，形成级联。
 *
 * 加上 lock_timeout 后：等不到锁就在 N 毫秒内以 55P03 失败退出，锁队列里不留长队，
 * 阻塞只发生在本进程内，别的服务/迁移不被我们的排队拖住。
 */
export function resolveLockTimeoutMs(env = process.env) {
  const raw = env.PLATFORM_PG_LOCK_TIMEOUT_MS;
  if (raw === undefined || raw === null || String(raw).trim() === "") return 15000;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 15000;
  return Math.trunc(n);
}

/** 锁等待超时失败的错误码（给人看的稳定标识）。 */
export function migrateErrorCode(cause) {
  return cause?.code === "55P03" ? "PLATFORM_PG_LOCK_TIMEOUT" : "PLATFORM_PG_MIGRATE_FAILED";
}

function pgError(code, message, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}

/**
 * 确保本地 PostgreSQL 可用且 platform schema 已就绪。
 *
 * @param {object} [opts]
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {boolean} [opts.runMigrate=true] 是否执行 platform-pg-migrate.sql
 * @param {number} [opts.timeoutMs=10000] 连接超时
 * @param {{ log?: Function, warn?: Function }} [opts.log]
 * @returns {Promise<{ ok: boolean, skipped?: boolean, url?: string, reason?: string }>}
 */
export async function ensurePlatformPgReady({
  env = process.env,
  runMigrate = true,
  timeoutMs = 10000,
  log = console,
} = {}) {
  if (sqliteTestMode(env)) {
    return { ok: true, skipped: true, reason: "sqlite-test-mode" };
  }

  const target = resolveBootstrapTarget(env);
  if (!target) {
    throw pgError("PLATFORM_PG_REQUIRED", PLATFORM_PG_REQUIRED_MESSAGE);
  }
  const { url, kind, sqlPaths } = target;

  const safeUrl = redactPgUrl(url);
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: timeoutMs,
  });

  try {
    await client.connect();
  } catch (cause) {
    throw pgError(
      "PLATFORM_PG_UNAVAILABLE",
      `[platform-pg] 无法连接本地 PostgreSQL（${safeUrl}）：${cause?.message || cause}。` +
        "请确认本机 PostgreSQL 已启动、数据库/角色已创建，且 URL 正确；" +
        "本机只保留一个 PG 实例（默认 127.0.0.1:5432）。",
      cause,
    );
  }

  try {
    // pg_trgm 是 platform-pg-migrate.sql 里 trigram 索引的前提；本地角色通常有
    // CREATE 权限。若扩展已由管理员预装，这里幂等跳过；权限不足时不提前吞错，
    // 让后续迁移用真实错误暴露并带上提示。
    let trgmWarning = null;
    try {
      await client.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
    } catch (e) {
      trgmWarning = e;
      log.warn?.(
        `[platform-pg] 未能自动创建 pg_trgm 扩展（可能需管理员预装）: ${e?.message || e}`,
      );
    }

    if (runMigrate) {
      const lockTimeoutMs = resolveLockTimeoutMs(env);
      // lock_timeout 必须在同一个会话里设：迁移 DDL 等锁超过它就报 55P03 而不是无限排队。
      await client.query(`SET lock_timeout = ${lockTimeoutMs}`);
      for (const sqlPath of sqlPaths) {
        const sql = fs.readFileSync(sqlPath, "utf8");
        try {
          await client.query(sql);
        } catch (cause) {
          if (cause?.code === "55P03") {
            throw pgError(
              "PLATFORM_PG_LOCK_TIMEOUT",
              `[platform-pg] 执行 ${path.basename(sqlPath)} 等锁超过 ${lockTimeoutMs}ms 而放弃（${safeUrl}）：` +
                "通常是有别的会话在长事务里持有表锁（最常见是卡住的 pg_dump / COPY ... TO STDOUT）。" +
                "请先结束那个长事务（或等它结束）后重启；本进程已退出排队，不会阻塞其它服务。" +
                (cause?.message ? ` 原始错误：${cause.message}` : ""),
              cause,
            );
          }
          const hint = trgmWarning
            ? " 若报 gin_trgm_ops / pg_trgm 不存在，请管理员先执行 CREATE EXTENSION pg_trgm。"
            : "";
          throw pgError(
            "PLATFORM_PG_MIGRATE_FAILED",
            `[platform-pg] 执行 ${path.basename(sqlPath)} 失败（${safeUrl}）：${cause?.message || cause}。${hint}`,
            cause,
          );
        }
      }
    }

    log.log?.(`[platform-pg] PostgreSQL ready (${kind}): ${safeUrl}`);
    return { ok: true, url };
  } finally {
    await client.end().catch(() => {});
  }
}