#!/usr/bin/env node
// workspace-only: needs sibling finddata/fd-industry-data (pytest suite test_edu_catalog_surface.py)
// 教育目录：空结果与通道故障分离（故事 us-edu-empty-vs-error）。
// 真跑兄弟仓 fd-industry-data 的 pytest 用例：
//   - test_each_failure_reason_enum：每个通道故障 reason 都返回 status=channel_failure，
//     不冒充 no_match；
//   - test_no_match_reports_searched_scope：真实无命中 query 返回 status=no_match，
//     并附 searched 范围（query/catalog_size）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const candidates = [
  process.env.FD_INDUSTRY_DATA_ROOT,
  path.join(os.homedir(), "finddata", "fd-industry-data"),
  path.resolve(process.cwd(), "..", "fd-industry-data"),
].filter(Boolean);
const repo = candidates.find((p) => existsSync(path.join(p, "tests", "test_edu_catalog_surface.py")));
if (!repo) {
  console.error("fail us-edu-empty-vs-error: 未找到兄弟仓 fd-industry-data");
  process.exit(2);
}
const pyCandidates = [
  process.env.FD_INDUSTRY_DATA_PYTHON,
  path.join(repo, ".venv", "bin", "python"),
  path.join(repo, ".venv", "bin", "python3"),
  "python3",
].filter(Boolean);
const py = pyCandidates.find((bin) => !bin.includes(path.sep) || existsSync(bin));
const tests = [
  "tests/test_edu_catalog_surface.py::test_each_failure_reason_enum",
  "tests/test_edu_catalog_surface.py::test_no_match_reports_searched_scope",
];
const res = spawnSync(py, ["-m", "pytest", "-q", "-p", "no:cacheprovider", ...tests], {
  cwd: repo,
  encoding: "utf8",
  timeout: 120_000,
});
if (res.status !== 0) {
  console.error(`fail us-edu-empty-vs-error: pytest rc=${res.status}\n${res.stdout}\n${res.stderr}`);
  process.exit(1);
}
const summary = (res.stdout || "").trim().split("\n").at(-1);
console.log(`pass us-edu-empty-vs-error: 通道故障 7 种 reason 全部 status=channel_failure 不冒充 no_match；无命中 query 返回 no_match 并附 searched 范围（${summary}）`);
