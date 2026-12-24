// Acceptance for retire-mattermost-native-delivery (us-ac-native-delivery):
// the active notification surface has no Mattermost channel, route, or module.
// These assertions read the real source/state — no network, no external IM.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  builtinChannels,
  configureChannelRuntime,
  deliver,
  getChannel,
} from "./notification-channels/index.js";
import { NOTIFICATION_PROFILES, PRESET_NOTIFICATION, resolveChannels } from "./notification-router.js";
import { createAgentEventBus } from "./agent-event-bus/index.js";
import { createWorkReportSink } from "./work-report-sink.js";
import { handleNotify } from "./notify-mcp-tool.js";

const source = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("A1: builtin channels are the five native/generic transports, no mattermost", () => {
  assert.deepEqual(builtinChannels.map((c) => c.id), ["websocket", "sse", "inbox", "email", "webhook"]);
  assert.ok(builtinChannels.every((c) => !/mattermost/i.test(c.id)));
  assert.equal(getChannel("mattermost"), undefined);
  assert.ok(getChannel("email"));
  assert.ok(getChannel("webhook"));
});

test("A2: routing presets/profiles resolve to native/generic channels only", () => {
  assert.deepEqual(resolveChannels({roleProfile: "curator"}).channels, ["inbox", "email"]);
  assert.deepEqual(resolveChannels({roleProfile: "operator"}).channels, ["inbox", "webhook"]);
  assert.deepEqual(resolveChannels({presetId: "knowledge-curation"}).channels, ["inbox", "email"]);
  assert.deepEqual(resolveChannels({}).channels, ["inbox", "websocket"]);
  for (const [name, channels] of Object.entries(NOTIFICATION_PROFILES)) {
    assert.ok(channels.every((c) => !/mattermost/i.test(c)), `profile ${name}`);
  }
  for (const [preset, config] of Object.entries(PRESET_NOTIFICATION)) {
    assert.ok(config.channels.every((c) => !/mattermost/i.test(c)), `preset ${preset}`);
    assert.ok(resolveChannels({presetId: preset}).channels.every((c) => !/mattermost/i.test(c)), `preset ${preset} resolved`);
  }
});

test("A3: mattermost module is deleted and active sources carry no mattermost text/import", () => {
  assert.equal(existsSync(fileURLToPath(new URL("./mattermost-notify.js", import.meta.url))), false);
  assert.equal(existsSync(fileURLToPath(new URL("./mattermost-notify.test.js", import.meta.url))), false);
  for (const rel of ["./notification-channels/index.js", "./notification-router.js"]) {
    const text = source(rel);
    assert.doesNotMatch(text, /mattermost/i, `${rel} still mentions mattermost`);
    assert.doesNotMatch(text, /mattermost-notify/i, `${rel} still imports mattermost-notify`);
  }
});

test("A4: handleNotify curator preset routes and delivers only inbox/email", async () => {
  configureChannelRuntime({notifyStore: null, broadcastWs: null, sseClients: null, env: {}});
  const bus = createAgentEventBus();
  const sink = createWorkReportSink();
  const out = await handleNotify({
    event: "knowledge.published",
    payload: {conceptId: "c1", type: "Note", title: "t"},
  }, {bus, sink, presetId: "knowledge-curation", source: {kind: "agent", id: "curator"}});
  assert.deepEqual(out.routed.channels, ["inbox", "email"]);
  assert.ok(out.routed.channels.every((c) => !/mattermost/i.test(c)));
  assert.deepEqual(out.delivery.map((r) => r.channelId), ["inbox", "email"]);
  assert.ok(out.delivery.every((r) => !/mattermost/i.test(r.channelId)));
  assert.ok(out.delivery.every((r) => r.success === false && r.skipped === true));
});

test("A5: generic email/webhook remain builtin; unconfigured still skipped not success", async () => {
  configureChannelRuntime({notifyStore: null, broadcastWs: null, sseClients: null, env: {}});
  const out = await deliver({id: "m-retire", event: "task.completed", payload: {}}, ["email", "webhook"]);
  assert.equal(out.overallSuccess, false);
  for (const r of out.results) {
    assert.equal(r.success, false, r.channelId);
    assert.equal(r.skipped, true, r.channelId);
    assert.equal(r.error.code, "not_configured", r.channelId);
  }
  const retired = await deliver({id: "m-retire-2", event: "task.completed", payload: {}}, ["mattermost"]);
  assert.equal(retired.overallSuccess, false);
  assert.equal(retired.results[0].success, false);
  assert.equal(retired.results[0].error.code, "unknown_channel");
});