#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// law-workbench 故事 us-lw-batch-review 场景判据（change: law-workbench-batch-review-evidence）。
// 真跑：加载兄弟仓 law-bench-internal 的真实工作台实现（src/workspace/run.py、store.py、
// src/web/routes/workspace.py），以内存假 DB 驱动真实路由 api_run / workspace_export，
// 对 batch_review 结果与 fmt=csv 导出逐条断言验收场景（不触网、不连库、不调真实 LLM）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-law-workbench-batch-review.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) fail(msg); };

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
      && existsSync(path.join(c, "src", "web", "routes", "workspace.py"))) {
      return path.resolve(c);
    }
  }
  fail(`未找到兄弟仓 law-bench-internal（可设 LAW_BENCH_INTERNAL_ROOT；尝试过：${candidates.join(", ")}）`);
}

function runProbe(repo) {
  const probe = path.join(ROOT, "scripts", "law-workbench-batch-review-probe.py");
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
  fail(`无法运行 batch_review 探针（${errors.join(" | ")}）`);
}

const CHECKS = {
  // ── acc-lw-batch-1：N 份材料发起 batch_review → 每份一行且 batch=true；超 120 格截断并说明 ──
  "us-lw-batch-review.acc-lw-batch-1": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-batch-1", `探针场景应为 acc-lw-batch-1，实为 ${payload.scenario}`);

    const normal = payload.normal;
    assert(normal.kind === "batch_review", `运行类型应为 batch_review，实为 ${normal.kind}`);
    assert(normal.batch === true, `result.batch 应为 true，实为 ${JSON.stringify(normal.batch)}`);
    assert(normal.truncated === false, `3 份×2 问题不应截断，truncated=${normal.truncated}`);
    assert(normal.rows_count === 3, `每份材料应生成一行，实得 ${normal.rows_count} 行`);
    assert(JSON.stringify(normal.row_filenames) === JSON.stringify(["case0.txt", "case1.txt", "case2.txt"]),
      `行材料与上传材料不一致：${JSON.stringify(normal.row_filenames)}`);
    assert(Array.isArray(normal.cells_per_row) && normal.cells_per_row.every((n) => n === 2),
      `每份材料应对应 2 个审查条目，实为 ${JSON.stringify(normal.cells_per_row)}`);
    assert(normal.total_cells === 6, `总条目应为 3×2=6，实为 ${normal.total_cells}`);
    assert(JSON.stringify(normal.statuses) === JSON.stringify(["ok"]),
      `假 LLM/核验下单元格状态应为 ok：${JSON.stringify(normal.statuses)}`);

    const capped = payload.capped;
    assert(capped.batch === true, `超限运行 result.batch 应为 true，实为 ${JSON.stringify(capped.batch)}`);
    assert(capped.truncated === true, `30 份×5 问题=150 格应触发截断，truncated=${capped.truncated}`);
    assert(capped.total_cells <= payload.max_batch_cells,
      `截断后单元格 ${capped.total_cells} 超过上限 ${payload.max_batch_cells}`);
    assert(capped.total_cells === payload.max_batch_cells,
      `30×5 截断后应恰好 ${payload.max_batch_cells} 格，实为 ${capped.total_cells}`);
    assert(capped.rows_count === payload.max_batch_cells / capped.questions.length,
      `截断后材料行数应为 ${payload.max_batch_cells} / ${capped.questions.length} = ${payload.max_batch_cells / capped.questions.length}，实为 ${capped.rows_count}`);
    const step = capped.truncate_step;
    assert(step && step.step === "截断", "plan 缺少截断说明步骤");
    assert(String(step.detail ?? "").includes(String(payload.max_batch_cells)),
      `截断说明应写明 ${payload.max_batch_cells} 上限：${step.detail}`);
    assert(step.status === "warn", `截断步骤状态应为 warn，实为 ${step.status}`);

    return `3 份×2 问题生成 3 行/6 条（batch=true，未截断）；30×5=150 格触发截断为 ${capped.rows_count} 行/${capped.total_cells} 格且 plan 写明「${step.detail}」`;
  },

  // ── acc-lw-batch-2：已有 batch_review 运行 → fmt=csv 返回 BOM CSV，数据行数=条目数不丢行 ──
  "us-lw-batch-review.acc-lw-batch-2": () => {
    const repo = lawBenchRepo();
    const payload = runProbe(repo);
    assert(payload.scenario === "acc-lw-batch-2", `探针场景应为 acc-lw-batch-2，实为 ${payload.scenario}`);
    assert(payload.status_code === 200, `fmt=csv 应返回 200，实为 ${payload.status_code}`);
    assert(String(payload.content_type ?? "").toLowerCase().includes("text/csv"),
      `Content-Type 应为 text/csv，实为 ${payload.content_type}`);
    assert(String(payload.content_disposition ?? "").includes(".csv"),
      `Content-Disposition 应带 .csv 附件名，实为 ${payload.content_disposition}`);
    assert(payload.has_bom === true && payload.bom_hex === "efbbbf",
      `CSV 必须带 UTF-8 BOM（efbbbf），实得 has_bom=${payload.has_bom} hex=${payload.bom_hex}`);

    const header = payload.header;
    assert(Array.isArray(header) && header.slice(0, 5).join(",") === "材料,问题,结论,状态,引证核验",
      `CSV 表头前五列应为 材料,问题,结论,状态,引证核验，实为 ${JSON.stringify(header)}`);
    assert(header.length === 7 && header[5] === "运行ID" && header[6] === "运行类型",
      `CSV 表头应含 运行ID/运行类型，实为 ${JSON.stringify(header)}`);

    const run = payload.run;
    assert(run.kind === "batch_review" && run.batch === true,
      `运行应为 batch_review/batch=true，实为 ${run.kind}/${run.batch}`);
    const expectedRows = run.rows_count * (run.questions?.length ?? 0);
    assert(run.total_cells === expectedRows,
      `运行条目数 ${run.total_cells} 与 材料×问题 ${expectedRows} 不一致`);

    const rows = payload.data_rows;
    assert(rows.length === run.total_cells,
      `CSV 数据行数应为 ${run.total_cells}（与运行条目一致），实为 ${rows.length}`);
    for (const row of rows) {
      assert(row.length === 7, `CSV 数据行应有 7 列（内容含换行/逗号不得断行），实得 ${row.length} 列：${JSON.stringify(row)}`);
      assert(row[5] === run.id, `CSV 运行ID 列应为 ${run.id}，实为 ${row[5]}`);
      assert(row[6] === "batch_review", `CSV 运行类型列应为 batch_review，实为 ${row[6]}`);
      assert(row[3] === "ok", `CSV 状态列应为 ok，实为 ${row[3]}`);
    }
    const seen = new Map();
    for (const row of rows) {
      const key = `${row[0]}\u0000${row[1]}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    for (const filename of run.filenames) {
      for (const question of run.questions) {
        const key = `${filename}\u0000${question}`;
        assert(seen.get(key) === 1, `CSV 缺少或重复 (${filename}, ${question}) 行：出现 ${seen.get(key) ?? 0} 次`);
      }
    }
    assert(seen.size === run.filenames.length * run.questions.length,
      `CSV 唯一（材料,问题）组合数 ${seen.size} 应等于 ${run.filenames.length * run.questions.length}`);

    return `fmt=csv 200 text/csv，BOM efbbbf，表头含「材料,问题,结论,状态,引证核验」，${rows.length} 条数据行 = 运行 ${run.total_cells} 条目（${run.filenames.length} 份材料×${run.questions.length} 问题），含换行/逗号回答未丢行`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);