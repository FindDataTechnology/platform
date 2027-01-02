#!/usr/bin/env node
// ── 演示：本地没有那份库，也能在云端把「数据面」用起来 ────────────────────────
//
// 跑：node scripts/ability-data-face-demo.mjs
//
// 为什么单独做这个演示：能力托管最先被问到的不是"能不能跑"，而是**凭什么在云端跑**。
// 数据面是最干净的一条证据——客户的库里可能有几十 G，本机不该存一份，也不该整库下载；
// 他要的是"问一句、拿结果"。这个演示就用真库、真 worker、真 HTTP 路由把这条链路走通，
// 并且把三件事量出来（都打印实测值，不打印期望值）：
//   1. 不调用时云端没有这个 worker 进程（不是常驻池）；
//   2. 调用时只回声明视图的若干行（payload 远小于库文件本身），行数封顶且截断可见；
//   3. 释放后进程归零；再调用是新进程（pid 变）——"按需起、用完就没"。
//
// 演示库是**合成数据**（本文件现场生成），不代表任何真实客户数据；真实接入时换的是
// datasets.json 里的 file 与视图 SQL，协议、门禁、行数纪律一个字都不变。

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { sign as edSign, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import express from "express";

import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { createAbilityWakeExecutor } from "../lib/ability-wake-executor.js";
import { createWorkerWakeRunner } from "../lib/ability-worker-runner.js";
import { deviceAttestationMessage } from "../lib/ability-device-challenge.js";

const WORKER = path.resolve(import.meta.dirname, "ability-worker.mjs");
const ABILITY = { id: "data-face", version: "0.1.0", digest: "sha256:dataface1" };
const SUBJECT = "demo@example.com";
const ROWS = 300_000;
const lines = [];
let pass = 0;
let fail = 0;

function check(label, ok, detail = "") {
  if (ok) pass += 1;
  else fail += 1;
  lines.push(`${ok ? "✓" : "✗"} ${label}${detail ? `：${detail}` : ""}`);
}

// ── 合成演示库（真 sqlite 文件，真行数）─────────────────────────────────────
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "data-face-"));
const dbFile = path.join(workDir, "orders.db");
{
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE orders (id INTEGER PRIMARY KEY, region TEXT, amount_cents INTEGER, created_day TEXT)");
  const insert = db.prepare("INSERT INTO orders (region, amount_cents, created_day) VALUES (?, ?, ?)");
  const regions = ["华南", "华东", "华北", "西南", "海外"];
  db.exec("BEGIN");
  for (let i = 0; i < ROWS; i += 1) {
    insert.run(regions[i % regions.length], (i * 37) % 500_000, `2026-12-${String((i % 28) + 1).padStart(2, "0")}`);
  }
  db.exec("COMMIT");
  db.close();
}
const dbBytes = fs.statSync(dbFile).size;

const datasetsFile = path.join(workDir, "datasets.json");
fs.writeFileSync(datasetsFile, JSON.stringify({
  datasets: {
    orders: {
      kind: "sqlite",
      file: dbFile,
      title: "订单明细（合成演示）",
      views: {
        by_region: {
          sql: "SELECT region, COUNT(*) AS orders, ROUND(SUM(amount_cents) / 100.0, 2) AS amount_yuan FROM orders WHERE (? IS NULL OR region = ?) GROUP BY region ORDER BY amount_yuan DESC LIMIT ?",
          params: ["region", "region", "limit"],
          columns: ["region", "orders", "amount_yuan"],
        },
        daily: {
          sql: "SELECT created_day, COUNT(*) AS orders FROM orders GROUP BY created_day ORDER BY created_day LIMIT ?",
          params: ["limit"],
          columns: ["created_day", "orders"],
        },
      },
    },
  },
}));

// ── 真路由 + 真 worker（与生产同一份代码）──────────────────────────────────
const store = createMemoryCloudAccessStore();
// 每个 demo 进程给自己一个唯一标记，通过 runner 的 args 传给 worker（worker 忽略多余 argv）。
// 为什么需要：数进程是**全局**的，同一台机器上别人（或 CI 里并行跑的别的用例）也可能有
// 同名 worker 进程；不带上自己的标记，"调用前 0 个"就会因为隔壁的进程而假红/假绿。
const TAG = `--demo-tag=${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const runner = createWorkerWakeRunner({
  script: WORKER,
  args: [TAG],
  spawn,
  env: { ...process.env, ABILITY_DATASETS_FILE: datasetsFile, FACET_DATA_ROOT: workDir },
  timeoutMs: 20_000,
});
const wake = createAbilityWakeExecutor({ runner, policy: { idleReleaseSeconds: 30, warmHoldSeconds: 60 } });
const app = express();
app.use(express.json());
registerAbilityCloudAccessRoutes(app, { store, resolveUser: () => ({ email: SUBJECT }), secret: "demo-secret", wake });
const server = createServer(app);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/api/abilities/cloud-access`;
const post = async (sub, body, headers = {}) => {
  const res = await fetch(`${base}${sub}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, bytes: Buffer.byteLength(text), body: JSON.parse(text) };
};

// ── 门：真 Ed25519 配对 → 授权 → 令牌 ───────────────────────────────────────
const keys = generateKeyPairSync("ed25519");
const ch = await post("/devices/challenge", { deviceId: "demo-mac" });
const challenge = { schema: "ability-device-challenge/1", ...ch.body.challenge };
const signature = edSign(null, Buffer.from(deviceAttestationMessage(challenge), "utf8"), keys.privateKey).toString("base64");
await post("/devices", {
  deviceId: "demo-mac",
  name: "demo-mac",
  nonce: ch.body.challenge.nonce,
  signature,
  publicKey: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
});
const TOOLS = ["dataset.list", "dataset.query", "count", "describe"];
store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, tools: TOOLS, expiresAt: Date.now() + 3_600_000 });
const minted = await post("/token", { deviceId: "demo-mac", ability: ABILITY, tools: TOOLS, ttlSec: 120 });
const auth = { "x-ability-token": minted.body.token };

// 数进程：在 Linux 容器里扫 /proc（瘦身后的镜像没有 procps，`ps: not found` 会让检查
// 永远读成 0，"不常驻"就被一个假绿"证明"了）；在 macOS 上开发时用 `ps`（那里没有 /proc）。
// 两条路都不可用时**报错**，不返回 0——宁可不绿，也不要自欺。
const procs = () => {
  try {
    const pids = fs.readdirSync("/proc").filter((pid) => /^\d+$/.test(pid));
    return String(pids.filter((pid) => {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(TAG);
      } catch {
        return false;
      }
    }).length);
  } catch {
    // 没有 /proc：macOS 本地开发路径
  }
  try {
    const out = execFileSync("ps", ["-ax", "-o", "command="], { encoding: "utf8" });
    return String(out.split("\n").filter((l) => l.includes(TAG) && !l.includes("ps -ax")).length);
  } catch {
    throw new Error("数不了 worker 进程：/proc 与 ps 都不可用，这个演示不该在无法观测的环境里跑");
  }
};

check("调用前云端 worker 进程数为 0（数据面也不是常驻服务）", procs() === "0", `实测 ${procs()} 个`);

const list = await post("/invoke", { sessionId: "data-sess", deviceId: "demo-mac", ability: ABILITY, tool: "dataset.list" }, auth);
const datasetIds = list.body.result?.datasets?.map((d) => d.id) ?? [];
check("dataset.list 报出可用数据集与视图", list.status === 200 && datasetIds.includes("orders"), datasetIds.join(","));

const t0 = Date.now();
const agg = await post("/invoke", {
  sessionId: "data-sess",
  deviceId: "demo-mac",
  ability: ABILITY,
  tool: "dataset.query",
  args: { dataset: "orders", view: "by_region", limit: 10 },
}, auth);
const aggMs = Date.now() - t0;
const rowCount = agg.body.result?.rowCount ?? -1;
check("按区域聚合查询真的算了 30 万行", rowCount === 5, `${rowCount} 组，${aggMs}ms`);
check(
  "本机只拿到结果，不是整库：库 " + (dbBytes / 1048576).toFixed(1) + "MB，回包 " + (agg.bytes / 1024).toFixed(1) + "KB",
  agg.bytes < dbBytes / 100,
  `${(100 * agg.bytes / dbBytes).toFixed(3)}%`,
);

const capped = await post("/invoke", { sessionId: "data-sess", deviceId: "demo-mac", ability: ABILITY, tool: "dataset.query", args: { dataset: "orders", view: "by_region", limit: 2 } }, auth);
check("行数封顶且截断可见（5 个区域只要 2 行，就明确说被截断）", capped.body.result?.limit === 2 && capped.body.result?.rowCount === 2 && capped.body.result?.truncated === true, `limit=${capped.body.result?.limit} rows=${capped.body.result?.rowCount} truncated=${capped.body.result?.truncated}`);
const huge = await post("/invoke", { sessionId: "data-sess", deviceId: "demo-mac", ability: ABILITY, tool: "dataset.query", args: { dataset: "orders", view: "daily", limit: 999_999 } }, auth);
check("上限硬顶在 2000（要 99 万行也只给 2000 的行数上限）", huge.body.result?.limit === 2000, `limit=${huge.body.result?.limit}`);

const desc = await post("/invoke", { sessionId: "data-sess", deviceId: "demo-mac", ability: ABILITY, tool: "describe" }, auth);
const firstPid = desc.body.result?.workerPid;
check("同会话复用同一 worker（pid 稳定）", desc.body.lease?.coldStart === false && typeof firstPid === "number", `pid ${firstPid}`);

const heavy = await post("/invoke", { sessionId: "data-sess", deviceId: "demo-mac", ability: ABILITY, tool: "count", args: { n: 1_000_000 } }, auth);
check("重活在云端跑完（100 万次循环，本机只拿计数）", heavy.body.result?.counted === 1_000_000, `${heavy.body.result?.counted}`);

check("执行期间云端确实只有 1 个 worker", procs() === "1", `实测 ${procs()} 个`);

const unknown = await post("/invoke", { sessionId: "data-sess", deviceId: "demo-mac", ability: ABILITY, tool: "dataset.query", args: { dataset: "nope", view: "x" } }, auth);
check("查不存在的数据集有专门错误码（不是笼统失败）", unknown.body.code === "dataset_not_found", `${unknown.status} ${unknown.body.code ?? unknown.body.error ?? ""}`);

await post("/wake/release", { sessionId: "data-sess" });
await new Promise((r) => setTimeout(r, 500));
check("释放后进程归零（不是标闲置骗自己）", procs() === "0", `实测 ${procs()} 个`);

const again = await post("/invoke", { sessionId: "data-sess-2", deviceId: "demo-mac", ability: ABILITY, tool: "describe" }, auth);
check("再调用是新进程（真的按需起）", again.body.result?.workerPid !== firstPid && again.body.lease?.coldStart === true, `pid ${again.body.result?.workerPid}（上次 ${firstPid}）`);
await post("/wake/release", { sessionId: "data-sess-2" });

await new Promise((r) => server.close(r));
runner.stopAll();
fs.rmSync(workDir, { recursive: true, force: true });

console.log(lines.join("\n"));
console.log(`\n${pass}/${pass + fail} 项成立`);
console.log(`平台 ${os.platform()} / node ${process.version}`);
process.exit(fail === 0 ? 0 : 1);
