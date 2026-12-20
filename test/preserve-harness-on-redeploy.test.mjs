// Preserve harness on redeploy tests (preserve-harness-on-redeploy)
//
//   node --test test/preserve-harness-on-redeploy.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { composeDescriptor } from "../lib/agent-serving.js";

const BASE_MANIFEST = { name: "test" };
const BASE_AGENT = {
  id: "agent1",
  name: "Agent 1",
  persona: "test persona",
  serving: { protocol: "a2a", harness: "dsh" },
};

test("composeDescriptor: request harness override wins", () => {
  const d = composeDescriptor({
    packId: "p1", version: "1", manifest: BASE_MANIFEST, agent: BASE_AGENT,
    harness: "acp-claude-code", preservedHarness: "dsh",
  });
  assert.equal(d.harness, "acp-claude-code");
});

test("composeDescriptor: preserved harness used when request absent", () => {
  const d = composeDescriptor({
    packId: "p1", version: "1", manifest: BASE_MANIFEST, agent: BASE_AGENT,
    harness: undefined, preservedHarness: "acp-claude-code",
  });
  assert.equal(d.harness, "acp-claude-code", "preserved harness survives redeploy");
});

test("composeDescriptor: explicit null harness clears to serving declaration", () => {
  const d = composeDescriptor({
    packId: "p1", version: "1", manifest: BASE_MANIFEST, agent: BASE_AGENT,
    harness: null, preservedHarness: "acp-claude-code",
  });
  assert.equal(d.harness, "dsh", "explicit null → falls back to serving declaration");
});

test("composeDescriptor: no preserved, no request → serving declaration", () => {
  const d = composeDescriptor({
    packId: "p1", version: "1", manifest: BASE_MANIFEST, agent: BASE_AGENT,
    harness: undefined, preservedHarness: null,
  });
  assert.equal(d.harness, "dsh");
});

test("composeDescriptor: no preserved, no request, no serving → no harness", () => {
  const agentNoServing = { ...BASE_AGENT, serving: { protocol: "a2a" } };
  const d = composeDescriptor({
    packId: "p1", version: "1", manifest: BASE_MANIFEST, agent: agentNoServing,
    harness: undefined, preservedHarness: null,
  });
  assert.equal(d.harness, undefined, "no harness field at all");
});

test("composeDescriptor: preserved overrides serving when request absent", () => {
  const agentDefault = { ...BASE_AGENT }; // serving.harness = "dsh"
  const d = composeDescriptor({
    packId: "p1", version: "1", manifest: BASE_MANIFEST, agent: agentDefault,
    harness: undefined, preservedHarness: "acp-claude-code",
  });
  assert.equal(d.harness, "acp-claude-code", "preserved beats serving declaration");
});