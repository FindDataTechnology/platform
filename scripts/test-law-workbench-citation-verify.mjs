#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// law-workbench 故事 us-lw-citation-verify 场景判据（change: law-workbench-citation-verify-evidence）。
// 真跑：经 scripts/law-workbench-citation-probe.py 加载兄弟仓 law-bench-internal 的真实工作台实现
// （POST /api/workspace/citations/verify 路由处理器、execute_run / summarize / render_markdown /
// build_report_docx / build_delivery_zip）与 fd-legal-search-mcp 的 authority_verify；
// 法规库用内存假连接、LLM 用假回答（不触网、不连库），对返回体逐条断言验收场景。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-law-workbench-citation-verify.mjs --story us-lw-citation-verify --scenario acc-lw-cite-1|acc-lw-cite-2");
  process.exit(0);
}
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) fail(msg); };
const VERDICTS = new Set(["ok", "warn", "fail", "unverified"]);

function findRepo({ envVar, candidates, marker, label }) {
  const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
  const tried = [
    process.env[envVar],
    path.join(reposRoot, candidates),
    path.join(ROOT, "..", candidates),
    path.join(ROOT, "..", "..", candidates),
  ].filter(Boolean);
  for (const c of tried) {
    if (existsSync(path.join(c, marker))) return path.resolve(c);
  }
  fail(`未找到兄弟仓 ${label}（可设 ${envVar}；尝试过：${tried.join(", ")}）`);
}

function locateRepos() {
  return {
    lawbench: findRepo({
      envVar: "FD_LAW_BENCH_INTERNAL_ROOT",
      candidates: "law-bench-internal",
      marker: path.join("src", "workspace", "authority.py"),
      label: "law-bench-internal",
    }),
    legalMcp: findRepo({
      envVar: "FD_LEGAL_SEARCH_MCP_ROOT",
      candidates: "fd-legal-search-mcp",
      marker: path.join("fd_legal_search_mcp", "tools_authority.py"),
      label: "fd-legal-search-mcp",
    }),
  };
}

function runProbe(repos) {
  const probe = path.join(ROOT, "scripts", "law-workbench-citation-probe.py");
  const pythons = [
    process.env.FD_LAW_BENCH_PYTHON,
    path.join(repos.lawbench, ".venv", "bin", "python"),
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
    const out = spawnSync(py, ["-B", probe, repos.lawbench, repos.legalMcp, scenario], {
      encoding: "utf8",
      timeout: 60_000,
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
  fail(`无法运行 law-workbench 引证核验探针（${errors.join(" | ")}）`);
}

function byCitation(result, citation, label) {
  const item = (result.citations ?? []).find((c) => c?.citation === citation);
  assert(Boolean(item), `${label} 返回的 citations 缺少「${citation}」：${JSON.stringify((result.citations ?? []).map((c) => c.citation))}`);
  return item;
}

function assertVerdictSet(result, label) {
  assert(Array.isArray(result.citations) && result.citations.length > 0, `${label} 未返回逐条 citations`);
  for (const item of result.citations) {
    assert(VERDICTS.has(item.verdict), `${label}「${item.citation}」verdict 不在闭集内：${item.verdict}`);
    const asOf = item.as_of ?? item.provenance?.as_of ?? result.as_of;
    assert(typeof asOf === "string" && asOf.length >= 10, `${label}「${item.citation}」缺 as_of`);
  }
}

function assertProvenance(item, expected, label) {
  const p = item.provenance;
  assert(p && typeof p === "object", `${label} 缺 provenance`);
  assert(Object.keys(p).sort().join(",") === "as_of,source,stable_id",
    `${label} provenance 应恰含 source/stable_id/as_of，实为 ${JSON.stringify(p)}`);
  for (const [k, v] of Object.entries(expected)) {
    assert(p[k] === v, `${label} provenance.${k} 应为 ${v}，实为 ${p[k]}`);
  }
}

function assertSummary(actual, expected, label) {
  assert(actual && typeof actual === "object", `${label} 缺 summary`);
  for (const [k, v] of Object.entries(expected)) {
    assert(actual[k] === v, `${label} summary.${k} 应为 ${v}，实为 ${actual[k]}`);
  }
}

const CHECKS = {
  // ── acc-lw-cite-1：行政处罚法第X条 + 指导案例N号逐条 verdict + provenance；库中无源 unverified ──
  "us-lw-citation-verify.acc-lw-cite-1": () => {
    const repos = locateRepos();
    const payload = runProbe(repos);

    // 路径 A：工作台 POST /api/workspace/citations/verify（真实路由处理器 + verify_citations）
    const wb = payload.workbench?.result;
    assert(payload.workbench?.route === "POST /api/workspace/citations/verify",
      `探针应调用工作台引证核验路由，实为 ${payload.workbench?.route}`);
    assertVerdictSet(wb, "工作台 verify");
    assertSummary(wb.summary, { total: 6, ok: 1, warn: 1, fail: 2, unverified: 2 }, "工作台 verify");
    assert(wb.source === "laws+guide_cases", `工作台 verify 顶层 source 应为 laws+guide_cases，实为 ${wb.source}`);
    assert(typeof wb.as_of === "string" && wb.as_of.length >= 10, "工作台 verify 顶层缺 as_of");

    const wbOk = byCitation(wb, "《中华人民共和国行政处罚法》第六十三条", "工作台 verify");
    assert(wbOk.verdict === "ok" && wbOk.found === true && wbOk.status === "有效",
      `行政处罚法第六十三条应判 ok/有效，实为 verdict=${wbOk.verdict} found=${wbOk.found} status=${wbOk.status}`);
    const wbWarn = byCitation(wb, "《中华人民共和国行政处罚法》第九百九十九条", "工作台 verify");
    assert(wbWarn.verdict === "warn" && wbWarn.found === true,
      `条号未定位应判 warn，实为 verdict=${wbWarn.verdict}`);
    assert(String(wbWarn.note ?? "").includes("条号"), `warn 说明应指出条号可疑：${wbWarn.note}`);
    const wbRepealed = byCitation(wb, "《旧条例》第一条", "工作台 verify");
    assert(wbRepealed.verdict === "fail" && wbRepealed.found === true,
      `已废止法规应判 fail，实为 verdict=${wbRepealed.verdict}`);
    assert(String(wbRepealed.note ?? "").includes("废止"), `fail 说明应指出废止：${wbRepealed.note}`);
    const wbGuide = byCitation(wb, "（2020）最高法民申1号", "工作台 verify");
    assert(wbGuide.verdict === "fail" && wbGuide.found === true,
      `不再参照案例应判 fail，实为 verdict=${wbGuide.verdict}`);
    assert(String(wbGuide.note ?? "").includes("不再参照"), `fail 说明应指出不再参照：${wbGuide.note}`);
    for (const cite of ["《不存在的法》第一条", "（2021）京01民终9号"]) {
      const miss = byCitation(wb, cite, "工作台 verify");
      assert(miss.verdict === "unverified" && miss.found === false,
        `「${cite}」库中无源应判 unverified/found=false，实为 verdict=${miss.verdict} found=${miss.found}`);
      assert(String(miss.note ?? "").includes("命中"),
        `「${cite}」unverified 说明应指出未命中：${miss.note}`);
      assert(!("law_id" in miss), `「${cite}」未命中不应编造 law_id`);
    }

    // 路径 B：fd-legal-search-mcp authority_verify（真实工具函数；provenance 三件套在此路径）
    const mcp = payload.mcp?.result;
    assert(payload.mcp?.tool === "authority_verify", `探针工具应为 authority_verify，实为 ${payload.mcp?.tool}`);
    assertVerdictSet(mcp, "authority_verify");
    assertSummary(mcp.summary, { total: 7, ok: 1, warn: 1, fail: 2, unverified: 3 }, "authority_verify");

    const ok = byCitation(mcp, "《中华人民共和国行政处罚法》第六十三条", "authority_verify");
    assert(ok.verdict === "ok" && ok.found === true && ok.status === "有效",
      `行政处罚法第六十三条应判 ok/有效，实为 verdict=${ok.verdict} status=${ok.status}`);
    assertProvenance(ok, { source: "law_db.laws", stable_id: "501", as_of: "2026-12-25" }, "行政处罚法第六十三条");

    const warn = byCitation(mcp, "《中华人民共和国行政处罚法》第九百九十九条", "authority_verify");
    assert(warn.verdict === "warn" && warn.found === true, `条号未定位应判 warn，实为 verdict=${warn.verdict}`);
    assert(String(warn.note ?? "").includes("条号"), `warn 说明应指出条号可疑：${warn.note}`);
    assertProvenance(warn, { source: "law_db.laws", stable_id: "501", as_of: "2026-12-25" }, "行政处罚法第九百九十九条");

    const repealed = byCitation(mcp, "《旧条例》第一条", "authority_verify");
    assert(repealed.verdict === "fail" && repealed.found === true,
      `已废止法规应判 fail，实为 verdict=${repealed.verdict}`);
    assertProvenance(repealed, { source: "law_db.laws", stable_id: "502", as_of: "2026-12-25" }, "旧条例第一条");

    const guide = byCitation(mcp, "指导案例5号", "authority_verify");
    assert(guide.verdict === "fail" && guide.found === true,
      `不再参照指导案例应判 fail，实为 verdict=${guide.verdict}`);
    assert(String(guide.note ?? "").includes("不再参照"), `fail 说明应指出不再参照：${guide.note}`);
    assertProvenance(guide, { source: "law_db.guide_cases", stable_id: "1002", as_of: "2011-03-20" }, "指导案例5号");

    for (const cite of ["《不存在的法》第一条", "指导案例99号", "（2021）京01民终9号"]) {
      const miss = byCitation(mcp, cite, "authority_verify");
      assert(miss.verdict === "unverified" && miss.found === false,
        `「${cite}」库中无源应判 unverified/found=false，实为 verdict=${miss.verdict} found=${miss.found}`);
      assert(!("provenance" in miss), `「${cite}」未命中不应带 provenance`);
      const note = String(miss.note ?? "");
      assert(note.length > 0, `「${cite}」应附未命中说明`);
    }

    return `工作台 verify（行政处罚法第六十三条 ok / 第九百九十九条 warn 条号可疑 / 旧条例 fail / 案例 fail / 2 条无源 unverified）与 authority_verify（补 指导案例5号 fail / 指导案例99号 unverified，命中项 provenance 三件套齐全）双路径实测一致`;
  },

  // ── acc-lw-cite-2：review_table / batch_review 运行摘要含「风险提示（引证核验）」计数与 fail/warn 条目 ──
  "us-lw-citation-verify.acc-lw-cite-2": () => {
    const repos = locateRepos();
    const payload = runProbe(repos);
    const runs = payload.runs ?? [];
    assert(runs.length === 2, `应产出 review_table 与 batch_review 两次运行，实为 ${runs.length}`);
    assert(runs.map((r) => r.kind).sort().join(",") === "batch_review,review_table",
      `运行类型应含 review_table 与 batch_review，实为 ${runs.map((r) => r.kind).join(",")}`);
    const expectedSummary = { total: 7, ok: 1, warn: 2, fail: 2, unverified: 2 };
    for (const run of runs) {
      assert(run.status === "done", `${run.kind} 运行状态应为 done，实为 ${run.status}`);
      assert(run.kind !== "batch_review" || run.batch === true, "batch_review 结果应标 batch=true");
      assertSummary(run.citation_summary, expectedSummary, `${run.kind} 运行结果`);
      assert(run.citations.length === 7, `${run.kind} 引证应去重为 7 条，实为 ${run.citations.length}`);
      for (const c of run.citations) {
        assert(VERDICTS.has(c.verdict), `${run.kind}「${c.citation}」verdict 不在闭集内：${c.verdict}`);
      }
    }

    const stats = payload.summarize;
    assertSummary(stats, {
      materials: 2, materials_extracted: 2, runs: 2, citations_total: 7,
      ok: 1, warn: 2, fail: 2, unverified: 2,
    }, "summarize");
    const failItems = stats.fail_items ?? [];
    const warnItems = stats.warn_items ?? [];
    for (const cite of ["《旧条例》第一条", "（2020）最高法民申1号"]) {
      assert(failItems.includes(cite), `summarize.fail_items 缺「${cite}」：${JSON.stringify(failItems)}`);
    }
    for (const cite of ["《中华人民共和国行政处罚法》第九百九十九条", "《修订法》第一条"]) {
      assert(warnItems.includes(cite), `summarize.warn_items 缺「${cite}」：${JSON.stringify(warnItems)}`);
    }

    const md = payload.markdown ?? "";
    assert(md.includes("## 摘要"), "Markdown 报告缺「## 摘要」");
    assert(md.includes("引证去重 7 条：ok 1 / warn 2 / fail 2 / unverified 2"),
      "Markdown 摘要缺 ok/warn/fail/unverified 计数");
    const riskStart = md.indexOf("## 风险提示（引证核验）");
    assert(riskStart >= 0, "Markdown 报告缺「## 风险提示（引证核验）」段落");
    const riskEnd = md.indexOf("\n## ", riskStart + 1);
    const riskSection = md.slice(riskStart, riskEnd > riskStart ? riskEnd : undefined);
    for (const cite of [...failItems, ...warnItems]) {
      assert(riskSection.includes(cite), `风险提示段落缺 fail/warn 条目「${cite}」`);
    }
    assert(riskSection.includes("已废止"), "风险提示段落缺 fail 类说明（已废止/不再参照）");
    assert(riskSection.includes("未能核验（unverified）"), "风险提示段落缺 unverified 提示");

    const docxParas = payload.docx_paragraphs ?? [];
    const docxText = docxParas.join("\n");
    assert(docxParas.includes("风险提示（引证核验）"), "Word 报告缺「风险提示（引证核验）」标题");
    assert(docxText.includes("引证去重 7 条：ok 1 / warn 2 / fail 2 / unverified 2"),
      "Word 报告摘要缺 ok/warn/fail/unverified 计数");
    for (const cite of [...failItems, ...warnItems]) {
      assert(docxText.includes(cite), `Word 报告缺 fail/warn 条目「${cite}」`);
    }
    const docxRiskStart = docxParas.indexOf("风险提示（引证核验）");
    const docxRisk = docxParas.slice(docxRiskStart).join("\n");
    for (const cite of [...failItems, ...warnItems]) {
      assert(docxRisk.includes(cite), `Word 报告风险提示段落缺 fail/warn 条目「${cite}」`);
    }

    const zip = payload.zip ?? {};
    for (const name of ["审查报告.md", "审查报告.docx", "引证清单.csv", "manifest.json"]) {
      assert((zip.names ?? []).includes(name), `交付包 zip 缺 ${name}：${JSON.stringify(zip.names)}`);
    }
    assertSummary(zip.manifest_summary, {
      materials: 2, materials_extracted: 2, runs: 2, citations_total: 7,
      ok: 1, warn: 2, fail: 2, unverified: 2,
    }, "manifest.summary");
    assert(String(zip.report_md ?? "").includes("## 风险提示（引证核验）"),
      "交付包内 审查报告.md 缺风险提示段落");
    const csv = String(zip.citations_csv ?? "");
    assert(csv.split("\n")[0].includes("引证,类型,判定"), `引证清单.csv 表头不符：${csv.split("\n")[0]}`);
    for (const cite of [...failItems, ...warnItems]) {
      assert(csv.includes(cite), `引证清单.csv 缺 fail/warn 条目「${cite}」`);
    }
    assert(String(payload.batch_csv?.header ?? "").startsWith("材料,问题,结论,状态,引证核验"),
      `批量审查.csv 表头不符：${payload.batch_csv?.header}`);

    return `review_table 与 batch_review 运行结果 summary=1/2/2/2；Markdown/Word/交付包摘要均含「风险提示（引证核验）」并列出 fail 2 条、warn 2 条与 unverified 提示`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);