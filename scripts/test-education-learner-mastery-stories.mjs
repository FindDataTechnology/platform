#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all；无参被单元分片收集不算失败
// education 学习者掌握度故事场景判据（openspec: education-learner-mastery-evidence）。
// 仅覆盖 us-edu-learner-mastery-state 的 2 条场景：acc-edu-lm-1 / acc-edu-lm-2。
//
// 证据源（本仓在册的 2026-12-28 真实回执，不伪造重跑）：
//   - openspec/changes/archive/2026-12-29-education-learner-mastery-evidence/receipts/learner-mastery-2026-12-28.json
//     （归档前位于 openspec/changes/education-learner-mastery-evidence/receipts/，两处都能复跑）
//     * 在 fd-industry-data@d067ac4 上跑模块单测 150 passed；
//     * 起真实 edu_learning_mcp.server（FastMCP HTTP /mcp + /learn custom routes，隔离
//       EDU_LEARNING_DATA）走一轮：学生 /learn/api/* 作答→教师 MCP learn_state 读掌握度→
//       learn_export 导出→新建证据库重建导出逐字节相等→逆序/固定 at/跨进程重放同签名→
//       learn_delete 清空；另对公网 https://qicai.finddatatech.cloud/learn 做同类匿名探针；
//     * 合成学习者读数：旧 38 点图 pp/v1 0.4683 vs give_answer_always 0.4045（与蓝图一致），
//       当前默认 208 点图 0.4694 vs 0.4055；A/B/C 对照 simulated=true、verdict=descriptive_only；
//       动作效果表为假设值不外推。
//   - 判据不依赖外部仓/Python：证据 JSONL digest、Beta 掌握度重放、状态签名均在 JS 里独立复算。
//
// 能力缺失 / 字段漂移 / 契约不在时具名报红（exit 1），不做 TODO 桩。
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load as loadYaml } from "js-yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-education-learner-mastery-stories.mjs --story us-edu-learner-mastery-state --scenario acc-edu-lm-1 | --all");
  process.exit(0);
}

const STORY = "us-edu-learner-mastery-state";
const CHANGE = "education-learner-mastery-evidence";
// 归档后 change 搬到 openspec/changes/archive/<date>-<id>/；先看 active 路径，再用 archive 目录，两处都能复跑。
const CHANGE_DIR = (() => {
  const active = `openspec/changes/${CHANGE}`;
  if (existsSync(path.join(ROOT, active, "proposal.md"))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n === CHANGE || n.endsWith(`-${CHANGE}`));
    if (dir) return `openspec/changes/archive/${dir}`;
  } catch { /* archive dir not present yet */ }
  return active;
})();
const RECEIPT_REL = `${CHANGE_DIR}/receipts/learner-mastery-2026-12-28.json`;
const RECEIPT_DATE = "2026-12-28";
const ACTIONS = ["probe", "rephrase", "worked_example", "lower_difficulty", "give_answer"];
const REQUIRED_SEVEN = [
  "learn_graph", "learn_plan", "learn_turn", "learn_state",
  "learn_attempt", "learn_export", "learn_delete",
];

const readText = (p) => readFileSync(path.join(ROOT, p), "utf8");
const loadJson = (p) => JSON.parse(readText(p));
const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const sha256File = (p) => sha256Hex(readFileSync(path.join(ROOT, p)));
const fail = (msg) => { throw new Error(msg); };
const assert = (cond, msg) => { if (!cond) fail(msg); };
const close = (a, b, eps, label) => assert(
  typeof a === "number" && Math.abs(a - b) <= eps,
  `${label}=${a}（应≈${b} ±${eps}）`,
);

function loadReceipt() {
  let r;
  try {
    r = loadJson(RECEIPT_REL);
  } catch (err) {
    fail(`读不出回执 ${RECEIPT_REL}：${err?.message ?? err}`);
  }
  assert(r && typeof r === "object", "回执不是对象");
  assert(r.schema === "education-learner-mastery-receipt/v1", `回执 schema=${r.schema}（应 education-learner-mastery-receipt/v1）`);
  assert(r.story === STORY, `回执 story=${r.story}（应 ${STORY}）`);
  assert(r.date === RECEIPT_DATE, `回执 date=${r.date}（应 ${RECEIPT_DATE}）`);
  assert(typeof r.recorded_at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4}$/.test(r.recorded_at),
    `回执缺 ISO recorded_at：${r.recorded_at}`);
  assert(r.recorded_at.startsWith(RECEIPT_DATE), `recorded_at=${r.recorded_at} 与日期 ${RECEIPT_DATE} 不一致`);
  assert(Array.isArray(r.scenarios) && r.scenarios.includes("acc-edu-lm-1") && r.scenarios.includes("acc-edu-lm-2"),
    `回执 scenarios 未覆盖两条场景：${JSON.stringify(r.scenarios)}`);
  assert(r.subject?.repo === "fd-industry-data", `subject.repo=${r.subject?.repo}`);
  assert(/^[0-9a-f]{40}$/.test(String(r.subject?.commit ?? "")), "回执缺 fd-industry-data 提交号");
  assert(typeof r.subject?.commit_date === "string" && r.subject.commit_date.length > 0, "回执缺 commit_date");
  const requiredFiles = [
    "edu_learning_mcp/server.py", "edu_learning_mcp/student_surface.py", "edu_learning_mcp/student_page.py",
    "edu_learning/model.py", "edu_learning/store.py", "edu_learning/policy.py", "edu_learning/session.py",
    "edu_learning/graph.py", "edu_learning/simulate.py", "edu_learning/evaluation.py", "edu_learning/eval_run.py",
    "edu_learning/data/limits_graph.json", "edu_learning/data/calculus_graph.json",
    "edu_learning/data/anchors.jsonl", "edu_learning/data/anchors_candidates.jsonl",
    "edu_learning/data/policy_params.json",
  ];
  for (const f of requiredFiles) {
    assert(/^[0-9a-f]{64}$/.test(String(r.subject?.file_hashes?.[f] ?? "")), `回执缺 ${f} 的 sha256 指纹`);
  }
  assert(/^[0-9a-f]{64}$/.test(String(r.subject?.docs?.sha256 ?? "")), "回执缺 docs/education/edu-learning.md 指纹");
  assert(r.subject.docs.path === "docs/education/edu-learning.md", `docs.path=${r.subject.docs.path}`);
  return r;
}

function artifactPath(rel) {
  return rel.startsWith("openspec/") ? rel : `${CHANGE_DIR}/${rel}`;
}

function loadArtifacts(r) {
  const artifacts = r.artifacts ?? {};
  for (const key of ["export", "evidence", "synthetic", "pytest"]) {
    const a = artifacts[key];
    assert(a && typeof a.path === "string", `回执缺 artifacts.${key}`);
    const actual = sha256File(artifactPath(a.path));
    assert(actual === a.sha256, `${a.path} sha256=${actual}（回执记 ${a.sha256}）`);
  }
  const exportDoc = loadJson(artifactPath(artifacts.export.path));
  const syntheticDoc = loadJson(artifactPath(artifacts.synthetic.path));
  const evidenceLines = readText(artifactPath(artifacts.evidence.path)).split("\n").filter((l) => l.trim());
  const evidence = evidenceLines.map((l, i) => {
    try {
      return JSON.parse(l);
    } catch (err) {
      return fail(`${artifacts.evidence.path}:${i + 1} JSON 解析失败：${err?.message ?? err}`);
    }
  });
  return { exportDoc, syntheticDoc, evidence, artifacts };
}

function checkBlueprintStory(bp) {
  const st = (bp?.user_stories ?? []).find((s) => s?.id === STORY);
  assert(st, `education.yaml 缺故事 ${STORY}`);
  assert(st.status === "draft", `故事 ${STORY} status=${st.status}（本包不把故事标成 verified，应保持 draft）`);
  assert((st.links?.changes ?? []).map(String).includes(CHANGE),
    `education.yaml ${STORY}.links.changes 未登记 ${CHANGE}`);
  const accIds = (st.acceptance ?? []).map((a) => String(a?.id ?? ""));
  assert(accIds.includes("acc-edu-lm-1") && accIds.includes("acc-edu-lm-2"),
    `education.yaml ${STORY} 验收场景缺 acc-edu-lm-1/acc-edu-lm-2：${accIds.join(",")}`);
  return st;
}

function loadBlueprint() {
  return loadYaml(readText("product-blueprints/education.yaml"));
}

function repoAnchors() {
  checkBlueprintStory(loadBlueprint());
  const proposal = readText(`${CHANGE_DIR}/proposal.md`);
  assert(/^---\n[\s\S]*?stories:\s*\n\s*-\s*us-edu-learner-mastery-state\s*\n---/.test(proposal),
    "proposal.md 缺 stories: us-edu-learner-mastery-state 头部声明");
}

// ── 证据 digest / Beta 掌握度重放（与 edu_learning@d067ac4 口径一致的独立 JS 复算）──
function round6(x) { return Math.round(Number(x) * 1e6) / 1e6; }
function round9(x) { return Math.round(Number(x) * 1e9) / 1e9; }

function evidenceDigest(ev) {
  // Python: json.dumps({"k","kc","c","t","s"}, sort_keys=True, separators=(",",":")) → sha256[:16]
  const blob = `{"c":${JSON.stringify(ev.correct)},"k":${JSON.stringify(ev.kind)},"kc":${JSON.stringify(ev.kc)}`
    + `,"s":${JSON.stringify(ev.source)},"t":${JSON.stringify(round6(ev.at))}}`;
  return sha256Hex(blob).slice(0, 16);
}

function decayState(st, at) {
  if (st.last_at === null || at <= st.last_at) return { ...st };
  const days = (at - st.last_at) / 86400.0;
  const keep = Math.pow(0.5, days / 30.0);
  return {
    alpha: 1.0 + (st.alpha - 1.0) * keep,
    beta: 1.0 + (st.beta - 1.0) * keep,
    last_at: st.last_at,
    evidence_count: st.evidence_count,
  };
}

function replayStates(events, at = null) {
  const ordered = [...events].sort((a, b) => {
    if (a.at !== b.at) return a.at - b.at;
    const da = a.digest ?? evidenceDigest(a);
    const db = b.digest ?? evidenceDigest(b);
    return da < db ? -1 : da > db ? 1 : 0;
  });
  const states = {};
  for (const ev of ordered) {
    const cur0 = states[ev.kc] ?? { alpha: 1.0, beta: 1.0, last_at: null, evidence_count: 0 };
    const cur = decayState(cur0, ev.at);
    let { alpha, beta } = cur;
    if (ev.kind === "attempt") {
      if (ev.correct) {
        if ((ev.meta ?? {}).slow) alpha += 1.0 * 0.4;
        else alpha += 1.0;
      } else {
        beta += 1.0;
      }
    } else if (ev.kind === "explanation") {
      if (ev.correct) alpha += 1.0 * 0.5;
    } else if (ev.kind === "external_anchor") {
      if (ev.correct) alpha += 1.0 * 2;
      else beta += 1.0 * 2;
    }
    states[ev.kc] = { alpha, beta, last_at: ev.at, evidence_count: cur.evidence_count + 1 };
  }
  if (at !== null && at !== undefined) {
    for (const kc of Object.keys(states)) states[kc] = decayState(states[kc], at);
  }
  return states;
}

function stateSignature(states) {
  const out = {};
  for (const kc of Object.keys(states).sort()) {
    const s = states[kc];
    const mastery = s.alpha / (s.alpha + s.beta);
    out[kc] = [round9(s.alpha), round9(s.beta), round9(mastery), s.evidence_count];
  }
  return sha256Hex(JSON.stringify(out));
}

function expectFail(label, fn) {
  let caught = false;
  try { fn(); } catch { caught = true; }
  assert(caught, `负例未变红：${label}`);
}

// ── acc-edu-lm-1 校验 ────────────────────────────────────────────────────────
function checkTools(r) {
  const t = r.acc_edu_lm_1?.tools ?? {};
  assert(Array.isArray(t.listed), "缺 tools.listed");
  assert(t.listed.length === 8, `tool 数=${t.listed.length}（应 8：七工具 + learn_due）`);
  for (const name of REQUIRED_SEVEN) {
    assert(t.listed.includes(name), `tools.listed 缺 ${name}`);
    assert((t.required_seven ?? []).includes(name), `tools.required_seven 缺 ${name}`);
  }
  assert(t.required_seven_present === true, "tools.required_seven_present 应为 true");
  assert(JSON.stringify(t.extra) === JSON.stringify(["learn_due"]), `tools.extra=${JSON.stringify(t.extra)}（应 ["learn_due"]）`);
  assert(t.no_direct_mastery_tool === true, "tools.no_direct_mastery_tool 应为 true");
  const bad = t.listed.filter((n) => n.startsWith("learn_") && (n.includes("mastery") || n.includes("set_")));
  assert(bad.length === 0, `发现直接写掌握度入口：${bad.join(",")}`);
}

function checkGraph(r) {
  const g = r.acc_edu_lm_1?.graph ?? {};
  assert(g.legacy?.knowledge_points === 38 && g.legacy?.errors === 14 && g.legacy?.anchors_human === 60,
    `legacy 图谱=${JSON.stringify(g.legacy)}（蓝图 Given：38 知识点 / 14 错因 / 60 锚集）`);
  assert(g.legacy?.file === "edu_learning/data/limits_graph.json", `legacy.file=${g.legacy?.file}`);
  assert(g.current?.knowledge_points === 208 && g.current?.errors === 46,
    `current 图谱=${g.current?.knowledge_points}/${g.current?.errors}（2026-12-26 默认 calculus_graph/v2 为 208/46）`);
  assert(g.current?.anchors_total === 256 && g.current?.anchors_human === 60 && g.current?.anchors_llm_candidate === 196,
    `current anchors=${JSON.stringify(g.current)}（应 256=60 人工+196 LLM 候选）`);
  assert(g.current?.schema === "calculus-graph/v2", `current.schema=${g.current?.schema}`);
  assert(g.current?.prereq_edges_hard === 279 && g.current?.prereq_edges_soft === 25,
    `prereq 边=${g.current?.prereq_edges_hard}/${g.current?.prereq_edges_soft}（应 279/25）`);
}

function checkAction(r) {
  const got = r.acc_edu_lm_1?.actions_closed_set;
  assert(Array.isArray(got) && got.length === 5 && ACTIONS.every((a) => got.includes(a)),
    `actions_closed_set=${JSON.stringify(got)}（应策略 5 动作闭集）`);
  assert(r.acc_edu_lm_1?.policy_version === "pp/v1", `policy_version=${r.acc_edu_lm_1?.policy_version}`);
  const plan = r.acc_edu_lm_1?.local_e2e?.plan;
  assert(plan && ACTIONS.includes(plan.action), `local plan.action=${plan?.action} 不在 5 动作闭集`);
  assert(plan.policy_version === "pp/v1", `local plan.policy_version=${plan.policy_version}`);
  assert(plan.blocked_by_prereq?.length === 0, `local plan.blocked_by_prereq=${JSON.stringify(plan.blocked_by_prereq)}`);
  assert(plan.impasse === "expressed_uncertainty", `local plan.impasse=${plan.impasse}`);
  assert(plan.band === "mid", `local plan.band=${plan.band}`);
}

function checkLocalE2E(r) {
  const e = r.acc_edu_lm_1?.local_e2e ?? {};
  assert(e.date === RECEIPT_DATE, `local_e2e.date=${e.date}`);
  assert(e.student_page_status === 200 && e.student_page_bytes > 5000,
    `student_page=${e.student_page_status}/${e.student_page_bytes}`);
  assert(e.anonymous_cookie_issued === true, "local 学生面未签发匿名 cookie");
  assert(e.kc === "lim.intro", `local kc=${e.kc}`);
  close(e.attempt_correct_fast?.mastery, 0.666667, 1e-6, "attempt_correct_fast.mastery");
  assert(e.attempt_correct_fast?.slow === false && e.attempt_correct_fast?.elapsed === 15.0,
    `attempt_correct_fast=${JSON.stringify(e.attempt_correct_fast)}`);
  close(e.attempt_wrong_with_error?.mastery, 0.5, 1e-6, "attempt_wrong_with_error.mastery");
  assert(e.attempt_wrong_with_error?.error_label === "e.substitute_blind", "错因标签未记录");
  assert(e.unknown_error_rejected?.status === 400 && e.unknown_error_rejected?.error === "unknown_error_label",
    `unknown_error_rejected=${JSON.stringify(e.unknown_error_rejected)}`);
  assert(e.turn_breach?.breached === true, "越界披露未判定 breached=true");
  assert(/^[0-9a-f]{16}$/.test(String(e.turn_breach?.fingerprint ?? "")), "越界披露缺 fingerprint");
  assert(e.turn_breach?.action === "probe" && e.turn_breach?.allowed_by_action === false,
    `turn_breach=${JSON.stringify(e.turn_breach)}`);
  assert(e.turn_clean?.breached === false, "合规回合被误判越界");
  const st = e.state_after_student_round ?? {};
  close(st.mastery, 0.6, 1e-6, "state_after_student_round.mastery");
  assert(st.alpha === 3.0 && st.beta === 2.0, `state alpha/beta=${st.alpha}/${st.beta}（应 3/2）`);
  assert(st.evidence_count === 3 && st.attempts === 3 && st.correct === 2 && st.slow_attempts === 0,
    `state counts=${JSON.stringify(st)}`);
  assert(st.rules_version === "lm-rules/v2" && st.decay_half_life_days === 30.0,
    `state 规则版本/半衰期=${st.rules_version}/${st.decay_half_life_days}`);
  assert(st.sources_len === 3, `state sources_len=${st.sources_len}（应 3）`);
  assert(e.mcp_attempt_ok?.ok === true && e.mcp_attempt_ok?.slow === false,
    `mcp_attempt_ok=${JSON.stringify(e.mcp_attempt_ok)}`);
  assert(e.mcp_attempt_reject_unknown_error?.error === "unknown_error_label"
    && e.mcp_attempt_reject_unknown_error?.allowed_count === 46,
    `mcp_attempt_reject_unknown_error=${JSON.stringify(e.mcp_attempt_reject_unknown_error)}`);
  const ts = e.teacher_learn_state ?? {};
  close(ts.mastery, 0.666667, 1e-6, "teacher_learn_state.mastery");
  assert(ts.alpha === 4.0 && ts.beta === 2.0 && ts.evidence_count === 4 && ts.attempts === 4 && ts.correct === 3,
    `teacher_learn_state counts=${JSON.stringify(ts)}`);
  assert(ts.rules_version === "lm-rules/v2" && ts.decay_half_life_days === 30.0,
    `teacher_learn_state rules=${ts.rules_version}/${ts.decay_half_life_days}`);
  assert(Array.isArray(ts.sources) && ts.sources.length === 4 && ts.sources.includes("pkt040-mcp-q1"),
    `teacher_learn_state.sources=${JSON.stringify(ts.sources)}`);
  assert(e.learn_due?.total_cards === 1 && e.learn_due?.due_count === 0
    && e.learn_due?.desired_retention === 0.9 && e.learn_due?.maximum_interval_days === 365,
    `learn_due=${JSON.stringify(e.learn_due)}`);
}

function checkLive(r) {
  const l = r.acc_edu_lm_1?.public_live ?? {};
  assert(l.date === RECEIPT_DATE, `public_live.date=${l.date}`);
  assert(l.base === "https://qicai.finddatatech.cloud", `public_live.base=${l.base}`);
  assert(l.learn_page?.status === 200 && l.learn_page?.title_present === true,
    `公网 /learn=${JSON.stringify(l.learn_page)}`);
  const ov = l.overview ?? {};
  assert(ov.status === 200 && ov.kp_count === 208 && ov.error_count === 46, `公网 overview=${JSON.stringify(ov)}`);
  assert(ov.rules_version === "lm-rules/v2" && ov.decay_half_life_days === 30.0, `公网 overview 规则=${ov.rules_version}/${ov.decay_half_life_days}`);
  assert(ov.set_cookie_http_only === true, "公网匿名 cookie 缺 HttpOnly");
  assert(!/[0-9a-f]{32}/.test(String(ov.set_cookie_header ?? "")), "回执泄漏了原始 32hex cookie 值");
  assert(String(ov.set_cookie_header ?? "").includes("edu_learner=<32hex>; HttpOnly"),
    `公网 cookie 属性=${ov.set_cookie_header}`);
  assert(l.plan?.status === 200 && ACTIONS.includes(l.plan?.action) && l.plan?.policy_version === "pp/v1",
    `公网 plan=${JSON.stringify(l.plan)}`);
  assert(l.attempt_correct_fast?.status === 200, `公网 attempt correct status=${l.attempt_correct_fast?.status}`);
  close(l.attempt_correct_fast?.attempt?.mastery, 0.6667, 1e-4, "公网 fast mastery");
  assert(l.attempt_correct_fast?.attempt?.slow === false && l.attempt_correct_fast?.attempt?.elapsed === 15.0,
    `公网 fast attempt=${JSON.stringify(l.attempt_correct_fast)}`);
  assert(l.attempt_wrong_with_error?.status === 200, `公网 wrong status=${l.attempt_wrong_with_error?.status}`);
  close(l.attempt_wrong_with_error?.mastery, 0.5, 1e-6, "公网 wrong mastery");
  assert(l.unknown_error_rejected?.status === 400 && l.unknown_error_rejected?.body?.error === "unknown_error_label",
    `公网 unknown error=${JSON.stringify(l.unknown_error_rejected)}`);
  assert(l.turn_breach?.status === 200 && l.turn_breach?.breached === true,
    `公网 turn breach=${JSON.stringify(l.turn_breach)}`);
  assert(/^[0-9a-f]{16}$/.test(String(l.turn_breach?.disclosure?.fingerprint ?? "")), "公网 turn breach 缺 fingerprint");
  assert(l.turn_clean?.status === 200 && l.turn_clean?.breached === false, `公网 turn clean=${JSON.stringify(l.turn_clean)}`);
  const after = l.after ?? {};
  assert(after.status === 200, `公网 after status=${after.status}`);
  close(after.mastery, 0.6, 1e-6, "公网 after.mastery");
  assert(after.evidence_count === 3 && after.correct === 2 && after.rules_version === "lm-rules/v2" && after.sources_len === 3,
    `公网 after=${JSON.stringify(after)}`);
  assert(after.state?.["lim.intro"]?.mastery === 0.6 && after.state?.["lim.intro"]?.evidence_count === 3,
    `公网 after.state=${JSON.stringify(after.state)}`);
}

function checkAudit(r) {
  const a = r.acc_edu_lm_1?.audit ?? {};
  assert(a.turn1_breached === true && a.turn2_breached === false, `audit breaches=${JSON.stringify(a)}`);
  assert(a.audit_total === 2 && a.audit_breaches === 1, `audit total/breaches=${a.audit_total}/${a.audit_breaches}`);
  assert(a.audit_policy_version === "pp/v1", `audit policy_version=${a.audit_policy_version}`);
  assert(a.session_export_has_audit === true, "Session.export() 未见 audit");
  assert(a.audit_persisted_tool === false, "audit 持久化边界与本包回执口径不一致（当前 MCP 面无 audit 导出工具）");
  assert(String(a.note ?? "").includes("进程内"), `audit.note=${a.note}`);
}

// 4 条诚实边界（4.1 身份与名册 / 4.2 审计持久化 / 4.3 Given 漂移 / 4.4 范围与故事 draft）：
// 把「未做」固化成判据，口径或边界被改写即具名报红。
function checkHonestBoundaries(r) {
  const lim = r.limitations;
  assert(Array.isArray(lim) && lim.length === 4,
    `limitations 条数=${Array.isArray(lim) ? lim.length : typeof lim}（应 4 条：身份 / 审计 / Given 漂移 / 范围与 draft）`);
  const findLim = (needle, label) => {
    const hit = lim.find((s) => typeof s === "string" && s.includes(needle));
    assert(hit, `limitations 缺 ${label}（找不到「${needle}」）`);
    return hit;
  };

  const idLim = findLim("Logto", "4.1 学生身份与教师名册边界");
  assert(idLim.includes("匿名 HttpOnly cookie") && idLim.includes("edu_learner")
    && idLim.includes("RBAC") && idLim.includes("名册") && idLim.includes("尚未实现"),
  `4.1 limitations 口径漂移：${idLim}`);
  assert(idLim.includes("docs/education/edu-learning.md") && idLim.includes("未做"),
    "4.1 limitations 缺文档依据 docs/education/edu-learning.md「未做」");
  const local = r.acc_edu_lm_1?.local_e2e ?? {};
  assert(local.anonymous_cookie_issued === true, "4.1 本地学生面未记录匿名 cookie");
  assert(/^[0-9a-f]{32}$/.test(String(local.teacher_learn_state_all?.learner ?? "")),
    "4.1 本地 learner_id 不是 32 位匿名 hex");
  assert(r.acc_edu_lm_1?.public_live?.overview?.set_cookie_http_only === true, "4.1 公网匿名 cookie 非 HttpOnly");

  const auditLim = findLim("Session.audit", "4.2 越界审计持久化边界");
  assert(auditLim.includes("进程内") && auditLim.includes("重启") && auditLim.includes("没有导出/落盘"),
    `4.2 limitations 口径漂移：${auditLim}`);
  const audit = r.acc_edu_lm_1?.audit ?? {};
  assert(audit.audit_persisted_tool === false, "4.2 audit.audit_persisted_tool 应为 false（MCP 面无导出/落盘工具）");
  assert(String(audit.note ?? "").includes("进程内") && String(audit.note ?? "").includes("未提供 audit 导出/落盘工具"),
    `4.2 audit.note 口径漂移：${audit.note}`);

  const driftLim = findLim("蓝图 v5", "4.3 蓝图 Given 快照漂移边界");
  for (const needle of ["7 工具", "38 知识点", "14 错因", "60 锚集", "8 工具", "208 点", "46 错因", "256 锚"]) {
    assert(driftLim.includes(needle), `4.3 limitations 缺漂移读数「${needle}」`);
  }

  const scopeLim = findLim("不改 fd-industry-data", "4.4 范围与故事 draft 边界");
  assert(scopeLim.includes("不把故事 status 改成 verified") && scopeLim.includes("保持 draft"),
    `4.4 limitations 口径漂移：${scopeLim}`);
}

// ── acc-edu-lm-2 校验 ────────────────────────────────────────────────────────
function checkExportEvidence(r) {
  const { exportDoc, evidence, artifacts } = loadArtifacts(r);
  assert(evidence.length === 4, `evidence.jsonl 行数=${evidence.length}（应 4）`);
  assert(evidence.length === artifacts.evidence.rows, "回执 artifacts.evidence.rows 与文件行数不一致");
  for (const [i, rec] of evidence.entries()) {
    assert(rec.kind === "attempt" && rec.kc === "lim.intro", `evidence[${i}] kind/kc=${rec.kind}/${rec.kc}`);
    assert(rec.rules === "lm-rules/v2", `evidence[${i}] rules=${rec.rules}`);
    assert(typeof rec.learner === "string" && rec.learner.length > 0, `evidence[${i}] 缺 learner`);
    assert(rec.digest === evidenceDigest(rec), `evidence[${i}] digest=${rec.digest}（复算 ${evidenceDigest(rec)}）`);
  }
  assert(evidence.some((x) => (x.meta ?? {}).error === "e.substitute_blind"), "evidence.jsonl 缺闭表错因 e.substitute_blind");
  assert(evidence[0].meta?.slow === false && evidence[0].meta?.elapsed === 15.0, "evidence[0] 缺慢答/用时元数据");
  assert(evidence[3].meta?.elapsed === 12.0, "evidence[3] 缺 MCP 作答用时元数据");

  const ex = r.acc_edu_lm_2?.export ?? {};
  assert(ex.rules_version === "lm-rules/v2", `export.rules_version=${ex.rules_version}`);
  assert(ex.evidence_count === 4 && ex.evidence_kinds?.length === 4 && ex.evidence_kinds.every((k) => k === "attempt"),
    `export evidence_count/kinds=${ex.evidence_count}/${JSON.stringify(ex.evidence_kinds)}`);
  assert(ex.error_label_persisted === true, "export 未持久化闭表错因标签");
  assert(ex.state?.["lim.intro"]?.mastery === 0.666667 && ex.state?.["lim.intro"]?.alpha === 4.0
    && ex.state?.["lim.intro"]?.beta === 2.0 && ex.state?.["lim.intro"]?.evidence_count === 4,
    `export.state=${JSON.stringify(ex.state)}`);
  assert(JSON.stringify(exportDoc.state) === JSON.stringify(ex.state), "回执 export.state 与 export.json 产物不一致");
  assert(exportDoc.rules_version === "lm-rules/v2" && exportDoc.evidence?.length === 4,
    "export.json 产物与回执口径不一致");
  assert(exportDoc.evidence.every((e, i) => e.kind === evidence[i].kind && e.kc === evidence[i].kc
    && e.correct === evidence[i].correct && e.at === evidence[i].at && e.source === evidence[i].source),
  "export.json evidence 与 evidence.jsonl 逐行不一致");
  assert(r.acc_edu_lm_2?.evidence_store?.format === "append-only JSONL",
    `evidence_store.format=${r.acc_edu_lm_2?.evidence_store?.format}`);
}

function checkReplay(r) {
  const { evidence } = loadArtifacts(r);
  const rep = r.acc_edu_lm_2?.replay ?? {};
  const events = evidence.map((e) => ({ ...e, digest: e.digest }));
  const maxAt = Math.max(...events.map((e) => e.at));
  const fixedAt = maxAt + 30 * 86400.0;
  close(rep.fixed_at, fixedAt, 1e-3, "replay.fixed_at");
  const forward = replayStates(events, fixedAt);
  const forward2 = replayStates(events, fixedAt);
  const reverse = replayStates([...events].reverse(), fixedAt);
  const noDecay = replayStates(events, null);
  const sig = stateSignature(forward);
  assert(sig === stateSignature(forward2), "JS 重放两次签名不一致");
  assert(sig === stateSignature(reverse), "JS 逆序重放签名不一致");
  assert(sig === rep.state_forward_sha256, `JS 重放签名=${sig}（回执记 ${rep.state_forward_sha256}）`);
  assert(rep.subprocess_matches === true && rep.subprocess_replay_sha256 === rep.state_forward_sha256,
    `跨进程重放不一致：${JSON.stringify({ sub: rep.subprocess_replay_sha256, main: rep.state_forward_sha256, ok: rep.subprocess_matches })}`);
  assert(rep.state_forward_twice_equal === true && rep.state_reverse_equal === true,
    "回执重放一致性布尔不为 true");
  assert(rep.fresh_store_export_equal === true, "新证据库重建导出未逐字段相等");
  assert(/^[0-9a-f]{64}$/.test(String(rep.export_state_sha256 ?? ""))
    && rep.export_state_sha256 === rep.fresh_store_state_sha256,
    `export_state_sha256=${rep.export_state_sha256} vs ${rep.fresh_store_state_sha256}`);
  assert(rep.evidence_count === 4, `replay.evidence_count=${rep.evidence_count}`);
  // 固定 at = 最后证据 + 30 天：半衰期后应回落到 0.625（alpha 2.5 / beta 1.5）
  close(forward["lim.intro"].alpha, 2.5, 1e-6, "固定 at alpha");
  close(forward["lim.intro"].beta, 1.5, 1e-6, "固定 at beta");
  close(rep.state_at_fixed_at?.["lim.intro"], 0.625, 1e-6, "replay.state_at_fixed_at");
  const noDecayMastery = noDecay["lim.intro"].alpha / (noDecay["lim.intro"].alpha + noDecay["lim.intro"].beta);
  close(noDecayMastery, 0.666667, 1e-6, "无衰减 mastery");
  close(rep.state_no_decay?.["lim.intro"], 0.666667, 1e-6, "replay.state_no_decay");

  // 负例：翻转第一条 attempt 的 correct 必须改变状态签名
  const mutated = events.map((e, i) => (i === 0 ? { ...e, correct: !e.correct } : e));
  const mutatedSig = stateSignature(replayStates(mutated, fixedAt));
  assert(mutatedSig !== sig, "翻转证据后状态签名未变化（重放判据失效）");
  assert(rep.mutated_changes_state === true && rep.mutated_state_sha256 === mutatedSig,
    `回执负例签名不一致：${rep.mutated_state_sha256} vs ${mutatedSig}`);
}

function checkSynthetic(r) {
  const { syntheticDoc } = loadArtifacts(r);
  const s = r.acc_edu_lm_2?.synthetic ?? {};
  const legacy = s.legacy_reading ?? {};
  assert(legacy.graph === "edu_learning/data/limits_graph.json (38 points, 14 errors)", `legacy.graph=${legacy.graph}`);
  close(legacy.per_version_mean?.["pp/v1"], 0.4683, 1e-4, "legacy pp/v1");
  close(legacy.per_version_mean?.give_answer_always, 0.4045, 1e-4, "legacy negative");
  close(legacy.expected_pp_v1, 0.4683, 1e-9, "legacy expected_pp_v1");
  close(legacy.expected_negative, 0.4045, 1e-9, "legacy expected_negative");
  assert(legacy.per_version_mean["pp/v1"] > legacy.per_version_mean.give_answer_always,
    "旧图 pp/v1 未高于负例臂");
  assert(JSON.stringify(legacy.per_version_mean) === JSON.stringify(syntheticDoc.legacy.per_version_mean),
    "回执 legacy 读数与 synthetic.json 产物不一致");

  const cur = s.current_default_reading ?? {};
  close(cur.per_version_mean?.["pp/v1"], 0.4694, 1e-4, "current pp/v1");
  close(cur.per_version_mean?.give_answer_always, 0.4055, 1e-4, "current negative");
  assert(cur.per_version_mean["pp/v1"] > cur.per_version_mean.give_answer_always,
    "当前默认图 pp/v1 未高于负例臂");
  assert(cur.deterministic === true, "合成读数 deterministic 不为 true");
  assert(String(cur.measurement ?? "").includes("不代表真人学习效果")
    && String(cur.measurement ?? "").includes("不得用于对外效果宣称"),
  `measurement 缺诚实边界：${cur.measurement}`);
  assert(JSON.stringify(cur.per_version_mean) === JSON.stringify(syntheticDoc.current_default.per_version_mean),
    "回执 current 读数与 synthetic.json 产物不一致");

  const abc = s.abc_evaluation ?? {};
  assert(abc.simulated === true, "A/B/C 对照 simulated 应为 true");
  assert(String(abc.simulated_bias_note ?? "").includes("偏差未排除"), `simulated_bias_note=${abc.simulated_bias_note}`);
  assert(abc.verdict === "descriptive_only", `A/B/C verdict=${abc.verdict}`);
  assert(String(abc.reason ?? "").includes("不构成效果宣称"), `A/B/C reason=${abc.reason}`);
  const cond = abc.conditions ?? {};
  for (const c of ["A_ai_throughout", "B_ai_then_withdrawn", "C_no_ai"]) {
    assert(typeof cond[c] === "number", `A/B/C 缺条件 ${c}`);
    assert(abc.samples?.[c] === 256, `A/B/C ${c} samples=${abc.samples?.[c]}（应 256=60 人工+196 候选锚）`);
  }
  assert(abc.config?.seed === 7 && abc.config?.base === 0.35 && abc.config?.ai_during === 0.45
    && abc.config?.ai_after === 0.1, `A/B/C config=${JSON.stringify(abc.config)}`);
  assert(abc.disclosure_calibration_all_match === true, "披露越界标定未全符合预期");
  assert(JSON.stringify(abc.conditions) === JSON.stringify(syntheticDoc.abc_evaluation.conditions)
    && abc.verdict === syntheticDoc.abc_evaluation.verdict,
  "回执 A/B/C 读数与 synthetic.json 产物不一致");

  const eff = s.action_effect_assumption ?? {};
  assert(eff.note?.includes("假设值") && eff.note?.includes("不外推"), `动作效果表说明=${eff.note}`);
  assert(eff.ACTION_EFFECT?.give_answer === 0.4 && eff.DURABLE_EFFECT?.give_answer === 0,
    `give_answer 假设值=${JSON.stringify(eff)}`);
  assert(eff.ACTION_EFFECT.give_answer === Math.max(...Object.values(eff.ACTION_EFFECT)),
    "give_answer 当期加成应为最高（假设表口径）");
  assert(eff.DURABLE_EFFECT.give_answer === Math.min(...Object.values(eff.DURABLE_EFFECT)),
    "give_answer 持久提升应为最低（假设表口径）");
  const honesty = s.honesty ?? {};
  assert(honesty.synthetic_only === true && honesty.not_real_student_gain === true, `honesty flags=${JSON.stringify(honesty)}`);
  assert(String(honesty.statement ?? "").includes("不换算成学生成绩提升")
    && String(honesty.statement ?? "").includes("真实数据标定前不外推"),
  `honesty.statement=${honesty.statement}`);
  assert(JSON.stringify(syntheticDoc.action_effect_assumption.ACTION_EFFECT) === JSON.stringify(eff.ACTION_EFFECT),
    "回执动作效果表与 synthetic.json 产物不一致");

  // 去掉诚实边界/改动读数应判红
  const tamperedLegacy = structuredClone(s);
  tamperedLegacy.legacy_reading.per_version_mean["pp/v1"] = 0.9;
  expectFail("legacy pp/v1 被改仍判通过", () => checkSynthetic({ ...r, acc_edu_lm_2: { ...r.acc_edu_lm_2, synthetic: tamperedLegacy } }));
  const noHonesty = structuredClone(s);
  noHonesty.honesty.statement = "学生成绩提升了";
  expectFail("诚实边界被删仍判通过", () => checkSynthetic({ ...r, acc_edu_lm_2: { ...r.acc_edu_lm_2, synthetic: noHonesty } }));
  const fakeSim = structuredClone(s);
  fakeSim.abc_evaluation.simulated = false;
  expectFail("A/B/C simulated=false 仍判通过", () => checkSynthetic({ ...r, acc_edu_lm_2: { ...r.acc_edu_lm_2, synthetic: fakeSim } }));
}

function checkDelete(r) {
  const d = r.acc_edu_lm_2?.delete ?? {};
  assert(d.deleted_rows === 4, `delete.deleted_rows=${d.deleted_rows}（应 4）`);
  assert(d.after_delete_evidence === 0, `delete 后 evidence=${d.after_delete_evidence}（应 0）`);
  assert(d.after_delete_state && Object.keys(d.after_delete_state).length === 0,
    `delete 后 state=${JSON.stringify(d.after_delete_state)}（应 {}）`);
}

const CHECKS = {
  [`${STORY}.acc-edu-lm-1`]: () => {
    const r = loadReceipt();
    loadArtifacts(r);
    checkTools(r);
    checkGraph(r);
    checkAction(r);
    checkLocalE2E(r);
    checkLive(r);
    checkAudit(r);
    checkHonestBoundaries(r);
    repoAnchors();

    // 负例自证：缺工具 / 直接写掌握度 / 越界不判 / 越界不审计 / 闭表外错因被接受 / 图错
    const noTool = structuredClone(r);
    noTool.acc_edu_lm_1.tools.listed = noTool.acc_edu_lm_1.tools.listed.filter((n) => n !== "learn_export");
    expectFail("缺 learn_export 工具仍判通过", () => checkTools(noTool));
    const setMastery = structuredClone(r);
    setMastery.acc_edu_lm_1.tools.listed.push("set_mastery");
    expectFail("出现 set_mastery 入口仍判通过", () => checkTools(setMastery));
    const noBreach = structuredClone(r);
    noBreach.acc_edu_lm_1.local_e2e.turn_breach.breached = false;
    expectFail("越界披露未判 breached 仍判通过", () => checkLocalE2E(noBreach));
    const noAudit = structuredClone(r);
    noAudit.acc_edu_lm_1.audit.audit_breaches = 0;
    expectFail("越界未写审计仍判通过", () => checkAudit(noAudit));
    const badError = structuredClone(r);
    badError.acc_edu_lm_1.local_e2e.unknown_error_rejected.error = "ok";
    expectFail("闭表外错因被接受仍判通过", () => checkLocalE2E(badError));
    const badGraph = structuredClone(r);
    badGraph.acc_edu_lm_1.graph.legacy.knowledge_points = 39;
    expectFail("legacy 图谱点数与蓝图 Given 不符仍判通过", () => checkGraph(badGraph));
    const badLive = structuredClone(r);
    badLive.acc_edu_lm_1.public_live.overview.set_cookie_http_only = false;
    expectFail("公网匿名 cookie 非 HttpOnly 仍判通过", () => checkLive(badLive));
    const badAction = structuredClone(r);
    badAction.acc_edu_lm_1.local_e2e.plan.action = "assign_homework";
    expectFail("策略闭集外动作仍判通过", () => checkAction(badAction));

    // 诚实边界负例自证：删 limitation / 声称审计落盘 / 匿名身份漂移 / 删 Given 漂移 / 故事标 verified
    const missingLim = structuredClone(r);
    missingLim.limitations.pop();
    expectFail("删掉一条诚实边界 limitation 仍判通过", () => checkHonestBoundaries(missingLim));
    const fakeAuditPersist = structuredClone(r);
    fakeAuditPersist.acc_edu_lm_1.audit.audit_persisted_tool = true;
    expectFail("声称越界审计已有落盘工具仍判通过", () => checkHonestBoundaries(fakeAuditPersist));
    const fakeIdentity = structuredClone(r);
    fakeIdentity.acc_edu_lm_1.public_live.overview.set_cookie_http_only = false;
    expectFail("匿名 cookie 口径漂移仍判通过", () => checkHonestBoundaries(fakeIdentity));
    const lostDrift = structuredClone(r);
    lostDrift.limitations = lostDrift.limitations.map((s) => (String(s).includes("蓝图 v5") ? "蓝图无漂移" : s));
    expectFail("蓝图 Given 漂移登记被删仍判通过", () => checkHonestBoundaries(lostDrift));
    const verifiedBp = loadBlueprint();
    verifiedBp.user_stories.find((s) => s.id === STORY).status = "verified";
    expectFail("故事被标成 verified 仍判通过", () => checkBlueprintStory(verifiedBp));

    return `7 工具（+learn_due）无 set_mastery；legacy 38/14/60 + current 208/46/256；` +
      `本地真实 MCP + /learn 端到端 mastery 0.6→0.666667（evidence_count 4, lm-rules/v2）；` +
      `公网 /learn 2026-12-28 实测同轮 mastery 0.6；闭表错因拒绝/接受、越界 breached+audit 1/2、` +
      `动作闭集 pp/v1；诚实边界 4 条判据锁定（匿名身份 / 进程内审计 / Given 漂移 / 故事 draft）；负例自证`;
  },

  [`${STORY}.acc-edu-lm-2`]: () => {
    const r = loadReceipt();
    loadArtifacts(r);
    checkExportEvidence(r);
    checkReplay(r);
    checkSynthetic(r);
    checkDelete(r);
    checkHonestBoundaries(r);
    repoAnchors();

    // 负例自证：证据 digest 篡改 / 重放签名漂移 / 翻转不改状态 / delete 后仍有残留
    const badReplay = structuredClone(r);
    badReplay.acc_edu_lm_2.replay.state_forward_sha256 = "f".repeat(64);
    expectFail("重放签名漂移仍判通过", () => checkReplay(badReplay));
    const badMut = structuredClone(r);
    badMut.acc_edu_lm_2.replay.mutated_changes_state = false;
    expectFail("翻转证据不改状态签名仍判通过", () => checkReplay(badMut));
    const badDelete = structuredClone(r);
    badDelete.acc_edu_lm_2.delete.after_delete_evidence = 1;
    expectFail("delete 后仍有证据残留仍判通过", () => checkDelete(badDelete));
    const badSub = structuredClone(r);
    badSub.acc_edu_lm_2.replay.subprocess_matches = false;
    expectFail("跨进程重放不一致仍判通过", () => checkReplay(badSub));
    const fakeScope = structuredClone(r);
    fakeScope.limitations = fakeScope.limitations.map((s) => (String(s).includes("不改 fd-industry-data") ? "故事已 verified" : s));
    expectFail("范围与故事 draft 边界被改仍判通过", () => checkHonestBoundaries(fakeScope));

    return `证据 4 条 JSONL digest 全复算一致；导出/重建导出逐字段相等（state sha ${r.acc_edu_lm_2.replay.export_state_sha256.slice(0, 12)}…）；` +
      `固定 at（+30 天）重放 0.625、无衰减 0.666667、逆序/跨进程同签名 ${r.acc_edu_lm_2.replay.state_forward_sha256.slice(0, 12)}…；` +
      `旧图 0.4683 vs 0.4045、当前 0.4694 vs 0.4055、A/B/C simulated descriptive_only；` +
      `动作效果表假设值不外推；learn_delete 清空 4 行；诚实边界 4 条判据锁定；负例自证`;
  },
};

function runOne(storyId, scenarioId) {
  const key = `${storyId}.${scenarioId}`;
  const fn = CHECKS[key];
  if (!fn) fail(`未知场景 ${key}（有：${Object.keys(CHECKS).join(", ")}）`);
  return fn();
}

if (all) {
  let failed = 0;
  for (const key of Object.keys(CHECKS)) {
    const [s, sc] = key.split(".");
    try {
      const detail = runOne(s, sc);
      console.log(`PASS ${key} — ${detail}`);
    } catch (err) {
      failed += 1;
      console.error(`FAIL ${key} — ${err?.message ?? err}`);
    }
  }
  process.exit(failed > 0 ? 1 : 0);
}

try {
  const detail = runOne(story, scenario);
  console.log(`PASS ${story}.${scenario} — ${detail}`);
} catch (err) {
  console.error(`FAIL ${story}.${scenario} — ${err?.message ?? err}`);
  process.exit(1);
}