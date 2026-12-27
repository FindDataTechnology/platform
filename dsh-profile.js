// dsh-profile.js — generates the dsh profile's settings.yaml from host env.
//
// The dsh-llm-pi-ai plugin mounts dormant and registers LLM routes the moment a
// `llm-pi-ai:` section appears in $DSH_HOME/settings.yaml (the settings service
// live-reloads it). This module is the single source that writes that section:
// it reads the host's LLM env — LLM_API_KEY/LLM_BASE_URL (the Volces gateway) —
// and declares an OpenAI-compatible (`openai-completions`) route dsh can serve.
//
// Per design D4 (host-side config sources unchanged), the env var names are the
// project's own LLM_* (not the task spec's aspirational VOLCES_*); the generator
// is the seam that adapts them to dsh's `llm-pi-ai:` shape. Per D3, server.js
// writes the profile and lets dsh load plugins — no JS tool/MCP wiring.
//
// LiteLLM was removed: dsh-llm manages LLM natively via settings.yaml +
// .credentials.yaml hot-reload, so there's no LiteLLM child process and no
// runtime model discovery from a proxy. Model discovery/refresh is handled by
// dsh-llm's ctx.llm.discoverModels() (when wired) — the generator's declared
// list remains the bootstrap set dsh loads at startup.
//
// Writes atomically (temp+rename) and returns the declared model list so server.js
// can source its model selector without a dsh listModels RPC (dsh has none stock;
// the generator's declared list IS the dsh list — dsh loads exactly this file).
import { readFileSync, mkdirSync, chmodSync, existsSync, lstatSync, copyFileSync, symlinkSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { atomicWriteTextSync, atomicWriteTextIfChanged, normalizeBaseUrl } from "./lib/persistence.js";
import { effectiveMcpTools } from "./lib/pack-manifest.js";
import { subagentHostConfig } from "./lib/subagent-policy.js";
import { packPersonas, mcpPatchPathFromEnv } from "./lib/pack-face.js";
import { findRouteExclusivityViolations, throwRouteViolations } from "./lib/llm-route-exclusivity.js";
import { applyRouteExceptions, loadRouteExceptions } from "./lib/route-exceptions.js";
import { effectiveRows, ledgerFromPlan } from "./lib/fleet-plugin-rows.js";
import { startupCoreNames, sharedSatelliteNames } from "./lib/builtin-capabilities.js";
import { loadResidentCapabilities } from "./lib/capability-catalog-client.js";
import { platformCredentialKeysIn } from "./lib/platform-credential-keys.js";
import { publishReportContracts } from "./server/report-contract.js";
import { deriveFullModeToolScope, customPresetToolScope, capByOperatorFace } from "./lib/full-mode-tool-scope.js";
import { memberKnowledgeEnv } from "./lib/team-knowledge.js";
import { OPERATOR_TOOL_FACES } from "./lib/operator-tool-face.js";
import { trimServersToFace, allowedServersWithBaseline, describeTrim, dedupeServerEntries } from "./lib/mcp-post-trim.js";
import { describeInjectionSurface } from "./lib/injection-surface.js";
// Runtime profile tier table (runtime-profile-tier): the single source for the
// declared tiers and their four reduction knobs.
import { getTier, resolveSubagents, standardSubagentSlots } from "./lib/runtime-profiles.js";
import { deriveScopedToken, scopeIdForEmail } from "./lib/scoped-relay-token.js";
import { applyBenchToRows, dropBenchRows, sharedBenchCredential, resolveFleetBenchCredential } from "./lib/fleet-credentials.js";
import { prunePrivateToBudget } from "./lib/cell-mcp-budget.js";
import { probeHttpServersOnce } from "./mcp-preflight.js";
import { cellMemoryMount, cellMemoryConfig, MEMORY_DISCIPLINE } from "@finddatatechnology/yongyi-client";
import { repoRoot } from "./paths.js";

const DSH_HOME = process.env.DSH_HOME || join(homedir(), ".dsh");
const MCP_CONFIG_PATH = resolve(process.env.MCP_CONFIG_PATH || "mcp.json");

// token.finddatatech.cloud gateway model catalog. 2026-09-30 refresh: every id
// on GET /v1/models (33) was probed with a real 1-token chat completion — that
// endpoint lists *recognized* ids, not *serving* ones, and the gateway's
// account groups authorize only a subset. Kept here: the ids that served.
// Excluded, with probe evidence: all mimo ids (upstream "Service temporarily
// unavailable", ×2 retries); glm-5.3/5.2/5.1 + kimi-k2.6 + date-suffixed
// deepseek ("not supported by any configured account in this group"); nex
// free tier (revoked, now paid); nemotron-3.5-content-safety (classifier —
// 200 with empty content).
// ID SHAPES DRIFT BOTH WAYS — trust probes, not history: the deepseek lane
// served as the OpenRouter-style `deepseek/deepseek-v4.1-flash` 2026-09-24..30
// morning, then the account group flipped to the bare `deepseek-v4.1-flash`
// (prefixed → not supported, bare → serving, re-verified ×2 each direction
// within one day). deepseek-v4-pro flapped the same day too. Removing/re-adding
// on every flip is what the discovery change (add-llm-model-discovery) fixes.
// Order is policy: deepseek → glm → free pool (`:free` last), deepseek first
// because dshModels[0] is the fallback default when no DEFAULT_MODEL binding
// applies. gemma-4-26b was rate-limited (not down) at probe time and keeps its
// seat; laguna-xs was 404 at the 2026-12-01 re-probe and is gone.
//
// 与词元能力快照（/v1/ciyuan/capabilities）的关系，2026-11-10 起明确：
//   这张表仍是**生成 dsh profile 的种子目录**（选型/排序/元数据都来自它），
//   快照目前**只**用于模型同步时缩小探测集合（llm-providers.planSyncProbeSet），
//   **不参与**选模与排序。所以它不是「回退锚」，而是当下的主目录；把它降成回退锚
//   需要先改选模路径并拿到「快照 serving 与探测一致率」的数据（charter 3.5a/3.5b）。
//   前提别搞反：若将来改成从快照取目录，务必保留本表作为快照不可用时的回落，
//   否则词元一次滚版就会让模型选择器变空。
// 词元 deepseek-v4 车道的真实窗口（2026-11-11 实测，不是猜的）：
//   prompt=1,000,038 tokens → 200 / finish=stop；
//   再往上（9MB 文本）报的是 `The total text input size exceeds 8 MB`——也就是**请求体
//   字节上限**先到，不是 token 窗口先到。所以 1M 是可兑现的下限，而不是乐观值。
//
// 这个数字必须诚实：dsh/pi-ai 的 clampMaxTokensToContext 用它算输出预算
//   available = contextWindow − 估算上下文 − 4096
// 声明小了会静默把输出预算压成个位数（线上 2026-11-11：720 个 MCP 工具 ≈ 15.9 万
// token 的提示词 > 声明的 12.8 万 → 每回合只剩 128 个 token 的推理，卡片永远出不来，
// 回合以 `max-tokens` 静默结束）。声明大了则永远不会触发压缩，超限时直接硬报错。
const DEEPSEEK_V4_CONTEXT_WINDOW = 1_000_000;

const CIYUAN_MODELS = [
  // 2026-12-01 上游实测（pod 内直接打词元网关 /v1/chat/completions，max_tokens=1）：
  // 以下六条全部 404「no provider serves this model anymore」，已从种子目录移除——
  // 留在册的后果是选择题里给出死模型，且存储的全局默认就指着 cohere：守卫探针
  // 判 inconclusive 后「保留配置」，每回合都走一条暗车道（LLM 路由线另有
  // add-llm-model-discovery 负责自动发现，这里只做当下的删死）：
  //   cohere/north-mini-code:free, dots-studio/dots-3-note-preview:free,
  //   liquid/lfm-2.5-2.6b:free, nvidia/nemotron-3-super-120b-a12b:free,
  //   poolside/laguna-s-2.1:free, poolside/laguna-xs-2.1:free
  // 同日仍 200 的：deepseek-v4.1-flash、glm-5.3-flash、gemma-4-26b-a4b-it、
  // nemotron-3-nano-omni-30b、nemotron-3-ultra-550b、nemotron-3.5-lightning。
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: DEEPSEEK_V4_CONTEXT_WINDOW, maxTokens: 32768 },
  // deepseek-v4-pro dropped (2026-11-11). Not a transient flap this time: a
  // 48-hour usage_logs window had ZERO successful calls, and only one of six
  // candidate accounts even maps it (the other five report model_not_supported);
  // the single mapped account answers upstream 502. Keeping it in the baked
  // roster is what let it be selected and die — the Models page list and the
  // cell's generated profile roster were both pruned on the same day, so this
  // line is the last shape holding it. Re-adding it belongs to the discovery
  // mechanism (add-llm-model-discovery), not to a hand edit.
  { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", name: "Nemotron 3 Nano Omni 30B (free)", contextWindow: 128000, maxTokens: 8192 },
  { id: "nvidia/nemotron-3-ultra-550b-a55b:free", name: "Nemotron 3 Ultra 550B (free)", contextWindow: 128000, maxTokens: 8192 },
  { id: "nvidia/nemotron-3.5-lightning:free", name: "Nemotron 3.5 Lightning (free)", contextWindow: 128000, maxTokens: 8192 },
  { id: "google/gemma-4-26b-a4b-it:free", name: "Gemma 4 26B A4B (free)", contextWindow: 128000, maxTokens: 8192 },
  // glm-5.3-flash is DEMOTED to the tail (2026-11-09 measurement, 24h): **2 ok / 55 failed
  // (96%)** while deepseek-v4.1-flash ran 147/92 (38%). It used to sit third, i.e. it was the
  // first fallback — and when the deepseek budget ran out (seen at 101% tonight) traffic
  // landed exactly there. Selection bias is real (it is picked in bad moments), but routing
  // to a lane that fails 96% of the time helps nobody; it keeps its seat at the end so an
  // explicit per-post binding still resolves.
  { id: "glm-5.3-flash", name: "GLM 5.3 Flash", contextWindow: 128000, maxTokens: 32768 },
];

// Thinking levels a model may be asked for. dsh-llm resolves an explicit effort
// against the model's declared map and throws UNSUPPORTED_REASONING_EFFORT on a
// miss, so only declare what the gateway actually accepts. Wire value = the
// level string itself (the OpenAI `reasoning_effort` field).
// ponytail: deepseek-v4 only until another family is verified — a wrong `false`
// just hides a control, a wrong map is a dispatch error.
const IDENTITY_EFFORTS = { low: "low", medium: "medium", high: "high" };

function declaredEfforts(modelId) {
  // `deepseek-v4*` and `deepseek/deepseek-v4*` are the reasoning families
  // (reasoning field verified live on both id shapes).
  return modelId.startsWith("deepseek-v4") || modelId.startsWith("deepseek/deepseek-v4")
    ? IDENTITY_EFFORTS
    : false;
}

// The env route's current roster ids — the baseline a "volces" model sync
// dry-run diffs against (llm-providers.syncProvider, add-llm-model-discovery).
export function volcesModelIds() {
  return CIYUAN_MODELS.map((m) => m.id);
}

// The selectable level names for a `reasoningEfforts` declaration (`false` =
// non-reasoning model → no control).
export function effortLevels(reasoningEfforts) {
  return reasoningEfforts && typeof reasoningEfforts === "object" ? Object.keys(reasoningEfforts) : [];
}

// Persisted per-provider thinking level (`llm.effort.<provider>` in the prefs
// table). Read here rather than passed in so every writeLlmProfile() caller —
// including the runtime model refresh — reproduces the choice.
async function persistedEffort(providerId) {
  try {
    const db = await import("./db.js");
    if (!db.isDbReady()) return null;
    return db.getPreference(`llm.effort.${providerId}`) || null;
  } catch {
    return null;
  }
}

// Normalize an LLM baseURL to include the API-version path (OpenAI convention).
// dsh's bundled pi-ai builds the request URL as `${baseURL}/chat/completions`; a
// bare host:port hits `/chat/completions`, which the gateway accepts but returns
// a stream whose finish chunk never registers, tripping pi-ai's
// "Stream ended without finish_reason". `/v1/chat/completions` returns a proper
// stream with finish_reason. So: no path → assume `/v1`; a URL already carrying
// a path (e.g. /api/coding/v3, /v1) is left untouched.
// ponytail: assumes /v1 for pathless origins; a gateway on /v2 must set the
// full path in LLM_BASE_URL.


// Effective volces roster + base URL (add-editable-llm-route, design D2):
// override > env > baked CIYUAN_MODELS. The override store is read through
// the same lazy import used for user providers below (cycle-safe — the two
// modules only ever import each other lazily). Returns raw roster entries in
// the normalized {id,name,contextWindow,maxTokens} shape.
export async function effectiveCiyuanRoute() {
  let override = null;
  try {
    const userLlm = await import("./llm-providers.js");
    override = userLlm.getCiyuanOverride();
  } catch {
    // Store unavailable → seed projection (env + baked roster).
  }
  const models = override?.models?.length ? override.models : CIYUAN_MODELS;
  const upstream = override?.baseUrl || process.env.LLM_BASE_URL || null;
  const baseURL = upstream ? normalizeBaseUrl(upstream) : null;
  return { models, baseURL, hasOverride: Boolean(override) };
}

// Resilience contract baseline (add-llm-retry-resilience, ADR-0016): every
// generated route retries transient model-request failures with bounded
// backoff. The fallback bucket (PI_AI_ERROR) must be in the set because the
// adapter classifies by failure-text patterns — a gateway whose rejection
// wording defeats the patterns (sub2api's "Concurrency limit exceeded for
// user" carries neither "429" nor "rate limit") lands there, and an
// unrecognized error that produced no durable content is still transient.
// Bound: 5 attempts, 1s→15s exponential, 20% jitter. Shared with
// llm-providers.js (single source, no copies).
export const RETRY_POLICY = Object.freeze({
  mode: "normal",
  maxRetries: 5,
  retryableCodes: [
    "EMPTY_RESPONSE",
    "RATE_LIMIT",
    "SERVER",
    "TIMEOUT",
    "TRANSPORT",
    "PI_AI_ERROR",
  ],
  backoff: { initialDelayMs: 1000, maxDelayMs: 15000, jitterRatio: 0.2 },
});

// Build the llm-pi-ai providers dict + a flat {id,name,provider} model list from
// host env. No Volces key → empty providers (dormant); chat stays non-functional
// while static + REST still serve (graceful degrade, Task 3.6).
//
// User-added providers (llm-providers.js, managed via the Models page) are
// merged in after the env route. Their keys are referenced by env name and
// seeded into .credentials.yaml by ensureCredentialsStore(), so they hot-reload
// exactly like the Volces route.
export async function buildLlmProfile({
  llmApiKey = process.env.LLM_API_KEY?.trim(),
  // No baked third-party fallback: an unset LLM_BASE_URL means "not configured",
  // never "use someone else's endpoint" (retire-volces-naming D1).
  llmBaseUrl = process.env.LLM_BASE_URL?.trim() || null,
  efforts = null,
} = {}) {
  const providers = {};
  const models = [];

  // User-managed providers (Models page) + their family-table resolver. The
  // import is lazy to avoid a module-eval cycle (llm-providers imports only
  // paths.js); hoisted to the top so the env route's metadata resolves through
  // the same table as the user routes.
  let userLlm = null;
  try {
    userLlm = await import("./llm-providers.js");
  } catch (e) {
    console.warn(`[dsh-profile] user providers unavailable: ${e?.message || e}`);
  }
  // A stored conservative default is not a declaration — resolve it to the
  // family value before dsh meters against it (fix-model-window-family-reconcile).
  const resolveMeta = (m) => {
    const meta = userLlm?.effectiveModelMeta?.(m);
    return meta ? { ...m, ...meta } : m;
  };

  if (llmApiKey) {
    const route = "ciyuan";
    const effective = await effectiveCiyuanRoute();
    // An operator base-URL override outranks everything; without one the
    // caller's parameter (the env seed) keeps its meaning (D2 precedence).
    const override = effective.hasOverride;
    const volcesModels = effective.models.map(resolveMeta);
    providers[route] = {
      retryPolicy: { ...RETRY_POLICY, backoff: { ...RETRY_POLICY.backoff } },
      apiKeyEnv: "LLM_API_KEY",
      displayName: "萬星词元",
      api: "openai-completions",
      baseURL: override ? effective.baseURL : normalizeBaseUrl(llmBaseUrl),
      models: volcesModels.map((m) => ({ ...m, input: ["text"], reasoningEfforts: declaredEfforts(m.id) })),
    };
    for (const m of volcesModels) {
      const levels = effortLevels(declaredEfforts(m.id));
      models.push({
        id: m.id,
        name: m.name,
        provider: route,
        ...(levels.length ? { reasoningEfforts: levels } : {}),
        // Context window rides along (chat-usage-display) when the route
        // declares one — the client's context meter divides by it.
        ...(typeof m.contextWindow === "number" ? { contextWindow: m.contextWindow } : {}),
      });
    }
  }

  // Merge user-managed providers (Models page) with the env route.
  if (userLlm) {
    try {
      const { providers: userProviders, models: userModels } = userLlm.buildUserProviderEntries();
      Object.assign(providers, userProviders);
      models.push(...userModels);
    } catch (e) {
      console.warn(`[dsh-profile] user providers unavailable: ${e?.message || e}`);
    }
  }

  // Project the persisted thinking level onto each route (dsh reads effort
  // per-provider, not per-model — design D1).
  //
  // `compat` states what pi-ai cannot infer: it reads wire compatibility from
  // the provider id and baseURL, and a private gateway's URL tells it nothing,
  // so it falls back to assuming real OpenAI. Every route here IS a private
  // OpenAI-compatible gateway. Route-level switches skip models whose protocol
  // does not take them (model-level ones would fail resolution), so this is
  // safe to apply to every route regardless of `api`.
  for (const [id, p] of Object.entries(providers)) {
    const level = efforts ? efforts[id] : await persistedEffort(id);
    if (level) p.reasoning = level;
    // pi-ai sends `role: "developer"` to reasoning models; gateways that
    // predate it answer 400 "invalid value: `developer`". `false` keeps `system`.
    p.compat = { supportsDeveloperRole: false, ...p.compat };
  }

  return { providers, models };
}

// ── Target-home parameterization (add-dsh-matrix-lock design D6) ─────────────
// The writers below target the deployment's singleton DSH_HOME by default
// (module-level constants). agent-runner/compose.js imports the SAME writers
// and passes { dshHome, profileName } explicitly, so every one of these file
// formats lives in exactly one place — the "formats mirrored in compose.js"
// drift risk is gone (a format change here IS the change, everywhere).
export function targetPaths(dirs) {
  const home = dirs?.dshHome ?? DSH_HOME;
  const profileDir = join(home, "profiles", dirs?.profileName ?? PROFILE_NAME);
  return {
    // 0.2.0 (D7.1): settings live as rows in the profile's OWN patch file —
    // the one dsh-hmr watches, so mid-session writes hot-apply exactly like
    // the retired home-root settings.yaml once did.
    settings: join(profileDir, "cordis.patch.yml"),
    credentials: join(home, ".credentials.yaml"),
    presetsPatch: join(profileDir, "presets.patch.yml"),
    mcpPatch: join(profileDir, "mcp.patch.yml"),
  };
}

// Upsert the llm-pi-ai row in the profile's cordis.patch.yml (0.2.0 D7.1:
// the section-body shape is unchanged, it just rides a patch ROW now). Other
// rows in the patch (the scaffold's inserts) are preserved. Atomic:
// temp+rename; dsh-hmr watches this file, so a mid-session write hot-applies.
// Returns { providers, models } so server.js can source its model selector.
// How many tokens of a single tool result stay INLINE in the context before it
// spills to disk and becomes a reference. Stock dsh: 12500 (~40KB), which on a
// 128K window is a third of the budget for one result. 4000 (~13KB) still holds
// a useful listing or grep hit; anything larger the model can re-read through
// the spill. Invalid or non-positive values fall back to the default, never to 0
// (0 would suppress every result body).
const DSH_MAX_INLINE_TOKENS_DEFAULT = 4000;
export function inlineTokensBudget(env = process.env) {
  const raw = env.DSH_MAX_INLINE_TOKENS;
  if (raw === undefined || raw === null || String(raw).trim() === "") return DSH_MAX_INLINE_TOKENS_DEFAULT;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DSH_MAX_INLINE_TOKENS_DEFAULT;
}

// ── Team plugin rows (add-fleet-plugin-declaration 2.1 / 2.2 / D2) ──────────
//
// The patch file has ONE author (this module): the llm route owns two ids, the
// team plugin rows own a ledger-recorded set, and both are written through the
// same read → filter → append → atomic-write path. Two authors editing the same
// YAML would each filter with their own rules and erase the other's rows — that
// accident has happened elsewhere and is not repeated here.
//
// Row shape is a plain loader entry (`{ id, name }`), because that is the only
// shape cordis' patch layer understands; the "who declared this" answer lives
// in the sibling ledger (`fleet-plugins.json`), NOT as an extra key on the row.
// Deviation from design D2's literal `origin:` field, for a concrete reason:
// an unknown key on a loader entry is a load-time risk, while a sidecar cannot
// be mis-parsed by the loader at all.
const FLEET_PLUGINS_LEDGER = "fleet-plugins.json";

function readPatchRows(patchPath) {
  try {
    const loaded = yaml.load(readFileSync(patchPath, "utf8"));
    return Array.isArray(loaded) ? loaded : [];
  } catch (err) {
    if (err?.code !== "ENOENT") console.warn("[dsh-profile] profile patch unreadable:", err.message);
    return [];
  }
}

function readFleetLedger(ledgerPath) {
  try {
    const doc = JSON.parse(readFileSync(ledgerPath, "utf8"));
    return doc && typeof doc === "object" && doc.plugins && typeof doc.plugins === "object" ? doc : null;
  } catch (err) {
    if (err?.code !== "ENOENT") console.warn("[dsh-profile] fleet plugin ledger unreadable:", err.message);
    return null;
  }
}

/** Rows the profile currently composes for teams, with their declaring fleets. */
export function readFleetPluginRows(dirs) {
  const patchPath = targetPaths(dirs).settings;
  const ledgerPath = join(dirname(patchPath), FLEET_PLUGINS_LEDGER);
  const rows = readPatchRows(patchPath).flatMap((entry) =>
    entry && Array.isArray(entry.insert) ? entry.insert : entry && typeof entry === "object" ? [entry] : [],
  );
  return effectiveRows({ patchRows: rows, ledger: readFleetLedger(ledgerPath) });
}

/**
 * Recompute the team plugin rows for this profile (design D3): remove every row
 * the ledger recorded, then insert exactly `rows` and rewrite the ledger.
 * @param {{ dirs?: object, rows?: {id: string, name: string, fleets: string[]}[] }} opts
 */
export function writeFleetPluginRows({ dirs, rows = [] } = {}) {
  const patchPath = targetPaths(dirs).settings;
  const ledgerPath = join(dirname(patchPath), FLEET_PLUGINS_LEDGER);
  const doc = readPatchRows(patchPath);
  const ledger = readFleetLedger(ledgerPath);
  // Managed = previously recorded ∪ about-to-be-written. A first run has no
  // ledger and therefore removes nothing (it never guesses at ownership).
  const managed = new Set([...(ledger ? Object.keys(ledger.plugins ?? {}) : []), ...rows.map((row) => row.id)]);

  const cleaned = [];
  for (const entry of doc) {
    if (!entry || typeof entry !== "object") {
      cleaned.push(entry);
      continue;
    }
    if (Array.isArray(entry.insert)) {
      const kept = entry.insert.filter((row) => !(row && typeof row === "object" && managed.has(row.id)));
      const others = Object.keys(entry).filter((key) => key !== "insert");
      if (kept.length === 0 && others.length === 0) continue; // entry existed only for team rows
      cleaned.push({ ...entry, insert: kept });
      continue;
    }
    if (managed.has(entry.id)) continue; // a bare (override) row we own
    cleaned.push(entry);
  }

  if (rows.length > 0) {
    let insertEntry = cleaned.find((entry) => entry && typeof entry === "object" && Array.isArray(entry.insert));
    if (!insertEntry) {
      insertEntry = { insert: [] };
      cleaned.unshift(insertEntry);
    }
    for (const row of rows) insertEntry.insert.push({ id: row.id, name: row.name });
  }

  // The same gate the model routes pass: a "plugin" that registers a model
  // route is exactly the bypass the supply gates exist to stop.
  const violations = findRouteExclusivityViolations(cleaned);
  if (violations.length > 0) {
    const loaded = loadRouteExceptions();
    const { violations: remaining } = applyRouteExceptions(violations, loaded.exceptions);
    if (remaining.length > 0) throwRouteViolations(remaining);
  }

  mkdirSync(dirname(patchPath), { recursive: true });
  atomicWriteTextSync(patchPath, yaml.dump(cleaned));
  atomicWriteTextSync(ledgerPath, JSON.stringify(ledgerFromPlan({ rows }), null, 2) + "\n");
  return { patchPath, ledgerPath, count: rows.length };
}

export async function writeLlmProfile(opts = {}) {
  const { dirs, ...buildOpts } = opts;
  const patchPath = targetPaths(dirs).settings;
  const { providers, models } = await buildLlmProfile(buildOpts);
  let rows = [];
  try {
    const loaded = yaml.load(readFileSync(patchPath, "utf8"));
    if (Array.isArray(loaded)) rows = loaded;
  } catch (err) {
    // ENOENT is expected on first run; anything else is warned but not fatal.
    if (err.code !== "ENOENT") console.warn("[dsh-profile] profile patch unreadable, recreating llm row:", err.message);
  }
  // Own BOTH rows we compose: the llm route and the inline budget.
  const kept = rows.filter(
    (r) => !(r && typeof r === "object" && !r.insert && (r.id === "llm-pi-ai" || r.id === "spill-policy")),
  );
  kept.push({ id: "llm-pi-ai", name: "@deepseek-ai/dsh-llm-pi-ai", config: { providers } });
  // Inline budget for tool results and other retained output
  // (fix-dsh-inline-budget): dsh ships `spill-policy` with maxInlineTokens 12500
  // (~40KB per result), and the traced rounds showed exactly that — single tool
  // results at 40KB and single assistant messages at 43KB, 79-87% of the bytes
  // in an overflowing round. On a 128K window two of those plus history is most
  // of the budget, which is how a round dies at `context overflow` after ONE
  // compaction. The retained text is not discarded — it spills to disk and the
  // model gets a reference — so a smaller inline budget costs a re-read, not the
  // information. Env-tunable; set 12500 to restore the stock behaviour.
  kept.push({
    id: "spill-policy",
    name: "@deepseek-ai/dsh-spill-policy",
    config: { maxInlineTokens: inlineTokensBudget() },
  });
  // Route exclusivity (harden-plugin-supply-gates D2): the filter above
  // deliberately preserves every row we do not own, so a supplied bundle can
  // contribute a second model route — bypassing 萬星词元 and the metering lane.
  // Assert on the composition, before it reaches disk.
  //
  // Fail closed by default. DSH_ROUTE_EXCLUSIVITY=warn exists for the one
  // observation run the change's task list calls for (prove zero violations on a
  // real deployment before enforcing); it is not a supported long-term mode.
  const violations = findRouteExclusivityViolations(kept);
  if (violations.length > 0) {
    // Operator exceptions (task 4.3): each entry is a decision with an expiry and
    // an approver, matched by bundle package name, so a legitimate deployment is
    // not forced to run with the gate switched off.
    const loaded = loadRouteExceptions();
    for (const problem of loaded.errors) console.warn(`[dsh-profile] exception file: ${problem}`);
    const { violations: remaining, allowed, expired } = applyRouteExceptions(violations, loaded.exceptions);
    for (const { exception, violation } of allowed) {
      console.warn(
        `[dsh-profile] route EXCEPTED '${exception.name}' until ${new Date(exception.expiresAt).toISOString()} (approved by ${exception.approvedBy}): ${violation.reason}`,
      );
    }
    for (const exception of expired) {
      console.warn(`[dsh-profile] EXPIRED route exception for '${exception.name}' — re-review or remove it`);
    }
    if (remaining.length > 0) {
      if (String(process.env.DSH_ROUTE_EXCLUSIVITY ?? "").toLowerCase() === "warn") {
        console.warn(
          `[dsh-profile] route exclusivity WARN (not enforced): ${remaining.map((v) => v.reason).join("; ")}`,
        );
      } else {
        throwRouteViolations(remaining); // throws with code + violations
      }
    }
  }
  atomicWriteTextSync(patchPath, yaml.dump(kept));

  if (Object.keys(providers).length === 0) {
    console.warn("[dsh] no LLM keys configured; chat non-functional (static + REST still served)");
  } else {
    console.log(
      `[dsh-profile] wrote ${Object.keys(providers).join(", ")} route(s), ${models.length} model(s) → ${patchPath}`,
    );
  }
  return { providers, models };
}

// ── Provider credentials via dsh-credentials-local (design D3) ───────────────
// dsh-credentials-local resolves a key per-request with this layering (read-only
// layers win): inherited process env > .credentials.yaml > .env files. To make
// .credentials.yaml the live-rotatable source, the dsh child is spawned with a
// scrubbed env that omits the upstream keys (see buildScrubbedEnv + dsh-bridge
// `env` option), so the file is the winning layer. A rotated key written here
// then reaches the next LLM request without a dsh restart — dsh-credentials-local
// Chokidar-watches this file and re-resolves per request.
//
// Document is the version-1 layout dsh-credentials-local requires:
//   version: 1
//   refs:
//     LLM_API_KEY: <value>
//     LLM_PROVIDER_KEY_<ID>: <value>   (user-added providers, Models page)
// Seeded from process.env on first run (file absent); 0600 perms. Atomic write.
// User-provider keys are added here too so their apiKeyEnv refs resolve; a key
// rotation via the Models page re-runs this and hot-reloads (Chokidar watch).
const CREDENTIAL_REFS = ["LLM_API_KEY"];
// The deployment's 词元 route in llm-providers.json; a bound 词元 account
// overrides this provider's ref per hosted cell (ciyuan-account-lane). The id
// is deployment data — production names it `finddata-token`, local/dev `finddata`
// — so both ride the default list (CIYUAN_PROVIDER_IDS, comma-separated).
// A bound 词元 key must ALSO land on the built-in provider's own env name
// (DEEPSEEK_API_KEY by default): dsh's bundled deepseek-official route reads
// that name directly, so writing only LLM_API_KEY makes the card show
// "connected" while a turn fails with `no API key for provider route`.
// Alias, not a second mechanism — same key, two references.
// `CIYUAN_EXTRA_KEY_REFS` extends it (comma-separated).
const CIYUAN_EXTRA_KEY_REFS = (process.env.CIYUAN_EXTRA_KEY_REFS || "DEEPSEEK_API_KEY")
  .split(",").map((v) => v.trim()).filter(Boolean);

const CIYUAN_PROVIDER_IDS = (process.env.CIYUAN_PROVIDER_IDS || "finddata,finddata-token")
  .split(",").map((s) => s.trim()).filter(Boolean);

// The credential-format invariant a file on disk must satisfy: no block
// scalars. See the write site for why (line-oriented readers, the 2026-10-12
// PAT leak). Checked on the RAW text, not the parsed doc — a folded scalar
// parses back to the same value, so only the text can tell us it is unsafe.
const BLOCK_SCALAR_RE = /:\s*[>|][-+]?\s*$/m;

export async function ensureCredentialsStore(opts = {}) {
  const credentialsPath = targetPaths(opts.dirs).credentials;
  let doc;
  let raw;
  try {
    raw = readFileSync(credentialsPath, "utf8");
    const loaded = yaml.load(raw);
    doc = loaded && typeof loaded === "object" && !Array.isArray(loaded) ? loaded : {};
  } catch (err) {
    if (err.code !== "ENOENT" && err.code !== undefined) {
      // A malformed credentials doc is warned but not fatal — recreate it.
      console.warn(`[dsh-profile] .credentials.yaml unreadable, recreating: ${err.message}`);
    }
    doc = {};
  }
  doc.version = 1;
  doc.refs = doc.refs && typeof doc.refs === "object" ? doc.refs : {};
  let changed = false;
  for (const ref of CREDENTIAL_REFS) {
    const val = process.env[ref]?.trim();
    if (val && doc.refs[ref] !== val) { doc.refs[ref] = val; changed = true; }
  }
  // User-managed provider keys (Models page). These come from llm-providers.json,
  // not process.env; stale refs (a deleted provider) are pruned so a removed key
  // doesn't linger in the credentials file.
  try {
    const userLlm = await import("./llm-providers.js");
    const userRefs = userLlm.credentialRefsForUserProviders();
    const userRefNames = new Set(Object.keys(userRefs));
    for (const [name, val] of Object.entries(userRefs)) {
      if (doc.refs[name] !== val) { doc.refs[name] = val; changed = true; }
    }
    for (const name of Object.keys(doc.refs)) {
      if (name.startsWith("LLM_PROVIDER_KEY_") && !userRefNames.has(name)) {
        delete doc.refs[name];
        changed = true;
      }
    }
  } catch (e) {
    console.warn(`[dsh-profile] user credential refs unavailable: ${e?.message || e}`);
  }
  // Third layer (ciyuan-account-lane, design D1/D6): in a hosted cell — one
  // identity per store — a bound 词元 account key overrides the deployment seed
  // the loop above just (re)asserted for the 词元 provider ref, so the next LLM
  // request bills the user's own account. No owner (shared single-process
  // store) or no live key (unbound / stale) leaves the seed in place: that is
  // the fallback, not a special case.
  if (opts.cellOwnerEmail) {
    try {
      const [{ envRefForProvider }, ciyuanAccount] = await Promise.all([
        import("./llm-providers.js"),
        import("./ciyuan-account-credentials.js"),
      ]);
      const userKey = ciyuanAccount.liveToken(opts.cellOwnerEmail);
      // `denySeedFallback` (single-tenant-model-lane D3): a single-tenant
      // deployment must NOT quietly serve on our account when the owner has no
      // live key — there, "fall back to the deployment seed" moves the billing
      // party back to us, which is exactly the ambiguity the appliance exists to
      // remove. Remove the refs instead so the lane reports "no key" honestly.
      if (!userKey && opts.denySeedFallback) {
        const refs = ["LLM_API_KEY", ...CIYUAN_EXTRA_KEY_REFS, ...CIYUAN_PROVIDER_IDS.map((id) => envRefForProvider(id))];
        for (const ref of refs) {
          if (Object.hasOwn(doc.refs, ref)) {
            delete doc.refs[ref];
            changed = true;
          }
        }
      }
      if (userKey) {
        // The reserved env route (LLM_API_KEY) is where production actually
        // serves models (the volces route over LLM_BASE_URL), so the override
        // must carry it too — the env seed loop above restores it on unbind.
        const refs = ["LLM_API_KEY", ...CIYUAN_EXTRA_KEY_REFS, ...CIYUAN_PROVIDER_IDS.map((id) => envRefForProvider(id))];
        for (const ref of refs) {
          // Create-if-absent, not update-if-present: two of these names can
          // legitimately not exist yet —
          //   · LLM_API_KEY              the reserved env route
          //   · DEEPSEEK_API_KEY         what dsh's bundled provider reads
          // On a deployment with no seed key (the appliance: LLM is
          // cloud_locked and ships separately) the seed loop above writes
          // nothing, so `Object.hasOwn` was always false and the customer's key
          // never landed — card showed "connected", every turn failed with
          // `no API key for provider route` (2026-11-19 real-machine finding).
          if (doc.refs[ref] !== userKey) {
            doc.refs[ref] = userKey;
            changed = true;
          }
        }
      }
    } catch (e) {
      console.warn(`[dsh-profile] ciyuan account override unavailable: ${e?.message || e}`);
    }
  }
  // Always (re)write on first run (file absent) so perms are set; otherwise
  // only write when a ref changed — OR when the file on disk still violates
  // the single-line invariant. The second condition is load-bearing: a folded
  // file was written by an older writer (or edited by hand) and would then
  // never self-heal, because folding is invisible to the "did a ref change"
  // diff — the parsed value is identical. Leaving it folded is the exact
  // state that leaked a PAT into a transcript.
  const absent = !existsSync(credentialsPath);
  const unsafeFormat = typeof raw === "string" && BLOCK_SCALAR_RE.test(raw);
  if (!changed && !absent && !unsafeFormat) return { path: credentialsPath, changed: false };
  // Invariant (credential-file-format): values MUST stay on one line and be
  // quoted. js-yaml folds long values into a `>-` block scalar past lineWidth
  // (default 80), and a folded ref is invisible to line-oriented extraction
  // (`grep`+`sed`) — a skill reading the file that way gets an empty string,
  // which in 2026-10-12 led an agent to print the file and leak the PAT into
  // its transcript. `lineWidth: -1` disables folding (0 does NOT: it means
  // "stay within zero columns"); forceQuotes keeps the value boundary explicit.
  atomicWriteTextSync(credentialsPath, yaml.dump(doc, { lineWidth: -1, forceQuotes: true }));
  try { chmodSync(credentialsPath, 0o600); } catch { /* perms best-effort on some FS */ }
  console.log(`[dsh-profile] wrote credentials store (${Object.keys(doc.refs).join(", ") || "empty"}) → ${credentialsPath}`);
  return { path: credentialsPath, changed: true };
}

// Build a dsh child env that inherits the parent env MINUS the upstream API
// keys, so dsh-credentials-local's .credentials.yaml is the winning resolution
// layer (the inherited-env layer would otherwise shadow it). The parent keeps
// its own process.env for server-side consumers (documents RAG).
// Returns null when no upstream keys are configured (no scrubbing needed —
// caller passes null and HarnessClient inherits process.env as before).
export function buildScrubbedEnv() {
  // Two scrubs, one purpose: the child must not be able to act as the platform.
  //   · CREDENTIAL_REFS — the user provider keys, so dsh-credentials-local's
  //     .credentials.yaml stays the winning layer (design D3);
  //   · platform credential material (supply-gates 3.3) — the platform's own
  //     tokens/URLs. A bundle runs INSIDE this child; leaving these inherited
  //     would hand every supplied bundle the platform's identity, and the build
  //     gate that refuses them in declarations would be decorative.
  const platformKeys = platformCredentialKeysIn(process.env);
  const hasAny = CREDENTIAL_REFS.some((r) => process.env[r]?.trim()) || platformKeys.length > 0;
  if (!hasAny) return null;
  const env = { ...process.env };
  for (const ref of CREDENTIAL_REFS) delete env[ref];
  for (const key of platformKeys) delete env[key];
  return env;
}

// ── MCP server patch (dsh-mcp-client) ─────────────────────────────────────────
// dsh-mcp-client is a cordis LOADER entry (not a settings.yaml section): one
// plugin instance per MCP server, declared in a `--patch` overlay so the user's
// cordis.patch.yml stays untouched. Tool naming is mcp__<serverName>__<rawName>,
// the same convention the host's WS protocol already speaks, so the migration
// is invisible to anything that references tool names. failOnStartupError:false
// on every entry preserves "failed MCP server doesn't block startup" (Task 4.5);
// the plugin's default reconnect (500ms→30s backoff, 10 attempts) covers an OC
// runtime that boots in parallel with server.js (no host-side retry needed).
const PROFILE_NAME = process.env.DSH_PROFILE || "platform";
const MCP_PATCH_PATH = mcpPatchPathFromEnv();
// Read-only accessor for callers that verify what the child will actually see
// (pack install's mcpRoster self-check needs the exact path the composer uses).
export function mcpPatchPath() {
  return MCP_PATCH_PATH;
}

// ── DSH home bootstrap ───────────────────────────────────────────────────────
// A hosted cell gets a FRESH DSH_HOME per user, so nothing about the profile
// can be assumed to exist the way it does in a long-lived ~/.dsh: dsh refuses
// to boot with `profile "platform" does not exist`, and even with the scaffold
// present it cannot resolve its bundles without the installed module tree.
// Materialize the scaffold from dsh-profile-template/ (the same four files the
// Dockerfile copies) and link the deployment's read-only module tree in, so
// every cell resolves identical code without a per-user install.
const TEMPLATE_DIR = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template");
const SCAFFOLD_FILES = ["package.json", "pnpm-workspace.yaml", "cordis.yml", "cordis.patch.yml"];
// Two module levels matter: `profiles/node_modules` carries the bundles dsh
// composes (dsh-base, …), and `profiles/<name>/node_modules` carries the
// profile's own pinned deps (dsh-sdk-jsonrpc-server, dsh-agent-presets) that
// the preset bridge imports by bare specifier.
const MODULE_LINK_DIRS = [join("profiles", "node_modules"), join("profiles", PROFILE_NAME, "node_modules")];
// The deployment's installed dsh tree. Distinct from DSH_HOME only when DSH_HOME
// is a per-user cell home; in dev/desktop they are the same directory.
const SHARED_DSH_HOME = process.env.DSH_SHARED_HOME || join(homedir(), ".dsh");

export function ensureDshHome() {
  const profileDir = join(DSH_HOME, "profiles", PROFILE_NAME);
  mkdirSync(profileDir, { recursive: true });
  for (const file of SCAFFOLD_FILES) {
    const target = join(profileDir, file);
    if (!existsSync(target)) copyFileSync(join(TEMPLATE_DIR, file), target);
  }
  for (const dir of MODULE_LINK_DIRS) {
    const link = join(DSH_HOME, dir);
    const shared = join(SHARED_DSH_HOME, dir);
    if (existsSync(link) || resolve(shared) === resolve(link) || !existsSync(shared)) continue;
    try {
      symlinkSync(shared, link, "dir");
    } catch (err) {
      console.warn(`[dsh-profile] could not link shared dsh modules at ${dir}: ${err.message}`);
    }
  }
  linkProfilePinnedModules();
}

// The dsh loader resolves the profile's bare-specifier plugins ONLY from the
// profile's own node_modules (profiles/<name>/node_modules) — never from the
// app's top-level tree. Deployments provision that dir out-of-band (shared
// homes, Dockerfile installs, hand-made symlinks on dev machines); a packaged
// desktop install ships none of that, so the child died on the first bare
// import (win-install-smoke v1.3.2–v1.3.4: @deepseek-ai/dsh-sdk-jsonrpc-
// server unresolvable). Link the app's OWN copy in — the same package.json
// dependency that puts it in the installer also serves as the resolution
// source. junction on Windows (no admin rights needed); no-op when the
// deployment already provides one.
// The dsh loader imports profile bridge plugins with PLAIN module resolution
// anchored at the profile dir, so their bare-specifier imports resolve up the
// profile's own node_modules chain — never the app's tree, and never the dsh
// nested runtime. Deployments provision that dir out-of-band (shared homes,
// Dockerfile installs, hand-made symlinks on dev machines); a packaged desktop
// install ships none of it, so the child died on the first bare import
// (win-install-smoke v1.3.2–v1.3.4). Link EXACTLY the packages the bridges
// import, all pinned in the app's top-level tree at the server generation
// (rc.5) the bridges are built against. Deliberately NOT a scope blanket:
// the child runtime's own plugin names (dsh-llm-*, cordis-plugin-*, …) must
// keep resolving from the dsh nested tree — a top-level shadow there mixes
// the rc.2 runtime generation with the rc.5 server generation and explodes
// on first import (missing rc.2-only exports). No-op where a link exists.
const PROFILE_BRIDGE_PACKAGES = [
  "@deepseek-ai/schemastery",
  "@deepseek-ai/dsh-session",
  "@deepseek-ai/dsh-tools",
  "@deepseek-ai/dsh-sdk-jsonrpc-server",
];

// Whitelisted bundles (add-dsh-plugin-supply) resolve through the profile's own
// module chain like everything else the profile composes. The image layout gets
// that for free (profiles/<name>/node_modules is ONE symlink to the whole
// matrix tree), but the packaged-desktop layout links package-by-package — so
// every bundle the template declares beyond the six shipped names joins the
// pinned link set here, sourced from the runtime tree exactly like the bridge
// packages. Read from the template (never a frozen list): the operator's
// whitelist edit is the template's bundles list itself.
const BUILTIN_PROFILE_BUNDLES = new Set([
  "@deepseek-ai/dsh-base",
  "@deepseek-ai/dsh-web-app",
  "@deepseek-ai/dsh-headless",
  "@deepseek-ai/dsh-sdk-app",
  "@deepseek-ai/dsh-sdk-minimal",
  "@deepseek-ai/dsh-acp-app",
]);

function declaredWhitelistBundles() {
  try {
    const manifest = JSON.parse(readFileSync(join(TEMPLATE_DIR, "package.json"), "utf8"));
    const bundles = manifest?.dsh?.profile?.bundles;
    if (!Array.isArray(bundles)) return [];
    return bundles.filter((b) => typeof b === "string" && b !== "" && !BUILTIN_PROFILE_BUNDLES.has(b));
  } catch {
    return [];
  }
}

function pinnedProfilePackages() {
  return [...new Set([...PROFILE_BRIDGE_PACKAGES, ...declaredWhitelistBundles()])];
}
const PROFILE_MODULE_DIR = join("profiles", PROFILE_NAME, "node_modules");
const APP_NODE_MODULES = join(dirname(fileURLToPath(import.meta.url)), "node_modules");
// The tree the dsh binary actually runs from — DSH_BIN's own node_modules
// (the image pins it to /opt/dsh; the desktop has no DSH_BIN and the app tree
// IS the runtime). Bridge-package links must come from THIS tree: linking the
// app tree's copies into a cell whose runtime is the matrix install gives the
// bridge a second instance of dsh-tools at a different realpath, and the two
// TOOL_RUNTIME_SCHEDULER Symbols stop matching (every tool call dies on
// undefined.prepare — 2026-10-09 sha-e956091). Same realpath as the flat
// profiles/node_modules fallback keeps the identity single.
const RUNTIME_NODE_MODULES = (() => {
  const bin = process.env.DSH_BIN || "";
  const marker = `${sep}node_modules${sep}`;
  const idx = bin.lastIndexOf(marker);
  if (idx !== -1) {
    const candidate = bin.slice(0, idx + marker.length - 1);
    if (existsSync(join(candidate, "@deepseek-ai", "dsh-tools", "package.json"))) return candidate;
  }
  return APP_NODE_MODULES;
})();

/**
 * Is `entry`'s PARENT still inside `moduleDir` once symlinks are resolved?
 *
 * The cleanup below deletes "stale" entries BY PATH, and a path is not a
 * location: when any component between `moduleDir` and the entry is a symlink,
 * `rmSync(join(moduleDir, pkg))` deletes in the tree on the FAR side. Measured
 * 2026-11-11 — `~/.dsh/profiles/platform/node_modules/@deepseek-ai` was left
 * EMPTY (every pinned package gone) while the unit-suite log showed only four
 * unrelated assertion failures; the entry's parent was a link into another
 * install.
 *
 * Returns false whenever containment cannot be PROVEN (dangling link, missing
 * directory, unreadable path): refusing to delete on a guess is the point. A
 * skipped cleanup only costs a re-link attempt; a wrong one costs somebody
 * else's install.
 */
function resolvesInside(moduleDir, entry) {
  try {
    const root = realpathSync(moduleDir);
    const parent = realpathSync(dirname(entry));
    return parent === root || parent.startsWith(root + sep);
  } catch {
    return false;
  }
}

function linkProfilePinnedModules() {
  const moduleDir = join(DSH_HOME, PROFILE_MODULE_DIR);
  // The deployment may hand the profile its WHOLE tree as one symlink — the
  // image layout ($DSH_HOME/profiles/<name>/node_modules → /opt/dsh/node_modules,
  // the frozen matrix install). Every entry seen through it then belongs to
  // the deployment, and "clearing" one rms THROUGH the symlink: the real
  // package leaves the frozen tree, the app's copy takes its place, and the
  // generations mix (rc.2 runtime + rc.5 server). Observed on image-publish
  // 37847464206: the boot smoke passed, the platform's own boot mutated
  // /opt/dsh, and the contracts step then reported four packages "resolving
  // outside the candidate tree" with the child dead at handshake.
  //
  // So when the module dir is itself a symlink, it is ENTIRELY the
  // deployment's: never write an entry into it, not even a missing one. An
  // earlier revision linked the absent packages there and that was worse than
  // the mutation it replaced: the links pointed at the APP tree's copies
  // (dsh-tools rc.1 / dsh-session rc.5) while the runtime boots from the
  // matrix tree (rc.2), so the child loaded TWO instances of dsh-tools — two
  // TOOL_RUNTIME_SCHEDULER Symbols — and every tool call died with
  // "Cannot read properties of undefined (reading 'prepare')" (2026-10-09
  // prod roll sha-e956091, reproduced in-browser; chat turns without tools
  // worked, which is what made it look like a skill problem). Absence is the
  // deployment's business too: the matrix closure is complete, and dsh's own
  // boot healer fills the flat profiles/node_modules fallback. A real module
  // dir is ours to manage: stale leftovers there (the desktop v1.3.6 "exists
  // and is not a symlink" child death) are cleared and re-pointed at the app
  // copy.
  let moduleDirIsLink = false;
  try {
    moduleDirIsLink = lstatSync(moduleDir).isSymbolicLink();
  } catch {
    /* absent — the link loop below creates it */
  }
  if (moduleDirIsLink) {
    // Deployment-provisioned: touch nothing of the deployment's — except our
    // OWN earlier poison. A revision before this one linked the absent
    // packages here, pointing at the app tree; those links split the module
    // identity (see the note above) and must go. Only links whose target sits
    // under the APP tree (and NOT under the runtime tree — the desktop has no
    // DSH_BIN, so there they are the same place) are ours to remove; real
    // dirs (the deployment's own install) and links elsewhere are left alone.
    // The runtime then resolves through the flat profiles/node_modules
    // fallback that dsh's boot healer maintains from the matrix install.
    const appRoot = realpathSync(APP_NODE_MODULES);
    const runtimeRoot = realpathSync(RUNTIME_NODE_MODULES);
    if (appRoot === runtimeRoot) return; // desktop layout: nothing of ours can be poison here
    for (const pkg of pinnedProfilePackages()) {
      const link = join(moduleDir, pkg);
      let st = null;
      try {
        st = lstatSync(link);
      } catch {
        continue;
      }
      if (!st.isSymbolicLink()) continue;
      let target = "";
      try {
        target = realpathSync(link);
      } catch {
        continue; // dangling — not ours to judge
      }
      if (target === appRoot || target.startsWith(appRoot + sep)) {
        if (!resolvesInside(moduleDir, link)) {
          console.warn(
            `[dsh-profile] refusing to remove ${pkg} at ${link}: its parent resolves outside the profile module dir (delete-through-symlink guard)`,
          );
          continue;
        }
        try {
          rmSync(link);
          console.log(`[dsh-profile] removed app-tree ${pkg} link from the deployment module dir (module-identity poison)`);
        } catch (err) {
          console.warn(`[dsh-profile] could not remove poisoned ${pkg} link at ${link}: ${err.message}`);
        }
      }
    }
    return;
  }
  for (const pkg of pinnedProfilePackages()) {
    const link = join(moduleDir, pkg);
    const source = join(RUNTIME_NODE_MODULES, pkg);
    if (!existsSync(source)) continue;
    let existing = null;
    try {
      existing = lstatSync(link);
    } catch {
      existing = null;
    }
    if (existing) {
      if (existing.isSymbolicLink()) {
        let same = false;
        try {
          same = realpathSync(link) === realpathSync(source);
        } catch {
          same = false; // dangling link — relink below
        }
        if (same) continue;
      }
      // NEVER delete through a symlinked component: the entry may live in another
      // install (see resolvesInside).
      if (!resolvesInside(moduleDir, link)) {
        console.warn(
          `[dsh-profile] refusing to clear ${pkg} at ${link}: its parent resolves outside the profile module dir (delete-through-symlink guard)`,
        );
        continue;
      }
      try {
        rmSync(link, { recursive: true, force: true });
      } catch (err) {
        console.warn(`[dsh-profile] could not clear stale ${pkg} at ${link}: ${err.message}`);
        continue;
      }
    }
    try {
      mkdirSync(dirname(link), { recursive: true });
      // Same rule for the WRITE: linking into a directory that resolves outside
      // moduleDir mutates the far side just like a delete would.
      if (!resolvesInside(moduleDir, link)) {
        console.warn(
          `[dsh-profile] refusing to link ${pkg} at ${link}: its parent resolves outside the profile module dir (delete-through-symlink guard)`,
        );
        continue;
      }
      symlinkSync(source, link, process.platform === "win32" ? "junction" : "dir");
      console.log(`[dsh-profile] linked ${pkg} into the profile node_modules (packaged resolution)`);
    } catch (err) {
      console.warn(`[dsh-profile] could not link ${pkg}: ${err.message}`);
    }
  }
}

// Satellites the per-cell MCP host may serve (share-mcp-satellites-per-cell).
// Membership is NOT a convenience list: a satellite belongs here only if its
// startup env is cell-scoped. Member-scoped servers (library collections,
// websearch user key, fd-memory member token) and the session-scoped `actions`
// (DSH_SESSION_ID) MUST stay per-runtime — pairing them through a shared host
// would show one member's view to another. The unit test in
// scripts/test-mcp-satellite-sharing.mjs asserts this list against the
// satellites' actual env reads, so adding a member-scoped server here fails.
export const SHARED_SATELLITE_SERVERS = Object.freeze(sharedSatelliteNames());

// Can this satellite be served once per CELL? Only if nothing in its config is
// per-tenant: an explicit credential hook, a credential ref, or any envRef
// (those resolve to a user's token/collection). Kept as one exported predicate
// because two call sites must never disagree — the patch rewrite below and the
// host's spawn list (mcp.shared.json). A disagreement shows up as the host
// spawning a copy that each dsh ALSO spawns, i.e. strictly worse than no
// sharing at all.
export function isShareableSatellite(name, config) {
  if (!SHARED_SATELLITE_SERVERS.includes(name)) return false;
  if (config?.credentialEnv || config?.credentialRef || config?.credential) return false;
  if (Array.isArray(config?.envRefs) && config.envRefs.length) return false;
  // A cell can host several fleets/tenants, so a cell- or tenant-scoped server
  // must never be hoisted into the ONE per-cell host. Off = unchanged.
  if (mcpScopeMode() !== "off") {
    const scope = config?.mcpScope;
    if (scope === "cell" || scope === "tenant") return false;
  }
  return true;
}

// Gray-rollout switch for the shared browser lane (slim-browser-lane-footprint):
// `BROWSER_SHARED_CELLS` is a comma/space list of owner emails, or "*" for all.
// Unset/empty = everyone (the normal steady state after the rollout completes).
export function sharedCellAllowed(ownerEmail, env = process.env) {
  const raw = (env.BROWSER_SHARED_CELLS || "").trim();
  if (!raw) return true;
  const wanted = raw
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (wanted.includes("*")) return true;
  if (!ownerEmail) return false;
  return wanted.includes(String(ownerEmail).trim().toLowerCase());
}

// Map one host MCP config ({command,args,env,cwd} stdio | {url,headers} http) to
// a dsh-mcp-client cordis loader entry. Unknown shape → null (skipped, warned).
// `scopedEnv` (optional name→value map) overrides process.env for envRefs
// resolution — the per-cell scoped-credential injection point (below).
// Per-server startup budget (openspec: copilot-cold-boot D1). dsh-mcp-client
// awaits connect+tool-sync per server during initialize and has no whole-attempt
// deadline by default; a cold wake with 20 servers measured 38s because of it
// (≈2s/server). A budget turns "one dead server" into "one promptly-failed
// server": activation resolves at the budget, the cell becomes ready, and the
// existing reconnect policy picks the server up later.
const MCP_STARTUP_TIMEOUT_DEFAULT_MS = 1500;
// Remote (streamable-http) servers pay the SAME resolve+connect+tools/list
// sequence as a local child, but every step crosses the network. 1500ms only
// ever fit local stdio children. Handshakes are concurrent (dsh 0.2.2's
// loader), so a generous 15s budget no longer protects throughput: ONE slow
// non-core server becomes the ready barrier. Bound non-core remote servers to
// 4s; dsh-mcp-client's reconnect picks them up once they answer. Core servers
// (notably the remote fd-memory) keep 15s so a conversation's tools stay there.
// Override with MCP_REMOTE_STARTUP_TIMEOUT_MS.
//
// The 4s budget is only safe because reconnect is unbounded-ish (see
// MCP_RECONNECT_DEFAULT). Measured 2026-12-02: N servers fan out through one
// gateway hop, so 11 of 27 healthy servers exceed 4s when they start together
// (slowest 9.5s) even though each takes 100-800ms alone. Those timeouts are
// EXPECTED and transient; what matters is that a retry (one server, no
// fan-out) succeeds in ~100ms. The client's own default — give up after 10
// consecutive failures and unregister the tools until the host restarts — is
// what made fd-open-data-mcp's 46 tools disappear from a live chat session:
// the child had been up for an hour, well past the ~2.5min the default budget
// covers.
const MCP_REMOTE_STARTUP_TIMEOUT_DEFAULT_MS = 4000;
const MCP_CORE_REMOTE_STARTUP_TIMEOUT_DEFAULT_MS = 15000;
// Per-server budget pins: a server whose measured cold start does not fit the
// 4s ready budget AND whose absence is a functional outage (a pack's face
// calls it) gets the core budget instead. Deliberately a lookup table, not a
// rule — every server not named here keeps the tier budget it already had.
const MCP_STARTUP_BUDGET_PINS = Object.freeze({
  // 2026-12-08, cell 3fdc: handshake 1.57/1.57/2.95s, 4s budget, and the
  // client's close-unconfirmed path dropped it for the child's whole life.
  "fd-commitment-registry": 15000,
});
// Reconnect policy for every remote entry. maxAttempts 200 at a 30s ceiling is
// ~100 minutes of coverage — long enough that a gateway hiccup or a
// saturated startup window cannot permanently unregister a healthy server,
// while the exponential backoff keeps it to one probe per 30s, not a hot loop.
export const MCP_RECONNECT_DEFAULT = Object.freeze({
  initialDelayMs: 500,
  maxDelayMs: 30000,
  maxAttempts: 200,
});
// Core startup set (copilot-cold-boot D2): the servers a conversation needs to
// be useful. Activation is serial (~1.5s/server measured), so this list is the
// difference between a ~10s ready and a ~30s one. Everything else is deferred to
// the post-ready hot-swap.
export const MCP_STARTUP_CORE_NAMES = Object.freeze(startupCoreNames());

// Tiered startup exists to cut cold-boot latency: boot a core-only patch, let
// the human talk, then deliver the deferred servers by rewriting the watched
// patch (HMR hot-swap). Its deferred half is therefore ONLY deliverable where
// the hot-swap is live. With PLATFORM_MCP_HOTSWAP=0 the write-then-restart
// sequence re-enters the same boot composition it was trying to escape, so the
// runtime keeps publishing the core set and every non-core server stays out of
// the child's tool registry — live 2026-12-08: mcp.patch.yml 27 inserts,
// `deferred 20 server(s) written and child restarted`, registry 11 servers /
// 101 tools across three generations, no mcp-client(...) log for any of them.
// Tiering without a hot-swap is a promise with no delivery channel, so it is
// off by construction in that mode: one full patch at boot, nothing deferred.
export function mcpTieringEnabled(env = process.env) {
  const tiering = env?.MCP_STARTUP_TIERING;
  const hotswap = env?.PLATFORM_MCP_HOTSWAP;
  if (tiering === "0") return false;
  return hotswap !== "0";
}

export function mcpStartupCore(env = process.env) {
  const raw = String(env?.MCP_STARTUP_CORE || "").trim();
  if (!raw) return MCP_STARTUP_CORE_NAMES;
  return raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
}
// mcpStartup axis (runtime-profile-tier): narrow a served MCP set to the
// deployment-configured core startup set. The core names still come from the
// deployment config (mcpStartupCore env) — this only filters to that set.
export function filterCoreStartupMcp(entries, env = process.env) {
  const core = new Set(mcpStartupCore(env));
  return (entries ?? []).filter((s) => core.has(s?.config?.serverName ?? s?.id));
}
export function mcpStartupBudget(env = process.env, remote = false, core = false) {
  const raw = Number(env?.[remote ? "MCP_REMOTE_STARTUP_TIMEOUT_MS" : "MCP_STARTUP_TIMEOUT_MS"]);
  const fallback = remote
    ? core ? MCP_CORE_REMOTE_STARTUP_TIMEOUT_DEFAULT_MS : MCP_REMOTE_STARTUP_TIMEOUT_DEFAULT_MS
    : MCP_STARTUP_TIMEOUT_DEFAULT_MS;
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}
function isRemoteMcpEntry(e) {
  return e?.config?.transport === "streamable-http" || typeof e?.config?.url === "string";
}
// Per-server reconnect jitter (0..1000ms), derived from the name so a given
// server always lands on the same offset. Without it every server that times
// out in one generation retries on the identical 500ms→1.5s→3.5s ladder, so
// the next generation collides the same way and times out the same way: the
// set of registered servers freezes (measured 2026-12-03: 19 of 40 for hours,
// unchanged across 20 samples). The offset is stable, not random, so a boot
// stays reproducible.
function reconnectJitterMs(serverName) {
  let h = 0;
  for (const ch of String(serverName)) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return Math.abs(h) % 1000;
}

// `deferredTier` marks the write that happens AFTER the runtime is ready and
// carries every non-core server. Those entries are not on the readiness path,
// so billing them against the 4s ready budget is what silently dropped them:
// initialize + tools/list share one window, and a big server under fan-out
// takes 4.5–5s (measured 2026-12-03). The deferred tier gets the core (15s)
// budget instead — the human already has a workspace by then.
//
// Exported for the runner/compose path (openspec: deferred-mcp-mount-after-ready
// 1.2): the post-ready deferred write there must reuse THIS branch, not re-derive
// its own budget. One budget definition, both execution targets.
export function applyMcpStartupBudget(entries, { deferredTier = false } = {}) {
  const core = new Set(mcpStartupCore());
  for (const e of entries || []) {
    if (!e?.config || typeof e.config !== "object") continue;
    const remote = isRemoteMcpEntry(e);
    if (deferredTier && remote) {
      // The deferred write is off the readiness path, so nothing here should
      // inherit a READY deadline — not even one the site config pinned at 4s.
      // Raising (never lowering) keeps an operator's larger explicit value.
      const floor = mcpStartupBudget(process.env, remote, true);
      if (e.config.startupTimeoutMs === undefined || e.config.startupTimeoutMs < floor) {
        e.config.startupTimeoutMs = floor;
      }
    } else if (e.config.startupTimeoutMs === undefined) {
      e.config.startupTimeoutMs = mcpStartupBudget(process.env, remote, remote && core.has(e.config.serverName));
    }
    // Measured cold start, not a theory: on cell 3fdc (2026-12-08) the
    // fd-commitment-registry endpoint answered 200 in 0.48–2.00s per call and
    // 1.57–2.95s for the full initialize→initialized→tools/list handshake,
    // while this entry carried the 4s READY budget. The server is what the
    // installed pack's face calls, so "not ready in 4s" is a functional outage,
    // not a ready-barrier trade-off — and the client's close-unconfirmed path
    // (see patches/dsh-mcp-client-*.patch) then ended it for good. Raise only:
    // an operator's larger explicit value still wins, and every other server
    // keeps the budget it had.
    const pinned = MCP_STARTUP_BUDGET_PINS[e.config.serverName];
    if (pinned !== undefined && (e.config.startupTimeoutMs === undefined || e.config.startupTimeoutMs < pinned)) {
      e.config.startupTimeoutMs = pinned;
    }
    // A remote entry's 4s budget is a READY deadline, not an availability
    // deadline: under fan-out it is expected to time out on healthy servers.
    // Availability is the reconnect policy's job — and the client's default
    // gives up after 10 attempts, unregistering the tools for the child's
    // whole lifetime. A per-entry `reconnect` still wins if one is set.
    // The per-name offset above breaks the lockstep; it only matters on the
    // reconnect path, which a sufficient budget should rarely reach.
    if (remote) {
      e.config.reconnect = {
        ...MCP_RECONNECT_DEFAULT,
        initialDelayMs: MCP_RECONNECT_DEFAULT.initialDelayMs + reconnectJitterMs(e.config.serverName),
        ...(e.config.reconnect || {}),
      };
    }
  }
  return entries;
}

async function toMcpClientEntry(name, config, scopedEnv = null, ownerEmail = null) {
  if (!config || typeof config !== "object") return null;
  const entry = {
    id: `mcp-${name}`,
    name: "@deepseek-ai/dsh-mcp-client",
    config: {
      serverName: name,
      failOnStartupError: false,
      // Per-server override (mcp.json may declare its own budget); the global
      // pass below fills the rest.
      ...(Number.isFinite(config.startupTimeoutMs) && config.startupTimeoutMs > 0
        ? { startupTimeoutMs: config.startupTimeoutMs }
        : {}),
      // Operator escape hatch, same shape as startupTimeoutMs: a server that
      // genuinely should give up fast can say so in mcp.json.
      ...(config.reconnect && typeof config.reconnect === "object" ? { reconnect: config.reconnect } : {}),
    },
  };
  if (config.command) {
    entry.config.transport = "stdio";
    entry.config.command = config.command;
    if (config.args) entry.config.args = config.args;
    // envRefs: names of environment variables to forward EXPLICITLY. dsh's
    // subprocess layer scrubs credential-shaped names (KEY/PASSWORD/SECRET/
    // TOKEN) from MCP children, so e.g. SEARCH_RELAY_TOKEN never survives the
    // ambient-env hop — dsh-subprocess's sanctioned path for a deliberate
    // credential is exactly this per-entry env, merged after its scrub. Only
    // NAMES live in the manifest/DB (git-safe); values resolve here from
    // process.env at every patch write, so a rotated token lands on the next
    // restart/HMR swap. An unset ref is warned and omitted — the server
    // degrades to its own "not configured" behavior.
    // `scopedEnv` wins per NAME (add-mcp-credential-hygiene D3): a platform-
    // wide secret is substituted with the per-cell derived value so a patch
    // never carries the shared one while scoped derivation is configured.
    // `envRefsOptional` names are resolved the same way but stay SILENT when
    // unset — the user's own search key (add-search-byok) is absent for most
    // users by design, and a warning would be noise, not a degradation. The
    // resolution set is the UNION: an optional name must still be forwarded
    // when present, so it cannot live outside the loop.
    if (Array.isArray(config.envRefs) || Array.isArray(config.envRefsOptional)) {
      const optional = new Set(Array.isArray(config.envRefsOptional) ? config.envRefsOptional : []);
      const refs = [...new Set([...(config.envRefs ?? []), ...optional])];
      const resolved = {};
      for (const ref of refs) {
        const v = scopedEnv?.[ref] ?? process.env[ref];
        if (v == null || v === "") {
          if (!optional.has(ref)) {
            console.warn(`[dsh-profile] MCP "${name}" envRef ${ref} is not set; the server may run degraded`);
          }
          continue;
        }
        resolved[ref] = v;
      }
      if (Object.keys(resolved).length) entry.config.env = { ...(config.env || {}), ...resolved };
    } else if (config.env) {
      entry.config.env = config.env;
    }
    // credentialEnv override (add-crm-desk-pack-embed D2): names mapped to a
    // credential ref take the OWNER's live token for that ref — the BYOK value
    // rides the patch for this user's cell only. The omission rule upstream in
    // writeMcpPatch guarantees live credentials here for authenticated users;
    // a machine owner (null ownerEmail) never enters this branch.
    if (config.credentialEnv && typeof config.credentialEnv === "object" && ownerEmail) {
      try {
        const refs = await import("./credential-refs.js");
        for (const [envName, ref] of Object.entries(config.credentialEnv)) {
          if (typeof ref !== "string" || !ref) continue;
          const token = refs.liveTokenForRef(ref, ownerEmail, config);
          if (token) entry.config.env = { ...(entry.config.env || {}), [envName]: token };
        }
      } catch (e) {
        console.warn(`[dsh-profile] credentialEnv resolution failed for "${name}": ${e?.message || e}`);
      }
    }
    // Relative command/args are authored against the repo root (where
    // mcp.json lives). The dsh child's cwd is the WORKSPACE and moves on
    // set_workspace, so pin the spawn cwd unless the config sets one — an
    // unpinned relative path breaks the moment the user switches folders.
    // repoRoot, not process.cwd(): hosted cells run from a per-user runtime
    // cwd, which would strand every relative arg (2026-10-01 cutover live
    // finding: websearch-mcp MODULE_NOT_FOUND killed the dsh plugin tree).
    entry.config.cwd = config.cwd || repoRoot(".");
  } else if (config.url) {
    entry.config.transport = "streamable-http";
    entry.config.url = config.url;
    if (config.headers) entry.config.headers = config.headers;
  } else {
    return null;
  }
  return entry;
}

// Gather MCP server configs from every host source, merge (DB wins on name
// collision; a DB-disabled row drops its entry), and write a cordis patch file
// of dsh-mcp-client entries. Returns the patch path, or null when there are no
// servers (caller skips `--patch`). Atomic: temp+rename.
//
// Sources (design D4 — host-side config sources unchanged):
//   mcp.json            — operator config (base layer)
//   SQLite MCP table    — user edits via REST; overrides on collision (Task 4.1)
//
// userGroups (nullable array) role-filters DB rows stamped with
// requiredGroups: a gated row stays in the effective profile only while the
// profile user holds a matching group, so an identity-provider revocation
// lands on the next patch write with no record mutation. null (no
// authenticated identity — auth off) filters nothing.
//
// ownerEmail is the identity the effective profile is generated FOR. It
// resolves the credentials of ref-carrying servers (config.credentialRef,
// dispatched by name through credential-refs.js — registry, connector, …):
// the Authorization header is read from that user's stored credential at each
// write — never from the installed record — so a refreshed token takes effect
// without reinstalling. No live credential for a ref ⇒ that ref's servers are
// omitted with a warning (same shape as the requiredGroups filter), and their
// records survive.
//
// agentPreset (add-pack-agent-scoping) selects the resource scope: a pack
// persona preset applies the subtractive focus layer after the personal
// overlay (see deriveScope); null / a shipped preset composes full.
// noOverlay (add-focus-overlay) suppresses the preset's stored preference
// diff — the probe's derived-vs-derived±overlay report needs the pre-overlay
// composition; every runtime path keeps the default (compose with overlay).

// Per-cell scoped-credential overrides for envRefs resolution
// (add-mcp-credential-hygiene D3). While SEARCH_RELAY_SCOPED_MASTER is set,
// the SEARCH_RELAY_TOKEN injected into a cell's patch is derived for THAT
// cell (scope = SEARCH_RELAY_SCOPE_ID, else the owner email's stable cell
// id) instead of the platform-wide shared value — a leaked patch value is
// attributable and revocable for one cell alone. Returns null (shared-value
// fallback, today's behavior) when derivation isn't configured or can't
// resolve a scope; each miss warns ONCE per process to keep logs sane.
//
// add-websearch-settings: the non-derived fallback now also consults the
// stored layer (Settings → Network search, deployment_config) BEFORE process
// env — the settings surface is the user-facing override; env stays the
// deployment fallback. The scoped derivation above still wins over both.
let scopedEnvWarned = false;
async function relayEnvOverrides(ownerEmail) {
  // Stored layer first (Settings → Network search), independent of the scoped
  // decision — a stored URL must survive even while the TOKEN is derived.
  const out = {};
  try {
    const db = await import("./db.js");
    const { resolveWebsearchRelay, getUserKey } = await import("./lib/websearch-relay.js");
    const { url, token, source } = await resolveWebsearchRelay(db);
    if (source.url === "stored" && url) out.SEARCH_RELAY_URL = url;
    if (source.token === "stored" && token) out.SEARCH_RELAY_TOKEN = token;
    // The user's OWN search key (add-search-byok): rides the patch for THIS
    // user's cell only. Not scoped-derived — derivation protects platform-
    // shared secrets; this is the user's own credential, same exposure class
    // as their registry/connector key.
    const userKey = getUserKey(db, ownerEmail);
    if (userKey) out.SEARCH_USER_KEY = userKey;
  } catch { /* stored layer unavailable — env fallback stands */ }
  // Scoped derivation overrides the TOKEN only (per-cell value); the URL
  // override above is orthogonal and must not be clobbered by the early
  // return this function used to have.
  const scoped = scopedRelayEnvOverrides(ownerEmail);
  if (scoped) Object.assign(out, scoped);
  return Object.keys(out).length ? out : null;
}
function scopedRelayEnvOverrides(ownerEmail) {
  const master = process.env.SEARCH_RELAY_SCOPED_MASTER;
  if (!master) return null;
  const scope = process.env.SEARCH_RELAY_SCOPE_ID || (ownerEmail ? scopeIdForEmail(ownerEmail) : "");
  if (!scope) {
    if (!scopedEnvWarned) {
      scopedEnvWarned = true;
      console.warn("[dsh-profile] SEARCH_RELAY_SCOPED_MASTER set but no scope (no ownerEmail / SEARCH_RELAY_SCOPE_ID); falling back to the shared token");
    }
    return null;
  }
  try {
    const token = deriveScopedToken(master, scope);
    console.log(`[dsh-profile] SEARCH_RELAY_TOKEN derived per cell (scope=${scope})`);
    return { SEARCH_RELAY_TOKEN: token };
  } catch (e) {
    if (!scopedEnvWarned) {
      scopedEnvWarned = true;
      console.warn(`[dsh-profile] scoped token derivation failed (${e?.message || e}); falling back to the shared token`);
    }
    return null;
  }
}

// Authorization-header snapshot of a written MCP patch
// (add-line-credential-renewal D5): dshUpdateMcp diffs the snapshot before and
// after a rewrite to decide restart-vs-HMR. A header-VALUE change (a renewed
// line credential) is NOT trusted to cordis HMR — production 2026-10-24: the
// patch was rewritten with a fresh token, the child kept the old one for three
// rounds, and only a platform restart (re-spawn re-reads the file) fixed it.
// Server add/remove changes keep riding HMR. Returns null when the patch is
// absent/unreadable (first write — nothing to diff, the child carries no
// patch either).
/**
 * Read the injection surface from the patches ACTUALLY on disk
 * (mcp-injection-budget-residual 1.1/1.2).
 *
 * Deliberately reads the files rather than re-deriving from memory: `dsh` loads
 * what is written, so a read-face that computed its own numbers could disagree
 * with the composition log and nobody could tell which was right. Not cached —
 * uninstalling a pack must show up immediately.
 *
 * Never throws: this is an observation surface, not a liveness check.
 *
 * @param {object} [opts]
 * @param {string[]} [opts.candidateDirs] directories holding mcp.patch.yml
 * @returns {{patchPresent: boolean, servers: number, skillRoots: number, skillBytes: number}}
 */
//: Skill tree walk bounds — the roots are usually a handful of SKILL.md files,
//: but a misconfigured root must not turn every /api/ready into a full scan.
//: Depth 3 covers `<root>/<pack>/<skill>/SKILL.md`; anything deeper is skipped
//: and reported via `skillBytesCapped` so the number is not mistaken for a total.
const SKILL_SCAN_MAX_DEPTH = 3;
const SKILL_SCAN_MAX_FILES = 4000;

/** Total bytes of every `SKILL.md` under the given roots (bounded walk).
 *  Returns `{bytes, capped}` — `capped` says the walk hit its own limits, so the
 *  number is a LOWER BOUND, not the total. A caller that reports it as exact
 *  would be claiming a measurement it did not make. */
function sumSkillBytes(roots) {
  if (!Array.isArray(roots) || !roots.length) return { bytes: 0, capped: false };
  let total = 0;
  let seen = 0;
  let capped = false;
  const walk = (dir, depth) => {
    if (capped || depth > SKILL_SCAN_MAX_DEPTH) return;
    let names;
    try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of names) {
      if (capped) return;
      if (seen >= SKILL_SCAN_MAX_FILES) { capped = true; return; }
      seen += 1;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { walk(full, depth + 1); continue; }
      if (entry.isFile() && entry.name === "SKILL.md") {
        try { total += statSync(full).size; } catch { /* skip */ }
      }
    }
  };
  for (const root of roots) {
    if (typeof root === "string" && root) walk(root, 0);
  }
  return { bytes: total, capped };
}

export function readInjectionSurface(dirs = null, extraDirs = null) {
  // Callers pass `{dshHome, profileName}` (or a bare array of candidate dirs,
  // older shape), optionally plus a second argument listing ADDITIONAL
  // directories to read first (the member profile when measuring a post).
  //
  // 为什么要有第二个参数（2026-11-28 实撞）：成员 profile 目录里没有自己的
  // skills.patch.yml（技能面是跟随基础 profile 的），只传第一个参数时本函数
  // 会落到基础 profile 上，把「39 个技能根 / 947KB」记成一个成员岗的注入面。
  // 那是别人的数字，冒充成本岗的——比不报更坏。
  const scoped = Array.isArray(extraDirs) && extraDirs.length > 0;
  const base = Array.isArray(dirs) ? dirs : [dirname(targetPaths(dirs ?? undefined).mcpPatch)];
  // 只测指定目录时（scoped），不把基础 profile 追加进来：「这个岗的注入面」
  // 不能混入别人的技能面。追加只发生在旧调用形状下。
  const candidates = scoped ? [...extraDirs] : base;
  const out = {
    profileDir: candidates[0],
    // 「patch 不在」与「patch 里 0 个 server」是两件事：前者是这台 cell 还没合成过，
    // 后者是合成过但为空。读面把它们混成一个 0，排障时会往错的方向走。
    patchPresent: false,
    servers: 0,
    serverNames: [],
    skillRoots: 0,
    skillBytes: 0,
    skillBytesCapped: false,
    // scoped=true 且没有自己的 skills patch ⇒ 技能面是继承来的，
    // 如实标出来，而不是把父级的数字当自己的。
    skillScopeInherited: scoped,
  };

  for (const dir of candidates) {
    const mcpPatch = join(dir, "mcp.patch.yml");
    if (!existsSync(mcpPatch)) continue;
    // 形状照抄写入端（`[{insert: [{id, config:{serverName}}]}]`），两种都认 ——
    // insert 既可能是数组，也可能（旧写入端）是对象。
    try {
      const doc = yaml.load(readFileSync(mcpPatch, "utf8"));
      const names = [];
      for (const row of Array.isArray(doc) ? doc : []) {
        const insert = row && typeof row === "object" ? row.insert : null;
        if (!insert) continue;
        if (Array.isArray(insert)) {
          for (const entry of insert) {
            const name = entry?.config?.serverName
              ?? (typeof entry?.id === "string" ? entry.id.replace(/^mcp-/, "") : null);
            if (typeof name === "string" && name) names.push(name);
          }
        } else {
          for (const [key, entry] of Object.entries(insert)) {
            const name = entry?.config?.serverName ?? key;
            if (typeof name === "string" && name) names.push(name);
          }
        }
      }
      out.patchPresent = true;
      out.serverNames = names;
      out.servers = names.length;
    } catch {
      // 观测面：坏掉的 patch 不该让读面报错。patchPresent 保持 false —— 解析不
      // 了就不算「读到过 patch」，下一条目还能试。
      continue;
    }

    const skillsPatch = join(dir, "skills.patch.yml");
    if (existsSync(skillsPatch)) {
      try {
        const doc = yaml.load(readFileSync(skillsPatch, "utf8"));
        const rootsRaw = doc?.[0]?.config?.customSkillDirs ?? doc?.[0]?.insert?.[0]?.config?.customSkillDirs;
        const roots = Array.isArray(rootsRaw) ? rootsRaw.filter((d) => typeof d === "string" && d) : [];
        out.skillRoots = roots.length;
        // Byte accounting is stat-based (each SKILL.md's size), not a full
        // read: /api/ready polls this, and reading every body would be
        // wasteful. Bounded by depth and entry caps so a root that points at a
        // large tree (e.g. /app/skills) cannot stall the probe.
        const scanned = sumSkillBytes(roots);
        out.skillBytes = scanned.bytes;
        out.skillBytesCapped = scanned.capped;
      } catch {
        /* a garbled skills patch must not sink the whole read */
      }
    }
    return out;
  }
  return out;
}

export function readPatchAuthorizations(patchPath) {
  try {
    const loaded = yaml.load(readFileSync(patchPath, "utf8"));
    const rows = Array.isArray(loaded) ? loaded : [];
    const out = {};
    for (const row of rows) {
      for (const entry of row?.insert ?? []) {
        const cfg = entry?.config;
        if (!cfg?.serverName) continue;
        const auth = cfg?.headers?.Authorization;
        if (typeof auth === "string" && auth) out[cfg.serverName] = auth;
      }
    }
    return out;
  } catch {
    return null;
  }
}

// True when any existing server's Authorization value changed or a
// ref-carrying server appeared/disappeared between two snapshots — i.e. the
// running child's baked credentials no longer match the patch. Pure.
export function authorizationHeadersChanged(prev, next) {
  if (!prev || !next) return false;
  const names = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const name of names) {
    if (prev[name] !== next[name]) return true;
  }
  return false;
}

// Shared-patch write serialization. Concurrent callers (chat boot, cron,
// custom-preset/overlay routes) all compose from live state into ONE
// mcp.patch.yml; overlapping runs could each compose from the same pre-write
// snapshot and the later rename then clobbers the other's composition — the
// observed "fd-open-data-mcp flaps in/out". Serializing the whole compose+write
// makes the second caller observe the first's effects. A rejected run is
// swallowed from the chain so one failure never wedges every later write.
let sharedPatchChain = Promise.resolve();
// One merged catalog snapshot per composition. Scope union and per-preset tool
// faces each derive EVERY preset; without this they re-merge packs/presets per
// derivation (282 merges for a 139-preset cell, ~14s of the cold wake).
async function composeCatalogView() {
  try {
    return (await import("./catalog.js")).mergedView();
  } catch {
    return null; // deriveScope's own catalog fallback stays intact
  }
}
export function writeMcpPatch(opts = {}) {
  const run = sharedPatchChain.then(() => writeMcpPatchInner(opts));
  sharedPatchChain = run.then(() => {}, () => {});
  return run;
}
async function writeMcpPatchInner({ mcpOverlay, userGroups = null, ownerEmail = null, agentPreset = null, noOverlay = false, workspace = null, enrichmentEnabled = true, dirs = null, returnEntries = false, returnRawEntries = false, dryRun = false, coreOnly = false, deferredTier = false, composeCache = null, activePresets = null, streamingPresets = null, presetPriorities = null } = {}) {
  // `dirs` re-aims this writer at a private home — the same contract every
  // other writer here honors through targetPaths (settings/credentials/
  // presets/tool-filter/overlay). It is not cosmetic: without it the path
  // constants are frozen at import time, so a caller that sets DSH_HOME after
  // an unrelated import chain has already loaded this module writes the
  // developer's REAL ~/.dsh profile instead of its own temp one (that is
  // exactly how the unit lane overwrote a live profile). mcp.json is read from
  // the same private home unless the caller names the file outright.
  const mcpJsonPath = dirs ? (dirs.mcpConfig ?? join(dirs.dshHome, "mcp.json")) : MCP_CONFIG_PATH;
  const patchPath = dirs
    ? join(dirs.dshHome, "profiles", dirs.profileName ?? PROFILE_NAME, "mcp.patch.yml")
    : MCP_PATCH_PATH;
  // 1. mcp.json (operator config, base layer).
  let mcpJsonServers = {};
  try {
    mcpJsonServers = JSON.parse(readFileSync(mcpJsonPath, "utf8")).mcpServers || {};
  } catch { /* no MCP config or parse error — MCP disabled via file */ }

  // Merge: mcp.json base → DB (enabled overrides, disabled drops).
  const servers = { ...mcpJsonServers };
  try {
    const db = await import("./db.js");
    if (db.isDbReady()) {
      const extensionStore = await import("./extension-store.js");
      for (const row of extensionStore.listMcpServers()) {
        if (row.enabled === false) { delete servers[row.name]; continue; }
        if (row.requiredGroups?.length && userGroups !== null &&
            !userGroups.some((g) => row.requiredGroups.includes(g))) {
          delete servers[row.name];
          continue;
        }
        // Sibling gate (cell-mcp-scoped-isolation): per-server mcpScope vs the
        // caller cell/tenant. No-op while MCP_SCOPE_MODE is off.
        if (!mcpScopeKeepsRow(row, userGroups, ownerEmail)) {
          delete servers[row.name];
          continue;
        }
        servers[row.name] = row.config;
      }
      // Per-owner endpoint override (add-user-supplied-credentials L3) must
      // reach the WIRE, not just the REST read: the PUT route saved the URL and
      // rebuilt the patch, but this composition never consulted the override
      // table, so a saved endpoint silently kept talking to the registered one.
      // Rows opt in via `endpointOverridable` (the install path stamps it from
      // the catalog entry); undeclared rows are never touched. Auth-off runs as
      // the machine owner — the same key the REST route writes under.
      try {
        const { ownerKey } = await import("./registry-credentials.js");
        const endpoints = await import("./lib/mcp-endpoints.js");
        const owner = ownerKey(ownerEmail);
        for (const [name, cfg] of Object.entries(servers)) {
          if (!endpoints.isEndpointOverridable(cfg)) continue;
          const override = await endpoints.getOwnerEndpoint({ owner, serverName: name });
          if (override && cfg.url) servers[name] = { ...cfg, url: override };
        }
      } catch (e) {
        console.warn(`[dsh-profile] MCP endpoint override resolution failed: ${e?.message || e}`);
      }
    }
  } catch (e) {
    console.warn(`[dsh-profile] DB MCP read failed; mcp.json/OC only: ${e?.message || e}`);
  }

  // ── Connector injection: one row per binding (add-connector-bindings D4) ──
  // The baseline `connector` row stops being a server and becomes a TEMPLATE:
  // it supplies the transport (url) and nothing else, and the global row is
  // deleted. Every connector row a session gets is a BINDING —
  // `connector:<slot>` — carrying that binding's own scoped token, so one
  // revoked binding cannot take the others' capability with it and no row ever
  // rides a full-authority token that the user did not grant for it.
  //
  // Carve-out: with no owning identity (auth off / machine owner) there is no
  // one to resolve bindings for, so the template row stays exactly as it was —
  // deleting it would remove the connector capability from auth-off installs.
  const connectorTemplate = servers.connector;
  if (connectorTemplate && ownerEmail) {
    delete servers.connector;
    try {
      const bindings = await import("./connector-bindings.js");
      const dbModule = await import("./db.js");
      const installedPacks = dbModule.isDbReady() ? dbModule.listInstalledPacks().map((pack) => pack.packId) : [];
      const rows = bindings.injectionRows(ownerEmail, { installedPacks });
      for (const row of rows) {
        servers[row.name] = {
          ...connectorTemplate,
          // The template's own credentialRef is the retired single-token ref;
          // the binding row carries its slot instead and resolves through the
          // `connector-binding` ref.
          credentialRef: bindings.CONNECTOR_BINDING_CREDENTIAL_REF,
          slot: row.slot,
        };
      }
      if (rows.length === 0) {
        console.log(`[dsh-profile] connector: no authorized binding for ${ownerEmail} — no connector row injected`);
      }
    } catch (e) {
      // Fail closed: the retired global row must not come back as a fallback.
      console.warn(`[dsh-profile] connector binding injection failed for ${ownerEmail}: ${e?.message || e}`);
    }
  }

  // requiresEnv omission (add-crm-desk-bridge D4): an entry whose declared env
  // names are ALL absent from the deployment env is omitted entirely — a
  // server that cannot start (its child exits on missing env) must not ride
  // every patch of every user as a dead entry on deployments that never
  // configured it. Partial presence keeps the entry and falls through to the
  // envRefs warn+degrade semantics in toMcpClientEntry. Applies to the MERGED
  // map, so a bundled/DB row carrying the declaration is honored wherever it
  // landed; a user/admin DB edit without the key is a deliberate override and
  // omits nothing. Info-level by design (spec: omission is a silent normal
  // state, not a warn-grade degradation).
  let userEnvRefs = null;
  if (ownerEmail) {
    try {
      userEnvRefs = await import("./credential-refs.js");
    } catch { userEnvRefs = null; }
  }
  const userHasRef = (ref, config = null) => Boolean(ownerEmail && userEnvRefs?.liveTokenForRef(ref, ownerEmail, config));
  for (const [name, config] of Object.entries(servers)) {
    const required = Array.isArray(config?.requiresEnv) ? config.requiresEnv.filter((v) => typeof v === "string" && v) : [];
    if (!required.length) continue;
    const credentialEnv = config?.credentialEnv && typeof config.credentialEnv === "object" ? config.credentialEnv : {};
    const present = required.filter(
      (v) =>
        (process.env[v] != null && process.env[v] !== "") ||
        (credentialEnv[v] && userHasRef(credentialEnv[v], config)),
    );
    if (present.length === 0) {
      delete servers[name];
      console.log(`[dsh-profile] omitting MCP server "${name}": requiresEnv [${required.join(", ")}] all unset in this deployment`);
    }
  }

  // Browser lane supply gate (add-browser-use-lane, design D2): the lane is
  // composed only where the deployment actually supplies a browser runtime
  // (BROWSER_RUNTIME_PATH exists) or a remote endpoint (BROWSER_CDP_ENDPOINT);
  // BROWSER_LANE=off vetoes both. Otherwise the entry is omitted entirely —
  // the tools simply do not appear in the roster ("模型看不到不存在的腿"),
  // same silent-normal omission family as requiresEnv above. A hand-added
  // DB/mcp.json row without the marker is a deliberate override and skips
  // this gate.
  //
  // Shared shape (slim-browser-lane-footprint, design D5): when the pod sets
  // BROWSER_SHARED_MCP_URL, the lane is a POD-LEVEL service and this cell owns
  // no browser process at all. The entry becomes the streamable-http form
  // ({url}) and drops every stdio field plus the per-cell BROWSER_OUTPUT_DIR
  // injection — the service routes artifacts into the owning cell's workspace
  // instead (task 1.5). No local runtime is required in that shape, and an
  // UNREACHABLE endpoint is NOT a reason to fall back: the entry stays as a url
  // and dsh's ordinary MCP failure path greys the tools out (D6 — falling back
  // would silently recreate the per-cell processes this change removes).
  // BROWSER_LANE=off still wins over a shared endpoint: the operator's kill
  // switch must never leave a lane entry behind.
  for (const [name, config] of Object.entries(servers)) {
    if (config?.laneGate !== "browser") continue;
    const off = (process.env.BROWSER_LANE || "").trim().toLowerCase() === "off";
    if (off) {
      delete servers[name];
      console.log(`[dsh-profile] omitting MCP server "${name}": browser lane disabled by BROWSER_LANE=off`);
      continue;
    }
    const sharedUrl = (process.env.BROWSER_SHARED_MCP_URL || "").trim();
    // Gray switch: BROWSER_SHARED_CELLS narrows the shared shape to a list of
    // owner emails ("*" = everyone). The env is deployment-wide but a rollout
    // must be able to start with ONE test cell — unlisted cells fall through to
    // the per-cell shape below rather than losing the lane entirely. Values are
    // author emails (what an operator actually knows), never cell ids.
    if (sharedUrl && sharedCellAllowed(ownerEmail)) {
      servers[name] = {
        url: sharedUrl,
        ...(config.headers && typeof config.headers === "object" ? { headers: config.headers } : {}),
      };
      console.log(
        `[dsh-profile] browser lane "${name}": shared endpoint ${sharedUrl} — ` +
          "no per-cell browser process, no BROWSER_OUTPUT_DIR (artifacts follow the cell at the service)",
      );
      continue;
    }
    if (sharedUrl) {
      console.log(
        `[dsh-profile] browser lane "${name}": shared endpoint configured but cell "${ownerEmail ?? "(machine)"}" ` +
          "is not in BROWSER_SHARED_CELLS — keeping the per-cell shape for this cell",
      );
    }
    const runtimePath = (process.env.BROWSER_RUNTIME_PATH || "").trim();
    const chromiumPath = (process.env.BROWSER_CHROMIUM_PATH || "").trim();
    const cliPath = (process.env.BROWSER_MCP_CLI || "").trim();
    const endpoint = (process.env.BROWSER_CDP_ENDPOINT || "").trim();
    // Local supply evidence — any of: the browsers dir, the chromium binary, or
    // the MCP CLI file the operator installed. The CLI counts because the
    // desktop opt-in has no image prefix to point at (2026-10-28 verification:
    // docs told desktop users to set BROWSER_MCP_CLI and the gate then omitted
    // the lane, so following the docs produced no lane at all).
    const hasRuntime =
      (runtimePath !== "" && existsSync(runtimePath)) ||
      (chromiumPath !== "" && existsSync(chromiumPath)) ||
      (cliPath !== "" && existsSync(cliPath));
    if (!hasRuntime && !endpoint) {
      delete servers[name];
      console.log(
        `[dsh-profile] omitting MCP server "${name}": browser lane unsupplied (no BROWSER_RUNTIME_PATH, no BROWSER_CDP_ENDPOINT, no BROWSER_SHARED_MCP_URL)`,
      );
      continue;
    }
    // Route the lane's artifacts (page snapshots, screenshots, downloads) into
    // the SESSION's workspace so /api/files can serve them and the resource
    // capture hook accepts them. The MCP sidecar's cwd is not trustworthy for
    // this (it can be a read-only /app), and a per-user cell workspace varies —
    // so the path is injected here, at patch-write time, from the resolved
    // session workspace (add-browser-use-lane; walkthrough 2026-10-28).
    const outputDir =
      (process.env.BROWSER_OUTPUT_DIR || "").trim() ||
      (process.env.AGENT_WORKSPACE || "").trim() ||
      (typeof workspace === "string" ? workspace.trim() : "");
    if (outputDir) {
      servers[name] = { ...config, env: { ...(config.env ?? {}), BROWSER_OUTPUT_DIR: outputDir } };
    } else {
      console.log(`[dsh-profile] browser lane "${name}": no session workspace resolved — outputs fall back to the MCP default dir`);
    }
  }

  // Shared MCP satellites (share-mcp-satellites-per-cell): when this cell runs a
  // satellite host (TASK_WORKER_MAX>0), the shareable servers are served ONCE
  // per cell and every dsh generation attaches by url instead of spawning its
  // own copy. Same shape as the shared browser lane — url entry, no command.
  // Safety: anything carrying credentials or envRefs is skipped even if it were
  // mis-listed above, because those are per-tenant by definition.
  // One predicate, TWO consumers: this rewrite, and the host's spec list
  // (server/mcp-satellite-wiring.js reads the authoritative set from
  // mcp.shared.json next to the patch). They drifted once and the 2026-11-09
  // live A/B caught it: the host was handed every shareable name the patch
  // still had a command for, so an envRefs-bearing satellite (bench-proposal in
  // the real fleet) would be spawned by the host AND by every dsh — exactly the
  // duplicate this change exists to remove.
  const sharedSatelliteNames = Object.entries(servers)
    .filter(([name, config]) => isShareableSatellite(name, config))
    .map(([name]) => name);
  const satelliteHostUrl = (process.env.MCP_SATELLITE_HOST_URL || "").trim().replace(/\/+$/, "");
  const satelliteHostToken = (process.env.MCP_SATELLITE_HOST_TOKEN || "").trim();
  if (satelliteHostUrl) {
    for (const name of sharedSatelliteNames) {
      servers[name] = {
        url: `${satelliteHostUrl}/${name}/mcp`,
        ...(satelliteHostToken ? { headers: { "x-fleet-host-token": satelliteHostToken } } : {}),
      };
      console.log(`[dsh-profile] MCP "${name}": shared per-cell satellite host (${satelliteHostUrl}/${name}/mcp)`);
    }
  }

  // Per-user credential source (add-crm-desk-pack-embed D2): an entry whose
  // env resolves through credentialEnv refs is OMITTED for an authenticated
  // user with no live credential — never falls back to the deployment pair
  // (tenant isolation: a cleared merchant connection must not surface the
  // shared A-tenant inbox). Machine owner (null ownerEmail) keeps the
  // deployment path untouched, byte-identical to the pre-change composition.
  // Dispatch-table failure fails closed (those entries omitted) like the
  // credentialRef resolution below.
  if (ownerEmail) {
    const credentialServers = Object.entries(servers).filter(
      ([, config]) => config?.credentialEnv && typeof config.credentialEnv === "object",
    );
    if (credentialServers.length) {
      if (!userEnvRefs) {
        for (const [name] of credentialServers) delete servers[name];
        console.warn(`[dsh-profile] credential-ref table unavailable; omitting ${credentialServers.length} credentialEnv server(s)`);
      } else {
        for (const [name, config] of credentialServers) {
          const refsNeeded = [...new Set(Object.values(config.credentialEnv).filter((v) => typeof v === "string" && v))];
          if (!refsNeeded.length) continue;
          if (!refsNeeded.every((ref) => userEnvRefs.liveTokenForRef(ref, ownerEmail, config))) {
            delete servers[name];
            console.log(`[dsh-profile] omitting MCP server "${name}": owner has no live credential for [${refsNeeded.join(", ")}]`);
          }
        }
      }
    }
  }

  // Resolve credential refs before anything else looks at the config: a
  // server whose ref cannot be resolved must never reach toMcpClientEntry with
  // a placeholder header. Dispatch is by ref name through the credential-refs
  // table, so each ref's servers inject or omit independently (registry and
  // connector coexist; a third ref registers without touching this loop).
  try {
    const refs = await import("./credential-refs.js");
    const resolved = refs.resolveCredentials(servers, ownerEmail);
    for (const { ref, names } of resolved.omitted) {
      console.warn(
        `[dsh-profile] omitting ${names.length} ${ref} MCP server(s) (${names.join(", ")}): no live credential for ${ownerEmail || "the machine owner"}`,
      );
    }
    // D5：平台通道不可用但线自有轨仍在——保留 server 并显式说明降级，
    // 而不是让它连同线自有凭据一起消失（"平台挂=子线功能消失"是本 change
    // 要消除的形状）。降级不是静默：这条日志与计数就是它的证据。
    for (const { ref, names, reason } of resolved.degraded || []) {
      console.warn(
        `[dsh-profile] degrading ${names.length} ${ref} MCP server(s) to the line's own credential (${names.join(", ")}): ${reason}`,
      );
      void import("./federated-ref.js")
        .then((m) => m.recordFederatedDegraded(ref, { servers: names.length, email: ownerEmail }))
        .catch(() => {});
    }
    if (resolved.error) {
      console.warn(`[dsh-profile] credential-ref resolution failed (${resolved.error}); every ref-carrying server omitted`);
    }
    // resolveCredentials returns a fresh object; move its result back into the
    // single `servers` map the later stages (overlay, focus) keep reading.
    for (const key of Object.keys(servers)) delete servers[key];
    Object.assign(servers, resolved.servers);
  } catch (e) {
    // The ref table itself is unavailable (import failure, DB error) — omit
    // every ref-carrying server rather than pass one through unauthenticated.
    console.warn(`[dsh-profile] credential-ref resolution failed; omitting those servers: ${e?.message || e}`);
    for (const [name, config] of Object.entries(servers)) {
      if (config?.credentialRef) delete servers[name];
    }
  }

  // Proposer identity for the actions bridge (add-wire-line-board D4): the
  // stdio `actions` child has no session of its own, so the per-user profile
  // names the user in its env and the loopback propose route records that as
  // the proposer. Email is not credential-shaped, so dsh's env scrub lets it
  // through; a machine-owner profile (no email) simply carries nothing.
  if (servers.actions?.command && ownerEmail) {
    servers.actions = {
      ...servers.actions,
      env: { ...(servers.actions.env || {}), ACTIONS_MCP_PROPOSER_EMAIL: String(ownerEmail).trim().toLowerCase() },
    };
  }

  // Owner identity for the input-request bridge (add-input-request-cards): 同一
  // 条纪律——子进程没有会话，owner 由 per-user profile 注入。没有 owner 的
  // 输入请求永远没人能答（owner-only），所以机器 owner 的 profile 宁可让工具
  // 报「未配置」，也不落一行死记录。会话 id 由 dsh 自己的 DSH_SESSION_ID 兜底。
  if (servers["input-request"]?.command && ownerEmail) {
    servers["input-request"] = {
      ...servers["input-request"],
      env: {
        ...(servers["input-request"].env || {}),
        INPUT_REQUEST_OWNER_EMAIL: String(ownerEmail).trim().toLowerCase(),
      },
    };
  }

  // Owner identity for the flow bridge (improve-flow-board-and-projects D2):
  // the stdio child has no session, so the per-user profile names the caller.
  // The bridge decides authorization server-side; this env is only the CLAIMED
  // owner it combines with the request's own identity, so a widened claim still
  // cannot dispatch or accept.
  if (servers.flow?.command && ownerEmail) {
    servers.flow = {
      ...servers.flow,
      env: { ...(servers.flow.env || {}), FLOW_MCP_OWNER_EMAIL: String(ownerEmail).trim().toLowerCase() },
    };
  }

  // Owner identity for the notify bridge (add-broadcast-and-notification-inbox
  // 3.1): same discipline as input-request — the stdio child has no session, so
  // the per-user profile names the owner in its env. Without an owner the tool
  // reports "not available here" rather than reading somebody else's inbox.
  if (servers.notify?.command && ownerEmail) {
    servers.notify = {
      ...servers.notify,
      env: { ...(servers.notify.env || {}), NOTIFY_OWNER_EMAIL: String(ownerEmail).trim().toLowerCase() },
    };
  }

  // Apply the active identity's availability overlay after the global merge.
  // This changes only the runtime patch; extension_configs remains untouched.
  if (mcpOverlay && typeof mcpOverlay === "object") {
    for (const [name, enabled] of Object.entries(mcpOverlay)) {
      if (servers[name] && typeof enabled === "boolean" && !enabled) delete servers[name];
    }
  }

  // Focus layer (add-pack-agent-scoping; custom presets add a third family —
  // add-custom-presets D3): a focused role (pack persona or custom preset)
  // keeps only the deployment baseline — every mcp.json server plus
  // PACK_BASELINE_MCP names resolved against the installed set — together
  // with the role's own MCP references. Subtractive and LAST, after the
  // personal overlay, so focusing can only narrow what the user already
  // enabled: a personal (or DB) disable always wins over a manifest or
  // preset reference. References naturally intersect with the installed set
  // here — an unresolvable ref matches nothing and drops out (a custom
  // preset's reference list resolving against the installed set IS the
  // composition-time truth).
  const catalogView = await composeCatalogView();
  const scope = await deriveScope(agentPreset, { noOverlay, catalogView });
  if (mcpScopeMode() !== "off") {
    // Scoped composition (cell-mcp-scoped-isolation D4): one child, one patch,
    // many sessions. The connection set is the STABLE shared baseline ∪ the
    // private servers every active preset (default + parked/live sessions)
    // references, budgeted. Replacing the subtractive focus block here is what
    // removes the shared-cell last-writer-wins race: a preset switch unions
    // its private set instead of keeping only its own. Off never reaches here.
    await composeScopedServers({ servers, mcpJsonServers, scope, defaultPreset: agentPreset, activePresets, streamingPresets, presetPriorities, catalogView });
  } else if (scope.packId || scope.source === "custom") {
    // The available-server map AFTER availability/group/credential filtering
    // but BEFORE the focus keep-set drops names — additions may only restore
    // from here, which makes "an addition can never resurrect a disabled,
    // group-gated, or credential-less server" structural instead of a check
    // (add-focus-overlay design D2).
    const available = { ...servers };
    const keep = new Set(Object.keys(mcpJsonServers));
    for (const name of [...baselineMcpNames(), ...PLATFORM_BASELINE_MCP]) {
      if (servers[name]) keep.add(name);
      else if (!PLATFORM_BASELINE_MCP.includes(name)) {
        console.warn(`[dsh-profile] PACK_BASELINE_MCP entry "${name}" is not installed; skipping`);
      }
    }
    for (const name of scope.mcpKeep ?? []) keep.add(name);
    // External-team narrowing (fix-external-team-chat-lane B3): a pack that
    // declares publicFacing faces VISITORS. Its personas keep only the
    // public surfaces (the fleet bridge + the market/directory faces) — the
    // internal business faces (data/legal/trading desks) are dropped, because
    // their tool names and descriptions leak internal vocabulary into the
    // answer (the walkthrough caught "wire-ops" and the 柏讯 demand-desk
    // surface that way). Undeclared packs keep their current face exactly.
    if (scope.publicFacing) {
      for (const name of [...keep]) {
        if (!isPublicFace(name)) keep.delete(name);
      }
    }
    const dropped = [];
    for (const name of Object.keys(servers)) {
      if (!keep.has(name)) {
        delete servers[name];
        dropped.push(name);
      }
    }
    // Overlay layer (add-focus-overlay D2) — applied LAST, after focus, so
    // removals may drop any member of the derived set (baseline included:
    // user-level narrowing that edits no definition) and additions extend it
    // from the enabled universe captured above. Dangling entries (the pack
    // upgraded past them, a server uninstalled) resolve to nothing and are
    // named once at warn level — inert by design, no error state to repair.
    let overlayLog = "";
    if (scope.overlay) {
      const danglingAdd = [];
      const danglingRemove = [];
      for (const name of scope.overlay.addMcp ?? []) {
        if (servers[name]) continue; // already derived in (baseline or pack ref)
        if (available[name]) servers[name] = available[name];
        else danglingAdd.push(name);
      }
      for (const name of scope.overlay.removeMcp ?? []) {
        if (servers[name]) delete servers[name];
        else danglingRemove.push(name);
      }
      overlayLog =
        ` +overlay[add:${(scope.overlay.addMcp ?? []).join(",") || "-"};` +
        `remove:${(scope.overlay.removeMcp ?? []).join(",") || "-"}]`;
      if (danglingAdd.length || danglingRemove.length) {
        console.warn(
          `[dsh-profile] overlay dangling entries ignored: add [${danglingAdd.join(", ")}], remove [${danglingRemove.join(", ")}]`,
        );
      }
    }
    const effective = [...new Set([...keep, ...(scope.overlay?.addMcp ?? [])])]
      .filter((n) => servers[n]);
    console.log(
      scope.source === "custom"
        ? `[dsh-profile] focused on custom preset "${scope.customPresetName}" (${scope.customPresetId})` +
            `: keeping [${effective.join(", ") || "(none)"}]` +
            (dropped.length ? `, dropped [${dropped.join(", ")}]` : "") +
            overlayLog
        : `[dsh-profile] focused on pack "${scope.packName}" (${scope.packId})` +
            (scope.persona ? ` persona "${scope.persona}"` : "") +
            `: keeping [${effective.join(", ") || "(none)"}]` +
            (dropped.length ? `, dropped [${dropped.join(", ")}]` : "") +
            overlayLog,
    );
  }

  const scopedEnv = await relayEnvOverrides(ownerEmail);
  const entries = [];
  for (const [name, config] of Object.entries(servers)) {
    const e = await toMcpClientEntry(name, config, scopedEnv, ownerEmail);
    if (e) entries.push(e);
    else console.warn(`[dsh-profile] skipping MCP server "${name}": unknown config shape`);
  }

  // Per-preset tool faces (fix-parked-preset-attribution D2): the filter doc
  // gains a `byPreset` section for every installed pack persona, so a session
  // created with THAT preset resolves its own allowlist instead of the
  // deployment default's. This is what makes a PARKED round hold its own tool
  // face: the cell writes one MCP patch per boot for the deployment default
  // (parking deliberately does not move it), and without per-preset sections
  // `applyMcpToolRestrict(agentCtx, presetId)` falls back to the whole-home
  // map — i.e. the default persona's face. Same shape the pod adapter already
  // writes (agent-runner/compose.js), so the reader is unchanged.
  async function packPersonaToolFaces(catalogView, overrides = new Set()) {
    let faces = null;
    try {
      const db = await import("./db.js");
      if (!db.isDbReady()) return null;
      // cell-mcp-scoped-isolation phase 3.1: under MCP_SCOPE_MODE a preset's
      // face is CLOSED-WORLD. Every connected private server it is not
      // entitled to (not shared baseline, not its own reference) is written as
      // `[]` — normalizeMcpTools reads an empty array as deny-all. Shared
      // baseline is never written. Off keeps the pre-change composition
      // byte-for-byte (no injection, and empty-tool personas still get no
      // section).
      const scoped = mcpScopeMode() !== "off";
      const sharedBaseline = new Set();
      if (scoped) {
        for (const name of Object.keys(servers)) {
          const s = servers[name]?.mcpScope;
          if (s !== "cell" && s !== "tenant") sharedBaseline.add(name);
        }
      }
      const byPreset = {};
      for (const installed of db.listInstalledPacks()) {
        // packPersonas: a persona-less market-solution pack (MCP servers +
        // skills, no `agents`) contributes its single pack face here — without
        // it byPreset stays empty and every session of that pack falls back to
        // the deployment default's face (onboard-commitment-market-solution 1.5).
        for (const agent of packPersonas(installed)) {
          if (!agent?.id) continue;
          const tools = effectiveMcpTools(installed.manifest, agent);
          // The user's "Full tool surface" marker removes the server from
          // EVERY face (removal = no filter). Without this the union below
          // would re-add the narrowed face and defeat the escape hatch.
          for (const name of overrides) delete tools[name];
          // Off: only personas declaring a tool face get a section (unchanged).
          // Scope on: EVERY persona gets one — even a full-surface persona must
          // deny the private servers it does not own.
          if (!scoped && !Object.keys(tools).length) continue;
          const presetId = rosterPresetId(agent.id);
          const face = { mcpTools: { ...(byPreset[presetId]?.mcpTools ?? {}), ...tools } };
          // Resident capability window (deliver-capability-scoped-views): the
          // pack's declared needs ∩ this role's effective face. Only packs that
          // declare `needs` have a window; the tool face above is unchanged
          // either way. A failure logs the fact and keeps tool-level trim.
          if (residentViewEnabled() && Array.isArray(installed.manifest?.needs) && installed.manifest.needs.length) {
            const serverAccess = JSON.stringify(
              Object.entries(tools).map(([server, granted]) => ({ server, tools: granted })),
            );
            const resident = await loadResidentCapabilityWindow({
              serverAccess,
              needs: installed.manifest.needs,
              packUsed: installed.manifest.needs,
              agentId: agent.id,
              cacheKey: `${installed.packId}@${installed.version}:${agent.id}:${installed.manifest.needs.join(",")}`,
            });
            if (resident?.ok) face.capabilities = resident.ids;
            else if (resident) console.warn(`[dsh-profile] capabilityResident: unavailable (${resident.reason})`);
          }
          // Present-but-empty is a CLOSED WORLD (reader: resolvePresetFace):
          // this role declared no MCP tools, so it must not inherit the
          // whole-home union.
          // publicFacing denyTools ride the preset section (not one doc-level
          // field): fleet members rewrite this shared doc every turn, so a
          // single global field made public/internal roles overwrite each
          // other. The section survives those rewrites.
          if (installed.manifest?.publicFacing === true && !byPreset[presetId]?.denyTools) {
            face.denyTools = [...PUBLIC_FACING_DENIED_TOOLS];
          } else if (byPreset[presetId]?.denyTools) {
            face.denyTools = byPreset[presetId].denyTools;
          }
          byPreset[presetId] = face;
        }
      }
      // Custom presets (persona-live-via-scoped-skills follow-up): a custom
      // preset narrows MCP tools too (customPresetToolScope), so its face must
      // be in byPreset or a live select of it would fall back to the whole-home
      // map (the boot persona's tools) — a leak. deriveScope resolves the
      // custom preset's { mcpTools } face; add it keyed by its mounted id.
      for (const def of catalogPresetDefinitions()) {
        if (!def || typeof def.id !== "string") continue;
        try {
          const s = await deriveScope(def.id, { catalogView });
          if (s.source === "custom" && (scoped || (s.mcpTools && Object.keys(s.mcpTools).length))) {
            const mcpTools = { ...(s.mcpTools ?? {}) };
            for (const name of overrides) delete mcpTools[name];
            byPreset[def.id] = { mcpTools };
          }
        } catch {
          /* degrade open: an unreadable custom preset is skipped (live select of
             it stays gated to restart by isCustomPreset) */
        }
      }
      if (scoped) {
        // A preset's entitlement is the shared baseline plus its own referenced
        // servers (mcpKeep, already scope-gated when the connected set was
        // built). Anything else mounted is a deny-all `[]`.
        for (const presetId of Object.keys(byPreset)) {
          let own = [];
          try {
            own = (await deriveScope(presetId, { catalogView })).mcpKeep ?? [];
          } catch {
            own = []; // fail closed: unknown entitlement denies every private server
          }
          const ownSet = new Set(own);
          const face = byPreset[presetId].mcpTools;
          for (const name of Object.keys(servers)) {
            if (overrides.has(name)) continue;
            if (sharedBaseline.has(name) || ownSet.has(name) || face[name] !== undefined) continue;
            face[name] = [];
          }
          // Present-but-empty means "this role narrows nothing", NOT "deny
          // every server": shared baseline is always callable, and the role's
          // own entitled servers stay full-surface. Record them so the reader's
          // closed face allows exactly those. Without this a shared-only role
          // (`mcpServers: ["srv-00"]` everywhere shared) lost the shared set.
          if (Object.keys(face).length === 0) {
            byPreset[presetId].fullSurfaceServers = [...new Set([...sharedBaseline, ...own])].sort();
          }
        }
      }
      if (Object.keys(byPreset).length) faces = { byPreset };
    } catch (e) {
      // Degrade open: an unreadable installed-pack set leaves the doc as it was
      // (no per-preset sections ⇒ every preset reads the whole-home map).
      console.warn(`[dsh-profile] per-preset tool faces unavailable: ${e?.message || e}`);
    }
    return faces;
  }


  // Cell memory mount (add-memory-federation-v1): appended after the user's
  // own servers; fail-open — any failure leaves the patch without the row.
  const memoryMount = await cellMemoryMount(process.env, ownerEmail);
  if (memoryMount) entries.push(memoryMount.mcpEntry);

  // The filter config refreshes at the same composition moments as the MCP
  // patch (server cells, desktop, and the runner all converge here or on the
  // parameterized writer below) — a stale filter cannot outlive its patch.
  // full-mode-tool-scope: the derived map is the whole input now — focused
  // packs, custom presets and full mode's union all arrive in mcpTools; null
  // keeps the pre-change "no filter" composition byte-for-byte.
  // Operator ceiling (add-crm-desk-bridge D5): applied LAST, over the final
  // composition set, so the operator-declared per-server faces cap every mode
  // from above — pack unions, role narrowing and the user's full-surface
  // override all restore/declare UP TO the face, never past it.
  // Public-facing personas (fix-external-team-chat-lane B3): the workspace
  // file tools and the roster-discovery tools are denied — the first group
  // reads the deployment's own project files, the second ENUMERATES the
  // internal tool names (the walkthrough caught "wire-ops" that way). Absent
  // declaration ⇒ nothing denied (byte-for-byte pre-change composition).
  // Boot-scoped reuse (cut-cold-wake-latency B3): the boot does a dry-run
  // compose and then the final write milliseconds later with the SAME inputs
  // (only the satellite host URL differs). Both used to re-read the installed
  // packs and re-derive every custom preset's face — on a contended pod that
  // duplicated work was seconds. The caller passes one cache object for the
  // boot; anything with different inputs must not share it.
  const overrides = new Set(await readFullSurfaceOverrides());
  const personaFaces = composeCache?.personaFaces !== undefined
    ? composeCache.personaFaces
    : await packPersonaToolFaces(catalogView, overrides);
  if (composeCache) composeCache.personaFaces = personaFaces;
  // Shape discipline: the pod-style { mcpTools, byPreset } doc ONLY when
  // per-preset sections exist; otherwise the legacy bare map byte-for-byte —
  // the reader tells them apart by the own `byPreset` key, so a bare map must
  // never accidentally gain that key (a wrapper object around an empty section
  // set would be read as `mcpTools: { mcpTools: … }`).
  // The TOP-LEVEL `mcpTools` is the doc's process-wide face: the tool-scope
  // bridge's register-shadow reads it for EVERY server at registration time and
  // an own-property hit narrower than the real surface DROPS the rest of that
  // server's tools for the whole child's lifetime (never-registered beats
  // masked). It must therefore be at least as wide as every preset face in
  // byPreset — the bridge's own comment calls it "the pod union (never
  // narrower than any member's own allowlist)". Writing just the focused
  // preset's face here (2026-12-03 live: {fd-open-data-mcp:10, other-server:98} out
  // of 39 composed servers) unregistered 37 servers outright; a chat in
  // data-flow-steward then saw `data_flow_list` as an unknown tool even though
  // the server was connected and the per-preset face granted it.
  //
  // So: union the focused scope's face with every byPreset face, then let the
  // operator ceiling cap the result exactly as before. A server absent from the
  // union is absent from the doc, which the bridge reads as "no filter" — the
  // pre-byPreset behaviour for it.
  const topLevelTools = unionToolFaces(scope.mcpTools, personaFaces?.byPreset);
  // The user's full-surface marker outranks every face: delete it again AFTER
  // the union, because a byPreset section re-added what the focused face had
  // removed. Absent = no filter = full surface (up to the operator face below).
  if (topLevelTools) for (const name of overrides) delete topLevelTools[name];
  const cappedTools = capByOperatorFace(topLevelTools, Object.keys(servers));
  // Degradation input for the closed-world guard (D6): the shared baseline of
  // THIS composition — every connected server not declared cell/tenant. Only
  // scope mode records it; off keeps the pre-change doc byte-for-byte.
  const scopeMode = mcpScopeMode();
  const scopeShared = scopeMode !== "off"
    ? Object.keys(servers).filter((name) => {
        const s = servers[name]?.mcpScope;
        return s !== "cell" && s !== "tenant";
      })
    : null;
  writeToolFilterPatch(
    personaFaces?.byPreset ? { mcpTools: cappedTools, byPreset: personaFaces.byPreset } : cappedTools,
    {
      denyTools: scope.publicFacing ? PUBLIC_FACING_DENIED_TOOLS : null,
      ...(scopeShared ? { scope: { mode: scopeMode, shared: scopeShared } } : {}),
    },
  );

  // Tool description overlay (add-tool-description-enrichment D1): curated
  // canonical briefs from the annotation layer. Owner switch off or a
  // public-facing face writes nothing (D3: the internal-vocabulary defense
  // stays — enrichment must not carry internal wording to the model face).
  // The briefs accessor lazy-imports the extension store (same posture as the
  // DB read above); any failure degrades to no overlay, never a broken patch.
  if (enrichmentEnabled && !scope.publicFacing) {
    try {
      const { getCanonicalBriefs } = await import("./extension-store.js");
      const briefs = composeCache?.briefs !== undefined
        ? composeCache.briefs
        : await getCanonicalBriefs();
      if (composeCache) composeCache.briefs = briefs;
      // Key the briefs by the names THIS composition registers (see
      // ANNOTATION_NAME_ALIASES): a catalog-keyed index reaches no cell.
      writeToolDescriptionOverlay(alignBriefsToComposedNames(briefs, servers), { dirs });
    } catch (e) {
      writeToolDescriptionOverlay(null, { dirs });
      console.warn(`[dsh-profile] tool-description overlay unavailable: ${e?.message || e}`);
    }
  } else {
    writeToolDescriptionOverlay(null, { dirs });
  }

  // Fleet-scoped bench credentials (fleet-scoped-bench-credentials D3): the
  // patch file written here is the SHARED patch — one per cell, serving several
  // fleets — so it may only carry a bench token while exactly ONE fleet holds
  // one. With zero holders there is no legitimate value; with two or more, any
  // single value makes one fleet act as another, which is the defect this
  // change removes.
  //
  // The decision applies to WHAT IS WRITTEN, never to what is RETURNED for a
  // member composition: `entries` stays whole so the member writer can stamp
  // its own fleet's credential (the shared file must not, however briefly,
  // carry a process-level token — a child spawned in that window would read
  // it). `returnEntries` is how the member writer asks for that whole set.
  let fileEntries = entries;
  {
    const bench = composeCache?.bench !== undefined
      ? composeCache.bench
      : await sharedBenchCredential();
    if (composeCache) composeCache.bench = bench;
    const { scope, credential } = bench;
    const before = entries.length;
    if (credential) {
      fileEntries = entries.map((entry) => {
        const [stamped] = applyBenchToRows([entry], credential);
        return stamped ?? entry;
      });
    } else {
      fileEntries = dropBenchRows(entries);
      if (before !== fileEntries.length) warnBenchSuppressedOnce(scope);
    }
  }

  // Dry-run (copilot-cold-boot D3): compute the final composition WITHOUT
  // touching disk. The caller starts the satellite host from `entries` first,
  // then performs the single real write with MCP_SATELLITE_HOST_URL in place —
  // the old flow wrote twice per wake (before and after the host existed), and
  // the second write could never reuse the first because the URLs differ.
  // The WHOLE set (pre bench-drop, pre coreOnly): the member writer stamps its
  // own fleet's bench token on it, and the dry-run caller starts satellites from
  // it — dropping bench rows here starves both (test-fleet-credential-store).
  const composedEntries = entries;
  applyMcpStartupBudget(composedEntries, { deferredTier });
  // The member writer needs the WHOLE composition (before the shared-bench
  // scope above dropped/stamped rows) so it can stamp its OWN fleet's
  // credential on the bench rows — otherwise ≥2 holders drop the rows before
  // member stamping ever sees them (fleet member loses its bench tools). The
  // shared FILE (fileEntries) stays scoped; dryRun/卫星 keep the scoped set.
  // Only a `returnRawEntries` caller gets the whole set. Budget is applied to
  // the whole set too so the returned rows match what would be written.
  let returnedEntries = composedEntries;
  if (returnRawEntries) {
    applyMcpStartupBudget(entries, { deferredTier });
    returnedEntries = entries;
  }
  if (coreOnly) {
    // Only the startup patch is narrowed; the returned/entry list stays whole so
    // the caller can write the remainder after ready.
    const core = new Set(mcpStartupCore());
    fileEntries = fileEntries.filter((e) => core.has(e?.config?.serverName));
  }
  if (dryRun) return { patchPath: null, entries: composedEntries, shared: sharedSatelliteNames };

  // Preflight health signal (add-mcp-credential-hygiene D5): fire-and-forget
  // probe of every http entry with the exact URL+headers the patch carries —
  // a 401'd server must be VISIBLE instead of silently tool-less. Async on
  // purpose: observation never becomes a new failure mode for the write.
  if (fileEntries.length > 0) {
    // `credentials` lets an initialize 401 mark the backing ref stale (the
    // token source fix): the map still carries each server's credentialRef.
    void probeHttpServersOnce(fileEntries, { credentials: { ownerEmail, byName: servers } }).catch((e) => {
      console.warn(`[dsh-profile] MCP preflight failed wholesale: ${e?.message || e}`);
    });
  }

  if (fileEntries.length === 0) {
    console.log("[dsh-profile] no MCP servers configured; skipping --patch");
    return returnEntries ? { patchPath: null, entries: returnedEntries, shared: sharedSatelliteNames } : null;
  }
  mkdirSync(dirname(patchPath), { recursive: true });
  // Wrap entries in an `insert` list — a bare `{id, config}` is treated by
  // cordis-plugin-include as an override-by-id on an EXISTING entry, and since
  // these mcp-client entries don't exist in the base bundle they'd be warned +
  // skipped ("patch: entry "mcp-x" not found"). `insert` tells cordis to add
  // them as new loader entries. (The skills patch differs: skill-filesystem
  // DOES exist in the base bundle, so its override-by-id shape is correct.)
  // Mode 0600 is the atomic-write default now — the patch carries resolved
  // credential values (Authorization headers, per-cell env) and is readable
  // by the cell owner alone (add-mcp-credential-hygiene D4).
  applyMcpStartupBudget(fileEntries, { deferredTier });
  const mcpPatchChanged = atomicWriteTextIfChanged(patchPath, yaml.dump([{ insert: fileEntries }]));
  // The host's spawn list, written next to the patch (share-mcp-satellites
  // 2.4 / the 2026-11-09 A/B defect): this file — not a re-derivation from the
  // patch — is what the satellite host obeys. It is emitted on EVERY write,
  // including the boot write that happens before MCP_SATELLITE_HOST_URL is set,
  // because "who is shareable" does not depend on whether a host exists yet.
  try {
    atomicWriteTextIfChanged(
      join(dirname(patchPath), "mcp.shared.json"),
      JSON.stringify({ sharedSatelliteNames }, null, 2),
    );
  } catch (err) {
    console.warn(`[dsh-profile] could not write mcp.shared.json: ${err?.message || err}`);
  }
  console.log(
    `[dsh-profile] ${mcpPatchChanged ? "wrote" : "reused (unchanged)"} ${fileEntries.length} MCP server(s): ${fileEntries.map((e) => e.config.serverName).join(", ")} → ${patchPath}`,
  );
  // Injection-surface accounting (trim-mcp-injection-per-post 1.1): the server
  // count above IS every turn's schema bill, because one patch serves all
  // personas. Log the two comparable facts so growth is visible before it
  // costs a diagnosis — and read the skill roots from the patch actually on
  // disk (never a re-derivation) so the number matches what dsh will load.
  try {
    let skillRoots = 0;
    const skillsPatchPath = join(dirname(patchPath), "skills.patch.yml");
    if (existsSync(skillsPatchPath)) {
      const doc = yaml.load(readFileSync(skillsPatchPath, "utf8"));
      const dirs = doc?.[0]?.config?.customSkillDirs;
      skillRoots = Array.isArray(dirs) ? dirs.length : 0;
    }
    console.log(
      `[dsh-profile] injection surface: ${describeInjectionSurface({
        serverNames: fileEntries.map((e) => e.config.serverName),
        skillRoots,
      })}`,
    );
  } catch {
    // Observation only — a missing/garbled skills patch must never fail the
    // MCP patch write it was measuring. (Optional catch binding: the error is
    // deliberately not inspected, and naming it made lint read it as an unused
    // variable — the intent was always an empty catch, not a swallowed one.)
  }
  return returnEntries ? { patchPath, entries: returnedEntries, shared: sharedSatelliteNames } : patchPath;
}

let benchSuppressedWarned = false;
function warnBenchSuppressedOnce(scope) {
  if (benchSuppressedWarned) return;
  benchSuppressedWarned = true;
  const why =
    scope?.mode === "sole"
      ? "sole holder's credential read failed"
      : scope?.mode === "multiple"
        ? `multiple holders (${(scope.holders ?? []).join(", ")}) — bench is granted per member, not per cell`
        : scope?.mode === "unknown"
          ? `credential store unreadable (${scope?.error ?? "unknown"})`
          : "no fleet holds a bench credential";
  console.warn(`[dsh-profile] bench rows omitted from the shared patch: ${why}`);
}

// Per-member MCP patch (add-member-knowledge-profile): the fleet member's
// private composition for a WORKER SLOT (each worker is pinned to one persona
// for its life, so the member identity is baked, never raced). Composed by the
// SAME writer into a per-member profile dir (the shared patch keeps serving
// the chat lane byte-identically), then two surgical overrides on the entries:
//   1. fd-memory row → the member's deployment token in the Authorization
//      header (memoryToken null = the row is DROPPED — profile memory off is
//      "the tools do not appear", never a dead entry);
//   2. library row (stdio) → env.LIBRARY_BOUND always, plus the member's
//      knowledge space (LIBRARY_PROJECT_ID) and bound collections
//      (LIBRARY_COLLECTIONS). A member with neither still gets LIBRARY_BOUND,
//      which the tool server treats as an EMPTY view — never whole-account.
// Dirs reuse targetPaths' { dshHome, profileName } contract (the same
// parameterization writeToolFilterPatch takes).
export async function writeMemberMcpPatch({ personaPreset, memoryToken = null, libraryCollections = [], libraryProject = null, memberKnowledge = null, faceForPreset = null, fleetIdentity = null, benchCredential, ...writeOpts } = {}) {
  // `faceForPreset` is this function's own input, never the base writer's —
  // destructured out above so it cannot leak into writeMcpPatch's options.
  // The base composition arrives as `returnEntries`: the shared patch FILE is
  // written per the SHARED rule (bench rows only for a sole holder — a member
  // composition must never leave a process-level token sitting in that file),
  // while the RETURNED entries stay whole so the per-member stamp below has
  // rows to scope.
  // `deferredTier: true` — this call REWRITES the shared patch file, and a
  // member composition only ever runs after the runtime is ready (a fleet post
  // or a chat turn). Without the flag the rewrite re-billed every remote entry
  // against the 4s READY budget, undoing the deferred write that had just
  // given them 15s: measured 2026-12-03, 21 of 40 servers stayed at 4000 and
  // fd-open-data-mcp never registered even with the deferred-tier fix shipped.
  const composed = await writeMcpPatch({ ...writeOpts, returnEntries: true, returnRawEntries: true, deferredTier: true });
  if (!composed) return null;
  if (!composed.patchPath) {
    // No shared patch was written (zero servers) — there is nothing to scope.
    return null;
  }
  // Fleet-scoped credentials (fleet-scoped-bench-credentials D3): a resolvable
  // fleet credential stamps both bench rows for THIS member; anything else
  // (no fleet, no row, ghost row) removes them. `undefined` means "resolve it
  // here from the identity"; an explicit null means the caller already decided
  // and got nothing.
  const fleetScopedId = String(fleetIdentity?.fleetId ?? "").trim();
  let resolvedBench = benchCredential;
  if (resolvedBench === undefined) {
    resolvedBench = fleetScopedId ? (await resolveFleetBenchCredential(fleetScopedId)).credential : null;
  }
  // Per-post trimming (trim-mcp-injection-per-post 2.1): a worker slot is
  // pinned to ONE persona for its life, so its patch only needs the servers
  // that persona's tool face references. The shared patch keeps serving the
  // chat lane unchanged; this narrows the member's private composition.
  // `faceForPreset` arrives as this function's own parameter (destructured
  // above), so this module keeps no catalog knowledge of its own.
  //
  // Per-fleet member dir (fleet-scoped-bench-credentials D3): the same persona
  // name can be on duty in two fleets, and a persona-keyed dir would make the
  // second fleet's worker read the first fleet's patch — a cross-fleet identity
  // mix-up that is worse than a shared token. Keeping the old dir for members
  // without a resolved fleet preserves today's path byte-for-byte.
  const memberDir = join(
    dirname(MCP_PATCH_PATH),
    `member-${safeProfileSegment(personaPreset)}${fleetScopedId ? `@${safeProfileSegment(fleetScopedId)}` : ""}`,
  );
  mkdirSync(memberDir, { recursive: true });
  const insert = Array.isArray(composed.entries) ? composed.entries : null;
  if (!insert) return null;
  // Trim to the persona's declared face BEFORE the member overrides run, so a
  // post that never uses a server does not pay for its schema (and so the
  // fd-memory append below still works on the trimmed list). `null` face
  // (no declaration) means "no narrowing" — the safety valve.
  let trimmed = insert;
  try {
    const face = faceForPreset ? faceForPreset(personaPreset) : null;
    // null = 未声明（不裁剪）；{} = 显式空（裁到平台义务）；有面 = 裁到该面。
    if (face !== null) {
      // 平台基线（含永忆 keepMemory、文档库 library、智语 zhiyu-manager、
      // PACK_BASELINE_MCP 的 fleet/playwright）同样属于每个智能体的底座；
      // 岗位面只做“收窄到岗位能力”，不能把底座一起裁掉。只保留 insert
      // 已有行，所以公开面收窄/显式停用仍然优先。
      const allowed = allowedServersWithBaseline(face, [...baselineMcpNames(), ...PLATFORM_BASELINE_MCP]);
      trimmed = trimServersToFace(insert, { allowed, keepMemory: true, emptyMeansObligationsOnly: true });
      console.log(`[dsh-profile] member ${personaPreset}: ${describeTrim(insert, trimmed)}`);
    }
  } catch (e) {
    // Fail-open: a broken face must never ship an empty patch (that would
    // silently remove every tool from a working post).
    console.warn(`[dsh-profile] member trim skipped (${e?.message || e}); keeping the full composition`);
    trimmed = insert;
  }
  const out = applyMemberOverrides(trimmed, {
    memoryToken,
    libraryCollections,
    libraryProject,
    // 逐岗知库权限（us-tb-member-knowledge-role）：岗位声明随成员私有 patch
    // 落到 library 行的 env，由 library-mcp 在工具调用时强制执行。
    memberKnowledge,
    memoryUrl: writeOpts.mcpOverlay?.fd_memory_url ?? null,
    // 2.1：岗位身份写进该成员自己的 patch（persona 也带上，服务端要用它做一致性校验）。
    fleetIdentity: fleetIdentity ? { ...fleetIdentity, persona: fleetIdentity.persona ?? personaPreset } : null,
    // Fleet-scoped bench credential: `null` DROPS the rows (visible absence),
    // it is never "leave the shared value in place".
    benchCredential: resolvedBench ?? null,
  });
  // 别名去重（injection-surface-accounting 3.1）：同端点同凭据的重复条目
  // 每个都要付 schema，合成后直接合并，并点名被并掉的别名。
  let finalEntries = out;
  try {
    const { entries: deduped, merged: mergedAliases } = dedupeServerEntries(out);
    if (mergedAliases.length > 0) {
      console.log(
        `[dsh-profile] member ${personaPreset}: merged duplicate server(s) ` +
          mergedAliases.map((m) => `${m.dropped}→${m.kept}`).join(", "),
      );
      finalEntries = deduped;
    }
  } catch (e) {
    console.warn(`[dsh-profile] member dedupe skipped (${e?.message || e}); keeping every entry`);
  }
  const memberPatch = join(memberDir, "mcp.patch.yml");
  applyMcpStartupBudget(finalEntries);
  atomicWriteTextIfChanged(memberPatch, yaml.dump([{ insert: finalEntries }]));
  // 注入面记账（injection-surface-accounting 2.1）：一行说清这次合成让这个岗
  // 每回合为多少 server / 多少技能付费。读面失败只让这行少一段，不影响合成。
  let surface = "";
  try {
    // 第二个参数才是「先读哪个目录」；第一个参数只说明基础 profile 在哪。
    const s = readInjectionSurface({ dshHome: DSH_HOME, profileName: PROFILE_NAME }, [memberDir]);
    if (s.skillScopeInherited && !s.skillRoots) {
      // 成员 profile 没有自己的 skills patch ⇒ 技能面继承自基础 profile。
      // 只报 server 面，技能面如实留空，不拿别人的 39 根 / 947KB 冒充。
      console.log(`[dsh-profile] member ${personaPreset}: skill face inherited from the base profile (not counted here)`);
    }
    const facts = {
      persona: personaPreset,
      servers: finalEntries.length,
      serverNames: finalEntries.map((e) => e?.config?.serverName).filter(Boolean),
      skillRoots: s.skillRoots,
      skillBytes: s.skillBytes,
      composedAt: new Date().toISOString(),
    };
    surface = ` | ${describeInjectionSurface({ serverNames: facts.serverNames, skillRoots: facts.skillRoots, skillBytes: facts.skillBytes })}`;
    // sidecar（injection-surface-accounting 2.2）：与 patch 同目录，事后可按角色读回。
    try {
      atomicWriteTextSync(join(memberDir, "surface.json"), `${JSON.stringify(facts, null, 2)}\n`);
    } catch {
      /* sidecar 写失败不影响合成 */
    }
  } catch {
    surface = " | injection surface unavailable";
  }
  console.log(`[dsh-profile] member patch for ${personaPreset}: ${finalEntries.length} server(s) → ${memberPatch}${surface}`);
  return memberPatch;
}

// The override math, PURE (exported for the boundary test): fd-memory row
// carries the member token or DROPS (profile memory off = the tools do not
// appear, never a dead entry); library row gets LIBRARY_COLLECTIONS stamped
// (empty = pre-change whole-account view, byte-for-byte); `library:` prefixes
// are stripped HERE (single point — callers may pass blueprint refs or bare
// ids); everything else rides verbatim.
// The fd-memory row does NOT depend on the base composition having a person
// mount: the member token is the identity, so an absent row with a present
// token APPENDS a standard entry (the memoryMcpEntry shape, verbatim). This
// is what makes the member patch self-sufficient — the base writer only adds
// the person row when the person mount resolves, which is orthogonal to
// whether the member's own memory face exists.
export function applyMemberOverrides(insert, { memoryToken = null, libraryCollections = [], libraryProject = null, memberKnowledge = null, memoryUrl = null, fleetIdentity = null, benchCredential = undefined } = {}) {
  const ids = libraryCollections.map((c) => String(c).replace(/^library:/, "")).filter(Boolean);
  const project = String(libraryProject ?? "").trim() || null;
  // 逐岗知库权限（us-tb-member-knowledge-role）：只在岗位声明了知库权限时
  // 写出 LIBRARY_AUDIENCE / LIBRARY_KNOWLEDGE_PERMISSIONS；未声明 = 旧形状不变。
  const knowledgeEnv = memberKnowledgeEnv(memberKnowledge);
  const hasMemoryRow = insert.some((e) => e?.config?.serverName === "fd-memory");
  // 岗位身份随 patch 走（fix-report-attribution-concurrency 2.1）：报数归属需要一个
  // **服务端写入**的坐标，而不是让模型在工具参数里自报。这份 patch 是那个 worker
  // 私有的，它读到的只能是自己的身份 ⇒ 伪造成别人做不到（与 fd-memory 的成员令牌
  // 同一条信任边界）。没有身份时**不写空值**：缺坐标 ⇒ bridge 不自报 ⇒ 服务端按
  // 并发规则诚实拒收；带着空坐标冒充比拒收更坏。
  //
  // 通道是 headers 不是 env（2026-11-12 生产实测修正）：`fleet` 在
  // SHARED_SATELLITE_SERVERS 里，全 cell 只由 mcp-satellite-host 起**一份** stdio
  // 子进程，client 配置里的 env 没有任何进程会继承（实测三个 fleet-mcp.js 子进程的
  // FLEET_MCP_* 全为 0，报数照旧按"唯一在飞回合"归因）。headers 是这一类
  // streamable-http 行的已证通道（同 patch 里 facet-market 的 Authorization 就走它），
  // 由中继逐请求读出来带进 tools/call。
  // env 仍写一份：设计上"成员级 env 的卫星必须逐 runtime 起"，若将来把 fleet 从
  // 共享名单里摘出去改成 stdio，这一条自动生效，不必再改一次。
  const hasFleetIdentity = Boolean(fleetIdentity?.fleetId && fleetIdentity?.memberId);
  const fleetEnv = hasFleetIdentity
    ? {
        FLEET_MCP_FLEET_ID: String(fleetIdentity.fleetId),
        FLEET_MCP_MEMBER_ID: String(fleetIdentity.memberId),
        ...(fleetIdentity.persona ? { FLEET_MCP_PERSONA: String(fleetIdentity.persona) } : {}),
      }
    : null;
  const fleetHeaders = hasFleetIdentity
    ? {
        "X-Fleet-Fleet-Id": String(fleetIdentity.fleetId),
        "X-Fleet-Member-Id": String(fleetIdentity.memberId),
        ...(fleetIdentity.persona ? { "X-Fleet-Persona": String(fleetIdentity.persona) } : {}),
      }
    : null;
  let out = insert
    .filter((e) => !(e?.config?.serverName === "fd-memory" && (!memoryToken || hasMemoryRow === false && memoryToken)))
    .map((e) => {
      if (e?.config?.serverName === "fd-memory" && memoryToken) {
        return { ...e, config: { ...e.config, headers: { ...(e.config.headers ?? {}), Authorization: `Bearer ${memoryToken}` } } };
      }
      if (e?.config?.serverName === "library") {
        // A member always gets the marker: with neither a space nor
        // collections, the tool server turns that into an EMPTY view, never
        // the whole account (scope-team-knowledge-boundary D2).
        const env = { ...(e.config.env ?? {}), LIBRARY_BOUND: "1" };
        if (project) env.LIBRARY_PROJECT_ID = project;
        if (ids.length > 0) env.LIBRARY_COLLECTIONS = ids.join(",");
        for (const [k, v] of Object.entries(knowledgeEnv)) env[k] = v;
        return { ...e, config: { ...e.config, env } };
      }
      if (e?.config?.serverName === "fleet" && fleetEnv) {
        return {
          ...e,
          config: {
            ...e.config,
            env: { ...(e.config.env ?? {}), ...fleetEnv },
            headers: { ...(e.config.headers ?? {}), ...fleetHeaders },
          },
        };
      }
      // 统一 RBAC：成员私有 patch 里的所有共享卫星调用都要带上同一组岗位身份头，
      // 否则卫星 host 只能把调用识别成人类默认账号，MCP 权限面会漏掉非 fleet 工具。
      // fd-memory / library 是逐成员凭据/集合直连、不经共享 host，保持不掺入。
      const serverName = e?.config?.serverName;
      if (hasFleetIdentity && fleetHeaders && serverName && serverName !== "fd-memory" && serverName !== "library") {
        return {
          ...e,
          config: {
            ...e.config,
            headers: { ...(e.config.headers ?? {}), ...fleetHeaders },
          },
        };
      }
      return e;
    });
  if (memoryToken && !hasMemoryRow) {
    out = [
      ...out,
      {
        id: "mcp-fd-memory",
        name: "@deepseek-ai/dsh-mcp-client",
        config: {
          serverName: "fd-memory",
          failOnStartupError: false,
          transport: "streamable-http",
          ...(memoryUrl ? { url: memoryUrl } : {}),
          headers: { Authorization: `Bearer ${memoryToken}` },
        },
      },
    ];
  }
  // Fleet-scoped bench credential (fleet-scoped-bench-credentials D3):
  // `undefined` = caller did not ask (composition, not a decision — rows ride
  // verbatim); `null` = DROP the bench rows (visible absence, never a stale
  // shared token); a credential = stamp both bench rows for this member.
  if (benchCredential !== undefined) {
    out = applyBenchToRows(out, benchCredential);
  }
  return out;
}

function safeProfileSegment(s) {
  return String(s ?? "x").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "x";
}

// ── MCP tool allowlist filter (add-mcp-tool-scoping D1/D2) ────────────────────
// Materializes the focused role's per-server tool allowlists as the config the
// preset bridge's scope module reads: tool-filter.json beside the copied
// bridge files (the chart-bind allowlist precedent — a plain data file, not a
// loader entry, so no patch row is consumed). The scope module itself ships
// beside the preset bridge (its relative import target) and is refreshed on
// every materialization, idempotently.
//
// `mcpTools` is the derived map ({server: [leaf...]}), null/empty = no
// filtering (full mode, legacy packs, a persona without allowlists) — the
// bridge no-ops on an empty mapping, which is what keeps every pre-change
// composition byte-identical in behavior.
// `dirs` ({dshHome, profileName}) re-aims the writer at a private home — the
// same parameterization writePresetsPatch takes, so agent-runner's per-role
// homes carry the filter through the one shared writer (zero format drift).
const TOOL_SCOPE_BRIDGE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template", "platform-tool-scope.js");
const TOOL_DESCRIPTION_BRIDGE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template", "platform-tool-description.js");
const TOOL_FILTER_FILE = "tool-filter.json";
const TOOL_DESCRIPTION_FILE = "tool-description.json";

// ── Annotation name alignment (add-tool-description-enrichment) ─────────────
// The market catalog names a server by its REGISTRY entry (`facet-market-mcp`);
// mcp.json composes the same server under the line's short name
// (`facet-market`). The overlay is keyed by the COMPOSED name because that is
// what dsh registers (`mcp__<serverName>__<leaf>`), so a catalog-keyed entry
// delivers nothing to any cell — measured 2026-11-24: 347 composed server
// slots across 39 cells, 0 enriched tools.
//
// Each pair below is proven by TOOL-NAME IDENTITY: the annotation's `tools`
// keys are exactly the server's real `@mcp.tool` names (wire-ops-mcp 25/25,
// lex-ops-mcp 13/13, wanxing-ops-mcp 9/9, fd-paper-trading 19/19 against their
// source trees; facet-market-mcp 7/7, facet-ops-mcp 6/6 against the live depth
// endpoint). NOT by URL or credential: the composed URLs are mesh addresses
// while the catalog advertises gateway addresses, and credentialRefs are not
// 1:1 with registry names (`wire-customer` → wire-ops-mcp, `lex` → lex-ops-mcp).
export const ANNOTATION_NAME_ALIASES = Object.freeze({
  "facet-market": "facet-market-mcp",
  "facet-ops": "facet-ops-mcp",
  "wire-ops": "wire-ops-mcp",
  "lex-ops": "lex-ops-mcp",
  "wanxing-ops": "wanxing-ops-mcp",
  // "paper-trading" was aliased to "fd-paper-trading" until the duplicate
  // baseline row died (fix-trading-pack-composition 3.2): the pack install is
  // now the only compose source and composes AS fd-paper-trading, so briefs
  // match directly. The credential REF "paper-trading" (paper-trading-
  // credentials.js / the connections card) is a different namespace — 壹座-side
  // credential refs, never a composed server name.
});

// Re-key catalog briefs onto the names this composition actually registers.
// Additive: the catalog name's own entries stay (an alias and its registry
// entry can both be composed), and an alias is only projected when its local
// name IS composed — no dead entries for servers this cell does not run.
export function alignBriefsToComposedNames(briefs, composedServers) {
  const tools = briefs?.tools;
  if (!tools || typeof tools !== "object") return briefs;
  const out = { ...tools };
  for (const [local, market] of Object.entries(ANNOTATION_NAME_ALIASES)) {
    if (!composedServers?.[local]) continue;
    for (const [key, value] of Object.entries(tools)) {
      if (!key.startsWith(`${market}__`)) continue;
      out[`${local}__${key.slice(market.length + 2)}`] = value;
    }
  }
  return { ...briefs, tools: out };
}

/**
 * Resident capability window (deliver-capability-scoped-views task 5.2).
 *
 * The focused assembly asks the capability catalog which capabilities a role
 * keeps resident (pack.needs ∩ the role's effective face). This is a WINDOW
 * over the model's capability directory, NOT a tool gate: the tool face below
 * is unchanged. Ships dark behind CAPABILITY_RESIDENT_VIEW so a deployment with
 * no catalog incurs no calls; when on, a catalog failure is a logged fact and
 * the turn still composes on tool-level trim (never a refusal, never a silent
 * widening).
 *
 * Cached per preset keyed by pack@version + needs + agent: those are the inputs
 * that change the window, so an unchanged pack never re-calls. A pack upgrade
 * bumps `version` and lands on a fresh key.
 */
const RESIDENT_VIEW_CACHE = new Map();

export function clearResidentCapabilityCache() {
  RESIDENT_VIEW_CACHE.clear();
}

export function residentViewEnabled(env = process.env) {
  const v = String(env?.CAPABILITY_RESIDENT_VIEW || "").toLowerCase();
  return v === "1" || v === "on" || v === "true";
}

export async function loadResidentCapabilityWindow({
  serverAccess,
  ownerServerAccess,
  needs,
  packUsed,
  agentId,
  cacheKey,
  loader = loadResidentCapabilities,
} = {}) {
  if (!residentViewEnabled()) return null;
  if (!serverAccess) return { ok: false, reason: "no_scope" };
  if (cacheKey && RESIDENT_VIEW_CACHE.has(cacheKey)) return RESIDENT_VIEW_CACHE.get(cacheKey);
  const pending = (async () => {
    try {
      const res = await loader({ serverAccess, ownerServerAccess, needs, packUsed, agentId });
      if (res?.ok) {
        const ids = (res.rows ?? []).map((r) => r?.id).filter((id) => typeof id === "string");
        return { ok: true, ids };
      }
      return { ok: false, reason: res?.degraded?.reason || "catalog_unavailable" };
    } catch (e) {
      return { ok: false, reason: "catalog_unavailable", message: e?.message || String(e) };
    }
  })();
  if (cacheKey) RESIDENT_VIEW_CACHE.set(cacheKey, pending);
  return pending;
}

/**
 * The doc's process-wide face: the union of the focused scope's map and every
 * per-preset face. Per-server this is set-union; a server that either side
 * leaves out stays out (absent = no filter), and an EMPTY array on one side is
 * a deliberate deny-all only when the other side has no opinion — a union must
 * never shrink what a member can reach, so non-empty always wins over empty.
 */
export function unionToolFaces(focused, byPreset) {
  const out = {};
  const add = (server, tools) => {
    if (!Array.isArray(tools)) return;
    if (!out[server]) { out[server] = new Set(tools); return; }
    for (const t of tools) out[server].add(t);
  };
  for (const [server, tools] of Object.entries(focused && typeof focused === "object" ? focused : {})) add(server, tools);
  for (const face of Object.values(byPreset && typeof byPreset === "object" ? byPreset : {})) {
    for (const [server, tools] of Object.entries(face?.mcpTools ?? {})) add(server, tools);
  }
  const plain = {};
  for (const [server, set] of Object.entries(out)) plain[server] = [...set].sort();
  return Object.keys(plain).length ? plain : null;
}

export function writeToolFilterPatch(mcpTools, { dirs = null, denyTools = null, scope = null } = {}) {
  const profileDir = dirs
    ? join(dirs.dshHome, "profiles", dirs.profileName || "platform")
    : dirname(MCP_PATCH_PATH);
  mkdirSync(profileDir, { recursive: true });
  // add-dsh-pod-adapter: pack homes pass the pod filter doc —
  // { mcpTools: <union>, byPreset: { <presetId>: { mcpTools: {…} } } } —
  // recognized by an own `byPreset` key (a raw per-server map never carries
  // one). The union feeds the guard/register-shadow (upper bound: never
  // narrower than a member's own allowlist); per-preset sections are the
  // member exact faces composition-time restrict resolves. Everything else
  // keeps the legacy single-map doc byte-for-byte.
  const doc = Object.hasOwn(mcpTools ?? {}, "byPreset")
    ? {
        mcpTools: mcpTools.mcpTools && typeof mcpTools.mcpTools === "object" ? mcpTools.mcpTools : {},
        ...(mcpTools.byPreset && typeof mcpTools.byPreset === "object" ? { byPreset: mcpTools.byPreset } : {}),
      }
    : { mcpTools: mcpTools && typeof mcpTools === "object" ? mcpTools : {} };
  // Operator-face provenance (add-crm-desk-bridge D5): the guard needs to know
  // WHICH denials are platform governance (no escape hatch) versus role
  // narrowing (Settings → MCP full-surface escape hatch applies). The faces of
  // servers actually present in the composition ride the doc; the guard reads
  // them per call. Absent section = pre-change denial copy byte-for-byte.
  const operatorSection = {};
  for (const [server, face] of Object.entries(OPERATOR_TOOL_FACES)) {
    if (doc.mcpTools && Object.hasOwn(doc.mcpTools, server)) operatorSection[server] = [...face].sort();
  }
  if (Object.keys(operatorSection).length) doc.operatorFaces = operatorSection;
  // Denied built-in tools (fix-external-team-chat-lane B3): a public-facing
  // persona may not use the workspace file tools (glob / grep / read / bash)
  // nor the roster-discovery tools (tool_search / list_agents /
  // list_mcp_resources) — the last group is how the model enumerated the
  // internal tool names in the first place. Absent ⇒ nothing denied (every
  // pre-change composition is byte-for-byte).
  if (Array.isArray(denyTools) && denyTools.length) {
    doc.denyTools = [...new Set(denyTools.filter((n) => typeof n === "string" && n.trim()))].sort();
  }
  // Closed-world shared baseline (cell-mcp-scoped-isolation D6): in scope mode
  // the guard may have to degrade (unreadable face / failed install) and it can
  // then still tell shared from private — shared stays callable, every other
  // server is denied. Off never carries the section (byte-identical doc).
  if (scope && Array.isArray(scope.shared)) {
    doc.scope = {
      mode: scope.mode === "tenant" ? "tenant" : "cell",
      shared: [...new Set(scope.shared.filter((n) => typeof n === "string" && n.trim()).map((n) => n.trim()))].sort(),
    };
  }
  atomicWriteTextIfChanged(join(profileDir, TOOL_FILTER_FILE), JSON.stringify(doc, null, 2) + "\n");
  try {
    atomicWriteTextIfChanged(join(profileDir, "platform-tool-scope.js"), readFileSync(TOOL_SCOPE_BRIDGE_SOURCE, "utf8"));
    // The description module rides the same refresh (the preset bridge imports
    // it — add-tool-description-enrichment); a stale copy keeps the prior
    // briefs serving, same degraded-window posture as the scope module.
    atomicWriteTextIfChanged(join(profileDir, "platform-tool-description.js"), readFileSync(TOOL_DESCRIPTION_BRIDGE_SOURCE, "utf8"));
  } catch (err) {
    // A stale copy from an earlier materialization keeps the guard alive; the
    // warning names the degraded window instead of failing composition.
    console.warn(`[dsh-profile] could not refresh platform-tool-scope.js (${err.message}); the existing copy (if any) keeps serving`);
  }
  return join(profileDir, TOOL_FILTER_FILE);
}

// ── Tool description overlay (add-tool-description-enrichment D1) ─────────────
// Materializes the annotation layer's canonical briefs as the config the
// preset bridge's description module reads: tool-description.json beside the
// copied bridge files (the tool-filter.json precedent — a plain data file, no
// patch row). `briefs` is getCanonicalBriefs()'s shape ({ tools: {
// "<server>__<leaf>": { brief, source, updatedAt } } }); null/empty REMOVES
// any stale file, so a disabled switch or a public-facing face leaves no
// overlay behind — the consumer reads absence as "no enrichment", keeping
// every pre-change composition byte-identical.
export function writeToolDescriptionOverlay(briefs, { dirs = null } = {}) {
  const profileDir = dirs
    ? join(dirs.dshHome, "profiles", dirs.profileName || "platform")
    : dirname(MCP_PATCH_PATH);
  const target = join(profileDir, TOOL_DESCRIPTION_FILE);
  const tools = briefs?.tools && typeof briefs.tools === "object" ? briefs.tools : {};
  const descriptions = {};
  let enriched = 0;
  for (const [key, v] of Object.entries(tools)) {
    const sep = key.indexOf("__");
    const brief = typeof v?.brief === "string" ? v.brief.trim() : "";
    if (sep <= 0 || !brief) continue;
    const server = key.slice(0, sep);
    const leaf = key.slice(sep + 2);
    if (!server || !leaf) continue;
    descriptions[server] ??= {};
    descriptions[server][leaf] = {
      brief,
      source: typeof v.source === "string" ? v.source : null,
      updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : null,
    };
    enriched++;
  }
  if (!enriched) {
    try { rmSync(target); } catch { /* absent is the goal */ }
    return null;
  }
  mkdirSync(profileDir, { recursive: true });
  const doc = { descriptions, meta: { enriched, source: "annotations", generatedAt: new Date().toISOString() } };
  atomicWriteTextIfChanged(target, JSON.stringify(doc, null, 2) + "\n");
  console.log(`[dsh-profile] tool-description overlay: ${enriched} tool(s) enriched → ${TOOL_DESCRIPTION_FILE}`);
  return target;
}

// ── Skills discovery patch (dsh-skill-filesystem) ──────────────────────────────
// The dsh-skill-filesystem plugin ships in the dsh-base bundle with no config, so
// it scans only its built-in roots (project .dsh/.agents, user ~/.dsh/~/.agents).
// To expose the project's skills/ dir, override the entry's config with
// customSkillDirs. This is
// an override-by-id patch (skill-filesystem exists in the base bundle, so cordis
// applies it — unlike the mcp entries, which are inserts). The dir is static, so
// written once at startup; no live-reload (skills/ doesn't change at runtime).
//
// add-pack-agent-scoping: customSkillDirs is a flat root list with no nested
// recursion, so the root list IS the scope. Full mode lists the deployment
// skills/ root, the user materialization root, and every pack root; focused
// mode (a pack persona preset) lists the skills/ baseline plus the focused
// pack's root only. The writer derives the list from the preset (deriveScope),
// the same invariant writeMcpPatch applies.
const SKILLS_PATCH_PATH = join(DSH_HOME, "profiles", PROFILE_NAME, "skills.patch.yml");

// persona-live-via-scoped-skills activation gate. DEFAULT OFF: when off,
// writeSkillsPatch composes the boot persona's skill roots into the single
// global face exactly as before (byte-identical). When ON, the global face is
// baseline-only and each persona's roots move into its preset's scoped
// skill-filesystem row (composePresetRows skillDirs), so a parked persona
// carries its own skills — see openspec change persona-live-via-scoped-skills.
// Flipped only after contract ⑲ is green on the deployed 0.2.2 image.
export function personaScopedSkillsEnabled() {
  return process.env.PERSONA_SCOPED_SKILLS === "1";
}

// The persona's EXTRA skill roots (beyond the deployment baseline) for one
// preset — the custom/pack/full branches previously inlined in
// writeSkillsPatch. Returns [] when the preset adds nothing over baseline
// (e.g. a bare standard row). Shared by writeSkillsPatch (global, flag off) and
// the boot-time per-preset skillDirs map (flag on).
export async function personaSkillDirs(agentPreset, { noOverlay = false, catalogView = null } = {}) {
  const scope = await deriveScope(agentPreset, { noOverlay, catalogView });
  const dirs = [];
  if (scope.source === "custom") {
    try {
      const sm = await import("./skill-materialize.js");
      const db = await import("./db.js");
      const enabledRows = db.isDbReady() ? db.listCustomSkills().filter((s) => s.enabled !== false) : [];
      const skillsDir = sm.buildCustomPresetSkillsRoot(scope.customPresetId, scope.skillsDecl, enabledRows, scope.overlay);
      if (skillsDir) dirs.push(skillsDir);
    } catch (e) {
      console.warn(`[dsh-profile] custom preset compose root unavailable; skills patch is baseline-only: ${e?.message || e}`);
    }
  } else if (scope.packId) {
    let skillsDir = scope.skillsDir;
    if (Array.isArray(scope.skillsDecl) || scope.overlay) {
      try {
        const sm = await import("./skill-materialize.js");
        const db = await import("./db.js");
        const enabledRows = db.isDbReady() ? db.listCustomSkills().filter((s) => s.enabled !== false) : [];
        const ownedRows = enabledRows.filter((s) => s.originPackId === scope.packId);
        skillsDir = sm.buildPersonaSkillsRoot(
          scope.packId,
          scope.persona ?? String(agentPreset),
          Array.isArray(scope.skillsDecl) ? scope.skillsDecl : null,
          ownedRows,
          scope.overlay,
          enabledRows,
        );
      } catch (e) {
        console.warn(`[dsh-profile] persona compose root unavailable; skills patch is baseline-only: ${e?.message || e}`);
        skillsDir = null;
      }
    }
    if (skillsDir) dirs.push(skillsDir);
  } else {
    // Full: the user root plus every pack root.
    try {
      const sm = await import("./skill-materialize.js");
      dirs.push(sm.MATERIALIZE_DIR);
      dirs.push(...sm.listPackSkillsRoots());
    } catch (e) {
      console.warn(`[dsh-profile] skill materialization unavailable; skills patch is baseline-only: ${e?.message || e}`);
    }
  }
  if (await skillRouterActive()) return await routerSkillDirs(dirs);
  // Turning routing off is also the retract path: remove only bytes the ledger
  // proves the router wrote, then let the direct roots compose as before.
  try {
    const sm = await import("./skill-materialize.js");
    sm.retractRouterWrites("dsh");
  } catch { /* no router writes to remove */ }
  return dirs;
}

// Skill routing is a subscriber preference (harness-skill-router): when off,
// personaSkillDirs returns exactly the roots it composed before this change.
async function skillRouterActive() {
  try {
    const db = await import("./db.js");
    return Boolean(db.isDbReady() && db.getSkillRouterEnabled());
  } catch {
    return false;
  }
}

// dsh routes without a catalog install entry: it is the platform runtime, not
// an editor target, so it carries no `install.skillRouter` declaration. Its
// skill-filesystem provider already consumes `disable-model-invocation`
// (openspec: skill-invocation), which is the whole capability the cell-side
// router needs. Do not infer editor-target behavior from this constant.
const DSH_SUPPORTS_USER_ONLY_SKILLS = true;

// Collapse the composed skill roots into one router root. Direct skills keep
// a symlink in the router root so they remain callable; routed skills are
// listed only in the router body (and stubbed when the harness supports a
// user-only face). Any failure falls back to the direct roots — a broken
// router must never take the skill surface down with it.
async function routerSkillDirs(dirs) {
  try {
    const sm = await import("./skill-materialize.js");
    const db = await import("./db.js");
    if (!db.isDbReady()) return dirs;
    const enabledRows = db.listCustomSkills().filter((s) => s.enabled !== false);
    const directOverrides = db.getSkillDirectOverrides() ?? [];
    // Key by the on-disk segment, not the raw name: safeDir() rewrites anything
    // outside [A-Za-z0-9._-], and a raw-name map drops every such skill from the
    // composed patch (routing ON replaces the parent root, so "dropped" means
    // "vanished from the skill surface").
    const byDirName = new Map(enabledRows.map((r) => [sm.skillDirName(r.name), r]));
    const toRouterSkill = (row) => ({
      name: row.name,
      description: row.description || "",
      dir: dirname(sm.skillFilePathOf(row)),
    });
    const routedRows = [];
    const directRows = [];
    const directDirs = [];
    for (const dir of dirs) {
      // listSkillDirNames follows symlinks: persona and custom-preset roots link
      // each skill dir, and Dirent.isDirectory() is false for a link.
      const rows = sm.listSkillDirNames(dir).map((n) => byDirName.get(n)).filter(Boolean);
      for (const row of sm.routedSkills({ skills: rows, directOverrides })) routedRows.push(row);
      for (const row of rows) {
        if (routedRows.some((r) => r.name === row.name)) continue;
        directRows.push(row);
        directDirs.push(dirname(sm.skillFilePathOf(row)));
      }
    }
    if (routedRows.length === 0) return dirs;
    const routerRoot = sm.buildRouterRoot({
      name: "skill-router",
      skills: routedRows.map(toRouterSkill),
      harness: "dsh",
    });
    if (DSH_SUPPORTS_USER_ONLY_SKILLS) {
      const out = sm.writeRoutingStubs({
        root: routerRoot,
        skills: routedRows.map(toRouterSkill),
        readers: ["dsh"],
        understands: () => DSH_SUPPORTS_USER_ONLY_SKILLS,
      });
      if (out.written) {
        console.log(`[dsh-profile] skill router: ${out.written} user-only stub(s) at ${out.stubRoot}`);
        return [routerRoot, out.stubRoot, ...directDirs];
      }
      console.warn(`[dsh-profile] skill router stubs skipped: ${out.reason || "unknown reason"}`);
    }
    return [routerRoot, ...directDirs];
  } catch (e) {
    console.warn(`[dsh-profile] skill router unavailable; skills patch is direct roots: ${e?.message || e}`);
    return dirs;
  }
}

export async function writeSkillsPatch({ agentPreset = null, extraDirs = [], noOverlay = false } = {}) {
  // ponytail: single static entry; customSkillDirs is the only field that matters
  // (providerName/includeDefaultRoots/watch take schema defaults when config is
  // overridden, so the built-in discovery roots are preserved). extraDirs appends
  // deployment-specific roots after the derived set.
  const scope = await deriveScope(agentPreset, { noOverlay });
  // repoRoot: cells sit in a per-user cwd; the baseline skills/ dir ships in the image.
  // Scoped mode: persona roots ride its preset's scoped skill row, so the
  // global face is baseline-only (no cross-persona leak). Flag off: the boot
  // persona's roots stay global exactly as before.
  const dirs = [repoRoot("skills")];
  if (!personaScopedSkillsEnabled()) dirs.push(...(await personaSkillDirs(agentPreset, { noOverlay })));
  dirs.push(...(Array.isArray(extraDirs) ? extraDirs : [extraDirs]).filter(Boolean));
  const entry = {
    id: "skill-filesystem",
    name: "@deepseek-ai/dsh-skill-filesystem",
    config: { customSkillDirs: dirs },
  };
  atomicWriteTextIfChanged(SKILLS_PATCH_PATH, yaml.dump([entry]));
  const focusLabel = scope.source === "custom"
    ? `focused: ${scope.customPresetId}`
    : scope.packId
      ? `focused: ${scope.packId}`
      : "full";
  console.log(
    `[dsh-profile] wrote skills patch (${focusLabel}${scope.overlay ? " +overlay" : ""}${personaScopedSkillsEnabled() ? " scoped" : ""}; customSkillDirs: ${dirs.join(", ")}) → ${SKILLS_PATCH_PATH}`,
  );
  return SKILLS_PATCH_PATH;
}

// ── Pack agent resource scope (add-pack-agent-scoping) ───────────────────────
// Selecting a pack persona focuses the runtime: only the deployment baseline
// plus that pack's resource set loads (spec: pack-agent-scoping). The scope is
// a DERIVED invariant — f(selected preset), evaluated inside both patch
// writers on every write — so boot, MCP CRUD, preset switches and crash
// respawns all compose consistently with no scope preference that can drift.
// Shipped presets and every non-pack preset keep the full surface.

// PACK_BASELINE_MCP: comma/space-separated server names that stay loaded in
// EVERY mode on top of the mcp.json operator layer (operator-owned; fd-prod
// lists e.g. websearch). Resolved against installed servers at write time —
// an unresolvable name warns and skips, the envRefs convention.
function baselineMcpNames() {
  return (process.env.PACK_BASELINE_MCP || "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

// PLATFORM_BASELINE_MCP: the platform's OWN bridges — servers the deployment
// ships in platform.bundle.json rather than in the operator's mcp.json. They are
// the same kind of thing as the mcp.json layer (part of the runtime, not a
// business face), so they must survive focusing exactly like it does.
//
// Why this is a code constant and not just an operator env entry: there are TWO
// baseline channels (mcp.json + bundle-seeded extension_configs) and the focus
// keep-set only knew the first, so `PACK_BASELINE_MCP` had to name every bundled
// bridge by hand or it silently vanished. Live proof 2026-11-11: the owner's
// focused patch listed actions/fleet/cron/library/delegation/playwright but no
// `input-request`, while an unfocused cell on the same image had it — the model
// therefore had no way to ask the user anything, and the card smoke failed with
// "卡片出现时不是 pending 态" rather than a configuration error.
//
// `input-request` belongs here rather than in a persona's resource set: asking
// the human is not a capability a role opts into, it is how a role that needs a
// human reaches them. (The public-facing narrowing still drops it — an owner-
// only card answered by nobody must not sit in front of a visitor.)
export const PLATFORM_BASELINE_MCP = Object.freeze([
  "input-request",
  // 永忆是全局 memory 义务（cellMemoryMount 注入，trim keepMemory 保留），
  // 这里补全「每个智能体自带文档面 + 智语面」：library 是对所有角色开放的
  // 文档库读面（实际可见范围仍由 library-boundary 的 knowledge_profile 约束），
  // zhiyu-manager 是智语房间/公告的读写提议面（7 个工具，含提议创建/邀请/结束）。
  "library",
  "zhiyu-manager",
]);

/**
 * Presets with an open turn, read from the runtime's existing per-session
 * turn state (`ctx.streamingSessions`) and the bridge's session→preset map.
 * No new tracking: an unparked streaming session uses the current default.
 */
export function streamingPresetIdsOf(ctx) {
  const sessions = typeof ctx?.streamingSessions === "function" ? ctx.streamingSessions() : [];
  return [...new Set(sessions.map((sid) => ctx.dshBridge?.preparedPreset?.(sid) ?? ctx.currentPreset).filter(Boolean))];
}

// ── Scoped connection-set composition (cell-mcp-scoped-isolation D4) ─────────
//
// One cell has ONE dsh child and ONE patch file. When several sessions with
// different presets are live, writing "only the current preset's servers"
// makes the last switch clobber every other session's private servers. So in a
// scoped cell the patch is:
//
//   baseline = mcp.json operator layer ∪ PACK_BASELINE_MCP ∪ PLATFORM_BASELINE_MCP
//              ∪ every configured server whose mcpScope is NOT cell/tenant
//   private  = ⋃ over active presets (deployment default + each session's
//              parked/live preset) of the preset's mcpKeep references that are
//              cell/tenant-scoped and survived the scope gate
//   compose  = baseline ∪ prunePrivateToBudget(private)
//
// Baseline is never dropped by focus (a scope-excluded row is already gone
// before this runs, and overlay add only restores from that filtered
// universe). Budget prunes private only, deterministically. Off callers never
// reach this function — their focus block stays byte-identical.
async function composeScopedServers({ servers, mcpJsonServers, scope, defaultPreset, activePresets, streamingPresets = null, presetPriorities = null, catalogView = null }) {
  const streaming = new Set(Array.isArray(streamingPresets) ? streamingPresets : []);
  const available = { ...servers };
  // Baseline first, so a baseline name that a preset also references never
  // enters the budget as private.
  const baseline = new Set(Object.keys(mcpJsonServers));
  for (const name of [...baselineMcpNames(), ...PLATFORM_BASELINE_MCP]) {
    if (servers[name]) baseline.add(name);
    else if (!PLATFORM_BASELINE_MCP.includes(name)) {
      console.warn(`[dsh-profile] PACK_BASELINE_MCP entry "${name}" is not installed; skipping`);
    }
  }
  const privateCandidates = new Set();
  for (const [name, config] of Object.entries(servers)) {
    if (baseline.has(name)) continue;
    const s = config?.mcpScope;
    if (s === "cell" || s === "tenant") privateCandidates.add(name);
    else baseline.add(name);
  }
  // Active presets: the deployment default plus each live session's parked
  // preset. A failed derivation must not widen the surface — skip that preset.
  const presets = [...new Set([...(Array.isArray(activePresets) ? activePresets : []), defaultPreset].filter(Boolean))];
  // Budget priority tiers (D5, task 4.2): an explicit tier from the caller
  // (running/streaming session = 3) wins; otherwise the deployment default is
  // 2 and every other active preset is 1. Inactive presets are not in the
  // candidate set at all. Equal tiers break by name inside the budget.
  const presetTier = (preset) => {
    const explicit = Number(presetPriorities?.[preset]);
    if (Number.isFinite(explicit)) return explicit;
    return preset === defaultPreset ? 2 : 1;
  };
  const privateKeep = new Set();
  const priorities = {};
  // Full mode (no default preset) is entitled to the whole private surface.
  if (!defaultPreset) {
    for (const name of privateCandidates) {
      privateKeep.add(name);
      priorities[name] = 2;
    }
  }
  for (const preset of presets) {
    let keep = null;
    try {
      keep = (await deriveScope(preset, { noOverlay: true, catalogView })).mcpKeep;
    } catch (e) {
      console.warn(`[dsh-profile] scoped union: derive "${preset}" failed, private refs skipped: ${e?.message || e}`);
      continue;
    }
    // Full-mode (null mcpKeep) is entitled to the whole private surface.
    const refs = keep == null ? [...privateCandidates] : keep.filter((n) => privateCandidates.has(n));
    for (const name of refs) {
      privateKeep.add(name);
      // A session with an open turn outranks the deployment default; the
      // rest tie and the budget's own name order breaks ties.
      const priority = streaming.has(preset) ? 3 : presetTier(preset);
      priorities[name] = Math.max(priorities[name] ?? 0, priority);
    }
  }
  // The default preset's stored overlay rides LAST, but only from the
  // scope-filtered universe — it can never resurrect a scope-excluded row.
  if (scope?.overlay) {
    for (const name of scope.overlay.addMcp ?? []) {
      if (baseline.has(name) || privateKeep.has(name) || !available[name]) continue;
      if (privateCandidates.has(name)) privateKeep.add(name);
      else baseline.add(name);
    }
    for (const name of scope.overlay.removeMcp ?? []) {
      baseline.delete(name);
      privateKeep.delete(name);
    }
  }
  // Budget AFTER scope: shared is exempt and never a pruning candidate.
  const budget = prunePrivateToBudget({
    privateNames: [...privateKeep],
    priorities,
    sharedNames: [...baseline],
    env: process.env,
  });
  for (const { name, reason } of budget.pruned ?? []) {
    privateKeep.delete(name);
    console.warn(`[dsh-profile] scoped MCP budget: dropped private "${name}" — ${reason}`);
  }
  const compose = new Set([...baseline, ...privateKeep]);
  const dropped = [];
  for (const name of Object.keys(servers)) {
    if (!compose.has(name)) {
      delete servers[name];
      dropped.push(name);
    }
  }
  console.log(
    `[dsh-profile] scoped MCP composition (mode ${mcpScopeMode()}): ` +
      `baseline [${[...baseline].filter((n) => available[n]).sort().join(", ") || "(none)"}] ∪ ` +
      `private [${[...privateKeep].sort().join(", ") || "(none)"}]` +
      (dropped.length ? `, dropped [${dropped.sort().join(", ")}]` : "") +
      (budget.level === "hard" ? `, pruned ${budget.pruned.length} over hard limit ${budget.hardLimit}` : ""),
  );
  return { baseline: [...baseline], private: [...privateKeep], dropped, pruned: budget.pruned };
}

// The public tool face (fix-external-team-chat-lane B3, decision 2026-10-30):
// a public-facing pack's personas may mount the fleet bridge (its own team
// lane) and the market/directory faces, and NOTHING else. Everything else —
// the internal business desks (wire-ops / lex-ops / paper-trading /
// facet-market / facet-ops / fd-*) and the authoring surfaces (pack-author /
// blueprint-author) — stays off, because their names and descriptions reach
// the model and end up in visitor-facing answers.
//
// Configurable so an operator can widen it without a code change; the default
// is the list the user approved.
const PUBLIC_FACE_DEFAULT = ["fleet", "market", "marketplace", "market-catalog", "websearch", "fd-official-web"];

// Faces whose name begins with a public prefix but which are INTERNAL. A prefix
// match alone would expose them (see isPublicFace); an operator may still admit
// one by naming it verbatim.
const INTERNAL_ONLY_FACES = new Set(["fleet-architect"]);

// The built-in tools a public-facing persona may not use. The workspace file
// tools would let it read the deployment's own project files; the roster
// discovery tools are how the model enumerates the internal tool names.
//
// The opt-in bundles below (plugin supply ships them OFF; an operator enables
// them per profile) are just as dangerous when someone does enable them: a
// terminal is a shell, CUA drives the host's screen and keyboard, and the
// session-query tools read the deployment's other sessions. A visitor-facing
// persona keeps none of them regardless of what the operator turned on.
export const PUBLIC_FACING_DENIED_TOOLS = [
  "glob",
  "grep",
  "read",
  "bash",
  "list_agents",
  "list_mcp_resources",
  "tool_search",
  // @deepseek-ai/dsh-experimental-terminal-bundle
  "terminal_open",
  "terminal_send",
  "terminal_read",
  "terminal_close",
  "terminal_list",
  "terminal_signal",
  // @deepseek-ai/dsh-cua-bundle (tool name differs by generation)
  "cua",
  "cua_run_code",
  // @deepseek-ai/dsh-experimental-session-search
  "session_search",
  "session_trace",
  "session_event_read",
  "session_event_search",
  "session_event_trace",
];

function publicFaceNames() {
  const raw = process.env.PACK_PUBLIC_FACE_MCP;
  const names = raw === undefined
    ? PUBLIC_FACE_DEFAULT
    : raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  return new Set(names);
}

/** Did the operator name this face ITSELF (not merely via an allowed prefix)? */
function explicitlyNamedFace(name) {
  if (process.env.PACK_PUBLIC_FACE_MCP === undefined) return false;
  return publicFaceNames().has(name);
}

export function isPublicFace(name) {
  if (!name) return false;
  // Prefix match on the declared list: "market" admits "marketplace" and
  // "market-catalog" — the operator names a FACE, not a server.
  //
  // BUT a prefix must not swallow a DIFFERENT internal face that happens to
  // share the word: "fleet" admits the team-report face, and `fleet-architect`
  // is the internal read/write surface (fleet_list/spec/turns + drafts). Letting
  // the prefix admit it put an internal tool face in front of visitors — the
  // exact hole `fleet-architect`'s exemption test exists to catch
  // (scripts/test-external-team-chat-lane.mjs B3 × 读面豁免). Explicit
  // exclusions win over the prefix, and the operator can still re-admit one by
  // naming it verbatim in PACK_PUBLIC_FACE_MCP.
  if (INTERNAL_ONLY_FACES.has(name) && !explicitlyNamedFace(name)) return false;
  for (const allowed of publicFaceNames()) {
    if (name === allowed || name.startsWith(`${allowed}-`)) return true;
  }
  return false;
}

// Stage 1 — preset id → persona: the merged-catalog entry's installed pack
// plus the manifest's agent entry, or (third family, add-custom-presets D3)
// the entry's user_presets row. Going through the MERGED catalog (not the
// installed-pack list) keeps derivation honest about shadowing: an id the
// cloud or agents.json overrides is no longer a pack persona OR a custom
// preset — its generated preset composes the overriding entry's persona — so
// it resolves to no persona and runs full. Requires the generated preset to
// exist for the id (hasCatalogAgentPreset); a departed entry's preset is
// pruned, and its stale selection self-heals. Returns null for every
// full-mode case; otherwise { source: "pack", packId, packName, manifest,
// agent } or { source: "custom", row }. Exported for the follow-up changes
// (overlay, custom presets) that feed the same derivation.
export async function resolvePersona(presetId, { catalogView = null } = {}) {
  if (!presetId || SHIPPED_PRESET_IDS.includes(presetId)) return null;
  let entry = null;
  try {
    // Boot derives every known preset in a loop; each resolve used to call
    // getChatAgentEntries(), which re-merges the registry + installed packs +
    // user presets per call (O(n²) over the roster). Callers that derive many
    // presets pass ONE mergedView() so the loop pays a single merge while the
    // resolved entry is identical to the per-call read.
    const entries = catalogView?.chatAgentEntries
      ?? (await import("./catalog.js")).getChatAgentEntries();
    // Match the catalog id in EITHER form: callers hold the catalog id (the
    // picker, the overlay panel) or its roster/dash form (ctx.currentPreset,
    // which is what a switch persisted into the runtime).
    entry = entries.find(
      (e) => (e.packId || e.customPreset) && (e.id === presetId || rosterPresetId(e.id) === presetId),
    ) || null;
  } catch (e) {
    console.warn(`[dsh-profile] scope derivation: catalog unavailable (${e?.message || e}); composing full`);
    return null;
  }
  if (!entry || !hasCatalogAgentPreset(entry.id)) return null;
  // Third family — the custom preset's row IS the resource truth (its
  // reference list resolves against the locally-available universe at
  // composition time; nothing to repair when packs come and go).
  if (entry.customPreset) {
    let row = null;
    try {
      const db = await import("./db.js");
      if (db.isDbReady()) row = db.getUserPreset(entry.id);
    } catch { /* DB off ⇒ full */ }
    if (!row) {
      console.warn(`[dsh-profile] preset '${entry.id}' names a custom preset that no longer exists; composing full`);
      return null;
    }
    return { source: "custom", catalogId: entry.id, row };
  }
  // → the installed pack's manifest (the resource set's source of truth). A
  // pack that left composes full — derivation self-heals a stale selection.
  let installed = null;
  try {
    const db = await import("./db.js");
    if (db.isDbReady()) installed = db.getInstalledPack(entry.packId);
  } catch { /* DB off ⇒ full */ }
  if (!installed?.manifest) {
    console.warn(`[dsh-profile] preset '${entry.id}' names pack '${entry.packId}' which is not installed; composing full`);
    return null;
  }
  // packPersonas: a persona-less pack's implicit face resolves here too, so
  // selecting the pack preset reaches its own mcpServers (1.5).
  const agent = packPersonas(installed).find((a) => a?.id === entry.id) ?? null;
  return { source: "pack", catalogId: entry.id, packId: entry.packId, packName: installed.name ?? entry.packId, manifest: installed.manifest, agent };
}

// Stage 2 — persona → effective resource set. Returns { source: null } for
// full mode, { source: "pack", packId, packName, persona, mcpKeep, mcpTools,
// skillsDir, skillsDecl, overlay } for a pack persona, or { source: "custom",
// customPresetId, customPresetName, mcpKeep, skillsDir, skillsDecl, overlay }
// for a custom preset. Declaration semantics (D2/D4): a pack persona's absent
// dimension keeps the whole-pack set for it, a present one narrows
// (present-but-empty ⇒ none for that dimension); a custom preset's reference
// list is always the declaration (empty ⇒ baseline only). Pure derivation
// (DB/catalog reads only, no writes — the compose roots are BUILT by
// writeSkillsPatch, which is why skillsDir reports the root only once it
// exists), so a stale patch self-heals on the next write.
//
// add-focus-overlay: the preset's stored preference diff rides along as an
// additional derivation input (`overlay`, null when none is stored) — the
// effective scope stays f(selected preset, preset's overlay), still derived
// at every composition with no independent scope state. `noOverlay` suppresses
// the input for callers that need the pre-overlay derivation (the probe's
// derived-vs-derived±overlay report); it never affects full mode.
//
// add-mcp-tool-scoping D6: `mcpTools` carries the per-server tool allowlists —
// for each KEPT reference, the role's resources.mcpTools list when declared
// (intersected with the pack-level allowTools for defense — the validator
// already enforces subset at publish), else the pack-level allowTools, else
// the server is absent from the map = full surface. null for full mode and
// custom presets (v1 declares tools on packs only).
//
// full-mode-tool-scope: full mode and custom presets gain a tool dimension too.
// The union is derived from the durable installed-pack snapshots at EVERY
// composition (never persisted), and the per-server override (a global
// preference) removes a server from any map — removal IS the marker, because
// the runtime bridge only narrows servers present in the map.

// full-mode-tool-scope shipped behind an opt-in flag while the packs' tool
// declarations were backfilled. They are backfilled now, and the flag had
// drifted off in prod (so custom presets/full mode never derived a tool
// dimension and the per-server full-surface escape hatch did nothing). Default
// ON; an explicit "off" stays the rollback lever the e2e configs use.
const fullModeToolScopeEnabled = () =>
  String(process.env.FULL_MODE_TOOL_SCOPE ?? "on").trim().toLowerCase() !== "off";

// cell-mcp-scoped-isolation (phase 1): the configurable MCP scope axis. Only
// the exact literals arm it; anything else — including unset — is "off", which
// is byte-identical to the pre-change profile (no row is dropped for scope).
export const mcpScopeMode = () => {
  const v = String(process.env.MCP_SCOPE_MODE || "").trim().toLowerCase();
  return v === "cell" || v === "tenant" ? v : "off";
};

// Structured operator signal for a misconfigured mcpScope declaration (spec:
// invalid / incomplete scope SHALL warn). JSON so a log reader can key on
// `code`. Off never reaches here, so off emits nothing.
function warnMcpScope(row, code, reason) {
  console.warn(`[mcp-scope] ${JSON.stringify({
    code,
    server: row.name ?? null,
    mcpScope: row.config?.mcpScope ?? null,
    reason,
  })}`);
}

// Sibling of the requiredGroups runtime gate (writeMcpPatchInner). While the
// mode is off every row passes — byte-identical behavior. Otherwise a row's
// per-server `mcpScope` (from extension_configs.config_json; absent = shared)
// decides: shared is always kept; tenant needs a group intersection with the
// gated column; cell belongs to one cell (cellId or owner email).
function mcpScopeKeepsRow(row, userGroups, ownerEmail) {
  if (mcpScopeMode() === "off") return true;
  const scope = row.config?.mcpScope;
  if (scope === undefined || scope === null || scope === "shared") return true;
  if (scope !== "tenant" && scope !== "cell") {
    // Unknown literal: fail safe as shared (never widen to cell/tenant) + warn.
    warnMcpScope(row, "invalid_mcp_scope", "unknown mcpScope treated as shared");
    return true;
  }
  if (scope === "tenant") {
    // Incomplete declaration: never silently widen; the gate below decides.
    if (!row.requiredGroups?.length) {
      warnMcpScope(row, "tenant_without_groups", "tenant mcpScope has no required_groups");
    }
    // Parity with the base gate: auth off (no identity) = machine owner.
    if (userGroups === null) return true;
    return Boolean(row.requiredGroups?.length) &&
      userGroups.some((g) => row.requiredGroups.includes(g));
  }
  // cell: only the owning cell sees it. cellId and owner email are distinct
  // axes; match whichever the row declares, fail closed when neither matches.
  const cellId = row.config?.cellId || null;
  const owner = row.config?.ownerEmail || null;
  const callerCell = process.env.CELL_ID || null;
  if (cellId && callerCell && String(cellId) === String(callerCell)) return true;
  if (owner && ownerEmail && String(owner).trim().toLowerCase() === String(ownerEmail).trim().toLowerCase()) return true;
  return false;
}

// Fail-open: an unavailable DB yields no filter rather than hiding tools.
async function readFullSurfaceOverrides() {
  try {
    const db = await import("./db.js");
    if (!db.isDbReady()) return [];
    return db.getFullSurfaceServers();
  } catch {
    return [];
  }
}

async function fullModeToolInputs() {
  let installed = [];
  let overrides = [];
  try {
    const db = await import("./db.js");
    if (db.isDbReady()) {
      installed = db.listInstalledPacks();
      overrides = db.getFullSurfaceServers();
    }
  } catch { /* no inputs ⇒ no filter (fail open) */ }
  return { union: deriveFullModeToolScope(installed, overrides), overrides };
}

export async function deriveScope(agentPreset, { noOverlay = false, catalogView = null } = {}) {
  const full = { source: null, packId: null, packName: null, persona: null, mcpKeep: null, mcpTools: null, skillsDir: null, skillsDecl: undefined, overlay: null };
  const persona = await resolvePersona(agentPreset, { catalogView });
  if (!persona) {
    // Full mode's tool dimension (full-mode-tool-scope B1/B2): the union of
    // the installed packs' declarations, with the safety valve inside the
    // derivation. Flag off keeps the pre-change null composition.
    if (!fullModeToolScopeEnabled()) return full;
    const { union } = await fullModeToolInputs();
    return { ...full, mcpTools: union };
  }
  let overlay = null;
  if (!noOverlay) {
    try {
      const db = await import("./db.js");
      // The diff is stored under the CATALOG id (the form the panel PUTs);
      // `agentPreset` may arrive as the roster/dash form.
      if (db.isDbReady()) overlay = db.getFocusOverlay(persona.catalogId ?? agentPreset);
    } catch { /* no overlay input ⇒ derived-only focus */ }
  }
  if (persona.source === "custom") {
    const row = persona.row;
    let skillsDir = null;
    try {
      const sm = await import("./skill-materialize.js");
      const dir = sm.customPresetSkillsRoot(row.id);
      if (existsSync(dir)) skillsDir = dir;
    } catch { /* no compose root yet ⇒ baseline-only focus */ }
    const mcpKeep = [...new Set(row.mcpServers ?? [])];
    // Tool dimension (full-mode-tool-scope D4): a declared per-server list
    // narrows; an absent one inherits the full-mode union; the override
    // removes the server. Flag off keeps the pre-change null byte-for-byte.
    let mcpTools = null;
    if (fullModeToolScopeEnabled()) {
      const inputs = await fullModeToolInputs();
      mcpTools = customPresetToolScope(mcpKeep, row.mcpTools ?? {}, inputs.union, inputs.overrides);
    }
    return {
      source: "custom",
      packId: null,
      packName: null,
      persona: null,
      customPresetId: row.id,
      customPresetName: row.name,
      mcpKeep,
      mcpTools,
      skillsDir,
      skillsDecl: [...new Set(row.skills ?? [])],
      overlay,
    };
  }
  // D5 — the install report is the collision truth: a skill skipped at install
  // never materialized into the pack root, so the root itself already excludes
  // it; MCP refs intersect with the installed set at patch-write time.
  const packRefs = (persona.manifest.mcpServers ?? [])
    .map((m) => (typeof m?.registryName === "string" ? m.registryName : null))
    .filter(Boolean);
  const declaredMcp = persona.agent?.resources?.mcpServers;
  const mcpKeep = Array.isArray(declaredMcp)
    ? packRefs.filter((name) => declaredMcp.includes(name))
    : packRefs;
  // Tool allowlists (add-mcp-tool-scoping D6) — one shared definition with the
  // serving descriptor (lib/pack-manifest.js effectiveMcpTools); only kept
  // servers appear, a dropped server's allowlist is moot (not loaded).
  const mcpTools = effectiveMcpTools(persona.manifest, persona.agent);
  // Per-server full-surface override (full-mode-tool-scope B3): removing the
  // key IS the marker — the bridge only narrows servers present in the map.
  for (const server of await readFullSurfaceOverrides()) delete mcpTools[server];
  const skillsDecl = persona.agent?.resources?.skills;
  let skillsDir = null;
  try {
    const sm = await import("./skill-materialize.js");
    if (Array.isArray(skillsDecl)) {
      // Declared skills dimension: the persona compose root is the scope
      // (built by writeSkillsPatch; empty declaration ⇒ null = baseline only).
      if (skillsDecl.length > 0) {
        const dir = sm.personaSkillsRoot(persona.packId, persona.agent?.id ?? String(agentPreset));
        if (existsSync(dir)) skillsDir = dir;
      }
    } else {
      const dir = sm.packSkillsRoot(persona.packId);
      if (existsSync(dir)) skillsDir = dir;
    }
  } catch { /* no pack root ⇒ baseline-only focus */ }
  return {
    source: "pack",
    packId: persona.packId,
    packName: persona.packName,
    persona: persona.agent?.id ?? null,
    mcpKeep,
    mcpTools,
    skillsDir,
    skillsDecl: Array.isArray(skillsDecl) ? skillsDecl : undefined,
    overlay,
    // External-team declaration (fix-external-team-chat-lane B3): the pack
    // says it faces visitors, so its personas get the narrowed public tool
    // face. Absent ⇒ undefined ⇒ the current focus path is byte-identical.
    publicFacing: persona.manifest?.publicFacing === true,
  };
}

// ── Agent preset roster patch (dsh-agent-presets + preset bridge) ──────────────
// The dsh runtime composes agent presets (agent modes) through the
// @deepseek-ai/dsh-agent-presets roster service: it scans the SHIPPED preset
// root (config/agent-presets in the installed @deepseek-ai/dsh package) plus
// the user root (~/.dsh/.agent-presets, appended by the plugin's default
// includeUserRoot) and mounts the selected composition on each new session.
// The stock sdk-jsonrpc-server has zero preset awareness, so this generator
// also ships a small bridge plugin (dsh-profile-template/
// platform-preset-bridge.js, copied into the profile dir) that subclasses the
// SDK server: initialize carries the selected preset, session creation mounts
// it pre-publication, and a `presets/list` RPC serves the roster to the web
// picker. Everything rides one --patch overlay (presets.patch.yml):
//   - the stock `sdk-jsonrpc-server` row is disabled (a non-insert patch
//     cannot change a row's plugin name, and re-inserting the same id fails
//     the boot with "duplicate loader entry id" — so: disable + insert fresh);
//   - the `agent-presets` roster row is inserted (default `standard`, shipped
//     root at trust `system`);
//   - the bridge is inserted under a fresh `platform-sdk-server` row.
// Unresolvable shipped root → the whole overlay is skipped with a warning:
// chat still works on the bare host composition and the picker stays empty
// (graceful degradation, never a boot failure).
const BRIDGE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template", "platform-preset-bridge.js");
const PRESET_BRIDGE_FILE = "platform-preset-bridge.js";
export const DEFAULT_AGENT_PRESET = "standard";

// The platform-owned standard agent-plane composition (0.2.0, ADR-0023 D7.2):
// dsh no longer ships config/agent-presets — "the deployment persona is a
// deployment choice" — so the composition lives in dsh-profile-template/ as
// data, translated once from the 0.1.1 shipped `standard`. Every generated
// preset composes from THIS file with the persona row's text swapped, so one
// template serves the platform cell and the runner alike.
const STANDARD_COMPOSITION_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "dsh-profile-template",
  "standard.agent.cordis.yml",
);

// The two `!!js` platform gates in the template are evaluated HERE, at
// composition-write time: this writer runs on the target host, so the rows it
// emits carry plain booleans and the whole plugins list stays plain YAML
// (round-trippable by js-yaml — the 0.1.1 text-surgery workaround retired).
export function standardCompositionRows() {
  const text = readFileSync(STANDARD_COMPOSITION_SOURCE, "utf8")
    .replaceAll("disabled: !!js process.platform === 'win32'", `disabled: ${process.platform === "win32"}`)
    .replaceAll("disabled: !!js process.platform !== 'win32'", `disabled: ${process.platform !== "win32"}`);
  const rows = yaml.load(text);
  if (!Array.isArray(rows)) throw new Error(`standard composition is not an entry list: ${STANDARD_COMPOSITION_SOURCE}`);
  return rows;
}

// One generated preset's plugin rows: the standard composition with the
// persona row's prefix swapped (data-level, not YAML round-trip; 0.2.0's
// dsh-persona schema is prefix/suffix sections).
//
// persona-live-via-scoped-skills: when `skillDirs` is given, the preset also
// carries a scoped `skill-filesystem` row (includeDefaultRoots:false). On dsh
// 0.2.2 a plugin mounted inside an agent preset's standing composition
// registers its skills into THAT preset's scope layer alone (dsh-skill:
// "a plugin mounted by an agent preset's standing composition lands in that
// preset's layer"), so a session created under this preset sees its own roots
// and no other persona's. The global skill-filesystem (from dsh-base) still
// registers the baseline roots for everyone.
export function composePresetRows(persona, { skillDirs } = {}) {
  const rows = structuredClone(standardCompositionRows());
  const personaRow = rows.find((r) => r && typeof r === "object" && r.id === "persona");
  if (!personaRow) throw new Error("standard composition has no `persona` row");
  personaRow.config = { ...(personaRow.config ?? {}), prefix: persona };
  appendPersonaSkillRow(rows, skillDirs);
  return rows;
}

// Append the persona's scoped skill-filesystem row (see composePresetRows).
// Shared by composePresetRows and the standard row so both can carry skillDirs.
function appendPersonaSkillRow(rows, skillDirs) {
  if (Array.isArray(skillDirs) && skillDirs.length) {
    rows.push({
      id: "persona-skills",
      name: "@deepseek-ai/dsh-skill-filesystem",
      config: {
        // A DISTINCT provider name is what makes this row do anything at all
        // (measured 2026-11-30): the plugin registers one provider per
        // `providerName` on ctx.skills, and a duplicate name is first-wins —
        // the global skill-filesystem (dsh-base, default name "filesystem")
        // always registers first, so a persona row reusing that default was
        // silently discarded and the pack's skills never reached the model.
        providerName: "persona-filesystem",
        includeDefaultRoots: false,
        customSkillDirs: [...skillDirs],
      },
    });
  }
  return rows;
}

// Write the bridge plugin file + presets.patch.yml into the profile dir.
// Returns the patch path for the bridge's --patch args.
//
// Target-home + roster composition (add-dsh-matrix-lock design D6): agent-
// runner/compose.js calls this with its own { dshHome } plus the role's
// persona definition, so the presets overlay format exists only here.
//   - dirs           { dshHome, profileName } — default the deployment
//                    singleton, which also folds in the persisted catalog
//                    preset definitions (0.2.0 D7.2)
//   - default        registry default preset id (platform: "standard")
//   - extraPresets   additional preset definitions
//                    { id, name, description, order, persona } (runner: the
//                    role's persona row)
export function writePresetsPatchSync({ dirs, default: defaultPreset = DEFAULT_AGENT_PRESET, extraPresets = [], skillDirsByPreset = null } = {}) {
  const presetsPatchPath = targetPaths(dirs).presetsPatch;
  mkdirSync(dirname(presetsPatchPath), { recursive: true });
  // The bridge source is copied into the profile dir because the loader
  // resolves a relative plugin name beside the profile's cordis.yml. Written
  // UNCONDITIONALLY, before any roster work: platform-permission-bridge.js
  // (written by writePermissionsPatch, loaded by its unconditional overlay)
  // imports this file — skipping it here leaves a dangling import that
  // crashes dsh at boot.
  const bridgeTarget = join(dirname(presetsPatchPath), PRESET_BRIDGE_FILE);
  atomicWriteTextIfChanged(bridgeTarget, readFileSync(BRIDGE_SOURCE, "utf8"));
  // The preset bridge imports the tool-scope module (add-mcp-tool-scoping
  // D2) — same unconditional-copy discipline as the bridge itself. The
  // tool-description module rides for the same reason (add-tool-description-
  // enrichment): the bridge chains its register wrapper at plugin start.
  atomicWriteTextSync(
    join(dirname(presetsPatchPath), "platform-tool-scope.js"),
    readFileSync(TOOL_SCOPE_BRIDGE_SOURCE, "utf8"),
  );
  atomicWriteTextSync(
    join(dirname(presetsPatchPath), "platform-tool-description.js"),
    readFileSync(TOOL_DESCRIPTION_BRIDGE_SOURCE, "utf8"),
  );
  // The deployment singleton folds in the catalog/custom preset definitions
  // (persisted in $DSH_HOME/.agent-presets.defs.json); an explicit dirs
  // target (the runner's private homes) uses only the caller's extras —
  // those homes have no platform catalog.
  const defs = dirs ? [...extraPresets] : [...extraPresets, ...catalogPresetDefinitions()];
  // Cell memory discipline (fix-memory-capture-p0 D6): on the deployment
  // singleton, when the cell memory mount is configured, every persona preset
  // carries the discipline text in the dsh-persona suffix — the mount row and
  // the persona text appear and disappear together (CELL_MEMORY_ENABLED=0
  // leaves the output byte-identical). Runner-private homes (dirs set) are
  // excluded: the runner appends the discipline into the persona text itself
  // at materialization, gated on the mount actually being present.
  const cellMemoryOn = !dirs && Boolean(cellMemoryConfig(process.env));
  const personaSuffix = (rows) => {
    if (cellMemoryOn) {
      const personaRow = rows.find((r) => r && typeof r === "object" && r.id === "persona");
      if (personaRow) {
        personaRow.config = { ...(personaRow.config ?? {}), suffix: `${personaRow.config?.suffix ?? ""}${MEMORY_DISCIPLINE}` };
      }
    }
    return rows;
  };
  const presetRows = [
    {
      id: "preset-standard",
      name: "@deepseek-ai/dsh-agent-preset",
      config: {
        id: "standard",
        name: "Standard",
        description: "The full local agent",
        order: 10,
        plugins: personaSuffix(appendPersonaSkillRow(standardCompositionRows(), skillDirsByPreset?.standard)),
      },
    },
    ...defs.map((d) => ({
      id: `preset-${d.id}`,
      name: "@deepseek-ai/dsh-agent-preset",
      config: {
        id: d.id,
        name: d.name,
        description: d.description,
        order: d.order ?? 50,
        plugins: personaSuffix(composePresetRows(d.persona, { skillDirs: d.skillDirs ?? skillDirsByPreset?.[d.id] })),
      },
    })),
  ];
  const patch = [
    { id: "sdk-jsonrpc-server", disabled: true },
    {
      insert: [
        { id: "agent-presets", name: "@deepseek-ai/dsh-agent-preset-registry", config: { default: defaultPreset } },
        ...presetRows,
        { id: "platform-sdk-server", name: `./${PRESET_BRIDGE_FILE}` },
      ],
    },
  ];
  atomicWriteTextIfChanged(presetsPatchPath, yaml.dump(patch));
  // Delivery contract (enforce-report-contract): the persona text is RIGHT HERE
  // (defs[].persona) at the only moment it is authoritative. Publish the verdict
  // into the process that will later settle these very turns, so settlement
  // reads a fact instead of re-parsing prose (and does not depend on the catalog,
  // which is empty in a live cell).
  const contracts = publishReportContracts(defs);
  const required = Object.values(contracts).filter((v) => v === "required").length;
  console.log(
    `[dsh-profile] wrote preset overlay (registry default: ${defaultPreset}, ${presetRows.length} preset row(s)) → ${presetsPatchPath}`
    + `; report contracts: ${required}/${Object.keys(contracts).length} posts require a report`,
  );
  return presetsPatchPath;
}

export async function writePresetsPatch(opts = {}) {
  return writePresetsPatchSync(opts);
}

// ── Catalog agent presets (vertical-pack personas) ───────────────────────────
// A catalog `agent-remote` entry in chat mode names a vertical agent (合同审查官,
// 行业分析师, …). Served as a remote chat fork it is a bare LLM: it gets one
// user message, no system prompt, no tools — no memory, no MCP servers, no
// skills, so the pack it fronts cannot actually do its job. Serving it LOCALLY
// instead keeps the whole local runtime (tools, skills, MCP servers, session
// history) and only swaps the persona: one generated agent preset per entry,
// composed from the SHIPPED `standard` composition (so it tracks the installed
// dsh version and keeps every tool row) with the persona row's text replaced.
//
// Files land in the preset roster's user root ($DSH_HOME/.agent-presets/<id>)
// so dsh-agent-presets lists them beside the shipped four (trust: user) and the
// existing preset switch path applies them — see server/agent-session.js.
// Written at boot and again whenever the merged catalog changes; the host
// restarts the child on a change so `presets/list` re-reads the roster.
const CATALOG_PRESET_ROOT = join(DSH_HOME, ".agent-presets");
// Marks a directory as generated (and therefore prunable/writable) by us: a
// hand-authored user preset that happens to share an id is left alone.
const CATALOG_PRESET_MARKER = ".platform-catalog-preset.json";
// The preset id the platform itself always composes (0.2.0: no shipped
// four — dsh ships none; the platform's standard row IS the baseline). A
// catalog entry may not shadow it, and the boot-time preset guard treats it
// as always-known.
const SHIPPED_PRESET_IDS = ["standard"];

function isSafePresetId(id) {
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id);
}

// Roster-facing preset id (add-custom-presets): dsh-agent-presets' id regex
// (/^[a-z0-9][a-z0-9-]*$/ — a path-containment boundary, not a style rule) is
// the roster alphabet, so this is the ONE place a catalog id becomes a
// directory name: every character outside it folds to a dash (dots in every
// custom preset's `user.<slug>`, and case-mixed base64url pack ids carrying
// `_` — the runner's `srv-<packId>-<agentId>` form). Discovery SILENTLY skips
// a directory whose name fails that regex, so a missed character here reads
// as "preset not found (available: standard, code, minimal, cordis)" at turn
// time — the pack-agent outage of 2026-10-09. The catalog keeps the original
// id; resolvePersona maps back. Collisions (a.b vs a-b) are resolved
// first-wins at generation time (writeCatalogAgentPresets).
/**
 * Per-auditor MCP face, keyed by roster preset id.
 *
 * Each section is a DEEP copy: a shallow copy would share one tools array
 * across sections, so a consumer touching one auditor's face would silently
 * change every other's (and the map it came from). Restored after a
 * parallel-session snapshot dropped it while keeping its caller in server.js.
 */
export function auditorFacesByPreset(members = [], face = null) {
  if (!Array.isArray(members) || !face || !Object.keys(face).length) return {};
  const out = {};
  for (const member of members) {
    if (member?.targetKind !== "auditor") continue;
    const presetId = rosterPresetId(member.targetId);
    if (!presetId) continue;
    const section = {};
    for (const [server, tools] of Object.entries(face)) section[server] = [...tools];
    out[presetId] = section;
  }
  return out;
}

/**
 * Roster id → catalog id (`user-foo` → `user.foo`).
 *
 * Exact comparison matters: a dotted directory entry does not match a dashed
 * request, so a live user preset reads as "not in the directory" — which is the
 * same outcome as "custom presets cannot delegate". Restored after a
 * parallel-session snapshot dropped it while keeping its callers.
 */
export function catalogPresetId(rosterId) {
  if (typeof rosterId !== "string") return rosterId;
  const m = /^user-([a-z0-9-]+)$/.exec(rosterId);
  return m ? `user.${m[1]}` : rosterId;
}

export function rosterPresetId(catalogId) {
  return typeof catalogId === "string" ? catalogId.toLowerCase().replace(/[^a-z0-9-]+/g, "-") : catalogId;
}

// True when a preset id is a CUSTOM preset (a user-authored "我的专家"). Custom
// presets narrow MCP tools (customPresetToolScope) and their face is now in the
// tool-filter byPreset (see packPersonaToolFaces), and their skills are in the
// boot skillDirsByPreset map — so a live select of one swaps persona+tools+skills
// correctly, no leak. `standard` is neither pack nor custom (its face is the
// full surface, no clean byPreset entry) → it keeps the named restart.
export async function isCustomPreset(id) {
  if (typeof id !== "string") return false;
  try {
    const s = await deriveScope(id);
    return s.source === "custom";
  } catch {
    return false;
  }
}

// True when a preset id is a PACK persona — i.e. one whose MCP tool face is in
// the tool-filter's `byPreset` (built from installed packs' agents). Only these
// can be live-selected without a tool-face leak: applyMcpToolRestrict narrows
// from byPreset[presetId], which covers pack personas but not custom/standard
// presets (those fall back to the whole-home map). persona-live-via-scoped-
// skills: live select is gated to this set; everything else restarts.
export async function isPackPersonaPreset(id) {
  if (typeof id !== "string") return false;
  const target = rosterPresetId(id);
  try {
    const db = await import("./db.js");
    if (!db.isDbReady()) return false;
    for (const installed of db.listInstalledPacks()) {
      for (const agent of packPersonas(installed)) {
        if (agent?.id && rosterPresetId(agent.id) === target) return true;
      }
    }
  } catch {
    /* DB unavailable → treat as not pack (safe: restart) */
  }
  return false;
}

// Per-preset MCP face, PURE (trim-mcp-injection-per-post 2.1): given the
// installed-pack snapshots, return the { mcpTools } face a preset declares.
// The caller resolves the DB (exactly like packPersonaToolFaces does at
// composition time) and hands the list in, so this stays testable and this
// module keeps no catalog knowledge of its own.
//
// Returns null when the preset declares nothing — the caller passes that
// straight to trimServersToFace, whose safety valve then keeps the full
// composition. Never fabricates an empty face: "declares nothing" and
// "declares nothing usable" must both mean "do not narrow".
/**
 * The tool face a WORKER SLOT's patch should be trimmed to.
 *
 * Two shapes answer the same question over different sources:
 *   auditor — its own derived face (fixed for the post's life); an empty/absent
 *             face returns null so the caller's safety valve keeps the
 *             pre-change composition rather than narrowing to nothing.
 *   persona — the installed packs' declaration for that preset.
 * Returning null always means "do not narrow".
 */
export function memberFaceFor({ targetKind, auditorFace = null, installedPacks = null } = {}) {
  if (targetKind === "auditor") {
    if (!auditorFace || typeof auditorFace !== "object" || Object.keys(auditorFace).length === 0) return null;
    return () => auditorFace;
  }
  if (!Array.isArray(installedPacks)) return null;
  return (preset) => faceForPresetFromPacks(installedPacks, preset);
}

// The member face for a CUSTOM preset: not an installed pack agent, so
// faceForPresetFromPacks answers null and the caller's safety valve would keep
// the full composition (live 2026-12-04: deputy declared ["fleet",
// "fd-memory"], the member patch carried 39 servers, and the declared tools
// fell outside the top union so register-shadow dropped them). Derive from the
// preset row instead: mcpTools when full-mode scope is on, else the declared
// server list mapped to empty allowlists (the trim only reads the keys).
// Returns null when the id is not a custom preset.
export async function customMemberFaceFor(presetId) {
  const s = await deriveScope(presetId);
  if (s.source !== "custom") return null;
  const face = { ...(s.mcpTools ?? {}) };
  // Every declared server must stay in the member face: the writer's trim
  // treats "absent from the face" as "drop the server", so a server whose
  // narrowing deriveScope lifted via the full-surface override must be added
  // back with an empty allowlist (the override means full surface, not
  // removal). mcpKeep is the declaration, so it always wins here.
  for (const name of s.mcpKeep ?? []) {
    if (!Object.hasOwn(face, name)) face[name] = [];
  }
  return face;
}

export function faceForPresetFromPacks(installedPacks, presetId) {
  if (!presetId || !Array.isArray(installedPacks)) return null;
  const want = rosterPresetId(presetId);
  const merged = {};
  let matched = false;
  let declaredEmpty = false;
  let declaredNonEmpty = false;
  for (const installed of installedPacks) {
    const manifest = installed?.manifest;
    if (!manifest) continue;
    // packPersonas so a persona-less pack's face is answerable by its own
    // preset id (was: `manifest.agents ?? []` ⇒ null ⇒ no trim, no byPreset).
    for (const agent of packPersonas(installed)) {
      if (!agent?.id) continue;
      if (rosterPresetId(agent.id) !== want) continue;
      matched = true;
      // 显式空 = 角色自己写了 resources.mcpServers: [] 或 resources.mcpTools: {}。
      // 「包零 MCP、角色什么都没写」不算显式空——那是漏写，不是「不买集成」。
      // 只认「字面为空」：声明了非空名单却一条都解析不出来，是配置错误，
      // 不能当作「不买集成」——那会把这个角色裁成只剩平台义务，比不裁更糟。
      const declaredServers = agent?.resources?.mcpServers;
      const declaredTools = agent?.resources?.mcpTools;
      if ((Array.isArray(declaredServers) && declaredServers.length === 0) ||
          (declaredTools && typeof declaredTools === "object" && !Array.isArray(declaredTools) && Object.keys(declaredTools).length === 0)) {
        declaredEmpty = true;
      } else if (declaredServers !== undefined || declaredTools !== undefined) {
        declaredNonEmpty = true;
      }
      const tools = effectiveMcpTools(manifest, agent);
      for (const [server, list] of Object.entries(tools)) {
        const prev = merged[server];
        merged[server] = prev ? [...new Set([...prev, ...list])] : [...list];
      }
    }
  }
  // 三值（pack-injection-surface 1.x）：
  //   没匹配到任何包 ⇒ null = 未声明 ⇒ 不裁剪（chat 车道、内置预设走这条）
  //   匹配到了但面是空 ⇒ {}  = 显式「不买集成」⇒ 裁到平台义务（fleet/fleet-architect/fd-memory）
  //   有面 ⇒ 裁到该面
  // 2026-11-27 实测：59 个已装包里 13 个声明零 MCP，推出 24 个 persona；旧实现把
  // 这 13 个包全归到「不裁剪」，于是 48.3% 的回合跑在 ≥12 个 server 的面上。
  if (!matched) return null;
  if (Object.keys(merged).length > 0) return merged;
  if (declaredEmpty) return {};
  if (declaredNonEmpty) {
    // 声明了具体 server 却一条都没解析出来：不裁剪 + 明确警告，绝不裁成空面。
    console.warn(
      `[dsh-profile] preset ${presetId} declares an MCP face that resolved to nothing ` +
        `(no matching entry in any installed pack's mcpServers) — keeping the full composition`,
    );
    return null;
  }
  // 匹配到了、但包和角色都没声明工具：保持「未声明」，不裁剪。
  return null;
}

// The persona text for one catalog entry: the entry's own `persona` when the
// catalog author supplies one, else a composed brief from its display fields.
// Bracket the role and the honesty rules — a pack agent that invents data is
// worse than one that says the tool found nothing.
//
// Pack-sourced entries additionally carry the focus note (add-pack-agent-
// scoping, design D6): the role's tools and skills focus on its pack, so a
// request for capability outside the set gets an honest "not enabled for this
// role" answer that points at switching back — never an invented result. The
// note is static because every pack entry is focused by definition.
const PACK_FOCUS_NOTE =
  "当前角色以聚焦模式运行：可用工具与技能仅限所属功能集与部署基线，不包含平台全部能力。用户要求使用未对当前角色启用的工具或数据源时，如实说明该能力未对当前角色启用，并建议切换回标准模式（standard）以获取完整能力；绝不虚构工具调用、数据或结论。";

// The same honesty contract for a custom preset (add-custom-presets): the
// focused set is the preset's own declared resources plus the baseline, not
// the platform's full surface.
const CUSTOM_FOCUS_NOTE =
  "当前角色以聚焦模式运行：可用工具与技能仅限本自建预设声明的资源与部署基线，不包含平台全部能力。用户要求使用未对当前角色启用的工具或数据源时，如实说明该能力未对当前角色启用，并建议切换回标准模式（standard）以获取完整能力；绝不虚构工具调用、数据或结论。";

export function catalogEntryPersona(entry) {
  const explicit = typeof entry?.persona === "string" ? entry.persona.trim() : "";
  const lines = [];
  if (explicit) {
    lines.push(explicit);
  } else {
    const tags = Array.isArray(entry?.tags) && entry.tags.length ? `（${entry.tags.join("·")}）` : "";
    const what = (entry?.description || "").trim();
    lines.push(`你是「${entry?.name || entry?.id}」${tags}${what ? `——${what}` : ""}。`);
    lines.push(
      "用户带着这一领域的真实问题来找你。需要数据、文件或动作时，直接调用你手中的工具（技能、MCP 服务、检索、命令行）去获取，不要凭记忆编造数字、条款或结论；工具没覆盖到的地方，如实说明「未启用/无数据源」。",
    );
    lines.push("回答用中文（除非用户使用其他语言）：结论先行，结构清晰，给出可执行的下一步；引用数据时标注来源。");
  }
  // Memory constitution (add-agent-self-iteration): the agent's own
  // declaration composed as the persona's tail — the self-writing face
  // (memory_write_page) and the recall face (fleetContext digest) read it.
  const guidance = typeof entry?.memory === "object" && entry?.memory !== null
    ? String(entry.memory.guidance ?? "").trim()
    : "";
  if (guidance) {
    lines.push(`【记忆章程】${guidance}`);
  }
  if (entry?.packId) lines.push(PACK_FOCUS_NOTE);
  else if (entry?.customPreset) lines.push(CUSTOM_FOCUS_NOTE);
  // 0.2.2 registers only provider/model as prompt variables and interpolates
  // strictly: a {{cwd}} reference fails every mount at prompt assembly (the
  // session runs to idle without ever calling the model). The working
  // directory reaches the model through the runtime context instead.
  lines.push("You are powered by the {{model}} model.");
  return lines.join("\n");
}

// ── Catalog/custom preset definitions (0.2.0 declarative model, D7.2) ───────
// Upstream's preset registry no longer discovers directories, so generated
// presets live as rows in the preset overlay (writePresetsPatchSync). The
// definition set persists in $DSH_HOME/.agent-presets.defs.json so a restart
// (new process, cold module state) still knows the roster BEFORE the catalog
// refresh runs — the persisted-preset validation at server boot depends on
// it (0.1.1 got this for free from the on-disk .agent-presets dirs).
const CATALOG_PRESET_DEFS_PATH = join(DSH_HOME, ".agent-presets.defs.json");
let catalogPresetDefs = null;
// Read-only view for callers that need the current definition set (tests
// merge seeds into it; writeCatalogAgentPresets itself replaces the set).
export function catalogPresetDefinitions() {
  if (catalogPresetDefs === null) {
    try {
      const loaded = JSON.parse(readFileSync(CATALOG_PRESET_DEFS_PATH, "utf8"));
      catalogPresetDefs = Array.isArray(loaded) ? loaded : [];
    } catch {
      catalogPresetDefs = [];
    }
  }
  return catalogPresetDefs;
}

// Preset ids the deployment can boot with: the platform's standard row plus
// every generated catalog/custom preset. Used to
// validate the persisted preset choice BEFORE the child spawns — an unknown id
// there would fail every new session's mount.
export function knownPresetIds() {
  return new Set(["standard", ...catalogPresetDefinitions().map((d) => d.id)]);
}

// Does this catalog entry id have a generated local-preset composition? True ⇒
// the id is served by the LOCAL agent (tools + history + persona) rather than
// forked to its remote endpoint.
export function hasCatalogAgentPreset(id) {
  if (!isSafePresetId(id)) return false;
  return catalogPresetDefinitions().some((d) => d.entryId === id || d.id === rosterPresetId(id));
}

// Ensure ONE definition exists in the persisted set without disturbing the
// others (first-agent-default). The boot seeds the built-in steward before the
// catalog is initialized, so `writeCatalogAgentPresets` — which REPLACES the set
// with whatever the caller derived — would prune every cloud-sourced preset for
// the rest of that boot. This appends instead, and is a no-op when the id is
// already there. Returns `{ changed, def }`.
export function ensurePresetDefinition(entry) {
  if (!entry?.id || !isSafePresetId(entry.id) || SHIPPED_PRESET_IDS.includes(entry.id)) {
    return { changed: false, def: null };
  }
  const id = rosterPresetId(entry.id);
  const current = catalogPresetDefinitions();
  const existing = current.find((d) => d && d.id === id);
  if (existing) return { changed: false, def: existing };
  const name = entry.name || entry.id;
  // Same shape `writeCatalogAgentPresets` derives for the same entry, so the
  // catalog's later sync sees no difference and does not rewrite (a rewrite
  // would be harmless, but a stable file is easier to reason about).
  const def = {
    id,
    entryId: entry.id,
    name,
    description: (entry.description || `Catalog agent ${name}`).trim(),
    order: 50 + current.length,
    persona: catalogEntryPersona(entry),
  };
  catalogPresetDefs = [...current, def];
  atomicWriteTextIfChanged(CATALOG_PRESET_DEFS_PATH, `${JSON.stringify(catalogPresetDefs, null, 2)}\n`);
  writePresetsPatchSync();
  console.log(`[dsh-profile] preset definition added: ${id}`);
  return { changed: true, def };
}

// Generate/refresh/prune the preset definitions for chat-mode catalog agents
// (custom presets ride the same flow — they are catalog entries with
// customPreset set). Returns { changed, ids }: `changed` drives the host's
// roster refresh (a child restart is what makes `presets/list` see a new
// preset — the overlay is a --patch layer, deliberately NOT hot-watched).
// Idempotent — the defs file and overlay are only rewritten when the
// definition set differs, so a catalog poll costs nothing.
export function writeCatalogAgentPresets(entries = []) {
  const wanted = new Map();
  for (const entry of entries) {
    if (entry?.type !== "agent-remote" || entry.mode !== "chat" || !entry.id) continue;
    // `local: false` is the operator saying "this entry IS a remote service" —
    // it keeps the OpenAI-compatible fork and gets no persona preset.
    if (entry.local === false) continue;
    if (!isSafePresetId(entry.id) || SHIPPED_PRESET_IDS.includes(entry.id)) {
      console.warn(`[dsh-profile] catalog agent '${entry.id}' cannot become a preset (unsafe or reserved id); it stays a remote chat`);
      continue;
    }
    const dirId = rosterPresetId(entry.id);
    if (wanted.has(dirId)) {
      console.warn(`[dsh-profile] catalog agents '${wanted.get(dirId).id}' and '${entry.id}' map to the same preset id '${dirId}'; the latter stays a remote chat`);
      continue;
    }
    wanted.set(dirId, entry);
  }
  const defs = [];
  wanted.forEach((entry, dirId) => {
    const name = entry.name || entry.id;
    defs.push({
      id: dirId,
      entryId: entry.id,
      name,
      description: (entry.description || `Catalog agent ${name}`).trim(),
      order: 50 + defs.length,
      persona: catalogEntryPersona(entry),
    });
  });
  const changed = JSON.stringify(defs) !== JSON.stringify(catalogPresetDefinitions());
  if (changed) {
    catalogPresetDefs = defs;
    atomicWriteTextIfChanged(CATALOG_PRESET_DEFS_PATH, `${JSON.stringify(defs, null, 2)}\n`);
    // Stale 0.1.1 materialization dirs are inert under 0.2.0 (nothing
    // discovers directories anymore); prune the ones we generated so
    // $DSH_HOME stays honest.
    try {
      for (const dirent of readdirSync(CATALOG_PRESET_ROOT, { withFileTypes: true })) {
        if (dirent.isDirectory() && existsSync(join(CATALOG_PRESET_ROOT, dirent.name, CATALOG_PRESET_MARKER))) {
          rmSync(join(CATALOG_PRESET_ROOT, dirent.name), { recursive: true, force: true });
        }
      }
    } catch { /* no legacy root */ }
    writePresetsPatchSync();
    console.log(`[dsh-profile] catalog agent presets: ${defs.map((d) => d.id).join(", ") || "(none)"}`);
  }
  return { changed, ids: defs.map((d) => d.id) };
}

// ── Permission preset bridge patch (add-permission-mode-selector) ─────────────
// The permission-mode selector rides the preset bridge: the composed
// dsh-permission-presets table (read-only / workspace-write / danger-full-access,
// default from DSH_PERMISSION_MODE) is exposed through a subclassed server.
// A cordis patch cannot rewrite an inserted row's plugin name (same constraint
// that made presets.patch.yml disable+insert), so this overlay disables the
// `platform-sdk-server` row and inserts `platform-permission-server` pointing
// at ./platform-permission-bridge.js — a subclass that adds permissions/list
// and permissions/set while inheriting the preset behavior. Ordering matters:
// the host passes presets.patch.yml BEFORE this file in --patch args.
const PERMISSIONS_PATCH_PATH = join(DSH_HOME, "profiles", PROFILE_NAME, "permissions.patch.yml");
const PERMISSION_BRIDGE_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "dsh-profile-template",
  "platform-permission-bridge.js",
);
const PERMISSION_BRIDGE_FILE = "platform-permission-bridge.js";

// Write the permission bridge file + permissions.patch.yml into the profile
// dir. Returns the patch path for the --patch args. The overlay is written
// unconditionally (the permission-presets plugin composes from the dsh-base
// bundle in every real deployment; an absent service degrades to an empty
// roster inside the bridge — the picker stays hidden, chat unaffected).
export async function writePermissionsPatch() {
  mkdirSync(dirname(PERMISSIONS_PATCH_PATH), { recursive: true });
  const bridgeTarget = join(dirname(PERMISSIONS_PATCH_PATH), PERMISSION_BRIDGE_FILE);
  atomicWriteTextIfChanged(bridgeTarget, readFileSync(PERMISSION_BRIDGE_SOURCE, "utf8"));
  const patch = [
    { id: "platform-sdk-server", disabled: true },
    {
      insert: [{ id: "platform-permission-server", name: `./${PERMISSION_BRIDGE_FILE}` }],
    },
  ];
  atomicWriteTextSync(PERMISSIONS_PATCH_PATH, yaml.dump(patch));
  console.log(`[dsh-profile] wrote permission bridge patch → ${PERMISSIONS_PATCH_PATH}`);
  return PERMISSIONS_PATCH_PATH;
}

// ── Tool-search bridge patch (add-tool-discovery-layer) ─────────────────────
// The read-only `tool_search` tool (search the effective roster, return exact
// callable names) rides its own overlay: platform-tool-search-bridge.js is
// copied into the profile dir and inserted under a fresh `tool-search-bridge`
// row. It injects only `tools` (the dsh tool registry) and reads the calling
// agent's schema projection per call, so no other row changes. Purely
// additive: if the overlay is absent the roster is unchanged and chat works
// exactly as before.
const TOOL_SEARCH_PATCH_PATH = join(DSH_HOME, "profiles", PROFILE_NAME, "tool-search.patch.yml");
const TOOL_SEARCH_BRIDGE_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "dsh-profile-template",
  "platform-tool-search-bridge.js",
);
const TOOL_SEARCH_MATCHER_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "server",
  "tool-discovery.js",
);

// Write the tool-search bridge + its matcher module + tool-search.patch.yml
// into the profile dir. Returns the patch path for the --patch args.
export function writeToolSearchPatch() {
  mkdirSync(dirname(TOOL_SEARCH_PATCH_PATH), { recursive: true });
  const profileDir = dirname(TOOL_SEARCH_PATCH_PATH);
  atomicWriteTextSync(
    join(profileDir, "platform-tool-search-bridge.js"),
    readFileSync(TOOL_SEARCH_BRIDGE_SOURCE, "utf8"),
  );
  // The bridge imports `./tool-discovery.js` (no dsh imports, plain JS) —
  // place it beside the bridge so the relative import resolves.
  atomicWriteTextSync(join(profileDir, "tool-discovery.js"), readFileSync(TOOL_SEARCH_MATCHER_SOURCE, "utf8"));
  const patch = [
    { insert: [{ id: "tool-search-bridge", name: "./platform-tool-search-bridge.js" }] },
  ];
  atomicWriteTextSync(TOOL_SEARCH_PATCH_PATH, yaml.dump(patch));
  console.log(`[dsh-profile] wrote tool-search bridge patch → ${TOOL_SEARCH_PATCH_PATH}`);
  return TOOL_SEARCH_PATCH_PATH;
}

// ── Chart-bind bridge patch (add-chart-data-binding) ────────────────────────
// The read-only `chart_bind` tool (declare the MCP call that fed a chart) rides
// its own overlay, exactly like tool_search: the plugin is copied into the
// profile dir, plus the matcher it reuses for roster suggestions AND the
// deployment's replay allowlist — the child must be able to refuse a
// declaration for a tool this cell may never replay, and the file is the same
// data the server reads. Purely additive: without the overlay the roster is
// unchanged and chat works as before.
const CHART_BIND_PATCH_PATH = join(DSH_HOME, "profiles", PROFILE_NAME, "chart-bind.patch.yml");
const CHART_BIND_BRIDGE_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "dsh-profile-template",
  "platform-chart-bind-bridge.js",
);
const CHART_ALLOWLIST_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "chart-replay-allowlist.json");

export function writeChartBindPatch() {
  mkdirSync(dirname(CHART_BIND_PATCH_PATH), { recursive: true });
  const profileDir = dirname(CHART_BIND_PATCH_PATH);
  atomicWriteTextSync(
    join(profileDir, "platform-chart-bind-bridge.js"),
    readFileSync(CHART_BIND_BRIDGE_SOURCE, "utf8"),
  );
  // Same matcher module the tool-search bridge uses (idempotent rewrite).
  atomicWriteTextSync(join(profileDir, "tool-discovery.js"), readFileSync(TOOL_SEARCH_MATCHER_SOURCE, "utf8"));
  try {
    atomicWriteTextSync(join(profileDir, "chart-replay-allowlist.json"), readFileSync(CHART_ALLOWLIST_SOURCE, "utf8"));
  } catch (err) {
    // No allowlist file ships → the plugin's own default applies (deny
    // everything but the probed cache-read tool), same as the server's.
    console.warn(`[dsh-profile] no allowlist file to copy (${err.message}); the plugin falls back to its default`);
  }
  const patch = [{ insert: [{ id: "chart-bind-bridge", name: "./platform-chart-bind-bridge.js" }] }];
  atomicWriteTextSync(CHART_BIND_PATCH_PATH, yaml.dump(patch));
  console.log(`[dsh-profile] wrote chart-bind bridge patch → ${CHART_BIND_PATCH_PATH}`);
  return CHART_BIND_PATCH_PATH;
}

// ── Save-library bridge patch (add-save-to-library-tool) ────────────────────
// The `save_to_library` tool (ingest workspace files into the resource library
// during the turn) rides its own overlay, exactly like chart_bind: the plugin
// is copied into the profile dir and one fresh row is inserted. No allowlist
// and no subclassing — the tool is a thin client over the save-declared
// loopback route; all gates live server-side. Purely additive: without the
// overlay the roster is unchanged and chat works as before.
const SAVE_LIBRARY_PATCH_PATH = join(DSH_HOME, "profiles", PROFILE_NAME, "save-library.patch.yml");
const SAVE_LIBRARY_BRIDGE_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "dsh-profile-template",
  "platform-save-library-bridge.js",
);

export function writeSaveLibraryPatch() {
  mkdirSync(dirname(SAVE_LIBRARY_PATCH_PATH), { recursive: true });
  atomicWriteTextSync(
    join(dirname(SAVE_LIBRARY_PATCH_PATH), "platform-save-library-bridge.js"),
    readFileSync(SAVE_LIBRARY_BRIDGE_SOURCE, "utf8"),
  );
  const patch = [{ insert: [{ id: "save-library-bridge", name: "./platform-save-library-bridge.js" }] }];
  atomicWriteTextSync(SAVE_LIBRARY_PATCH_PATH, yaml.dump(patch));
  console.log(`[dsh-profile] wrote save-library bridge patch → ${SAVE_LIBRARY_PATCH_PATH}`);
  return SAVE_LIBRARY_PATCH_PATH;
}

// ── Cost attribution patch (task-flow cost lineage) ─────────────────────────
// Puts the session identity on every model request so the billing plane's usage
// row can be tied back to the turn that spent it. Purely additive: without the
// overlay nothing sets the header and cost stays unattributable, never wrong.
const COST_ATTRIBUTION_PATCH_PATH = join(DSH_HOME, "profiles", PROFILE_NAME, "cost-attribution.patch.yml");
const COST_ATTRIBUTION_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "dsh-profile-template",
  "platform-cost-attribution.js",
);

export function writeCostAttributionPatch() {
  mkdirSync(dirname(COST_ATTRIBUTION_PATCH_PATH), { recursive: true });
  atomicWriteTextSync(
    join(dirname(COST_ATTRIBUTION_PATCH_PATH), "platform-cost-attribution.js"),
    readFileSync(COST_ATTRIBUTION_SOURCE, "utf8"),
  );
  const patch = [{ insert: [{ id: "cost-attribution", name: "./platform-cost-attribution.js" }] }];
  atomicWriteTextSync(COST_ATTRIBUTION_PATCH_PATH, yaml.dump(patch));
  console.log(`[dsh-profile] wrote cost attribution patch → ${COST_ATTRIBUTION_PATCH_PATH}`);
  return COST_ATTRIBUTION_PATCH_PATH;
}

// ── User-questions bridge patch (add-user-questions) ────────────────────────
// The ask_user_question tool (standard preset) needs a host-side
// ctx.userQuestions provider — the seam's single slot is empty in the platform
// composition, so every call died NO_PROVIDER. This overlay swaps the server
// row one level further: disables `platform-permission-server` and inserts
// `platform-user-questions-server`, a subclass that registers the provider,
// forwards asks as `userQuestion/ask` notifications (the existing child→host
// lane, never entering the session log) and resolves them through a
// `userQuestions/answer` request (the existing host→child lane). Layer order:
// AFTER permissions.patch.yml — it swaps the row that overlay inserted.
// Unconditional like its predecessors: without it the tool errors at call
// time; with it, surfaces that never answer fall back to the child's
// 15-minute ask window.
const USER_QUESTIONS_PATCH_PATH = join(DSH_HOME, "profiles", PROFILE_NAME, "user-questions.patch.yml");
const USER_QUESTIONS_BRIDGE_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "dsh-profile-template",
  "platform-user-questions-bridge.js",
);
const USER_QUESTIONS_BRIDGE_FILE = "platform-user-questions-bridge.js";

// Write the user-questions bridge file + user-questions.patch.yml into the
// profile dir. The bridge imports the permission bridge (its subclass parent),
// so that file is (re)written beside it — same idempotent-copy shape the
// tool-search/chart-bind pair uses for tool-discovery.js. Returns the patch
// path for the --patch args.
export function writeUserQuestionsPatch() {
  mkdirSync(dirname(USER_QUESTIONS_PATCH_PATH), { recursive: true });
  const profileDir = dirname(USER_QUESTIONS_PATCH_PATH);
  atomicWriteTextSync(
    join(profileDir, PERMISSION_BRIDGE_FILE),
    readFileSync(PERMISSION_BRIDGE_SOURCE, "utf8"),
  );
  atomicWriteTextSync(
    join(profileDir, USER_QUESTIONS_BRIDGE_FILE),
    readFileSync(USER_QUESTIONS_BRIDGE_SOURCE, "utf8"),
  );
  const patch = [
    { id: "platform-permission-server", disabled: true },
    {
      insert: [{ id: "platform-user-questions-server", name: `./${USER_QUESTIONS_BRIDGE_FILE}` }],
    },
  ];
  atomicWriteTextSync(USER_QUESTIONS_PATCH_PATH, yaml.dump(patch));
  console.log(`[dsh-profile] wrote user-questions bridge patch → ${USER_QUESTIONS_PATCH_PATH}`);
  return USER_QUESTIONS_PATCH_PATH;
}

// ── Plugin-supply bridge patch (add-dsh-plugin-supply) ──────────────────────
// The dsh-layer plugin supply face: platform-plugin-supply-bridge.js subclasses
// the user-questions bridge and exposes the profile's `pluginManager` service
// (composed by the dsh-base bundle) as `plugins/list` + `plugins/set_enabled`.
// Toggles are BUNDLE-layer only and ride the service's own write semantics
// (manifest bundles-list edit + reload: "applied" under HMR,
// "restart-required" otherwise — the host then restarts the child through the
// established path). Runtime package installation is deliberately not exposed:
// v1 supply is the deployment whitelist (matrix bake + template bundles), never
// a runtime installer (design D2).
//
// Swap mechanics mirror the user-questions overlay: this patch disables the
// `platform-user-questions-server` row and inserts the subclass under a fresh
// `platform-plugin-supply-server` row. Layer order: AFTER
// user-questions.patch.yml (it swaps the row that overlay inserted) and BEFORE
// save-library.patch.yml (insert-only, so order vs it is immaterial) — fixed by
// dsh-bridge.js's patchArgs.
const PLUGIN_SUPPLY_PATCH_PATH = join(DSH_HOME, "profiles", PROFILE_NAME, "plugin-supply.patch.yml");
const PLUGIN_SUPPLY_BRIDGE_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "dsh-profile-template",
  "platform-plugin-supply-bridge.js",
);
const PLUGIN_SUPPLY_BRIDGE_FILE = "platform-plugin-supply-bridge.js";

// Write the plugin-supply bridge file + plugin-supply.patch.yml into the
// profile dir. The bridge imports the user-questions bridge (its subclass
// parent), so that file (and its own permission parent) is re-written beside it
// — same idempotent-copy shape the user-questions overlay uses. Returns the
// patch path for the --patch args. Unconditional like its predecessors: an
// absent pluginManager service degrades to an empty roster inside the bridge
// (Plugins section renders "no bundles supplied", chat unaffected).
export function writePluginSupplyPatch() {
  mkdirSync(dirname(PLUGIN_SUPPLY_PATCH_PATH), { recursive: true });
  const profileDir = dirname(PLUGIN_SUPPLY_PATCH_PATH);
  atomicWriteTextSync(
    join(profileDir, USER_QUESTIONS_BRIDGE_FILE),
    readFileSync(USER_QUESTIONS_BRIDGE_SOURCE, "utf8"),
  );
  atomicWriteTextSync(
    join(profileDir, PERMISSION_BRIDGE_FILE),
    readFileSync(PERMISSION_BRIDGE_SOURCE, "utf8"),
  );
  atomicWriteTextSync(
    join(profileDir, PLUGIN_SUPPLY_BRIDGE_FILE),
    readFileSync(PLUGIN_SUPPLY_BRIDGE_SOURCE, "utf8"),
  );
  const patch = [
    { id: "platform-user-questions-server", disabled: true },
    {
      insert: [{ id: "platform-plugin-supply-server", name: `./${PLUGIN_SUPPLY_BRIDGE_FILE}` }],
    },
  ];
  atomicWriteTextSync(PLUGIN_SUPPLY_PATCH_PATH, yaml.dump(patch));
  console.log(`[dsh-profile] wrote plugin supply bridge patch → ${PLUGIN_SUPPLY_PATCH_PATH}`);
  return PLUGIN_SUPPLY_PATCH_PATH;
}

// ── Notify bridge patch (add-agent-notifications D1/D3) ─────────────────────
// The `bot_notify` tool a deployed child calls rides its own overlay, exactly
// like the chart-bind face: platform-notify-bridge.js (plus the pure
// bot-notify.js module it imports) is copied into the profile dir, and a
// fresh-insert row disables the row it subclasses — a cordis patch cannot
// rewrite an inserted row's plugin name, so the chain always grows by
// disable + insert. Composed into agent-runner children only (compose.js
// calls this writer with the child's PRIVATE home); the platform's own web
// children never see the row.
//
// Swap chain in a runner child: presets.patch.yml inserts `platform-sdk-server`
// (the preset bridge) → notify.patch.yml disables it and inserts
// `platform-notify-server`, a subclass. Layer order matters and is fixed by
// compose.js's patchPaths (notify AFTER presets).
const NOTIFY_BRIDGE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template", "platform-notify-bridge.js");
const NOTIFY_MODULE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template", "bot-notify.js");
const PRESET_BRIDGE_SOURCE_FILE = "platform-preset-bridge.js"; // re-copied: the notify bridge imports it (its subclass parent)
export const NOTIFY_BRIDGE_FILE = "platform-notify-bridge.js";
export const NOTIFY_MODULE_FILE = "bot-notify.js";
export const NOTIFY_PATCH_FILE = "notify.patch.yml";

// Write the notify bridge files + notify.patch.yml into the profile dir.
// `dirs` is the same { dshHome, profileName } target every runner-facing
// writer takes (the platform's no-args form would aim at the deployment
// singleton, where this row must NOT land). Returns the patch path for the
// child's --patch args.
export function writeNotifyPatch({ dirs } = {}) {
  const profileDir = dirname(targetPaths(dirs).presetsPatch);
  mkdirSync(profileDir, { recursive: true });
  // The subclass parent, re-written idempotently (the user-questions overlay's
  // own discipline): the notify bridge's relative import must resolve even if
  // a caller ever writes this overlay ahead of the presets one. The parent's
  // own dependency (platform-tool-scope.js) rides along for the same reason.
  atomicWriteTextSync(join(profileDir, PRESET_BRIDGE_SOURCE_FILE), readFileSync(BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, "platform-tool-scope.js"), readFileSync(TOOL_SCOPE_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, "platform-tool-description.js"), readFileSync(TOOL_DESCRIPTION_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, NOTIFY_BRIDGE_FILE), readFileSync(NOTIFY_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, NOTIFY_MODULE_FILE), readFileSync(NOTIFY_MODULE_SOURCE, "utf8"));
  const patchPath = join(profileDir, NOTIFY_PATCH_FILE);
  const patch = [
    { id: "platform-sdk-server", disabled: true },
    { insert: [{ id: "platform-notify-server", name: `./${NOTIFY_BRIDGE_FILE}` }] },
  ];
  atomicWriteTextSync(patchPath, yaml.dump(patch));
  console.log(`[dsh-profile] wrote notify bridge patch → ${patchPath}`);
  return patchPath;
}

// ── Serving questions bridge patch (add-serving-ask-bridge D1) ──────────────
// The serving child's ask answerer: platform-serving-questions-bridge.js
// (a NotifySdkServer subclass carrying the cell bridge's ask body) is copied
// into the profile dir and a fresh-insert row disables the notify row it
// subclasses — the chain grows by disable + insert, one overlay per face:
//   presets.patch.yml inserts `platform-sdk-server`
//   → notify.patch.yml disables it, inserts `platform-notify-server`
//   → serving-questions.patch.yml disables THAT, inserts
//     `platform-serving-questions-server`.
// Composed into agent-runner children only (compose.js calls this writer with
// the child's PRIVATE home, AFTER writeNotifyPatch — layer order is fixed by
// compose.js's patchPaths); the platform's own web children keep their
// permission-bridge chain untouched.
const SERVING_QUESTIONS_BRIDGE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template", "platform-serving-questions-bridge.js");
export const SERVING_QUESTIONS_BRIDGE_FILE = "platform-serving-questions-bridge.js";
export const SERVING_QUESTIONS_PATCH_FILE = "serving-questions.patch.yml";

// Write the serving questions bridge file + serving-questions.patch.yml into
// the profile dir. Same { dshHome, profileName } contract as writeNotifyPatch;
// returns the patch path for the child's --patch args. (Distinct from the
// cell-side writeUserQuestionsPatch above, which swaps the PERMISSION row.)
export function writeServingQuestionsPatch({ dirs } = {}) {
  const profileDir = dirname(targetPaths(dirs).presetsPatch);
  mkdirSync(profileDir, { recursive: true });
  // The subclass parent chain, re-written idempotently: the questions bridge
  // imports the notify bridge, which imports the preset bridge — every layer
  // must resolve regardless of which overlay a caller writes first.
  atomicWriteTextSync(join(profileDir, PRESET_BRIDGE_SOURCE_FILE), readFileSync(BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, "platform-tool-scope.js"), readFileSync(TOOL_SCOPE_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, "platform-tool-description.js"), readFileSync(TOOL_DESCRIPTION_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, NOTIFY_BRIDGE_FILE), readFileSync(NOTIFY_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, NOTIFY_MODULE_FILE), readFileSync(NOTIFY_MODULE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, SERVING_QUESTIONS_BRIDGE_FILE), readFileSync(SERVING_QUESTIONS_BRIDGE_SOURCE, "utf8"));
  const patchPath = join(profileDir, SERVING_QUESTIONS_PATCH_FILE);
  const patch = [
    { id: "platform-notify-server", disabled: true },
    { insert: [{ id: "platform-serving-questions-server", name: `./${SERVING_QUESTIONS_BRIDGE_FILE}` }] },
  ];
  atomicWriteTextSync(patchPath, yaml.dump(patch));
  console.log(`[dsh-profile] wrote serving questions bridge patch → ${patchPath}`);
  return patchPath;
}

// ── Matters bridge patch (add-matter-threads D2) ─────────────────────────────
// The facade reception's matter face: platform-matters-bridge.js (a
// ServingQuestionsSdkServer subclass carrying the matter trio from
// matter-tools.js) is copied into the profile dir and a fresh-insert row
// disables the questions row it subclasses — the chain grows by disable +
// insert, one overlay per face:
//   presets.patch.yml inserts `platform-sdk-server`
//   → notify.patch.yml disables it, inserts `platform-notify-server`
//   → serving-questions.patch.yml disables THAT, inserts
//     `platform-serving-questions-server`
//   → matters.patch.yml disables THAT, inserts `platform-matters-server`.
// Composed into agent-runner FACADE children only (compose.js gates this
// writer on the descriptor's `facade` block, AFTER writeServingQuestionsPatch
// — layer order is fixed by compose.js's patchPaths); non-facade children
// keep the questions row and structurally never see the matter tools.
const MATTERS_BRIDGE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template", "platform-matters-bridge.js");
const MATTERS_MODULE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template", "matter-tools.js");
export const MATTERS_BRIDGE_FILE = "platform-matters-bridge.js";
export const MATTERS_MODULE_FILE = "matter-tools.js";
export const MATTERS_PATCH_FILE = "matters.patch.yml";

// Write the matters bridge files + matters.patch.yml into the profile dir.
// Same { dshHome, profileName } contract as writeNotifyPatch; returns the
// patch path for the child's --patch args.
export function writeMattersPatch({ dirs } = {}) {
  const profileDir = dirname(targetPaths(dirs).presetsPatch);
  mkdirSync(profileDir, { recursive: true });
  // The full subclass parent chain, re-written idempotently (every layer
  // must resolve regardless of which overlay a caller writes first).
  atomicWriteTextSync(join(profileDir, PRESET_BRIDGE_SOURCE_FILE), readFileSync(BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, "platform-tool-scope.js"), readFileSync(TOOL_SCOPE_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, "platform-tool-description.js"), readFileSync(TOOL_DESCRIPTION_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, NOTIFY_BRIDGE_FILE), readFileSync(NOTIFY_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, NOTIFY_MODULE_FILE), readFileSync(NOTIFY_MODULE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, SERVING_QUESTIONS_BRIDGE_FILE), readFileSync(SERVING_QUESTIONS_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, MATTERS_BRIDGE_FILE), readFileSync(MATTERS_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, MATTERS_MODULE_FILE), readFileSync(MATTERS_MODULE_SOURCE, "utf8"));
  const patchPath = join(profileDir, MATTERS_PATCH_FILE);
  const patch = [
    { id: "platform-serving-questions-server", disabled: true },
    { insert: [{ id: "platform-matters-server", name: `./${MATTERS_BRIDGE_FILE}` }] },
  ];
  atomicWriteTextSync(patchPath, yaml.dump(patch));
  console.log(`[dsh-profile] wrote matters bridge patch → ${patchPath}`);
  return patchPath;
}

// ── Connector face (add-served-agent-connector-access D2) ────────────────────
// Composed into agent-runner FACADE children only, AFTER writeMattersPatch — the
// patch disables the matters row and inserts the connector row, which subclasses
// it. One row has to carry the whole facade face: a child has a single JSON-RPC
// transport, so two servers cannot both own it.
//
// The row is inserted for every facade child, even one with no connector
// bindings: the tools then answer "this deployment has no connector bindings",
// which is a better answer than a model wondering why its tool vanished. The
// descriptor's connector rows are also no longer injected as static MCP rows
// for facade children (see connectorBindingEntries' `facade` gate), so this row
// is the only connector surface they have.
const CONNECTOR_BRIDGE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template", "platform-connector-bridge.js");
const CONNECTOR_MODULE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "dsh-profile-template", "connector-tools.js");
export const CONNECTOR_BRIDGE_FILE = "platform-connector-bridge.js";
export const CONNECTOR_MODULE_FILE = "connector-tools.js";
export const CONNECTOR_PATCH_FILE = "connector.patch.yml";

// Write the connector bridge files + connector.patch.yml. Same contract as
// writeMattersPatch; returns the patch path for the child's --patch args.
export function writeConnectorPatch({ dirs } = {}) {
  const profileDir = dirname(targetPaths(dirs).presetsPatch);
  mkdirSync(profileDir, { recursive: true });
  // Same idempotent parent chain as writeMattersPatch — the connector bridge
  // subclasses the matters bridge, so every layer below must resolve here too,
  // regardless of write order.
  atomicWriteTextSync(join(profileDir, PRESET_BRIDGE_SOURCE_FILE), readFileSync(BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, "platform-tool-scope.js"), readFileSync(TOOL_SCOPE_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, "platform-tool-description.js"), readFileSync(TOOL_DESCRIPTION_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, NOTIFY_BRIDGE_FILE), readFileSync(NOTIFY_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, NOTIFY_MODULE_FILE), readFileSync(NOTIFY_MODULE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, SERVING_QUESTIONS_BRIDGE_FILE), readFileSync(SERVING_QUESTIONS_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, MATTERS_BRIDGE_FILE), readFileSync(MATTERS_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, MATTERS_MODULE_FILE), readFileSync(MATTERS_MODULE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, CONNECTOR_BRIDGE_FILE), readFileSync(CONNECTOR_BRIDGE_SOURCE, "utf8"));
  atomicWriteTextSync(join(profileDir, CONNECTOR_MODULE_FILE), readFileSync(CONNECTOR_MODULE_SOURCE, "utf8"));
  const patchPath = join(profileDir, CONNECTOR_PATCH_FILE);
  const patch = [
    { id: "platform-matters-server", disabled: true },
    { insert: [{ id: "platform-connector-server", name: `./${CONNECTOR_BRIDGE_FILE}` }] },
  ];
  atomicWriteTextSync(patchPath, yaml.dump(patch));
  console.log(`[dsh-profile] wrote connector bridge patch → ${patchPath}`);
  return patchPath;
}

// ── Tool-face patch (add-serving-tool-face D1/D2) ────────────────────────────
// A serving contract's DECLARED built-in tool reduction, materialized as row
// disables over the dsh-base composition. The chat face strips the
// filesystem/command/web/subagent TOOL rows (the leak/escape vectors the
// 2026-10-25 reception incident rode) and keeps `tool-skill` (the corpus
// entry), `tool-ask-user`, and everything the platform bridges inject via
// ctx.inject (notify/questions/matters — those never ride composition rows).
// Infrastructure service rows (sandbox/subprocess/ptc-runtime/…) stay: an
// unconsumed service is inert, while dropping one risks dependency breakage.
// Subagent TOOL rows — the ONE name list both the chat face and the tier
// subagents axis derive from (runtime-profile-tier 4.1). No second copy of these
// names lives in the materialization path.
const SUBAGENT_TOOL_ROWS = Object.freeze([
  "tool-subagent", "tool-subagent-list-agents", "tool-subagent-control",
]);
// The service face exposes exactly ONE dispatch tool (spawn, design D5): two
// dispatch tools make the model guess whether history matters, and fork cannot
// pick a cheaper model. Forced off every materialized face, open lane included.
const SERVICE_FACE_FORCED_DROPS = Object.freeze(["tool-subagent-fork"]);
const CHAT_NON_SUBAGENT_DROPS = Object.freeze([
  "tool-bash", "tool-pwsh", "tool-jobs",
  "tool-fs", "tool-fs-search",
  "tool-web", "web", "web-search-deepseek", "web-fetch-http",
  "tool-workflow", "tool-ralph",
]);
const TOOL_FACE_DROPS = {
  chat: [...CHAT_NON_SUBAGENT_DROPS, ...SUBAGENT_TOOL_ROWS],
};
export const TOOL_FACE_PATCH_FILE = "tool-face.patch.yml";

/** The single subagent tool-row name list (exported for the non-escape gate). */
export function subagentToolRows() {
  return [...SUBAGENT_TOOL_ROWS];
}

/**
 * Derive a face's disable rows. The subagent lane closes when EITHER the face
 * strips subagents OR the tier narrows the pool to 0; a tier opening the lane
 * (max > 0) on a non-chat face keeps the rows visible.
 */
export function toolFaceDropRows(face, { subagentMax } = {}) {
  const base = [...(TOOL_FACE_DROPS[face] ?? [])];
  if (subagentMax === 0) {
    for (const row of SUBAGENT_TOOL_ROWS) if (!base.includes(row)) base.push(row);
  }
  // Fork is dropped even when the lane is open (D5): one dispatch tool per face.
  for (const row of SERVICE_FACE_FORCED_DROPS) if (!base.includes(row)) base.push(row);
  return base;
}

// Write tool-face.patch.yml (pure disable list) into the profile dir. Same
// { dshHome, profileName } contract as the bridge patch writers. An unknown
// face throws — the publish gate validates the enum, and the runner refuses
// a half-known tier rather than silently composing the full face.
// ── Runtime profile materialization (runtime-profile-tier) ────────────────────
// The tier table (lib/runtime-profiles.json) is the single source; these helpers
// turn a resolved tier into the row patches a dsh home materializes. The
// `standard` tier writes NO patch file: the pre-change runtime stays
// byte-identical (no extra file, no extra row, no extra config).

export const RUNTIME_PROFILE_PATCH_FILE = "runtime-profile.patch.yml";

/** Normalize a declared tier id into its four axes; unknown → null. */
export function resolveRuntimeProfile(tierId) {
  const tier = getTier(tierId);
  if (!tier) return null;
  return {
    id: tier.id,
    composition: tier.composition,
    toolFace: tier.toolFace,
    mcpStartup: tier.mcpStartup,
    subagents: resolveSubagents(tier),
    disabledRows: Array.isArray(tier.compositionDisabledRows) ? [...tier.compositionDisabledRows] : [],
  };
}

// Row ids present in the upstream composition: the platform standard rows plus
// the dsh-base bundle patch. The base file uses `!!js` tags js-yaml cannot load,
// so the id set is a plain regex scan — existence check only, no config parse.
function baseBundleRowIds() {
  try {
    const basePatch = fileURLToPath(new URL("node_modules/@deepseek-ai/dsh-base/cordis.patch.yml", import.meta.url));
    const text = readFileSync(basePatch, "utf8");
    const ids = new Set();
    for (const m of text.matchAll(/^\s*-?\s*id:\s*([a-z0-9][a-z0-9-]*)\s*$/gm)) ids.add(m[1]);
    return [...ids];
  } catch {
    return [];
  }
}

/** Upstream composition row ids a minimal tier may disable. */
export function upstreamCompositionRowIds() {
  return [...new Set([...standardCompositionRows().map((r) => r.id), ...baseBundleRowIds()])];
}

/**
 * Split a minimal tier's disable list against the upstream row set. Unknown
 * rows are named and dropped: a nonexistent row is never written as a disable.
 */
export function splitUnknownDisabledRows(disabledRows, upstreamRowIds) {
  const known = new Set(upstreamRowIds);
  return {
    keep: disabledRows.filter((id) => known.has(id)),
    missing: disabledRows.filter((id) => !known.has(id)),
  };
}

/**
 * Compose the runtime-profile patch rows for one tier. `standard` → null (no
 * file). A minimal tier disables its known rows; a narrowed subagent pool writes
 * the host row's `maxActiveSubagents` config. The subagent tool rows themselves
 * follow the tool-face axis (see writeToolFacePatch), not a second hardcoded
 * row-name list here.
 */
export function composeRuntimeProfilePatch(tier, { upstreamRowIds = upstreamCompositionRowIds(), warn = console.warn } = {}) {
  const resolved = resolveRuntimeProfile(tier);
  if (!resolved || resolved.id === "standard") return null;
  const byId = new Map();
  if (resolved.composition === "minimal") {
    const { keep, missing } = splitUnknownDisabledRows(resolved.disabledRows, upstreamRowIds);
    for (const id of missing) {
      if (warn) warn(`[dsh-profile] runtime profile '${resolved.id}': disabled row '${id}' is not in the upstream composition; skipped`);
    }
    for (const id of keep) byId.set(id, { id, disabled: true });
  }
  const stdMax = standardSubagentSlots();
  const hostConfig = subagentHostConfig(resolved.id);
  const changed = resolved.subagents.max !== stdMax || hostConfig.maxDepth != null;
  if (changed) {
    const existing = byId.get("subagent");
    if (existing) existing.config = hostConfig;
    else byId.set("subagent", { id: "subagent", config: hostConfig });
  }
  const rows = [...byId.values()];
  return rows.length ? rows : null;
}

/** Write the runtime-profile patch into the private home; null when standard. */
export function writeRuntimeProfilePatch({ dirs, tier, upstreamRowIds, warn }) {
  const rows = composeRuntimeProfilePatch(tier, { upstreamRowIds, warn });
  if (!rows) return null;
  const profileDir = dirname(targetPaths(dirs).presetsPatch);
  mkdirSync(profileDir, { recursive: true });
  const patchPath = join(profileDir, RUNTIME_PROFILE_PATCH_FILE);
  atomicWriteTextSync(patchPath, yaml.dump(rows));
  console.log(`[dsh-profile] wrote runtime-profile '${tier}' patch (${rows.length} rows) → ${patchPath}`);
  return patchPath;
}

export function writeToolFacePatch({ dirs, face, subagentMax } = {}) {
  if (face !== "full" && !TOOL_FACE_DROPS[face]) {
    throw new Error(`unknown tool face '${face}' (known: full, ${Object.keys(TOOL_FACE_DROPS).join(", ")})`);
  }
  const drop = toolFaceDropRows(face, { subagentMax });
  const profileDir = dirname(targetPaths(dirs).presetsPatch);
  mkdirSync(profileDir, { recursive: true });
  const patchPath = join(profileDir, TOOL_FACE_PATCH_FILE);
  const patch = drop.map((id) => ({ id, disabled: true }));
  atomicWriteTextSync(patchPath, yaml.dump(patch));
  console.log(`[dsh-profile] wrote tool-face '${face}' patch (${drop.length} rows disabled) → ${patchPath}`);
  return patchPath;
}

// Self-check: load .env, build the section, print it + the model list. No file
// write (read-only) — proves the generator emits valid YAML + the expected ids.
// Usage: node dsh-profile.js
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // Scoped self-check DB: set BEFORE dotenv and before anything imports
  // db.js, so the pack-scope section below never touches the developer's
  // real database even when .env points DB_PATH at it.
  const selfCheckDb = join(tmpdir(), `dsh-profile-selfcheck-${process.pid}.db`);
  process.env.DB_PATH = selfCheckDb;
  try { (await import("dotenv")).config(); } catch { /* .env optional for the self-check */ }
  const { providers, models } = await buildLlmProfile();
  console.log("--- llm-pi-ai settings section ---");
  console.log(yaml.dump({ "llm-pi-ai": { providers } }));
  console.log(`models: ${models.map((m) => m.id).join(", ") || "(none — no keys configured)"}`);
  if (Object.keys(providers).length === 0) console.log("OK (dormant — graceful-degrade path)");
  else if (models.some((m) => CIYUAN_MODELS.some((v) => v.id === m.id))) console.log("OK volces route declared");
  else console.log("FAIL: no volces models despite LLM_API_KEY set");
  // Thinking-level round-trip: an explicit effort lands as provider-level
  // `reasoning`, and a deepseek model declares its selectable levels.
  // The env route no longer has a baked default base URL (retire-volces-naming
  // D1), so this block must supply one or it would silently skip its assertions.
  const { providers: p2 } = await buildLlmProfile({
    llmApiKey: "selfcheck",
    llmBaseUrl: "https://ciyuan.selfcheck/v1",
  });
  if (p2.ciyuan) {
    const yamlDoc = yaml.load(yaml.dump({ "llm-pi-ai": { providers: p2 } }))["llm-pi-ai"].providers;
    const ds = yamlDoc.ciyuan.models.find((m) => m.id.startsWith("deepseek-v4"));
    console.assert(
      yamlDoc.ciyuan.reasoning === undefined,
      "a route-level `reasoning` is back — it would apply to non-reasoning models on this route",
    );
    console.assert(ds && Object.keys(ds.reasoningEfforts).includes("high"), "deepseek model missing reasoningEfforts");
    console.assert(
      yamlDoc.ciyuan.models.find((m) => m.id.startsWith("glm"))?.reasoningEfforts === false,
      "non-reasoning model should declare false",
    );
    console.log("OK reasoning effort round-trips");
  }
  // MCP patch self-check: write the file and dump it so the entry shape is visible.
  const patchPath = await writeMcpPatch();
  if (patchPath) {
    console.log(`--- mcp patch (${patchPath}) ---`);
    console.log(readFileSync(patchPath, "utf8"));
  }
  // Skills patch self-check (full mode).
  const skillsPatch = await writeSkillsPatch();
  console.log(`--- skills patch (${skillsPatch}) ---`);
  console.log(readFileSync(skillsPatch, "utf8"));
  // Preset overlay self-check: shows the generated registry + preset rows.
  const presetsPatch = await writePresetsPatch();
  console.log(`--- presets patch (${presetsPatch}) ---`);
  console.log(readFileSync(presetsPatch, "utf8"));
  // Permission bridge patch self-check.
  const permissionsPatch = await writePermissionsPatch();
  console.log(`--- permissions patch (${permissionsPatch}) ---`);
  console.log(readFileSync(permissionsPatch, "utf8"));
  // Tool-search bridge patch self-check.
  const toolSearchPatch = writeToolSearchPatch();
  console.log(`--- tool-search patch (${toolSearchPatch}) ---`);
  console.log(readFileSync(toolSearchPatch, "utf8"));
  // Catalog agent preset self-check: compose one from the platform-owned
  // standard composition and prove the persona swap landed (this is what a
  // vertical-pack chat agent runs on — see writeCatalogAgentPresets).
  {
    const rows = composePresetRows(catalogEntryPersona({ id: "pack-demo", name: "合同审查官", description: "法律-合同包对话入口", tags: ["法律", "合同"] }));
    const personaRow = rows.find((r) => r?.id === "persona");
    console.assert(personaRow?.config?.prefix?.includes("合同审查官"), "composed preset lost its persona");
    console.assert(rows.some((r) => r?.id === "tool-ask-user"), "the ask tool rides every composed preset");
    console.log("OK catalog agent preset composes (persona prefix swapped, ask tool intact)");
  }

  // ── Pack agent scope self-check (add-pack-agent-scoping) ──────────────────
  // Seeds a throwaway DB with an installed pack, then covers the three
  // derivation cases (pack preset, shipped preset, uninstalled pack) and
  // inspects both written patch files under each mode. Cleans up after itself
  // (temp DB + materialized pack root) so no self-check state survives.
  {
    const db = await import("./db.js");
    await db.initDb();
    const extensionStore = await import("./extension-store.js");
    const sm = await import("./skill-materialize.js");
    const PACK_ID = "scope-selfcheck-pack";
    const AGENT_ID = "scope-selfcheck-agent";
    const manifest = {
      name: "范围自检包",
      skills: [{ name: "scope-skill", description: "自检技能", content: "# c" }],
      mcpServers: [{ registryName: "scope-ref-server" }],
      agents: [{ id: AGENT_ID, name: "自检官", persona: "你是自检官。" }],
    };
    const seedPack = () =>
      db.upsertInstalledPack({
        packId: PACK_ID, name: manifest.name, version: 1, manifest,
        report: { skills: [], mcpServers: [], agents: [{ id: AGENT_ID, name: "自检官", status: "installed" }] },
      });
    // A non-baseline DB server the focused mode must drop.
    extensionStore.addMcpServer({ name: "scope-extra", config: { command: "node", args: ["-e", "process.exit(0)"] }, enabled: true });
    seedPack();
    sm.writeSkill({ name: "scope-skill", description: "自检技能", content: "# c", originPackId: PACK_ID, enabled: true });
    // deriveScope requires the generated preset to exist (a departed entry's
    // preset is pruned, and its stale selection must self-heal to full) —
    // register the definition the way writeCatalogAgentPresets would.
    writeCatalogAgentPresets([{ type: "agent-remote", mode: "chat", id: AGENT_ID, name: "自检官", description: "自检角色", packId: PACK_ID }]);

    // 1) shipped preset ⇒ full; 2) pack preset ⇒ focused with the pack's set.
    const shippedScope = await deriveScope("standard");
    console.assert(shippedScope.packId === null, "shipped preset must derive full");
    const focusedScope = await deriveScope(AGENT_ID);
    console.assert(focusedScope.packId === PACK_ID, "pack preset must derive focused");
    console.assert(focusedScope.packId && JSON.stringify(focusedScope.mcpKeep) === JSON.stringify(["scope-ref-server"]), "pack MCP refs carry into mcpKeep");
    console.assert(focusedScope.skillsDir === sm.packSkillsRoot(PACK_ID), "pack skills root carries into the scope");
    console.log("OK deriveScope: shipped=full, pack preset=focused");

    // 3) uninstalled pack self-heals to full; re-seed for the patch writers.
    db.deleteInstalledPack(PACK_ID);
    const healedScope = await deriveScope(AGENT_ID);
    console.assert(healedScope.packId === null, "a preset whose pack was uninstalled must derive full");
    console.log("OK deriveScope: uninstalled pack self-heals to full");
    seedPack();

    // MCP patch under both modes (parse the written files back).
    const serverNames = (p) => {
      const doc = yaml.load(readFileSync(p, "utf8"));
      return doc.flatMap((row) => row.insert ?? []).map((e) => e.config.serverName).sort();
    };
    const fullMcp = await writeMcpPatch();
    const fullServers = fullMcp ? serverNames(fullMcp) : [];
    console.assert(fullServers.includes("scope-extra"), "full mode lists the DB server");
    const focusedMcp = await writeMcpPatch({ agentPreset: AGENT_ID });
    const focusedServers = focusedMcp ? serverNames(focusedMcp) : [];
    console.assert(!focusedServers.includes("scope-extra"), "focused mode drops the non-baseline DB server");
    console.assert(!focusedServers.includes("scope-ref-server"), "an uninstalled pack ref intersects to nothing");
    console.log(`OK mcp patch: full=[${fullServers.join(",")}] focused=[${focusedServers.join(",")}]`);

    // Skills patch under both modes: focused = baseline + pack root (no user
    // root); full = user root + every pack root.
    const dirListOf = async (opts) => {
      const p = await writeSkillsPatch(opts);
      return yaml.load(readFileSync(p, "utf8"))[0].config.customSkillDirs.map((d) => resolve(d));
    };
    const focusedDirs = await dirListOf({ agentPreset: AGENT_ID });
    console.assert(!focusedDirs.includes(resolve(sm.MATERIALIZE_DIR)), "focused mode omits the user skills root");
    console.assert(focusedDirs.includes(resolve(sm.packSkillsRoot(PACK_ID))), "focused mode lists the pack root");
    const fullDirs = await dirListOf({});
    console.assert(fullDirs.includes(resolve(sm.MATERIALIZE_DIR)), "full mode lists the user skills root");
    console.assert(fullDirs.includes(resolve(sm.packSkillsRoot(PACK_ID))), "full mode lists the pack root");
    console.log(`OK skills patch: focused roots=${focusedDirs.length} full roots=${fullDirs.length}`);

    // Pack persona carries the focus note; a non-pack persona does not.
    console.assert(catalogEntryPersona({ id: AGENT_ID, name: "自检官", packId: PACK_ID }).includes("聚焦模式"), "pack persona must carry the focus note");
    console.assert(!catalogEntryPersona({ id: AGENT_ID, name: "自检官" }).includes("聚焦模式"), "non-pack persona must not");
    console.log("OK catalog persona focus note");

    // Cleanup: no self-check pack root or DB survives. (There is no preset DIR
    // to remove any more: presets are rows in the preset overlay, not files —
    // the old `rmSync(presetDir, …)` named a variable this script never declared
    // and would have thrown on every self-check run.)
    sm.removePackSkills(PACK_ID);
    extensionStore.removeMcpServer("scope-extra");
    db.deleteInstalledPack(PACK_ID);
    // The preset DEFINITION this self-check registered must go too — it is a
    // row in the preset overlay, not a file, so nothing above touches it. Left
    // behind, the next real run sees a phantom agent (the cleanup assertion in
    // test-dsh-profile-self-check pins exactly this).
    try { writeCatalogAgentPresets([]); } catch { /* best-effort */ }
    // Leave the conventional full-mode patches behind.
    await writeMcpPatch();
    await writeSkillsPatch({});
    for (const suffix of ["", "-wal", "-shm"]) {
      try { rmSync(selfCheckDb + suffix, { force: true }); } catch { /* best-effort */ }
    }
  }
}
