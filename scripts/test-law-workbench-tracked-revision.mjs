#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// law-workbench 故事 us-lw-tracked-revision 场景判据（change: law-workbench-tracked-revision-evidence）。
// 真跑：加载兄弟仓 law-bench-internal 的真实工作台实现（src/workspace/revisions.py、store.py、
// run.py 与 src/web/routes/workspace.py），以内存假 DB 驱动真实路由 api_run 与 workspace_export
// 的 fmt=docx-rev 导出与 404 分支，对修订稿 docx 的原文段落保留、w:ins 修订（author=良律工作台）、
// 首段 comments 批注、「【修订·法律依据】」与引证核验表、指定 material_id 选材，以及无运行/
// 无材料 404 说明原因且不输出伪造修订稿逐条断言（不触网、不连库、不调真实 LLM）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-law-workbench-tracked-revision.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) fail(msg); };

const REVISION_AUTHOR = "良律工作台";
const REVISION_INITIALS = "律";
const CITATION_OK = "《中华人民共和国民法典》第五百七十七条";
const CITATION_WARN = "《中华人民共和国行政处罚法》第三十七条";
const TABLE_HEADER = ["引证", "判定", "状态", "说明"];
const DOCX_MEDIA = "wordprocessingml.document";

function lawBenchRepo() {
  const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
  const candidates = [
    process.env.LAW_BENCH_INTERNAL_ROOT,
    path.join(reposRoot, "law-bench-internal"),
    path.join(ROOT, "..", "law-bench-internal"),
    path.join(ROOT, "..", "..", "law-bench-internal"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(path.join(c, "src", "workspace", "revisions.py"))
      && existsSync(path.join(c, "src", "workspace", "store.py"))
      && existsSync(path.join(c, "src", "workspace", "run.py"))
      && existsSync(path.join(c, "src", "web", "routes", "workspace.py"))) {
      return path.resolve(c);
    }
  }
  fail(`未找到兄弟仓 law-bench-internal（可设 LAW_BENCH_INTERNAL_ROOT；尝试过：${candidates.join(", ")}）`);
}

function runProbe(repo) {
  const probe = path.join(ROOT, "scripts", "law-workbench-tracked-revision-probe.py");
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
  fail(`无法运行 Word 修订稿探针（${errors.join(" | ")}）`);
}

function assertDocxBox(label, docx) {
  assert(docx.status_code === 200, `${label} fmt=docx-rev 应返回 200，实为 ${docx.status_code}`);
  assert(String(docx.content_type ?? "").includes(DOCX_MEDIA),
    `${label} Content-Type 应含 ${DOCX_MEDIA}，实为 ${docx.content_type}`);
  assert(String(docx.content_disposition ?? "").includes(".docx"),
    `${label} Content-Disposition 应带 .docx 附件名，实为 ${docx.content_disposition}`);
  assert(String(docx.content_disposition ?? "").includes("revisions.docx"),
    `${label} 附件名应为 revisions.docx，实为 ${docx.content_disposition}`);
  assert(docx.is_zip === true && docx.has_document_xml === true,
    `${label} 响应应为合法 docx（含 word/document.xml）：is_zip=${docx.is_zip} has_document_xml=${docx.has_document_xml}`);
  assert(docx.has_comments_xml === true,
    `${label} docx 应含 word/comments.xml 批注部件，实际部件：${JSON.stringify(docx.names)}`);
  assert(Number(docx.body_bytes) > 0, `${label} docx 响应正文不能为空`);
}

function findCitationTable(docx) {
  const tables = docx.tables ?? [];
  return tables.find((rows) => Array.isArray(rows?.[0])
    && JSON.stringify(rows[0]) === JSON.stringify(TABLE_HEADER)) ?? null;
}

function assertCitationTable(label, docx) {
  const table = findCitationTable(docx);
  assert(table, `${label} 修订稿应含表头为「${TABLE_HEADER.join(",")}」的引证核验表；实际表格：${JSON.stringify(docx.tables)}`);
  assert(table.length === 3,
    `${label} 引证核验表应为 1 表头 + 2 条引证（ok/warn），实为 ${table.length} 行：${JSON.stringify(table)}`);
  const byVerdict = new Map(table.slice(1).map((r) => [r[1], r]));
  const ok = byVerdict.get("ok");
  assert(ok && ok[0] === CITATION_OK && ok[2] === "有效" && ok[3] === "现行有效",
    `${label} 引证核验表应含 ok 行「${CITATION_OK} / 有效 / 现行有效」，实为 ${JSON.stringify(ok)}`);
  const warn = byVerdict.get("warn");
  assert(warn && warn[0] === CITATION_WARN && warn[2] === "需复核" && warn[3] === "条号待人工复核",
    `${label} 引证核验表应含 warn 行「${CITATION_WARN} / 需复核 / 条号待人工复核」，实为 ${JSON.stringify(warn)}`);
  assert((docx.normal_paragraph_texts ?? []).includes("引证核验"),
    `${label} 修订稿应有「引证核验」段落标题`);
}

function assertTrackedInsertions(label, docx, expectedFilename) {
  const insertions = docx.tracked_insertions ?? [];
  assert(insertions.length === 2,
    `${label} 应有 2 条 w:ins 修订插入（核心结论/法律依据），实为 ${insertions.length}: ${JSON.stringify(insertions)}`);
  assert(JSON.stringify(docx.tracked_paragraph_texts) === JSON.stringify(insertions.map((i) => i.text)),
    `${label} tracked_paragraph_texts 应与 w:ins 文本一致`);
  for (const ins of insertions) {
    assert(ins.author === REVISION_AUTHOR,
      `${label} w:ins 的 author 应为「${REVISION_AUTHOR}」，实为 ${JSON.stringify(ins.author)}`);
    assert(typeof ins.id === "string" && ins.id.length > 0 && typeof ins.date === "string"
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(ins.date),
      `${label} w:ins 应带 w:id 与 ISO 时间 w:date，实为 ${JSON.stringify(ins)}`);
  }
  const law = insertions.find((ins) => ins.text.startsWith("【修订·法律依据】"));
  assert(law, `${label} 应含以「【修订·法律依据】」开头的 w:ins 修订，实际：${JSON.stringify(insertions.map((i) => i.text))}`);
  assert(law.text.includes(CITATION_OK) && law.text.includes(CITATION_WARN),
    `${label}「【修订·法律依据】」应带引证内容，实为 ${JSON.stringify(law.text)}`);
  assert(law.text.includes(expectedFilename),
    `${label}「【修订·法律依据】」应针对所选材料「${expectedFilename}」，实为 ${JSON.stringify(law.text)}`);
  const core = insertions.find((ins) => ins.text.startsWith("【修订·核心结论】"));
  assert(core && core.text.includes("应于验收后 30 日内支付货款") && core.text.includes(expectedFilename),
    `${label} 应含针对「${expectedFilename}」的【修订·核心结论】w:ins，实为 ${JSON.stringify(core)}`);
}

function assertFirstParagraphComment(label, docx, expectedFirstLine, expectedFilename) {
  const comments = docx.comments ?? [];
  assert(comments.length === 1, `${label} 应有且仅有 1 条 comments 批注，实为 ${comments.length}: ${JSON.stringify(comments)}`);
  const comment = comments[0];
  assert(comment.author === REVISION_AUTHOR,
    `${label} 批注 author 应为「${REVISION_AUTHOR}」，实为 ${JSON.stringify(comment.author)}`);
  assert(comment.initials === REVISION_INITIALS,
    `${label} 批注 initials 应为「${REVISION_INITIALS}」，实为 ${JSON.stringify(comment.initials)}`);
  assert(comment.text.includes("【核心结论】") && comment.text.includes("【法律依据】"),
    `${label} 批注应包含两个审查问题的结论，实为 ${JSON.stringify(comment.text)}`);
  assert(comment.text.includes("应于验收后 30 日内支付货款") && comment.text.includes(CITATION_WARN),
    `${label} 批注应包含审查回答内容，实为 ${JSON.stringify(comment.text)}`);
  assert(comment.text.includes(expectedFilename),
    `${label} 批注应针对所选材料「${expectedFilename}」，实为 ${JSON.stringify(comment.text)}`);
  const anchors = docx.comment_anchors ?? {};
  assert(Number(anchors.range_start) >= 1 && Number(anchors.reference) >= 1,
    `${label} document.xml 应有 commentRangeStart 与 commentReference 锚点，实为 ${JSON.stringify(anchors)}`);
  const anchored = docx.comment_range_paragraph_texts ?? [];
  assert(JSON.stringify(anchored) === JSON.stringify([expectedFirstLine]),
    `${label} 批注应挂在原文首段「${expectedFirstLine}」上，实为 ${JSON.stringify(anchored)}`);
}

const CHECKS = {
  // ── acc-lw-docx-1：有运行且有材料 → fmt=docx-rev 200 docx，含 w:ins 修订、comments 批注与引证核验表；可带 material_id 选材 ──
  "us-lw-tracked-revision.acc-lw-docx-1": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-docx-1", `探针场景应为 acc-lw-docx-1，实为 ${payload.scenario}`);

    const run = payload.run ?? {};
    assert(run.kind === "review_table" && run.status === "done",
      `前置运行应为 review_table/done，实为 ${run.kind}/${run.status}`);
    assert(JSON.stringify(run.questions) === JSON.stringify(["核心结论", "法律依据"]),
      `前置运行问题应为 核心结论/法律依据，实为 ${JSON.stringify(run.questions)}`);
    assert(run.rows === 3, `前置运行应覆盖 3 份材料（含 1 份扫描件），实为 ${run.rows}`);
    assert(Array.isArray(run.citations) && run.citations.length === 2
      && run.citations.some((c) => c.verdict === "ok" && c.citation === CITATION_OK)
      && run.citations.some((c) => c.verdict === "warn" && c.citation === CITATION_WARN),
    `前置运行引证应为 ok+warn 共 2 条，实为 ${JSON.stringify(run.citations)}`);

    const aName = payload.materials.a_name;
    const bName = payload.materials.b_name;
    const aLines = payload.materials.a_lines ?? [];
    const bLines = payload.materials.b_lines ?? [];

    // 默认导出（不带 material_id）：跳过 unavailable 扫描件，选第一份可抽取文本的材料「买卖合同.txt」。
    const def = payload.default_export;
    assertDocxBox("默认导出", def);
    assert(def.full_text.includes(`材料：${aName}`),
      `默认导出应选中第一份可抽取文本材料「${aName}」，头部实为未包含该材料名`);
    assert(!def.full_text.includes(bName),
      `默认导出不应混入其他材料「${bName}」的内容`);
    for (const line of aLines) {
      assert((def.normal_paragraph_texts ?? []).includes(line),
        `默认导出应保留原文段落「${line}」（非修订插入）`);
      assert(!(def.tracked_insertions ?? []).some((ins) => ins.text === line),
        `原文段落「${line}」不应被改写成 w:ins 修订`);
    }
    assertTrackedInsertions("默认导出", def, aName);
    assertFirstParagraphComment("默认导出", def, aLines[0], aName);
    assertCitationTable("默认导出", def);

    // 指定 material_id：选定「补充协议.txt」，修订、批注与原文都切换为该材料。
    const sel = payload.selected_export;
    assert(sel.material_id === payload.materials.b_id,
      `指定导出应回显 material_id=${payload.materials.b_id}，实为 ${sel.material_id}`);
    assertDocxBox("指定材料导出", sel);
    assert(sel.full_text.includes(`材料：${bName}`),
      `指定材料导出应选中「${bName}」，实际文档未包含该材料名`);
    assert(!sel.full_text.includes(aName),
      `指定材料导出不应混入其他材料「${aName}」的内容`);
    for (const line of bLines) {
      assert((sel.normal_paragraph_texts ?? []).includes(line),
        `指定材料导出应保留原文段落「${line}」（非修订插入）`);
      assert(!(sel.tracked_insertions ?? []).some((ins) => ins.text === line),
        `原文段落「${line}」不应被改写成 w:ins 修订`);
    }
    assertTrackedInsertions("指定材料导出", sel, bName);
    assertFirstParagraphComment("指定材料导出", sel, bLines[0], bName);
    assertCitationTable("指定材料导出", sel);

    return `fmt=docx-rev 200 ${DOCX_MEDIA} revisions.docx：默认选「${aName}」（跳过 unavailable 扫描件）、material_id=${payload.materials.b_id} 选「${bName}」；均保留原文 ${aLines.length}/${bLines.length} 段，2 条 w:ins 修订 author=${REVISION_AUTHOR}（含【修订·法律依据】），首段挂 1 条 comments 批注 author=${REVISION_AUTHOR}/${REVISION_INITIALS}，并附「引证核验」表（${CITATION_OK} ok / ${CITATION_WARN} warn）`;
  },

  // ── acc-lw-docx-2：无审查运行或无材料 → fmt=docx-rev 404 说明原因，不输出伪造修订稿 ──
  "us-lw-tracked-revision.acc-lw-docx-2": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-docx-2", `探针场景应为 acc-lw-docx-2，实为 ${payload.scenario}`);

    const noRun = payload.no_run;
    assert(noRun.raised === true && noRun.status_code === 404,
      `有材料但无审查运行请求 fmt=docx-rev 应返回 404，实为 ${JSON.stringify(noRun)}`);
    assert(String(noRun.detail ?? "").includes("没有审查运行"),
      `无运行 404 应说明「没有审查运行」原因，实为 ${JSON.stringify(noRun.detail)}`);
    assert(String(noRun.detail ?? "").includes("review_table") && String(noRun.detail ?? "").includes("batch_review"),
      `无运行 404 应说明适用运行类型 review_table / batch_review，实为 ${JSON.stringify(noRun.detail)}`);
    assert(String(noRun.detail ?? "").includes("无法生成修订稿"),
      `无运行 404 应说明无法生成修订稿，实为 ${JSON.stringify(noRun.detail)}`);
    assert(noRun.is_docx_bytes === false, "无运行分支不应输出 docx 字节");
    assert(noRun.state?.materials === 1 && noRun.state?.runs === 0,
      `无运行分支前置状态应为 materials=1/runs=0，实为 ${JSON.stringify(noRun.state)}`);

    const noMat = payload.no_materials;
    assert(noMat.raised === true && noMat.status_code === 404,
      `有审查运行但无材料请求 fmt=docx-rev 应返回 404，实为 ${JSON.stringify(noMat)}`);
    assert(String(noMat.detail ?? "").includes("没有材料"),
      `无材料 404 应说明「没有材料」原因，实为 ${JSON.stringify(noMat.detail)}`);
    assert(String(noMat.detail ?? "").includes("无法生成修订稿"),
      `无材料 404 应说明无法生成修订稿，实为 ${JSON.stringify(noMat.detail)}`);
    assert(noMat.is_docx_bytes === false, "无材料分支不应输出 docx 字节");
    assert(noMat.state?.materials === 0 && noMat.state?.runs === 1
      && JSON.stringify(noMat.state?.run_kinds) === JSON.stringify(["review_table"]),
    `无材料分支前置状态应为 materials=0/runs=1(review_table)，实为 ${JSON.stringify(noMat.state)}`);

    return `无审查运行 404「${noRun.detail}」且无 docx 输出；无材料（已有 review_table 运行）404「${noMat.detail}」且无 docx 输出；均不输出伪造修订稿`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);