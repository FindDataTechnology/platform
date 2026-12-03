// Attested Computation substrate (openspec: attested-knowledge).
//
// Execution is a CLOSED registry: a knowledge page selects a registered
// computation and supplies typed inputs; it cannot provide SQL, shell, URLs, or
// JavaScript. The attester re-runs the sanctioned computation and compares a
// canonical digest — deterministic, no LLM. A recognized but unconfigured
// runtime returns `unavailable` and never falls back to page prose.

import crypto from "node:crypto";
import * as knowledge from "./knowledge-store.js";
import { listConcepts } from "./knowledge-store.js";
import { COMPUTATION_RUNTIMES as RUNTIMES, COMPUTATION_SPECS, listComputationSpecs } from "./knowledge-computations.js";
import { daasAllowlist, daasComputations, daasConfig, fetchDaasResult, validateDaasInputs } from "./knowledge-daas.js";

export const COMPUTATION_RUNTIMES = new Set(RUNTIMES);

const RUNNERS = {
  "bundle.concept-count": () => listConcepts({ includeBody: false }).length,
  "bundle.type-count": ({ type }) =>
    listConcepts({ includeBody: false }).filter((c) => c.type === type).length,
  "bundle.trust-count": ({ trust }) =>
    listConcepts({ includeBody: false }).filter((c) => c.trust === trust).length,
  "bundle.link-count": () => getPort().listKnowledgeLinks().filter((l) => l.resolved).length,
};

const REGISTRY = Object.fromEntries(
  Object.entries(COMPUTATION_SPECS).map(([id, spec]) => [id, { ...spec, run: RUNNERS[id] }]),
);

function getPort() {
  return knowledge.getStoragePort();
}

export function listComputations() {
  return [...listComputationSpecs(), ...daasComputations()];
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function digestReceipt({ computation, inputs, result }) {
  return crypto.createHash("sha256").update(canonical({ computation, inputs, result })).digest("hex");
}

function validateInputs(entry, inputs) {
  const out = {};
  for (const [name, spec] of Object.entries(entry.params || {})) {
    const v = inputs?.[name];
    if (v === undefined || v === null || v === "") {
      if (spec.required) throw new Error(`missing required parameter: ${name}`);
      continue;
    }
    if (spec.type === "string" && typeof v !== "string") throw new Error(`parameter ${name} must be a string`);
    if (spec.type === "number" && typeof v !== "number") throw new Error(`parameter ${name} must be a number`);
    if (spec.type === "enum" && !spec.values.includes(v)) throw new Error(`parameter ${name} must be one of ${spec.values.join(", ")}`);
    out[name] = v;
  }
  return out;
}

// Page-declared parameter declarations (OKF `parameters` list) are validated
// against the registry's schema; the page cannot add parameters the registry
// does not know about.
function declaredInputs(concept, supplied) {
  const declared = Array.isArray(concept?.frontmatter?.parameters) ? concept.frontmatter.parameters : [];
  const inputs = { ...(supplied || {}) };
  for (const d of declared) {
    if (!d?.name) continue;
    if (inputs[d.name] === undefined && concept?.frontmatter?.["x-defaults"]?.[d.name] !== undefined) {
      inputs[d.name] = concept.frontmatter["x-defaults"][d.name];
    }
  }
  return inputs;
}

function buildReceipt({ computationId, inputs, result }) {
  return {
    computation: computationId,
    inputs,
    result,
    computed_at: new Date().toISOString(),
    digest: digestReceipt({ computation: computationId, inputs, result }),
  };
}

// daas runtime: the page names `daas.<indicator>` (allowlisted by operator
// config) and supplies typed parameters; the sanctioned connector fetches the
// value. The attester re-fetches and compares, so live drift fails safe.
async function runDaasComputation(concept, computationId, suppliedInputs) {
  if (!daasConfig()) {
    return { verdict: "unavailable", reason: "runtime_unavailable: daas connector is not configured" };
  }
  if (typeof computationId !== "string" || !computationId.startsWith("daas.")) {
    return { verdict: "invalid", reason: `unknown computation: ${computationId}` };
  }
  const indicator = computationId.slice("daas.".length);
  if (!daasAllowlist().includes(indicator)) {
    return { verdict: "invalid", reason: `indicator not allowlisted: ${indicator}` };
  }

  let inputs;
  try {
    inputs = validateDaasInputs(declaredInputs(concept, suppliedInputs));
  } catch (err) {
    return { verdict: "invalid", reason: err.message };
  }

  let receipt;
  try {
    receipt = buildReceipt({ computationId, inputs, result: await fetchDaasResult(indicator, inputs) });
  } catch (err) {
    return { verdict: "failed", reason: err.message };
  }

  // Deterministic attester: re-run through the same sanctioned path and compare.
  try {
    const again = digestReceipt({
      computation: computationId,
      inputs,
      result: await fetchDaasResult(indicator, inputs),
    });
    if (again !== receipt.digest) return { verdict: "failed", receipt, reason: "recomputed digest differs" };
  } catch (err) {
    return { verdict: "failed", receipt, reason: err.message };
  }
  return { verdict: "attested", receipt };
}

// Run one computation for a concept. Returns:
//   { verdict: "attested"|"failed"|"invalid"|"unavailable", receipt?, reason? }
export async function runComputation(concept, suppliedInputs = {}) {
  const fm = concept?.frontmatter || {};
  if (concept?.type !== "Attested Computation" && fm.type !== "Attested Computation") {
    return { verdict: "invalid", reason: "concept is not an Attested Computation" };
  }
  const runtime = fm.runtime;
  const computationId = fm.computation;
  if (!runtime) return { verdict: "invalid", reason: "missing runtime" };
  if (!COMPUTATION_RUNTIMES.has(runtime)) return { verdict: "invalid", reason: `unknown runtime: ${runtime}` };
  if (runtime === "daas") return runDaasComputation(concept, computationId, suppliedInputs);
  const entry = REGISTRY[computationId];
  if (!entry) return { verdict: "invalid", reason: `unknown computation: ${computationId}` };
  if (entry.runtime !== runtime) return { verdict: "invalid", reason: `computation ${computationId} belongs to runtime ${entry.runtime}` };

  let inputs;
  try {
    inputs = validateInputs(entry, declaredInputs(concept, suppliedInputs));
  } catch (err) {
    return { verdict: "invalid", reason: err.message };
  }

  let receipt;
  try {
    receipt = buildReceipt({ computationId, inputs, result: entry.run(inputs) });
  } catch (err) {
    return { verdict: "invalid", reason: err.message };
  }

  // Deterministic attester: recompute and compare the digest.
  try {
    const again = digestReceipt({ computation: computationId, inputs, result: entry.run(inputs) });
    if (again !== receipt.digest) return { verdict: "failed", receipt, reason: "recomputed digest differs" };
  } catch (err) {
    return { verdict: "failed", receipt, reason: err.message };
  }
  return { verdict: "attested", receipt };
}

export async function runAndRecord(concept, inputs = {}) {
  const outcome = await runComputation(concept, inputs);
  const receipt = outcome.receipt;
  const verdict = outcome.verdict === "unavailable" ? "unavailable" : outcome.verdict;
  getPort().recordKnowledgeAttestation({
    conceptId: concept?.id,
    computation: concept?.frontmatter?.computation ?? null,
    digest: receipt?.digest ?? null,
    verdict,
    reason: outcome.reason ?? null,
    computedAt: receipt?.computed_at ?? new Date().toISOString(),
  });
  return outcome;
}

export function latestAttestation(conceptId) {
  return getPort().latestKnowledgeAttestation(conceptId);
}
