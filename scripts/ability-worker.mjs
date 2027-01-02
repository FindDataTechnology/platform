#!/usr/bin/env node
// ── 云端能力的执行体（ability-worker-channel/1 的产品侧实现）────────────────────
//
// 这个 worker 是"万星云端托管"里真正干活的进程：拉起它的不是终端用户，而是平台的
// 唤醒执行器——被调用时 `kubectl exec` / 子进程起一个，处理完请求，空闲到点即回收。
// 它证明三件事同时成立，缺一件"云比本地划算"就是空话：
//   1. 不调用就不存在（没有常驻进程表）；
//   2. 被调用时真能完成有分量的活（CPU 重活 / 大库查询），本机只拿结果；
//   3. 失败有可区分的码（工具不存在 / 参数非法 / 数据集不可用 / 故意失败 / 超时），
//      调用方不用猜。
//
// 协议（一行一个 JSON，与 lib/ability-worker-runner.js 同一份契约）：
//   请求 {"schema":"ability-worker-request/1","id":"r1","tool":"echo","args":{...}}
//   响应 {"schema":"ability-worker-response/1","id":"r1","ok":true,"result":{...}}
//        {"schema":"ability-worker-response/1","id":"r1","ok":false,"code":"...","message":"..."}
//
// 工具（都只在被调用时执行）：
//   echo      {text}                                  回显，用来确认链路
//   describe  {}                                      pid / uptime / 工具表 / 数据集表 / 内存
//   count     {n}                                     0..5000000 的计数重活（证明"活跑在云端"）
//   dataset.list       {}                             可查询的数据集与视图
//   dataset.query      {dataset, view, params?, limit?}  只读查询，行数封顶，SQL 由服务端声明
//   fail      {message}                               故意失败（验证 ability_tool_error 可区分）
//   sleep     {ms}                                    故意超时（验证 ability_invoke_timeout 可区分）
//
// 为什么 dataset.query 不接受调用方传 SQL：云端库是"给结果"的服务面，不是 SQL 透传口。
// 视图 SQL 写在 datasets.json（服务端资产）里，调用方只能选 view 名 + 传声明过的参数。
// 这样"客户本地不存几十 G 的库"这件事才安全：他能查，但拿不走、也改不了。
//
// 数据集配置（按优先级）：
//   · ABILITY_DATASETS_FILE 指向的 JSON（客户自定义，挂 /data/ability-data）
//   · 否则内置 facet-registry：读 FACET_DATA_ROOT/packs.db（能力目录与版本历史），只读打开

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { bindViewParams, describeDatasets, hostProfileOf, resolveDatasetQuery } from "../lib/ability-dataset-catalog.js";

const START = Date.now();
const SCHEMA_REQUEST = "ability-worker-request/1";
const SCHEMA_RESPONSE = "ability-worker-response/1";

const DATA_ROOT = process.env.FACET_DATA_ROOT || "/data/facet";
const DATASETS_FILE = process.env.ABILITY_DATASETS_FILE || "";

/** 内置数据集：能力目录自己就是一个"本地不该存一份"的库。 */
function builtinDatasets() {
  const packsDb = path.join(DATA_ROOT, "packs.db");
  return {
    "facet-registry": {
      kind: "sqlite",
      file: packsDb,
      title: "能力目录与版本历史（只读）",
      hostProfile: "any",
      views: {
        // 视图必须对着**真实**的 packs.db 结构写。第一版是按"能力目录"的想象写的
        // （abilities / ability_versions），上线后在真库里直接 `no such table: abilities`——
        // 单测用的合成库和真库同构才算数，见 test/ability-worker.test.mjs 的 fixture。
        packs: {
          sql: "SELECT id, category, visibility, unlisted, featured, created_at FROM packs ORDER BY created_at DESC LIMIT ?",
          params: ["limit"],
          columns: ["id", "category", "visibility", "unlisted", "featured", "created_at"],
        },
        versions: {
          // 位置参数，不用命名参数：node:sqlite 不接受"命名 + 匿名"混用，
          // 而 limit 一定是匿名的（它由 clampLimit 算出来，不是调用方给的原文）。
          sql: "SELECT pack_id, version, name, published_at, author_email FROM pack_versions WHERE (? IS NULL OR pack_id = ?) ORDER BY published_at DESC LIMIT ?",
          params: ["pack_id", "pack_id", "limit"],
          columns: ["pack_id", "version", "name", "published_at", "author_email"],
        },
        latest: {
          sql: "SELECT pack_id, MAX(version) AS latest_version, COUNT(*) AS version_count FROM pack_versions GROUP BY pack_id ORDER BY latest_version DESC LIMIT ?",
          params: ["limit"],
          columns: ["pack_id", "latest_version", "version_count"],
        },
      },
    },
    // 云端才有的重件：永忆页面库（本机 PG 里 pages 589MB + page_vectors 631MB，客户不该存一份）。
    // 只走 `ability_ro` 这组只读视图：连 memory.* 的权限都不给，SQL 泄漏也读不到原表。
    // DSN 从环境变量取名（ABILITY_PG_RO_URI），声明文件本身不含任何口令。
    "fd-memory": {
      kind: "postgres",
      dsnEnv: "ABILITY_PG_RO_URI",
      title: "永忆页面库（云端只读服务面）",
      hostProfile: "cloud",
      auth: "cloud-ability",
      statementTimeoutMs: 4000,
      views: {
        page_index: {
          sql: "SELECT revision, path, project, type, title, updated_at, tier, body_bytes FROM ability_ro.page_index WHERE ($1::text IS NULL OR project = $1) ORDER BY updated_at DESC LIMIT $2",
          params: ["project", "limit"],
          columns: ["revision", "path", "project", "type", "title", "updated_at", "tier", "body_bytes"],
        },
        page_counts: {
          sql: "SELECT project, type, pages, body_bytes, last_updated FROM ability_ro.page_counts ORDER BY pages DESC LIMIT $1",
          params: ["limit"],
          columns: ["project", "type", "pages", "body_bytes", "last_updated"],
        },
        db_stats: {
          sql: "SELECT relname, total_bytes FROM ability_ro.db_stats ORDER BY total_bytes DESC LIMIT $1",
          params: ["limit"],
          columns: ["relname", "total_bytes"],
        },
        // 数据面自己的账：这份快照是什么时候刷的、源库里到底有多少页多少字节。
        // 没有这一条，"云端库很大"就只是话术；有了它，调用方自己能核对。
        meta: {
          sql: "SELECT refreshed_at, source_pages, source_bytes, source_updated_at FROM ability_ro.meta LIMIT $1",
          params: ["limit"],
          columns: ["refreshed_at", "source_pages", "source_bytes", "source_updated_at"],
        },
      },
    },
  };
}

function loadDatasets() {
  if (DATASETS_FILE) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DATASETS_FILE, "utf8"));
      const datasets = parsed?.datasets && typeof parsed.datasets === "object" ? parsed.datasets : null;
      if (!datasets) throw new Error("datasets 字段缺失");
      return { datasets, source: DATASETS_FILE };
    } catch (err) {
      // 配置坏了不能默默退回内置集：调用方会以为查的是自己的库。
      return { datasets: {}, source: DATASETS_FILE, error: `数据集配置读不了：${err?.message || err}` };
    }
  }
  return { datasets: builtinDatasets(), source: "builtin:facet-registry" };
}

const MAX_ROWS = 2000;
const DEFAULT_ROWS = 100;

function clampLimit(value) {
  const n = Number(value ?? DEFAULT_ROWS);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_ROWS;
  return Math.min(Math.floor(n), MAX_ROWS);
}

const openDbs = new Map();
/** 用运行时自带的 node:sqlite（node>=22），不给镜像再加一个原生依赖。 */
let sqliteModule = null;
async function getSqlite() {
  if (sqliteModule) return sqliteModule;
  try {
    sqliteModule = await import("node:sqlite");
  } catch (err) {
    const e = new Error(`运行时没有 node:sqlite：${err?.message || err}`);
    e.code = "dataset_unavailable";
    throw e;
  }
  return sqliteModule;
}

async function openDataset(dataset) {
  if (openDbs.has(dataset.file)) return openDbs.get(dataset.file);
  const { DatabaseSync } = await getSqlite();
  // 只读打开：云端库对外只出结果，任何写都是设计外的（也不给 SQL 透传的口子）。
  const db = new DatabaseSync(dataset.file, { readOnly: true });
  openDbs.set(dataset.file, db);
  return db;
}

async function datasetQuery(args) {
  const { datasets, source, error } = loadDatasets();
  if (error) {
    const err = new Error(error);
    err.code = "dataset_unavailable";
    throw err;
  }
  const hostProfile = hostProfileOf();
  const resolved = resolveDatasetQuery({ datasets, hostProfile, datasetId: args?.dataset, viewName: args?.view });
  if (!resolved.ok) {
    const err = new Error(resolved.message);
    err.code = resolved.code;
    throw err;
  }
  const { dataset, view } = resolved;
  const limit = clampLimit(args?.limit);
  const given = args?.params && typeof args.params === "object" ? args.params : {};
  const bindings = bindViewParams(view, { limit, params: given });
  const started = Date.now();
  const rows = dataset.kind === "postgres" ? await pgQueryRows(dataset, view, bindings) : await sqliteQueryRows(dataset, view, bindings);
  return {
    dataset: dataset.id,
    view: view.name,
    columns: view.columns.length > 0 ? view.columns : rows[0] ? Object.keys(rows[0]) : [],
    rowCount: rows.length,
    limit,
    truncated: rows.length >= limit,
    elapsedMs: Date.now() - started,
    hostProfile,
    rows: rows.map((r) => ({ ...r })),
    source,
  };
}

async function sqliteQueryRows(dataset, view, bindings) {
  if (!dataset.file) {
    const err = new Error(`数据集 ${dataset.id} 没有声明 file`);
    err.code = "dataset_declaration_invalid";
    throw err;
  }
  if (!fs.existsSync(dataset.file)) {
    const err = new Error(`数据集文件不存在：${dataset.file}`);
    err.code = "dataset_unavailable";
    throw err;
  }
  const db = await openDataset(dataset);
  return db.prepare(view.sql).all(...bindings);
}

const MAX_STATEMENT_TIMEOUT_MS = 15_000;
function statementTimeoutOf(declared) {
  const n = Number(declared ?? 4000);
  if (!Number.isFinite(n) || n <= 0) return 4000;
  return Math.min(Math.floor(n), MAX_STATEMENT_TIMEOUT_MS);
}

/** 大库查询：连接串从声明里的 dsnEnv 取（口令不落在声明文件里）。 */
async function pgQueryRows(dataset, view, bindings) {
  const dsn = String(process.env[dataset.dsnEnv] ?? "").trim();
  if (!dsn) {
    const err = new Error(`云端数据面没配置 ${dataset.dsnEnv}，数据集 ${dataset.id} 不可用`);
    err.code = "dataset_unavailable";
    throw err;
  }
  let Client = null;
  try {
    const mod = await import("pg");
    const pg = mod.default ?? mod;
    Client = pg.Client ?? pg.default?.Client;
    if (!Client) throw new Error("pg 模块里没有 Client");
    // bigint 默认回来是字符串（"3077540"），对 agent 是噪音；安全范围内转成数字。
    // 只影响 int8 列，text 列即使是数字串也不会被改。
    pg.types?.setTypeParser?.(20, (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : v));
  } catch (err) {
    const e = new Error(`运行时没有 pg：${err?.message || err}`);
    e.code = "dataset_unavailable";
    throw e;
  }
  const client = new Client({ connectionString: dsn, application_name: "facet-ability-worker" });
  try {
    await client.connect();
    // 双保险：即便 DSN 权限给大了、声明写错了，这条会话也只能读，且到点必退。
    await client.query("SET default_transaction_read_only = on");
    await client.query(`SET statement_timeout = ${statementTimeoutOf(dataset.statementTimeoutMs)}`);
    const result = await client.query(view.sql, bindings);
    return result.rows ?? [];
  } catch (err) {
    const e = new Error(String(err?.message || err));
    // 57014 = statement_timeout；42501 = 权限不足。两者对调用方含义完全不同。
    if (err?.code === "57014") e.code = "dataset_query_timeout";
    else if (err?.code === "42501") e.code = "dataset_unauthorized";
    else e.code = "dataset_unavailable";
    throw e;
  } finally {
    try { await client.end(); } catch { /* 连接已经断了 */ }
  }
}

const TOOLS = {
  echo: (args) => ({ text: String(args?.text ?? "") }),
  describe: () => {
    const { datasets, source } = loadDatasets();
    return {
      workerPid: process.pid,
      uptimeMs: Date.now() - START,
      node: process.version,
      platform: `${process.platform}/${process.arch}`,
      rssMb: Math.round(process.memoryUsage().rss / 1048576),
      host: os.hostname(),
      dataRoot: DATA_ROOT,
      tools: Object.keys(TOOLS),
      hostProfile: hostProfileOf(),
      datasets: describeDatasets(datasets, { hostProfile: hostProfileOf() }).entries.map((e) => ({
        id: e.id,
        title: e.title,
        kind: e.kind,
        status: e.status,
        views: e.views.map((v) => v.name),
      })),
      datasetsSource: source,
    };
  },
  count: (args) => {
    const n = Number(args?.n ?? 0);
    if (!Number.isFinite(n) || n < 0 || n > 5_000_000) {
      const err = new Error("n 必须是 0..5000000 的数字");
      err.code = "ability_tool_invalid_args";
      throw err;
    }
    let counted = 0;
    for (let i = 0; i < n; i += 1) counted += 1;
    return { counted, elapsedMs: Date.now() - START };
  },
  "dataset.list": () => {
    const { datasets, source, error } = loadDatasets();
    const hostProfile = hostProfileOf();
    if (error) return { error, source, hostProfile, datasets: [] };
    // 目录面：blocked 的条目也照样列出来（带 reason），这样本机 agent 看到的是同一套目录，
    // 只是知道"这个要去云端调"，而不是以为世上没有这个数据集。
    const described = describeDatasets(datasets, { hostProfile });
    // 字段名沿用 datasets（调用方/CI 已经在用），多了 status / reason / invalid。
    return { source, hostProfile, datasets: described.entries, invalid: described.invalid };
  },
  "dataset.query": (args) => datasetQuery(args),
  fail: (args) => {
    const err = new Error(String(args?.message ?? "故意失败"));
    err.code = "ability_tool_error";
    throw err;
  },
  sleep: (args) => {
    const ms = Number(args?.ms ?? 0);
    const end = Date.now() + (Number.isFinite(ms) ? ms : 0);
    while (Date.now() < end) {
      // 故意阻塞：用来验证 executor 的超时会真处理（而不是把调用方挂死）
    }
    return { sleptMs: ms };
  },
};

function write(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function handle(req) {
  const name = String(req?.tool ?? "").trim();
  if (!Object.prototype.hasOwnProperty.call(TOOLS, name)) {
    const err = new Error(`未知工具：${name || "(空)"}；可用：${Object.keys(TOOLS).join(", ")}`);
    err.code = "ability_tool_not_found";
    throw err;
  }
  return TOOLS[name](req?.args ?? {});
}

// 只有被当成脚本直接执行时才去读 stdin：被 import（单测复用 clampLimit / builtinDatasets）
// 时挂一个永不结束的 stdin 监听，会让宿主进程的事件循环永远不退出。
if (isScriptEntry("ability-worker.mjs", import.meta.url)) {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let idx = buffer.indexOf("\n");
    while (idx >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      idx = buffer.indexOf("\n");
      if (!line) continue;
      let req = null;
      try {
        req = JSON.parse(line);
      } catch {
        continue;
      }
      if (req?.schema !== SCHEMA_REQUEST) continue;
      // 逐行按到达顺序处理（dataset.query 里有 await），响应按 id 原样带回。
      Promise.resolve()
        .then(() => handle(req))
        .then((result) => write({ schema: SCHEMA_RESPONSE, id: req.id, ok: true, result }))
        .catch((err) => write({ schema: SCHEMA_RESPONSE, id: req.id, ok: false, code: err?.code || "ability_tool_error", message: String(err?.message || err) }));
    }
  });
}

export { TOOLS, clampLimit, builtinDatasets };
