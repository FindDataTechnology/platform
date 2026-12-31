// ── facet work: ACP harness session wiring (openspec: facet-work-runtime 1.2) ──
//
// The work route kernel (`packages/facet-kernel/src/work.js`) is host-agnostic:
// it never imports ACP, never spawns a process. This module is the HOST side of
// the `facet work` command family:
//
//   · resolve root / space (FACET_ROOT | ~/.facet, space default `local`)
//   · resolve which ACP agent spawns a `requires.kinds=["harness"]` task:
//       1. FACET_WORK_ACP_SPEC (JSON {command,args,cwd?,env?}) — explicit
//          override for tests / custom ACP agents (no credential read)
//       2. FACET_ACP_BIN — explicit binary
//       3. local ACP catalog (`server/acp-local-harnesses.js`), honoring the
//          card's `input.harness` / CLI `--harness` / harness-config default.
//          An explicitly named unknown harness NEVER silently falls back.
//   · build the session through `createSession` + `AcpHarnessAdapter` (the
//     same runtime `facet chat` uses, via facet.js's exported openAcpSession).
//
// Credentials reuse facet chat's resolution (claudeAcpCredential → provider
// chain for claude-backed agents, neutral credential for self-login agents and
// for an explicit FACET_WORK_ACP_SPEC). Secrets are never logged or recorded in
// task/ledger rows.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { workError, parseTurnDeclaration, detectQuotaNotice } from "../../packages/facet-kernel/src/work.js";
import { writeCoreEnvFile } from "./core-install.mjs";
import { buildCapabilityContext } from "../../lib/capability-context.js";
import { abilityPromptContext } from "../../lib/ability-context.js";
import { abilityContractDeclarations, evaluateAbilityContract, summarizeAbilityContract } from "../../lib/ability-contract.js";
import {
  resolveAbilityRuntime,
  recordAbilitySpawnExecution,
  recordAbilityExecutionOutcome,
  resolveAbilityGrantedPermissions,
  recordAbilityContractEvent,
} from "../../lib/ability-runtime.js";
import { NO_ABILITY_MOUNT_ID } from "../../lib/ability-store.js";
import {
  buildPlatformObligationsPlan,
  buildWorkMcpPlan,
  mergeWorkMcpPlans,
  mcpWiringPromptSection,
  summarizeWorkMcpPlan,
} from "./work-mcp.mjs";
import { loadHarnessConfig } from "./harness-config.mjs";
import { resolveRuntimeInfo } from "../runtime-info.js";
import { facetHarnessName } from "../../lib/harness-alias.js";
import { createWorkNarrativeStore } from "../../lib/work-narrative-store.js";
import { createHarnessLayerStore } from "../../lib/harness-layer-store.js";
import { renderMemoryContextMarkdown } from "../../lib/harness-memory-contract.js";
import {
  extractUnboundCapabilityProposals,
  extractRuntimeResultProposals,
} from "../../lib/capability-precipitation.js";
import { extractRuntimeMemoryProposals } from "../../lib/memory-precipitation.js";
import {
  buildRuntimeAssembly,
  renderRuntimeAssemblyMarkdown,
  runtimeAssemblySummary,
} from "../../lib/capability-runtime.js";
import { recordContextPackAccessSafe } from "../../lib/collab-context-access.js";
import {
  buildNarrativeHarnessPromptSection,
  contextPackRef,
  loadNarrativeContext,
  WORK_NARRATIVE_CONTEXT_SCHEMA,
} from "../../lib/work-narrative-context.js";

// Mirrors facet.js: claude/acp honor ACP `_meta.systemPrompt.append`; other
// harnesses (doubao verified) ignore it, so the host prepends the prompt text
// instead (capability prompt via `promptPrefix`; pack persona via session wrap).
const ACP_HONORS_META_SYSTEM_PROMPT = new Set(["claude", "acp"]);

// facet.js is loaded lazily: when `facet work` is reached through facet.js's
// main interception, facet.js is still mid-evaluation (top-level await on the
// dynamic import) — importing back into it would deadlock the module graph.
// The CLI passes its ACP helpers in (`opts.acp`); tests importing this module
// directly resolve facet.js normally.
async function facetHelpers(provided = null) {
  if (provided && typeof provided.openAcpSession === "function") return provided;
  return import("./facet.js");
}

// ── pack + role context (openspec: facet-work-duty-executor 1.1) ────────────
// A duty session must speak the SAME context `facet chat --pack --agent` speaks:
// the role's persona on `_meta.systemPrompt.append`, the pack's skills, and the
// pack + platform-obligation `mcpServers` rows on `session/new`. That assembly
// already exists in facet.js (resolvePack / preparePackTurn / packMcpPlan) — a
// second copy here would be a second source of truth, so it is reused as-is.
//
// facet.js is mid-evaluation when `facet work` is reached through its main
// interception (top-level await on the dynamic import), so awaiting an
// `import("./facet.js")` from THAT path would deadlock. The caller therefore
// injects these helpers — either as `opts.packTools` or on the same
// `opts.acp` object it already passes for `openAcpSession`. Only when nothing
// is injected (direct import in tests / non-CLI callers) do we import.
const PACK_TOOL_NAMES = ["resolvePack", "preparePackTurn", "packMcpPlan"];

function hasPackTools(candidate) {
  return Boolean(candidate) && PACK_TOOL_NAMES.every((name) => typeof candidate[name] === "function");
}

async function packHelpers(injected = null, { allowImport = true } = {}) {
  if (hasPackTools(injected)) return injected;
  if (!allowImport) {
    // Called from inside facet.js's own main interception with only the ACP
    // helpers injected: importing "./facet.js" back would wait on a module that
    // is waiting on us. Fail loudly instead of deadlocking.
    throw workError(
      "PACK_CONTEXT_UNAVAILABLE",
      "pack context needs facet.js pack helpers (resolvePack / preparePackTurn / packMcpPlan): pass them via opts.packTools (or on opts.acp) — importing facet.js from its own command dispatch would deadlock",
    );
  }
  return import("./facet.js");
}

// ── persona delivery channel (parity with `facet chat`) ────────────────────
// `session/new._meta.systemPrompt.append` is honored by claude/acp only;
// doubao's ACP ignores it (measured 2026-12-10, see facet.js:6856-6864). That
// is why `facet chat` prepends the pack system prompt to the prompt TEXT for
// every other harness (`promptForHarness`). A duty session must deliver the
// role persona on the same fallback channel, or the persona vanishes on the
// design's default `doubao` harness even though session/new looked correct.

/** Same rule as facet.js's `promptForHarness` (kept private there). */
export function promptWithPackPersona(prompt, systemPrompt, harness) {
  const text = String(prompt ?? "");
  if (typeof systemPrompt !== "string" || !systemPrompt.trim()) return text;
  if (ACP_HONORS_META_SYSTEM_PROMPT.has(harness)) return text;
  return `${systemPrompt}\n\n---\n\n${text}`;
}

// Wrap the opened session so the persona rides the prompt text on harnesses
// that ignore `_meta.systemPrompt.append`; honoring harnesses get the session
// untouched (their persona already went to session/new).
function deliverPackPersona(session, { systemPrompt = null, harness = null } = {}) {
  if (!session || typeof session.turn !== "function") return session;
  if (typeof systemPrompt !== "string" || !systemPrompt.trim()) return session;
  if (ACP_HONORS_META_SYSTEM_PROMPT.has(harness)) return session;
  return {
    ...session,
    turn: (prompt, options) => session.turn(promptWithPackPersona(prompt, systemPrompt, harness), options),
  };
}

/**
 * Resolve a pack ref against the SESSION cwd before handing it to facet.js.
 *
 * A duty card names its pack relative to its own `cwd` — the documented card
 * shape is `{cwd: "/abs/repo", pack: "packs/facet-steward-team/manifest.json"}`
 * (design: 「相对 cwd 或绝对路径」). `resolvePack` resolves a local path with
 * `path.resolve(ref)` — i.e. against the PROCESS cwd (wherever `facet work`
 * happened to be launched). Left alone, a card launched from any other
 * directory would miss its own manifest and ask the market for a path-shaped
 * id. Only refs that actually name a local path are rewritten: a bare market /
 * installed pack id keeps going to the registry untouched.
 */
export function resolveSessionPackRef(packRef, cwd) {
  const value = nonEmptyString(packRef);
  if (!value) return null;
  if (path.isAbsolute(value)) return value;
  if (/^(?:https?|file):\/\//i.test(value)) return value;
  const looksLikeLocalPath = /[\\/]/.test(value) || /\.json$/i.test(value);
  if (!looksLikeLocalPath) return value;
  const base = nonEmptyString(cwd);
  if (!base || !path.isAbsolute(base)) return value;
  return path.resolve(base, value);
}

/**
 * Build the pack+role half of one work/duty session: persona system prompt,
 * materialized skills, and the single MCP plan whose rows go to `session/new`.
 * Pure w.r.t. the session — nothing is opened here, so a caller can refuse a
 * broken pack (unknown role, dead MCP plan) BEFORE spawning an agent.
 */
export async function buildPackSessionContext({
  packRef,
  agentId = null,
  harness,
  cwd,
  base = null,
  tools = null,
  allowImport = true,
  mcpKey,
  env = process.env,
} = {}) {
  const resolvedRef = resolveSessionPackRef(packRef, cwd);
  if (!resolvedRef) return null;
  const facet = await packHelpers(tools, { allowImport });
  const pack = base
    ? await facet.resolvePack(resolvedRef, { base })
    : await facet.resolvePack(resolvedRef);
  // The MCP bearer key is facet chat's stored wgk- key, never the pack's own.
  // `mcpKey: undefined` means "resolve it"; an explicit null (tests) sends rows
  // without an Authorization header instead of reaching for the real store.
  let key = mcpKey;
  if (key === undefined) {
    key = null;
    if (typeof facet.loadCredentials === "function") {
      try { key = (await facet.loadCredentials())?.key ?? null; } catch { key = null; }
    }
  }
  // Same rule as facet chat: the CDP bridge (scripts/acp-cdp-bridge.mjs) drops
  // `session/new.mcpServers` on the floor, so obligation rows are not sent —
  // an honest "not mounted" instead of rows that vanish.
  const bridgeBin = typeof env?.FACET_ACP_BIN === "string" ? env.FACET_ACP_BIN : "";
  const cdpBridge = /acp-cdp-bridge/i.test(path.basename(bridgeBin || ""));
  if (env === process.env && !cdpBridge) {
    try { await writeCoreEnvFile({ env, preserveMissing: true }); } catch { /* best-effort; core row degrades to env-less local core */ }
  }
  const mcpPlan = facet.packMcpPlan({
    harness,
    mcpServers: Array.isArray(pack?.manifest?.mcpServers) ? pack.manifest.mcpServers : [],
    key,
    env,
    cwd,
    ...(cdpBridge
      ? { obligations: { httpRows: [], stdioRows: [], wired: [], skipped: [{ name: "obligations", reason: "cdp-bridge-no-mcp" }] } }
      : {}),
  });
  const capability = await facet.preparePackTurn({
    packRef: resolvedRef,
    pack,
    agentId,
    work: cwd,
    flag: "--agent",
    mcpPlan,
    ...(base ? { base } : {}),
  });
  return {
    pack: {
      id: pack.id,
      name: pack.name,
      version: pack.version,
      agent: { id: capability.agent.id, name: capability.agent.name ?? capability.agent.id },
      persona: capability.persona,
      source: pack.source?.kind ?? null,
      ...(Array.isArray(pack?.manifest?.abilityRefs) && pack.manifest.abilityRefs.length
        ? { abilityRefs: pack.manifest.abilityRefs }
        : {}),
    },
    systemPrompt: capability.systemPrompt,
    capability,
    mcpPlan,
  };
}

const WORK_ACP_SPEC_ENV = "FACET_WORK_ACP_SPEC";
const WORK_ACP_BIN_ENV = "FACET_ACP_BIN";

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Root for the facet work book: --root > FACET_ROOT > ~/.facet. */
export function resolveWorkRoot({ root = null, env = process.env, home = os.homedir() } = {}) {
  const raw = typeof root === "string" && root.trim() ? root.trim() : null;
  const fromEnv = typeof env?.FACET_ROOT === "string" && env.FACET_ROOT.trim() ? env.FACET_ROOT.trim() : null;
  const chosen = raw || fromEnv || path.join(home || os.homedir(), ".facet");
  return path.resolve(chosen);
}

/** Space for the work book: --space > FACET_WORK_SPACE > local. */
export function resolveWorkSpace({ space = null, env = process.env } = {}) {
  const raw = typeof space === "string" && space.trim() ? space.trim() : null;
  const fromEnv = typeof env?.FACET_WORK_SPACE === "string" && env.FACET_WORK_SPACE.trim() ? env.FACET_WORK_SPACE.trim() : null;
  return raw || fromEnv || "local";
}

/**
 * Every lane this process works: `--space a,b` (or FACET_WORK_SPACE=a,b) is a
 * comma-separated list. One resident worker is expected to cover a whole
 * product line, not one space per process — a lane nobody serves is a lane
 * whose cards silently never run.
 */
export function resolveWorkSpaces({ space = null, env = process.env } = {}) {
  return [...new Set(resolveWorkSpace({ space, env }).split(",").map((s) => s.trim()).filter(Boolean))];
}

/** Parse `FACET_WORK_ACP_SPEC` (JSON {command,args?,cwd?,env?,harness?}). */
export function parseWorkAcpSpec(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    throw workError("INVALID_ACP_SPEC", `${WORK_ACP_SPEC_ENV} is not valid JSON: ${err?.message || err}`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw workError("INVALID_ACP_SPEC", `${WORK_ACP_SPEC_ENV} must be a JSON object {command, args?, cwd?, env?}`);
  }
  if (typeof doc.command !== "string" || !doc.command.trim()) {
    throw workError("INVALID_ACP_SPEC", `${WORK_ACP_SPEC_ENV} needs a non-empty string 'command'`);
  }
  if (doc.args !== undefined && !Array.isArray(doc.args)) {
    throw workError("INVALID_ACP_SPEC", `${WORK_ACP_SPEC_ENV}.args must be an array of strings`);
  }
  if (doc.env !== undefined && (doc.env === null || typeof doc.env !== "object" || Array.isArray(doc.env))) {
    throw workError("INVALID_ACP_SPEC", `${WORK_ACP_SPEC_ENV}.env must be an object`);
  }
  if (doc.cwd !== undefined && doc.cwd !== null && typeof doc.cwd !== "string") {
    throw workError("INVALID_ACP_SPEC", `${WORK_ACP_SPEC_ENV}.cwd must be a string path`);
  }
  const env = {};
  for (const [key, value] of Object.entries(doc.env ?? {})) env[key] = String(value);
  return {
    command: doc.command.trim(),
    args: (doc.args ?? []).map(String),
    cwd: typeof doc.cwd === "string" && doc.cwd.trim() ? path.resolve(doc.cwd.trim()) : null,
    env,
    harness: typeof doc.harness === "string" && doc.harness.trim() ? doc.harness.trim() : null,
    origin: WORK_ACP_SPEC_ENV,
  };
}

async function localAgentFor(harness, { cwd, model = null } = {}) {
  let localAcpSpawnSpec;
  try {
    ({ localAcpSpawnSpec } = await import("../../server/acp-local-harnesses.js"));
  } catch {
    return null; // published bundle without the server tree: no catalog
  }
  if (typeof localAcpSpawnSpec !== "function") return null;
  let spec = null;
  let specHarness = harness;
  try {
    spec = localAcpSpawnSpec(harness, { cwd, model: model || null });
    if (!spec && harness === "acp") {
      // the literal "acp" alias means "any local ACP agent" → try claude
      specHarness = "claude";
      spec = localAcpSpawnSpec("claude", { cwd, model: model || null });
    }
  } catch {
    spec = null;
  }
  if (!spec) return null;
  const probed = spec.command === "node" ? spec.args?.[0] : spec.command;
  if (!probed || !fs.existsSync(probed)) return null;
  return {
    command: spec.command,
    args: Array.isArray(spec.args) ? spec.args : [],
    env: spec.env && typeof spec.env === "object" ? spec.env : {},
    origin: `local catalog: ${specHarness}`,
    harness: specHarness,
    source: "catalog",
    credentialKind: "claude",
  };
}

function isClaudeFamily(harness) {
  return harness === "claude" || harness === "claude-code" || harness === "acp";
}

/** Normalize a card's `allowed_harnesses` (empty array = no restriction). */
export function normalizeAllowedHarnesses(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const add = (raw) => {
    if (raw && !out.includes(raw)) out.push(raw);
  };
  for (const item of list) {
    const name = typeof item === "string" ? item.trim() : "";
    if (!name) continue;
    add(name);
    // ACP lane names in contracts (doubao-acp / claude-acp / codex-acp) resolve
    // to facet catalog names (doubao / claude / codex) inside a work session.
    // Keep the original lane label AND allow the catalog name it binds to.
    if (name === "doubao-acp" || name === "claude-acp" || name === "codex-acp") {
      add(facetHarnessName(name));
    }
  }
  return out;
}

function harnessNotAllowed(harness, allowed, details = {}) {
  const name = harness ?? "(unnamed)";
  return workError(
    "HARNESS_NOT_ALLOWED",
    `HARNESS_NOT_ALLOWED: harness '${name}' is not in allowed_harnesses [${allowed.join(", ")}]`,
    { harness: name, allowed, ...details },
  );
}

function defaultHarnessCandidates(config) {
  const list = [];
  const add = (name) => {
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed || trimmed === "dsh" || list.includes(trimmed)) return; // dsh is not an ACP harness
    list.push(trimmed);
  };
  add(config?.default);
  for (const name of Array.isArray(config?.priority) ? config.priority : []) add(name);
  // The measured local default preference: doubao, then claude.
  add("doubao");
  add("claude");
  return list;
}

/**
 * Resolve the ACP spawn agent for one work task.
 *
 * Returns null ONLY when no explicit harness was requested and no configured
 * harness is installed (the caller then reports `no_executor`). An explicitly
 * named harness that cannot be resolved throws UNKNOWN_HARNESS — never a
 * silent fallback to a different harness.
 */
export async function resolveWorkAcpAgent({ cwd, explicitHarness = null, model = null, env = process.env, config = null, allowedHarnesses = null } = {}) {
  const requested = typeof explicitHarness === "string" && explicitHarness.trim() ? explicitHarness.trim() : null;
  const allowed = normalizeAllowedHarnesses(allowedHarnesses);
  const isAllowed = (harness) => allowed.length === 0 || (typeof harness === "string" && allowed.includes(harness));

  const rawSpec = env?.[WORK_ACP_SPEC_ENV];
  if (typeof rawSpec === "string" && rawSpec.trim()) {
    const spec = parseWorkAcpSpec(rawSpec);
    if (requested && spec.harness && spec.harness !== requested) {
      throw workError(
        "UNKNOWN_HARNESS",
        `harness '${requested}' is unknown: ${WORK_ACP_SPEC_ENV} provides '${spec.harness}'`,
        { requested, configured: spec.harness },
      );
    }
    const resolvedHarness = requested ?? spec.harness ?? "acp";
    if (!isAllowed(resolvedHarness)) throw harnessNotAllowed(resolvedHarness, allowed, { source: "spec" });
    return {
      ...spec,
      harness: resolvedHarness,
      source: "spec",
      credentialKind: "neutral",
    };
  }

  const bin = typeof env?.[WORK_ACP_BIN_ENV] === "string" ? env[WORK_ACP_BIN_ENV].trim() : "";
  if (bin) {
    if (!fs.existsSync(bin)) {
      throw workError("ACP_BIN_MISSING", `${WORK_ACP_BIN_ENV} points at a missing file: ${bin}`);
    }
    const harness = requested ?? "acp";
    if (!isAllowed(harness)) throw harnessNotAllowed(harness, allowed, { source: "env-bin" });
    return {
      command: bin,
      args: [],
      env: {},
      origin: WORK_ACP_BIN_ENV,
      harness,
      source: "env-bin",
      credentialKind: isClaudeFamily(harness) ? "claude" : "neutral",
    };
  }

  const cfg = config ?? loadHarnessConfig();
  if (requested) {
    if (!isAllowed(requested)) throw harnessNotAllowed(requested, allowed, { source: "catalog" });
    if (Array.isArray(cfg?.disabledHarnesses) && cfg.disabledHarnesses.includes(requested)) {
      throw workError("UNKNOWN_HARNESS", `harness '${requested}' is disabled in harness config`, { requested });
    }
    const agent = await localAgentFor(requested, { cwd, model });
    if (!agent) {
      throw workError("UNKNOWN_HARNESS", `harness '${requested}' is unknown or not installed (no ACP spawn spec)`, { requested });
    }
    const resolvedHarness = agent.harness ?? requested;
    if (!isAllowed(resolvedHarness)) throw harnessNotAllowed(resolvedHarness, allowed, { source: agent.origin ?? "catalog" });
    return {
      ...agent,
      harness: resolvedHarness,
      credentialKind: isClaudeFamily(resolvedHarness) ? "claude" : "neutral",
    };
  }

  for (const name of defaultHarnessCandidates(cfg)) {
    if (!isAllowed(name)) continue;
    const agent = await localAgentFor(name, { cwd, model });
    if (agent) {
      const resolvedHarness = agent.harness ?? name;
      if (!isAllowed(resolvedHarness)) throw harnessNotAllowed(resolvedHarness, allowed, { source: agent.origin ?? "catalog" });
      return {
        ...agent,
        harness: resolvedHarness,
        credentialKind: isClaudeFamily(resolvedHarness) ? "claude" : "neutral",
      };
    }
  }
  return null;
}

/**
 * Fast, non-spawning availability probe: should the CLI register the harness
 * executor at all? Explicit env overrides count as "configured" (errors in
 * them surface honestly at execution time as a failed settlement); otherwise
 * the local catalog decides.
 */
export async function detectWorkHarnessAvailability({ env = process.env, cwd = process.cwd(), harness = null, config = null, allowedHarnesses = null } = {}) {
  const requested = typeof harness === "string" && harness.trim() ? harness.trim() : null;
  try {
    if (typeof env?.[WORK_ACP_SPEC_ENV] === "string" && env[WORK_ACP_SPEC_ENV].trim()) {
      return { available: true, source: WORK_ACP_SPEC_ENV, harness: requested };
    }
    if (typeof env?.[WORK_ACP_BIN_ENV] === "string" && env[WORK_ACP_BIN_ENV].trim()) {
      return { available: true, source: WORK_ACP_BIN_ENV, harness: requested };
    }
    const agent = await resolveWorkAcpAgent({ cwd, explicitHarness: requested, env, config, allowedHarnesses });
    if (agent) return { available: true, source: agent.origin ?? agent.source, harness: agent.harness };
    return { available: false, reason: "no ACP agent available (no FACET_WORK_ACP_SPEC / FACET_ACP_BIN / local catalog harness)" };
  } catch (err) {
    if (requested) {
      // An explicit but unknown harness: the executor still exists so the
      // failure is visible as a failed settlement rather than hiding behind
      // an unrelated no_executor; availability itself is true (configured).
      return { available: true, source: "explicit", harness: requested, warning: err?.message };
    }
    return { available: false, reason: err?.message || String(err) };
  }
}

function neutralCredential(source) {
  // Same neutral shape facet chat hands self-login agents: inert values so the
  // kernel's provider projection succeeds; the agent brings its own auth.
  return { baseUrl: "agent", apiKey: "agent", model: "", env: {}, source, origin: source, platform: false };
}

async function workCredentialFor(agent, { env = process.env, acp = null } = {}) {
  if (agent.source === "spec") return neutralCredential("work-acp-spec");
  if (agent.credentialKind !== "claude") return neutralCredential("agent-login");
  const { claudeAcpCredential, resolveProvider } = await facetHelpers(acp);
  const cred = claudeAcpCredential();
  if (cred) return cred;
  let resolved = null;
  try {
    if (typeof resolveProvider === "function") resolved = await resolveProvider({ flags: {}, env });
  } catch {
    resolved = null;
  }
  if (!resolved) {
    throw workError("NO_PROVIDER", "claude ACP harness needs claudeAcpCredential() or a configured facet provider credential");
  }
  return {
    baseUrl: resolved.baseUrl,
    apiKey: resolved.apiKey,
    model: resolved.model ?? "",
    env: {},
    source: resolved.source,
    origin: resolved.origin,
  };
}

async function resolveNarrativeContextForTask(task, { env = process.env, opts = {}, harness = null } = {}) {
  const cardInput = task?.card?.input && typeof task.card.input === "object" ? task.card.input : {};
  const raw = cardInput.narrativeContext ?? task?.card?.narrativeContext ?? null;
  let pack = null;
  let narrativeId = typeof raw === "string" && raw.trim() ? raw.trim() : null;
  if (raw && typeof raw === "object") {
    if (raw.pack?.schema === WORK_NARRATIVE_CONTEXT_SCHEMA) pack = raw.pack;
    else if (raw.schema === WORK_NARRATIVE_CONTEXT_SCHEMA) pack = raw;
    narrativeId = pack?.narrativeId ?? (typeof raw.narrativeId === "string" ? raw.narrativeId.trim() : null) ?? narrativeId;
  }
  narrativeId = narrativeId ?? (typeof cardInput.narrativeId === "string" && cardInput.narrativeId.trim() ? cardInput.narrativeId.trim() : null);
  if (!narrativeId && !pack) return null;
  if (!pack && narrativeId) {
    const store = opts.narrativeStore ?? createWorkNarrativeStore({ env });
    const ownsStore = !opts.narrativeStore;
    try {
      const loaded = await loadNarrativeContext({
        store,
        narrativeId,
        role: cardInput.role ?? opts.role ?? opts.agent ?? "agent",
        harness: harness ?? cardInput.harness ?? opts.cliHarness ?? null,
        withMemoryRetrieval: env?.FACET_WORK_NARRATIVE_MEMORY_RETRIEVAL !== "0",
        memoryStore: opts.collabMemoryStore ?? null,
      });
      pack = loaded.pack;
      const taskId = task?.id ?? task?.taskId ?? null;
      try {
        await recordContextPackAccessSafe(
          {
            pack,
            format: "injected",
            source: "work_session",
            sessionId: taskId ?? opts.sessionId ?? null,
            taskId,
            role: cardInput.role ?? opts.role ?? opts.agent ?? "agent",
            harness: harness ?? cardInput.harness ?? opts.cliHarness ?? null,
            tenantId: task?.card?.input?.tenantId ?? null,
          },
          { store: opts.contextAccessStore ?? null, env },
        );
      } catch {
        /* access telemetry is best-effort and never blocks harness execution */
      }
    } catch (err) {
      if (err?.code === "WORK_NARRATIVE_NOT_FOUND") {
        throw workError("NARRATIVE_NOT_FOUND", `narrative 不存在：${narrativeId}`);
      }
      throw err;
    } finally {
      if (ownsStore) {
        try { await store?.close?.(); } catch { /* best-effort */ }
      }
    }
  }
  return pack;
}

/**
 * Multi-harness memory contract at execution time: every harness (ACP with
 * live MCP, CDP bridge without MCP, unknown prompt-only) receives the SAME
 * bounded memory context pack for the same task address. The CDP bridge drops
 * mcpServers, so this rendered prompt section is how CDP gets memory at all;
 * writeback follows the contract in the section (candidate + receipt API/CLI).
 * Best-effort: memory unavailability never blocks a work session.
 */
async function resolveHarnessMemoryContextForTask(task, { env = process.env, opts = {}, harness = null, narrativePack = null } = {}) {
  if (env?.FACET_WORK_MEMORY_CONTEXT === "0") return null;
  const cardInput = task?.card?.input && typeof task.card.input === "object" ? task.card.input : {};
  const tenantId = String(cardInput.tenantId ?? env?.FACET_HARNESS_TENANT_ID ?? env?.FACET_COLLAB_TENANT_ID ?? "default").trim() || "default";
  const projectId = String(cardInput.projectId ?? env?.FACET_HARNESS_PROJECT_ID ?? "default").trim() || "default";
  const taskId = task?.id ?? task?.taskId ?? null;
  const narrativeId = narrativePack?.narrativeId ?? cardInput.narrativeId ?? null;
  const scope = String(
    cardInput.memoryScope ?? opts.memoryScope ?? (taskId ? `task:${taskId}` : narrativeId ? `task:${narrativeId}` : "project"),
  ).trim() || "project";
  const role = cardInput.role ?? opts.role ?? opts.agent ?? "agent";
  const tokenBudget = Number(cardInput.memoryTokenBudget ?? opts.memoryTokenBudget ?? env?.FACET_WORK_MEMORY_TOKEN_BUDGET ?? 1200) || 1200;
  const narratives = narrativePack
    ? [{
        narrativeId: narrativePack.narrativeId,
        title: narrativePack.title ?? null,
        kind: narrativePack.kind ?? null,
        status: narrativePack.status ?? null,
        phase: narrativePack.phase ?? null,
        summary: narrativePack.summary ?? null,
      }]
    : [];
  let store = null;
  const owns = !opts.harnessLayerStore;
  try {
    store = opts.harnessLayerStore ?? createHarnessLayerStore({ env });
    await store.ensureSchema();
    const pack = await store.memoryContextPack({ tenantId, projectId, scope, harness: harness ?? "unknown", role, tokenBudget, narratives });
    return {
      pack,
      markdown: renderMemoryContextMarkdown(pack),
      summary: {
        address: pack.address.key,
        version: pack.version,
        harness: pack.harness,
        budget: pack.budget,
        citations: pack.citations.map((c) => c.ref),
        capabilities: pack.capabilities.map((c) => c.id),
      },
    };
  } catch {
    return null;
  } finally {
    if (owns) {
      try { await store?.close?.(); } catch { /* best-effort */ }
    }
  }
}

function shortHash(value) {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex").slice(0, 16);
}

function isRuntimeAuditStore(store) {
  return Boolean(store && typeof store.saveRuntimeAssembly === "function" && typeof store.saveRuntimeExecution === "function");
}

function runtimeAuditEnabled(env, opts = {}) {
  if (env?.FACET_RUNTIME_AUDIT === "0") return false;
  if (isRuntimeAuditStore(opts.runtimeAuditStore) || isRuntimeAuditStore(opts.harnessLayerStore)) return true;
  return Boolean(env?.FACET_NARRATIVE_DATABASE_URL || env?.TIDE_PG_HOST || env?.TIDE_ALLOW_PG_IN_TESTS);
}

function summarizeText(value, max = 240) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

export function renderRuntimeCheckpointMarkdown(checkpoint) {
  if (!checkpoint || checkpoint.status == null) return "";
  const summary = summarizeText(checkpoint.summary, 400);
  const lastOutput = summarizeText(checkpoint.state?.lastOutputSummary, 1200);
  const lines = [
    "## 运行时检查点（跨进程/跨机器兜底）",
    "",
    `- sessionKey：${checkpoint.sessionKey ?? "（无）"} · harness=${checkpoint.harness ?? "?"} · status=${checkpoint.status} · attempts=${checkpoint.attempts ?? 0}`,
    `- 更新时间：${checkpoint.updatedAt ?? "?"}${checkpoint.assemblyId ? ` · 上次 assembly ${checkpoint.assemblyId}` : ""}`,
    ...(summary ? [`- 上次进展摘要：${summary}`] : []),
    ...(lastOutput ? [`- 上次成功回合输出摘要（截断）：${lastOutput}`] : []),
    "- 约束：若本会话原生 session/load 恢复成功，本段仅用于核对上下文；若原生恢复降级（resumeDegraded），必须以此检查点和持久记忆层继续，不得假装从未执行过。",
  ];
  return lines.join("\n");
}

function normalTurnResult(raw) {
  const result = raw && typeof raw === "object" ? raw : { text: raw };
  const stopReason = result.stopReason ?? null;
  const hasError = result.error !== undefined && result.error !== null && result.error !== false;
  const normalEnd = stopReason === null || stopReason === undefined || stopReason === "end_turn";
  const text = typeof result.text === "string" ? result.text : result.text == null ? "" : String(result.text);
  const declaration = parseTurnDeclaration(text);
  const declaredNotDone = Boolean(declaration && declaration.status !== "done");
  const quotaNotice = !declaredNotDone && normalEnd && !hasError ? detectQuotaNotice(text) : null;
  const errorText = hasError
    ? errorTextOf(result)
    : declaredNotDone
      ? (declaration.reason ? `agent declared ${declaration.status}: ${declaration.reason}` : `agent declared ${declaration.status}`)
      : quotaNotice;
  return {
    result,
    stopReason,
    success: normalEnd && !hasError && !declaredNotDone && !quotaNotice,
    hasError: hasError || declaredNotDone || Boolean(quotaNotice),
    errorText,
    ...(declaration ? { declaration } : {}),
    ...(quotaNotice ? { quotaNotice } : {}),
  };
}

function errorTextOf(result) {
  if (!result || result.error == null || result.error === false) return null;
  return typeof result.error === "string" ? result.error : (result.error?.message || JSON.stringify(result.error));
}

async function collectRuntimeCapabilityCandidates(store, {
  result,
  unboundProposals = [],
  tenantId = "default",
  projectId = "default",
  changeId = null,
  taskId = null,
  sessionId = null,
  assemblyId = null,
  turnKey = null,
} = {}) {
  if (!store || typeof store.proposeCapabilityCandidate !== "function") return null;
  const runtimeProposal = extractRuntimeResultProposals(result, { changeId, taskId, sessionId, assemblyId, turnKey });
  const withScope = (p) => ({
    ...p,
    tenantId: p.tenantId ?? p.tenant_id ?? tenantId,
    projectId: p.projectId ?? p.project_id ?? projectId,
  });
  const proposals = [
    ...(Array.isArray(unboundProposals) ? unboundProposals : []).map((p) => withScope({
      ...p,
      evidenceRefs: [...new Set([...(Array.isArray(p.evidenceRefs) ? p.evidenceRefs : []), turnKey ? `runtime-turn:${turnKey}` : null].filter(Boolean))],
      changeId: p.changeId ?? changeId,
      taskId: p.taskId ?? taskId,
      sessionId: p.sessionId ?? sessionId,
    })),
    ...runtimeProposal.proposals.map(withScope),
  ];
  if (proposals.length === 0) {
    return runtimeProposal.errors.length > 0 ? { proposed: 0, created: 0, duplicate: 0, failed: 0, proposals: [], resultProposalErrors: runtimeProposal.errors } : null;
  }
  const outcomes = [];
  for (const proposal of proposals) {
    try {
      const out = await store.proposeCapabilityCandidate(proposal);
      outcomes.push({
        candidateId: out.candidate?.candidateId ?? null,
        name: out.candidate?.name ?? proposal.name ?? null,
        kind: out.candidate?.kind ?? proposal.kind ?? null,
        status: out.candidate?.status ?? null,
        recommendation: out.candidate?.recommendation ?? null,
        created: out.created === true,
        duplicate: out.duplicate === true,
      });
    } catch (err) {
      outcomes.push({
        name: proposal.name ?? null,
        kind: proposal.kind ?? null,
        error: err?.code || "CANDIDATE_PROPOSE_FAILED",
        message: summarizeText(err?.message ?? err, 300),
      });
    }
  }
  return {
    proposed: proposals.length,
    created: outcomes.filter((o) => o.created).length,
    duplicate: outcomes.filter((o) => o.duplicate).length,
    failed: outcomes.filter((o) => o.error).length,
    proposals: outcomes,
    ...(runtimeProposal.errors.length > 0 ? { resultProposalErrors: runtimeProposal.errors } : {}),
  };
}

async function collectRuntimeMemoryCandidates(store, {
  result,
  tenantId = "default",
  projectId = "default",
  scope = "project",
  harness = "unknown",
  role = null,
  agentId = null,
  changeId = null,
  taskId = null,
  sessionId = null,
  assemblyId = null,
  turnKey = null,
  nowMs = null,
} = {}) {
  if (!store || typeof store.proposeMemoryCandidate !== "function") return null;
  const extracted = extractRuntimeMemoryProposals(result, {
    tenantId,
    projectId,
    scope,
    harness,
    role,
    agentId,
    changeId,
    taskId,
    sessionId,
    assemblyId,
    turnKey,
    now: nowMs ?? Date.now(),
  });
  if (extracted.proposals.length === 0) {
    return extracted.errors.length > 0
      ? { proposed: 0, created: 0, duplicate: 0, reused: 0, failed: 0, proposals: [], proposalErrors: extracted.errors }
      : null;
  }
  const outcomes = [];
  for (const proposal of extracted.proposals) {
    try {
      const out = await store.proposeMemoryCandidate(proposal, {
        actor: `runtime:${harness || "unknown"}`,
        nowMs: nowMs ?? null,
      });
      outcomes.push({
        candidateId: out.candidate?.candidateId ?? proposal.candidateId ?? null,
        subject: out.candidate?.subject ?? proposal.subject ?? null,
        kind: out.candidate?.kind ?? proposal.kind ?? null,
        status: out.candidate?.status ?? null,
        recommendation: out.recommendation ?? out.candidate?.recommendation ?? null,
        created: out.created === true,
        duplicate: out.duplicate === true,
        reused: out.reused === true,
      });
    } catch (err) {
      outcomes.push({
        subject: proposal.subject ?? null,
        kind: proposal.kind ?? null,
        error: err?.code || "MEMORY_PROPOSE_FAILED",
        message: summarizeText(err?.message ?? err, 300),
      });
    }
  }
  return {
    proposed: extracted.proposals.length,
    created: outcomes.filter((o) => o.created).length,
    duplicate: outcomes.filter((o) => o.duplicate).length,
    reused: outcomes.filter((o) => o.reused).length,
    failed: outcomes.filter((o) => o.error).length,
    proposals: outcomes,
    ...(extracted.errors.length > 0 ? { proposalErrors: extracted.errors } : {}),
  };
}

async function recordRuntimeMemoryReuse(store, {
  entryIds = [],
  tenantId = "default",
  projectId = null,
  harness = "unknown",
  turnKey = null,
  assemblyId = null,
} = {}) {
  if (!store || typeof store.recordMemoryUsage !== "function") return null;
  const ids = [...new Set((Array.isArray(entryIds) ? entryIds : []).map((x) => String(x ?? "").trim()).filter(Boolean))];
  if (ids.length === 0) return null;
  const out = await store.recordMemoryUsage({
    entryIds: ids,
    tenantId,
    projectId,
    harness,
    turnKey,
    assemblyId,
  });
  return {
    schema: out.schema,
    requested: out.requested,
    recorded: out.recorded,
    duplicate: out.duplicate,
    skipped: out.skipped,
    events: out.events,
  };
}

/**
 * Attach the per-turn runtime ledger to an opened ACP session:
 *   · turn idempotency: same task+prompt that already completed is returned from
 *     the persisted turn ledger instead of re-running side effects;
 *   · per-attempt execution audit row (assembly/session/attempt/resume/degraded);
 *   · checkpoint write after a successful turn so a later degraded resume
 *     (session/load unavailable) still carries the last progress;
 *   · lease release + owned-store close on stop.
 */
function attachRuntimeLifecycle(session, {
  store = null,
  ownsStore = false,
  tenantId = "default",
  projectId = "default",
  goal = null,
  taskId = null,
  changeId = null,
  assemblyId = null,
  sessionKey = null,
  sessionId = null,
  harness = "unknown",
  attempt = 1,
  lease = null,
  runtimeAssembly = null,
  unboundProposals = [],
  memoryScope = "project",
  memoryEntryIds = [],
  role = null,
  agentId = null,
} = {}) {
  if (!session || typeof session.turn !== "function") return session;
  const leaseState = lease ? { ...lease } : null;
  const wrapper = {
    ...session,
    async turn(prompt, options = {}) {
      if (!store || !sessionKey) return session.turn(prompt, options);
      const promptText = String(prompt ?? "");
      const fingerprint = shortHash({ taskId, sessionKey, harness, prompt: promptText });
      const turnKey = `turn:${shortHash({ tenantId, projectId, sessionKey, taskId, prompt: promptText })}`;
      let prior = null;
      let auditError = null;
      try {
        prior = await store.reserveRuntimeTurn({
          turnKey,
          tenantId,
          projectId,
          sessionKey,
          taskId,
          assemblyId,
          fingerprint,
          attempt,
        });
      } catch (err) {
        auditError = err?.message || String(err);
      }
      if (prior && prior.status === "completed" && prior.fingerprint === fingerprint && prior.result) {
        try {
          await store.saveRuntimeExecution({
            tenantId,
            projectId,
            goal,
            taskId,
            changeId,
            assemblyId,
            sessionKey,
            sessionId,
            harness,
            attempt,
            status: "idempotent_replay",
            resumed: "idempotent-replay",
            metadata: { turnKey, idempotentReplay: true, assemblyId, sandbox: runtimeAssembly?.sandboxEnforcement ?? null, ledger: runtimeAssembly?.ledger ?? null },
          });
        } catch { /* audit is best-effort; replay is still the safe action */ }
        return {
          ...prior.result,
          resumed: "idempotent-replay",
          idempotentReplay: true,
          runtimeAudit: { turnKey, idempotentReplay: true, replayedInterrupted: false, auditError },
        };
      }
      const replayedInterrupted = prior?.status === "started";
      if (prior && prior.status === "failed") {
        // Re-arm the same turn key for the retry attempt.
        try {
          await store.reserveRuntimeTurn({ turnKey, tenantId, projectId, sessionKey, taskId, assemblyId, fingerprint, attempt });
        } catch { /* keep going */ }
      }
      let raw;
      let thrown = null;
      try {
        raw = await session.turn(prompt, options);
      } catch (err) {
        thrown = err;
      }
      const normal = normalTurnResult(raw ?? {});
      const { result, success: rawSuccess } = normal;
      // A thrown harness failure must never be recorded as a completed turn,
      // otherwise a retry with the same task/prompt would replay an empty
      // "completed" result instead of re-running the ACP attempt.
      const success = !thrown && rawSuccess;
      const errorText = thrown ? (thrown?.message || String(thrown)) : (errorTextOf(result) ?? normal.errorText ?? null);
      const status = success ? "completed" : "failed";
      const resumeDegraded = result?.resumeDegraded === true || thrown?.resumeDegraded === true;
      const resumed = typeof result?.resumed === "string" ? result.resumed : null;
      let checkpointSaved = false;
      let capabilityCandidates = null;
      let memoryCandidates = null;
      let memoryReuse = null;
      try {
        await store.completeRuntimeTurn(turnKey, {
          status,
          attempt,
          error: errorText,
          result: success ? result : null,
        });
        if (success) {
          try {
            capabilityCandidates = await collectRuntimeCapabilityCandidates(store, {
              result,
              unboundProposals,
              tenantId,
              projectId,
              changeId,
              taskId,
              sessionId,
              assemblyId,
              turnKey,
            });
          } catch (err) {
            capabilityCandidates = { error: err?.message || String(err) };
          }
          try {
            memoryCandidates = await collectRuntimeMemoryCandidates(store, {
              result,
              tenantId,
              projectId,
              scope: memoryScope,
              harness,
              role,
              agentId,
              changeId,
              taskId,
              sessionId,
              assemblyId,
              turnKey,
            });
          } catch (err) {
            memoryCandidates = { error: err?.message || String(err) };
          }
          try {
            memoryReuse = await recordRuntimeMemoryReuse(store, {
              entryIds: memoryEntryIds,
              tenantId,
              projectId,
              harness,
              turnKey,
              assemblyId,
            });
          } catch (err) {
            memoryReuse = { error: err?.message || String(err) };
          }
        }
        await store.saveRuntimeExecution({
          tenantId,
          projectId,
          goal,
          taskId,
          changeId,
          assemblyId,
          sessionKey,
          sessionId,
          harness,
          attempt,
          status: success ? "succeeded" : (result?.cancelled || thrown?.cancelled ? "cancelled" : "failed"),
          resumed,
          resumeDegraded,
          recovered: attempt > 1 && success,
          error: errorText,
          metadata: {
            turnKey,
            fingerprint,
            replayedInterrupted,
            idempotentReplay: false,
            assemblyId,
            sandbox: runtimeAssembly?.sandboxEnforcement ?? null,
            ledger: runtimeAssembly?.ledger ?? null,
            ...(capabilityCandidates ? { capabilityCandidates } : {}),
            ...(memoryCandidates ? { memoryCandidates } : {}),
            ...(memoryReuse ? { memoryReuse } : {}),
            ...(auditError ? { auditError } : {}),
          },
        });
        if (success) {
          await store.saveRuntimeCheckpoint({
            tenantId,
            projectId,
            sessionKey,
            sessionId,
            harness,
            assemblyId,
            status: "succeeded",
            attempts: attempt,
            lastTurnKey: turnKey,
            summary: summarizeText(result?.text, 240),
            state: {
              lastTaskId: taskId,
              lastTurnKey: turnKey,
              attempts: attempt,
              resumed,
              resumeDegraded,
              lastPromptSummary: summarizeText(promptText, 800),
              lastOutputSummary: summarizeText(result?.text, 4000),
              capabilityCandidateIds: (capabilityCandidates?.proposals ?? []).map((p) => p.candidateId).filter(Boolean),
              memoryCandidateIds: (memoryCandidates?.proposals ?? []).map((p) => p.candidateId).filter(Boolean),
              memoryReusedEntryIds: (memoryReuse?.events ?? []).filter((e) => e.recorded === true).map((e) => e.entryId).filter(Boolean),
            },
          });
          checkpointSaved = true;
        }
      } catch (err) {
        auditError = err?.message || String(err);
      }
      if (thrown) {
        if (thrown && typeof thrown === "object") {
          thrown.runtimeAudit = { turnKey, checkpointSaved, replayedInterrupted, auditError, capabilityCandidates, memoryCandidates, memoryReuse };
        }
        throw thrown;
      }
      return {
        ...result,
        ...(success ? {} : { error: result.error ?? errorText ?? "turn failed" }),
        runtimeAudit: { turnKey, checkpointSaved, replayedInterrupted, idempotentReplay: false, auditError, capabilityCandidates, memoryCandidates, memoryReuse },
      };
    },
    async stop() {
      let stopError = null;
      try {
        await session.stop();
      } catch (err) {
        stopError = err;
      } finally {
        if (store && leaseState && typeof store.releaseRuntimeLease === "function") {
          try {
            await store.releaseRuntimeLease({
              tenantId,
              projectId,
              sessionKey: leaseState.sessionKey,
              harness,
              holder: leaseState.holder,
            });
          } catch { /* best-effort lease release */ }
        }
        if (ownsStore && store && typeof store.close === "function") {
          try { await store.close(); } catch { /* best-effort */ }
        }
      }
      if (stopError) throw stopError;
    },
  };
  return wrapper;
}

function safeTranscriptValue(value) {
  if (value === undefined || value === null) return null;
  try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
}

function normalizeTranscriptToolEvent(ev) {
  if (!ev || typeof ev !== "object") return null;
  const out = {
    type: typeof ev.type === "string" ? ev.type : null,
    callId: ev.callId ?? null,
    toolName: ev.toolName ?? null,
  };
  if (ev.args !== undefined && ev.args !== null) out.args = safeTranscriptValue(ev.args);
  if (ev.resultText !== undefined && ev.resultText !== null) out.resultText = String(ev.resultText);
  if (typeof ev.isError === "boolean") out.isError = ev.isError;
  return out;
}

export function extractObservedTokens(usage) {
  if (!usage || typeof usage !== "object") return null;
  for (const key of ["totalTokens", "total_tokens", "tokens"]) {
    const raw = usage[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  let sum = 0;
  let any = false;
  for (const key of ["inputTokens", "outputTokens", "input_tokens", "output_tokens"]) {
    const raw = usage[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) {
      sum += n;
      any = true;
    }
  }
  return any ? Math.round(sum) : null;
}

export function extractObservedCostUsd(cost) {
  if (typeof cost === "number") return Number.isFinite(cost) && cost >= 0 ? cost : null;
  if (typeof cost === "string" && cost.trim() && Number.isFinite(Number(cost)) && Number(cost) >= 0) return Number(cost);
  if (!cost || typeof cost !== "object") return null;
  const currency = typeof cost.currency === "string" ? cost.currency.trim().toUpperCase() : "";
  for (const key of ["usd", "usdAmount", "usd_amount", "costUsd", "cost_usd"]) {
    const raw = cost[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  if (currency && currency !== "USD") return null;
  for (const key of ["amount", "total"]) {
    const raw = cost[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

/** Accumulate observed per-turn outcome/cost metrics onto one ability spawn
 *  execution. Metrics missing from a turn stay null rather than being invented. */
export function createAbilityOutcomeTracker({ executionId, env = process.env, record = recordAbilityExecutionOutcome } = {}) {
  if (!executionId) return null;
  const state = { turnCount: 0, durationMs: 0, tokens: null, costUsd: null, outcome: "success", error: null, finishedAt: null };
  return (entry) => {
    state.turnCount += 1;
    const duration = Number(entry?.durationMs);
    if (Number.isFinite(duration) && duration >= 0) state.durationMs += duration;
    const turnTokens = extractObservedTokens(entry?.usage);
    if (turnTokens !== null) state.tokens = (state.tokens ?? 0) + turnTokens;
    const turnCost = extractObservedCostUsd(entry?.cost ?? entry?.usage?.cost);
    if (turnCost !== null) state.costUsd = Number(((state.costUsd ?? 0) + turnCost).toFixed(6));
    state.outcome = entry?.error ? "failed" : entry?.cancelled ? "cancelled" : "success";
    state.error = entry?.error ?? null;
    state.finishedAt = entry?.endedAt != null && Number.isFinite(entry.endedAt) ? new Date(entry.endedAt).toISOString() : null;
    record({ executionId, env, ...state });
  };
}

/**
 * Persist one `transcript` work record per real session turn (append-only in
 * the shared work store): actual prompt sent to the harness, final response,
 * stop reason, observed usage/context/cost, model, ability spawn execution id,
 * and normalized tool_call/tool_result events from the adapter's onEvent lane.
 * Observation is non-load-bearing: a failed transcript append never fails the
 * turn, and no missing metric is invented.
 */
function attachWorkTranscript(session, {
  store = null,
  taskId = null,
  space = null,
  node = null,
  sessionId = null,
  sessionKey = null,
  harness = null,
  model = null,
  attempt = 1,
  executionId = null,
  mountId = null,
  abilityDigest = null,
  surface = null,
  role = null,
  buildSha = null,
  builtAt = null,
  promptRenderer = null,
  runtimeAssemblyId = null,
  runtimeAssemblyDigest = null,
  systemPromptDigest = null,
  systemPromptChars = null,
  onError = null,
  onTurnComplete = null,
} = {}) {
  if (!store || typeof store.append !== "function" || !session || typeof session.turn !== "function") return session;
  let turnIndex = 0;
  return {
    ...session,
    async turn(prompt, options = {}) {
      const promptText = String(prompt ?? "");
      const startedAt = Date.now();
      const toolEvents = [];
      const originalOnEvent = typeof options?.onEvent === "function" ? options.onEvent : null;
      const turnOptions = {
        ...(options && typeof options === "object" ? options : {}),
        onEvent: (ev) => {
          try {
            const normalized = normalizeTranscriptToolEvent(ev);
            if (normalized) toolEvents.push(normalized);
          } catch { /* observation never load-bearing */ }
          try { originalOnEvent?.(ev); } catch { /* observation never load-bearing */ }
        },
      };
      turnIndex += 1;
      let raw = null;
      let thrown = null;
      try {
        raw = await session.turn(promptText, turnOptions);
      } catch (err) {
        thrown = err;
      }
      const endedAt = Date.now();
      const resultObj = raw && typeof raw === "object" ? raw : { text: raw };
      const response = typeof resultObj.text === "string"
        ? resultObj.text
        : resultObj.text == null ? "" : String(resultObj.text);
      const entry = {
        schema: "work-transcript/1",
        taskId,
        space,
        node,
        sessionId,
        sessionKey,
        executionId,
        mountId,
        abilityDigest,
        surface,
        role,
        buildSha,
        builtAt,
        promptRenderer,
        runtimeAssemblyId,
        runtimeAssemblyDigest,
        systemPromptDigest,
        systemPromptChars,
        harness,
        model: resultObj.model ?? model ?? null,
        attempt,
        turnIndex,
        at: startedAt,
        startedAt,
        endedAt,
        durationMs: Math.max(0, endedAt - startedAt),
        prompt: promptText,
        promptChars: promptText.length,
        response,
        responseChars: response.length,
        stopReason: resultObj.stopReason ?? null,
        usage: safeTranscriptValue(resultObj.usage),
        contextWindow: safeTranscriptValue(resultObj.contextWindow),
        cost: safeTranscriptValue(resultObj.cost),
        cancelled: resultObj.cancelled === true,
        resumed: typeof resultObj.resumed === "string" ? resultObj.resumed : null,
        resumeDegraded: resultObj.resumeDegraded === true,
        toolEvents,
        toolEventCount: toolEvents.length,
        error: thrown ? (thrown?.message || String(thrown)) : null,
        errorCode: thrown?.code ?? null,
      };
      try {
        store.append("transcript", entry);
      } catch (err) {
        // Transcript persistence is observational (never fail the turn), but
        // append failures must be visible: emit an explicit gap signal and
        // let the caller opt into its own hook (bench export reports missing
        // transcripts as unavailable rather than fabricating rows).
        try { if (typeof onError === "function") onError(err, entry); } catch { /* best-effort */ }
        try {
          process.stderr.write(
            `[facet-work] transcript append failed task=${taskId ?? "?"} turn=${turnIndex}: ${err?.message || String(err)}\n`,
          );
        } catch { /* best-effort */ }
      }
      try {
        if (typeof onTurnComplete === "function") onTurnComplete(entry);
      } catch { /* outcome observation never load-bearing */ }
      if (thrown) throw thrown;
      return raw;
    },
  };
}

/**
 * Open a real ACP session for one work task:
 *   session.turn(prompt, { taskId }) → { text, stopReason, usage }
 *   session.stop() always called by createSessionHarnessExecutor.
 *
 * Never fabricates a session: no resolvable ACP agent throws.
 */
export async function openWorkHarnessSession(task, opts = {}) {
  const env = opts.env ?? process.env;
  const transcriptRuntimeInfo = resolveRuntimeInfo({ env });
  const cardInput = task?.card?.input && typeof task.card.input === "object" ? task.card.input : {};
  const cardCwd = typeof cardInput.cwd === "string" && cardInput.cwd.trim() ? cardInput.cwd.trim() : null;
  const cliCwd = typeof opts.cliCwd === "string" && opts.cliCwd.trim() ? opts.cliCwd.trim() : null;
  if (cardCwd && !path.isAbsolute(cardCwd)) {
    throw workError("INVALID_CWD", `card input.cwd must be an absolute path (got '${cardCwd}')`);
  }
  if (cliCwd && !path.isAbsolute(cliCwd)) {
    throw workError("INVALID_CWD", `--cwd must be an absolute path (got '${cliCwd}')`);
  }
  let specCwd = null;
  const rawSpec = env?.[WORK_ACP_SPEC_ENV];
  if (typeof rawSpec === "string" && rawSpec.trim()) {
    specCwd = parseWorkAcpSpec(rawSpec).cwd ?? null;
  }
  const cwd = cardCwd ?? cliCwd ?? specCwd ?? (opts.cwd || process.cwd());
  if (!path.isAbsolute(cwd)) {
    throw workError("INVALID_CWD", `work session cwd must be an absolute path (got '${cwd}')`);
  }

  const cardHarness = typeof cardInput.harness === "string" && cardInput.harness.trim() ? cardInput.harness.trim() : null;
  const cliHarness = typeof opts.cliHarness === "string" && opts.cliHarness.trim() ? opts.cliHarness.trim() : null;
  const requested = cardHarness ?? cliHarness ?? null;
  const model = typeof cardInput.model === "string" && cardInput.model.trim() ? cardInput.model.trim() : null;
  // The card's `allowed_harnesses` is binding: an empty list means "any
  // resolvable harness"; a non-empty list means ONLY harnesses named there may
  // execute this card. Never fall back to an arbitrary default outside it.
  const allowedHarnesses = normalizeAllowedHarnesses(task?.card?.allowed_harnesses);

  const agent = await resolveWorkAcpAgent({ cwd, explicitHarness: requested, model, env, config: opts.config, allowedHarnesses });
  if (!agent) {
    throw workError("NO_EXECUTOR", `no ACP agent available for work task '${task?.id ?? "?"}'`);
  }
  if (allowedHarnesses.length > 0 && !allowedHarnesses.includes(agent.harness)) {
    throw harnessNotAllowed(agent.harness, allowedHarnesses, { source: agent.origin ?? agent.source ?? "resolved" });
  }
  const credential = await workCredentialFor(agent, { env, acp: opts.acp ?? null });

  // pack + role context is OPTIONAL: a plain harness card must send exactly the
  // session/new it sent before this change (no `_meta.systemPrompt.append`, no
  // MCP rows beyond what the agent itself brings). A duty card names a pack and
  // the resolved role rides that pack's persona — same assembly as `facet chat`.
  const packRef = nonEmptyString(opts.pack) ?? nonEmptyString(cardInput.pack);
  const roleId = nonEmptyString(opts.agent) ?? nonEmptyString(opts.role);
  const packContext = packRef
    ? await buildPackSessionContext({
      packRef,
      agentId: roleId,
      harness: agent.harness,
      cwd,
      base: opts.base ?? null,
      tools: opts.packTools ?? opts.acp ?? null,
      // The CLI path injects ACP helpers ⇒ facet.js is mid-evaluation ⇒ never
      // import it back (see packHelpers). Direct callers get the import.
      allowImport: !opts.acp,
      mcpKey: Object.hasOwn(opts, "mcpKey") ? opts.mcpKey : undefined,
      env,
    })
    : null;
  if (packContext?.mcpPlan?.mode === "unavailable") {
    // Declared MCP that cannot be carried must be refused BEFORE session/new —
    // never a silent "no MCP" session the prompt described as connected (the
    // same contract facet chat enforces).
    throw workError(
      "ACP_MCP_UNAVAILABLE",
      `ACP_MCP_UNAVAILABLE: harness=${agent.harness} declared=${packContext.mcpPlan.declared ?? 0} reason=${packContext.mcpPlan.reason ?? "unavailable"} — session not opened`,
    );
  }

  // Focused capability context: when the card carries an assembled
  // capability-set/1 snapshot, build the selected-only prompt and hand it to
  // the ACP session (meta systemPrompt for claude/acp; promptPrefix for
  // harnesses that ignore ACP systemPrompt meta, applied by the executor).
  let capabilityContext = null;
  let systemPrompt = null;
  let mcpPlan = null;
  if (env?.FACET_WORK_CAPSET_CONTEXT !== "0") {
    const built = buildCapabilityContext({
      capabilitySet: task?.card?.capabilitySet,
      packsDir: opts.packsDir ?? null,
      env,
      cwd,
      verificationCalibrations: task?.card?.verificationCalibrations ?? [],
    });
    if (built) {
      capabilityContext = built.mounted;
      systemPrompt = built.systemPrompt;
      if (Array.isArray(capabilityContext.mcp) && capabilityContext.mcp.length > 0) {
        mcpPlan = buildWorkMcpPlan({
          capabilitySet: task.card.capabilitySet,
          packsDir: capabilityContext.packsDir,
          harness: agent.harness,
          env,
          cwd,
          ...(Object.hasOwn(opts, "mcpKey") ? { key: opts.mcpKey } : {}),
          ...(opts.mcpBridge !== undefined ? { bridge: opts.mcpBridge } : {}),
          ...(opts.mcpOperatorConfig ? { operatorConfig: opts.mcpOperatorConfig } : {}),
          ...(opts.mcpCatalogFile ? { catalogFile: opts.mcpCatalogFile } : {}),
        });
        capabilityContext.mcpWiring = summarizeWorkMcpPlan(mcpPlan);
        const wiringSection = mcpWiringPromptSection(mcpPlan);
        if (wiringSection) {
          systemPrompt = `${systemPrompt}\n\n${wiringSection}`;
          capabilityContext.promptChars = systemPrompt.length;
        }
      }
    }
  }
  // Ability layer (spawn runtime): a card may bind abilityRefs directly, or a
  // pack may declare abilityRefs on its latest manifest — the runtime resolves
  // them at spawn time so ability updates land without a pack version bump.
  let abilityContext = null;
  if (env?.FACET_WORK_ABILITY_CONTEXT !== "0") {
    const cardAbilityRefs = Array.isArray(task?.card?.abilityRefs)
      ? task.card.abilityRefs
      : Array.isArray(cardInput.abilityRefs) ? cardInput.abilityRefs : null;
    const packAbilityRefs = Array.isArray(packContext?.pack?.abilityRefs) && packContext.pack.abilityRefs.length
      ? packContext.pack.abilityRefs
      : null;
    const explicitPackId = nonEmptyString(cardInput.packId) ?? nonEmptyString(task?.card?.packId) ?? null;
    const effectiveRefs = cardAbilityRefs?.length ? cardAbilityRefs : packAbilityRefs;
    if (effectiveRefs?.length || explicitPackId) {
      const resolved = resolveAbilityRuntime({
        refs: effectiveRefs?.length ? effectiveRefs : null,
        packId: effectiveRefs?.length ? null : explicitPackId,
        agentId: task?.id ?? task?.taskId ?? null,
        mode: "spawn",
        record: true,
        env,
      });
      if (resolved.ok && resolved.snapshot) {
        const declarations = abilityContractDeclarations(resolved.snapshot);
        let abilityMcpPlan = null;
        if (declarations.mcpServers.length > 0) {
          abilityMcpPlan = buildWorkMcpPlan({
            capabilitySet: {
              selected: declarations.mcpServers.map((server) => ({
                kind: "mcp",
                pack: "ability",
                ref: server.registryName,
                id: `ability:mcp.${server.registryName}`,
              })),
            },
            packsDir: null,
            harness: agent.harness,
            env,
            cwd,
            ...(Object.hasOwn(opts, "mcpKey") ? { key: opts.mcpKey } : {}),
            ...(opts.mcpBridge !== undefined ? { bridge: opts.mcpBridge } : {}),
            ...(opts.mcpOperatorConfig ? { operatorConfig: opts.mcpOperatorConfig } : {}),
            ...(opts.mcpCatalogFile ? { catalogFile: opts.mcpCatalogFile } : {}),
          });
          mcpPlan = mergeWorkMcpPlans(mcpPlan, abilityMcpPlan);
          if (capabilityContext) capabilityContext.mcpWiring = summarizeWorkMcpPlan(mcpPlan) ?? capabilityContext.mcpWiring;
        }
        const cardPermissions = Array.isArray(task?.card?.grantedPermissions) ? task.card.grantedPermissions : null;
        const envPermissions = typeof env?.FACET_ABILITY_GRANTED_PERMISSIONS === "string" && env.FACET_ABILITY_GRANTED_PERMISSIONS.trim()
          ? env.FACET_ABILITY_GRANTED_PERMISSIONS.split(",").map((item) => item.trim()).filter(Boolean)
          : null;
        const spawnAgentId = task?.id ?? task?.taskId ?? null;
        const spawnPackId = explicitPackId ?? packContext?.pack?.id ?? (typeof packContext?.packId === "string" ? packContext.packId : null) ?? null;
        const storedPermissions = resolveAbilityGrantedPermissions({ agentId: spawnAgentId, packId: spawnPackId, env });
        const grantedPermissions = cardPermissions ?? storedPermissions ?? envPermissions;
        const grantedPermissionsSource = cardPermissions ? "record" : storedPermissions ? "grant" : envPermissions ? "env" : "none";
        const contract = evaluateAbilityContract(resolved.snapshot, {
          mcpPlan,
          grantedPermissions,
        });
        const contractSummary = summarizeAbilityContract(contract);
        const contractMeta = contractSummary
          ? { ...contractSummary, grantedPermissionsSource }
          : { grantedPermissionsSource };
        const mountedForEvent = Array.isArray(resolved.snapshot?.abilities)
          ? resolved.snapshot.abilities.map((entry) => ({ id: entry.id, version: entry.version }))
          : [];
        const contractEventBase = {
          mountId: resolved.mountId,
          agentId: spawnAgentId,
          taskId: spawnAgentId,
          sessionId: typeof opts.sessionKey === "string" ? opts.sessionKey : null,
          harness: agent.harness,
          mode: "spawn",
          digest: resolved.snapshot.digest,
          abilities: mountedForEvent,
          contract: contractMeta,
          violations: contract.violations,
        };
        if (!contract.ok) {
          const detail = contract.violations.map((violation) => violation.message || violation.code).join("; ");
          recordAbilityContractEvent({ ...contractEventBase, ok: false, error: `ABILITY_CONTRACT_VIOLATION: ${detail}`, env });
          throw workError(
            "ABILITY_CONTRACT_VIOLATION",
            `ABILITY_CONTRACT_VIOLATION: ${detail} — session not opened`,
            { violations: contract.violations },
          );
        }
        const contractEvent = recordAbilityContractEvent({ ...contractEventBase, ok: true, error: null, env });
        const ctx = abilityPromptContext(resolved.snapshot, { budgetChars: 16000, contract });
        abilityContext = {
          mountId: resolved.mountId,
          digest: resolved.snapshot.digest,
          abilities: ctx.mounted,
          promptRenderer: ctx.rendererVersion,
          contract: contractMeta,
          ...(contractEvent?.ok && contractEvent.event?.id ? { contractEventId: contractEvent.event.id } : {}),
        };
        if (ctx.prompt) {
          systemPrompt = systemPrompt ? `${systemPrompt}\n\n${ctx.prompt}` : ctx.prompt;
          if (capabilityContext) capabilityContext.promptChars = systemPrompt.length;
        }
      } else if (effectiveRefs?.length) {
        abilityContext = { error: resolved.error || "ability resolve failed", code: resolved.code || null };
      } else {
        abilityContext = { skipped: true, reason: resolved.error || resolved.code || "pack has no abilityRefs" };
      }
    }
  }
  // Platform obligations (永忆 fd-memory + 知库 library) are the platform-default
  // MCP rows for every ACP session. Pack sessions already get them via
  // packMcpPlan (buildPackSessionContext); plain harness cards and capability-set
  // cards did not — on a multi-machine work node that meant a session could
  // never reach abilities living on another machine, even with an ability
  // endpoint registry in place. Same single source (resolvePlatformObligations),
  // same harness transport table; merged into the one plan sent to session/new.
  let platformObligationPlan = null;
  if (!packContext && env?.FACET_WORK_PLATFORM_OBLIGATIONS !== "0") {
    const acpBin = typeof env?.FACET_ACP_BIN === "string" ? env.FACET_ACP_BIN : "";
    const cdpBridge = /acp-cdp-bridge/i.test(path.basename(acpBin));
    platformObligationPlan = buildPlatformObligationsPlan({
      harness: agent.harness,
      env,
      cwd,
      cdpBridge,
      ...(opts.mcpBridge !== undefined ? { bridge: opts.mcpBridge } : {}),
    });
    mcpPlan = mergeWorkMcpPlans(mcpPlan, platformObligationPlan);
    if (capabilityContext) capabilityContext.mcpWiring = summarizeWorkMcpPlan(mcpPlan) ?? capabilityContext.mcpWiring;
  }
  const narrativePack = await resolveNarrativeContextForTask(task, { env, opts, harness: agent.harness });
  const narrativePromptSection = narrativePack ? buildNarrativeHarnessPromptSection(narrativePack) : "";
  if (narrativePromptSection) {
    systemPrompt = systemPrompt ? `${systemPrompt}\n\n${narrativePromptSection}` : narrativePromptSection;
    if (capabilityContext) capabilityContext.promptChars = systemPrompt.length;
  }
  const harnessMemory = await resolveHarnessMemoryContextForTask(task, { env, opts, harness: agent.harness, narrativePack });
  if (harnessMemory?.markdown) {
    systemPrompt = systemPrompt ? `${systemPrompt}\n\n${harnessMemory.markdown}` : harnessMemory.markdown;
    if (capabilityContext) capabilityContext.promptChars = systemPrompt.length;
  }
  const attempt = Math.max(1, Math.floor(Number(opts.attempt) || 1));
  const tenantId = String(cardInput.tenantId ?? env?.FACET_HARNESS_TENANT_ID ?? env?.FACET_COLLAB_TENANT_ID ?? "default").trim() || "default";
  const projectId = String(cardInput.projectId ?? env?.FACET_HARNESS_PROJECT_ID ?? "default").trim() || "default";
  const taskId = task?.id ?? task?.taskId ?? null;
  const baseSessionKey = nonEmptyString(cardInput.sessionKey) ?? nonEmptyString(opts.sessionKey) ?? null;
  let runtimeStore = isRuntimeAuditStore(opts.runtimeAuditStore)
    ? opts.runtimeAuditStore
    : (isRuntimeAuditStore(opts.harnessLayerStore) ? opts.harnessLayerStore : null);
  let ownsRuntimeStore = false;
  if (!runtimeStore && runtimeAuditEnabled(env, opts)) {
    try {
      runtimeStore = createHarnessLayerStore({ env });
      await runtimeStore.ensureSchema();
      ownsRuntimeStore = true;
    } catch {
      runtimeStore = null;
      ownsRuntimeStore = false;
    }
  }
  // Same-goal concurrency: one writer for the base session key; a second
  // concurrent task gets a deterministic fork lane (keyed by task) so it never
  // collides on the base ACP session id. Retries of that task reuse its lane.
  let effectiveSessionKey = baseSessionKey;
  let lease = null;
  let leaseMeta = null;
  if (runtimeStore && baseSessionKey) {
    const holder = `task:${taskId ?? baseSessionKey}`;
    try {
      const baseRes = await runtimeStore.acquireRuntimeLease({
        tenantId,
        projectId,
        sessionKey: baseSessionKey,
        harness: agent.harness,
        holder,
        ttlMs: 900_000,
      });
      if (baseRes.acquired) {
        lease = { sessionKey: baseSessionKey, holder };
        leaseMeta = { baseKey: baseSessionKey, effectiveKey: baseSessionKey, lane: "base", acquired: true, holder };
      } else {
        const laneSuffix = shortHash({ sessionKey: baseSessionKey, taskId: taskId ?? "no-task", harness: agent.harness }).slice(0, 8);
        const forkKey = `${baseSessionKey}#lane-${laneSuffix}`;
        const forkRes = await runtimeStore.acquireRuntimeLease({
          tenantId,
          projectId,
          sessionKey: forkKey,
          harness: agent.harness,
          holder,
          ttlMs: 900_000,
        });
        effectiveSessionKey = forkKey;
        if (forkRes.acquired) lease = { sessionKey: forkKey, holder };
        leaseMeta = {
          baseKey: baseSessionKey,
          effectiveKey: forkKey,
          lane: "fork",
          acquired: forkRes.acquired === true,
          contendedBy: baseRes.lease?.holder ?? null,
          holder,
        };
      }
    } catch (err) {
      leaseMeta = { baseKey: baseSessionKey, effectiveKey: baseSessionKey, lane: "base", acquired: false, holder, error: err?.message || String(err) };
    }
  }
  const sessionKey = effectiveSessionKey;
  const stableSessionId = sessionKey
    ? `facet-goal-${sessionKey.replace(/[^A-Za-z0-9._:-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48)}-${agent.harness}`
    : null;
  const sessionId = stableSessionId ?? `facet-work-${task?.id ?? "task"}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const cleanupRuntimeStore = async () => {
    if (runtimeStore && lease) {
      try {
        await runtimeStore.releaseRuntimeLease({ tenantId, projectId, sessionKey: lease.sessionKey, harness: agent.harness, holder: lease.holder });
      } catch { /* best-effort */ }
    }
    if (ownsRuntimeStore && runtimeStore) {
      try { await runtimeStore.close(); } catch { /* best-effort */ }
    }
  };
  let ledgerCapabilities = null;
  let priorCheckpoint = null;
  if (runtimeStore) {
    try { ledgerCapabilities = await runtimeStore.listCapabilities({ tenantId, limit: 500 }); } catch { ledgerCapabilities = null; }
    if (sessionKey) {
      try { priorCheckpoint = await runtimeStore.getRuntimeCheckpoint({ tenantId, projectId, sessionKey, harness: agent.harness }); } catch { priorCheckpoint = null; }
    }
  }

  // Persistent capability layer + persistent memory layer → ephemeral runtime
  // assembly. The capability snapshot comes from the card (or the goal card's
  // prebuilt assembly); the memory layer is the live harness memory pack just
  // resolved for this harness/scope. A tampered snapshot, an unready ledger
  // binding, or a cwd escaping the workspace fails closed here.
  let runtimeAssembly = null;
  const baseAssembly = task?.card?.input?.runtimeAssembly && typeof task.card.input.runtimeAssembly === "object"
    ? task.card.input.runtimeAssembly
    : null;
  const capForAssembly = task?.card?.capabilitySet ?? baseAssembly?.capabilitySet ?? null;
  const changeId = cardInput.changeId ?? task?.card?.input?.goalLoop?.changeId ?? null;
  if (capForAssembly) {
    try {
      const boundaryBase = { ...(baseAssembly?.runtime?.boundary ?? {}) };
      delete boundaryBase.enforcement;
      const secretRefs = [...new Set([
        ...(Array.isArray(boundaryBase.secretRefs) ? boundaryBase.secretRefs : []),
        ...String(env?.FACET_SANDBOX_SECRET_REFS ?? "").split(",").map((x) => x.trim()).filter(Boolean),
      ])];
      const workspaceRoot = nonEmptyString(cardInput.workspaceRoot) ?? cwd;
      runtimeAssembly = buildRuntimeAssembly({
        goal: capForAssembly.goal,
        role: baseAssembly?.role ?? capForAssembly.role ?? null,
        capabilitySet: capForAssembly,
        memory: harnessMemory?.pack ?? baseAssembly?.memoryPack ?? null,
        session: {
          key: sessionKey ?? baseAssembly?.runtime?.session?.key ?? null,
          resumable: true,
          maxAttempts: Number(cardInput.harnessRetry?.maxAttempts) || 7,
        },
        sandbox: {
          ...boundaryBase,
          cwd,
          workspaceRoot,
          ...(secretRefs.length ? { secretRefs } : {}),
          ...(env?.FACET_SANDBOX_OS === "0" ? { allowOsSandbox: false } : {}),
        },
        ledgerCapabilities,
        requireLedgerReady: env?.FACET_RUNTIME_REQUIRE_LEDGER === "1",
        checkpoint: priorCheckpoint,
        tenantId,
        projectId,
        taskId,
        changeId,
      });
      if (runtimeStore) await runtimeStore.saveRuntimeAssembly(runtimeAssembly, { tenantId, projectId });
    } catch (err) {
      await cleanupRuntimeStore();
      throw workError(
        err?.code ?? "RUNTIME_ASSEMBLY_INVALID",
        `RUNTIME_ASSEMBLY_INVALID: ${err?.message ?? String(err)} — session not opened`,
      );
    }
    const runtimeMarkdown = env?.FACET_WORK_CAPSET_CONTEXT !== "0" ? renderRuntimeAssemblyMarkdown(runtimeAssembly) : "";
    if (runtimeMarkdown) {
      systemPrompt = systemPrompt ? `${systemPrompt}\n\n${runtimeMarkdown}` : runtimeMarkdown;
      if (capabilityContext) capabilityContext.promptChars = systemPrompt.length;
    }
    const checkpointMarkdown = priorCheckpoint ? renderRuntimeCheckpointMarkdown(priorCheckpoint) : "";
    if (checkpointMarkdown) {
      systemPrompt = systemPrompt ? `${systemPrompt}\n\n${checkpointMarkdown}` : checkpointMarkdown;
      if (capabilityContext) capabilityContext.promptChars = systemPrompt.length;
    }
  }
  const narrativeContextRef = narrativePack ? contextPackRef(narrativePack) : null;
  const { openAcpSession } = await facetHelpers(opts.acp ?? null);
  // A card may carry BOTH a pack/role context (duty cards) and a capability-set
  // snapshot (goal/capset cards). Keep both in session/new; for harnesses that
  // ignore `_meta.systemPrompt.append`, deliver the pack persona via the session
  // wrapper and the capability prompt via `promptPrefix` (kernel executor), so
  // neither channel double-prepends the other.
  const packPersonaPrompt = packContext?.systemPrompt ?? null;
  const combinedSystemPrompt = [packPersonaPrompt, systemPrompt]
    .filter((part) => typeof part === "string" && part.trim())
    .join("\n\n") || null;
  const mcpRows = [];
  const seenMcp = new Set();
  for (const row of [...(packContext?.mcpPlan?.rows ?? []), ...(mcpPlan?.rows ?? [])]) {
    if (!row || typeof row !== "object") continue;
    const key = typeof row.name === "string" && row.name ? `name:${row.name}` : `json:${JSON.stringify(row)}`;
    if (seenMcp.has(key)) continue;
    seenMcp.add(key);
    mcpRows.push(row);
  }
  // Session-assembly audit line (ability-endpoint-registry): one stderr line per
  // opened session saying which MCP rows ride session/new and why (registry
  // source, wired/skipped obligations). No secrets: row names, registry path
  // and reasons only. It exists because a machine-only failure ("tools not
  // found" with an empty session) is otherwise unattributable after the fact.
  try {
    process.stderr.write(`[work-session-mcp] ${JSON.stringify({
      at: new Date().toISOString(),
      taskId: task?.id ?? null,
      harness: agent.harness ?? null,
      pack: Boolean(packContext),
      rows: mcpRows.map((r) => r?.name ?? null),
      platformMcp: platformObligationPlan
        ? {
          mode: platformObligationPlan.mode,
          reason: platformObligationPlan.reason ?? null,
          rows: (platformObligationPlan.rows ?? []).map((r) => r?.name ?? null),
          wired: platformObligationPlan.obligations?.wired ?? [],
          skipped: platformObligationPlan.obligations?.skipped ?? [],
          endpointRegistry: platformObligationPlan.obligations?.endpointRegistry ?? null,
        }
        : null,
      acpBin: typeof env?.FACET_ACP_BIN === "string" ? path.basename(env.FACET_ACP_BIN) : null,
      obligationsEnv: env?.FACET_MCP_OBLIGATIONS ?? null,
      platformObligationsEnv: env?.FACET_WORK_PLATFORM_OBLIGATIONS ?? null,
    })}\n`);
  } catch { /* diag must never break the turn */ }
  let opened = null;
  try {
    opened = await openAcpSession({
      work: cwd,
      credential,
      model,
      sessionId,
      harness: agent.harness,
      agent,
      ...(combinedSystemPrompt ? { systemPrompt: combinedSystemPrompt } : {}),
      ...(mcpRows.length ? { mcpServers: mcpRows } : {}),
      ...(runtimeAssembly
        ? {
          sandbox: {
            boundary: runtimeAssembly.runtime.boundary,
            workspaceRoot: cwd,
            ...(env?.FACET_SANDBOX_OS === "0" ? { allowOsSandbox: false } : {}),
          },
        }
        : {}),
    });
  } catch (err) {
    await cleanupRuntimeStore();
    throw err;
  }
  if (!opened) {
    await cleanupRuntimeStore();
    throw workError("NO_EXECUTOR", `no ACP agent available for harness '${agent.harness}'`);
  }
  const runtimeAssemblyForAudit = runtimeAssembly
    ? {
      ...runtimeAssemblySummary(runtimeAssembly),
      ...(opened.sandboxEnforcement || runtimeAssembly.runtime?.boundary?.enforcement
        ? { sandboxEnforcement: opened.sandboxEnforcement ?? runtimeAssembly.runtime?.boundary?.enforcement }
        : {}),
    }
    : null;
  const promptDigest = combinedSystemPrompt
    ? createHash("sha256").update(combinedSystemPrompt).digest("hex")
    : null;
  // Ability training snapshot: record the immutable execution-level evidence
  // (mount digests + effective runtime assembly + task/session ids) at spawn.
  // Ordinary work sessions have no ability mount, but they are still spawn
  // executions and must produce outcome-labelled rows for decision models.
  // Ability ids stay a multi-valued feature; never assume a 1:1 binding.
  if (env?.FACET_WORK_ABILITY_EXECUTION_SNAPSHOT !== "0") {
    const hasAbilityMount = Boolean(abilityContext?.mountId);
    const snapshotMountId = abilityContext?.mountId ?? NO_ABILITY_MOUNT_ID;
    const mcpNames = mcpRows
      .map((row) => (typeof row?.name === "string" && row.name ? row.name : null))
      .filter(Boolean);
    const abilityExecution = recordAbilitySpawnExecution({
      mountId: snapshotMountId,
      agentId: taskId,
      taskId,
      sessionId: opened.sessionId,
      harness: agent.harness,
      model: model || null,
      mode: "spawn",
      runtime: {
        schema: "spawn-runtime/1",
        harness: agent.harness,
        model: model || null,
        ...(hasAbilityMount ? {} : { abilityMount: "none" }),
        promptDigest,
        promptChars: combinedSystemPrompt ? combinedSystemPrompt.length : 0,
        promptText: combinedSystemPrompt ?? null,
        promptDelivery: combinedSystemPrompt
          ? (ACP_HONORS_META_SYSTEM_PROMPT.has(agent.harness) ? "meta_system_prompt" : "prompt_prefix")
          : "none",
        abilityPromptRenderer: abilityContext?.promptRenderer ?? null,
        mcpServers: mcpNames,
        mcpCount: mcpRows.length,
        pack: packContext?.pack
          ? {
            id: packContext.pack.id ?? null,
            name: packContext.pack.name ?? null,
            version: packContext.pack.version ?? null,
            role: roleId ?? null,
          }
          : null,
        capabilitySetDigest: capForAssembly?.digest ?? null,
        runtimeAssemblyDigest: runtimeAssemblyForAudit?.digest ?? null,
        sandboxEnforcement: runtimeAssemblyForAudit?.sandboxEnforcement ?? null,
        tenantId,
        projectId,
        lease: leaseMeta ? { lane: leaseMeta.lane, acquired: leaseMeta.acquired === true } : null,
        attempt,
      },
      task: {
        id: taskId,
        title: task?.card?.title ?? task?.title ?? null,
        changeId,
        packRef: packRef ?? null,
        roleId: roleId ?? null,
      },
      env,
    });
    if (abilityExecution?.ok && abilityExecution.execution?.executionId) {
      abilityContext = { ...(abilityContext || {}), executionId: abilityExecution.execution.executionId };
    } else if (!abilityExecution?.ok) {
      abilityContext = { ...(abilityContext || {}), executionError: abilityExecution?.error || "execution snapshot failed" };
    }
  }
  const runtimeUnboundProposals = runtimeAssembly
    ? extractUnboundCapabilityProposals(runtimeAssembly, { changeId, taskId, sessionId: opened.sessionId })
    : [];
  const runtimeMemoryEntryIds = (harnessMemory?.pack?.citations ?? []).map((c) => c.entryId).filter(Boolean);
  const runtimeMemoryScope = harnessMemory?.pack?.address?.scope
    ?? cardInput.memoryScope
    ?? opts.memoryScope
    ?? (taskId ? `task:${taskId}` : narrativePack?.narrativeId ? `task:${narrativePack.narrativeId}` : "project");
  const runtimeRole = opts.role ?? cardInput.role ?? null;
  const runtimeAgentId = opts.agent ?? roleId ?? null;
  const runtimeAudit = (runtimeStore || runtimeAssembly)
    ? {
      assemblyId: runtimeAssembly?.assemblyId ?? null,
      digest: runtimeAssembly?.digest ?? null,
      sessionKey: sessionKey ?? null,
      sessionId: opened.sessionId,
      harness: agent.harness,
      attempt,
      ledger: runtimeAssemblyForAudit?.ledger ?? null,
      unboundProposals: runtimeUnboundProposals.length,
      memoryEntries: runtimeMemoryEntryIds.length,
      sandboxEnforcement: runtimeAssemblyForAudit?.sandboxEnforcement ?? null,
      lease: leaseMeta,
      checkpointAttached: Boolean(priorCheckpoint),
      degradedResumeFallback: Boolean(priorCheckpoint),
    }
    : null;
  const promptPrefix = systemPrompt && !ACP_HONORS_META_SYSTEM_PROMPT.has(agent.harness) ? systemPrompt : null;
  const abilityOutcomeTracker = abilityContext?.executionId
    ? createAbilityOutcomeTracker({ executionId: abilityContext.executionId, env })
    : null;
  const transcriptSession = env?.FACET_WORK_TRANSCRIPT_RECORD === "0"
    ? opened.session
    : attachWorkTranscript(opened.session, {
      store: opts.workStore ?? null,
      taskId,
      space: opts.workSpace ?? null,
      node: opts.workNode ?? null,
      sessionId: opened.sessionId,
      sessionKey,
      harness: agent.harness,
      model: model || null,
      attempt,
      executionId: abilityContext?.executionId ?? null,
      mountId: abilityContext?.mountId ?? null,
      abilityDigest: abilityContext?.digest ?? null,
      surface: opts.workSurface ?? null,
      role: runtimeRole,
      buildSha: transcriptRuntimeInfo.buildSha ?? null,
      builtAt: transcriptRuntimeInfo.builtAt ?? null,
      promptRenderer: abilityContext?.promptRenderer ?? null,
      runtimeAssemblyId: runtimeAssembly?.assemblyId ?? null,
      runtimeAssemblyDigest: runtimeAssembly?.digest ?? null,
      systemPromptDigest: promptDigest,
      systemPromptChars: combinedSystemPrompt ? combinedSystemPrompt.length : 0,
      onError: typeof opts.onTranscriptError === "function" ? opts.onTranscriptError : null,
      onTurnComplete: abilityOutcomeTracker,
    });
  const baseSession = deliverPackPersona(transcriptSession, {
    systemPrompt: packPersonaPrompt,
    harness: agent.harness,
  });
  const wrappedSession = attachRuntimeLifecycle(baseSession, {
    store: runtimeStore,
    ownsStore: ownsRuntimeStore,
    tenantId,
    projectId,
    goal: runtimeAssembly?.goal ?? capForAssembly?.goal ?? null,
    taskId,
    changeId,
    assemblyId: runtimeAssembly?.assemblyId ?? null,
    sessionKey: sessionKey ?? null,
    sessionId: opened.sessionId,
    harness: agent.harness,
    attempt,
    lease,
    runtimeAssembly: runtimeAssemblyForAudit,
    unboundProposals: runtimeUnboundProposals,
    memoryScope: runtimeMemoryScope,
    memoryEntryIds: runtimeMemoryEntryIds,
    role: runtimeRole,
    agentId: runtimeAgentId,
  });
  return {
    session: wrappedSession,
    harness: agent.harness,
    // The directory the session actually runs in. The work kernel copies it
    // into `facts.workspace` so artifact-exists / file-contains assertions can
    // be checked against real files on disk after the turn.
    workspace: cwd,
    agent: opened.agent,
    sessionId: opened.sessionId,
    ...(sessionKey ? { sessionKey } : {}),
    ...(attempt > 1 ? { attempt } : {}),
    ...(leaseMeta ? { sessionLane: leaseMeta.lane, lease: leaseMeta } : {}),
    ...(capabilityContext ? { capabilityContext } : {}),
    ...(abilityContext ? { abilityContext } : {}),
    ...(narrativeContextRef ? { narrativeContext: narrativeContextRef } : {}),
    ...(runtimeAssemblyForAudit ? { runtimeAssembly: runtimeAssemblyForAudit } : {}),
    ...(runtimeAudit ? { runtimeAudit } : {}),
    ...(harnessMemory ? { harnessMemory: harnessMemory.summary } : {}),
    ...(promptPrefix ? { promptPrefix } : {}),
    ...(packContext
      ? {
        pack: packContext.pack,
        systemPrompt: packContext.systemPrompt,
        mcp: {
          mode: packContext.mcpPlan?.mode ?? null,
          declared: packContext.mcpPlan?.declared ?? 0,
          unresolved: packContext.mcpPlan?.unresolved ?? 0,
          rows: (packContext.mcpPlan?.rows ?? []).map((row) => row?.name ?? null).filter(Boolean),
          obligations: packContext.mcpPlan?.obligations ?? { wired: [], skipped: [] },
        },
      }
      : {}),
    // Platform obligations mounted for a session WITHOUT a pack (plain harness /
    // capability-set cards): safe summary only (names + skip reasons + registry
    // source), never headers or tokens.
    ...(platformObligationPlan
      ? {
        platformMcp: {
          mode: platformObligationPlan.mode,
          reason: platformObligationPlan.reason ?? null,
          rows: (platformObligationPlan.rows ?? []).map((row) => row?.name ?? null).filter(Boolean),
          wired: platformObligationPlan.obligations?.wired ?? [],
          skipped: platformObligationPlan.obligations?.skipped ?? [],
          endpointRegistry: platformObligationPlan.obligations?.endpointRegistry ?? null,
        },
      }
      : {}),
  };
}
