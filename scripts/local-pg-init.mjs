#!/usr/bin/env node
// local-pg-init.mjs — 本地 FACET/Platform PostgreSQL 一键初始化
//
// 用法：
//   npm run local:pg:init
//   node scripts/local-pg-init.mjs --url postgresql://platform:pw@127.0.0.1:5432/platform
//   node scripts/local-pg-init.mjs --admin-url postgresql://postgres@127.0.0.1:5432/postgres
//
// 做什么：
//   1. 解析本地 PG URL（--url → PLATFORM_PG_URI → FACET_PG_URI；或 .env）
//   2. 若提供 --admin-url（或 LOCAL_PG_ADMIN_URI），幂等创建目标 role / database
//   3. 幂等执行 scripts/platform-pg-migrate.sql（并尝试安装 pg_trgm）
//
// 只连本机/显式给出的 PG，不新建第二个 PG 实例，不写 SQLite。

import "dotenv/config";
import pg from "pg";
import {
  ensurePlatformPgReady,
  redactPgUrl,
  resolveBootstrapPgUrl,
} from "../lib/platform-pg-bootstrap.js";

function parseArgs(argv) {
  const args = { url: null, adminUrl: null, migrate: true, help: false };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--url") args.url = argv[++i];
    else if (a === "--admin-url") args.adminUrl = argv[++i];
    else if (a === "--no-migrate") args.migrate = false;
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return args;
}

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
const quoteLiteral = (value) => `'${String(value).replace(/'/g, "''")}'`;

async function provisionWithAdmin(adminUrl, targetUrl) {
  const target = new URL(targetUrl);
  const dbName = decodeURIComponent(target.pathname.replace(/^\//, ""));
  const role = decodeURIComponent(target.username || "");
  const password = decodeURIComponent(target.password || "");
  if (!dbName) throw new Error("目标 PG URL 缺少数据库名");
  if (!role) throw new Error("目标 PG URL 缺少用户名（本地 PG URL 需包含 role）");

  const admin = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 10000 });
  await admin.connect();
  try {
    const roleExists = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
    if (roleExists.rowCount === 0) {
      const sql = password
        ? `CREATE ROLE ${quoteIdent(role)} LOGIN PASSWORD ${quoteLiteral(password)}`
        : `CREATE ROLE ${quoteIdent(role)} LOGIN`;
      await admin.query(sql);
      console.log(`[local-pg] 已创建 role ${role}`);
    } else {
      console.log(`[local-pg] role ${role} 已存在`);
    }

    // platform-pg-migrate.sql 固定把 fleets 审计函数 owner 设为 role `platform`；
    // 本地即使连接角色不同，也补齐这个基线 role（NOLOGIN），避免迁移半途失败。
    const baseRole = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'platform'");
    if (baseRole.rowCount === 0) {
      await admin.query("CREATE ROLE platform NOLOGIN");
      console.log("[local-pg] 已创建基线 role platform (NOLOGIN)");
    }

    const dbExists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (dbExists.rowCount === 0) {
      await admin.query(`CREATE DATABASE ${quoteIdent(dbName)} OWNER ${quoteIdent(role)}`);
      console.log(`[local-pg] 已创建 database ${dbName} (owner=${role})`);
    } else {
      console.log(`[local-pg] database ${dbName} 已存在`);
    }
  } finally {
    await admin.end().catch(() => {});
  }
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log(
      [
        "用法: node scripts/local-pg-init.mjs [--url <PLATFORM_PG_URI>] [--admin-url <ADMIN_URI>] [--no-migrate]",
        "",
        "本地只保留一个 PostgreSQL 实例（默认 127.0.0.1:5432），FACET/Platform 共用该实例，",
        "按 role + database + schema 逻辑隔离。脚本幂等，可重复执行。",
      ].join("\n"),
    );
    return;
  }
  if (args.url) process.env.PLATFORM_PG_URI = args.url;

  const targetUrl = resolveBootstrapPgUrl(process.env);
  if (!targetUrl) {
    console.error(
      "未配置本地 PostgreSQL URL。请设置 PLATFORM_PG_URI（或在 .env 写入），例如：\n" +
        "  PLATFORM_PG_URI=postgresql://platform:password@127.0.0.1:5432/platform\n" +
        "或传入 --url。",
    );
    process.exit(2);
  }

  const adminUrl = args.adminUrl || process.env.LOCAL_PG_ADMIN_URI || null;
  if (adminUrl) {
    await provisionWithAdmin(adminUrl, targetUrl);
  }

  await ensurePlatformPgReady({
    env: process.env,
    runMigrate: args.migrate,
    log: console,
  });
  console.log(
    `[local-pg] 初始化完成：${redactPgUrl(targetUrl)}\n` +
      "[local-pg] 下一步：把 PLATFORM_PG_URI 写入 .env / 桌面 settings.json 后启动 FACET/Platform；" +
      "本地运行时不会再创建 SQLite 文件。",
  );
}

main().catch((err) => {
  console.error(`[local-pg] 初始化失败：${err?.message || err}`);
  process.exit(1);
});