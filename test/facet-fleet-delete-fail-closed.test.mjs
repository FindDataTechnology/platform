// Fail-closed: linked fleet delete must NOT silently proceed when run domain
// is unreachable (unconfigured / no_run_domain_fleet).
//
// Old behavior: ``unconfigured / no_run_domain_fleet / ok → continue local delete``
// silently deleted the local record while the run domain kept active.
// Fix: only ``ok`` proceeds; all other statuses return 409 + code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = readFileSync(resolve(ROOT, "facet/fleets-routes.js"), "utf8");

test("linked fleet delete: only ok proceeds, non-ok returns 409 run_domain_unavailable", () => {
  // Find the delete handler for /:id
  const deleteIdx = SOURCE.indexOf('router.delete("/:id"');
  assert.ok(deleteIdx > 0, "找不到 router.delete(\"/:id\")");

  const block = SOURCE.slice(deleteIdx, deleteIdx + 800);
  // Must NOT have the old "continue local delete" comment
  assert.ok(
    !block.includes("unconfigured / no_run_domain_fleet / ok → continue local delete"),
    "仍有旧的 fail-open 注释（应已改为 fail-closed）",
  );
  // Must have the 409 fail-closed guard
  assert.ok(
    /result\.status\s*!==\s*"ok"/.test(block),
    "缺少 result.status !== \"ok\" 的 fail-closed 判据",
  );
  assert.ok(
    /409/.test(block) && /run_domain_unavailable/.test(block),
    "非 ok 状态应返回 409 + code run_domain_unavailable",
  );
});

test("run-bridge-client: 404 归为 no_run_domain_fleet（不可达≠无实体）", () => {
  const client = readFileSync(resolve(ROOT, "facet/run-bridge-client.js"), "utf8");
  // deleteFleet: 404 → no_run_domain_fleet (not "ok")
  assert.ok(
    /deleteFleet[\s\S]*?404[\s\S]*?no_run_domain_fleet/.test(client),
    "run-bridge-client deleteFleet 应把 404 归为 no_run_domain_fleet",
  );
});