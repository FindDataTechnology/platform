import test from "node:test";
import assert from "node:assert/strict";
import {
  CLOUD_DEFAULT_ENDPOINT,
  CLOUD_PROVIDER_ID,
  buildCloudRemoteProvider,
  clearCloudProbeCache,
  cloudProviderConfig,
  probeCloudHealth,
  registerCloudProviderRoutes,
} from "./cloud-provider.js";

test("cloudProviderConfig: default endpoint, explicit env override, and disable switches", () => {
  assert.deepEqual(cloudProviderConfig({}), {
    enabled: true,
    disabled: false,
    endpoint: CLOUD_DEFAULT_ENDPOINT,
  });
  assert.equal(cloudProviderConfig({ FACET_CLOUD_URL: "https://cloud.example///" }).endpoint, "https://cloud.example");
  assert.equal(cloudProviderConfig({ FACET_CLOUD_PROVIDER: "off" }).enabled, false);
  assert.equal(cloudProviderConfig({ FACET_CLOUD_DISABLED: "1" }).enabled, false);
  // 显式关闭为 0 不应误判为禁用
  assert.equal(cloudProviderConfig({ FACET_CLOUD_DISABLED: "0" }).enabled, true);
});

test("buildCloudRemoteProvider distinguishes configured / connected / unreachable / disabled", () => {
  const configured = buildCloudRemoteProvider({ env: {} });
  assert.equal(configured.id, CLOUD_PROVIDER_ID);
  assert.equal(configured.kind, "remote");
  assert.equal(configured.status, "configured");
  assert.equal(configured.checkedAt, null);
  assert.equal(configured.views.length, 5);
  assert.ok(configured.views.every((v) => v.readOnly === true));

  const connected = buildCloudRemoteProvider({
    env: {},
    probeResult: { ok: true, statusCode: 200, checkedAt: "2026-12-25T08:00:00.000Z", latencyMs: 28 },
  });
  assert.equal(connected.status, "connected");
  assert.equal(connected.latencyMs, 28);
  assert.equal(connected.error, null);

  const unreachable = buildCloudRemoteProvider({
    env: {},
    probeResult: { ok: false, error: "timeout", checkedAt: "2026-12-25T08:00:01.000Z", latencyMs: 1200 },
  });
  assert.equal(unreachable.status, "unreachable");
  assert.equal(unreachable.error, "timeout");
  // 不可达仍保留声明（页面入口不丢），由状态明示而非假装断开
  assert.equal(unreachable.views.length, 5);

  const disabled = buildCloudRemoteProvider({ env: { FACET_CLOUD_DISABLED: "true" } });
  assert.equal(disabled.status, "disabled");
  assert.deepEqual(disabled.views, []);
});

test("probeCloudHealth hits /api/health, caches the result, and maps failures honestly", async () => {
  clearCloudProbeCache();
  let clock = 1000;
  let calls = 0;
  let mode = "ok";
  const fetchImpl = async (url, opts) => {
    calls += 1;
    assert.equal(url, "https://cloud.example/api/health");
    assert.equal(opts.method, "GET");
    if (mode === "http500") return { ok: false, status: 500 };
    if (mode === "throw") {
      const err = new Error("boom");
      err.name = "AbortError";
      throw err;
    }
    return { ok: true, status: 200 };
  };
  const nowMs = () => clock;

  const first = await probeCloudHealth("https://cloud.example/", { fetchImpl, nowMs, cacheTtlMs: 1000 });
  assert.equal(first.ok, true);
  assert.equal(first.statusCode, 200);
  assert.equal(first.latencyMs, 0);
  assert.equal(first.checkedAt, "1970-01-01T00:00:01.000Z");

  clock = 1500;
  const cached = await probeCloudHealth("https://cloud.example", { fetchImpl, nowMs, cacheTtlMs: 1000 });
  assert.equal(cached, first);
  assert.equal(calls, 1, "fresh cache hit must not re-probe");

  clock = 2500;
  mode = "http500";
  const failed = await probeCloudHealth("https://cloud.example", { fetchImpl, nowMs, cacheTtlMs: 1000 });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, "http_500");
  assert.equal(calls, 2);

  clock = 4000;
  mode = "throw";
  const aborted = await probeCloudHealth("https://cloud.example", { fetchImpl, nowMs, cacheTtlMs: 1000 });
  assert.equal(aborted.ok, false);
  assert.equal(aborted.error, "timeout");
  assert.equal(calls, 3);
});

test("/api/cloud-provider exposes provider declarations and skips probing when disabled", async () => {
  const makeApp = () => {
    const routes = new Map();
    return {
      routes,
      get(path, handler) {
        routes.set(path, handler);
      },
    };
  };
  const call = async (app) => {
    const handler = app.routes.get("/api/cloud-provider");
    assert.ok(handler);
    const headers = new Map();
    let body = null;
    const res = {
      setHeader(k, v) {
        headers.set(k, v);
      },
      json(payload) {
        body = payload;
      },
    };
    await handler({}, res);
    return { body, headers };
  };

  const enabledApp = makeApp();
  let probed = 0;
  registerCloudProviderRoutes(enabledApp, {
    env: { FACET_CLOUD_URL: "https://cloud.example" },
    probeFn: async (endpoint) => {
      probed += 1;
      assert.equal(endpoint, "https://cloud.example");
      return { ok: false, error: "timeout", checkedAt: "2026-12-25T08:00:00.000Z", latencyMs: 1200 };
    },
  });
  const enabled = await call(enabledApp);
  assert.equal(probed, 1);
  assert.equal(enabled.headers.get("Cache-Control"), "no-store");
  assert.equal(enabled.body.ok, true);
  assert.equal(enabled.body.provider.kind, "remote");
  assert.equal(enabled.body.provider.status, "unreachable");
  assert.equal(enabled.body.provider.views.length, 5);

  const disabledApp = makeApp();
  let disabledProbes = 0;
  registerCloudProviderRoutes(disabledApp, {
    env: { FACET_CLOUD_PROVIDER: "off" },
    probeFn: async () => {
      disabledProbes += 1;
      return { ok: true };
    },
  });
  const disabled = await call(disabledApp);
  assert.equal(disabledProbes, 0, "disabled provider must not probe");
  assert.equal(disabled.body.provider.status, "disabled");
  assert.deepEqual(disabled.body.provider.views, []);
});