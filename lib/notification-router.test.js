import test from "node:test";
import assert from "node:assert/strict";
import { NOTIFICATION_PROFILES, PRESET_NOTIFICATION, resolveChannels } from "./notification-router.js";

test("routing priority: recipient > pack > role > preset > default", () => {
  assert.deepEqual(
    resolveChannels({presetId: "knowledge-curation", recipientChannels: ["inbox", "webhook"]}),
    {channels: ["inbox", "webhook"], source: "recipient", profile: null},
  );
  assert.deepEqual(
    resolveChannels({presetId: "knowledge-curation", packChannels: ["inbox", "email"]}).source,
    "pack",
  );
  assert.deepEqual(
    resolveChannels({presetId: "knowledge-curation", roleProfile: "operator"}),
    {channels: ["inbox", "webhook"], source: "role", profile: "operator"},
  );
  assert.deepEqual(
    resolveChannels({presetId: "knowledge-curation"}),
    {channels: ["inbox", "email"], source: "preset", profile: "curator"},
  );
  assert.deepEqual(
    resolveChannels({}),
    {channels: ["inbox", "websocket"], source: "default", profile: "standard"},
  );
});

test("no notification profile or preset routes to mattermost", () => {
  for (const [name, channels] of Object.entries(NOTIFICATION_PROFILES)) {
    assert.ok(channels.every((c) => !/mattermost/i.test(c)), name);
  }
  for (const [preset, config] of Object.entries(PRESET_NOTIFICATION)) {
    assert.ok(config.channels.every((c) => !/mattermost/i.test(c)), preset);
    assert.ok(resolveChannels({presetId: preset}).channels.every((c) => !/mattermost/i.test(c)), preset);
  }
});

test("every preset declares a routable notification profile", () => {
  for (const [preset, config] of Object.entries(PRESET_NOTIFICATION)) {
    const resolved = resolveChannels({presetId: preset});
    assert.equal(resolved.source, "preset", preset);
    assert.deepEqual(resolved.channels, config.channels, preset);
  }
});
