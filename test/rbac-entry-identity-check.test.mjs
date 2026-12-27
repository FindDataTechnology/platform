// ── 入口签发真实进程脚本的外层验收：脚本必须真跑并全部 PASS ──
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("rbac-entry-identity-check.mjs 在真实 Facet 进程上 13/13 通过", () => {
  const r = spawnSync(process.execPath, ["scripts/rbac-entry-identity-check.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120000,
    env: {
      ...process.env,
      // Hermetic test: the ledger runs on SQLite, while the RBAC policy store
      // still needs a real PG (facet/index.js builds rbacPool from facetPgUrl()).
      // CI exposes a postgres/postgres service via ZHIYU_TEST_PG_URL; a
      // developer machine typically has fd@127.0.0.1/tide on trust auth.
      // FACET_PG_URI wins over the inherited TIDE_PG_* values (which point at
      // fd@127.0.0.1/tide with no password and cause SASL on CI).
      FACET_PG_URI:
        process.env.FACET_PG_URI ||
        process.env.ZHIYU_TEST_PG_URL ||
        "postgresql://fd@127.0.0.1:5432/tide",
      FACET_ALLOW_PG_IN_TESTS: "1",
      TIDE_LEDGER_BACKEND: "sqlite",
      PLATFORM_ALLOW_SQLITE_TESTS: "1",
      TIDE_PG_HOST: process.env.TIDE_PG_HOST || "127.0.0.1",
      TIDE_PG_PORT: process.env.TIDE_PG_PORT || "5432",
      TIDE_PG_USER: process.env.TIDE_PG_USER || "fd",
      TIDE_PG_DATABASE: process.env.TIDE_PG_DATABASE || "tide",
    },
  });
  assert.equal(r.status, 0, `script exit=${r.status}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /ENTRY_IDENTITY_CHECK ok=13 fail=0 total=13/);
  assert.match(r.stdout, /严格模式拒绝裸 x-facet-agent-id/);
  assert.match(r.stdout, /合法短票 authorize 未授权资源返回 200 default-deny/);
  assert.match(r.stdout, /合法短票写路由 default-deny 返回 403 RBAC_DENIED/);
  assert.match(r.stdout, /合法短票命中 allow 策略/);
  assert.match(r.stdout, /签票动作在 rbac_decisions 留审计记录/);
  assert.match(r.stdout, /default-deny 裁决与签票审计落 rbac_decisions 三类 row/);
});