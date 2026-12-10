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
import { canonicalHarnessId, getHarness, parseFlotillaTarget } from "../../lib/harness-catalog.js";

export const DEFAULT_HARNESS = "dsh";

// Layout families the serving-plane materializer implements (generic: each
// lands from the catalog install facet; see compose-acp.js). A catalog
// execute.layout outside this set names a layout the materializer cannot
// serve — the third piece of the hosted gate fails.
const IMPLEMENTED_LAYOUTS = new Set(["dsh", "claude-code", "instructions-file", "cursor"]);

/** True when the materializer has an implementation for one layout family. */
export function layoutIsImplemented(layout) {
  return IMPLEMENTED_LAYOUTS.has(layout);
}

// Hostable = the three pieces agree (acp-harness-execute-rollout 3.3), each
// checked here by name so a missing leg has its own reason:
//   (a) the catalog declares an execute facet with a layout (its completeness
//       invariants are enforced by lib/harness-catalog.test.js),
//   (b) the runner's allowlist (AGENT_RUNNER_ACP_COMMANDS) carries a command,
//   (c) the materializer implements the layout (IMPLEMENTED_LAYOUTS).
// An allowlist entry with no catalog execute facet is a command the deploy
// gate and materializer cannot agree on — hosting it would promise a harness
// the deploy flow refuses. Unknown names are NOT hosted. `execute` is a test
// seam for leg (a)/(c); production callers leave it undefined.
export function hostabilityVerdict(name, { acpCommands = {}, execute } = {}) {
  if (name === DEFAULT_HARNESS) return { hosted: true };
  // flotilla (14.2): the session layer carries its own launch contract (profile
  // → acpx argv from the flotilla manifest), so it needs no ACP allowlist argv.
  const flotillaProfile = typeof name === "string" ? name.match(/^flotilla(?::([a-z0-9-]+))?$/) : null;
  if (flotillaProfile) {
    const rec = getHarness("flotilla");
    if (!rec?.execute?.layout) return { hosted: false, reason: "catalog harness 'flotilla' declares no execute.layout" };
    if (!layoutIsImplemented(rec.execute.layout)) {
      return { hosted: false, reason: `layout '${rec.execute.layout}' for 'flotilla' has no materializer implementation` };
    }
    const profiles = Array.isArray(rec.execute.profiles) ? rec.execute.profiles : [];
    if (flotillaProfile[1] && !profiles.includes(flotillaProfile[1])) {
      return { hosted: false, reason: `flotilla profile '${flotillaProfile[1]}' is not in the catalog's flotilla.profiles` };
    }
    return { hosted: true, flotilla: { profile: flotillaProfile[1] ?? null } };
  }
  const id = canonicalHarnessId(name);
  if (!id) return { hosted: false, reason: `runner name '${name}' is not a catalog harness` };
  const ex = execute === undefined ? getHarness(id)?.execute : execute;
  if (!ex) return { hosted: false, reason: `catalog harness '${id}' declares no execute facet` };
  if (!ex.layout) return { hosted: false, reason: `catalog harness '${id}' declares no execute.layout` };
  if (!layoutIsImplemented(ex.layout)) {
    return { hosted: false, reason: `layout '${ex.layout}' for '${id}' has no materializer implementation` };
  }
  if (!Object.hasOwn(acpCommands, name)) return { hosted: false, reason: `runner allowlist carries no command for '${name}'` };
  return { hosted: true };
}

// The registry: name → factory(spawnSpec) → adapter. `dsh` is always present
// (the built-in harness); every ACP entry rides the runner's allowlist (parsed
// in config.js, where a malformed value refuses the boot).
export function createHarnessRegistry({ acpCommands = {}, acpEnv = {}, log = console, flotillaFactory = null } = {}) {
  const harnesses = new Map();
  harnesses.set(DEFAULT_HARNESS, {
    name: DEFAULT_HARNESS,
    kind: "dsh",
    // The dsh factory is injected by the manager (it owns the clientFactory /
    // private-home wiring); this entry only carries the name and kind.
    factory: null,
  });
  // The session layer (flotilla-multi-device-session-layer 14.2): registered as
  // a KIND so the declaration door exists — `flotilla` / `flotilla:<profile>`
  // descriptors resolve here instead of "unsupported harness". The runtime
  // factory is injected by the manager (like dshFactory) once the acpx runtime
  // is wired; until then create() refuses honestly, it never fabricates.
  harnesses.set("flotilla", { name: "flotilla", kind: "flotilla", factory: flotillaFactory });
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
    // Hostable names only (acp-harness-execute-rollout 3.3): the heartbeat
    // set IS this list (index.js harnessProvider), and the deploy gate compares
    // against it. An allowlisted command whose harness lacks a complete catalog
    // execute facet is NOT reported — the gate then refuses a deployment that
    // declares it, with the existing harness-mismatch error, instead of the
    // runner promising a harness the materializer would serve bare. Unknown
    // names still boot (runner config is trusted; the refusal is on the deploy
    // path), but they never claim hostability.
    names() {
      return [...harnesses.entries()]
        .filter(([name]) => hostabilityVerdict(name, { acpCommands }).hosted)
        .map(([name]) => name);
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
      const direct = harnesses.get(name)?.kind ?? null;
      if (direct) return direct;
      // `flotilla:<profile>` is the declaration spelling of the same layer.
      if (typeof name === "string" && name.startsWith("flotilla:")) return harnesses.get("flotilla")?.kind ?? null;
      return null;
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
      if (entry.kind === "flotilla") {
        // Same injected-factory contract as dsh. Not wired yet = an honest
        // structured refusal (the caller's preflight reports it), not a
        // silent fallback to the plain ACP lane.
        if (!entry.factory) {
          throw Object.assign(
            new Error("the flotilla harness factory was not wired (session layer registered, runtime not opened)"),
            { code: "UNSUPPORTED_HARNESS", harness: name },
          );
        }
        const parsed = parseFlotillaTarget(name);
        const profile = parsed?.profile ?? null;
        return entry.factory({ key, spawnSpec, log: childLog, profile });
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
