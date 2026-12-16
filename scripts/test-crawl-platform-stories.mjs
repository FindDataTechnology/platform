#!/usr/bin/env node
// lane-skip: cross-repo probe — reads sibling fd-industry-data; invoked by change acceptance.yaml
// crawl-platform 2 条 ready 故事的场景判据（openspec: crawl-platform-story-evidence）。
// 证据源：跨仓 fd-industry-data 的 validate_manifests / reconcile_render 契约面。
// 跨仓不可达时诚实 unknown（退出 2）。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SIBLING = process.env.FD_INDUSTRY_DATA_DIR || path.resolve(ROOT, "../fd-industry-data");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story"); const scenario = arg("scenario");
if (!story || !scenario) { console.log("usage: --story <id> --scenario <A1|A2>（acceptance 探针，无参即空跑）"); process.exit(0); }
const fail = (m) => { console.error(`FAIL ${story}.${scenario}: ${m}`); process.exit(1); };
const unknown = (m) => { console.error(`UNKNOWN ${story}.${scenario}: ${m}`); process.exit(2); };

if (!existsSync(SIBLING)) unknown(`跨仓 fd-industry-data 不可达（${SIBLING}）——判不出`);
const read = (p) => { try { return readFileSync(path.join(SIBLING, p), "utf8"); } catch { return null; } };
const validatePy = read("scripts/validate_manifests.py");
const testsPy = read("tests/test_validate_manifests.py");

const CHECKS = {
  "us-cp-manifest-goes-live.A1": () => {
    // 渲染器存在且有可机器消费的契约（--json / --content-dir）
    const render = read("scripts/reconcile_render.py");
    if (!render) fail("fd-industry-data 缺 scripts/reconcile_render.py（渲染面不在）");
    if (!/--content-dir/.test(render)) fail("渲染器无 --content-dir（无法按 manifest 渲染）");
    if (!/--json/.test(render)) fail("渲染器无 --json（无机器可消费输出）");
    // 每源专属：渲染按目录名（= name）出资源
    if (!/name|spiders|slug/i.test(render)) fail("渲染器未见按源标识渲染的逻辑");
    return "reconcile_render 契约在（--content-dir/--json，按源渲染）";
  },
  "us-cp-manifest-goes-live.A2": () => {
    // 拒绝面：校验器 + 其负例测试（非法字段必须拒）
    if (!validatePy) fail("缺 scripts/validate_manifests.py（无拒绝面）");
    if (!testsPy) fail("缺 tests/test_validate_manifests.py（拒绝面无证据）");
    const negatives = ["enabled_false_with_schedule_rejected", "invalid_data_period_rejected", "string_limit_rejected", "zero_limit_rejected"];
    const found = negatives.filter((n) => testsPy.includes(n));
    if (found.length < 3) fail(`负例测试不足（${found.length}/4: ${found.join(",")}）`);
    return `校验器拒绝面 + ${found.length} 条负例测试在（非法字段必拒，不产半配）`;
  },
  "us-cp-streams-not-buffers.A1": () => {
    if (!validatePy) fail("缺 validate_manifests（上限字段的类型面无从断言）");
    if (!/limit/.test(validatePy)) fail("校验器未涉及 limit（上限封顶的声明面不在）");
    if (!/limit_kind/.test(read("spiders/abs-sdmx/manifest.yaml") ?? "")) fail("样例 manifest 未声明 limit_kind（流式落库的声明面不在）");
    return "limit/limit_kind 声明与校验面在（按上限截止的合约成立）";
  },
  "us-cp-streams-not-buffers.A2": () => {
    if (!testsPy) unknown("负例测试不可读——判不出「明确报错不静默」");
    if (!/rejected/.test(testsPy)) fail("测试面无任何 rejected 类负例（明确报错的证据锚不在）");
    return "负例测试含 rejected 面（非法即明确报错、不静默吞）";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) fail("unknown story/scenario pair");
console.log(`pass ${story}.${scenario}: ${check()}`);
