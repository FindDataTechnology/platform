#!/usr/bin/env node
// ── 投研（research）REST 试点上游：直接读写 DAAS SQLite 真实数据 ──────────────
//
// 背景：research 清单此前因本机没有可跑的 `/api/research/*` REST 上游而保持
// shadow / BLOCKED(needs-environment)（DAAS 只提供 MCP 工具，没有 REST 面）。
// 本脚本是 RBAC 试点用的薄 REST facade：数据来自 DAAS 的真实 SQLite 表
// （observations / alert_rules / dashboards），不修改原库——调用方应传入一份
// 副本（local-stack 会把 `~/finddata/DAAS/daas.db` 复制到隔离目录再启动）。
//
// 用法：
//   node scripts/rbac-research-upstream.mjs --db /tmp/research/daas.db --port 8247
//   node scripts/rbac-research-upstream.mjs --db /tmp/research-empty.db --port 8247   # 无库时自动建表 + 种子
//
// 端点（与 rbac/services/research.json 一一对应）：
//   GET    /api/research/series            列出数据系列（observations 去重聚合）
//   GET    /api/research/series/{series_id} 单个系列元数据 + 最近点
//   POST   /api/research/query             取数查询 {series_id, start?, end?, limit?}
//   GET    /api/research/alerts            告警规则列表（alert_rules）
//   POST   /api/research/alerts            新建告警规则
//   DELETE /api/research/alerts/{alert_id} 删除告警规则
//   GET    /api/research/dashboards/{dashboard_id} 读看板（id 或 slug）
//   POST   /api/research/dashboards        建看板
//   PUT    /api/research/dashboards/{dashboard_id} 改看板

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

function parseArgs(argv) {
  const out = { host: "127.0.0.1", port: Number(process.env.RESEARCH_UPSTREAM_PORT || 8247), db: process.env.RESEARCH_DAAS_DB || "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--host") out.host = argv[++i];
    else if (a === "--port") out.port = Number(argv[++i]);
    else if (a === "--db") out.db = argv[++i];
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const encId = (row) => Buffer.from(`${row.source}\u0000${row.function_name}\u0000${row.indicator}`).toString("base64url");
const decId = (id) => {
  const parts = Buffer.from(String(id), "base64url").toString("utf8").split("\u0000");
  if (parts.length !== 3 || parts.some((x) => !x)) return null;
  return { source: parts[0], function_name: parts[1], indicator: parts[2] };
};

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL, function_name TEXT NOT NULL, indicator TEXT NOT NULL,
      date TEXT NOT NULL, value TEXT, metadata TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS ix_observations_source ON observations (source);
    CREATE INDEX IF NOT EXISTS ix_observations_indicator ON observations (indicator);
    -- 系列聚合（GROUP BY source, function_name, indicator + MIN/MAX(date)）走覆盖索引：
    -- DAAS 副本 observations 当前约 9 万行，无此索引时 /api/research/series 单次 5s+，
    -- 本地栈探针（1.5s 中止）会在高负载下把请求排队拖垮上游。索引只建在隔离副本上。
    CREATE INDEX IF NOT EXISTS ix_observations_series ON observations (source, function_name, indicator, date);
    CREATE TABLE IF NOT EXISTS alert_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      enabled BOOLEAN NOT NULL DEFAULT 1,
      source_table TEXT NOT NULL DEFAULT 'observations',
      series_filter_json TEXT,
      date_column TEXT NOT NULL DEFAULT 'date',
      value_column TEXT NOT NULL DEFAULT 'value',
      condition TEXT NOT NULL DEFAULT 'value > 0',
      fire_mode TEXT NOT NULL DEFAULT 'cooldown',
      cooldown_seconds INTEGER NOT NULL DEFAULT 60,
      channels_json TEXT NOT NULL DEFAULT '["webhook"]',
      message_template TEXT NOT NULL DEFAULT '',
      last_state BOOLEAN, last_fired_at TEXT, last_value TEXT,
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS dashboards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      intro TEXT,
      source_tables TEXT,
      entity_coverage TEXT,
      time_range TEXT,
      refresh_cadence TEXT,
      chart_config TEXT,
      file_path TEXT NOT NULL DEFAULT '',
      file_url TEXT NOT NULL DEFAULT '',
      created_at TEXT,
      updated_at TEXT
    );
  `);
}

function seedIfEmpty(db) {
  const n = db.prepare("SELECT COUNT(*) AS n FROM observations").get().n;
  if (n > 0) return;
  const insert = db.prepare("INSERT OR IGNORE INTO observations (source, function_name, indicator, date, value) VALUES (?, ?, ?, ?, ?)");
  for (const [source, fn, indicator, base] of [
    ["massive", "economy_treasury_yields", "sma30_yield_10_year", 4.2],
    ["massive", "economy_inflation", "pct_change_cpi", 3.1],
    ["cnstats", "cnstats_cpi", "今值", 0.6],
  ]) {
    for (let i = 0; i < 8; i++) {
      insert.run(source, fn, indicator, `2026-12-${String(i + 1).padStart(2, "0")}`, String((base + i * 0.05).toFixed(3)));
    }
  }
  db.prepare("INSERT OR IGNORE INTO alert_rules (name, enabled, source_table, condition, message_template, created_at, updated_at) VALUES (?, 1, 'observations', 'value > 5', 'seed alert', datetime('now'), datetime('now'))").run("seed-alert");
  db.prepare("INSERT OR IGNORE INTO dashboards (slug, name, intro, file_path, file_url, created_at, updated_at) VALUES (?, ?, ?, '', '', datetime('now'), datetime('now'))").run("seed-dashboard", "Seed Dashboard", "seed");
}

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(data) });
  res.end(data);
}

function readJson(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("invalid json"));
      }
    });
    req.on("error", reject);
  });
}

function createServer(db) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const pathname = url.pathname.replace(/\/+$/, "") || "/";
      const method = req.method.toUpperCase();

      if (method === "GET" && pathname === "/health") return send(res, 200, { ok: true, service: "research-upstream" });

      if (method === "GET" && pathname === "/api/research/series") {
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 50)));
        const rows = db
          .prepare(
            "SELECT source, function_name, indicator, COUNT(*) AS points, MIN(date) AS start_date, MAX(date) AS end_date FROM observations GROUP BY source, function_name, indicator ORDER BY points DESC, indicator LIMIT ?",
          )
          .all(limit);
        return send(res, 200, { series: rows.map((r) => ({ id: encId(r), ...r })), total: rows.length });
      }

      const seriesMatch = pathname.match(/^\/api\/research\/series\/([^/]+)$/);
      if (method === "GET" && seriesMatch) {
        const parts = decId(decodeURIComponent(seriesMatch[1]));
        if (!parts) return send(res, 400, { error: "bad series id" });
        const rows = db
          .prepare("SELECT date, value FROM observations WHERE source=? AND function_name=? AND indicator=? ORDER BY date DESC LIMIT 60")
          .all(parts.source, parts.function_name, parts.indicator)
          .reverse();
        if (rows.length === 0) return send(res, 404, { error: "series not found" });
        return send(res, 200, { id: seriesMatch[1], ...parts, points: rows.map((r) => ({ date: r.date, value: r.value })) });
      }

      if (method === "POST" && pathname === "/api/research/query") {
        const body = await readJson(req);
        const ids = Array.isArray(body.series_id) ? body.series_id : body.series_id ? [body.series_id] : [];
        if (ids.length === 0) return send(res, 400, { error: "series_id required" });
        const limit = Math.max(1, Math.min(5000, Number(body.limit || 500)));
        const out = [];
        for (const id of ids) {
          const parts = decId(id);
          if (!parts) return send(res, 400, { error: "bad series id" });
          const where = ["source=?", "function_name=?", "indicator=?"];
          const params = [parts.source, parts.function_name, parts.indicator];
          if (body.start) { where.push("date>=?"); params.push(String(body.start)); }
          if (body.end) { where.push("date<=?"); params.push(String(body.end)); }
          const rows = db
            .prepare(`SELECT date, value FROM observations WHERE ${where.join(" AND ")} ORDER BY date ASC LIMIT ?`)
            .all(...params, limit);
          out.push({ id, ...parts, count: rows.length, points: rows.map((r) => ({ date: r.date, value: r.value })) });
        }
        return send(res, 200, { results: out });
      }

      if (method === "GET" && pathname === "/api/research/alerts") {
        const rows = db.prepare("SELECT id, name, enabled, source_table, condition, fire_mode, cooldown_seconds, message_template, created_at, updated_at FROM alert_rules ORDER BY id").all();
        return send(res, 200, { alerts: rows, total: rows.length });
      }

      if (method === "POST" && pathname === "/api/research/alerts") {
        const body = await readJson(req);
        if (!body.name || typeof body.name !== "string") return send(res, 400, { error: "name required" });
        try {
          const info = db
            .prepare(
              "INSERT INTO alert_rules (name, enabled, source_table, series_filter_json, date_column, value_column, condition, fire_mode, cooldown_seconds, channels_json, message_template, created_at, updated_at) VALUES (?, 1, ?, ?, 'date', 'value', ?, 'cooldown', ?, ?, ?, datetime('now'), datetime('now'))",
            )
            .run(
              body.name,
              String(body.source_table || "observations"),
              body.series_filter ? JSON.stringify(body.series_filter) : null,
              String(body.condition || "value > 0"),
              Number(body.cooldown_seconds || 60),
              JSON.stringify(body.channels || ["webhook"]),
              String(body.message_template || body.name),
            );
          return send(res, 201, { id: Number(info.lastInsertRowid), name: body.name, enabled: true });
        } catch (e) {
          if (String(e.message || "").includes("UNIQUE")) return send(res, 409, { error: "alert name exists" });
          throw e;
        }
      }

      const alertMatch = pathname.match(/^\/api\/research\/alerts\/([^/]+)$/);
      if (method === "DELETE" && alertMatch) {
        const id = Number(alertMatch[1]);
        if (!Number.isInteger(id)) return send(res, 400, { error: "bad alert id" });
        const info = db.prepare("DELETE FROM alert_rules WHERE id=?").run(id);
        if (info.changes === 0) return send(res, 404, { error: "alert not found" });
        return send(res, 200, { deleted: true, id });
      }

      if (method === "GET" && pathname === "/api/research/dashboards") {
        const rows = db.prepare("SELECT id, slug, name, intro, refresh_cadence, created_at, updated_at FROM dashboards ORDER BY id").all();
        return send(res, 200, { dashboards: rows, total: rows.length });
      }

      if (method === "POST" && pathname === "/api/research/dashboards") {
        const body = await readJson(req);
        if (!body.slug || !body.name) return send(res, 400, { error: "slug and name required" });
        try {
          const info = db
            .prepare(
              "INSERT INTO dashboards (slug, name, intro, source_tables, time_range, refresh_cadence, chart_config, file_path, file_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '', '', datetime('now'), datetime('now'))",
            )
            .run(
              String(body.slug),
              String(body.name),
              body.intro ? String(body.intro) : null,
              body.source_tables ? JSON.stringify(body.source_tables) : null,
              body.time_range ? JSON.stringify(body.time_range) : null,
              body.refresh_cadence ? String(body.refresh_cadence) : null,
              body.chart_config ? JSON.stringify(body.chart_config) : null,
            );
          return send(res, 201, { id: Number(info.lastInsertRowid), slug: body.slug, name: body.name });
        } catch (e) {
          if (String(e.message || "").includes("UNIQUE")) return send(res, 409, { error: "dashboard slug exists" });
          throw e;
        }
      }

      const dashMatch = pathname.match(/^\/api\/research\/dashboards\/([^/]+)$/);
      if (dashMatch && (method === "GET" || method === "PUT")) {
        const key = decodeURIComponent(dashMatch[1]);
        const row = db.prepare("SELECT * FROM dashboards WHERE slug=? OR id=?").get(key, Number.isFinite(Number(key)) ? Number(key) : -1);
        if (!row) return send(res, 404, { error: "dashboard not found" });
        if (method === "GET") return send(res, 200, { dashboard: row });
        const body = await readJson(req);
        const next = {
          name: body.name !== undefined ? String(body.name) : row.name,
          intro: body.intro !== undefined ? String(body.intro) : row.intro,
          refresh_cadence: body.refresh_cadence !== undefined ? String(body.refresh_cadence) : row.refresh_cadence,
          time_range: body.time_range !== undefined ? JSON.stringify(body.time_range) : row.time_range,
          chart_config: body.chart_config !== undefined ? JSON.stringify(body.chart_config) : row.chart_config,
        };
        db.prepare("UPDATE dashboards SET name=?, intro=?, refresh_cadence=?, time_range=?, chart_config=?, updated_at=datetime('now') WHERE id=?").run(
          next.name, next.intro, next.refresh_cadence, next.time_range, next.chart_config, row.id,
        );
        return send(res, 200, { id: row.id, slug: row.slug, ...next });
      }

      return send(res, 404, { error: "not found" });
    } catch (err) {
      const msg = String(err?.message || err);
      return send(res, msg === "invalid json" ? 400 : 500, { error: msg });
    }
  });
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("usage: node scripts/rbac-research-upstream.mjs --db <sqlite-path> [--port 8247] [--host 127.0.0.1]");
    return;
  }
  if (!args.db) {
    console.error("缺少 --db（DAAS SQLite 副本路径）");
    process.exit(2);
  }
  const dbPath = path.resolve(args.db);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureSchema(db);
  seedIfEmpty(db);
  const server = createServer(db);
  server.listen(args.port, args.host, () => {
    console.log(`RESEARCH_UPSTREAM_READY http://${args.host}:${args.port} db=${dbPath}`);
  });
  const stop = () => {
    server.close(() => {
      try { db.close(); } catch {}
      process.exit(0);
    });
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) main();

export { createServer, ensureSchema, seedIfEmpty };