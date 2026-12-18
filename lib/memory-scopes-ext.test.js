import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const scopesPath = new URL("../fleet-packs/tide/tide-coding-roles/memory-scopes.json", import.meta.url);
const scopes = JSON.parse(readFileSync(scopesPath, "utf8"));

const PRESETS = new Set(["agent-work", "knowledge-curation", "episodic-trace", "graph-rag", "vector-only"]);
const PROFILES = new Set(["standard", "curator", "operator", "silent", "realtime"]);

test("every tide role declares a resolvable memory mode and profiles", () => {
  for (const [role, cfg] of Object.entries(scopes.roles)) {
    assert.ok(PRESETS.has(cfg.memoryMode), `${role}: unknown memoryMode ${cfg.memoryMode}`);
    assert.ok(PROFILES.has(cfg.notificationProfile), `${role}: unknown notificationProfile ${cfg.notificationProfile}`);
    assert.ok(PROFILES.has(cfg.knowledgeProfile), `${role}: unknown knowledgeProfile ${cfg.knowledgeProfile}`);
    assert.equal(typeof cfg.monitoringEnabled, "boolean", `${role}: monitoringEnabled must be boolean`);
    // Existing axes must survive the extension untouched
    assert.equal(typeof cfg.project, "string");
    assert.ok(Array.isArray(cfg.sharedGrants));
    assert.ok(Array.isArray(cfg.knowledgePaths));
  }
});

test("reviewers and proposers curate knowledge; operators monitor", () => {
  assert.equal(scopes.roles["tide-reviewer"].memoryMode, "knowledge-curation");
  assert.equal(scopes.roles["tide-proposer"].memoryMode, "knowledge-curation");
  assert.equal(scopes.roles["tide-operator"].notificationProfile, "operator");
  assert.equal(scopes.roles["tide-dispatch"].memoryMode, "agent-work");
});
