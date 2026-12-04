#!/usr/bin/env node
// ── M3 settlement doc guard (reconcile-m3-agent-outbound-settlement) ────────
// The M3 exit criterion is split by direction, not uniformly "settled":
//   user→agent (facade external turn)     = caller-key boundary settlement (+share)
//   agent↔agent (internal a2a delegation) = deployer-paid cost metering, no
//     caller deduction and no deployer share (ADR-0014 dual track; ADR-0022
//     "internal 互调 never shares").
// The outbound a2a lane carries the registry credential + agent token — never
// a sub2api `sk-` caller key — so it cannot reach the facade's creditShare.
// If someone wires a caller key in, this guard goes red and forces the docs
// and the platform-billing spec to be re-reconciled together.
//
// Run: node --test scripts/test-m3-settlement-doc.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const row = (text, id) => text.split("\n").find((line) => line.startsWith(`| ${id} |`));

const roadmap = read("docs/facet-wanxing-roadmap.md");
const billing = read("openspec/specs/platform-billing/spec.md");
const a2a = read("server/a2a-client.js");

test("M3 completion claim is qualified (four slices shipped, exit criterion still ◐)", () => {
  assert.match(roadmap, /M3 四切片（工程交付）至此全部完结且全上线；M3 出口判据仍 ◐/);
  assert.doesNotMatch(roadmap, /M3 四切片至此全部完结且全上线/);
});

test("M3 exit criterion names both directions", () => {
  assert.match(roadmap, /user→agent 外部回合按 ADR-0014 边界结算/);
  assert.match(roadmap, /agent↔agent 内部互调走部署者键成本计量/);
});

test("K4 is cost metering, not settlement v2", () => {
  const k4 = row(roadmap, "K4");
  assert.ok(k4, "K4 row missing");
  assert.match(k4, /成本计量，非 settlement v2/);
  assert.match(k4, /ADR-0022 内部互调不产生 `deployer_earnings`、caller 不扣费/);
  assert.doesNotMatch(k4, /完成结算/);
});

test("M3 row agrees with K4 and cites connector tenant isolation", () => {
  const m3 = row(roadmap, "M3");
  assert.ok(m3, "M3 row missing");
  assert.match(m3, /agent↔agent 成本计量/);
  assert.match(m3, /service PAT 租户隔离 live 401\/403/);
  assert.match(m3, /docs\/runtime-api\.md/);
  assert.match(m3, /docs\/served-agent-connector-access\.md/);
});

test("platform-billing spec declares internal agent↔agent delegation deployer-paid with no share", () => {
  assert.match(billing, /internal registry path \(web chat, agent↔agent a2a delegation\) remain deployer-paid and produce no caller settlement/);
  assert.match(billing, /Agent↔agent delegation is internal traffic even when the two owners differ/);
  assert.match(billing, /no deployer revenue share is produced/);
});

test("outbound a2a lane carries no sub2api caller key (falsification anchor)", () => {
  assert.match(a2a, /"X-Authorization": `Bearer \$\{gatewayToken\}`/);
  assert.match(a2a, /Authorization: `Bearer \$\{agentToken\}`/);
  assert.doesNotMatch(a2a, /sk-/);
});
