// ── Sandbox contract (openspec: acp-sandbox 1.1) ─────────────────────────────
//
// The unified SandboxSpec + SandboxBackend interface that both the local
// (macOS Seatbelt / sbx) and cloud (k8s agent-sandbox + gVisor) backends
// implement. ACP JSON-RPC stdio is carried by handle.exec()'s duplex stdio,
// so the adapter never forks protocol logic per backend (design D1/D2).
//
// Pure module: no spawn, no fs, no k8s client. Backends live in their own files.

/** Audit event names emitted when a sandbox violation is observed. */
export const AUDIT_EVENTS = Object.freeze({
  /** File read/write outside the declared workspace was denied. */
  sandbox_denied: "sandbox_denied",
  /** Connection to a host outside network.allow was denied. */
  network_denied: "network_denied",
  /** A resources.* limit (memory / pids / cpu / disk) was hit. */
  limit_violation: "limit_violation",
});

/** The two backend kinds the same spec must serve. */
export const BACKEND_KINDS = Object.freeze(["local", "k8s"]);

/** The spec's whole surface. A new key means both backends must handle it. */
export const SANDBOX_SPEC_KEYS = Object.freeze([
  "workspace",
  "image",
  "network",
  "resources",
  "ttlSeconds",
  "env",
]);

// Deny-all by default; a spec that needs egress names the host:port in allow
// (design risk: an under-specified allowlist stalls the harness, so the
// default is the strict one and callers must opt in explicitly).
const DEFAULT_RESOURCES = Object.freeze({ cpu: 1, memoryMb: 2048, pids: 256, diskMb: 2048 });

/**
 * Fill in designed defaults so callers that only know the workspace (e.g.
 * `openAcpSession()` with a cwd) still produce a complete spec. Overrides win;
 * only `undefined` falls back to the default.
 */
export function normalizeSandboxSpec(partial = {}) {
  const ws = partial.workspace ?? {};
  return {
    workspace: { hostPath: ws.hostPath, mountPath: ws.mountPath ?? "/workspace", mode: ws.mode ?? "rw" },
    ...(partial.image !== undefined ? { image: partial.image } : {}),
    network: {
      denyByDefault: partial.network?.denyByDefault ?? true,
      allow: partial.network?.allow ?? [],
    },
    resources: { ...DEFAULT_RESOURCES, ...(partial.resources ?? {}) },
    ttlSeconds: partial.ttlSeconds ?? 3600,
    env: partial.env ?? [],
  };
}

/** Validate a SandboxSpec. Returns [{ error, entry }] (empty = valid). */
export function validateSandboxSpec(spec) {
  const errors = [];
  const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  if (!isObj(spec)) return [{ error: "SandboxSpec must be an object", entry: "spec" }];

  for (const key of Object.keys(spec)) {
    if (!SANDBOX_SPEC_KEYS.includes(key)) {
      errors.push({ error: `SandboxSpec has unknown key '${key}' (only ${SANDBOX_SPEC_KEYS.join(", ")})`, entry: `spec.${key}` });
    }
  }

  if (!isObj(spec.workspace)) {
    errors.push({ error: "workspace is required and must be an object", entry: "spec.workspace" });
  } else {
    if (typeof spec.workspace.hostPath !== "string" || !spec.workspace.hostPath) {
      errors.push({ error: "workspace.hostPath must be a non-empty string", entry: "spec.workspace.hostPath" });
    }
    if (typeof spec.workspace.mountPath !== "string" || !spec.workspace.mountPath) {
      errors.push({ error: "workspace.mountPath must be a non-empty string", entry: "spec.workspace.mountPath" });
    }
    if (spec.workspace.mode !== undefined && spec.workspace.mode !== "rw") {
      errors.push({ error: "workspace.mode must be 'rw' when present", entry: "spec.workspace.mode" });
    }
  }

  if (spec.image !== undefined && (typeof spec.image !== "string" || !spec.image)) {
    errors.push({ error: "image must be a non-empty string when present", entry: "spec.image" });
  }

  if (!isObj(spec.network)) {
    errors.push({ error: "network is required and must be an object", entry: "spec.network" });
  } else {
    if (spec.network.denyByDefault !== true) {
      errors.push({ error: "network.denyByDefault must be true", entry: "spec.network.denyByDefault" });
    }
    if (!Array.isArray(spec.network.allow)) {
      errors.push({ error: "network.allow must be an array", entry: "spec.network.allow" });
    } else {
      spec.network.allow.forEach((entry, i) => {
        if (typeof entry !== "string" || !/^[^:]+:\d+$/.test(entry)) {
          errors.push({ error: `network.allow[${i}] must be a "host:port" string`, entry: `spec.network.allow[${i}]` });
        }
      });
    }
  }

  if (!isObj(spec.resources)) {
    errors.push({ error: "resources is required and must be an object", entry: "spec.resources" });
  } else {
    const positive = (v, name) => {
      if (v !== undefined && (typeof v !== "number" || v <= 0)) {
        errors.push({ error: `resources.${name} must be a positive number`, entry: `spec.resources.${name}` });
      }
    };
    positive(spec.resources.cpu, "cpu");
    positive(spec.resources.memoryMb, "memoryMb");
    positive(spec.resources.diskMb, "diskMb");
    if (spec.resources.pids !== undefined && (!Number.isInteger(spec.resources.pids) || spec.resources.pids <= 0)) {
      errors.push({ error: "resources.pids must be a positive integer", entry: "spec.resources.pids" });
    }
  }

  if (!Number.isInteger(spec.ttlSeconds) || spec.ttlSeconds <= 0) {
    errors.push({ error: "ttlSeconds is required and must be a positive integer", entry: "spec.ttlSeconds" });
  }

  if (spec.env !== undefined) {
    if (!Array.isArray(spec.env)) {
      errors.push({ error: "env must be an array when present", entry: "spec.env" });
    } else {
      spec.env.forEach((name, i) => {
        if (typeof name !== "string" || !name) {
          errors.push({ error: `env[${i}] must be a non-empty string`, entry: `spec.env[${i}]` });
        }
      });
    }
  }

  return errors;
}

/** Throwing form for the backend create() boundary. */
export function assertSandboxSpec(spec) {
  const errors = validateSandboxSpec(spec);
  if (errors.length) {
    const err = new Error(errors[0].error);
    err.errors = errors;
    throw err;
  }
  return spec;
}

/**
 * SandboxHandle: what a backend's create() resolves to. exec() returns the
 * duplex stdio that carries ACP JSON-RPC (stdin/stdout), like a spawned child.
 */
export class SandboxHandle {
  /** @returns {import("node:stream").Duplex} */
  exec(argv, { cwd, env } = {}) {
    throw new Error("SandboxHandle.exec() must be implemented by the backend");
  }

  /** @returns {Promise<{ state: string, limits: object, violations: string[] }>} */
  async status() {
    throw new Error("SandboxHandle.status() must be implemented by the backend");
  }

  async destroy() {
    throw new Error("SandboxHandle.destroy() must be implemented by the backend");
  }
}

/** SandboxBackend: the one method each backend must implement. */
export class SandboxBackend {
  /** @returns {Promise<SandboxHandle>} */
  async create(spec, { sessionId } = {}) {
    throw new Error("SandboxBackend.create() must be implemented by the backend");
  }
}
