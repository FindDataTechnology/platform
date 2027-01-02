#!/usr/bin/env node
// ── 云端只读数据面的供给脚本（ability_ro）──────────────────────────────────────
//
// "客户本地不存一个几十 G 的库，也能查"这句话要成立，得先有一个**真能挡住写**的只读面：
// 不是靠应用代码自觉只发 SELECT，而是让对外那个角色在库里就只读得到几张物化视图。
//
// 这个脚本做的事（幂等，反复跑没事）：
//   1. 建角色 ability_ro（LOGIN、不可写、不能建库建角色）；
//   2. 建 schema ability_ro，只放**物化视图**（快照元数据，不含 body 大字段）；
//   3. 视图带索引（按 updated_at / project 排序是分页的常用姿势，不能每次都全表扫）；
//   4. 只 GRANT USAGE + SELECT 给 ability_ro，并把 memory.* 上的权限显式收回；
//   5. 刷新物化视图并写 meta（refreshed_at / 行数 / 字节数），让调用方看得见"这是哪天快照"。
//
// 为什么要物化：真库 memory.pages 在本机 117MB、集群 589MB，直接 GROUP BY 要 8 秒以上，
// 走 statement_timeout（默认 4s）必挂。物化面只有元数据（几千行、几 MB），排序分页是毫秒级。
// 代价是"最多陈旧一个刷新周期"——这比"查不出来"好，也比编个假数字诚实。
//
// 用法：
//   node scripts/ability-ro-provision.mjs --dsn "postgresql://fd@127.0.0.1:5432/fd_memory" \
//     --password '***' --refresh
//   只刷新：node scripts/ability-ro-provision.mjs --dsn ... --refresh-only

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pg = require("pg");

const ROLE = "ability_ro";
const SCHEMA = "ability_ro";
const SRC_SCHEMA = "memory";

function parseArgs(argv) {
  const out = { refresh: false, refreshOnly: false, password: null, dsn: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dsn") out.dsn = argv[++i];
    else if (a === "--password") out.password = argv[++i];
    else if (a === "--refresh") out.refresh = true;
    else if (a === "--refresh-only") out.refreshOnly = true;
  }
  return out;
}

const MV_DDL = {
  page_index: `
    CREATE MATERIALIZED VIEW IF NOT EXISTS ${SCHEMA}.page_index AS
    SELECT rowid::text AS revision, path, project, type, title, updated_at, tier, octet_length(body)::bigint AS body_bytes
    FROM ${SRC_SCHEMA}.pages
    WITH NO DATA`,
  page_counts: `
    CREATE MATERIALIZED VIEW IF NOT EXISTS ${SCHEMA}.page_counts AS
    SELECT project, type, count(*)::bigint AS pages, sum(octet_length(body))::bigint AS body_bytes,
           max(updated_at) AS last_updated
    FROM ${SRC_SCHEMA}.pages
    GROUP BY project, type
    WITH NO DATA`,
  db_stats: `
    CREATE MATERIALIZED VIEW IF NOT EXISTS ${SCHEMA}.db_stats AS
    SELECT c.relname::text AS relname, pg_total_relation_size(c.oid)::bigint AS total_bytes
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '${SRC_SCHEMA}' AND c.relkind IN ('r', 'm')
    WITH NO DATA`,
};

const INDEX_DDL = [
  // 真库里 path 不是唯一的（同页有多个修订版本，9357 行只有 5852 个 path），
  // 所以唯一键必须是 (path, revision)——拿 path 建唯一索引会直接建不出来。
  `CREATE UNIQUE INDEX IF NOT EXISTS page_index_path_rev_uidx ON ${SCHEMA}.page_index (path, revision)`,
  `CREATE INDEX IF NOT EXISTS page_index_updated_idx ON ${SCHEMA}.page_index (updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS page_index_project_updated_idx ON ${SCHEMA}.page_index (project, updated_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS page_counts_key_uidx ON ${SCHEMA}.page_counts (project, type)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS db_stats_relname_uidx ON ${SCHEMA}.db_stats (relname)`,
];

const META_DDL = `
  CREATE TABLE IF NOT EXISTS ${SCHEMA}.meta (
    id integer PRIMARY KEY DEFAULT 1,
    refreshed_at timestamptz NOT NULL,
    source_pages bigint NOT NULL,
    source_bytes bigint NOT NULL,
    source_updated_at timestamptz
  )`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dsn = args.dsn || process.env.ABILITY_RO_ADMIN_DSN || "";
  if (!dsn) {
    console.error("缺 --dsn（管理角色连接串）或 ABILITY_RO_ADMIN_DSN");
    process.exit(2);
  }
  const client = new pg.Client({ connectionString: dsn, application_name: "ability-ro-provision" });
  await client.connect();
  const log = (msg) => console.log(`[ability-ro] ${msg}`);
  try {
    if (!args.refreshOnly) {
      if (!args.password) {
        console.error("首次供给要 --password（给 ability_ro 设的口令，脚本不生成也不落盘）");
        process.exit(2);
      }
      // DDL 里不能放占位符，只能自己转义成字面量（口令本来就是我们这一侧生成的）
      const pwdLit = `'${String(args.password).replace(/'/g, "''")}'`;
      const role = await client.query("select 1 from pg_roles where rolname = $1", [ROLE]);
      if (role.rowCount === 0) {
        await client.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD ${pwdLit} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
        log(`建角色 ${ROLE}`);
      } else {
        await client.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD ${pwdLit} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
        log(`角色 ${ROLE} 已存在，按本次口令重置（幂等）`);
      }
      const db = (await client.query("select current_database() d")).rows[0].d;
      await client.query(`GRANT CONNECT ON DATABASE "${db}" TO ${ROLE}`);
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
      await client.query(`REVOKE ALL ON SCHEMA ${SCHEMA} FROM PUBLIC`);
      await client.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${ROLE}`);
      for (const [name, sql] of Object.entries(MV_DDL)) {
        await client.query(sql);
        log(`物化视图 ${name} 就绪`);
      }
      for (const sql of INDEX_DDL) await client.query(sql);
      await client.query(META_DDL);
      // 反向收口：物化面之外什么都别给（真库里 memory.* 的历史授权也一并撤掉）。
      await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${SCHEMA} FROM PUBLIC`);
      await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${ROLE}`);
      try {
        await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${SRC_SCHEMA} FROM ${ROLE}`);
      } catch (err) {
        log(`收回源表权限时跳过：${err.message}`);
      }
      log("权限收口完成：只给 USAGE + SELECT，且只在物化面");
    }

    // 刷新（REFRESH ... CONCURRENTLY 需要唯一索引，上面已经建好）
    for (const name of ["page_index", "page_counts", "db_stats"]) {
      try {
        await client.query(`REFRESH MATERIALIZED VIEW CONCURRENTLY ${SCHEMA}.${name}`);
      } catch (err) {
        // 首次刷新（视图还是 WITH NO DATA）只能非并发；之后再走并发不锁读。
        // 这里不按错误码分支（不同 PG 版本码不同），非并发再失败就真失败。
        log(`并发刷新 ${name} 跳过（${String(err.message).slice(0, 60)}），改非并发`);
        await client.query(`REFRESH MATERIALIZED VIEW ${SCHEMA}.${name}`);
      }
      log(`刷新 ${name}`);
    }
    const stat = await client.query(
      `SELECT count(*)::bigint pages, coalesce(sum(body_bytes),0)::bigint bytes, max(updated_at) latest FROM ${SCHEMA}.page_index`,
    );
    const { pages, bytes, latest } = stat.rows[0];
    await client.query(
      `INSERT INTO ${SCHEMA}.meta (id, refreshed_at, source_pages, source_bytes, source_updated_at)
       VALUES (1, now(), $1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET refreshed_at = now(), source_pages = $1, source_bytes = $2, source_updated_at = $3`,
      [pages, bytes, latest],
    );
    log(`meta 已更新：pages=${pages} bytes=${bytes}`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`[ability-ro] 失败：${err?.message || err}`);
  process.exit(1);
});
