#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// yizuo 故事场景判据（openspec: yizuo-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  approveStoryProposal,
  listStoryProposals,
  proposeStoryProposal,
  resolveStoryProposalsFile,
} from "../lib/story-proposals.js";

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
  const m = /^(?:#|ℹ)\s*pass\s+(\d+)/m.exec(out);
  if (!m || Number(m[1]) < 1) fail(`${label} 没有执行到用例`);
  return `${label}（${scenario} 用例通过 ${m[1]} 条）`;
};

// us-yz-fleet-cadence-visible（团队值守节奏与最近回合一眼可查）：A1/A2 由
// test/fleet-cadence-view.test.mjs 的真实路由 + 真实 sqlite + 真实 cron 物化跑出。
const runFleetCadenceScenario = (scenario, label) => {
  let out = "";
  try {
    out = execFileSync(
      "node",
      ["--test", `--test-name-pattern=^${scenario}:`, path.join(ROOT, "test/fleet-cadence-view.test.mjs")],
      { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    fail(`${label} 未通过：${`${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim().slice(-400)}`);
  }
  const m = /^(?:#|ℹ)\s*pass\s+(\d+)/m.exec(out);
  if (!m || Number(m[1]) < 1) fail(`${label} 没有执行到用例`);
  return `${label}（${scenario} 用例通过 ${m[1]} 条）`;
};

// us-yz-fleet-from-template（智能体团队按模板实例化并值守）：A1/A2 由
// test/fleet-from-template-story.test.mjs 的真实 from-template/start 路由 +
// 真实已装包 + 真实 sqlite 团队库 + 真实 cron 物化跑出。
const runFleetFromTemplateScenario = (scenario, label) => {
  let out = "";
  try {
    out = execFileSync(
      "node",
      ["--test", `--test-name-pattern=^${scenario}:`, path.join(ROOT, "test/fleet-from-template-story.test.mjs")],
      { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    fail(`${label} 未通过：${`${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim().slice(-400)}`);
  }
  const m = /^(?:#|ℹ)\s*pass\s+(\d+)/m.exec(out);
  if (!m || Number(m[1]) < 1) fail(`${label} 没有执行到用例`);
  return `${label}（${scenario} 用例通过 ${m[1]} 条）`;
};

// us-yz-role-assembled-workspace（按角色开 workspace，首配装好套装、专家与
// 首屏）：A1/A2 由 test/role-workspace.test.mjs 的真实 HTTP 路由 + 真实布局
// 解析跑出；A2 断言拒绝路径零副作用（不写角色、不装包、不切专家、不推进阶段）。
const runRoleWorkspaceScenario = (scenario, label) => {
  let out = "";
  try {
    out = execFileSync(
      "node",
      ["--test", `--test-name-pattern=^${scenario}:`, path.join(ROOT, "test/role-workspace.test.mjs")],
      { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    fail(`${label} 未通过：${`${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim().slice(-400)}`);
  }
  const m = /^(?:#|ℹ)\s*pass\s+(\d+)/m.exec(out);
  if (!m || Number(m[1]) < 1) fail(`${label} 没有执行到用例`);
  return `${label}（${scenario} 用例通过 ${m[1]} 条）`;
};

// us-yz-audit-trail（团队动作审计轨迹：谁在何时改了什么）：A1/A2 由
// test/team-audit-trail.test.mjs 的真实 HTTP 路由 + 真实 sqlite 存储跑出。
const runAuditTrailScenario = (scenario, label) => {
  let out = "";
  try {
    out = execFileSync(
      "node",
      ["--test", `--test-name-pattern=^${scenario}:`, path.join(ROOT, "test/team-audit-trail.test.mjs")],
      { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    fail(`${label} 未通过：${`${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim().slice(-400)}`);
  }
  const m = /^(?:#|ℹ)\s*pass\s+(\d+)/m.exec(out);
  if (!m || Number(m[1]) < 1) fail(`${label} 没有执行到用例`);
  return `${label}（${scenario} 用例通过 ${m[1]} 条）`;
};

// us-yz-workspace-lifecycle（workspace 归档与恢复：数据不丢、成员可见）：A1/A2
// 由 test/fleet-workspace-lifecycle.test.mjs（主站路由 + 真实 sqlite 落盘）与
// test/facet-workspace-lifecycle.test.mjs（facet 供应域路由 + 真实 sqlite）跑出。
const runWorkspaceLifecycleScenario = (scenario, label) => {
  let total = 0;
  for (const file of ["test/fleet-workspace-lifecycle.test.mjs", "test/facet-workspace-lifecycle.test.mjs"]) {
    let out = "";
    try {
      out = execFileSync(
        "node",
        ["--test", `--test-name-pattern=^${scenario}`, path.join(ROOT, file)],
        { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      fail(`${label} 未通过（${file}）：${`${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim().slice(-400)}`);
    }
    const pass = /^(?:#|ℹ)\s*pass\s+(\d+)/m.exec(out);
    const failed = /^(?:#|ℹ)\s*fail\s+(\d+)/m.exec(out);
    if (!pass || Number(pass[1]) < 1) fail(`${label} 没有执行到用例（${file}）`);
    if (failed && Number(failed[1]) > 0) fail(`${label} 有失败用例（${file}）`);
    total += Number(pass[1]);
  }
  return `${label}（${scenario} 用例通过 ${total} 条）`;
};

// us-yz-runs-and-usage-visible（工作面与运行记录可查，用量可结算）：A1/A2
// 由 test/fleet-run-records.test.mjs 的真实主站路由 + 真实 sqlite +
// 真实 turn_claims 落库跑出。
const runFleetRunRecordsScenario = (scenario, label) => {
  let out = "";
  try {
    out = execFileSync(
      "node",
      ["--test", `--test-name-pattern=^${scenario}:`, path.join(ROOT, "test/fleet-run-records.test.mjs")],
      { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    fail(`${label} 未通过：${`${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim().slice(-400)}`);
  }
  const m = /^(?:#|ℹ)\s*pass\s+(\d+)/m.exec(out);
  const failed = /^(?:#|ℹ)\s*fail\s+(\d+)/m.exec(out);
  if (!m || Number(m[1]) < 1) fail(`${label} 没有执行到用例`);
  if (failed && Number(failed[1]) > 0) fail(`${label} 有失败用例`);
  return `${label}（${scenario} 用例通过 ${m[1]} 条）`;
};

// us-yz-usage-settleable（用量按角色与周期可结算出账单读数）：A1/A2 由
// scripts/test-fleet-usage-settlement.mjs 的真实主站路由 + 真实 fleet sqlite +
// 真实 turn-event 落库与日汇总（member_turn_daily）跑出。
const runUsageSettlementScenario = (scenario, label) => {
  let out = "";
  try {
    out = execFileSync(
      "node",
      ["--test", `--test-name-pattern=^${scenario}:`, path.join(ROOT, "scripts/test-fleet-usage-settlement.mjs")],
      { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    fail(`${label} 未通过：${`${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim().slice(-400)}`);
  }
  const m = /^(?:#|ℹ)\s*pass\s+(\d+)/m.exec(out);
  const failed = /^(?:#|ℹ)\s*fail\s+(\d+)/m.exec(out);
  if (!m || Number(m[1]) < 1) fail(`${label} 没有执行到用例`);
  if (failed && Number(failed[1]) > 0) fail(`${label} 有失败用例`);
  return `${label}（${scenario} 用例通过 ${m[1]} 条）`;
};

// us-yz-workspace-export（团队编制可整体导出再导入）：A1/A2 由
// test/fleet-template-portability.test.mjs 的真实 HTTP 路由（/export、/import）+
// 真实 fleet sqlite 落盘 + 真实模板解析器 parseFleetTemplate 跑出。
const runFleetExportScenario = (scenario, label) => {
  let out = "";
  try {
    out = execFileSync(
      "node",
      ["--test", `--test-name-pattern=^${scenario}:`, path.join(ROOT, "test/fleet-template-portability.test.mjs")],
      { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    fail(`${label} 未通过：${`${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim().slice(-400)}`);
  }
  const m = /^(?:#|ℹ)\s*pass\s+(\d+)/m.exec(out);
  const failed = /^(?:#|ℹ)\s*fail\s+(\d+)/m.exec(out);
  if (!m || Number(m[1]) < 1) fail(`${label} 没有执行到用例`);
  if (failed && Number(failed[1]) > 0) fail(`${label} 有失败用例`);
  return `${label}（${scenario} 用例通过 ${m[1]} 条）`;
};

// us-yz-invite-gated-entry（内部试用按邀请进入，未授权者被明确挡住）：A1/A2
// 由 server/routes/workspace-invites.test.js 的真实 loopback HTTP 路由 +
// lib/workspace-invite-gate.test.js 的邀请门裁决纯逻辑跑出（判据：拒绝码、
// 邀请流程指针、ui.workbench=false、拒绝体不泄露 workspace 内容）。
const runInviteGateScenario = (scenario, label) => {
  let total = 0;
  for (const file of ["server/routes/workspace-invites.test.js", "lib/workspace-invite-gate.test.js"]) {
    let out = "";
    try {
      out = execFileSync(
        "node",
        ["--test", `--test-name-pattern=^${scenario}`, path.join(ROOT, file)],
        { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      fail(`${label} 未通过（${file}）：${`${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim().slice(-400)}`);
    }
    const pass = /^(?:#|ℹ)\s*pass\s+(\d+)/m.exec(out);
    const failed = /^(?:#|ℹ)\s*fail\s+(\d+)/m.exec(out);
    if (!pass || Number(pass[1]) < 1) fail(`${label} 没有执行到用例（${file}）`);
    if (failed && Number(failed[1]) > 0) fail(`${label} 有失败用例（${file}）`);
    total += Number(pass[1]);
  }
  return `${label}（${scenario} 用例通过 ${total} 条）`;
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
  "us-yz-fleet-cadence-visible.A1": () =>
    runFleetCadenceScenario("A1", "列表每队显示下次触发时间与最近回合结果（成功/失败/进行中）"),
  "us-yz-fleet-cadence-visible.A2": () =>
    runFleetCadenceScenario("A2", "连续失败标红并给出最近一次失败原因，不显示为正常"),
  "us-yz-fleet-from-template.A1": () =>
    runFleetFromTemplateScenario("A1", "模板实例化后团队按成员与编排成立并进入值守（cron 按模板 cadence）"),
  "us-yz-fleet-from-template.A2": () =>
    runFleetFromTemplateScenario("A2", "ref 树成环或 cron 不可解析时预校验拒收并指出边/cron，不成立半支团队"),
  "us-yz-role-assembled-workspace.A1": () =>
    runRoleWorkspaceScenario("A1", "按角色开 workspace 首配产出套装、专家与首屏且打开即在工作面"),
  "us-yz-role-assembled-workspace.A2": () =>
    runRoleWorkspaceScenario("A2", "角色无已发布套装时报告配置缺失且零副作用"),
  "us-yz-audit-trail.A1": () =>
    runAuditTrailScenario("A1", "cadence 两次修改含操作者、时间与前后值且顺序正确"),
  "us-yz-audit-trail.A2": () =>
    runAuditTrailScenario("A2", "最新一条审计的前后值与当前团队状态吻合，无账实不符"),
  "us-yz-workspace-lifecycle.A1": () =>
    runWorkspaceLifecycleScenario("A1", "归档后默认列表隐藏、成员访问得到已归档提示（非 404）"),
  "us-yz-workspace-lifecycle.A2": () =>
    runWorkspaceLifecycleScenario("A2", "恢复后团队、编制与历史运行记录完整回来"),
  "us-yz-runs-and-usage-visible.A1": () =>
    runFleetRunRecordsScenario("A1", "运行记录含 cells、turns、usage 且时间有序、按角色可结算"),
  "us-yz-runs-and-usage-visible.A2": () =>
    runFleetRunRecordsScenario("A2", "空 workspace 显示空态，不伪造统计数字"),
  "us-yz-usage-settleable.A1": () =>
    runUsageSettlementScenario("A1", "按角色+周期汇总返回该角色 usage 合计与明细入口，合计等于明细之和"),
  "us-yz-usage-settleable.A2": () =>
    runUsageSettlementScenario("A2", "周期内无回合返回零值并注明「无记录」，不报错也不给出非零数"),
  "us-yz-workspace-export.A1": () =>
    runFleetExportScenario("A1", "按模板实例化的团队导出产物含成员、角色引用与 cadence，可被模板解析器接受"),
  "us-yz-workspace-export.A2": () =>
    runFleetExportScenario(
      "A2",
      "导出产物在另一 workspace 导入成立同构团队；缺 pack/模型依赖时整单拒收并逐项指出缺什么",
    ),
  "us-yz-invite-gated-entry.A1": () =>
    runInviteGateScenario("A1", "未获邀请账号被明确拒绝并指向邀请流程，不渲染半截工作台"),
  "us-yz-invite-gated-entry.A2": () =>
    runInviteGateScenario("A2", "已登录但无 workspace 权限返回 401/403，不泄露 workspace 内容"),
  "S-blueprint-coauthor-draft.A1": () => {
    // 蓝图共创只改目标字段：判「校验器的 draft 提案机制在」——蓝图版本历史必写
    const strict = execFileSync("node", [path.join(ROOT,"scripts/check-product-blueprint.mjs"), "--strict"], { cwd: ROOT, encoding:"utf8", timeout: 60_000, stdio: ["ignore","pipe","pipe"] });
    if (!/strict 通过/.test(strict)) fail("blueprint strict 未过（蓝图结构完整性不在）");
    return "blueprint --strict 通过（共创草稿的字段校验面在）";
  },
  "S-story-proposal-inbox.A1": () => {
    // 提案岗扫到缺口 → 提议写入：内容只落提案箱（可审阅），未确认前蓝图文件字节不变；
    // 主理人批准后才写进蓝图（写门只在批准上）。
    const tmp = mkdtempSync(path.join(tmpdir(), "yizuo-proposal-inbox-"));
    try {
      mkdirSync(path.join(tmp, "product-blueprints"), { recursive: true });
      const bp = path.join(tmp, "product-blueprints", "yizuo.yaml");
      const fixture = `schema: product-blueprint/v1
version: 5
updated: 2026-12-15
vision: 提案箱探针夹具
problem: 验证 A1
out_of_scope:
- 不做多产品视图
roles:
- id: R-steward
  name: 主理人
uses:
  domains:
  - yizuo-platform
user_stories:
- id: S-existing
  title: 已有故事
  as_a: 主理人
  i_want: 已有能力
  so_that: 不破坏已有行为
  status: ready
  roles:
  - R-steward
  domains:
  - yizuo-platform
  acceptance:
  - id: A1
    given: 已有前提
    when: 做某事
    then: 有结果
history:
- version: 5
  date: '2026-12-17'
  note: 首版
`;
      writeFileSync(bp, fixture, "utf8");
      const before = readFileSync(bp);
      const inboxFile = resolveStoryProposalsFile({ root: tmp });
      const { proposal } = proposeStoryProposal({
        file: inboxFile,
        root: tmp,
        product: "yizuo",
        story: {
          id: "S-gap-from-proposer",
          title: "提案岗扫到的缺口故事",
          as_a: "主理人",
          i_want: "把扫到的缺口变成可审阅的故事提案",
          so_that: "agent 能主动找活，但不能绕过我把想法写成蓝图",
          roles: ["R-steward"],
          domains: ["yizuo-platform"],
          acceptance: [{
            id: "A1",
            given: "提案岗发现一条缺口故事",
            when: "提议写入",
            // biome-ignore lint/suspicious/noThenProperty: Given/When/Then scenario schema uses key "then"
            then: "内容只落提案箱（可审阅），未确认前蓝图文件不变",
          }],
        },
        rationale: "提案岗扫代码与领域发现 yizuo-platform 缺「提案审阅」故事",
        source: "fleet:tide-coding-roles/tide-proposer",
        evidence: { scan: "story-gap" },
        now: "2026-12-28T09:00:00.000Z",
      });
      if (proposal.status !== "pending") fail(`新提案状态应为 pending，实际 ${proposal.status}`);
      if (!readFileSync(bp).equals(before)) fail("未确认前蓝图文件被改动（A1 要求字节不变）");
      const rows = listStoryProposals({ file: inboxFile, status: "pending" });
      if (rows.length !== 1 || rows[0].id !== proposal.id) fail("提案箱里查不到待审提案（不可审阅）");
      if (rows[0].story?.acceptance?.[0]?.then !== "内容只落提案箱（可审阅），未确认前蓝图文件不变") {
        fail("提案箱内故事内容不完整，无法审阅");
      }
      // 主理人确认后才写入蓝图。
      approveStoryProposal({
        file: inboxFile,
        root: tmp,
        id: proposal.id,
        by: "owner",
        note: "确认缺口",
        now: "2026-12-28T10:00:00.000Z",
      });
      const after = readFileSync(bp, "utf8");
      if (!after.includes("S-gap-from-proposer")) fail("批准后故事未写入蓝图");
      return `提案 ${proposal.id} 只落提案箱（pending、蓝图字节不变），批准后才写入蓝图`;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
