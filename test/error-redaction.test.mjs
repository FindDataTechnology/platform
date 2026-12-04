// Client-facing errors must not carry transport internals: an upstream URL can
// embed an access_token, and a driver error can name a host:port or an absolute
// path. Detail belongs in the operator log, redacted.
import test from "node:test";
import assert from "node:assert/strict";

import { redactDetail, publicError } from "../lib/error-redaction.js";
import { FetchTimeoutError, fetchWithTimeout } from "../lib/fetch-with-timeout.js";
import { postJson } from "../server/bots/adapter.js";

test("redactDetail masks URLs, host:port and absolute paths", () => {
  assert.equal(
    redactDetail("request to https://qyapi.weixin.qq.com/x?access_token=SECRET failed"),
    "request to <url> failed",
  );
  assert.equal(redactDetail("connect ECONNREFUSED 127.0.0.1:3123"), "connect ECONNREFUSED <host:port>");
  assert.equal(redactDetail("Cannot read /data/cells/u1/session.json: EACCES"), "Cannot read <path>: EACCES");
  assert.equal(redactDetail("plain failure"), "plain failure");
});

test("publicError answers a generic message plus code and never echoes the detail", () => {
  const err = Object.assign(new Error("connect ECONNREFUSED 100.64.0.3:30432"), { code: "ECONNREFUSED" });
  const log = console.error;
  let logged = "";
  console.error = (line) => { logged = String(line); };
  try {
    const body = publicError(err, { message: "internal error", label: "test" });
    assert.deepEqual(body, { error: "internal error", code: "ECONNREFUSED" });
    assert.match(logged, /<host:port>/);
    assert.doesNotMatch(logged, /100\.64\.0\.3/);
  } finally {
    console.error = log;
  }
});

test("a fetch timeout keeps the URL on the error but not in the message", async () => {
  const url = "https://qyapi.weixin.qq.com/cgi-bin/send?access_token=SECRET";
  // Honors the abort signal like undici: the wrapper surfaces its abort reason.
  const hanging = (_url, init = {}) =>
    new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
  await assert.rejects(
    fetchWithTimeout(url, {}, { fetchImpl: hanging, timeoutMs: 20 }),
    (err) => {
      assert.ok(err instanceof FetchTimeoutError);
      assert.equal(err.url, url);
      assert.match(err.message, /timed out after 20ms/);
      assert.doesNotMatch(err.message, /access_token|SECRET|qyapi/);
      return true;
    },
  );
});

test("postJson does not put the request URL (and its token) into the thrown message", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 401, text: async () => "bad token" });
  try {
    await assert.rejects(
      postJson("https://qyapi.weixin.qq.com/cgi-bin/send?access_token=SECRET", {}),
      (err) => {
        assert.equal(err.message, "HTTP 401: bad token");
        assert.doesNotMatch(err.message, /access_token|SECRET|qyapi/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = original;
  }
});
