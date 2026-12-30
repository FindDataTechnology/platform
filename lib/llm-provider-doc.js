// ── Pure provider-document helpers (extracted from llm-providers.js) ────────
//
// facet-init-pack-factory 5.4: the packaged CLI could not run `facet init
// --factory` because the blueprint chain imports llm-providers.js for exactly
// two PURE functions (buildUserProviderEntries / getDefault) — and that module
// pulls db.js → better-sqlite3, which an ESM bundle cannot carry. This file is
// the db-free subset: file I/O over the same JSON store, same shapes, same
// behaviour. llm-providers.js re-exports these so every existing importer is
// unchanged and there is exactly one implementation.

import { readJsonOr } from "./persistence.js";
import { storeDir } from "../paths.js";
import { RETRY_POLICY } from "./retry-policy.js";

const STORE_PATH = storeDir("llm-providers.json", process.env.LLM_PROVIDERS_STORE);
const DEFAULT_PATH = storeDir("llm-default.json", process.env.LLM_DEFAULT_STORE);

export const DEFAULT_MODELS = [
  { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 1_000_000, maxTokens: 8192 },
];

// ── Model family metadata (add-llm-model-discovery, design D5) ───────────────
//
// The gateway publishes no metadata, so verified-per-family defaults live here
// (2026-09-30 probe session). Sync merges ids with these values; entries the
// operator already hand-tuned are never rewritten. `rank` drives post-sync
// ordering: deepseek → glm → mimo → rest → `:free` last — the dropdown keeps
// the agreed shape regardless of gateway listing order.

const IDENTITY_EFFORTS = ["low", "medium", "high"];

export const MODEL_FAMILY_DEFAULTS = Object.freeze({
  contextWindow: 128000,
  maxTokens: 8192,
  reasoningEfforts: [], // no thinking control
});

// Ordered by specificity: first prefix hit wins. Prefixes match the id after
// its final "/" (the gateway mixes bare `deepseek-v4.1-flash` with
// OpenRouter-style `deepseek/deepseek-v4.1-flash`; both are the same family).
// Efforts are scoped to the verified deepseek-v4 lane only (same rule as
// dsh-profile's declaredEfforts: a wrong `false` hides a control, a wrong map
// is a dispatch error).
const MODEL_FAMILIES = [
  // 词元 deepseek-v4 车道的窗口是**实测**的 1M（2026-11-11：prompt=1,000,038 → 200/stop；
  // 更大时先撞 8MB 请求体上限）。声明 128k 会把 dsh/pi-ai 的输出预算压成个位数——
  // 线上就是 720 个 MCP 工具（≈15.9 万 token）> 12.8 万 → 每回合只剩 128 个 token。
  { prefix: "deepseek-v4", rank: 0, maxTokens: 32768, contextWindow: 1_000_000, reasoningEfforts: IDENTITY_EFFORTS },
  { prefix: "deepseek", rank: 0, maxTokens: 32768 },
  { prefix: "glm-5.3-flash", rank: 1, maxTokens: 32768 },
  { prefix: "glm", rank: 1 },
  { prefix: "mimo", rank: 2 },
];

function familyFor(id) {
  const bare = String(id).split("/").pop();
  return MODEL_FAMILIES.find((f) => bare.startsWith(f.prefix)) || null;
}

// Metadata for a model id: family-table values with conservative fallbacks.
export function modelFamilyMeta(id) {
  const f = familyFor(id);
  return {
    contextWindow: f?.contextWindow ?? MODEL_FAMILY_DEFAULTS.contextWindow,
    maxTokens: f?.maxTokens ?? MODEL_FAMILY_DEFAULTS.maxTokens,
    reasoningEfforts: [...(f?.reasoningEfforts ?? MODEL_FAMILY_DEFAULTS.reasoningEfforts)],
  };
}

// ── Resolving a roster entry's metadata (conservative default = "untuned") ───
//
// A value equal to the conservative default is what normalizeModelsInput writes
// when the caller supplied nothing, so on its own it carries no intent. On a
// family that publishes a verified window it is also the exact shape of the
// 2026-10 incident: 720 MCP tools ≈ 159k tokens against a declared 128k, so
// `available = contextWindow − 估算 − 4096` went negative and every turn was
// left ~128 output tokens — ending as stopReason=length with nothing in the log
// saying why (1,467 `context overflow` rows in /data/meter.jsonl).
//
// Resolution therefore treats the conservative default as "untuned" and prefers
// the family value, unless the operator pinned one (`metaPinned`, written by the
// editor when the supplied value disagrees with the family table). The failure
// this trades into is the loud one: pi-ai reports `context overflow`.
//
// Read at every resolution site (dsh route declarations, served model list,
// panel roster, sync persistence) so a stale store — an older volume, a node
// that never synced, a roster written before this rule — cannot squeeze the
// runtime's output budget. Data repair is not a precondition.
export function effectiveModelMeta(entry) {
  const meta = modelFamilyMeta(entry?.id);
  const stored = (v) => (Number.isInteger(v) && v > 0 ? v : null);
  const storedCw = stored(entry?.contextWindow);
  const storedMt = stored(entry?.maxTokens);
  if (entry?.metaPinned) {
    return { contextWindow: storedCw ?? meta.contextWindow, maxTokens: storedMt ?? meta.maxTokens };
  }
  return {
    contextWindow:
      storedCw === null || storedCw === MODEL_FAMILY_DEFAULTS.contextWindow ? meta.contextWindow : storedCw,
    maxTokens: storedMt === null || storedMt === MODEL_FAMILY_DEFAULTS.maxTokens ? meta.maxTokens : storedMt,
  };
}

// The fields sync would have to rewrite for `entry` (null = already resolved).
export function reconcileModelMeta(entry) {
  const want = effectiveModelMeta(entry);
  const patch = {};
  if (entry?.contextWindow !== want.contextWindow) patch.contextWindow = want.contextWindow;
  if (entry?.maxTokens !== want.maxTokens) patch.maxTokens = want.maxTokens;
  return Object.keys(patch).length ? patch : null;
}

// Ordering rank: `:free` ids are always last (free pool), else the family's
// rank, else 3 ("rest").
export function modelFamilyRank(id) {
  if (String(id).endsWith(":free")) return 4;
  return familyFor(id)?.rank ?? 3;
}

// Display name for a synced id (`deepseek-v4.1-flash` → `DeepSeek V4.1 Flash`).
// Dots stay inside a token (version numbers); the few known brand spellings
// are cased by hand.
const BRAND_SPELLINGS = { deepseek: "DeepSeek", glm: "GLM", mimo: "MiMo", kimi: "Kimi" };
export function prettifyModelId(id) {
  return String(id)
    .split(/[/]+/).pop()
    .split(/[-_]+/)
    .filter(Boolean)
    .map((tok) => BRAND_SPELLINGS[tok.toLowerCase()] ?? tok.charAt(0).toUpperCase() + tok.slice(1))
    .join(" ");
}

// ── Storage ──────────────────────────────────────────────────────────────────

// All mutations run through this chain's non-blocking variant: a second
// concurrent edit is rejected with BusyError (code "busy") rather than
// queued, which the REST layer maps to 409 (llm-model-management contract).
// The chain lives here, next to the data it protects (the REST routes call
// tryWithWriteLock; they no longer own the mutex).
const ENV_NAME_RE = /[^A-Z0-9]/g;
export function envRefForProvider(id) {
  return `LLM_PROVIDER_KEY_${String(id).toUpperCase().replace(ENV_NAME_RE, "_")}`;
}

function readJson(path, fallback) {
  return readJsonOr(path, fallback, { label: "llm-providers" });
}

function readProvidersDoc() {
  const doc = readJson(STORE_PATH, { providers: [] });
  return Array.isArray(doc.providers) ? doc : { providers: [] };
}

// Build the llm-pi-ai providers entries for user routes. Each route references
// its key by env name (resolved from .credentials.yaml by dsh-credentials-local).
export function buildUserProviderEntries(ownerProviders = null) {
  const providers = {};
  const models = [];
  // `ownerProviders` (add-user-supplied-credentials, L1): when the caller has
  // resolved a per-owner list, those records REPLACE the platform default for
  // that profile. Omitted → exactly the pre-change behaviour.
  const source = Array.isArray(ownerProviders) ? ownerProviders : readProvidersDoc().providers;
  for (const p of source) {
    // Identity wire values: the operator's level names are sent verbatim.
    // Per-model levels (family table via sync, or an explicit editor value)
    // win over the provider-level default.
    const routeModels = (p.models || DEFAULT_MODELS).map((m) => {
      const levels =
        Array.isArray(m.reasoningEfforts) && m.reasoningEfforts.length
          ? m.reasoningEfforts
          : p.reasoningEfforts || [];
      const effortMap = levels.length ? Object.fromEntries(levels.map((l) => [l, l])) : false;
      // The numbers dsh meters against come from the resolver, not straight
      // from the store: a stale conservative default would otherwise declare a
      // 128k window for a 1M lane and leave every turn ~128 output tokens.
      const { contextWindow, maxTokens } = effectiveModelMeta(m);
      return {
        id: m.id,
        name: m.name || prettifyModelId(m.id),
        contextWindow,
        maxTokens,
        input: ["text"],
        reasoningEfforts: effortMap,
      };
    });
    providers[p.id] = {
      retryPolicy: { ...RETRY_POLICY, backoff: { ...RETRY_POLICY.backoff } },
      apiKeyEnv: envRefForProvider(p.id),
      displayName: p.name,
      api: "openai-completions",
      baseURL: p.baseUrl,
      models: routeModels,
    };
    for (const m of routeModels) {
      const levels = effortLevelsOf(m);
      models.push({
        id: m.id,
        name: m.name,
        provider: p.id,
        ...(levels.length ? { reasoningEfforts: levels } : {}),
        // getAvailableModels() and the chat context meter divide by this. The
        // env route always carried it; the user routes never did, so their
        // models silently had no denominator (chat-usage-display).
        ...(typeof m.contextWindow === "number" ? { contextWindow: m.contextWindow } : {}),
      });
    }
  }
  return { providers, models };
}

function effortLevelsOf(model) {
  return model.reasoningEfforts && typeof model.reasoningEfforts === "object"
    ? Object.keys(model.reasoningEfforts)
    : [];
}

// The {refName: value} pairs to seed into .credentials.yaml so the per-provider
// env refs resolve. Keyless providers (add-local-model-lane, auth "none") are
// seeded with an EMPTY value: the route's env ref stays resolvable for dsh, but
// no key material exists to leak. Only providers with a key would have been
// excluded before this.
export function credentialRefsForUserProviders(ownerProviders = null) {
  const refs = {};
  const source = Array.isArray(ownerProviders) ? ownerProviders : readProvidersDoc().providers;
  for (const p of source) {
    // Keyless lane: an EMPTY value keeps the env ref resolvable without any
    // key material. Auth-less records (pre-lane) count as bearer → skipped.
    if (p.auth === "none") refs[envRefForProvider(p.id)] = "";
    else if (p.apiKey) refs[envRefForProvider(p.id)] = p.apiKey;
  }
  return refs;
}

// ── Default model pointer ────────────────────────────────────────────────────

export function getDefault() {
  const doc = readJson(DEFAULT_PATH, null);
  if (doc && typeof doc === "object" && doc.modelId) {
    return { providerId: doc.providerId || null, modelId: doc.modelId };
  }
  return { providerId: null, modelId: null };
}
