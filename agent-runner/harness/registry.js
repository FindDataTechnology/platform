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
import { FLOTILLA_HARNESS, FLOTILLA_PREFIX, canonicalHarnessId, getHarness, parseFlotillaTarget } from "../../lib/harness-catalog.js";
import { harnessInitGateLimit, harnessProfileKey } from "../../lib/harness-failure-profiles.js";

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
      // `flotilla[:profile]` is NEVER resolved through the catalog alias table.
      // The catalog registers `flotilla:<id>` aliases in a second pass
      // (lib/harness-catalog.js BY_NAME), so `canonicalHarnessId("flotilla:claude-code")`
      // is `claude-code`; on a runner whose allowlist carries `acp-claude-code`
      // (production's only entry) the loop below would return `acp-claude-code`
      // and the turn would run on the legacy ACP lane — no flotilla session
      // record, no lease binding, no `detail.flotilla` evidence (review r4
      // must-fix #1). Short-circuit on the prefix, whitelisted or not: an
      // unknown profile must reach preflight as unhosted, not as another lane.
      if (key === FLOTILLA_HARNESS || key.startsWith(FLOTILLA_PREFIX)) return key;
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
    /**
     * Can this runner host the NAME a descriptor carries? `names()` only lists
     * the registry's own spellings, so a profile-qualified declaration
     * (`flotilla:doubao`) is never literally in it even though the layer hosts
     * it. The deploy/preflight door must ask THIS, not `names().includes()`
     * (task 14.3: descriptor → profile resolution must not read as unknown).
     */
    hosts(name) {
      // One question, one implementation: `hostabilityVerdict` already knows
      // dsh (built-in), `flotilla[:profile]` (catalog profile whitelist, no
      // ACP argv) and catalog ids (allowlist + layout). Splitting by
      // `harnesses.has()` first is how `flotilla:<profile>` used to fall
      // through to a false negative.
      return hostabilityVerdict(String(name ?? ""), { acpCommands }).hosted;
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
      // A profile-qualified flotilla name resolves to the layer's own entry; the
      // registry key is `flotilla`, the declaration is `flotilla:<profile>` and
      // `parseFlotillaTarget` below keeps the suffix. Without this fallback the
      // name is "unknown" even though `hosts()`/`hostabilityVerdict` said yes.
      const entry = harnesses.get(name) ?? (parseFlotillaTarget(name) ? harnesses.get("flotilla") : undefined);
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
      // ACP initialize 闸（lib/acp-init-gate.js）：同一个 harness 同时只放 limit 个
      // 拉起子进程 + initialize（doubao CLI 的共享 js-service 被并发 initialize 时
      // 会起不来 → exit code 3）。传入的 acpInitGate 优先（facet chat 的
      // openAcpSession 按画像放的）；没带就按 harness 名查画像，查不到＝不加闸。
      const gateSpec = spawnSpec.acpInitGate && Number(spawnSpec.acpInitGate.limit) > 0 ? spawnSpec.acpInitGate : null;
      const gateLimit = gateSpec ? Math.floor(Number(gateSpec.limit)) : harnessInitGateLimit(name);
      const acpInitGate = gateSpec
        ? { key: gateSpec.key || harnessProfileKey(name), limit: gateLimit }
        : gateLimit ? { key: harnessProfileKey(name), limit: gateLimit } : null;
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
          // close-acp-memory-loop D3 的生产漏点（2026-12-31 线上实证）：manager 建好召回
          // 前言并打了 `memory preface mcp-recent entries=8 chars=1055` 后，这一层用白名单
          // 重建 spawnSpec 时把 memoryPrefacePrefix 丢了 —— 适配器永远收不到，首轮 prompt
          // 里没有记忆，日志却「看起来配着」。适配器消费的宿主字段必须逐个透传。
          ...(typeof spawnSpec.memoryPrefacePrefix === "string" && spawnSpec.memoryPrefacePrefix
            ? { memoryPrefacePrefix: spawnSpec.memoryPrefacePrefix }
            : {}),
          ...(acpInitGate ? { acpInitGate } : {}),
        },
        log: childLog,
        onExit,
        permissionPolicy,
        policyContext,
      });
    },
  };
}

/**
 * The manager's harness preflight as ONE pure function (task 14.3): a
 * descriptor carries a NAME; the runner resolves it to the spelling it hosts
 * and reports which lane would serve it.
 *
 * `flotilla:<profile>` deliberately keeps its profile suffix through
 * resolution — `create()` parses it — because dropping the suffix here is how
 * a doubao deployment would silently start the default profile. Hostability is
 * asked through `hosts()`, the method that understands profile-qualified
 * names; `names().includes()` would call `flotilla:doubao` unknown even though
 * the layer hosts it.
 */
export function harnessRoute(registry, requestedHarness) {
  const requested = requestedHarness ?? DEFAULT_HARNESS;
  // Defense at the consumer, not only at resolveName: a `flotilla` declaration
  // must reach the flotilla lane BY NAME. Resolving it through the catalog
  // alias table is how `flotilla:claude-code` became `acp-claude-code` on the
  // production allowlist and ran the old acp.js lane silently (review r4
  // must-fix #1). The profile suffix is preserved for `create()`.
  const flotillaDeclaration = requested === FLOTILLA_HARNESS || String(requested).startsWith(FLOTILLA_PREFIX);
  const harnessName = flotillaDeclaration
    ? requested
    : typeof registry?.resolveName === "function" ? registry.resolveName(requested) : requested;
  const hosted = typeof registry?.hosts === "function"
    ? registry.hosts(harnessName)
    : Boolean(registry?.names?.().includes?.(harnessName));
  return {
    requested: String(requested),
    harnessName,
    hosted,
    kind: typeof registry?.kindOf === "function" ? registry.kindOf(harnessName) : null,
  };
}
