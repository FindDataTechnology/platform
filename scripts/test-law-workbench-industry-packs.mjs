#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// law-workbench 故事 us-lw-industry-packs 场景判据（change: law-workbench-industry-packs-evidence）。
// 真跑：加载兄弟仓 law-bench-internal 的真实工作台实现（src/workspace/packs.py 的
// INDUSTRY_PACKS / install_pack / create_pack_matter、src/web/routes/workspace.py 的
// /packs 页面与 /api/workspace/packs 路由），以最小 FastAPI 应用 + 内存假 DB 经 TestClient
// 走真实 HTTP 路由，对 6 个行业包清单、安装幂等与一键建事项+行业技能逐条断言验收场景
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
if (!story || !scenario) { console.error("usage: node scripts/test-law-workbench-industry-packs.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) fail(msg); };

const EXPECTED_PACK_KEYS = ["construction", "ecommerce", "education", "medical", "hr", "finance"];
const CONSTRUCTION_SKILL_NAMES = ["施工合同审查", "工程价款结算审查", "工期索赔研究"];
const CONSTRUCTION_NAME = "建筑工程施工";
const CONSTRUCTION_CAUSE = "建设工程施工合同纠纷";
const CONSTRUCTION_DEFAULT_TITLE = "建筑工程施工·新事项";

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
  const probe = path.join(ROOT, "scripts", "law-workbench-industry-packs-probe.py");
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
  fail(`无法运行行业包探针（${errors.join(" | ")}）`);
}

function skillNames(skills) {
  return (skills ?? []).map((s) => s.name);
}

function assertConstructionSkills(skills, expectedDefs, label) {
  assert(Array.isArray(skills) && skills.length === 3, `${label} 应有 3 个技能，实为 ${skills?.length}`);
  assert(JSON.stringify(skillNames(skills)) === JSON.stringify(CONSTRUCTION_SKILL_NAMES),
    `${label} 技能名应依次为 ${JSON.stringify(CONSTRUCTION_SKILL_NAMES)}，实为 ${JSON.stringify(skillNames(skills))}`);
  const uniqueNames = new Set(skillNames(skills));
  assert(uniqueNames.size === skills.length, `${label} 出现同名技能重复：${JSON.stringify(skillNames(skills))}`);
  for (const s of skills) {
    const def = expectedDefs.find((d) => d.name === s.name);
    assert(def, `${label} 技能「${s.name}」不在行业包定义中`);
    assert(s.kind === def.kind, `${label} 技能「${s.name}」kind 应为 ${def.kind}，实为 ${s.kind}`);
    assert(s.description === def.description,
      `${label} 技能「${s.name}」description 应与行业包定义一致`);
    assert(s.prompt === def.prompt, `${label} 技能「${s.name}」prompt 应与行业包定义一致`);
    assert(s.owner === "alice", `${label} 技能「${s.name}」owner 应为 alice，实为 ${s.owner}`);
    assert(s.shared === false, `${label} 技能「${s.name}」shared 应为 false，实为 ${s.shared}`);
    assert(typeof s.id === "string" && /^sk_[0-9a-f]{16}$/.test(s.id),
      `${label} 技能「${s.name}」id 非法：${s.id}`);
  }
}

const CHECKS = {
  // ── acc-lw-indpack-1：/packs 与 GET /api/workspace/packs 列出 6 包；construction 安装两次幂等 ──
  "us-lw-industry-packs.acc-lw-indpack-1": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-indpack-1", `探针场景应为 acc-lw-indpack-1，实为 ${payload.scenario}`);

    // 页面 /packs：200，列出 6 个行业包及各自详情入口
    const page = payload.page_list;
    assert(page.status_code === 200, `/packs 应返回 200，实为 ${page.status_code}`);
    assert(String(page.content_type ?? "").toLowerCase().includes("text/html"),
      `/packs 应为 text/html，实为 ${page.content_type}`);
    assert(page.heading_present === true, "/packs 页面缺少「垂直行业包」标题");
    const expectedLinks = EXPECTED_PACK_KEYS.map((k) => `/packs/${k}`);
    assert(JSON.stringify(page.pack_links) === JSON.stringify(expectedLinks),
      `/packs 行业包入口应为 ${JSON.stringify(expectedLinks)}，实为 ${JSON.stringify(page.pack_links)}`);
    assert(Array.isArray(page.packs_rendered) && page.packs_rendered.length === 6,
      `/packs 应渲染 6 个行业包，实为 ${page.packs_rendered?.length}`);

    // JSON API：6 个行业包按序，各带名称/说明/案由/审查问题/行业技能
    const api = payload.api_list;
    assert(api.status_code === 200, `GET /api/workspace/packs 应返回 200，实为 ${api.status_code}`);
    const packs = api.packs;
    assert(Array.isArray(packs), "GET /api/workspace/packs 响应缺少 packs 数组");
    assert(packs.length === 6, `行业包应有 6 个，实为 ${packs.length}`);
    const apiKeys = packs.map((p) => p.key);
    assert(JSON.stringify(apiKeys) === JSON.stringify(EXPECTED_PACK_KEYS),
      `行业包 key 应依次为 ${JSON.stringify(EXPECTED_PACK_KEYS)}，实为 ${JSON.stringify(apiKeys)}`);
    for (const p of packs) {
      assert(typeof p.name === "string" && p.name.length > 0, `行业包 ${p.key} 缺少名称`);
      assert(typeof p.description === "string" && p.description.length > 0,
        `行业包 ${p.key} 缺少说明`);
      assert(Array.isArray(p.causes) && p.causes.length > 0, `行业包 ${p.key} 缺少案由 causes`);
      assert(Array.isArray(p.questions) && p.questions.length > 0,
        `行业包 ${p.key} 缺少默认审查问题 questions`);
      assert(Array.isArray(p.skills) && p.skills.length >= 2,
        `行业包 ${p.key} 行业技能应不少于 2 个，实为 ${p.skills?.length}`);
      for (const s of p.skills) {
        assert(typeof s.name === "string" && s.name.length > 0, `行业包 ${p.key} 有技能缺少 name`);
        assert(["review_table", "research", "verify"].includes(s.kind),
          `行业包 ${p.key} 技能「${s.name}」kind 非法：${s.kind}`);
        assert(typeof s.description === "string" && s.description.length > 0,
          `行业包 ${p.key} 技能「${s.name}」缺少 description`);
        assert(typeof s.prompt === "string" && s.prompt.length > 10,
          `行业包 ${p.key} 技能「${s.name}」缺少 prompt`);
      }
      const rendered = page.packs_rendered.find((r) => r.key === p.key);
      assert(rendered, `/packs 页面未渲染行业包 ${p.key}`);
      assert(rendered.name_in_html === true, `/packs 页面缺少行业包名「${p.name}」`);
      assert(rendered.description_in_html === true, `/packs 页面缺少「${p.name}」说明`);
      assert(rendered.detail_link_in_html === true, `/packs 页面缺少 /packs/${p.key} 入口`);
      const badge = `${p.skills.length} 个技能`;
      assert(rendered.skill_badge === badge,
        `/packs 行业包 ${p.key} 应显示「${badge}」，实为 ${JSON.stringify(rendered.skill_badge)}`);
    }
    const construction = packs.find((p) => p.key === "construction");
    assert(construction, "行业包列表缺少 construction");
    assert(construction.name === CONSTRUCTION_NAME,
      `construction 名称应为「${CONSTRUCTION_NAME}」，实为 ${construction.name}`);
    assert(JSON.stringify(construction.causes) === JSON.stringify([
      "建设工程施工合同纠纷", "建设工程分包合同纠纷", "建设工程价款优先受偿权纠纷",
    ]), `construction causes 不符：${JSON.stringify(construction.causes)}`);
    assertConstructionSkills(
      payload.install_first.body?.installed ?? [],
      construction.skills, "首次安装响应",
    );

    // 第一次安装：installed=3 skipped=0，3 个技能按行业包定义落库
    const first = payload.install_first;
    assert(first.status_code === 200, `首次安装应返回 200，实为 ${first.status_code}`);
    assert(first.body?.pack?.key === "construction",
      `首次安装响应 pack.key 应为 construction，实为 ${first.body?.pack?.key}`);
    assert(first.body?.installed?.length === 3,
      `首次安装 installed 应为 3，实为 ${first.body?.installed?.length}`);
    assert(Array.isArray(first.body?.skipped) && first.body.skipped.length === 0,
      `首次安装 skipped 应为 0，实为 ${JSON.stringify(first.body?.skipped)}`);
    assertConstructionSkills(first.body.installed, construction.skills, "首次安装技能");
    assert(first.db_after.skills.length === 3, `首次安装后应落库 3 个技能，实为 ${first.db_after.skills.length}`);
    assertConstructionSkills(first.db_after.skills, construction.skills, "首次安装落库技能");
    assert(new Set(first.db_after.skills.map((s) => s.id)).size === 3,
      "首次安装落库技能 id 应互不相同");

    // 第二次安装：幂等 installed=0 skipped=3，不新增同名技能
    const second = payload.install_second;
    assert(second.status_code === 200, `第二次安装应返回 200，实为 ${second.status_code}`);
    assert(Array.isArray(second.body?.installed) && second.body.installed.length === 0,
      `第二次安装 installed 应为 0，实为 ${JSON.stringify(second.body?.installed)}`);
    assert(Array.isArray(second.body?.skipped) && second.body.skipped.length === 3,
      `第二次安装 skipped 应为 3，实为 ${JSON.stringify(second.body?.skipped)}`);
    assert(JSON.stringify(second.body.skipped) === JSON.stringify(CONSTRUCTION_SKILL_NAMES),
      `第二次安装 skipped 应为 ${JSON.stringify(CONSTRUCTION_SKILL_NAMES)}，实为 ${JSON.stringify(second.body.skipped)}`);
    assert(second.db_after.skills.length === 3,
      `第二次安装后技能仍应为 3 个（不得重复建同名技能），实为 ${second.db_after.skills.length}`);
    assert(JSON.stringify(second.db_after.skills.map((s) => s.id))
      === JSON.stringify(first.db_after.skills.map((s) => s.id)),
    "第二次安装不应新建或替换技能记录（技能 id 应保持不变）");
    assert(new Set(second.db_after.skills.map((s) => s.name)).size === 3,
      `第二次安装后出现同名技能重复：${JSON.stringify(skillNames(second.db_after.skills))}`);

    // 未知行业包：404 且不落库
    assert(payload.install_unknown.status_code === 404,
      `未知行业包安装应返回 404，实为 ${payload.install_unknown.status_code}`);
    assert(payload.install_unknown.db_after.skills.length === 3,
      "未知行业包安装不应创建技能");

    return `GET /packs 与 /api/workspace/packs 列出 6 包（${apiKeys.join("/")}）；construction 首次 install installed=3 skipped=0，第二次 installed=0 skipped=3 且不重复建同名技能；未知包 404 不落库`;
  },

  // ── acc-lw-indpack-2：construction 一键建事项并预置行业技能，/packs/construction 200 ──
  "us-lw-industry-packs.acc-lw-indpack-2": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-indpack-2", `探针场景应为 acc-lw-indpack-2，实为 ${payload.scenario}`);

    // 前提：行业包 construction 可见（列表 API 含之，详情页 200）
    const visible = payload.pack_visible;
    assert(visible.list_status === 200, `前提失败：GET /api/workspace/packs 应返回 200，实为 ${visible.list_status}`);
    assert(visible.api_has_construction === true, "前提失败：API 行业包列表缺 construction");
    assert(visible.api_construction_name === CONSTRUCTION_NAME,
      `前提失败：construction 名称应为「${CONSTRUCTION_NAME}」，实为 ${visible.api_construction_name}`);
    assert(visible.detail_pre_status === 200,
      `前提失败：/packs/construction 应返回 200，实为 ${visible.detail_pre_status}`);
    assert(visible.detail_pre_name_present === true,
      "前提失败：/packs/construction 页面未展示「建筑工程施工」");

    const def = payload.pack_definition;
    assert(def.key === "construction" && def.name === CONSTRUCTION_NAME, "construction 行业包定义缺失");
    assert(def.causes[0] === CONSTRUCTION_CAUSE,
      `construction 首个案由应为「${CONSTRUCTION_CAUSE}」，实为 ${JSON.stringify(def.causes[0])}`);
    assert(JSON.stringify(skillNames(def.skills)) === JSON.stringify(CONSTRUCTION_SKILL_NAMES),
      `construction 行业技能应为 ${JSON.stringify(CONSTRUCTION_SKILL_NAMES)}，实为 ${JSON.stringify(skillNames(def.skills))}`);

    // 预置对应行业技能（安装行业包）：installed=3
    const install = payload.install_pre;
    assert(install.status_code === 200, `安装 construction 应返回 200，实为 ${install.status_code}`);
    assert(install.body?.installed?.length === 3,
      `安装 construction 应 installed=3，实为 ${install.body?.installed?.length}`);
    assert(install.body?.skipped?.length === 0,
      `首次安装 construction skipped 应为 0，实为 ${JSON.stringify(install.body?.skipped)}`);

    // 主场景：POST /api/workspace/packs/construction/matters → 建事项
    const post = payload.post_matter;
    assert(post.status_code === 200, `POST /api/workspace/packs/construction/matters 应返回 200，实为 ${post.status_code}`);
    const body = post.body;
    assert(body && typeof body === "object", "POST matters 响应体不是 JSON 对象");
    assert(/^mt_[0-9a-f]{16}$/.test(String(body.id ?? "")), `事项 id 非法：${body.id}`);
    assert(body.title === CONSTRUCTION_DEFAULT_TITLE,
      `事项默认标题应为「${CONSTRUCTION_DEFAULT_TITLE}」，实为 ${JSON.stringify(body.title)}`);
    assert(body.cause === CONSTRUCTION_CAUSE,
      `事项 cause 应为「${CONSTRUCTION_CAUSE}」，实为 ${JSON.stringify(body.cause)}`);
    assert(body.owner === "alice", `事项 owner 应为 alice，实为 ${JSON.stringify(body.owner)}`);

    // 落库：1 个事项 + 3 个行业技能（与行业包定义一致，owner=alice，无同名重复）
    const dbAfter = post.db_after;
    assert(dbAfter.matters.length === 1, `应创建 1 个事项，实为 ${dbAfter.matters.length}`);
    assert(dbAfter.matters[0].id === body.id, "落库事项 id 与响应不一致");
    assert(dbAfter.matters[0].title === body.title && dbAfter.matters[0].cause === body.cause,
      "落库事项 title/cause 与响应不一致");
    assert(dbAfter.matters[0].owner === "alice", "落库事项 owner 应为 alice");
    assertConstructionSkills(dbAfter.skills, def.skills, "建事项后预置技能");

    // 打开 /packs/construction：200 且展示行业专属技能（名称/类型/说明/审阅要求）
    const detail = payload.detail;
    assert(detail.status_code === 200, `/packs/construction 应返回 200，实为 ${detail.status_code}`);
    assert(String(detail.content_type ?? "").toLowerCase().includes("text/html"),
      `/packs/construction 应为 text/html，实为 ${detail.content_type}`);
    assert(detail.name_present === true, `/packs/construction 缺少行业包名「${CONSTRUCTION_NAME}」`);
    assert(detail.description_present === true, "/packs/construction 缺少行业包说明");
    assert(detail.causes_text_present === true, "/packs/construction 缺少常用案由");
    assert(detail.questions_text_present === true, "/packs/construction 缺少默认审查问题");
    assert(detail.skill_heading_present === true,
      "/packs/construction 应展示「行业专属技能（3）」");
    assert(Array.isArray(detail.skills) && detail.skills.length === 3,
      `/packs/construction 应展示 3 个行业技能，实为 ${detail.skills?.length}`);
    for (const s of detail.skills) {
      assert(s.name_in_html === true, `/packs/construction 缺少技能名「${s.name}」`);
      assert(s.kind_in_html === true, `/packs/construction 缺少「${s.name}」类型 ${s.kind}`);
      assert(s.description_in_html === true, `/packs/construction 缺少「${s.name}」说明`);
      assert(s.prompt_in_html === true, `/packs/construction 缺少「${s.name}」审阅要求`);
    }

    // 未知行业包：POST matters → 404 且不落库
    assert(payload.post_unknown.status_code === 404,
      `未知行业包 POST matters 应返回 404，实为 ${payload.post_unknown.status_code}`);
    assert(payload.post_unknown.db_after.matters.length === 1
      && payload.post_unknown.db_after.skills.length === 3,
    "未知行业包不应创建事项或技能");

    // 页面表单入口：POST /packs/construction/matters → 303 跳事项页
    const form = payload.form_post;
    assert(form.status_code === 303, `POST /packs/construction/matters 应返回 303，实为 ${form.status_code}`);
    const loc = String(form.location ?? "");
    assert(/^\/workspace\/mt_[0-9a-f]{16}$/.test(loc),
      `表单入口应 303 到 /workspace/{matter}，实为 ${loc}`);
    const formMatterId = loc.split("/workspace/")[1];
    assert(form.db_after.matters.length === 2,
      `表单入口应再创建 1 个事项，实为 ${form.db_after.matters.length}`);
    const formMatter = form.db_after.matters.find((m) => m.id === formMatterId);
    assert(formMatter, `表单入口跳转的事项 ${formMatterId} 未落库`);
    assert(formMatter.title === "我的施工项目",
      `表单入口应沿用提交标题「我的施工项目」，实为 ${formMatter.title}`);
    assert(formMatter.cause === CONSTRUCTION_CAUSE,
      `表单入口事项 cause 应为「${CONSTRUCTION_CAUSE}」，实为 ${formMatter.cause}`);
    assert(form.db_after.skills.length === 3,
      `表单入口后行业技能仍应为 3 个，实为 ${form.db_after.skills.length}`);
    assert(new Set(form.db_after.skills.map((s) => s.name)).size === 3,
      "表单入口后出现同名技能重复");

    return `POST /api/workspace/packs/construction/matters 200 → 事项「${body.title}」cause=${body.cause} + 预置 construction 3 个行业技能；/packs/construction 200 展示 3 个专属技能；未知包 404 不落库；表单入口 303 跳 ${loc}`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);