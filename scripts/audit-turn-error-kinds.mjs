#!/usr/bin/env node
// classify-turn-errors-by-code-not-text 4.1 — 24h 语料 before/after 计数对照。
//
//   旧（改前口径，a81aa5aed^:server/fleet-events.js:91）：分类器只吃文本、不看
//   结构化 code；business_refused 正则为 `/\brefused\b|rejected by policy|业务拒绝|拒绝执行/i`。
//   新（在仓实测 classifyErrorKind）：码优先（ERROR_CODE_KIND 先查），无码才落文本；
//   business_refused 正则收窄为 `/refused by policy|rejected by policy|业务拒绝|拒绝执行/i`。
//
// 文本规则表镜像自 server/fleet-events.js:61-98（快照，供离线对照；改表需同步本文件）。
// 语料：test/fixtures/turn-error-corpus-24h.jsonl（真实错误文本 + 来源行号）。
//
// 运行：node --test scripts/audit-turn-error-kinds.mjs  （脚本本身 exit 0）

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyErrorKind } from "../server/fleet-events.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const corpusPath = path.join(here, "../test/fixtures/turn-error-corpus-24h.jsonl");

// 旧 business 正则（改前 baseline，commit a81aa5aed^:server/fleet-events.js:91）。
const OLD_BUSINESS_RE = /\brefused\b|rejected by policy|业务拒绝|拒绝执行/i;

// 其余文本规则镜像 fleet-events.js:61-98；business_refused 行在旧分类器里换用 OLD_BUSINESS_RE。
const TEXT_PATTERNS = [
  ["cell_restart", /cell restarted during execution|重启打断|执行中重启|agent runtime was restarting when this slot was claimed/i],
  ["runtime_not_ready", /not ready|still starting|stayed busy|could not switch the agent|runtime.*(busy|idle)|未就绪/i],
  ["context_budget", /context overflow|context_length_exceeded|maximum context|上下文(溢出|装不下)|窗口(已)?(塞满|打满)/i],
  ["timeout", /timeout|timed? ?out|stopped early|超时/i],
  ["tool_permission", /permission|denied|forbidden|not authorized|unauthorized|工具|权限/i],
  ["budget", /budget_exhausted|over (the )?(daily|monthly) budget|额度(已)?(用尽|打满|耗尽)|预算(已)?(用尽|超限)/i],
  ["model_upstream", /no runnable model|model switch|invalid model|ECONNREFUSED|ECONNRESET|\b\d{3}\s*status code|429|quota|rate.?limit|provider|upstream|api.?key|api_error|service temporarily unavailable|5\d{2}\s*:|积分余额不足|insufficient balance|SUBSCRIPTION_NOT_FOUND|(?:quota|余额|balance|subscription)[^\n]{0,80}\b4\d{2}\b|\b4\d{2}\b[^\n]{0,80}(?:quota|余额|balance|subscription)|上游|模型/i],
  ["business_refused", /refused by policy|rejected by policy|业务拒绝|拒绝执行/i],
];

/** 旧分类器：忽略 code，纯文本 + 旧 business 正则。 */
function classifyOld(text, _code) {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  for (const [kind, re] of TEXT_PATTERNS) {
    if (kind === "business_refused") {
      if (OLD_BUSINESS_RE.test(s)) return kind;
      continue;
    }
    if (re.test(s)) return kind;
  }
  return "other";
}

const rows = readFileSync(corpusPath, "utf8")
  .split("\n")
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => JSON.parse(l));

const tally = (items) => {
  const dist = {};
  for (const k of items) dist[k] = (dist[k] ?? 0) + 1;
  return dist;
};

const oldKinds = rows.map((r) => classifyOld(r.text, r.code));
const newKinds = rows.map((r) => classifyErrorKind(r.text, { code: r.code }));

const oldDist = tally(oldKinds);
const newDist = tally(newKinds);
const oldRefused = oldDist.business_refused ?? 0;
const newRefused = newDist.business_refused ?? 0;

const kinds = [...new Set([...Object.keys(oldDist), ...Object.keys(newDist)])].sort();
const distLine = (dist) => kinds.map((k) => `${k}=${dist[k] ?? 0}`).join("  ");

console.log("=== turn error kind audit (corpus: " + rows.length + " rows) ===");
console.log(`corpus file: ${path.relative(here, corpusPath)}`);
console.log("");
console.log("classifier            total  business_refused  distribution");
console.log(`old  (text-only)      ${rows.length}      ${oldRefused}                 ${distLine(oldDist)}`);
console.log(`new  (code-first)     ${rows.length}      ${newRefused}                 ${distLine(newDist)}`);
console.log("");
console.log(`business_refused: before=${oldRefused}  after=${newRefused}  delta=${newRefused - oldRefused}`);
console.log("");

const changed = rows
  .map((r, i) => ({ r, oldKind: oldKinds[i], newKind: newKinds[i] }))
  .filter(({ oldKind, newKind }) => oldKind !== newKind);

console.log(`changed rows: ${changed.length}`);
for (const { r, oldKind, newKind } of changed) {
  const codeTag = r.code != null ? `code=${r.code}` : "no-code";
  console.log(`- [${oldKind} -> ${newKind}] (${codeTag}) ${r.source}`);
  console.log(`    text: ${r.text}`);
}

// 5.3 钉死：-32005 空回合带码必须落 model_upstream，不得落 business_refused。
const emptyTurn = rows.find((r) => r.code === -32005);
const shapedNew = classifyErrorKind(emptyTurn.text, { code: emptyTurn.code });
const shapedOld = classifyOld(emptyTurn.text, emptyTurn.code);
console.log("");
console.log(`5.3 -32005 empty turn: old=${shapedOld}  new=${shapedNew}`);
if (shapedNew === "business_refused") {
  console.error("FAIL: -32005 empty turn classified business_refused under new classifier");
  process.exit(1);
}

process.exit(0);
