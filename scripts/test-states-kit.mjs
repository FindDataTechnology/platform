// ── StatesKit four-state contract (unify-degraded-source-state) ─────────────
// The package has no DOM test runner, so the presentation primitive is pinned
// at the source-contract level (precedent: test-agent-roster-view.mjs pins pure
// modules from scripts/test-*.mjs). What must never regress:
//   · UnavailableState exists in the StatesKit family;
//   · it accepts the degraded-read props (reason/asOf/staleContent/retry);
//   · it never renders a numeric 0 / "暂无" conclusion of its own;
//   · all four states have unified `state.*` locale keys in every locale.
//
//   node --test scripts/test-states-kit.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = readFileSync(
  // DS 组件化：实现唯一在 @ds/blocks（ui/states-kit.tsx 只是转发层）。
  fileURLToPath(new URL("../web/src/ds/blocks/states-kit.tsx", import.meta.url)),
  "utf8"
);

const UNIFIED_STATES = ["loading", "empty", "error", "unavailable"];
const LOCALES = ["zh-CN", "en", "es", "fr", "ja"];

test("UnavailableState is exported with the degraded-read props", () => {
  assert.match(src, /export function UnavailableState\(/, "UnavailableState missing");
  for (const prop of ["reason", "asOf", "staleContent", "onRetry", "retryLabel"]) {
    assert.ok(src.includes(prop), `UnavailableState must accept \`${prop}\``);
  }
});

test("the primitive owns no empty/zero copy (copy arrives via props)", () => {
  const body = src.slice(src.indexOf("export function UnavailableState("));
  assert.ok(!/>\s*0\s*</.test(body), "UnavailableState must not render a bare 0");
  assert.ok(!body.includes("暂无"), "UnavailableState must not hardcode 暂无");
  assert.ok(!body.includes("未接"), "UnavailableState must not hardcode 未接");
});

test("all four states have unified locale keys in every locale", () => {
  for (const loc of LOCALES) {
    const data = JSON.parse(
      readFileSync(fileURLToPath(new URL(`../web/src/locales/${loc}/common.json`, import.meta.url)), "utf8")
    );
    assert.ok(data.state, `${loc}: missing top-level state namespace`);
    for (const s of UNIFIED_STATES) {
      assert.ok(data.state[s], `${loc}: missing state.${s}`);
      assert.ok(data.state[s].title || data.state[s].message, `${loc}: state.${s} has no copy`);
    }
    assert.ok(data.state.unknown, `${loc}: missing state.unknown (unknown status label)`);
  }
});
