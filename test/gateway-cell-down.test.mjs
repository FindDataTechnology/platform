// harden-gateway-cell-down-shell — an unreachable cell must not turn every page
// navigation into raw JSON. Navigation gets a 503 self-contained shell; API and
// asset paths keep the byte-identical 502 JSON. The negative cases (what is NOT
// a navigation) are asserted explicitly so the classifier cannot quietly widen.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isNavigationRequest, respondCellDown, respondCellStartFailure } from "../gateway/proxy.js";
import { pickLang, renderCellDownPage } from "../gateway/cell-down.js";

function fakeReq({ method = "GET", path = "/chat", accept = "text/html", acceptLanguage = "zh-CN" } = {}) {
  return {
    method,
    path,
    url: path,
    headers: { "accept-language": acceptLanguage },
    // Express accepts(): string match against the Accept header.
    accepts: (type) => accept.includes(type),
  };
}

function fakeRes() {
  const res = {
    headersSent: false,
    statusCode: null,
    headers: null,
    body: "",
    writeHead(code, headers) {
      res.statusCode = code;
      res.headers = headers;
    },
    end(body) {
      res.body = body ?? "";
    },
  };
  return res;
}

describe("gateway cell-down: navigation classifier", () => {
  it("treats GET + Accept html on an app path as a navigation", () => {
    assert.equal(isNavigationRequest(fakeReq({ path: "/chat" })), true);
    assert.equal(isNavigationRequest(fakeReq({ path: "/" })), true);
    assert.equal(isNavigationRequest(fakeReq({ path: "/inbox" })), true);
  });

  it("never treats API / external / auth / assets / health as navigation", () => {
    for (const path of ["/api/config", "/external/x", "/auth/login", "/assets/app.js", "/healthz", "/readyz", "/zhiyu/embed/x"]) {
      assert.equal(isNavigationRequest(fakeReq({ path })), false, path);
    }
  });

  it("non-GET and non-html requests are programmatic", () => {
    assert.equal(isNavigationRequest(fakeReq({ method: "POST", path: "/chat" })), false);
    assert.equal(isNavigationRequest(fakeReq({ path: "/chat", accept: "application/json" })), false);
  });
});

describe("gateway cell-down: response shape", () => {
  it("navigation error → 503 HTML shell, bilingual, no-store", () => {
    const req = fakeReq({ path: "/chat", acceptLanguage: "zh-CN,zh;q=0.9" });
    const res = fakeRes();
    respondCellDown(req, res, new Error("connect ECONNREFUSED 10.43.207.210:3100"));
    assert.equal(res.statusCode, 503);
    assert.match(res.headers["content-type"], /text\/html/);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.match(res.body, /正在启动/);
    assert.match(res.body, /立即重试/);
    assert.match(res.body, /http-equiv="refresh" content="5"/);
    assert.match(res.body, /location\.reload\(\)/);
  });

  it("API error → 502 JSON without leaking the executor address", () => {
    const req = fakeReq({ path: "/api/config", accept: "application/json" });
    const res = fakeRes();
    respondCellDown(req, res, new Error("connect ECONNREFUSED 10.43.207.210:3100"));
    assert.equal(res.statusCode, 502);
    assert.equal(res.headers["content-type"], "application/json");
    assert.equal(res.body, JSON.stringify({ error: "Cell unavailable" }));
    assert.doesNotMatch(res.body, /10\.43\.207\.210|3100/);
  });

  it("assets keep the JSON error (not a shell)", () => {
    const req = fakeReq({ path: "/assets/index-abc.js", accept: "text/html" });
    const res = fakeRes();
    respondCellDown(req, res, new Error("boom"));
    assert.equal(res.statusCode, 502);
    assert.equal(res.headers["content-type"], "application/json");
  });
});

describe("gateway cell-down: shell + language", () => {
  it("picks zh only for a leading zh tag, else en", () => {
    assert.equal(pickLang("zh-CN,zh;q=0.9,en;q=0.8"), "zh");
    assert.equal(pickLang("en-US,en;q=0.9"), "en");
    assert.equal(pickLang(""), "en");
  });

  it("shell has no external asset or cell reference", () => {
    const html = renderCellDownPage({ lang: "en", retrySecs: 5 });
    assert.doesNotMatch(html, /\/assets\//);
    assert.doesNotMatch(html, /\/api\//);
    assert.match(html, /<meta http-equiv="refresh" content="5">/);
  });
});

// harden-gateway-cell-down-shell follow-up: a cold-start spawn failure
// (registry.ensure threw) is the same "cell down" a page navigation must
// survive. The shared branch must send navigations the HTML shell, not the
// old "Your workspace failed to start" JSON.
describe("gateway cell-down: start-failure branch (registry.ensure threw)", () => {
  function expressRes() {
    const res = fakeRes();
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.json = (obj) => {
      res.headers = { "content-type": "application/json" };
      res.body = JSON.stringify(obj);
      return res;
    };
    return res;
  }

  it("navigation (GET + Accept html) → 503 HTML shell, not JSON", () => {
    const req = fakeReq({ path: "/chat", accept: "text/html", acceptLanguage: "zh-CN" });
    const res = expressRes();
    respondCellStartFailure(req, res, new Error("spawn ENOENT"));
    assert.equal(res.statusCode, 503);
    assert.match(res.headers["content-type"], /text\/html/);
    assert.match(res.body, /正在启动/);
    assert.doesNotMatch(res.body, /workspace failed to start/);
  });

  it("API path → programmatic JSON (not a shell)", () => {
    const req = fakeReq({ path: "/api/config", accept: "application/json" });
    const res = expressRes();
    respondCellStartFailure(req, res, new Error("spawn ENOENT"));
    assert.equal(res.statusCode, 502);
    assert.match(res.headers["content-type"], /application\/json/);
  });

  it("demo capacity stays the friendly 503 JSON on every path", () => {
    const err = Object.assign(new Error("demo full"), { code: "demo_capacity", friendly: "Demo slots full" });
    for (const path of ["/chat", "/api/config"]) {
      const res = expressRes();
      respondCellStartFailure(fakeReq({ path }), res, err);
      assert.equal(res.statusCode, 503, path);
      assert.equal(res.headers["content-type"], "application/json", path);
      assert.deepEqual(JSON.parse(res.body), { error: "Demo slots full", code: "demo_capacity" }, path);
    }
  });
});
