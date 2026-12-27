#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// law-workbench 故事 us-lw-deliverable-pack 场景判据（change: law-workbench-deliverable-pack-evidence）。
// 真跑：经 scripts/law-workbench-deliverable-pack-probe.py 加载兄弟仓 law-bench-internal 的真实
// 工作台实现（src/workspace/{run,store,deliverable,revisions}.py 与 src/web/routes/workspace.py），
// 以内存假 DB 驱动真实路由 api_run / workspace_export 执行审查运行与 fmt=zip/csv/md/docx 导出，
// 对 zip 内容、manifest 的 size+sha256 与 summary 计数、CSV BOM 表头、404/400 分支逐条断言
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
if (!story || !scenario) {
  console.error("usage: node scripts/test-law-workbench-deliverable-pack.mjs --story us-lw-deliverable-pack --scenario acc-lw-pack-1|acc-lw-pack-2");
  process.exit(0);
}
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) fail(msg); };

function lawBenchRepo() {
  const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
  const candidates = [
    process.env.LAW_BENCH_INTERNAL_ROOT,
    process.env.FD_LAW_BENCH_INTERNAL_ROOT,
    path.join(reposRoot, "law-bench-internal"),
    path.join(ROOT, "..", "law-bench-internal"),
    path.join(ROOT, "..", "..", "law-bench-internal"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(path.join(c, "src", "workspace", "run.py"))
      && existsSync(path.join(c, "src", "workspace", "deliverable.py"))
      && existsSync(path.join(c, "src", "web", "routes", "workspace.py"))) {
      return path.resolve(c);
    }
  }
  fail(`未找到兄弟仓 law-bench-internal（可设 LAW_BENCH_INTERNAL_ROOT；尝试过：${candidates.join(", ")}）`);
}

function runProbe(repo) {
  const probe = path.join(ROOT, "scripts", "law-workbench-deliverable-pack-probe.py");
  const pythons = [
    process.env.LAW_BENCH_PYTHON,
    process.env.FD_LAW_BENCH_PYTHON,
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
  fail(`无法运行 law-workbench 交付包探针（${errors.join(" | ")}）`);
}

const CHECKS = {
  // ── acc-lw-pack-1：fmt=zip 返回 200 交付包；manifest size+sha256 与实际字节一致，summary 计数与实际一致 ──
  "us-lw-deliverable-pack.acc-lw-pack-1": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-pack-1", `探针场景应为 acc-lw-pack-1，实为 ${payload.scenario}`);

    const run = payload.run;
    assert(run.total_cells === 6 && run.ok_cells === 4 && run.statuses.join(",") === "ok,unavailable",
      `夹具应真实执行 3 材料×2 问题=6 格（4 ok + 2 unavailable），实为 ${JSON.stringify(run)}`);

    const zip = payload.zip;
    assert(zip.status_code === 200, `fmt=zip 应返回 200，实为 ${zip.status_code}`);
    assert(String(zip.content_type ?? "").toLowerCase().includes("application/zip"),
      `Content-Type 应为 application/zip，实为 ${zip.content_type}`);
    assert(String(zip.content_disposition ?? "").includes(".zip"),
      `Content-Disposition 应带 .zip 附件名，实为 ${zip.content_disposition}`);
    assert(zip.is_zip === true, "响应正文不是 zip（缺 PK 魔数）");

    const expectedNames = ["审查报告.md", "审查报告.docx", "引证清单.csv", "修订稿.docx", "批量审查.csv", "manifest.json"];
    for (const name of expectedNames) {
      assert(zip.member_names.includes(name), `zip 缺少交付文件「${name}」，实有：${JSON.stringify(zip.member_names)}`);
    }

    const manifest = zip.manifest;
    assert(manifest && typeof manifest === "object", "zip 内 manifest.json 不是对象");
    assert(manifest.matter_id === payload.matter.id,
      `manifest.matter_id 应为 ${payload.matter.id}，实为 ${manifest.matter_id}`);
    assert(typeof manifest.generated_at === "string" && manifest.generated_at.length >= 10,
      `manifest.generated_at 缺时间戳：${manifest.generated_at}`);
    assert(Array.isArray(manifest.files) && manifest.files.length > 0, "manifest.files 应为非空数组");

    const byName = new Map(zip.members.map((m) => [m.name, m]));
    const listedNames = [];
    for (const entry of manifest.files) {
      assert(entry && typeof entry.name === "string" && entry.name.length > 0,
        `manifest.files 条目缺 name：${JSON.stringify(entry)}`);
      assert(entry.name !== "manifest.json", "manifest.files 不应把 manifest.json 自身列为受校验文件");
      assert(Number.isInteger(entry.size) && entry.size >= 0,
        `manifest「${entry.name}」size 应为非负整数，实为 ${JSON.stringify(entry.size)}`);
      assert(typeof entry.sha256 === "string" && /^[0-9a-f]{64}$/.test(entry.sha256),
        `manifest「${entry.name}」sha256 应为 64 位小写 hex，实为 ${JSON.stringify(entry.sha256)}`);
      const actual = byName.get(entry.name);
      assert(Boolean(actual), `manifest 列出了「${entry.name}」但 zip 中不存在该文件`);
      assert(entry.size === actual.size,
        `manifest「${entry.name}」size=${entry.size} 与实际字节 ${actual.size} 不一致`);
      assert(entry.sha256 === actual.sha256,
        `manifest「${entry.name}」sha256=${entry.sha256} 与实际 ${actual.sha256} 不一致`);
      listedNames.push(entry.name);
    }
    const otherNames = zip.members.map((m) => m.name).filter((n) => n !== "manifest.json").sort();
    assert(JSON.stringify([...listedNames].sort()) === JSON.stringify(otherNames),
      `manifest.files 应逐一覆盖 zip 内除 manifest.json 外全部文件：${JSON.stringify(listedNames)} vs ${JSON.stringify(otherNames)}`);

    const summary = manifest.summary;
    const actual = payload.actual;
    assert(summary && typeof summary === "object", "manifest 缺 summary");
    for (const key of ["materials", "materials_extracted", "runs", "citations_total", "ok", "warn", "fail", "unverified"]) {
      assert(summary[key] === actual[key],
        `manifest.summary.${key} 应为 ${actual[key]}，实为 ${summary[key]}`);
    }
    assert(actual.materials === 3 && actual.materials_extracted === 2 && actual.runs === 1
      && actual.citations_total === 2 && actual.ok === 1 && actual.fail === 1,
      `实际落盘汇总应为 3 材料(2 抽取)/1 运行/2 引证(1 ok + 1 fail)，实为 ${JSON.stringify(actual)}`);

    return `fmt=zip 200 application/zip，含 ${expectedNames.join("/")}；manifest ${manifest.files.length} 项 size+sha256 与 zip 实际字节逐项一致，summary materials=3(extracted=2)/runs=1/citations_total=2(ok=1,fail=1) 与实际一致`;
  },

  // ── acc-lw-pack-2：fmt=csv 200 BOM + 表头含材料,问题,结论；无运行 404；未知 fmt 400 并列出可选格式 ──
  "us-lw-deliverable-pack.acc-lw-pack-2": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-pack-2", `探针场景应为 acc-lw-pack-2，实为 ${payload.scenario}`);

    const csv = payload.csv;
    assert(csv.status_code === 200, `fmt=csv 应返回 200，实为 ${csv.status_code}`);
    assert(String(csv.content_type ?? "").toLowerCase().includes("text/csv"),
      `Content-Type 应为 text/csv，实为 ${csv.content_type}`);
    assert(String(csv.content_disposition ?? "").includes(".csv"),
      `Content-Disposition 应带 .csv 附件名，实为 ${csv.content_disposition}`);
    assert(csv.has_bom === true && csv.bom_hex === "efbbbf",
      `CSV 必须带 UTF-8 BOM（efbbbf），实得 has_bom=${csv.has_bom} hex=${csv.bom_hex}`);
    assert(Array.isArray(csv.header) && csv.header.slice(0, 3).join(",") === "材料,问题,结论",
      `CSV 表头应含「材料,问题,结论」，实为 ${JSON.stringify(csv.header)}`);
    assert(csv.data_rows.length === payload.run.total_cells,
      `CSV 数据行数 ${csv.data_rows.length} 应与运行条目数 ${payload.run.total_cells} 一致`);

    const noRun = payload.no_run;
    assert(noRun.status_code === 404, `无审查运行请求 fmt=csv 应返回 404，实为 ${noRun.status_code}`);
    assert(String(noRun.detail ?? "").includes("审查运行"),
      `无运行 404 应说明缺审查运行，实为 ${noRun.detail}`);

    const unknown = payload.unknown_fmt;
    assert(unknown.status_code === 400, `未知 fmt 应返回 400，实为 ${unknown.status_code}`);
    const detail = String(unknown.detail ?? "");
    assert(detail.includes("不支持的导出格式"), `未知 fmt 400 应说明不支持的导出格式，实为 ${detail}`);
    assert(detail.includes("md|docx|zip|csv|docx-rev"),
      `未知 fmt 400 应列出可选格式 md|docx|zip|csv|docx-rev，实为 ${detail}`);

    const md = payload.md;
    assert(md.status_code === 200 && String(md.content_type ?? "").toLowerCase().includes("text/markdown"),
      `单独导出 fmt=md 应返回 200 text/markdown，实为 ${md.status_code} ${md.content_type}`);
    assert(String(md.content_disposition ?? "").includes(".md"), `fmt=md 应带 .md 附件名，实为 ${md.content_disposition}`);
    assert(md.has_summary_section === true, "fmt=md 报告应含「## 摘要」段落");

    const docx = payload.docx;
    assert(docx.status_code === 200
      && String(docx.content_type ?? "").toLowerCase().includes("wordprocessingml.document"),
      `单独导出 fmt=docx 应返回 200 docx，实为 ${docx.status_code} ${docx.content_type}`);
    assert(String(docx.content_disposition ?? "").includes(".docx"), `fmt=docx 应带 .docx 附件名，实为 ${docx.content_disposition}`);
    assert(docx.magic_hex === "504b", `fmt=docx 正文应以 zip/docx 魔数 PK 开头，实为 ${docx.magic_hex}`);

    return `fmt=csv 200 ${csv.content_type}，BOM ${csv.bom_hex}，表头前 3 列=材料,问题,结论（${csv.data_rows.length} 行 = 运行条目）；无运行 csv 404「${noRun.detail}」；未知 fmt pdf 400「${detail}」；单独 md/docx 导出均 200`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);