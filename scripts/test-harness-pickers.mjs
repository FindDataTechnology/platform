#!/usr/bin/env node
// ── Pack editor harness pickers (unify-harness-capability-domain 2.4) ───────
//
// Static assertions over the SPA sources, mirroring the 3.3 fleet picker test:
// the install-target picker is bounded by `manifest.harnesses`, the execution
// picker by the agent's `serving.harness(es)`, and both draw their ids from the
// ONE canonical catalog (no hand-typed table, no free-text field).
//
//   node --test scripts/test-harness-pickers.mjs

import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { installHarnessIds, executeHarnessIds } from "../lib/harness-catalog.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

// The shared UI was migrated to @platform/core (add-surface-contract); its
// `@platform/lib/*` alias maps to repo lib/* in web/tsconfig.json and
// facet/web/tsconfig.json. Teach Node the same alias before importing the TS
// projection — no stub, config.ts itself runs against the canonical catalog.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@platform/lib/")) {
      return next(pathToFileURL(path.join(ROOT, "lib", specifier.slice("@platform/lib/".length))).href, context);
    }
    return next(specifier, context);
  },
});

test("2.4 the web projection is the canonical catalog (no second table)", async () => {
  const mod = await import("../web/src/lib/harness-catalog.ts");
  assert.deepEqual([...mod.INSTALL_HARNESS_IDS].sort(), installHarnessIds().sort());
  assert.deepEqual([...mod.EXECUTE_HARNESS_IDS].sort(), executeHarnessIds().sort());
  assert.match(read("web/src/lib/harness-catalog.ts"), /lib\/harness-catalog\.json/);
});

test("2.4 install targets are bounded to manifest.harnesses ∩ catalog install ids", async () => {
  const { installTargetsFor, INSTALL_HARNESS_IDS } = await import("../web/src/lib/harness-catalog.ts");
  assert.deepEqual(installTargetsFor({ harnesses: ["cursor"] }), ["cursor"]);
  assert.deepEqual(installTargetsFor({}), [...INSTALL_HARNESS_IDS]);
  // An install-only id cannot leak through a stray declaration.
  assert.deepEqual(installTargetsFor({ harnesses: ["dsh"] }), []);

  const sheet = read("web/src/components/packs/AgentSpecSheet.tsx");
  assert.match(sheet, /installTargets/);
  assert.match(sheet, /installTargets\.map/);
  // DS 组件化（ui-land-20261224）：原生 <select> 换成 @ds/atoms 的 Select 转发层，
  // 仍是带 <option> 的原生选择控件（安装目标枚举来自 installTargets.map）。
  assert.match(sheet, /<Select\b[\s\S]*?\{installTargets\.map\(/);
  assert.match(sheet, /<option\b/);
  const page = read("web/src/components/packs/PackDetailPage.tsx");
  assert.match(page, /installTargets=\{installTargetsFor\(m as PackManifest\)\}/);
});

test("2.4 execution picker is bounded to the agent's serving.harness(es), no free text", async () => {
  const { executeHarnessesFor } = await import("../web/src/lib/harness-catalog.ts");
  assert.deepEqual(executeHarnessesFor({ harnesses: ["dsh"] }), ["dsh"]);
  assert.deepEqual(executeHarnessesFor({ harness: "acp-claude-code" }), ["acp-claude-code"]);
  assert.deepEqual(executeHarnessesFor({}), ["dsh"]);
  // An install-only id is not an execution harness.
  assert.deepEqual(executeHarnessesFor({ harnesses: ["zcode"] }), ["dsh"]);

  const panel = read("web/src/components/packs/PackDeployPanel.tsx");
  assert.match(panel, /executeHarnessesFor\(a\.serving\)/);
  assert.match(panel, /pack-deploy-harness-\$\{a\.id\}/);
  // DS 组件化（ui-land-20261224）：同上，Select 转发层 + 原生 <option>。
  assert.match(panel, /<Select\b[\s\S]*?executeHarnessesFor\(a\.serving\)\.map\(/);
  assert.match(panel, /<option\b/);
  assert.equal(/任意 harness/i.test(panel), false, "free-text harness field absent");
});
