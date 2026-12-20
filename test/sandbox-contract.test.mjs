// Tests for the sandbox contract (openspec: acp-sandbox 1.1).
// Run: node --test test/sandbox-contract.test.mjs

import test from "node:test";
import assert from "node:assert/strict";

import {
  AUDIT_EVENTS,
  BACKEND_KINDS,
  SANDBOX_SPEC_KEYS,
  normalizeSandboxSpec,
  validateSandboxSpec,
  assertSandboxSpec,
  SandboxHandle,
  SandboxBackend,
} from "../lib/sandbox-contract.js";

/** A valid spec: normalization fills everything except hostPath. */
const validSpec = (overrides = {}) =>
  normalizeSandboxSpec({ workspace: { hostPath: "/tmp/ws" }, ...overrides });

// ── Fixed vocabulary ─────────────────────────────────────────────────────────

test("audit events use exactly the three required names", () => {
  assert.deepEqual(Object.keys(AUDIT_EVENTS).sort(), ["limit_violation", "network_denied", "sandbox_denied"]);
  for (const v of Object.values(AUDIT_EVENTS)) assert.equal(typeof v, "string");
});

test("backend kinds name local and k8s", () => {
  assert.deepEqual([...BACKEND_KINDS].sort(), ["k8s", "local"]);
});

test("spec keys are exactly the designed six", () => {
  assert.deepEqual([...SANDBOX_SPEC_KEYS].sort(), ["env", "image", "network", "resources", "ttlSeconds", "workspace"]);
});

// ── normalizeSandboxSpec fills designed defaults ────────────────────────────

test("normalize fills a complete spec from just a workspace", () => {
  const spec = normalizeSandboxSpec({ workspace: { hostPath: "/tmp/ws" } });
  assert.deepEqual(spec.workspace, { hostPath: "/tmp/ws", mountPath: "/workspace", mode: "rw" });
  assert.equal(spec.network.denyByDefault, true, "network is deny-by-default, not allow-by-default");
  assert.deepEqual(spec.network.allow, []);
  assert.equal(spec.ttlSeconds, 3600);
  assert.deepEqual(spec.env, []);
  for (const k of ["cpu", "memoryMb", "pids", "diskMb"]) {
    assert.ok(Number.isInteger(spec.resources[k]) && spec.resources[k] > 0, `resource ${k} defaulted`);
  }
});

test("normalize keeps caller overrides and omits an unset image", () => {
  const spec = normalizeSandboxSpec({
    workspace: { hostPath: "/w", mountPath: "/mnt", mode: "rw" },
    network: { allow: ["api.anthropic.com:443"] },
    resources: { memoryMb: 512 },
    ttlSeconds: 60,
    env: ["HOME"],
  });
  assert.equal(spec.workspace.mountPath, "/mnt");
  assert.deepEqual(spec.network.allow, ["api.anthropic.com:443"]);
  assert.equal(spec.resources.memoryMb, 512);
  assert.equal(spec.resources.cpu, 1, "unset resource keys keep their default");
  assert.equal(spec.ttlSeconds, 60);
  assert.deepEqual(spec.env, ["HOME"]);
  assert.ok(!("image" in spec), "image is omitted when the caller did not set it");
});

test("a normalized spec is valid", () => {
  assert.deepEqual(validateSandboxSpec(validSpec()), []);
  assert.deepEqual(validateSandboxSpec(validSpec({ image: "registry.example.com/sbx:1" })), []);
});

// ── validateSandboxSpec rejects each bad shape ──────────────────────────────
//
// Bad-shape tests spread over a normalized spec rather than re-normalizing:
// normalize fills defaults and drops unknown keys, so anything it produces is
// valid. These exercise the validator's own rejections.

const broken = (overrides = {}) => ({ ...validSpec(), ...overrides });
const entries = (spec) => validateSandboxSpec(spec).map((e) => e.entry);

test("non-object specs are rejected", () => {
  for (const bad of [null, undefined, "spec", 42, []]) {
    assert.ok(validateSandboxSpec(bad).length > 0, `${JSON.stringify(bad)} is rejected`);
  }
});

test("unknown keys are rejected", () => {
  assert.ok(entries(broken({ unknownKey: "x" })).includes("spec.unknownKey"));
});

test("workspace is required and its strings must be non-empty", () => {
  assert.ok(entries(broken({ workspace: undefined })).includes("spec.workspace"));
  assert.ok(entries(broken({ workspace: { hostPath: "" } })).includes("spec.workspace.hostPath"));
  assert.ok(entries(broken({ workspace: { hostPath: "/w", mountPath: "" } })).includes("spec.workspace.mountPath"));
});

test("workspace.mode must be 'rw' when present", () => {
  assert.ok(entries(broken({ workspace: { hostPath: "/w", mode: "ro" } })).includes("spec.workspace.mode"));
});

test("network.denyByDefault must be true", () => {
  const spec = broken({ network: { denyByDefault: false, allow: [] } });
  assert.ok(entries(spec).includes("spec.network.denyByDefault"), "denyByDefault=false is rejected");
});

test("network.allow entries must be host:port", () => {
  assert.ok(entries(broken({ network: { denyByDefault: true, allow: ["api.anthropic.com"] } })).includes("spec.network.allow[0]"));
  assert.ok(entries(broken({ network: { denyByDefault: true, allow: [""] } })).includes("spec.network.allow[0]"));
  assert.deepEqual(validateSandboxSpec(validSpec({ network: { allow: ["127.0.0.1:8080"] } })), []);
});

test("resources values must be positive; pids must be an integer", () => {
  assert.ok(entries(broken({ resources: { memoryMb: -1 } })).includes("spec.resources.memoryMb"));
  assert.ok(entries(broken({ resources: { cpu: 0 } })).includes("spec.resources.cpu"));
  assert.ok(entries(broken({ resources: { diskMb: -5 } })).includes("spec.resources.diskMb"));
  assert.ok(entries(broken({ resources: { pids: 1.5 } })).includes("spec.resources.pids"));
});

test("ttlSeconds is required and must be a positive integer", () => {
  for (const bad of [undefined, -1, 1.5, 0]) {
    assert.ok(entries(broken({ ttlSeconds: bad })).includes("spec.ttlSeconds"), `ttlSeconds=${bad} is rejected`);
  }
});

test("image must be non-empty when present", () => {
  assert.ok(entries(broken({ image: "" })).includes("spec.image"));
});

test("env must be an array of non-empty strings when present", () => {
  assert.ok(entries(broken({ env: ["HOME", ""] })).includes("spec.env[1]"));
  assert.ok(entries(broken({ env: "HOME" })).includes("spec.env"));
});

// ── assertSandboxSpec throws at the boundary ────────────────────────────────

test("assertSandboxSpec returns a valid spec unchanged", () => {
  const spec = validSpec();
  assert.equal(assertSandboxSpec(spec), spec);
});

test("assertSandboxSpec throws with every error attached", () => {
  // Spread after normalize so the holes survive: normalize itself fills defaults
  // and drops unknown keys, so a spec it produced is never invalid.
  const bad = { ...validSpec(), ttlSeconds: undefined, unknownKey: 1 };
  assert.throws(
    () => assertSandboxSpec(bad),
    (err) => err instanceof Error && Array.isArray(err.errors) && err.errors.length >= 2,
  );
});

// ── Interface shape ─────────────────────────────────────────────────────────

test("SandboxHandle stubs point the backend author at the method", () => {
  const handle = new SandboxHandle();
  assert.throws(() => handle.exec(["echo"], {}), /must be implemented/);
});

test("SandboxHandle.status and destroy reject when not implemented", async () => {
  const handle = new SandboxHandle();
  await assert.rejects(() => handle.status(), /must be implemented/);
  await assert.rejects(() => handle.destroy(), /must be implemented/);
});

test("SandboxBackend.create rejects when not implemented", async () => {
  const backend = new SandboxBackend();
  await assert.rejects(() => backend.create(validSpec(), { sessionId: "s1" }), /must be implemented/);
});

// ── One spec, two backends ──────────────────────────────────────────────────

test("the same spec validates regardless of backend kind", () => {
  // The contract's whole point: the validator must not know the backend.
  const spec = validSpec({ image: "registry.example.com/sbx:1" });
  for (const kind of BACKEND_KINDS) {
    assert.deepEqual(validateSandboxSpec(spec), [], `spec must be valid for backend=${kind}`);
  }
});
