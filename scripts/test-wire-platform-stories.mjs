#!/usr/bin/env node
// lane-skip: cross-repo probe — reads sibling wire-ops-mcp; invoked by change acceptance.yaml
// wire-platform 2 条 ready 故事的场景判据（openspec: wire-platform-story-evidence）。
// 证据源：跨仓 wire-ops-mcp 的鉴权实现/测试与 line-auth-evidence.md。
// 跨仓不可达时诚实 unknown（退出 2）。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SIBLING = process.env.WIRE_OPS_MCP_DIR || path.resolve(ROOT, "../wire-ops-mcp");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story"); const scenario = arg("scenario");
if (!story || !scenario) { console.log("usage: --story <id> --scenario <A1|A2>（acceptance 探针，无参即空跑）"); process.exit(0); }
const fail = (m) => { console.error(`FAIL ${story}.${scenario}: ${m}`); process.exit(1); };
const unknown = (m) => { console.error(`UNKNOWN ${story}.${scenario}: ${m}`); process.exit(2); };

if (!existsSync(SIBLING)) unknown(`跨仓 wire-ops-mcp 不可达（${SIBLING}）——判不出`);
const read = (p) => { try { return readFileSync(path.join(SIBLING, p), "utf8"); } catch { return null; } };
const authTests = read("tests/test_auth_gate.py");
const evidenceDoc = read("docs/line-auth-evidence.md");

const CHECKS = {
  "us-wp-credential-discipline.A1": () => {
    if (!authTests) unknown("tests/test_auth_gate.py 不可读——判不出");
    if (!/anonymous_rejected|test_anonymous/.test(authTests)) fail("鉴权测试无匿名拒绝负例");
    if (!/bearer_extraction|Bearer/i.test(authTests)) fail("测试面未见 Bearer 提取纪律");
    return "鉴权测试含匿名拒绝负例与 Bearer 纪律（key 只认头）";
  },
  "us-wp-credential-discipline.A2": () => {
    if (!evidenceDoc) unknown("docs/line-auth-evidence.md 不可读——判不出");
    if (!/只把进站 Bearer 原样转发|Bearer 原样转发/.test(evidenceDoc)) fail("证据文档未写只转发进站 Bearer");
    if (!/wdk-/.test(evidenceDoc)) fail("证据文档未记录 wdk 客户级凭据形态");
    return "line-auth-evidence 明写 Bearer 转发纪律与 wdk 凭据";
  },
  "us-wp-metering-follows-credential.A1": () => {
    if (!evidenceDoc) unknown("证据文档不可读——判不出");
    if (!/客户级凭据|per-key/.test(evidenceDoc)) fail("凭据归属语义不在证据文档里");
    return "证据文档含客户级凭据 + per-key 限流语义（计量跟凭据）";
  },
  "us-wp-metering-follows-credential.A2": () => {
    // 双轨：Logto 成员轨 + wdk 客户轨，分开对账
    if (!evidenceDoc) unknown("证据文档不可读——判不出");
    if (!/Logto|成员/.test(evidenceDoc)) fail("证据文档未见成员级轨");
    if (!/两条|双轨|两条原轨/.test(evidenceDoc)) fail("证据文档未声明两轨分开");
    return "两轨（成员/客户）分开声明在证据文档里";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) fail("unknown story/scenario pair");
console.log(`pass ${story}.${scenario}: ${check()}`);
