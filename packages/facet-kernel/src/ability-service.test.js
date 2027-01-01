import test from "node:test";
import assert from "node:assert/strict";
import {
  ABILITY_SERVICE_SCHEMA,
  abilityExportDecision,
  abilityServiceDegrade,
  abilityServiceRequiresIdentity,
  abilityServiceToolNames,
  serviceAsAbilityEndpoint,
  validateAbilityService,
} from "./ability-service.js";

const base = (over = {}) => ({
  schema: ABILITY_SERVICE_SCHEMA,
  resourceProfile: "device",
  endpoint: { name: "device-farm", transport: "http", authRef: "svc.device-farm" },
  auth: "device-identity",
  tools: [{ name: "tap", quota: { rpm: 60 } }, { name: "screenshot" }],
  residency: { mode: "on-demand", warm: "warm", idleReleaseSec: 120 },
  dataBoundary: { residency: "tenant", exportMode: "results-only" },
  metering: ["call", "duration"],
  degrade: { mode: "degraded", degradedTools: ["screenshot"] },
  ...over,
});

test("validateAbilityService accepts a well-formed device service face", () => {
  assert.deepEqual(validateAbilityService(base()), { ok: true, errors: [] });
});

test("validateAbilityService rejects an inline credential and demands authRef", () => {
  const r = validateAbilityService(base({ endpoint: { name: "device-farm", transport: "http", token: "sk-live" } }));
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].code, "ABILITY_SERVICE_SECRET_INLINE");
});

test("validateAbilityService refuses to expose a raw shell on a device face", () => {
  const r = validateAbilityService(base({ tools: [{ name: "tap" }, { name: "shell" }] }));
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].code, "ABILITY_SERVICE_UNSAFE_TOOL");
  assert.equal(r.errors[0].entry, "shell");
});

test("validateAbilityService allows the same tool name on a batch face", () => {
  const r = validateAbilityService(base({ resourceProfile: "batch", tools: [{ name: "shell" }], residency: { mode: "scheduled" } }));
  assert.equal(r.ok, true);
});

test("heavy faces may not run anonymously", () => {
  const r = validateAbilityService(base({ auth: "none" }));
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].code, "HEAVY_REQUIRES_IDENTITY");
});

test("a data face may not export raw rows, only results", () => {
  const bad = validateAbilityService(base({ resourceProfile: "data", dataBoundary: { residency: "server", exportMode: "raw" } }));
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.code === "ABILITY_SERVICE_DATA_BOUNDARY"));

  const good = validateAbilityService(base({ resourceProfile: "data", dataBoundary: { residency: "server", exportMode: "none" } }));
  assert.equal(good.ok, true);
});

test("degraded mode without a tool list is refused: no silent half-alive service", () => {
  const r = validateAbilityService(base({ degrade: { mode: "degraded" } }));
  assert.equal(r.errors[0].code, "ABILITY_SERVICE_DEGRADE");
});

test("validateAbilityService requires residency, dataBoundary, tools and an endpoint", () => {
  const r = validateAbilityService(base({ tools: [], residency: undefined, dataBoundary: undefined, endpoint: undefined }));
  const codes = r.errors.map((e) => e.code);
  assert.ok(codes.includes("ABILITY_SERVICE_TOOLS"));
  assert.ok(codes.includes("ABILITY_SERVICE_RESIDENCY"));
  assert.ok(codes.includes("ABILITY_SERVICE_DATA_BOUNDARY"));
  assert.ok(codes.includes("ABILITY_SERVICE_ENDPOINT"));
});

test("unknown metering items and resource profiles are refused", () => {
  assert.equal(validateAbilityService(base({ metering: ["calls", "duration"] })).errors[0].code, "ABILITY_SERVICE_METERING");
  assert.equal(validateAbilityService(base({ resourceProfile: "gpu" })).errors[0].code, "ABILITY_SERVICE_RESOURCE_PROFILE");
});

test("export decision: none forbids everything, results-only keeps raw rows out", () => {
  assert.equal(abilityExportDecision(base({ dataBoundary: { exportMode: "none" } }), { kind: "results" }).code, "ABILITY_EXPORT_FORBIDDEN");
  assert.equal(abilityExportDecision(base(), { kind: "raw-rows" }).code, "ABILITY_EXPORT_FORBIDDEN");
  assert.equal(abilityExportDecision(base(), { kind: "results" }).ok, true);
});

test("degrade defaults to fail-closed rather than guessing a degraded surface", () => {
  assert.deepEqual(abilityServiceDegrade({}), { mode: "fail-closed", degradedTools: [] });
  assert.deepEqual(abilityServiceDegrade(base()), { mode: "degraded", degradedTools: ["screenshot"] });
});

test("identity is required for any service face", () => {
  assert.deepEqual(abilityServiceRequiresIdentity(base()), { required: true, reason: "declared" });
  assert.deepEqual(abilityServiceRequiresIdentity({ auth: "none" }), { required: true, reason: "heavy-service-face" });
  assert.deepEqual(abilityServiceRequiresIdentity(undefined), { required: false, reason: "no-service-face" });
});

test("service projects onto an ability-endpoints row without leaking the credential", () => {
  assert.deepEqual(abilityServiceToolNames(base()), ["tap", "screenshot"]);
  assert.deepEqual(serviceAsAbilityEndpoint(base()), {
    name: "device-farm",
    transport: "http",
    authRef: "svc.device-farm",
    tools: ["tap", "screenshot"],
  });
});
