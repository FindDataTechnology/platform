// Tests for the Mattermost notification channel (wire-mattermost-notify 1.1).
//
// The properties that matter — each one is a case the implementation could
// plausibly get wrong, so the suite goes red if it regresses:
//   · no webhook is reported as `no_webhook`, never as a send (same rule
//     postAlert pins on the alerting side — the rig never claims it warned);
//   · a non-2xx answer or a network failure is NOT a send, and never a throw;
//   · IM first: with a webhook configured email defaults OFF; explicit
//     NOTIFY_EMAIL off/on wins over that default; without a webhook email
//     stays the fallback;
//   · settings are read per call, so flipping the switch needs no restart;
//   · the payload is the incoming-webhook shape (`text` + optional `channel`),
//     and an empty post costs no network round-trip.
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMattermostPayload,
  createMattermostChannel,
  emailDeliveryEnabled,
  mattermostConfigFromEnv,
} from "./mattermost-notify.js";

/** A recording fetch double: answers a scripted status/body or throws. */
function recorder({ status = 200, body = "", throws = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (throws) throw throws;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
    };
  };
  return { calls, fetchImpl };
}

test("mattermostConfigFromEnv: unset is unconfigured; values are trimmed", () => {
  assert.deepEqual(mattermostConfigFromEnv({}), { configured: false, webhookUrl: "", channel: "" });
  const cfg = mattermostConfigFromEnv({
    MATTERMOST_WEBHOOK_URL: "  https://mm.example/hooks/abc  ",
    MATTERMOST_DEFAULT_CHANNEL: "  town-square ",
  });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.webhookUrl, "https://mm.example/hooks/abc");
  assert.equal(cfg.channel, "town-square");
});

test("emailDeliveryEnabled: explicit NOTIFY_EMAIL wins, unset means IM first", () => {
  const hook = { MATTERMOST_WEBHOOK_URL: "https://mm.example/hooks/x" };
  // Explicit off stops email even with no IM — "邮箱停投" is unconditional.
  for (const v of ["off", "false", "0", "no", "disabled", " OFF "]) {
    assert.equal(emailDeliveryEnabled({ NOTIFY_EMAIL: v, ...hook }), false, `NOTIFY_EMAIL=${v}`);
    assert.equal(emailDeliveryEnabled({ NOTIFY_EMAIL: v }), false, `NOTIFY_EMAIL=${v} without IM`);
  }
  // Explicit on re-enables it.
  for (const v of ["on", "true", "1", "yes", "enabled"]) {
    assert.equal(emailDeliveryEnabled({ NOTIFY_EMAIL: v }), true, `NOTIFY_EMAIL=${v}`);
  }
  // Unset + webhook ⇒ IM first, email off. Unset + no webhook ⇒ email is the
  // only external channel, so it stays on. An unrecognised value falls back to
  // the same default rather than silently killing the fallback.
  assert.equal(emailDeliveryEnabled(hook), false);
  assert.equal(emailDeliveryEnabled({}), true);
  assert.equal(emailDeliveryEnabled({ NOTIFY_EMAIL: "maybe", ...hook }), false);
  assert.equal(emailDeliveryEnabled({ NOTIFY_EMAIL: "maybe" }), true);
});

test("buildMattermostPayload: text trimmed; channel only when non-empty", () => {
  assert.deepEqual(buildMattermostPayload({ text: " a\nb ", channel: "" }), { text: "a\nb" });
  assert.deepEqual(buildMattermostPayload({ text: "x", channel: " ops " }), { text: "x", channel: "ops" });
  assert.deepEqual(buildMattermostPayload({}), { text: "" });
});

test("channel: no webhook reports no_webhook and never calls fetch", async () => {
  const { calls, fetchImpl } = recorder();
  const im = createMattermostChannel({ env: {}, fetchImpl });
  const out = await im({ to: "owner@x", text: "标题\n正文" });
  assert.deepEqual(out, { sent: false, skipped: true, code: "no_webhook" });
  assert.equal(calls.length, 0, "an unconfigured channel must not touch the network");
});

test("channel: a 2xx POST sends the incoming-webhook payload", async () => {
  const { calls, fetchImpl } = recorder();
  const env = { MATTERMOST_WEBHOOK_URL: "https://mm.example/hooks/x", MATTERMOST_DEFAULT_CHANNEL: "alerts" };
  const out = await createMattermostChannel({ env, fetchImpl })({ to: "owner@x", text: "变更通知\n正文" });
  assert.deepEqual(out, { sent: true, code: "delivered", channel: "alerts" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://mm.example/hooks/x");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), { text: "变更通知\n正文", channel: "alerts" });
});

test("channel: without a default channel the payload omits `channel`", async () => {
  const { calls, fetchImpl } = recorder();
  const env = { MATTERMOST_WEBHOOK_URL: "https://mm.example/hooks/x" };
  const out = await createMattermostChannel({ env, fetchImpl })({ to: "owner@x", text: "hi" });
  assert.equal(out.sent, true);
  assert.equal("channel" in JSON.parse(calls[0].init.body), false);
});

test("channel: a non-2xx answer is not a send (status + bounded detail)", async () => {
  const { fetchImpl } = recorder({ status: 500, body: "boom " + "x".repeat(500) });
  const env = { MATTERMOST_WEBHOOK_URL: "https://mm.example/hooks/x" };
  const out = await createMattermostChannel({ env, fetchImpl })({ to: "owner@x", text: "hi" });
  assert.equal(out.sent, false);
  assert.equal(out.code, "http_error");
  assert.equal(out.status, 500);
  assert.match(out.detail, /^boom /);
  assert.ok(out.detail.length <= 200);
});

test("channel: a network failure is not a send and never throws", async () => {
  const { fetchImpl } = recorder({ throws: new Error("connect ECONNREFUSED") });
  const env = { MATTERMOST_WEBHOOK_URL: "https://mm.example/hooks/x" };
  const out = await createMattermostChannel({ env, fetchImpl })({ to: "owner@x", text: "hi" });
  assert.equal(out.sent, false);
  assert.equal(out.code, "network_error");
  assert.match(out.detail, /ECONNREFUSED/);
});

test("channel: env is read per call, so enabling the webhook needs no restart", async () => {
  const { calls, fetchImpl } = recorder();
  let env = {};
  const im = createMattermostChannel({ env: () => env, fetchImpl });
  assert.equal((await im({ text: "first" })).code, "no_webhook");
  env = { MATTERMOST_WEBHOOK_URL: "https://mm.example/hooks/x" };
  assert.equal((await im({ text: "second" })).sent, true);
  assert.equal(calls.length, 1);
});

test("channel: empty text is refused before the network", async () => {
  const { calls, fetchImpl } = recorder();
  const env = { MATTERMOST_WEBHOOK_URL: "https://mm.example/hooks/x" };
  const out = await createMattermostChannel({ env, fetchImpl })({ to: "owner@x", text: "   " });
  assert.deepEqual(out, { sent: false, skipped: true, code: "empty_text" });
  assert.equal(calls.length, 0);
});

test("channel: a timeout aborts the POST (and 0 disables it)", async () => {
  const sent = recorder();
  const env = { MATTERMOST_WEBHOOK_URL: "https://mm.example/hooks/x" };
  await createMattermostChannel({ env, fetchImpl: sent.fetchImpl })({ text: "hi" });
  assert.ok(sent.calls[0].init.signal instanceof AbortSignal);

  const open = recorder();
  await createMattermostChannel({ env, fetchImpl: open.fetchImpl, timeoutMs: 0 })({ text: "hi" });
  assert.equal(open.calls[0].init.signal, undefined);
});
