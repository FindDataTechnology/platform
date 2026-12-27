#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// law-workbench 故事 us-lw-compliance-selfcheck 场景判据（change: law-workbench-compliance-evidence）。
// 真跑：加载兄弟仓 law-bench-internal 的真实工作台实现（src/workspace/packs.py 的
// COMPLIANCE_MODULES / create_compliance_matter、src/web/routes/workspace.py 的 /compliance
// 页面与 /api/workspace/compliance 路由），以最小 FastAPI 应用 + 内存假 DB 经 TestClient
// 走真实 HTTP 路由，对合规自查清单与一键建事项+预置技能逐条断言验收场景
// （不触网、不连库、不调真实 LLM）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-law-workbench-compliance.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) fail(msg); };

const EXPECTED_MODULE_KEYS = ["labor", "data", "contract", "anticorruption", "ip", "advertising"];
const LABOR_CAUSE = "合规自查·劳动用工";
const LABOR_SKILL_NAME = "合规自查·劳动用工";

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
      && existsSync(path.join(c, "src", "web", "routes", "workspace.py"))) {
      return path.resolve(c);
    }
  }
  fail(`未找到兄弟仓 law-bench-internal（可设 LAW_BENCH_INTERNAL_ROOT；尝试过：${candidates.join(", ")}）`);
}

function runProbe(repo) {
  const probe = path.join(ROOT, "scripts", "law-workbench-compliance-probe.py");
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
    const out = spawnSync(py, ["-B", probe, repo, scenario], {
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
  fail(`无法运行合规自查探针（${errors.join(" | ")}）`);
}

function isStatuteBasis(basis) {
  return typeof basis === "string" && basis.includes("《") && basis.includes("条");
}

const CHECKS = {
  // ── acc-lw-comp-1：/compliance 与 /api/workspace/compliance 列出 6 模块；/compliance/labor 200 + 6 项带法条依据 ──
  "us-lw-compliance-selfcheck.acc-lw-comp-1": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-comp-1", `探针场景应为 acc-lw-comp-1，实为 ${payload.scenario}`);

    // 页面 /compliance：200，列出 6 个模块及各自清单入口
    const page = payload.page_list;
    assert(page.status_code === 200, `/compliance 应返回 200，实为 ${page.status_code}`);
    assert(String(page.content_type ?? "").toLowerCase().includes("text/html"),
      `/compliance 应为 text/html，实为 ${page.content_type}`);
    assert(page.heading_present === true, "/compliance 页面缺少「企业合规自查」标题");
    const expectedLinks = EXPECTED_MODULE_KEYS.map((k) => `/compliance/${k}`);
    assert(JSON.stringify(page.module_links) === JSON.stringify(expectedLinks),
      `/compliance 模块入口应为 ${JSON.stringify(expectedLinks)}，实为 ${JSON.stringify(page.module_links)}`);
    assert(Array.isArray(page.modules_rendered) && page.modules_rendered.length === 6,
      `/compliance 应渲染 6 个模块，实为 ${page.modules_rendered?.length}`);

    // JSON API：6 模块按序，每模块带名称/说明/自查项，每项带要求与法条依据
    const api = payload.api_list;
    assert(api.status_code === 200, `GET /api/workspace/compliance 应返回 200，实为 ${api.status_code}`);
    const modules = api.body?.modules;
    assert(Array.isArray(modules), "GET /api/workspace/compliance 响应缺少 modules 数组");
    assert(modules.length === 6, `合规模块应有 6 个，实为 ${modules.length}`);
    const apiKeys = modules.map((m) => m.key);
    assert(JSON.stringify(apiKeys) === JSON.stringify(EXPECTED_MODULE_KEYS),
      `合规模块 key 应依次为 ${JSON.stringify(EXPECTED_MODULE_KEYS)}，实为 ${JSON.stringify(apiKeys)}`);
    for (const m of modules) {
      assert(typeof m.name === "string" && m.name.length > 0, `模块 ${m.key} 缺少名称`);
      assert(typeof m.description === "string" && m.description.length > 0, `模块 ${m.key} 缺少说明`);
      assert(Array.isArray(m.items) && m.items.length >= 4,
        `模块 ${m.key} 自查项应不少于 4 项，实为 ${m.items?.length}`);
      for (const it of m.items) {
        assert(typeof it.title === "string" && it.title.length > 0, `模块 ${m.key} 有自查项缺少 title`);
        assert(typeof it.requirement === "string" && it.requirement.length > 0,
          `模块 ${m.key}「${it.title}」缺少 requirement`);
        assert(typeof it.basis === "string" && it.basis.length > 0,
          `模块 ${m.key}「${it.title}」缺少法条依据 basis`);
      }
      const rendered = page.modules_rendered.find((r) => r.key === m.key);
      assert(rendered, `/compliance 页面未渲染模块 ${m.key}`);
      assert(rendered.name_in_html === true, `/compliance 页面缺少模块名「${m.name}」`);
      assert(rendered.detail_link_in_html === true, `/compliance 页面缺少 /compliance/${m.key} 入口`);
      const badge = `${m.items.length} 项检查`;
      assert(rendered.item_badge === badge,
        `/compliance 模块 ${m.key} 应显示「${badge}」，实为 ${JSON.stringify(rendered.item_badge)}`);
    }

    // labor 模块：6 项自查项，每项带法条依据（《…》第X条），详情页逐项渲染
    const labor = modules.find((m) => m.key === "labor");
    assert(labor, "合规模块缺少 labor");
    assert(labor.items.length === 6, `labor 模块应含 6 项自查项，实为 ${labor.items.length}`);
    for (const it of labor.items) {
      assert(isStatuteBasis(it.basis), `labor「${it.title}」basis 非法条依据：${it.basis}`);
    }
    const detail = payload.detail;
    assert(detail.status_code === 200, `/compliance/labor 应返回 200，实为 ${detail.status_code}`);
    assert(String(detail.content_type ?? "").toLowerCase().includes("text/html"),
      `/compliance/labor 应为 text/html，实为 ${detail.content_type}`);
    assert(detail.name === "劳动用工" && detail.name_in_html === true,
      `/compliance/labor 应展示模块名「劳动用工」，实为 ${detail.name}/${detail.name_in_html}`);
    assert(detail.checklist_heading_present === true,
      `/compliance/labor 应展示「自查清单（6 项）」`);
    assert(Array.isArray(detail.items) && detail.items.length === 6,
      `/compliance/labor 应含 6 项自查项，实为 ${detail.items?.length}`);
    for (const it of detail.items) {
      assert(isStatuteBasis(it.basis), `labor「${it.title}」basis 非法条依据：${it.basis}`);
      assert(it.title_in_html === true, `/compliance/labor 页面缺少自查项「${it.title}」`);
      assert(it.requirement_in_html === true, `/compliance/labor 页面缺少「${it.title}」要求文本`);
      assert(it.basis_in_html === true, `/compliance/labor 页面缺少「${it.title}」法条依据「${it.basis}」`);
    }
    assert(payload.unknown_module_status === 404,
      `未知合规模块应返回 404，实为 ${payload.unknown_module_status}`);

    return `/compliance 200 列出 6 模块（${apiKeys.join("/")}），/compliance/labor 200 含 6 项自查项且每项带法条依据并逐项渲染；未知模块 404`;
  },

  // ── acc-lw-comp-2：POST /api/workspace/compliance/labor/matters → cause=合规自查·劳动用工 + 预置清单技能 ──
  "us-lw-compliance-selfcheck.acc-lw-comp-2": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-comp-2", `探针场景应为 acc-lw-comp-2，实为 ${payload.scenario}`);

    // 前提：模块 labor 可见（页面 200 且 API 列表含 labor 6 项）
    const visible = payload.module_visible;
    assert(visible.detail_status === 200, `前提失败：/compliance/labor 应返回 200，实为 ${visible.detail_status}`);
    assert(visible.api_status === 200, `前提失败：GET /api/workspace/compliance 应返回 200，实为 ${visible.api_status}`);
    assert(visible.api_has_labor === true, "前提失败：API 合规模块列表缺 labor");
    assert(visible.api_labor_items_count === 6,
      `前提失败：labor 模块应有 6 项自查项，实为 ${visible.api_labor_items_count}`);
    assert(visible.detail_labor_title_present === true, "前提失败：/compliance/labor 页面未展示「劳动用工」");

    const checklist = payload.labor_checklist;
    assert(Array.isArray(checklist) && checklist.length === 6,
      `labor 清单应有 6 项，实为 ${checklist?.length}`);

    // 主场景：POST /api/workspace/compliance/labor/matters
    const post = payload.post_matter;
    assert(post.status_code === 200, `POST /api/workspace/compliance/labor/matters 应返回 200，实为 ${post.status_code}`);
    const body = post.body;
    assert(body && typeof body === "object", "POST 响应体不是 JSON 对象");
    assert(body.matter?.cause === LABOR_CAUSE,
      `事项 cause 应为「${LABOR_CAUSE}」，实为 ${JSON.stringify(body.matter?.cause)}`);
    assert(body.matter?.title === LABOR_CAUSE,
      `事项默认标题应为「${LABOR_CAUSE}」，实为 ${JSON.stringify(body.matter?.title)}`);
    assert(body.matter?.owner === "alice",
      `事项 owner 应为 alice，实为 ${JSON.stringify(body.matter?.owner)}`);
    assert(body.skill?.name === LABOR_SKILL_NAME,
      `预置技能名应为「${LABOR_SKILL_NAME}」，实为 ${JSON.stringify(body.skill?.name)}`);
    assert(body.skill?.kind === "review_table",
      `预置技能 kind 应为 review_table，实为 ${JSON.stringify(body.skill?.kind)}`);
    assert(body.skill?.owner === "alice",
      `预置技能 owner 应为 alice，实为 ${JSON.stringify(body.skill?.owner)}`);
    assert(body.skill?.shared === false,
      `预置技能 shared 应为 false，实为 ${JSON.stringify(body.skill?.shared)}`);

    // 预置技能 prompt 含该模块清单（6 项逐项：标题+要求+法条依据）
    const prompt = String(body.skill?.prompt ?? "");
    assert(prompt.startsWith("按以下合规清单逐项审查材料"),
      `预置技能 prompt 开头应说明按合规清单逐项审查，实为：${prompt.slice(0, 60)}`);
    checklist.forEach((it, i) => {
      const line = `${i + 1}. ${it.title}：${it.requirement}（依据：${it.basis}）`;
      assert(prompt.includes(line), `预置技能 prompt 缺少第 ${i + 1} 项清单行：${line}`);
      assert(prompt.includes(it.basis), `预置技能 prompt 缺少「${it.title}」法条依据：${it.basis}`);
    });

    // 真落库（假 DB 走真实 store SQL 形状）：事项 + 技能各 1 条，cause/name/prompt 与响应一致
    const dbAfter = post.db_after;
    assert(dbAfter.matters.length === 1, `应创建 1 个事项，实为 ${dbAfter.matters.length}`);
    assert(dbAfter.matters[0].id === body.matter.id, "落库事项 id 与响应不一致");
    assert(dbAfter.matters[0].cause === LABOR_CAUSE,
      `落库事项 cause 应为「${LABOR_CAUSE}」，实为 ${dbAfter.matters[0].cause}`);
    assert(dbAfter.skills.length === 1, `应预置 1 个技能，实为 ${dbAfter.skills.length}`);
    assert(dbAfter.skills[0].id === body.skill.id, "落库技能 id 与响应不一致");
    assert(dbAfter.skills[0].name === LABOR_SKILL_NAME,
      `落库技能名应为「${LABOR_SKILL_NAME}」，实为 ${dbAfter.skills[0].name}`);
    assert(dbAfter.skills[0].prompt === prompt, "落库技能 prompt 与响应不一致");

    // 未知模块：404 且不落库
    assert(payload.post_unknown.status_code === 404,
      `未知合规模块 POST 应返回 404，实为 ${payload.post_unknown.status_code}`);
    assert(payload.post_unknown.db_after.matters.length === 1
      && payload.post_unknown.db_after.skills.length === 1,
      "未知合规模块不应创建事项或技能");

    // 页面表单入口：POST /compliance/labor/matters → 303 跳事项页并预选技能
    const form = payload.form_post;
    assert(form.status_code === 303, `POST /compliance/labor/matters 应返回 303，实为 ${form.status_code}`);
    const loc = String(form.location ?? "");
    assert(/^\/workspace\/mt_[0-9a-f]+\?skill=sk_[0-9a-f]+#run$/.test(loc),
      `表单入口应 303 到 /workspace/{matter}?skill={skill}#run，实为 ${loc}`);
    const formMatterId = loc.split("/workspace/")[1].split("?")[0];
    const formSkillId = loc.split("?skill=")[1].split("#")[0];
    assert(form.db_after.matters.length === 2, `表单入口应再创建 1 个事项，实为 ${form.db_after.matters.length}`);
    const formMatter = form.db_after.matters.find((m) => m.id === formMatterId);
    assert(formMatter, `表单入口跳转的事项 ${formMatterId} 未落库`);
    assert(formMatter.title === "劳动用工专项自查",
      `表单入口应沿用提交标题「劳动用工专项自查」，实为 ${formMatter.title}`);
    assert(formMatter.cause === LABOR_CAUSE,
      `表单入口事项 cause 应为「${LABOR_CAUSE}」，实为 ${formMatter.cause}`);
    const formSkill = form.db_after.skills.find((s) => s.id === formSkillId);
    assert(formSkill, `表单入口跳转的技能 ${formSkillId} 未落库`);
    assert(formSkill.name === LABOR_SKILL_NAME && formSkill.owner === "alice",
      `表单入口预置技能应为 alice 的「${LABOR_SKILL_NAME}」，实为 ${formSkill.owner}/${formSkill.name}`);
    for (const it of checklist) {
      assert(formSkill.prompt.includes(it.basis), `表单入口技能 prompt 缺少「${it.title}」依据：${it.basis}`);
    }

    return `POST /api/workspace/compliance/labor/matters 200 → 事项 cause=${body.matter.cause} + 技能「${body.skill.name}」（prompt 含 labor 6 项清单及法条依据）；未知模块 404 不落库；表单入口 303 跳 ${loc}`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);