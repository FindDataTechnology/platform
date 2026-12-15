#!/usr/bin/env node
// tide policy — 派发规则表读写面（tide-card-harness-routing 1.3）
//
// 规则表数据驱动替代四段硬编码：show 看当前规则，set 整表写入，rule-add/rm 单条增删。
// 校验与路由引擎同一判据（validatePolicy）：未知 harness、跨家族 model、when 键拼错
// 具名拒收，文件字节不变。
//
//   tide policy show [--json]
//   tide policy set --rules '<json>'          # 整表写入
//   tide policy rule-add --id <id> --when '<json>' --harness <h> [--model <m>]
//   tide policy rule-rm  --id <id>
//
// 可直接跑 `node scripts/tide-policy.mjs show`。
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validatePolicy, BUILTIN_DEFAULT_RULES, POLICY_SCHEMA } from "../lib/dispatch-policy.js";

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));

export function policyFilePath({ env = process.env } = {}) {
  if (env.TIDE_DISPATCH_POLICY) return env.TIDE_DISPATCH_POLICY;
  const root = env.FACET_HOME || homedir();
  return path.join(root, ".facet", "dispatch-policy.json");
}

function readPolicyFile(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writePolicyFile(file, doc) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  try { chmodSync(file, 0o600); } catch { /* best-effort */ }
}

/**
 * CLI 主入口。argv[0] = 子命令（show|set|rule-add|rule-rm）。
 * 返回 exit code（0 成功，1 校验失败/IO 失败）。
 */
export async function policyMain(argv = [], { root = SELF_DIR } = {}) {
  const cmd = argv[0] ?? null;
  const file = policyFilePath();

  if (cmd === null || cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(`Usage: tide policy <show|set|rule-add|rule-rm> [options]
  show              当前规则表（缺文件=内置默认）
  set --rules '<json>'   整表写入
  rule-add --id <id> --when '<json>' --harness <h> [--model <m>]
  rule-rm --id <id>  删除一条规则
  --json  机器可读输出`);
    return 0;
  }

  if (cmd === "show") {
    const doc = readPolicyFile(file);
    const json = !!argv.includes("--json");
    if (json) {
      const { rules } = validatePolicy(doc);
      console.log(JSON.stringify({ file, rules }, null, 2));
    } else {
      const { rules } = validatePolicy(doc);
      if (rules === BUILTIN_DEFAULT_RULES) {
        console.log("（内置默认规则表，无 ~/.facet/dispatch-policy.json）");
      }
      for (const r of rules) {
        const model = r.model ? ` model=${r.model}` : "";
        console.log(`  ${r.id}: when=${JSON.stringify(r.when)} → harness=${r.harness}${model}`);
      }
    }
    return 0;
  }

  if (cmd === "set") {
    const rulesIdx = argv.indexOf("--rules");
    if (rulesIdx === -1 || rulesIdx + 1 >= argv.length) {
      console.error("错误：tide policy set 需要 --rules '<json>'");
      return 1;
    }
    let rules;
    try {
      rules = JSON.parse(argv[rulesIdx + 1]);
    } catch {
      console.error("错误：--rules 不是合法 JSON");
      return 1;
    }
    if (!Array.isArray(rules)) {
      console.error("错误：--rules 必须是数组");
      return 1;
    }
    try {
      const valid = validatePolicy({ schema: POLICY_SCHEMA, rules });
      writePolicyFile(file, { schema: valid.schema, rules: valid.rules });
    } catch (e) {
      console.error(`校验失败：${e.code} — ${e.message}`);
      return 1;
    }
    console.log(`已写入 ${file}（${rules.length} 条规则）`);
    return 0;
  }

  if (cmd === "rule-add") {
    const idIdx = argv.indexOf("--id");
    const whenIdx = argv.indexOf("--when");
    const harnessIdx = argv.indexOf("--harness");
    const modelIdx = argv.indexOf("--model");
    if (idIdx === -1 || whenIdx === -1 || harnessIdx === -1) {
      console.error("错误：rule-add 需要 --id <id> --when '<json>' --harness <h> [--model <m>]");
      return 1;
    }
    const id = argv[idIdx + 1]?.trim();
    let when;
    try { when = JSON.parse(argv[whenIdx + 1]); } catch {
      console.error("错误：--when 不是合法 JSON");
      return 1;
    }
    const harness = argv[harnessIdx + 1]?.trim();
    const model = modelIdx !== -1 && argv[modelIdx + 1] ? argv[modelIdx + 1].trim() : null;
    if (!id || !harness) {
      console.error("错误：--id 和 --harness 不能为空");
      return 1;
    }
    const doc = readPolicyFile(file) ?? { schema: POLICY_SCHEMA, rules: [] };
    const existing = Array.isArray(doc.rules) ? [...doc.rules] : [];
    const newRule = { id, when, harness, ...(model ? { model } : {}) };
    try {
      validatePolicy({ ...doc, rules: [...existing, newRule] });
      existing.push(newRule);
      writePolicyFile(file, { schema: doc.schema ?? POLICY_SCHEMA, rules: existing });
    } catch (e) {
      console.error(`校验失败：${e.code} — ${e.message}`);
      return 1;
    }
    console.log(`已添加规则 ${id}`);
    return 0;
  }

  if (cmd === "rule-rm") {
    const idIdx = argv.indexOf("--id");
    if (idIdx === -1) {
      console.error("错误：rule-rm 需要 --id <id>");
      return 1;
    }
    const id = argv[idIdx + 1]?.trim();
    if (!id) {
      console.error("错误：--id 不能为空");
      return 1;
    }
    const doc = readPolicyFile(file);
    if (!doc || !Array.isArray(doc.rules)) {
      console.error(`错误：${file} 不存在或非数组规则表`);
      return 1;
    }
    const existing = doc.rules;
    const idx = existing.findIndex((r) => r.id === id);
    if (idx === -1) {
      console.error(`错误：规则 '${id}' 不存在`);
      return 1;
    }
    const next = existing.filter((_, i) => i !== idx);
    try {
      validatePolicy({ schema: doc.schema ?? POLICY_SCHEMA, rules: next });
      writePolicyFile(file, { schema: doc.schema ?? POLICY_SCHEMA, rules: next });
    } catch (e) {
      console.error(`校验失败：${e.code} — ${e.message}`);
      return 1;
    }
    console.log(`已删除规则 ${id}`);
    return 0;
  }

  console.error(`未知子命令：${cmd}`);
  return 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  policyMain(process.argv.slice(2)).then((code) => process.exit(code));
}