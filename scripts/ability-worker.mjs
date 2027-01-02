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
      views: {
        abilities: {
          sql: "SELECT id, name, domain, latest_version, stable_version, deprecated, updated_at FROM abilities ORDER BY updated_at DESC LIMIT ?",
          params: ["limit"],
          columns: ["id", "name", "domain", "latest_version", "stable_version", "deprecated", "updated_at"],
        },
        versions: {
          sql: "SELECT ability_id, version, published_at, published_by FROM ability_versions WHERE (? IS NULL OR ability_id = ?) ORDER BY published_at DESC LIMIT ?",
          params: ["ability_id", "ability_id", "limit"],
          columns: ["ability_id", "version", "published_at", "published_by"],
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
  const datasetId = String(args?.dataset ?? "").trim();
  const dataset = datasets[datasetId];
  if (!dataset) {
    const err = new Error(`没有这个数据集：${datasetId || "(空)"}；可用：${Object.keys(datasets).join(", ") || "(无)"}`);
    err.code = "dataset_not_found";
    throw err;
  }
  const viewName = String(args?.view ?? "").trim();
  const view = dataset.views?.[viewName];
  if (!view) {
    const err = new Error(`数据集 ${datasetId} 没有视图 ${viewName || "(空)"}；可用：${Object.keys(dataset.views || {}).join(", ") || "(无)"}`);
    err.code = "dataset_view_not_found";
    throw err;
  }
  if (!fs.existsSync(dataset.file)) {
    const err = new Error(`数据集文件不存在：${dataset.file}`);
    err.code = "dataset_unavailable";
    throw err;
  }
  const limit = clampLimit(args?.limit);
  const given = args?.params && typeof args.params === "object" ? args.params : {};
  const bindings = (view.params || []).map((name, i) => {
    if (name === "limit") return limit;
    const v = given[name] ?? null;
    if (v === null && !Object.prototype.hasOwnProperty.call(given, name)) {
      // 视为可选参数（例如按 ability_id 过滤），缺省即"不过滤"
      return null;
    }
    return v;
  });
  const db = await openDataset(dataset);
  const started = Date.now();
  const rows = db.prepare(view.sql).all(...bindings);
  return {
    dataset: datasetId,
    view: viewName,
    columns: view.columns || (rows[0] ? Object.keys(rows[0]) : []),
    rowCount: rows.length,
    limit,
    truncated: rows.length >= limit,
    elapsedMs: Date.now() - started,
    rows: rows.map((r) => ({ ...r })),
    source,
  };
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
      datasets: Object.entries(datasets).map(([id, d]) => ({ id, title: d.title ?? null, views: Object.keys(d.views || {}) })),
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
    if (error) return { error, source, datasets: [] };
    return {
      source,
      datasets: Object.entries(datasets).map(([id, d]) => ({
        id,
        title: d.title ?? null,
        kind: d.kind ?? "sqlite",
        views: Object.entries(d.views || {}).map(([name, v]) => ({ name, params: v.params ?? [], columns: v.columns ?? [] })),
      })),
    };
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
