// ── judge-fix 的面必须命中包内测试目录（1.3）───────────────────────────────
//
// 病历（2026-12-15 run 49508400227）：fix-ci 卡的 files 白名单只有四个顶层目录
// 面（`.github/workflows/` `e2e/` `scripts/` `test/`）。monorepo 的包内测试目录
// 不匹配任何一面——`whitelistMatches("test/", "fd-payments/test/x.mjs")` = false。
// 实施岗正确诊断并改了 `fd-payments/test/credential-boundary.test.mjs`，collector
// 判 outside_whitelist 静默丢掉交付（fix-ci-ci-20261213 家族 63 次的残留变体）。
//
// 这条判据用两件真东西，不抄第二份语义：
//   · 输入是**真实 log 行**（该 run 的 --log-failed 原样搬运）；
//   · 匹配交给真的 `fileInWhitelist`（server/tide-convergence.js）——它就是
//     collector 判 outside_whitelist 时用的那把尺子。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  failingFilesFromLog,
  judgeFixFaces,
  planJudgeFixes,
  renderJudgeFixFiles,
} from "../../scripts/lib/judge-fix.mjs";
import { fileInWhitelist } from "../../server/tide-convergence.js";

/** run 49508400227 的 --log-failed 原样四行（job 前缀与时间戳都在）。 */
const REAL_FAILED_LOG = [
  "unit (shard 5/8)\tUNKNOWN STEP\t2026-12-15T10:04:31.5369188Z   · FAIL fd-payments/test/credential-boundary.test.mjs",
  "unit (shard 5/8)\tUNKNOWN STEP\t2026-12-15T10:04:31.5369607Z   · FAIL scripts/test-market-revenue-share.mjs",
  "unit (shard 6/8)\tUNKNOWN STEP\t2026-12-15T10:07:28.1134810Z   · FAIL scripts/test-market-unlined.mjs",
  "unit (shard 4/8)\tUNKNOWN STEP\t2026-12-15T10:14:54.1651777Z   · FAIL scripts/test-pack-badge.mjs",
].join("\n");

const COARSE_FACES = [".github/workflows/", "e2e/", "scripts/", "test/"];

test("包内测试文件在派生面里可交付——粗面做不到（红对照）", () => {
  const files = failingFilesFromLog(REAL_FAILED_LOG);
  assert.ok(
    files.includes("fd-payments/test/credential-boundary.test.mjs"),
    `真实 log 行没提出包内文件：${files.join(", ")}`,
  );

  const [fix] = planJudgeFixes(
    [{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "49508400227", jobs: ["unit (shard 5/8)"], failingFiles: files }],
    { date: "20261215" },
  );
  const faces = judgeFixFaces(fix);

  // 绿：派生面命中包内路径。
  assert.equal(
    fileInWhitelist("fd-payments/test/credential-boundary.test.mjs", faces),
    true,
    `派生面仍然交付不了它：${faces.join(", ")}`,
  );
  // 红对照：同一把尺子量四个粗面 → 判 false。这就是 12-15 丢掉修复的那个判定。
  assert.equal(
    fileInWhitelist("fd-payments/test/credential-boundary.test.mjs", COARSE_FACES),
    false,
    "粗面必须命中不了包内目录，否则上面的绿是恒绿（判据没有区分力）",
  );
});

test("面只放宽不收窄：别的包的测试目录仍被挡在外面", () => {
  const files = failingFilesFromLog(REAL_FAILED_LOG);
  const faces = judgeFixFaces({ path: ".github/workflows/ci.yml", failingFiles: files });
  assert.equal(fileInWhitelist("gateway/facet-proxy.test.mjs", faces), false, "没红的包不该被顺手放进白名单");
  assert.equal(fileInWhitelist(".github/workflows/ci.yml", faces), true, "workflow 面照旧在（粗面无条件保留）");
});

test("回退面（1.2）：日志提不出路径时仍是四个粗面，且绝不产出空面", () => {
  const [fix] = planJudgeFixes(
    [{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "1", jobs: [], logText: "no path here\n✖ failing tests:" }],
    { date: "20261215" },
  );
  assert.deepEqual(fix.failingFiles, [], "提不出路径 → 失败清单为空（不是猜一个）");
  const faces = judgeFixFaces(fix);
  assert.deepEqual(faces, COARSE_FACES);
  assert.ok(!faces.includes(""), "空面会让 whitelistMatches 判全树命中——不许出现");
});

test("端到端到 YAML 的 files: 行（reader 真写的那个文件）", () => {
  const files = failingFilesFromLog(REAL_FAILED_LOG);
  const [fix] = planJudgeFixes(
    [{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "49508400227", jobs: [], failingFiles: files }],
    { date: "20261215" },
  );
  const rendered = renderJudgeFixFiles(fix, { snapshotSha: "abc123" });
  const line = rendered["tasks.yaml"].split("\n").find((l) => l.trim().startsWith("files:"));
  assert.ok(line, "tasks.yaml 必须有 files: 行");
  for (const expected of [
    '"fd-payments/test/"',
    '"fd-payments/test/credential-boundary.test.mjs"',
    '"scripts/test-pack-badge.mjs"',
  ]) {
    assert.ok(line.includes(expected), `files: 行缺 ${expected}：${line}`);
  }
  // 失败清单也进 proposal 的证据块：实施者开回合就知道真凶。
  assert.match(rendered["proposal.md"], /fd-payments\/test\/credential-boundary\.test\.mjs/);
});
