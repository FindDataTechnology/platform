#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// law-workbench 故事 us-lw-skills-builder 场景判据（change: law-workbench-skills-builder-evidence）。
// 真跑：加载兄弟仓 law-bench-internal 的真实工作台实现（src/workspace/packs.py 的
// SKILL_TEMPLATES / install_skill_template、src/workspace/store.py 的 skills 读写、
// src/web/routes/workspace.py 的 /skills 页面与 /skills/from-template、/skills/{id}/edit、
// /api/workspace/skill-templates 路由，以及 skills.html 模板），以最小 FastAPI 应用 +
// 内存假 DB 经 TestClient 走真实 HTTP 路由，对 6 个模板清单、模板安装幂等（不产生重名
// 技能）与 owner 编辑持久化 / 非 owner 拒绝逐条断言验收场景（不触网、不连库、不调真实 LLM）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-law-workbench-skills-builder.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) fail(msg); };

const EXPECTED_TEMPLATE_KEYS = [
  "contract_risk", "liquidated_damages", "labor_contract",
  "privacy_compliance", "loan_review", "evidence_check",
];
const EXPECTED_TEMPLATE_NAMES = [
  "合同风险审查", "违约金条款审查", "劳动合同审查",
  "个人信息合规审查", "借贷合同审查", "证据与引证核查",
];
const FIRST_TEMPLATE_KEY = "contract_risk";
const FIRST_TEMPLATE_NAME = "合同风险审查";

function lawBenchRepo() {
  const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
  const candidates = [
    process.env.LAW_BENCH_INTERNAL_ROOT,
    path.join(reposRoot, "law-bench-internal"),
    path.join(ROOT, "..", "law-bench-internal"),
    path.join(ROOT, "..", "..", "law-bench-internal"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(path.join(c, "src", "workspace", "packs.py"))
      && existsSync(path.join(c, "src", "workspace", "store.py"))
      && existsSync(path.join(c, "src", "web", "routes", "workspace.py"))
      && existsSync(path.join(c, "src", "web", "templates", "skills.html"))) {
      return path.resolve(c);
    }
  }
  fail(`未找到兄弟仓 law-bench-internal（可设 LAW_BENCH_INTERNAL_ROOT；尝试过：${candidates.join(", ")}）`);
}

function runProbe(repo, scenarioId) {
  const probe = path.join(ROOT, "scripts", "law-workbench-skills-builder-probe.py");
  const pythons = [
    process.env.LAW_BENCH_PYTHON,
    path.join(repo, ".venv", "bin", "python"),
    "/opt/homebrew/bin/python3.12",
    "/opt/homebrew/bin/python3",
    "python3.12",
    "python3",
    "/usr/local/bin/python3",
    "/usr/bin/python3",
  ].filter(Boolean);
  const errors = [];
  const tried = new Set();
  for (const py of pythons) {
    if (tried.has(py)) continue;
    tried.add(py);
    const out = spawnSync(py, ["-B", probe, repo, scenarioId], {
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    if (out.error || out.status !== 0) {
      errors.push(`${py}: ${(out.stderr || out.error?.message || out.stdout || "").trim().slice(0, 300)}`);
      continue;
    }
    try {
      const lines = String(out.stdout ?? "").trim().split("\n").filter(Boolean);
      return JSON.parse(lines[lines.length - 1]);
    } catch {
      errors.push(`${py}: 非 JSON 输出 ${String(out.stdout ?? "").slice(0, 200)}`);
    }
  }
  fail(`无法运行 Skills 模板探针（${errors.join(" | ")}）`);
}

function skillNames(skills) {
  return (skills ?? []).map((s) => s.name);
}

function assertSkillMatchesTemplate(skill, tpl, label) {
  assert(skill.name === tpl.name, `${label} 技能名应为「${tpl.name}」，实为 ${skill.name}`);
  assert(skill.description === tpl.description,
    `${label} 技能「${skill.name}」description 应与模板一致`);
  assert(skill.kind === tpl.kind, `${label} 技能「${skill.name}」kind 应为 ${tpl.kind}，实为 ${skill.kind}`);
  assert(skill.prompt === tpl.prompt, `${label} 技能「${skill.name}」prompt 应与模板一致`);
  assert(skill.owner === "alice", `${label} 技能「${skill.name}」owner 应为 alice，实为 ${skill.owner}`);
  assert(skill.shared === false, `${label} 技能「${skill.name}」shared 应为 false，实为 ${skill.shared}`);
  assert(/^sk_[0-9a-f]{16}$/.test(String(skill.id ?? "")), `${label} 技能 id 非法：${skill.id}`);
}

const CHECKS = {
  // ── acc-lw-skill-1：/skills 与 GET /api/workspace/skill-templates 列出 6 模板；from-template 安装幂等 ──
  "us-lw-skills-builder.acc-lw-skill-1": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo, "acc-lw-skill-1");
    assert(payload.scenario === "acc-lw-skill-1", `探针场景应为 acc-lw-skill-1，实为 ${payload.scenario}`);

    // 模板清单：6 个，key/name 按序，各带类型/说明/审阅要求
    const templates = payload.templates;
    assert(Array.isArray(templates) && templates.length === 6,
      `技能模板应有 6 个，实为 ${templates?.length}`);
    const tplKeys = templates.map((t) => t.key);
    assert(JSON.stringify(tplKeys) === JSON.stringify(EXPECTED_TEMPLATE_KEYS),
      `技能模板 key 应依次为 ${JSON.stringify(EXPECTED_TEMPLATE_KEYS)}，实为 ${JSON.stringify(tplKeys)}`);
    assert(JSON.stringify(templates.map((t) => t.name)) === JSON.stringify(EXPECTED_TEMPLATE_NAMES),
      `技能模板名应依次为 ${JSON.stringify(EXPECTED_TEMPLATE_NAMES)}，实为 ${JSON.stringify(templates.map((t) => t.name))}`);
    for (const t of templates) {
      assert(typeof t.description === "string" && t.description.length > 0, `模板 ${t.key} 缺少说明`);
      assert(typeof t.prompt === "string" && t.prompt.length > 10, `模板 ${t.key} 缺少审阅要求 prompt`);
      assert(t.kind === "review_table", `模板 ${t.key} 的 kind 应为 review_table，实为 ${t.kind}`);
    }

    // 入口 1：/skills 页面 200，列出 6 个模板及一键启用表单
    const page = payload.page_list;
    assert(page.status_code === 200, `/skills 应返回 200，实为 ${page.status_code}`);
    assert(String(page.content_type ?? "").toLowerCase().includes("text/html"),
      `/skills 应为 text/html，实为 ${page.content_type}`);
    assert(page.heading_present === true, "/skills 页面缺少「Skills Builder」标题");
    assert(page.template_heading_present === true,
      "/skills 页面缺少「技能模板库（6 个，一键启用）」标题");
    assert(Array.isArray(page.templates_rendered) && page.templates_rendered.length === 6,
      `/skills 应渲染 6 个模板，实为 ${page.templates_rendered?.length}`);
    for (const t of templates) {
      const rendered = page.templates_rendered.find((r) => r.key === t.key);
      assert(rendered, `/skills 页面未渲染模板 ${t.key}`);
      assert(rendered.name_in_html === true, `/skills 页面缺少模板名「${t.name}」`);
      assert(rendered.key_input_in_html === true,
        `/skills 页面缺少模板 ${t.key} 的 from-template 隐藏字段`);
      assert(rendered.form_action_present === true,
        "/skills 页面缺少 POST /skills/from-template 启用表单");
    }

    // 入口 2：GET /api/workspace/skill-templates 200，返回同样 6 个模板
    const api = payload.api_list;
    assert(api.status_code === 200,
      `GET /api/workspace/skill-templates 应返回 200，实为 ${api.status_code}`);
    assert(Array.isArray(api.templates) && api.templates.length === 6,
      `API 技能模板应有 6 个，实为 ${api.templates?.length}`);
    assert(JSON.stringify(api.templates.map((t) => t.key)) === JSON.stringify(EXPECTED_TEMPLATE_KEYS),
      `API 技能模板 key 顺序不符：${JSON.stringify(api.templates.map((t) => t.key))}`);
    for (const t of api.templates) {
      const def = templates.find((x) => x.key === t.key);
      assert(def, `API 模板 ${t.key} 不在模板定义中`);
      assert(t.name === def.name && t.kind === def.kind
        && t.description === def.description && t.prompt === def.prompt,
      `API 模板 ${t.key} 字段应与模板定义一致`);
    }

    const tpl = templates.find((t) => t.key === FIRST_TEMPLATE_KEY);
    assert(tpl && tpl.name === FIRST_TEMPLATE_NAME, "缺少 contract_risk 模板");

    // 首次 POST /skills/from-template：installed=1（303 → /skills?installed=1&skipped=0），落库 1 条
    const first = payload.install_first;
    assert(first.status_code === 303, `首次 from-template 应返回 303，实为 ${first.status_code}`);
    assert(first.location === "/skills?installed=1&skipped=0",
      `首次 from-template 应跳 /skills?installed=1&skipped=0，实为 ${first.location}`);
    assert(first.db_after.length === 1, `首次安装后应落库 1 个技能，实为 ${first.db_after.length}`);
    assertSkillMatchesTemplate(first.db_after[0], tpl, "首次安装技能");

    // 重复安装同一模板：幂等跳过（installed=0 skipped=1），不产生重名技能、id 不变
    const second = payload.install_second;
    assert(second.status_code === 303, `重复 from-template 应返回 303，实为 ${second.status_code}`);
    assert(second.location === "/skills?installed=0&skipped=1",
      `重复 from-template 应跳 /skills?installed=0&skipped=1，实为 ${second.location}`);
    assert(second.db_after.length === 1,
      `重复安装后技能仍应为 1 个（不得重复建同名技能），实为 ${second.db_after.length}`);
    assert(second.db_after[0].id === first.db_after[0].id,
      "重复安装不应新建或替换技能记录（技能 id 应保持不变）");
    assert(new Set(skillNames(second.db_after)).size === 1,
      `重复安装后出现同名技能重复：${JSON.stringify(skillNames(second.db_after))}`);

    // 安装后的 /skills 页面：提示横幅 + 技能列表展示已安装技能
    const pageAfter = payload.page_after_install;
    assert(pageAfter.status_code === 200, `安装后 /skills 应返回 200，实为 ${pageAfter.status_code}`);
    assert(pageAfter.installed_banner_present === true,
      "/skills 缺少「已启用 1 个技能（跳过已存在 0 个）」提示");
    assert(pageAfter.skills_heading_present === true, "/skills 缺少「技能（1）」区块");
    assert(pageAfter.installed_skill_id_in_html === true,
      `/skills 页面未展示已安装技能 id ${first.db_after[0].id}`);
    assert(pageAfter.installed_skill_name_in_html === true,
      `/skills 页面未展示已安装技能名「${FIRST_TEMPLATE_NAME}」`);

    // 未知模板：303 ?err=template，不落库
    const unknown = payload.install_unknown;
    assert(unknown.status_code === 303, `未知模板应返回 303，实为 ${unknown.status_code}`);
    assert(unknown.location === "/skills?err=template",
      `未知模板应跳 /skills?err=template，实为 ${unknown.location}`);
    assert(unknown.db_after.length === 1 && unknown.db_after[0].id === first.db_after[0].id,
      "未知模板不应创建或修改技能");

    return `/skills 与 GET /api/workspace/skill-templates 列出 6 模板（${tplKeys.join("/")}）；POST /skills/from-template 首次 303 installed=1&skipped=0 落库 1 条，重复 303 installed=0&skipped=1 幂等跳过不产生重名技能；未知模板 303 ?err=template 不落库`;
  },

  // ── acc-lw-skill-2：owner 编辑 303 /skills?updated=1 且持久化；非 owner 303 ?err=forbidden 不改技能 ──
  "us-lw-skills-builder.acc-lw-skill-2": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo, "acc-lw-skill-2");
    assert(payload.scenario === "acc-lw-skill-2", `探针场景应为 acc-lw-skill-2，实为 ${payload.scenario}`);

    // 前提：已存在一个 alice 名下的技能（经真实 POST /skills 创建）
    const create = payload.create;
    assert(create.status_code === 303, `POST /skills 应返回 303，实为 ${create.status_code}`);
    assert(create.location === "/skills", `POST /skills 应跳 /skills，实为 ${create.location}`);
    assert(create.db_after.length === 1, `应创建 1 个技能，实为 ${create.db_after.length}`);
    const created = create.db_after[0];
    assert(/^sk_[0-9a-f]{16}$/.test(String(created.id ?? "")), `技能 id 非法：${created.id}`);
    assert(created.name === "团队审查口径", `技能名应为「团队审查口径」，实为 ${created.name}`);
    assert(created.kind === "review_table", `技能 kind 应为 review_table，实为 ${created.kind}`);
    assert(created.owner === "alice", `技能 owner 应为 alice，实为 ${created.owner}`);
    assert(created.shared === false, `技能 shared 应为 false，实为 ${created.shared}`);
    assert(payload.skill_id === created.id, "探针 skill_id 与落库技能 id 不一致");

    const listPre = payload.list_pre;
    assert(listPre.status_code === 200, `GET /api/workspace/skills 应返回 200，实为 ${listPre.status_code}`);
    assert(Array.isArray(listPre.skills) && listPre.skills.length === 1
      && listPre.skills[0].id === created.id,
    "前提失败：GET /api/workspace/skills 未列出已存在的技能");

    // owner（alice）调 POST /skills/{id}/edit：303 /skills?updated=1 且编辑持久化
    const ownerEdit = payload.owner_edit;
    assert(ownerEdit.status_code === 303, `owner 编辑应返回 303，实为 ${ownerEdit.status_code}`);
    assert(ownerEdit.location === "/skills?updated=1",
      `owner 编辑应跳 /skills?updated=1，实为 ${ownerEdit.location}`);
    assert(ownerEdit.db_after.length === 1, `编辑后技能仍应为 1 个，实为 ${ownerEdit.db_after.length}`);
    const updated = ownerEdit.db_after[0];
    assert(updated.id === created.id, "编辑不应改变技能 id");
    assert(updated.name === "团队审查口径 v2", `技能名应更新为「团队审查口径 v2」，实为 ${updated.name}`);
    assert(updated.description === "更新后的口径",
      `技能说明应更新为「更新后的口径」，实为 ${updated.description}`);
    assert(updated.kind === "verify", `技能 kind 应更新为 verify，实为 ${updated.kind}`);
    assert(updated.prompt === "重点检查违约金与解除条款",
      `技能 prompt 应更新为「重点检查违约金与解除条款」，实为 ${updated.prompt}`);
    assert(updated.shared === true, `技能 shared 应更新为 true，实为 ${updated.shared}`);
    assert(updated.owner === "alice", `技能 owner 应保持 alice，实为 ${updated.owner}`);

    // 持久化回读：GET /api/workspace/skills 与 /skills?updated=1 页面反映更新后的值
    const listAfter = payload.list_after;
    assert(listAfter.status_code === 200, `编辑后 GET /api/workspace/skills 应返回 200，实为 ${listAfter.status_code}`);
    assert(Array.isArray(listAfter.skills) && listAfter.skills.length === 1,
      `编辑后技能列表应为 1 条，实为 ${listAfter.skills?.length}`);
    const readBack = listAfter.skills[0];
    assert(readBack.id === created.id, "API 回读技能 id 不一致");
    assert(readBack.name === "团队审查口径 v2" && readBack.description === "更新后的口径"
      && readBack.kind === "verify" && readBack.prompt === "重点检查违约金与解除条款"
      && readBack.shared === true,
    `编辑未持久化：API 回读为 ${JSON.stringify(readBack)}`);
    const pageUpdated = payload.page_updated;
    assert(pageUpdated.status_code === 200, `GET /skills?updated=1 应返回 200，实为 ${pageUpdated.status_code}`);
    assert(pageUpdated.updated_banner_present === true, "/skills?updated=1 缺少「已保存修改。」提示");
    assert(pageUpdated.updated_name_in_html === true, "/skills 页面未展示更新后的技能名");
    assert(pageUpdated.updated_description_in_html === true, "/skills 页面未展示更新后的技能说明");

    // 非 owner（bob）调同一路由：303 ?err=forbidden，技能不被修改
    const nonowner = payload.nonowner_edit;
    assert(nonowner.status_code === 303, `非 owner 编辑应返回 303，实为 ${nonowner.status_code}`);
    assert(nonowner.location === "/skills?err=forbidden",
      `非 owner 编辑应跳 /skills?err=forbidden，实为 ${nonowner.location}`);
    assert(nonowner.db_after.length === 1, `非 owner 编辑后技能仍应为 1 个，实为 ${nonowner.db_after.length}`);
    assert(JSON.stringify(nonowner.db_after) === JSON.stringify(ownerEdit.db_after),
      `非 owner 编辑不应修改技能：${JSON.stringify(nonowner.db_after)}`);

    return `owner 调 POST /skills/${created.id}/edit 收到 303 /skills?updated=1，名称/说明/类型/prompt/shared 持久化且 API 与页面回读一致；非 owner（bob）调同一路由收到 303 /skills?err=forbidden，技能未被修改`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);