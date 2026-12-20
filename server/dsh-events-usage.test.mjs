// QUARANTINED (2026-12-20): tide-completeness rescue (2b0c63a85) pulled this
// conversation-multi-agent-ux test into main before its feature landed
// (server/dsh-events.js has no speaker/usageDetail). The original assertions
// were removed in ff76e6fc1, but the public CI snapshot is additive
// (make-public-snapshot keeps base-only files), so deletion does not reach
// FindDataTechnology/platform — CI keeps running this path.
//
// Keep the file green as a placeholder until conversation-multi-agent-ux lands
// (restore the original test from commit 3bcae1847 at that point).
import { test } from "node:test";
import assert from "node:assert/strict";

test("quarantined: dsh-events usage/speaker — 功能未合入（conversation-multi-agent-ux）；合入后恢复原测试", () => {
  assert.equal(typeof globalThis.setTimeout, "function");
});