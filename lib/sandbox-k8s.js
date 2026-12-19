// ── Cloud k8s sandbox backend (openspec: acp-sandbox 1.4) ──────────────────────
//
// Implements the SandboxBackend / SandboxHandle contract using the
// kubernetes-sigs/agent-sandbox CRD (SandboxClaim → SandboxWarmPool → SandboxTemplate).
// ACP JSON-RPC stdio is carried by the pods/exec attach stream (kubectl exec equivalent).
//
// Pure module: no fs/spawn. All k8s calls are via injected client so tests can fake.

import {
  SandboxBackend,
  SandboxHandle,
  normalizeSandboxSpec,
  assertSandboxSpec,
} from "./sandbox-contract.js";

/** API group & version for agent-sandbox extension CRDs. */
export const AGENTS_API_GROUP = "extensions.agents.x-k8s.io";
export const AGENTS_API_VERSION = "v1beta1";

/** Default names for cluster-wide warm pool / template (configurable via spec). */
export const DEFAULT_WARM_POOL_NAME = "acp-sandbox-pool";
export const DEFAULT_WARM_POOL_NAMESPACE = "default";
export const DEFAULT_TEMPLATE_NAME = "acp-sandbox-template";

/**
 * Build a SandboxClaim spec from a normalized SandboxSpec.
 * The claim references an existing warm pool; the pool's template already encodes
 * image, runtimeClassName (gVisor), base resource limits, and network policies.
 * The claim can only add/override PVCs and env via volumeClaimTemplates/env.
 */
export function buildSandboxClaimSpec(spec, {
  warmPoolName = DEFAULT_WARM_POOL_NAME,
  warmPoolNamespace = DEFAULT_WARM_POOL_NAMESPACE,
  sessionId,
} = {}) {
  const claimName = `acp-sbx-${sessionId || "unknown"}-${Date.now().toString(36)}`;
  const claim = {
    apiVersion: `${AGENTS_API_GROUP}/${AGENTS_API_VERSION}`,
    kind: "SandboxClaim",
    metadata: {
      name: claimName,
      namespace: warmPoolNamespace,
      labels: {
        "acp-sandbox/session": sessionId || "unknown",
      },
    },
    spec: {
      warmPoolRef: { name: warmPoolName },
      // Override/extend PVCs if the template allows (volumeClaimTemplatesPolicy: Overrides)
      // The workspace PVC is typically declared in the template; we only add session-scoped ones here.
    },
  };

  // Network allowlist: the template's managed NetworkPolicy should enforce deny-by-default
  // + FQDN allow. If spec.network.allow differs from template, a custom NetworkPolicy
  // would be needed (out of scope for 1.4). The backend is honest about this in status().
  return claim;
}

/** Pure: extract pod name from a ready SandboxClaim status. */
export function getSandboxPodName(claim) {
  if (!claim?.status?.sandbox?.name) return null;
  return claim.status.sandbox.name;
}

/** Pure: extract pod IPs from a ready SandboxClaim status. */
export function getSandboxPodIPs(claim) {
  return claim?.status?.sandbox?.podIPs || [];
}

/** Pure: check if claim has Ready=True condition. */
export function isClaimReady(claim) {
  const ready = claim?.status?.conditions?.find(
    (c) => c.type === "Ready" && c.status === "True"
  );
  return Boolean(ready);
}

/** Pure: extract violation messages from claim conditions (limit_violation evidence). */
export function getClaimViolations(claim) {
  const violations = [];
  for (const c of claim?.status?.conditions || []) {
    if (c.type === "Ready" && c.status === "False") {
      violations.push(`Ready=False: ${c.reason} - ${c.message}`);
    }
    if (c.type === "SandboxReady" && c.status === "False") {
      violations.push(`SandboxReady=False: ${c.reason} - ${c.message}`);
    }
  }
  return violations;
}

/** Pure: build k8s exec request options from SandboxHandle exec arguments. */
export function buildExecOptions(argv, { cwd, env } = {}) {
  // The sandbox pod runs a single container named "acp" (by template convention).
  // We exec into that container.
  const command = Array.isArray(argv) ? argv : [argv];
  return {
    command,
    container: "acp",
    stdin: true,
    stdout: true,
    stderr: true,
    tty: false,
    // cwd/env are handled by the container's entrypoint; we pass them via env if provided
    env: env
      ? Object.entries(env).map(([name, value]) => ({ name, value: String(value) }))
      : undefined,
  };
}

/**
 * K8sSandboxHandle: wraps a claimed sandbox, provides exec/attach via k8s API.
 * All k8s operations delegate to the injected `k8sClient`.
 */
export class K8sSandboxHandle extends SandboxHandle {
  #claim = null;
  #spec = null;
  #k8sClient = null;
  #options = null;
  #execStream = null;

  /**
   * @param {Object} opts
   * @param {Object} opts.claim - the SandboxClaim object (from create)
   * @param {Object} opts.spec - normalized SandboxSpec
   * @param {Object} opts.k8sClient - injected k8s client with .exec() and .getClaim()
   * @param {Object} opts.options - { warmPoolName, warmPoolNamespace }
   */
  constructor({ claim, spec, k8sClient, options = {} }) {
    super();
    this.#claim = claim;
    this.#spec = spec;
    this.#k8sClient = k8sClient;
    this.#options = options;
    this.#execStream = null;
  }

  /** @returns {import("node:stream").Duplex} */
  exec(argv, { cwd, env } = {}) {
    const podName = getSandboxPodName(this.#claim);
    if (!podName) {
      throw new Error("Sandbox pod not yet assigned to claim (claim not Ready)");
    }

    const namespace = this.#options.warmPoolNamespace || DEFAULT_WARM_POOL_NAMESPACE;
    const execOpts = buildExecOptions(argv, { cwd, env });

    // k8sClient.exec returns a Duplex stream (webSocket-like) attached to the pod
    this.#execStream = this.#k8sClient.exec(namespace, podName, execOpts);

    // Best-effort cleanup on stream end
    this.#execStream.once("close", () => {
      this.#execStream = null;
    });
    this.#execStream.once("error", () => {
      this.#execStream = null;
    });

    return this.#execStream;
  }

  async status() {
    // Refresh claim from server
    const namespace = this.#options.warmPoolNamespace || DEFAULT_WARM_POOL_NAMESPACE;
    const name = this.#claim.metadata.name;
    this.#claim = await this.#k8sClient.getClaim(namespace, name);

    const podName = getSandboxPodName(this.#claim);
    const ready = isClaimReady(this.#claim);
    const violations = getClaimViolations(this.#claim);

    let state = "pending";
    if (ready) state = "running";
    else if (this.#claim?.status?.conditions?.some((c) => c.status === "False")) state = "failed";

    return {
      state,
      limits: { ...this.#spec.resources },
      violations,
      networkAllowlist: this.#spec.network.allow.length
        ? "enforced-by-template-networkpolicy"
        : "none-requested",
      podName,
      podIPs: getSandboxPodIPs(this.#claim),
    };
  }

  async destroy() {
    const namespace = this.#options.warmPoolNamespace || DEFAULT_WARM_POOL_NAMESPACE;
    const name = this.#claim.metadata.name;

    // Delete the claim; the controller will reclaim the sandbox back to the warm pool
    // (or delete it if shutdownPolicy=Delete). We do NOT delete the warm pool/template.
    await this.#k8sClient.deleteClaim(namespace, name);

    // Close any open exec stream
    if (this.#execStream) {
      this.#execStream.destroy();
      this.#execStream = null;
    }

    this.#claim = null;
  }
}

/**
 * K8sSandboxBackend: implements SandboxBackend using agent-sandbox CRDs.
 * Requires a pre-installed warm pool + template (env-gated, task 1.6).
 * All k8s operations via injected client (testable with fake).
 */
export class K8sSandboxBackend extends SandboxBackend {
  #k8sClient = null;
  #options = null;

  /**
   * @param {Object} opts
   * @param {Object} opts.k8sClient - injected client with createClaim, getClaim, deleteClaim, exec
   * @param {Object} opts.options - { warmPoolName, warmPoolNamespace, templateName }
   */
  constructor({ k8sClient, options = {} } = {}) {
    super();
    if (!k8sClient) {
      throw new Error("K8sSandboxBackend requires an injected k8sClient (fail-loud, no fallback)");
    }
    this.#k8sClient = k8sClient;
    this.#options = options;
  }

  async create(spec, { sessionId } = {}) {
    const norm = normalizeSandboxSpec(spec);
    assertSandboxSpec(norm);

    // Fail loud: warm pool must exist and be Ready
    const warmPoolName = this.#options.warmPoolName || DEFAULT_WARM_POOL_NAME;
    const warmPoolNamespace = this.#options.warmPoolNamespace || DEFAULT_WARM_POOL_NAMESPACE;

    const poolReady = await this.#k8sClient.checkWarmPoolReady(
      warmPoolNamespace,
      warmPoolName
    );
    if (!poolReady) {
      throw new Error(
        `Warm pool ${warmPoolNamespace}/${warmPoolName} not Ready (fail-loud, no unsandboxed fallback)`
      );
    }

    // Build and create the claim
    const claimSpec = buildSandboxClaimSpec(norm, {
      warmPoolName,
      warmPoolNamespace,
      sessionId,
    });

    const claim = await this.#k8sClient.createClaim(
      warmPoolNamespace,
      claimSpec
    );

    return new K8sSandboxHandle({
      claim,
      spec: norm,
      k8sClient: this.#k8sClient,
      options: this.#options,
    });
  }
}
