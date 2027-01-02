// 端口被占时要说清楚是谁占着（2027-01-02 本机：brkok 崩溃循环的日志只有一句 EADDRINUSE）。
import test from "node:test";
import assert from "node:assert/strict";
import { describePortHolder, explainBindFailure } from "../facet/port-holder.js";

const fakeFetch = (impl) => async (url, init) => impl(url, init);

test("回环上答 service=facet：认成另一个 FACET 实例，并带 buildSha", async () => {
  const got = await describePortHolder(3155, {
    fetchImpl: fakeFetch(async (url) => {
      assert.match(url, /^http:\/\/127\.0\.0\.1:3155\/api\/health$/);
      return { status: 200, json: async () => ({ ok: true, service: "facet", buildSha: "abcdef1234567890" }) };
    }),
  });
  assert.equal(got.kind, "facet");
  assert.match(got.detail, /abcdef123456/);
  assert.match(got.detail, /另一个 FACET/);
});

test("端口通但不像 FACET：说成别的进程或端口转发", async () => {
  const got = await describePortHolder(3155, {
    fetchImpl: fakeFetch(async () => ({ status: 502, json: async () => ({ error: "bad gateway" }) })),
  });
  assert.equal(got.kind, "listening");
  assert.match(got.detail, /不是 FACET/);
});

test("回环连不上：提示可能是别的地址（如 tailscale serve）占着同一端口", async () => {
  const got = await describePortHolder(3155, {
    fetchImpl: fakeFetch(async () => { throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" }); }),
  });
  assert.equal(got.kind, "closed");
  assert.match(got.detail, /tailscale serve/);
});

test("0.0.0.0 当 host 时按回环探测，且未设 HOST 的提示只在真没设时出现", async () => {
  let seen = null;
  const withHost = await explainBindFailure(Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" }), {
    port: 3155,
    host: "127.0.0.1",
    fetchImpl: fakeFetch(async (url) => { seen = url; return { status: 200, json: async () => ({ service: "facet", buildSha: "x" }) }; }),
  });
  assert.match(seen, /127\.0\.0\.1:3155/);
  assert.doesNotMatch(withHost, /未设 HOST/);
  assert.match(withHost, /另一个 FACET/);

  const wildcard = await explainBindFailure(Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" }), {
    port: 3155,
    host: null,
    fetchImpl: fakeFetch(async () => { throw new Error("refused"); }),
  });
  assert.match(wildcard, /bind 0\.0\.0\.0:3155/);
  assert.match(wildcard, /未设 HOST/);
});

test("非 EADDRINUSE 错误不加诊断噪音", async () => {
  const line = await explainBindFailure(new Error("EACCES"), { port: 80, host: "127.0.0.1", fetchImpl: fakeFetch(async () => { throw new Error("x"); }) });
  assert.equal((line.match(/占用诊断/g) || []).length, 0);
  assert.match(line, /EACCES/);
});
