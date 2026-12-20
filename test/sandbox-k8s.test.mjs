// Tests for the k8s sandbox backend (openspec: acp-sandbox 1.4).
// Run: node --test test/sandbox-k8s.test.mjs
//
// All k8s calls go through a fake client (no real cluster). The fake records
// every call and can be programmed to be un-ready, so the fail-loud paths are
// observable: a backend that silently fell back to a host spawn would pass
// nothing here (there is no host spawn in this module to fall back to).

import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";

import {
  AGENTS_API_GROUP,
  AGENTS_API_VERSION,
  DEFAULT_WARM_POOL_NAME,
  DEFAULT_WARM_POOL_NAMESPACE,
  buildSandboxClaimSpec,
  buildExecOptions,
  getSandboxPodName,
  getSandboxPodIPs,
  isClaimReady,
  getClaimViolations,
  K8sSandboxBackend,
  K8sSandboxHandle,
} from "../lib/sandbox-k8s.js";
import { normalizeSandboxSpec } from "../lib/sandbox-contract.js";

const validSpec = (overrides = {}) =>
  normalizeSandboxSpec({ workspace: { hostPath: "/tmp/ws" }, ...overrides });

/** A fake claim in the Ready=True state, as the controller would write it. */
function readyClaim(overrides = {}) {
  return {
    apiVersion: `${AGENTS_API_GROUP}/${AGENTS_API_VERSION}`,
    kind: "SandboxClaim",
    metadata: { name: "acp-sbx-test-1", namespace: DEFAULT_WARM_POOL_NAMESPACE },
    spec: { warmPoolRef: { name: DEFAULT_WARM_POOL_NAME } },
    status: {
      conditions: [{ type: "Ready", status: "True", reason: "SandboxReadyAt", message: "sandbox is ready" }],
      sandbox: { name: "acp-sbx-test-1-pod", podIPs: ["10.0.0.5"] },
    },
    ...overrides,
  };
}

/**
 * Fake k8s client. `opts.poolReady` controls checkWarmPoolReady; `opts.claim`
 * is what getClaim returns (defaults to a Ready claim). Every call is recorded.
 */
function makeFakeClient(opts = {}) {
  const calls = [];
  const execStream = new PassThrough();
  let claim = opts.claim || readyClaim();
  return {
    calls,
    execStream,
    async checkWarmPoolReady(namespace, name) {
      calls.push(["checkWarmPoolReady", namespace, name]);
      return opts.poolReady !== false;
    },
    async createClaim(namespace, claimSpec) {
      calls.push(["createClaim", namespace, claimSpec]);
      claim = { ...claimSpec, status: opts.claim?.status ?? readyClaim().status };
      return claim;
    },
    async getClaim(namespace, name) {
      calls.push(["getClaim", namespace, name]);
      return claim;
    },
    async deleteClaim(namespace, name) {
      calls.push(["deleteClaim", namespace, name]);
      claim = null;
    },
    exec(namespace, podName, execOpts) {
      calls.push(["exec", namespace, podName, execOpts]);
      return execStream;
    },
  };
}

// ── Claim shape (pure) ───────────────────────────────────────────────────────

test("claim spec uses the agent-sandbox extensions API group and version", () => {
  const claim = buildSandboxClaimSpec(validSpec(), { sessionId: "abc" });
  assert.equal(claim.apiVersion, `${AGENTS_API_GROUP}/${AGENTS_API_VERSION}`);
  assert.equal(claim.kind, "SandboxClaim");
});

test("claim spec references the warm pool by name in the same namespace", () => {
  const claim = buildSandboxClaimSpec(validSpec(), {
    sessionId: "s1",
    warmPoolName: "my-pool",
    warmPoolNamespace: "fd-prod",
  });
  assert.equal(claim.spec.warmPoolRef.name, "my-pool");
  assert.equal(claim.metadata.namespace, "fd-prod");
});

test("claim name carries the session id and is a valid DNS-1123 name", () => {
  const claim = buildSandboxClaimSpec(validSpec(), { sessionId: "sess-42" });
  assert.match(claim.metadata.name, /^acp-sbx-sess-42-[a-z0-9]+$/);
  // DNS-1123 subdomain: lowercase alnum, '-', '.', must start/end alnum
  assert.match(claim.metadata.name, /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/);
});

test("claim is labeled with its session for audit correlation", () => {
  const claim = buildSandboxClaimSpec(validSpec(), { sessionId: "sess-7" });
  assert.equal(claim.metadata.labels["acp-sandbox/session"], "sess-7");
});

// ── Status helpers (pure) ────────────────────────────────────────────────────

test("a Ready=True condition marks the claim ready", () => {
  assert.equal(isClaimReady(readyClaim()), true);
  assert.equal(isClaimReady({ status: { conditions: [{ type: "Ready", status: "False" }] } }), false);
  assert.equal(isClaimReady({}), false);
});

test("pod name and IPs come from claim.status.sandbox", () => {
  assert.equal(getSandboxPodName(readyClaim()), "acp-sbx-test-1-pod");
  assert.deepEqual(getSandboxPodIPs(readyClaim()), ["10.0.0.5"]);
  assert.equal(getSandboxPodName({}), null);
  assert.deepEqual(getSandboxPodIPs({}), []);
});

test("Ready=False conditions surface as violation evidence", () => {
  const claim = {
    status: {
      conditions: [
        { type: "Ready", status: "False", reason: "InsufficientCapacity", message: "no warm sandbox" },
      ],
    },
  };
  const violations = getClaimViolations(claim);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /InsufficientCapacity/);
  assert.deepEqual(getClaimViolations(readyClaim()), []);
});

// ── Exec options (pure) ──────────────────────────────────────────────────────

test("exec options attach stdio to the acp container (no tty — it carries JSON-RPC)", () => {
  const opts = buildExecOptions(["node", "acp-server.js"], { cwd: "/workspace" });
  assert.deepEqual(opts.command, ["node", "acp-server.js"]);
  assert.equal(opts.container, "acp");
  assert.equal(opts.stdin, true);
  assert.equal(opts.stdout, true);
  assert.equal(opts.stderr, true);
  assert.equal(opts.tty, false, "a tty would corrupt newline-delimited JSON-RPC");
});

test("exec options map env into the k8s EnvVar shape", () => {
  const opts = buildExecOptions(["sh"], { env: { FOO: "bar", N: 3 } });
  assert.deepEqual(opts.env, [{ name: "FOO", value: "bar" }, { name: "N", value: "3" }]);
});

// ── Backend fail-loud (no host fallback) ─────────────────────────────────────

test("create throws when no k8sClient is injected (fail-loud, no fake default)", () => {
  assert.throws(() => new K8sSandboxBackend({}), /requires an injected k8sClient/);
});

test("create throws when the warm pool is not Ready (no unsandboxed fallback)", async () => {
  const client = makeFakeClient({ poolReady: false });
  const backend = new K8sSandboxBackend({ k8sClient: client });
  await assert.rejects(backend.create(validSpec({ workspace: { hostPath: "/w" } }), { sessionId: "s" }), /Warm pool .* not Ready/);
  // No claim must be created when the pool is unready
  assert.equal(client.calls.filter((c) => c[0] === "createClaim").length, 0);
});

test("create rejects an invalid spec before touching the cluster", async () => {
  const client = makeFakeClient();
  const backend = new K8sSandboxBackend({ k8sClient: client });
  await assert.rejects(backend.create({ workspace: {} }), /hostPath/);
  assert.equal(client.calls.filter((c) => c[0] === "checkWarmPoolReady").length, 0);
});

// ── Backend create → handle ──────────────────────────────────────────────────

test("create checks the warm pool, creates a claim, and returns a handle", async () => {
  const client = makeFakeClient();
  const backend = new K8sSandboxBackend({ k8sClient: client, options: { warmPoolName: "pool", warmPoolNamespace: "ns" } });
  const handle = await backend.create(validSpec({ workspace: { hostPath: "/w" } }), { sessionId: "sess-1" });
  assert.ok(handle instanceof K8sSandboxHandle);
  const kinds = client.calls.map((c) => c[0]);
  assert.deepEqual(kinds, ["checkWarmPoolReady", "createClaim"]);
  assert.deepEqual(client.calls[0], ["checkWarmPoolReady", "ns", "pool"]);
});

// ── Handle exec ──────────────────────────────────────────────────────────────

test("exec attaches to the claim's pod via the k8s exec stream", async () => {
  const client = makeFakeClient();
  const backend = new K8sSandboxBackend({ k8sClient: client });
  const handle = await backend.create(validSpec({ workspace: { hostPath: "/w" } }), { sessionId: "s" });
  const stream = handle.exec(["node", "acp.js"]);
  assert.equal(stream, client.execStream, "exec returns the injected k8s stream as-is");
  const execCall = client.calls.find((c) => c[0] === "exec");
  assert.equal(execCall[1], DEFAULT_WARM_POOL_NAMESPACE);
  assert.equal(execCall[2], "acp-sbx-test-1-pod", "exec targets the pod assigned by the claim");
});

test("exec throws when the claim has no pod yet (not silently buffered)", async () => {
  const pending = { ...readyClaim(), status: {} };
  const client = makeFakeClient({ claim: pending });
  const handle = new K8sSandboxHandle({ claim: pending, spec: validSpec(), k8sClient: client });
  assert.throws(() => handle.exec(["sh"]), /pod not yet assigned/);
});

// ── Handle status ────────────────────────────────────────────────────────────

test("status reports running with the spec's resource limits on a Ready claim", async () => {
  const client = makeFakeClient();
  const handle = new K8sSandboxHandle({ claim: readyClaim(), spec: validSpec({ resources: { memoryMb: 512 } }), k8sClient: client });
  const status = await handle.status();
  assert.equal(status.state, "running");
  assert.equal(status.limits.memoryMb, 512);
  assert.equal(status.podName, "acp-sbx-test-1-pod");
  assert.deepEqual(status.violations, []);
});

test("status reports pending while the claim is not yet Ready", async () => {
  const pending = { ...readyClaim(), status: { conditions: [] } };
  const client = makeFakeClient({ claim: pending });
  const handle = new K8sSandboxHandle({ claim: pending, spec: validSpec(), k8sClient: client });
  assert.equal((await handle.status()).state, "pending");
});

test("status reports failed and carries violations when the claim's condition is False", async () => {
  const failed = {
    ...readyClaim(),
    status: { conditions: [{ type: "Ready", status: "False", reason: "FailedScheduling", message: "no node" }] },
  };
  const client = makeFakeClient({ claim: failed });
  const handle = new K8sSandboxHandle({ claim: failed, spec: validSpec(), k8sClient: client });
  const status = await handle.status();
  assert.equal(status.state, "failed");
  assert.match(status.violations[0], /FailedScheduling/);
});

test("status is honest about a requested network allowlist (enforced by the template's NetworkPolicy)", async () => {
  const client = makeFakeClient();
  const spec = validSpec({ network: { allow: ["api.anthropic.com:443"] } });
  const handle = new K8sSandboxHandle({ claim: readyClaim(), spec, k8sClient: client });
  assert.equal((await handle.status()).networkAllowlist, "enforced-by-template-networkpolicy");
  const plain = new K8sSandboxHandle({ claim: readyClaim(), spec: validSpec(), k8sClient: client });
  assert.equal((await plain.status()).networkAllowlist, "none-requested");
});

// ── Handle destroy ───────────────────────────────────────────────────────────

test("destroy deletes the claim and closes the exec stream", async () => {
  const client = makeFakeClient();
  const backend = new K8sSandboxBackend({ k8sClient: client });
  const handle = await backend.create(validSpec({ workspace: { hostPath: "/w" } }), { sessionId: "s" });
  const stream = handle.exec(["sh"]);
  let destroyed = false;
  stream.once("close", () => { destroyed = true; });
  await handle.destroy();
  const del = client.calls.find((c) => c[0] === "deleteClaim");
  assert.ok(del, "claim was deleted");
  // del = ["deleteClaim", namespace, claimName]
  assert.equal(del[1], DEFAULT_WARM_POOL_NAMESPACE);
  assert.match(del[2], /^acp-sbx-s-[a-z0-9]+$/, "claim name matches generated pattern");
  await new Promise((r) => setImmediate(r));
  assert.ok(destroyed, "open exec stream was destroyed");
});

test("a second sandbox can be created after destroy (lifecycle: no residue)", async () => {
  const client = makeFakeClient();
  const backend = new K8sSandboxBackend({ k8sClient: client });
  const first = await backend.create(validSpec({ workspace: { hostPath: "/w" } }), { sessionId: "a" });
  await first.destroy();
  const second = await backend.create(validSpec({ workspace: { hostPath: "/w" } }), { sessionId: "b" });
  assert.ok(second instanceof K8sSandboxHandle);
  assert.equal(client.calls.filter((c) => c[0] === "createClaim").length, 2);
  assert.equal(client.calls.filter((c) => c[0] === "deleteClaim").length, 1);
});
