#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// law-workbench 故事 us-lw-matter-workspace 场景判据（change: law-workbench-matter-workspace-evidence）。
// 真跑：加载兄弟仓 law-bench-internal 的真实工作台实现（src/workspace/store.py、
// extract.py、run.py，packs/legal/web/workspace.py（src/web/routes/workspace.py 兼容别名）
// 与 workspace_list/detail.html 模板），
// 以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由（/workspace、
// POST /workspace/matters、POST /workspace/{id}/materials 多选 files、POST /workspace/{id}/runs、
// GET /workspace/{id}、GET /api/workspace/matters/{id}），对新增事项/多份材料上传/
// review_table 运行落库/详情页审查表与摘要、空文本材料不编造审查条目逐条断言
// （不触网、不连库、不调真实 LLM）。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-law-workbench-matter-workspace.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) fail(msg); };

const MAT_A_NAME = "contract_a.txt";
const MAT_A_TEXT = "甲方应按约定支付货款。违约金为合同总额的 20%。\n依据《中华人民共和国民法典》第五百七十七条。";
const MAT_B_NAME = "contract_b.txt";
const MAT_B_TEXT = "乙方逾期交付的，应承担违约责任。\n合同解除条款需经双方书面同意。";
const QUESTIONS = ["核心结论", "法律依据", "风险等级"];
const SKILL_NAME = "合同风险审查";
const SKILL_PROMPT = "重点审查违约金与解除条款，并提示风险等级。";
const CITATION = "《中华人民共和国民法典》第五百七十七条";
const VERIFY_AS_OF = "2026-12-28";
const EMPTY_NAME = "empty.txt";
const EMPTY_CONTENT = "   \n\t";
const EMPTY_QUESTIONS = ["核心结论", "法律依据"];
const FABRICATED_SENTINEL = "不应被调用的模型回答";
const answerFor = (filename, question) => `结论[${filename}|${question}]：乙方应支付货款。依据${CITATION}`;

function lawBenchRepo() {
  const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
  const candidates = [
    process.env.LAW_BENCH_INTERNAL_ROOT,
    path.join(reposRoot, "law-bench-internal"),
    path.join(ROOT, "..", "law-bench-internal"),
    path.join(ROOT, "..", "..", "law-bench-internal"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(path.join(c, "src", "workspace", "run.py"))
      && existsSync(path.join(c, "src", "workspace", "store.py"))
      && (existsSync(path.join(c, "packs", "legal", "web", "workspace.py"))
        || existsSync(path.join(c, "src", "web", "routes", "workspace.py")))
      && existsSync(path.join(c, "src", "web", "templates", "workspace_detail.html"))) {
      return path.resolve(c);
    }
  }
  fail(`未找到兄弟仓 law-bench-internal（可设 LAW_BENCH_INTERNAL_ROOT；尝试过：${candidates.join(", ")}）`);
}

function runProbe(repo) {
  const probe = path.join(ROOT, "scripts", "law-workbench-matter-workspace-probe.py");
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
  fail(`无法运行事项工作台探针（${errors.join(" | ")}）`);
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

const CHECKS = {
  // ── acc-lw-matter-1：进入 /workspace 新建事项 → 多选 files 一次传 2 份材料 → 选技能跑 review_table → 详情页回看审查表与摘要 ──
  "us-lw-matter-workspace.acc-lw-matter-1": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-matter-1", `探针场景应为 acc-lw-matter-1，实为 ${payload.scenario}`);

    // 已登录进入 /workspace：200 + 新建事项表单
    const page = payload.page_list;
    assert(page.status_code === 200, `/workspace 应返回 200，实为 ${page.status_code}`);
    assert(String(page.content_type ?? "").toLowerCase().includes("text/html"),
      `/workspace 应为 text/html，实为 ${page.content_type}`);
    assert(page.heading_present === true, "/workspace 页面缺少「事项工作台」标题");
    assert(page.create_heading_present === true, "/workspace 缺少「新建事项」区");
    assert(page.create_form_action_present === true, "/workspace 缺少 action=/workspace/matters 的新建表单");
    assert(page.title_input_present === true, "/workspace 新建表单缺少 name=title 输入框");

    // 新建事项 → 303 → /workspace/{id}
    const create = payload.create_matter;
    assert(create.status_code === 303, `POST /workspace/matters 应返回 303，实为 ${create.status_code}`);
    assert(/^\/workspace\/mt_[0-9a-f]{16}$/.test(String(create.location ?? "")),
      `新建事项应 303 到 /workspace/mt_…，实为 ${create.location}`);
    const matterId = create.matter_id;
    assert(/^mt_[0-9a-f]{16}$/.test(String(matterId ?? "")), `事项 id 非法：${matterId}`);

    // 选技能：review_table 技能已建
    const skill = payload.skill;
    assert(skill.status_code === 200, `创建技能应返回 200，实为 ${skill.status_code}`);
    assert(/^sk_[0-9a-f]{16}$/.test(String(skill.id ?? "")), `技能 id 非法：${skill.id}`);
    assert(skill.name === SKILL_NAME, `技能名应为「${SKILL_NAME}」，实为 ${skill.name}`);
    assert(skill.kind === "review_table", `技能 kind 应为 review_table，实为 ${skill.kind}`);
    assert(skill.prompt === SKILL_PROMPT, `技能 prompt 不一致：${skill.prompt}`);

    // 一次上传 2 份材料：多选 files 字段
    const upload = payload.upload;
    assert(upload.status_code === 303, `POST /workspace/{id}/materials 应返回 303，实为 ${upload.status_code}`);
    assert(upload.location === `/workspace/${matterId}#materials`,
      `上传后应跳 /workspace/${matterId}#materials，实为 ${upload.location}`);
    const mats = upload.materials;
    assert(Array.isArray(mats) && mats.length === 2,
      `一次上传 2 份材料应落库 2 条，实为 ${mats?.length}`);
    const expectedMats = [
      { name: MAT_A_NAME, text: MAT_A_TEXT },
      { name: MAT_B_NAME, text: MAT_B_TEXT },
    ];
    assert(JSON.stringify(mats.map((m) => m.filename)) === JSON.stringify(expectedMats.map((m) => m.name)),
      `材料顺序/文件名应为 ${JSON.stringify(expectedMats.map((m) => m.name))}，实为 ${JSON.stringify(mats.map((m) => m.filename))}`);
    assert(new Set(mats.map((m) => m.id)).size === 2, "两份材料 id 应互不相同");
    for (let i = 0; i < expectedMats.length; i += 1) {
      const m = mats[i];
      const exp = expectedMats[i];
      assert(m.matter_id === matterId, `材料 ${m.filename} matter_id 应为 ${matterId}，实为 ${m.matter_id}`);
      assert(/^mm_[0-9a-f]{16}$/.test(String(m.id ?? "")), `材料 id 非法：${m.id}`);
      assert(m.text_status === "extracted", `材料 ${exp.name} 文本应 extracted，实为 ${m.text_status}`);
      assert(m.text === exp.text, `材料 ${exp.name} 抽取文本不一致`);
      assert(m.text_len === [...exp.text].length,
        `材料 ${exp.name} text_len 应为 ${[...exp.text].length}，实为 ${m.text_len}`);
      assert(m.size_bytes === Buffer.byteLength(exp.text, "utf8"),
        `材料 ${exp.name} size_bytes 应为 ${Buffer.byteLength(exp.text, "utf8")}，实为 ${m.size_bytes}`);
      assert(m.sha256 === sha256(exp.text),
        `材料 ${exp.name} sha256 应为 ${sha256(exp.text)}，实为 ${m.sha256}`);
      assert(m.content_type === "text/plain", `材料 ${exp.name} content_type 应为 text/plain，实为 ${m.content_type}`);
    }

    // 选技能发起 review_table 运行：2 份 × 3 问题 = 6 次模型调用，技能 prompt 注入每次提示词
    const rr = payload.run_request;
    assert(rr.status_code === 303, `POST /workspace/{id}/runs 应返回 303，实为 ${rr.status_code}`);
    assert(rr.location === `/workspace/${matterId}#runs`,
      `运行后应跳 /workspace/${matterId}#runs，实为 ${rr.location}`);
    assert(rr.llm_call_count === 6,
      `2 份材料 × 3 个问题应调用模型 6 次，实为 ${rr.llm_call_count}`);
    assert(rr.all_prompts_have_skill === true, "选中的技能 prompt 未注入 review_table 每个单元格的提示词");
    assert(rr.prompts_with_material_a === 3 && rr.prompts_with_material_b === 3,
      `每个问题应各带 3 次材料 A/B 上下文，实为 A=${rr.prompts_with_material_a} B=${rr.prompts_with_material_b}`);
    assert(JSON.stringify(rr.questions_seen) === JSON.stringify([...QUESTIONS].sort()),
      `提示词中问题应依次覆盖 ${JSON.stringify(QUESTIONS)}，实为 ${JSON.stringify(rr.questions_seen)}`);

    // 运行记录落库：1 条 review_table，result 2 行 × 3 格，逐条问题/结论/引证
    const dbAfter = payload.db_after;
    assert(dbAfter.matter && dbAfter.matter.material_count === 2 && dbAfter.matter.run_count === 1,
      `事项应汇总材料 2 份 / 运行 1 次，实为 ${JSON.stringify(dbAfter.matter)}`);
    assert(dbAfter.materials.length === 2, `库中应有 2 份材料，实为 ${dbAfter.materials.length}`);
    const runs = dbAfter.runs;
    assert(Array.isArray(runs) && runs.length === 1, `应落库 1 条运行记录，实为 ${runs?.length}`);
    const run = runs[0];
    assert(/^run_[0-9a-f]{16}$/.test(String(run.id ?? "")), `运行 id 非法：${run.id}`);
    assert(run.kind === "review_table", `运行 kind 应为 review_table，实为 ${run.kind}`);
    assert(run.status === "done", `运行状态应为 done，实为 ${run.status}`);
    assert(run.query === QUESTIONS.join("\n"), `运行 query 应为问题列表，实为 ${JSON.stringify(run.query)}`);
    const steps = Object.fromEntries((run.plan_steps ?? []).map((s) => [s.step, s]));
    assert(steps["读取材料"]?.detail === "2 份（问题 3 个，单元格 6）",
      `运行计划读取材料摘要不符：${JSON.stringify(steps["读取材料"])}`);
    assert(steps["逐材料逐问题审查"]?.detail === "全部完成",
      `运行计划审查步骤摘要不符：${JSON.stringify(steps["逐材料逐问题审查"])}`);
    assert(steps["引证核验"]?.detail === "共 1 条：ok 1 / warn 0 / fail 0 / unverified 0",
      `运行计划引证核验摘要不符：${JSON.stringify(steps["引证核验"])}`);
    const result = run.result ?? {};
    assert(JSON.stringify(result.questions) === JSON.stringify(QUESTIONS),
      `result.questions 应为 ${JSON.stringify(QUESTIONS)}，实为 ${JSON.stringify(result.questions)}`);
    assert(result.truncated === false, `2 份×3 问题不应截断，truncated=${result.truncated}`);
    assert(result.batch === false, `review_table result.batch 应为 false，实为 ${result.batch}`);
    const rows = result.rows ?? [];
    assert(rows.length === 2, `审查表应有 2 行（每份材料一行），实为 ${rows.length}`);
    assert(JSON.stringify(rows.map((r) => r.filename)) === JSON.stringify([MAT_A_NAME, MAT_B_NAME]),
      `审查表行材料应为 [${MAT_A_NAME}, ${MAT_B_NAME}]，实为 ${JSON.stringify(rows.map((r) => r.filename))}`);
    for (const row of rows) {
      assert(Array.isArray(row.cells) && row.cells.length === 3,
        `材料 ${row.filename} 应有 3 个问题单元格，实为 ${row.cells?.length}`);
      assert(JSON.stringify(row.cells.map((c) => c.question)) === JSON.stringify(QUESTIONS),
        `材料 ${row.filename} 问题列应为 ${JSON.stringify(QUESTIONS)}，实为 ${JSON.stringify(row.cells.map((c) => c.question))}`);
      for (const cell of row.cells) {
        const expected = answerFor(row.filename, cell.question);
        assert(cell.status === "ok", `(${row.filename}, ${cell.question}) 状态应为 ok，实为 ${cell.status}`);
        assert(cell.answer === expected,
          `(${row.filename}, ${cell.question}) 结论不符：${JSON.stringify(cell.answer)}`);
        assert(Array.isArray(cell.citations) && cell.citations.length === 1,
          `(${row.filename}, ${cell.question}) 应带 1 条引证核验，实为 ${cell.citations?.length}`);
        assert(cell.citations[0].citation === CITATION && cell.citations[0].verdict === "ok",
          `(${row.filename}, ${cell.question}) 引证核验不符：${JSON.stringify(cell.citations[0])}`);
      }
    }
    assert(Array.isArray(run.citations) && run.citations.length === 1,
      `相同引证去重后应留 1 条，实为 ${run.citations?.length}`);
    assert(run.citations[0].citation === CITATION && run.citations[0].verdict === "ok",
      `运行引证核验不符：${JSON.stringify(run.citations[0])}`);
    assert(run.citations[0].as_of === VERIFY_AS_OF,
      `引证核验 as_of 应为 ${VERIFY_AS_OF}，实为 ${run.citations[0].as_of}`);
    const cs = result.citation_summary ?? {};
    assert(cs.total === 1 && cs.ok === 1 && cs.warn === 0 && cs.fail === 0 && cs.unverified === 0,
      `citation_summary 应为 total1/ok1/warn0/fail0/unverified0，实为 ${JSON.stringify(cs)}`);

    // 事项详情页 200：展示审查表（逐条问题/结论）与摘要
    const detail = payload.detail;
    assert(detail.status_code === 200, `/workspace/${matterId} 应返回 200，实为 ${detail.status_code}`);
    assert(String(detail.content_type ?? "").toLowerCase().includes("text/html"),
      `事项详情页应为 text/html，实为 ${detail.content_type}`);
    assert(detail.title_present === true, "详情页缺少事项标题");
    assert(detail.cause_present === true, "详情页缺少案由");
    assert(detail.materials_heading_present === true, "详情页缺少「材料（2）」");
    assert(detail.filenames_present?.[MAT_A_NAME] === true && detail.filenames_present?.[MAT_B_NAME] === true,
      "详情页缺少上传的两份材料文件名");
    assert(detail.upload_input?.has_files_input === true && detail.upload_input?.has_multiple === true,
      "详情页上传表单必须提供多选 files 字段（name=\"files\" multiple）");
    assert(detail.runs_heading_present === true, "详情页缺少「运行记录（1）」");
    assert(detail.run_kind_present === true, "详情页运行记录未展示 review_table");
    assert(detail.table_header_present === true, "详情页缺少审查表表头「问题/结论/状态」");
    for (const q of QUESTIONS) {
      assert(detail.questions_in_html?.[q] === true, `详情页审查表缺少问题「${q}」`);
    }
    for (const row of rows) {
      for (const cell of row.cells) {
        const expected = answerFor(row.filename, cell.question);
        assert(detail.answers_in_html?.[expected] === true,
          `详情页审查表缺少 (${row.filename}, ${cell.question}) 的结论「${expected}」`);
      }
    }
    assert(Object.keys(detail.answers_in_html ?? {}).length === 6,
      `详情页审查表应覆盖 6 条（材料×问题）结论，实为 ${Object.keys(detail.answers_in_html ?? {}).length}`);
    assert(detail.summary_reading_present === true,
      "详情页缺少摘要：读取材料：2 份（问题 3 个，单元格 6）");
    assert(detail.summary_review_step_present === true,
      "详情页缺少摘要：逐材料逐问题审查：全部完成");
    assert(detail.summary_citation_present === true,
      "详情页缺少摘要：引证核验：共 1 条：ok 1 / warn 0 / fail 0 / unverified 0");
    assert(detail.citation_table_heading_present === true, "详情页缺少「引证核验（1 条）」表");
    assert(detail.citation_text_present === true, `详情页引证表缺少「${CITATION}」`);
    assert(detail.ok_badge_count >= 7,
      `详情页应展示 6 个单元格 ok + 1 条引证 ok（≥7），实为 ${detail.ok_badge_count}`);

    // API 回读与 /workspace 列表计数一致
    const api = payload.api_matter;
    assert(api.status_code === 200 && api.matter_id === matterId,
      `GET /api/workspace/matters/{id} 应返回 200 与同一事项，实为 ${api.status_code}/${api.matter_id}`);
    assert(api.materials_count === 2 && api.runs_count === 1,
      `API 回读应见 2 份材料 / 1 条运行，实为 ${api.materials_count}/${api.runs_count}`);
    assert(api.run_kind === "review_table" && api.run_rows_count === 2,
      `API 回读运行应为 review_table 且 2 行，实为 ${api.run_kind}/${api.run_rows_count}`);
    assert(payload.list_after?.status_code === 200 && payload.list_after?.title_present === true,
      "/workspace 列表应仍返回 200 并展示新建事项");
    assert(payload.list_after?.matter?.material_count === 2 && payload.list_after?.matter?.run_count === 1,
      `/workspace 列表计数应为材料 2 / 运行 1，实为 ${JSON.stringify(payload.list_after?.matter)}`);

    return "进入 /workspace 200 并新建事项（303 → /workspace/mt_…）；files 多选一次上传 2 份材料落库（extracted/sha256/size 一致）；选技能跑 review_table 落库 1 条（2 材料×3 问题=6 格，技能 prompt 注入 6 次，引证 ok）；详情页 200 展示 6 条问题/结论审查表与摘要（读取材料 2 份/问题 3 个/单元格 6；引证核验共 1 条 ok 1）";
  },

  // ── acc-lw-matter-2：抽取文本为空的材料发起审查 → 如实说明无文本可审查，不编造审查条目 ──
  "us-lw-matter-workspace.acc-lw-matter-2": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-matter-2", `探针场景应为 acc-lw-matter-2，实为 ${payload.scenario}`);
    assert(payload.page_list_status === 200, `/workspace 应返回 200，实为 ${payload.page_list_status}`);

    const create = payload.create_matter;
    assert(create.status_code === 303, `POST /workspace/matters 应返回 303，实为 ${create.status_code}`);
    assert(/^\/workspace\/mt_[0-9a-f]{16}$/.test(String(create.location ?? "")),
      `新建事项应 303 到 /workspace/mt_…，实为 ${create.location}`);
    const matterId = create.matter_id;

    // 上传空白文本材料 → 如实标 text_status=empty、text 为空（不编造内容）
    const upload = payload.upload;
    assert(upload.status_code === 303, `上传空文本材料应返回 303，实为 ${upload.status_code}`);
    assert(upload.location === `/workspace/${matterId}#materials`,
      `上传后应跳 /workspace/${matterId}#materials，实为 ${upload.location}`);
    const mats = upload.materials;
    assert(Array.isArray(mats) && mats.length === 1, `应落库 1 份材料，实为 ${mats?.length}`);
    const mat = mats[0];
    assert(mat.filename === EMPTY_NAME, `材料名应为 ${EMPTY_NAME}，实为 ${mat.filename}`);
    assert(mat.text_status === "empty", `空白文本应标 text_status=empty，实为 ${mat.text_status}`);
    assert(mat.text === null && mat.text_len === 0,
      `空文本材料不得编造 text：text=${JSON.stringify(mat.text)} text_len=${mat.text_len}`);
    assert(mat.size_bytes === Buffer.byteLength(EMPTY_CONTENT, "utf8"),
      `空文本 size_bytes 应为 ${Buffer.byteLength(EMPTY_CONTENT, "utf8")}，实为 ${mat.size_bytes}`);
    assert(mat.sha256 === sha256(EMPTY_CONTENT),
      `空文本 sha256 应为 ${sha256(EMPTY_CONTENT)}，实为 ${mat.sha256}`);

    // 对其发起 review_table 审查：不得调用模型编造任何结论
    const rr = payload.run_request;
    assert(rr.status_code === 303, `POST /workspace/{id}/runs 应返回 303，实为 ${rr.status_code}`);
    assert(rr.location === `/workspace/${matterId}#runs`,
      `运行后应跳 /workspace/${matterId}#runs，实为 ${rr.location}`);
    assert(rr.llm_call_count === 0,
      `空文本材料不得调用模型编造结论，实际调用 ${rr.llm_call_count} 次`);

    const dbAfter = payload.db_after;
    assert(dbAfter.materials.length === 1 && dbAfter.materials[0].text_status === "empty",
      "库中材料应保持 text_status=empty");
    const runs = dbAfter.runs;
    assert(Array.isArray(runs) && runs.length === 1, `应落库 1 条运行记录，实为 ${runs?.length}`);
    const run = runs[0];
    assert(run.kind === "review_table", `运行 kind 应为 review_table，实为 ${run.kind}`);
    assert(run.query === EMPTY_QUESTIONS.join("\n"),
      `运行 query 应为问题列表，实为 ${JSON.stringify(run.query)}`);
    const steps = Object.fromEntries((run.plan_steps ?? []).map((s) => [s.step, s]));
    assert(steps["读取材料"]?.detail === "1 份（问题 2 个，单元格 2）",
      `运行计划读取材料摘要不符：${JSON.stringify(steps["读取材料"])}`);
    assert(steps["引证核验"]?.detail === "共 0 条：ok 0 / warn 0 / fail 0 / unverified 0",
      `无文本材料不应产生引证，运行计划引证核验摘要为：${JSON.stringify(steps["引证核验"])}`);

    const result = run.result ?? {};
    assert(JSON.stringify(result.questions) === JSON.stringify(EMPTY_QUESTIONS),
      `result.questions 应为 ${JSON.stringify(EMPTY_QUESTIONS)}，实为 ${JSON.stringify(result.questions)}`);
    const rows = result.rows ?? [];
    assert(rows.length === 1, `空文本材料审查应生成 1 行说明，实为 ${rows.length}`);
    const row = rows[0];
    assert(row.filename === EMPTY_NAME && row.material_id === mat.id,
      `说明行应指向 ${EMPTY_NAME}/${mat.id}，实为 ${row.filename}/${row.material_id}`);
    assert(Array.isArray(row.cells) && row.cells.length === EMPTY_QUESTIONS.length,
      `应对 ${EMPTY_QUESTIONS.length} 个问题逐条给出说明，实为 ${row.cells?.length}`);
    for (let i = 0; i < EMPTY_QUESTIONS.length; i += 1) {
      const cell = row.cells[i];
      assert(cell.question === EMPTY_QUESTIONS[i],
        `单元格问题应为「${EMPTY_QUESTIONS[i]}」，实为「${cell.question}」`);
      assert(cell.answer === null || cell.answer === undefined,
        `不得为空文本材料编造结论：${JSON.stringify(cell.answer)}`);
      assert(cell.status === "unavailable",
        `空文本材料单元格状态应为 unavailable，实为 ${cell.status}`);
      assert(typeof cell.error === "string" && cell.error.includes("文本未抽取")
        && cell.error.includes("不能审查该材料"),
      `空文本说明应如实写明文本未抽取/不能审查，实为：${cell.error}`);
      assert(!String(cell.error ?? "").includes(FABRICATED_SENTINEL),
        "错误说明不得夹带编造内容");
      assert(!Array.isArray(cell.citations) || cell.citations.length === 0,
        `空文本材料不得产出引证，实为 ${cell.citations?.length}`);
    }
    assert(Array.isArray(run.citations) && run.citations.length === 0,
      `空文本材料运行不得产出引证，实为 ${run.citations?.length}`);
    const cs = result.citation_summary ?? {};
    assert(cs.total === 0 && cs.ok === 0 && cs.warn === 0 && cs.fail === 0 && cs.unverified === 0,
      `citation_summary 应全为 0，实为 ${JSON.stringify(cs)}`);
    assert(dbAfter.review_cells.length === 2
      && dbAfter.review_cells.every((c) => c.answer === null && c.status === "unavailable"),
    `逐条说明应全为 unavailable 且无结论：${JSON.stringify(dbAfter.review_cells)}`);
    const errors = dbAfter.error_texts ?? [];
    assert(errors.length === 1 && errors[0].includes("文本未抽取") && errors[0].includes("不能审查该材料"),
      `运行结果应统一如实说明无文本可审查，实为 ${JSON.stringify(errors)}`);

    // 详情页 200：如实展示空文本状态与不可审查说明，不出现编造答案
    const detail = payload.detail;
    assert(detail.status_code === 200, `/workspace/${matterId} 应返回 200，实为 ${detail.status_code}`);
    assert(String(detail.content_type ?? "").toLowerCase().includes("text/html"),
      `事项详情页应为 text/html，实为 ${detail.content_type}`);
    assert(detail.title_present === true, "详情页缺少事项标题");
    assert(detail.filename_present === true, `详情页缺少材料名 ${EMPTY_NAME}`);
    assert(detail.text_status_empty_present === true, "详情页未如实标出材料文本状态 empty");
    assert(detail.error_text_present === true, "详情页未展示「文本未抽取/不能审查该材料」说明");
    assert(detail.unavailable_badge_present === true, "详情页未展示 unavailable 状态标记");
    assert(detail.fabricated_answer_present === false, "详情页不得出现编造的审查结论");
    assert(detail.runs_heading_present === true, "详情页缺少「运行记录（1）」");

    const api = payload.api_matter;
    assert(api.status_code === 200 && api.matter_id === matterId,
      `GET /api/workspace/matters/{id} 应返回 200，实为 ${api.status_code}`);
    assert(api.materials_count === 1 && api.runs_count === 1,
      `API 回读应见 1 份材料 / 1 条运行，实为 ${api.materials_count}/${api.runs_count}`);

    return `空白文本材料标 text_status=empty（text=null，sha256/size 一致）；对其发起 review_table 零次模型调用，2 个问题单元格均 unavailable、answer=null 且 error 明示「${errors[0]}」；运行与详情页 200 如实展示说明、不编造审查条目/引证`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);