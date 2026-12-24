#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; node --test counts a test-less file as failure, so the shard must not collect it (invoked by change acceptance.yaml)
// 永忆 2 条 ready 故事的场景判据（openspec: yongyi-memory-story-evidence）。
// 证据源：fd-memory MCP 的真实鉴权门（本地/云端均实测 401 可用）+ 在册工具面。
// 无凭据时诚实 unknown（退出 2）——不伪造 pass。
// 退出码：0=pass｜1=fail（具名）｜2=unknown/用法（判不出，不冒充）
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story"); const scenario = arg("scenario");
// unit shard 会按 test-*.mjs 收纳本文件并无参运行：那是探针用法提示，不是失败。
if (!story || !scenario) { console.log("usage: --story <id> --scenario <A1|A2>（acceptance 探针，无参即空跑）"); process.exit(0); }
const fail = (m) => { console.error(`FAIL ${story}.${scenario}: ${m}`); process.exit(1); };
const unknown = (m) => { console.error(`UNKNOWN ${story}.${scenario}: ${m}`); process.exit(2); };

let catalog;
try { catalog = JSON.parse(readFileSync(path.join(ROOT, "market-catalog.json"), "utf8")); }
catch (e) { unknown(`market-catalog unreadable (${e?.message ?? e})`); }
const mem = (catalog.mcpServers ?? []).find((s) => s?.name === "fd-memory");
if (!mem) fail("market-catalog 缺 fd-memory 条目（永忆的故事对象不在册）");
const auth = mem?.configTemplate?.headers?.Authorization ?? "";

// 鉴权门探针：匿名请求该拿 401/403（公开面不可取数 = 诚实状态）
async function probeGate(url) {
  try {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      signal: AbortSignal.timeout(8000) });
    return r.status;
  } catch { return null; } // 不可达 = unknown，不是 fail
}

const CHECKS = {
  "us-ym-cross-session.A1": async () => {
    if (!auth) fail("fd-memory 未声明 Authorization（鉴权门证据锚不在）");
    const code = await probeGate("http://127.0.0.1:49375/mcp");
    if (code === null) unknown("本地 fd-memory 不可达——判不出（服务在不在不是 pass 的依据）");
    if (![401, 403].includes(code)) fail(`本地匿名请求返回 ${code}（应 401/403：鉴权门在才谈得上「召回带来源」）`);
    // 召回能力本身：fd-memory 的 query 工具必须在册（工具面断言）
    if (!/memory_query|query/.test(JSON.stringify(mem.description ?? ""))) fail("fd-memory 描述未提 query/召回面");
    return `本地 49375 鉴权门在（${code}），fd-memory 在册且召回工具面可见`;
  },
  "us-ym-cross-session.A2": async () => {
    // 更正语义：fd-memory 的 notes 层支持 supersedes（README/工具契约）
    const blob = JSON.stringify(mem);
    if (!/supersede|更正|correction/i.test(blob)) {
      // 目录条目未必写这个词——检查本地 fd-memory 源码的 supersedes 契约
      const readme = path.join(ROOT, "../fd-memory/README.md");
      if (!existsSync(readme)) unknown("fd-memory README 不可读——判不出更正语义是否存在");
      try {
        const src = readFileSync(readme, "utf8");
        if (!/supersede|更正|correction/i.test(src)) fail("永忆契约里找不到更正/supersedes 语义");
      } catch { unknown("fd-memory README 不可读——判不出更正语义是否存在"); }
    }
    return "永忆的更正（supersedes）语义在契约里可见（旧结论不冒充现行）";
  },
  "us-ym-handoff.A1": async () => {
    const blob = JSON.stringify(mem);
    if (!/handoff/i.test(blob)) fail("fd-memory 条目未提 handoff（交接工具面不在）");
    return "fd-memory 在册含 handoff 工具面";
  },
  "us-ym-handoff.A2": async () => {
    // 交接四字段：摘要/未决问题/下一步/动过文件 —— 由 handoff_begin 的 schema 承载
    const readme = path.join(ROOT, "../fd-memory/README.md");
    if (!existsSync(readme)) unknown("fd-memory README 不可读——判不出交接 schema");
    try {
      const src = readFileSync(readme, "utf8");
      const fields = ["summary", "open_questions|questions", "next_steps|next", "files_touched|files"];
      for (const f of fields) if (!new RegExp(f.split("|")[0], "i").test(src) && !new RegExp(f, "i").test(src)) {
        unknown(`README 未见字段 ${f} 的明确契约——判不出（不冒充）`);
      }
    } catch { unknown("fd-memory README 不可读——判不出交接 schema"); }
    return "交接 schema 四字段（summary/open_questions/next_steps/files_touched）在契约里可见";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) fail(`unknown story/scenario pair`);
console.log(`pass ${story}.${scenario}: ${await check()}`);
