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
import { workError } from "../../packages/facet-kernel/src/work.js";
import { buildCapabilityContext } from "../../lib/capability-context.js";
import {
  buildWorkMcpPlan,
  mcpWiringPromptSection,
  summarizeWorkMcpPlan,
} from "./work-mcp.mjs";
import { loadHarnessConfig } from "./harness-config.mjs";

// Mirrors facet.js: claude/acp honor ACP `_meta.systemPrompt.append`; other
// harnesses (doubao verified) ignore it, so the host prepends the focused
// capability prompt to the user prompt text instead.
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

const WORK_ACP_SPEC_ENV = "FACET_WORK_ACP_SPEC";
const WORK_ACP_BIN_ENV = "FACET_ACP_BIN";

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
  for (const item of list) {
    const name = typeof item === "string" ? item.trim() : "";
    if (name && !out.includes(name)) out.push(name);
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

/**
 * Open a real ACP session for one work task:
 *   session.turn(prompt, { taskId }) → { text, stopReason, usage }
 *   session.stop() always called by createSessionHarnessExecutor.
 *
 * Never fabricates a session: no resolvable ACP agent throws.
 */
export async function openWorkHarnessSession(task, opts = {}) {
  const env = opts.env ?? process.env;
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
  const sessionId = `facet-work-${task?.id ?? "task"}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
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
          ...(Object.prototype.hasOwnProperty.call(opts, "mcpKey") ? { key: opts.mcpKey } : {}),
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
  const { openAcpSession } = await facetHelpers(opts.acp ?? null);
  const opened = await openAcpSession({
    work: cwd,
    credential,
    model,
    sessionId,
    harness: agent.harness,
    agent,
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(mcpPlan?.rows?.length ? { mcpServers: mcpPlan.rows } : {}),
  });
  if (!opened) {
    throw workError("NO_EXECUTOR", `no ACP agent available for harness '${agent.harness}'`);
  }
  const promptPrefix = systemPrompt && !ACP_HONORS_META_SYSTEM_PROMPT.has(agent.harness) ? systemPrompt : null;
  return {
    session: opened.session,
    harness: agent.harness,
    agent: opened.agent,
    sessionId: opened.sessionId,
    ...(capabilityContext ? { capabilityContext } : {}),
    ...(promptPrefix ? { promptPrefix } : {}),
  };
}