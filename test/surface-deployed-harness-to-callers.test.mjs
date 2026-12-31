// Surface deployed harness to callers (surface-deployed-harness-to-callers 2.1)
//
//   node --test test/surface-deployed-harness-to-callers.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { composeAgentCard, deployToRegistry } from "../lib/agent-serving.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

// Every registry call succeeds; agent list is empty (no port occupancy).
const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ total_count: 0, items: [], has_next: false }) });

function manifestWith(serving) {
  return {
    name: "pack",
    agents: [{ id: "agent1", name: "Agent 1", persona: "p", serving: { protocol: "a2a", ...serving } }],
  };
}

async function deploy({ manifest, harnessOverrides }) {
  return deployToRegistry({
    packId: "p1",
    version: 1,
    manifest,
    runnerBaseUrl: "http://runner:8791",
    packsPublicBase: "http://packs",
    fetchImpl: fakeFetch,
    harnessOverrides,
    reassuranceDelays: [],
  });
}

test("deployed[] echoes the effective harness (deployer choice)", async () => {
  const out = await deploy({ manifest: manifestWith({ harness: "dsh" }), harnessOverrides: { agent1: "acp-claude-code" } });
  assert.equal(out.deployed[0].harness, "acp-claude-code");
});

test("deployed[] echoes the serving-declared harness when no override", async () => {
  const out = await deploy({ manifest: manifestWith({ harness: "dsh" }), harnessOverrides: {} });
  assert.equal(out.deployed[0].harness, "dsh");
});

test("deployed[] harness is null when nothing is declared (runner default)", async () => {
  const out = await deploy({ manifest: manifestWith({}), harnessOverrides: {} });
  assert.equal(out.deployed[0].harness, null);
});

test("the public card never exposes the effective harness (declared boundary)", () => {
  const manifest = manifestWith({ harness: "acp-claude-code" });
  const card = composeAgentCard(manifest, manifest.agents[0]);
  assert.equal("harness" in card, false);
  assert.equal(composeAgentCard.length, 2, "the card composer takes no deployed-harness parameter");
  assert.match(read("openspec/specs/a2a-agent-serving/spec.md"), /public AgentCard SHALL NOT expose the effective harness/);
});

test("the deployed-role readout renders harness or the runner default", () => {
  const panel = read("web/src/components/packs/PackDeployPanel.tsx");
  assert.match(panel, /d\.harness \?/);
  assert.match(panel, /deployRunnerDefault/);
  for (const locale of ["en", "es", "fr", "ja", "zh-CN"]) {
    assert.match(read(`web/src/locales/${locale}/common.json`), /"deployRunnerDefault"/, locale);
  }
});
