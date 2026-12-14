// Client-facing errors must not carry transport internals: an upstream URL can
// embed an access_token, and a driver error can name a host:port or an absolute
// path. Detail belongs in the operator log, redacted.
import test from "node:test";
import assert from "node:assert/strict";

import { redactDetail, publicError, publicErrorFor } from "../lib/error-redaction.js";
import { FetchTimeoutError, fetchWithTimeout } from "../lib/fetch-with-timeout.js";
import { postJson } from "../server/bots/adapter.js";
import fs from "node:fs";
import path from "node:path";

test("redactDetail masks URLs, host:port and absolute paths", () => {
  assert.equal(
    redactDetail("request to https://qyapi.weixin.qq.com/x?access_token=SECRET failed"),
    "request to <url> failed",
  );
  assert.equal(redactDetail("connect ECONNREFUSED 127.0.0.1:3123"), "connect ECONNREFUSED <host:port>");
  assert.equal(redactDetail("Cannot read /data/cells/u1/session.json: EACCES"), "Cannot read <path>: EACCES");
  assert.equal(redactDetail("plain failure"), "plain failure");
});

test("redactDetail covers the round-two samples without mangling dates/times", () => {
  assert.equal(redactDetail("[::ffff:127.0.0.1]:8080"), "<host:port>");
  assert.equal(redactDetail("2001:db8::1:8080"), "<host:port>");
  assert.equal(redactDetail("C:\\Users\\x\\app\\main.log"), "<path>");
  assert.equal(redactDetail("/var/log/my app/error.log"), "<path>");
  assert.equal(redactDetail("api.internal/hooks?access_token=SECRET"), "api.internal/hooks?access_token=<redacted>");
  assert.equal(redactDetail("created 12/04/2026"), "created 12/04/2026");
  assert.equal(redactDetail("at 12:30:45"), "at 12:30:45");
});

test("publicError answers a generic message plus code and never echoes the detail", () => {
  const err = Object.assign(new Error("connect ECONNREFUSED 198.51.100.3:30432"), { code: "ECONNREFUSED" });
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

test("publicError maps an unknown internal code to internal_error", () => {
  const log = console.error;
  console.error = () => {};
  try {
    const body = publicError(new Error("boom"), { code: undefined });
    assert.equal(body.code, "internal_error");
    const mapped = publicError(Object.assign(new Error("boom"), { code: "SQLITE_PRIVATE_TABLE" }), { message: "internal error" });
    assert.equal(mapped.code, "internal_error");
    const known = publicErrorFor(Object.assign(new Error("not found"), { code: "not_found", status: 404 }));
    assert.deepEqual(known.body, { error: "not found", code: "not_found" });
    // Pack install confirmation gate must reach the client verbatim, not
    // flattened to `invalid_request` (pack-store.js throws this with details).
    const confirm = publicErrorFor(
      Object.assign(new Error("script bearing pack requires confirmation"), { code: "script-confirm-required", status: 400 }),
    );
    assert.equal(confirm.body.code, "script-confirm-required");
  } finally {
    console.error = log;
  }
});

test("publicErrorFor keeps a 4xx reason (redacted) and hides a 5xx detail", () => {
  const log = console.error;
  console.error = () => {};
  try {
    const bad = publicErrorFor(Object.assign(new Error("bad /var/log/my app/x.log"), { status: 400 }));
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, "bad <path>");
    const down = publicErrorFor(Object.assign(new Error("connect ECONNREFUSED 198.51.100.3:30432"), { status: 502 }));
    assert.equal(down.status, 502);
    assert.deepEqual(down.body, { error: "internal error", code: "internal_error" });
  } finally {
    console.error = log;
  }
});

test("no 500 handler or WS error payload still sends a raw err.message", () => {
  const roots = ["server", "gateway", "lib"];
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      if (!entry.name.endsWith(".js")) continue;
      const src = fs.readFileSync(p, "utf8");
      if (/res\.status\(500\)\.json\(\{\s*error:\s*(err|e)\??\.message/.test(src)) offenders.push(`${p}:500`);
      if (/(?:ws\.send|sendToViewers)\([^;]*message:\s*(err|e)\??\.message/.test(src)) offenders.push(`${p}:ws`);
    }
  };
  for (const r of roots) walk(r);
  assert.deepEqual(offenders, []);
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
