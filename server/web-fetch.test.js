// SSRF guard for URL ingestion (fix-document-url-fetch-ssrf).
//
// Each case is one bypass the old literal-only check allowed:
//   · a name that resolves to loopback (127.0.0.1.nip.io)
//   · a public URL that 302s into the private net
//   · an unbounded body buffered before the byte cap was applied
//
// Run: node --test server/web-fetch.test.js

import test from "node:test";
import assert from "node:assert/strict";

// Force the no-proxy path so the global fetch stub below is what's exercised.
for (const key of ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"]) delete process.env[key];

const { isPrivateHost, isPrivateAddress, assertPublicAddress, fetchUrlAsText } = await import("./web-fetch.js");

const PRIVATE = /private or local network/;

test("literal private hosts are rejected", () => {
  for (const host of ["localhost", "foo.local", "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "::1"]) {
    assert.equal(isPrivateHost(host), true, host);
  }
  assert.equal(isPrivateHost("8.8.8.8"), false);
  assert.equal(isPrivateHost("example.com"), false);
});

test("private address ranges are rejected, public addresses are not", () => {
  for (const ip of ["0.0.0.0", "10.0.0.1", "127.0.0.1", "100.64.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1"]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "192.169.0.1", "2001:db8::1", "2606:4700::1111"]) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
  for (const ip of ["::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1"]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  assert.equal(isPrivateAddress("::ffff:8.8.8.8"), false);
  assert.equal(isPrivateAddress("not-an-ip"), true);
});

test("a hostname resolving to loopback is rejected (nip.io bypass)", async () => {
  const lookup = async () => [{ address: "127.0.0.1", family: 4 }];
  await assert.rejects(assertPublicAddress("127.0.0.1.nip.io", lookup), PRIVATE);
});

test("any private record in the DNS answer rejects the host", async () => {
  const lookup = async () => [
    { address: "93.184.216.34", family: 4 },
    { address: "10.0.0.7", family: 4 },
  ];
  await assert.rejects(assertPublicAddress("mixed.example", lookup), PRIVATE);
});

test("a public-resolving host passes", async () => {
  const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  await assertPublicAddress("example.com", lookup);
});

test("literal addresses skip DNS", async () => {
  let called = false;
  const lookup = async () => {
    called = true;
    return [];
  };
  await assertPublicAddress("8.8.8.8", lookup);
  assert.equal(called, false);
  await assert.rejects(assertPublicAddress("169.254.169.254", lookup), PRIVATE);
});

const publicResponse = (body = "hi") => new Response(body, { status: 200 });

test("fetch refuses literal private targets before any request", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("must not be called");
  };
  try {
    await assert.rejects(fetchUrlAsText("http://127.0.0.1:18081/"), PRIVATE);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a redirect into the private net is rejected", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } });
  };
  try {
    await assert.rejects(fetchUrlAsText("http://8.8.8.8/"), PRIVATE);
    assert.equal(calls, 1); // the private hop is never requested
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a redirect to another public host is followed via manual handling", async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (target) => {
    seen.push(String(target));
    return seen.length === 1
      ? new Response(null, { status: 301, headers: { location: "http://1.1.1.1/page" } })
      : publicResponse("<html><body>hello world</body></html>");
  };
  try {
    assert.equal(await fetchUrlAsText("http://8.8.8.8/"), "hello world");
    assert.deepEqual(seen, ["http://8.8.8.8/", "http://1.1.1.1/page"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("redirect loops are capped", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: "http://1.1.1.1/" } });
  try {
    await assert.rejects(fetchUrlAsText("http://8.8.8.8/"), /too many redirects/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the body is streamed and cut at maxBytes", async () => {
  const realFetch = globalThis.fetch;
  let canceled = false;
  let pulls = 0;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    pull(controller) {
      pulls += 1;
      if (pulls <= 3) controller.enqueue(encoder.encode("abcdefgh"));
      else controller.close();
    },
    cancel() {
      canceled = true;
    },
  });
  globalThis.fetch = async () => ({ ok: true, status: 200, headers: new Headers(), body: stream });
  try {
    const text = await fetchUrlAsText("http://8.8.8.8/", { maxBytes: 10 });
    assert.equal(text, "abcdefghab");
    assert.equal(canceled, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("non-2xx responses are errors", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("nope", { status: 500 });
  try {
    await assert.rejects(fetchUrlAsText("http://8.8.8.8/"), /HTTP 500/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
