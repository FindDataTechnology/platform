// ── Harness registry (add-harness-adapter D5) ────────────────────────────────
//
// The one place harness NAMES become adapter instances. The manager asks for a
// name (the descriptor's `harness`, else the runner default) and gets either an
// adapter factory or a structured "unsupported harness" — the deploy gate
// normally refuses earlier, but the runner never assumes it did.
//
// Commands are runner-side configuration, NEVER descriptor data: a descriptor
// arrives from the registry (untrusted), so it may only name a harness this
// runner has already allowlisted. AGENT_RUNNER_ACP_COMMANDS maps harness name →
// [command, ...args] (JSON), e.g. {"acp-claude-code": ["claude-code-acp"]}.

import { AcpHarnessAdapter } from "./acp.js";
import { ownAcpConfigDir } from "./acp-config-dir.js";
import { canonicalHarnessId } from "../../lib/harness-catalog.js";

export const DEFAULT_HARNESS = "dsh";

// The registry: name → factory(spawnSpec) → adapter. `dsh` is always present
// (the built-in harness); every ACP entry rides the runner's allowlist (parsed
// in config.js, where a malformed value refuses the boot).
export function createHarnessRegistry({ acpCommands = {}, acpEnv = {}, log = console } = {}) {
  const harnesses = new Map();
  harnesses.set(DEFAULT_HARNESS, {
    name: DEFAULT_HARNESS,
    kind: "dsh",
    // The dsh factory is injected by the manager (it owns the clientFactory /
    // private-home wiring); this entry only carries the name and kind.
    factory: null,
  });
  for (const [name, argv] of Object.entries(acpCommands)) {
    if (name === DEFAULT_HARNESS) {
      throw new Error(`AGENT_RUNNER_ACP_COMMANDS must not redefine the built-in harness '${DEFAULT_HARNESS}'`);
    }
    harnesses.set(name, {
      name,
      kind: "acp",
      command: argv[0],
      args: argv.slice(1),
    });
  }
  return {
    names() {
      return [...harnesses.keys()];
    },
    // The canonical catalog id behind a runner-side name (openspec:
    // unify-harness-capability-domain). Unknown names stay hostable — the
    // allowlist is runner configuration — but callers can tell whether the
    // deploy gate and the materializer will agree on the same harness.
    canonicalName(name) {
      return canonicalHarnessId(name);
    },
    // Resolve a descriptor harness name (catalog id, alias, or runner-side
    // name) to the name this runner hosts. The deploy gate compares both
    // spaces through the catalog, so a descriptor carrying the catalog id
    // (claude-code) must still bind to the runner's allowlisted name
    // (acp-claude-code). Unknown / unhosted names pass through unchanged so
    // the caller's preflight still refuses them.
    resolveName(name) {
      const key = String(name ?? "");
      if (harnesses.has(key)) return key;
      const canonical = canonicalHarnessId(key);
      if (!canonical) return key;
      for (const n of harnesses.keys()) {
        if (n !== DEFAULT_HARNESS && canonicalHarnessId(n) === canonical) return n;
      }
      return key;
    },
    kindOf(name) {
      return harnesses.get(name)?.kind ?? null;
    },
    // Build the adapter for one spawn. `dshFactory` is the manager's
    // constructor closure (it needs clientFactory + private home); an ACP
    // entry builds its own adapter from the allowlisted command. An unknown
    // name throws the structured unsupported-harness error the spec names.
    // The destructuring list IS the forwarding contract — a host callback
    // added at the manager's spawn sites must appear here too, or the
    // registry silently drops it (live 2026-10-25: onMatter wired at both
    // spawn sites but never forwarded, every facade call declined
    // "not configured" with the executor never reached).
    create(name, { key, spawnSpec, log: childLog = log, onNotify, onMatter, onConnectorCall, onExit, podMembers, budgetCancelGraceMs, turnTimeoutMs, budgetLabel, dshFactory, permissionPolicy = null, policyContext = null }) {
      const entry = harnesses.get(name);
      if (!entry) {
        throw Object.assign(
          new Error(`this runner cannot host harness '${name}' (available: ${[...harnesses.keys()].join(", ")})`),
          { code: "UNSUPPORTED_HARNESS", harness: name },
        );
      }
      if (entry.kind === "dsh") {
        if (!dshFactory) throw new Error("the dsh harness factory was not wired (internal wiring error)");
        return dshFactory({ key, spawnSpec, log: childLog, onNotify, onMatter, onConnectorCall, onExit, podMembers, budgetCancelGraceMs, turnTimeoutMs, budgetLabel });
      }
      // ACP: the spawn spec carries the allowlisted command; the descriptor's
      // cwd/provider/model ride along. Credentials reach the process through
      // the child env (claude-code-acp reads ANTHROPIC_API_KEY via the Claude
      // Agent SDK) — the runner's acpEnv configuration injects them on top of
      // the scrubbed child env. acpCredentialEnv wins over acpEnv BY DESIGN
      // (add-harness-materializer D4): the standing credential is the default,
      // the deployment's own billing key is the override — the same
      // deployer-attribution semantics the dsh path's applyBillingKey carries.
      // acpMcpServers (compose-acp.js shape) rides to session/new untouched.
      const childEnv = { ...spawnSpec.env, ...acpEnv, ...(spawnSpec.acpCredentialEnv ?? {}) };
      // harden-acp-credential-channel + own-acp-harness-config: the credentials
      // above ARE the channel, so a config file that also carries them is a
      // persistent plaintext copy on the runner's volume (measured 2026-11-12: a
      // hand-drifted 0644 settings.json holding the live token); and the model
      // this harness actually routes on is the one declared in that same file
      // (measured 2026-11-13: absent on agent-runner-c ⇒ every ACP turn died on
      // `503 No available accounts`). One call owns both halves of the file.
      // Guarded twice on purpose — the function degrades on its own, and this
      // catch keeps even its own bugs from taking the spawn down.
      try {
        ownAcpConfigDir(childEnv, { log: childLog });
      } catch (e) {
        childLog.warn?.(`[acp] config-dir ownership threw (${e.message}); spawn continues`);
      }
      return new AcpHarnessAdapter({
        key,
        spawnSpec: {
          command: entry.command,
          args: [...entry.args],
          cwd: spawnSpec.cwd,
          env: childEnv,
          provider: spawnSpec.provider,
          model: spawnSpec.model,
          ...(Array.isArray(spawnSpec.acpMcpServers) ? { acpMcpServers: spawnSpec.acpMcpServers } : {}),
        },
        log: childLog,
        onExit,
        permissionPolicy,
        policyContext,
      });
    },
  };
}
