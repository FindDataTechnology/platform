import test from "node:test";
import assert from "node:assert/strict";
import { migrateErrorCode, resolveLockTimeoutMs } from "../lib/platform-pg-bootstrap.js";

// 背景见 lib/platform-pg-bootstrap.js 里 resolveLockTimeoutMs 的注释：
// 2027-01-02 线上出现过「卡住的 pg_dump 持锁 → 基线 DDL 无限排队 → 探针判死 → 反复重启」的级联，
// 这里把「等锁上限」与「等锁失败的错误码」钉成可测的契约。

test("resolveLockTimeoutMs：缺省 15s", () => {
  assert.equal(resolveLockTimeoutMs({}), 15000);
  assert.equal(resolveLockTimeoutMs({ PLATFORM_PG_LOCK_TIMEOUT_MS: "" }), 15000);
  assert.equal(resolveLockTimeoutMs({ PLATFORM_PG_LOCK_TIMEOUT_MS: "   " }), 15000);
});

test("resolveLockTimeoutMs：显式值取整、允许 0（恢复无限等待）", () => {
  assert.equal(resolveLockTimeoutMs({ PLATFORM_PG_LOCK_TIMEOUT_MS: "2500" }), 2500);
  assert.equal(resolveLockTimeoutMs({ PLATFORM_PG_LOCK_TIMEOUT_MS: "0" }), 0);
  assert.equal(resolveLockTimeoutMs({ PLATFORM_PG_LOCK_TIMEOUT_MS: 8000 }), 8000);
  assert.equal(resolveLockTimeoutMs({ PLATFORM_PG_LOCK_TIMEOUT_MS: "1500.9" }), 1500);
});

test("resolveLockTimeoutMs：非法/负值回落到缺省，不当成 0", () => {
  assert.equal(resolveLockTimeoutMs({ PLATFORM_PG_LOCK_TIMEOUT_MS: "abc" }), 15000);
  assert.equal(resolveLockTimeoutMs({ PLATFORM_PG_LOCK_TIMEOUT_MS: "-1" }), 15000);
  assert.equal(resolveLockTimeoutMs({ PLATFORM_PG_LOCK_TIMEOUT_MS: "Infinity" }), 15000);
});

test("migrateErrorCode：55P03 单独成码，其余归 migrate_failed", () => {
  assert.equal(migrateErrorCode({ code: "55P03" }), "PLATFORM_PG_LOCK_TIMEOUT");
  assert.equal(migrateErrorCode({ code: "42P01" }), "PLATFORM_PG_MIGRATE_FAILED");
  assert.equal(migrateErrorCode(null), "PLATFORM_PG_MIGRATE_FAILED");
});
