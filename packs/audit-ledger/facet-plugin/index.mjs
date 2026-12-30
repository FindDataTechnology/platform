// ── audit-ledger 插件入口（openspec: audit-ledger-plugin）──────────────────────
//
// 这是 ADR-0007 的第一个**真**插件：装上去就多一面 `/audit/*`，卸掉这一面就没了，
// 核心一行不改。它回答的问题是「谁在什么时候把哪个插件装上/停用/卸掉了」——也就是
// 宿主自己的审计事件史，但落在**插件自己的** state dir 里，不进核心树、不进核心库。
//
// 三条形状上的选择，写在这里因为读代码时看不出来：
//
//   1. **台账是 JSONL，不是数据库。** 一行一条事件、append-only：8GB 本机与 CI 都
//      不用装 better-sqlite3 就能跑；坏了也只坏一行（读的时候跳过，不当它是空表）。
//   2. **state dir 由宿主注入**（`activate(ctx)` 的 `ctx.stateDir`），插件自己拼不出
//      来也不该拼——「用户存储自管」的落点就是这里。
//   3. **自己的安装事件靠历史快照补，不靠订阅。** install 先落 `add` 事件，激活是
//      之后的事（import 是异步的）：只订阅会永远错过「我被装上了」这一条。所以
//      activate 时把 `ctx.events` 快照按行去重补一遍，订阅只管此后的事件。
//
// 单进程单写者（宿主一个进程一个插件实例），所以 append 是串行的；多进程并发写留
// follow-up（design Risks）。

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const LEDGER_BASENAME = "events.jsonl";

/** 宿主事件（time/…）→ 台账行（at/…）。字段就是 spec 要的那五个，多一个都不加。 */
export function toLedgerRow(event) {
  return {
    at: event?.time ?? null,
    action: event?.action ?? null,
    pluginId: event?.pluginId ?? null,
    declarationHash: event?.declarationHash ?? null,
    operator: event?.operator ?? null,
  };
}

/** 去重键：宿主的 time 是 ISO 毫秒，同一毫秒同动作同插件同声明 = 同一条。 */
export function rowKey(row) {
  return `${row?.at}|${row?.action}|${row?.pluginId}|${row?.declarationHash ?? ""}`;
}

/** 读台账。文件不存在 = 还没有事件（不是错误）；解析不了的行跳过，不假装整表空。 */
export function readLedger(stateDir) {
  if (typeof stateDir !== "string" || !stateDir) return [];
  let text = "";
  try {
    text = readFileSync(path.join(stateDir, LEDGER_BASENAME), "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      /* 半行（崩在写中间）不毁掉整份台账 */
    }
  }
  return rows;
}

/** 只追加没见过的行。返回真正写进去的条数（0 = 没有新事件，文件不动）。 */
export function appendRows(stateDir, rows) {
  if (typeof stateDir !== "string" || !stateDir || rows.length === 0) return 0;
  const seen = new Set(readLedger(stateDir).map(rowKey));
  const fresh = [];
  for (const row of rows) {
    const key = rowKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(row);
  }
  if (fresh.length === 0) return 0;
  mkdirSync(stateDir, { recursive: true });
  appendFileSync(path.join(stateDir, LEDGER_BASENAME), `${fresh.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8");
  return fresh.length;
}

function respond(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

// 当前激活拿到的 state dir。进程内只有一个宿主在跑（多进程是 follow-up），所以模块级
// 变量就是「这一个实例的台账目录」。
let ledgerDir = null;

export const plugin = {
  // 这里是**插件 id**（路由命名空间 /audit/，宿主装载时以声明里的 id 为准）；包名
  // audit-ledger 是 pack id。两者不同是刻意的：`facet plugin add audit-ledger`（包）
  // 与 `facet plugin remove audit`（插件）各用各的名字，见 README。
  id: "audit",

  // 路由只在自己的 `/audit/` 命名空间里——宿主会逐条核对「挂上去的面 ⊆ 声明」。
  routes: [
    {
      method: "GET",
      path: "/audit/events",
      handler: (_req, res) => {
        try {
          respond(res, 200, readLedger(ledgerDir));
        } catch (err) {
          respond(res, 500, { error: `audit ledger unreadable: ${err?.message ?? err}` });
        }
      },
    },
    {
      method: "GET",
      path: "/audit/ping",
      handler: (_req, res) => respond(res, 200, { ok: true, plugin: "audit-ledger" }),
    },
  ],

  /**
   * 宿主在装载/启用时调用。ctx 只有三样：`{ pluginId, stateDir, events, onAuditEvent }`。
   * 抛错 = 激活失败（宿主记 error、摘面，不影响核心健康）。
   */
  activate(ctx = {}) {
    const { stateDir, events = [], onAuditEvent } = ctx;
    if (typeof stateDir !== "string" || !stateDir) throw new Error("audit-ledger needs a stateDir (host injects it)");
    mkdirSync(stateDir, { recursive: true });
    ledgerDir = stateDir;
    // 先把历史补上（含本插件自己的 add），再接此后的事件。
    appendRows(stateDir, (Array.isArray(events) ? events : []).map(toLedgerRow));
    if (typeof onAuditEvent === "function") {
      onAuditEvent((event) => appendRows(stateDir, [toLedgerRow(event)]));
    }
  },
};
