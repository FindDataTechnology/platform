// ── memory-share-package / S-ms-share-audit 真实链路验收（子进程） ────────────
//   node --test lib/test/share-audit-acceptance.test.mjs
//
// 判据：
//   A1 五条故事 10 条场景的验收脚本在干净子进程里真跑：exit 0 且打印
//      `memory-share-package: 10/10 scenarios PASS`（含 created→viewed→revoked 回放）；
//   A2 负例模式 --negative-empty-audit：清空审计记录后声称分享完成必须判红 ——
//      子进程 exit 1 且打印 `RED  S-ms-share-audit A2`。

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const SCRIPT = path.join(REPO, "openspec", "changes", "memory-share-package", "acceptance", "memory-share-package.mjs");

function runAcceptance(args = []) {
  const env = { ...process.env, PLATFORM_ALLOW_SQLITE_TESTS: "1" };
  // 模拟用户手工 `node script.mjs`：不继承 node --test 的 NODE_TEST_CONTEXT。
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO,
    env,
    encoding: "utf8",
    timeout: 90000,
  });
}

test("A1 验收脚本真跑：10/10 场景全过，exit 0，包含 created→viewed→revoked 审计回放", () => {
  const r = runAcceptance();
  assert.equal(r.status, 0, `stderr:\n${r.stderr}\nstdout:\n${r.stdout}`);
  assert.match(r.stdout, /memory-share-package: 10\/10 scenarios PASS/);
  assert.match(r.stdout, /S-ms-share-audit A1/);
  assert.match(r.stdout, /S-ms-expiry-revoke A2/);
  assert.match(r.stdout, /S-ms-external-marking A2/);
});

test("A2 负例真跑：审计为空仍声称分享完成 → exit 1 且点名 RED S-ms-share-audit A2", () => {
  const r = runAcceptance(["--negative-empty-audit"]);
  assert.equal(r.status, 1, `expected exit 1, got ${r.status}\nstderr:\n${r.stderr}\nstdout:\n${r.stdout}`);
  assert.match(r.stderr, /RED\s+S-ms-share-audit A2/);
  assert.match(r.stderr, /审计/);
});
