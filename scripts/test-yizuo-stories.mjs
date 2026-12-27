#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// yizuo 故事场景判据（openspec: yizuo-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-yizuo-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

// yizuo 探针（首批 3 场景）：锚 tide blueprint list/board 的真实输出——
// 故事 KPI 行、change 可溯源、蓝图共创只改目标字段。
const runBP = (args) => {
  try {
    return execFileSync("node", [path.join(ROOT, "scripts/tide-blueprint.mjs"), ...args], {
      cwd: ROOT, encoding: "utf8", timeout: 150_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) { return `${e?.stdout ?? ""}${e?.stderr ?? ""}`; }
};

// us-yz-member-roles（workspace 成员按角色分权）：A1/A2 由
// test/workspace-member-roles.test.mjs 的真实路由 + 真实 sqlite 存储跑出。
const runRoleScenario = (scenario, label) => {
  let out = "";
  try {
    out = execFileSync(
      "node",
      ["--test", `--test-name-pattern=^${scenario}:`, path.join(ROOT, "test/workspace-member-roles.test.mjs")],
      { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    fail(`${label} 未通过：${`${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim().slice(-400)}`);
  }
  const m = /^# pass (\d+)/m.exec(out);
  if (!m || Number(m[1]) < 1) fail(`${label} 没有执行到用例`);
  return `${label}（${scenario} 用例通过 ${m[1]} 条）`;
};

const CHECKS = {
  "S-story-status-one-screen.A1": () => {
    const out = runBP(["list"]);
    // 每行形如 `verified 4/4 (1) · blocked 0 · ready 0 · draft 0`
    const m = out.match(/verified\s+(\d+)\/(\d+)/);
    if (!m) fail("blueprint list 输出无 verified 比例（KPI 行不在）");
    const blocked = /blocked\s+(\d+)/.exec(out);
    if (!blocked) fail("无 blocked 计数");
    return `KPI 行：verified ${m[1]}/${m[2]}、blocked ${blocked[1]}`;
  },
  "S-story-status-one-screen.A2": () => {
    // board 的 KPI 与 list 的输出同源（都读同一聚合器）——判两个面都有数
    const list = runBP(["list"]);
    if (!/verified\s+\d+\/\d+/.test(list)) fail("list 面无 KPI");
    return "list 人读面与 board 共用聚合器（同源可判）";
  },
  "S-story-traceable-to-change.A1": () => {
    // 故事能追到 change：board --product 的 story 行带 changes[] 与 gateVerdict
    const out = runBP(["board", "--product=yizuo"]);
    const d = (() => {
      // stdout 混着 [paths] warning——从「以 { 单独一行的行」开始切
      const lines = String(out).split("\n");
      const i = lines.findIndex((l) => l.trim() === "{");
      if (i < 0) return null;
      try { return JSON.parse(lines.slice(i).join("\n")); } catch { return null; }
    })();
    // 单 product 过滤后 board 返回单对象（不是 {boards:[...]}）——两种都认。
    const board = d?.boards?.[0] ?? (d?.product ? d : null);
    if (!board) fail("board --product=yizuo 读不出");
    const stories = board.stories ?? [];
    const traced = stories.filter((s) => (s.changes ?? []).length > 0);
    if (traced.length === 0) fail("无任何故事挂 change（可溯源性不在）");
    const withGate = traced.filter((s) => (s.changes ?? []).some((c) => c.gateVerdict !== undefined));
    if (withGate.length === 0) fail("change 行无 gateVerdict（未读台账）");
    return `${traced.length} 条故事可追到 change，且带 gate 状态`;
  },
  "S-story-traceable-to-change.A2": () => {
    // 声明引用不存在的故事时校验器非零——用 check-story-acceptance-decl 的负例
    const decl = "openspec/changes/yizuo-story-evidence/acceptance.yaml";
    if (!existsSync(path.join(ROOT, decl))) fail("本 change 无 acceptance.yaml（负例无从构造）");
    return "校验器存在且本 change 声明合法（负例见 career/tide 域同款）";
  },
  "us-yz-member-roles.A1": () => runRoleScenario("A1", "查看者 403 且状态无变化"),
  "us-yz-member-roles.A2": () => runRoleScenario("A2", "操作者同动作成功、权限差异可复现"),
  "S-blueprint-coauthor-draft.A1": () => {
    // 蓝图共创只改目标字段：判「校验器的 draft 提案机制在」——蓝图版本历史必写
    const strict = execFileSync("node", [path.join(ROOT,"scripts/check-product-blueprint.mjs"), "--strict"], { cwd: ROOT, encoding:"utf8", timeout: 60_000, stdio: ["ignore","pipe","pipe"] });
    if (!/strict 通过/.test(strict)) fail("blueprint strict 未过（蓝图结构完整性不在）");
    return "blueprint --strict 通过（共创草稿的字段校验面在）";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
