import test from "node:test";
import assert from "node:assert/strict";
import { PRESET_NOTIFICATION, resolveChannels } from "./notification-router.js";

test("routing priority: recipient > pack > role > preset > default", () => {
  assert.deepEqual(
    resolveChannels({presetId: "knowledge-curation", recipientChannels: ["mattermost"]}),
    {channels: ["mattermost"], source: "recipient", profile: null},
  );
  assert.deepEqual(
    resolveChannels({presetId: "knowledge-curation", packChannels: ["inbox", "email"]}).source,
    "pack",
  );
  assert.deepEqual(
    resolveChannels({presetId: "knowledge-curation", roleProfile: "operator"}),
    {channels: ["inbox", "mattermost", "webhook"], source: "role", profile: "operator"},
  );
  assert.deepEqual(
    resolveChannels({presetId: "knowledge-curation"}),
    {channels: ["inbox", "email", "mattermost"], source: "preset", profile: "curator"},
  );
  assert.deepEqual(
    resolveChannels({}),
    {channels: ["inbox", "websocket"], source: "default", profile: "standard"},
  );
});

test("every preset declares a routable notification profile", () => {
  for (const [preset, config] of Object.entries(PRESET_NOTIFICATION)) {
    const resolved = resolveChannels({presetId: preset});
    assert.equal(resolved.source, "preset", preset);
    assert.deepEqual(resolved.channels, config.channels, preset);
  }
});
