// Agent & app catalog: multi-source (local agents.json + cloud
// AGENTS_CONFIG_URL + registry agents via registry-bridge + pack agents from
// the installed-pack state + the cell's custom presets), merged by id with
// later sources winning, refreshed on an interval; a content change
// broadcasts `catalog_changed` so clients refetch GET /api/catalog. Mirrors
// extension-store.js conventions: module state + accessors, absent sources
// degrade to just the built-in local agent. The DB-backed sources are the
// pack source (installed_packs) and the user source (user_presets); the
// DB-less convention holds for every other source and for the DB-off
// degradation path.
import path from "node:path";
import fs from "node:fs";
import { bundledJson, storeDir } from "./paths.js";
import { readJsonOr } from "./lib/persistence.js";
import { getAgentEntries } from "./registry-bridge.js";
import { packPersonas } from "./lib/pack-face.js";
import { pickLocalized, projectPackList, resolveLocale } from "./lib/pack-locale.js";
import * as db from "./db.js";

// Resolved at READ time: the operator override (cwd copy, if any) may appear
// after boot, and the historical path.resolve bound the same way lazily.
const catalogFile = () => bundledJson("agents.json");
const MCP_CONFIG_PATH = path.resolve(process.env.MCP_CONFIG_PATH || "mcp.json");
const CLOUD_URL = process.env.AGENTS_CONFIG_URL?.trim() || null;
const REFRESH_SECS = Number(process.env.CATALOG_REFRESH_SECS || 60);

// The built-in local agent is always present (sources may override it). It
// carries no runtime field: server.js routes `local` to the dsh session shim.
// Its name is the deployment's brand: the agent picker lists it beside the pack
// agents, so a deployment that renamed the assistant must not keep advertising
// "Platform" here (an unset variable keeps the shipped default).
const BUILT_IN = {
  id: "local",
  type: "agent-local",
  name: (process.env.ASSISTANT_NAME || "").trim() || "Platform",
};

let localEntries = { agents: [], apps: [] };
let cloudEntries = null; // last-good cloud document (null until first success)
let lastSignature = null;
let timer = null;
let broadcastFn = null;
let changeFn = null;
// Merge counter: the merge re-reads the registry, the installed-pack manifests
// and the user presets, so "how many merges did that request cost" is the
// number that decides whether a read face blocks the event loop. The roster
// test pins it; ops can read it too.
let mergedCalls = 0;

export function catalogMergeCount() {
  return mergedCalls;
}

// The last-good cloud document, durably. "Cloud outage never empties the
// catalog" must survive a process restart too: a cell that boots while
// AGENTS_CONFIG_URL is unreachable (production 2026-10-20: raw.githubusercontent.com
// timed out for 6+ minutes) would otherwise have NO cloud agents, and a
// deployment whose preset is one (pack-contract-reviewer) fails every prompt
// until the fetch recovers. Seeded at init, rewritten on each successful fetch.
const CLOUD_CACHE_NAME = "catalog-cloud-last-good.json";
let cloudCachePath = null;
let cloudCacheWritten = null;

function seedCloudFromCache() {
  try {
    const doc = JSON.parse(fs.readFileSync(cloudCachePath, "utf8"));
    cloudEntries = validateDoc(doc, "cloud-cache");
    console.log(`[catalog] cloud cache seeded (${cloudEntries.agents.length} agent(s)) from ${cloudCachePath}`);
  } catch {
    /* no cache yet, or unreadable: the fetch is the only source */
  }
}

function persistCloudCache() {
  if (!cloudCachePath || !cloudEntries) return;
  try {
    const body = JSON.stringify(cloudEntries);
    if (body === cloudCacheWritten) return;
    fs.writeFileSync(cloudCachePath, body);
    cloudCacheWritten = body;
  } catch (err) {
    console.warn(`[catalog] cloud cache write failed: ${err.message}`);
  }
}

// Validation: unknown type / duplicate id / missing required fields ⇒ drop the
// entry with a warning, serve the rest (spec: agent-catalog, invalid entries).
function validateEntry(entry, source) {
  const where = `[catalog] ${source} entry`;
  if (!entry || typeof entry !== "object" || !entry.id || !entry.type) {
    console.warn(`${where}: missing id or type — dropped`);
    return null;
  }
  if (entry.type === "agent-local") return entry;
  if (entry.type === "agent-remote") {
    if (entry.mode === "chat" && (!entry.baseUrl || !entry.model)) {
      console.warn(`${where} '${entry.id}': chat-mode agent-remote needs baseUrl + model — dropped`);
      return null;
    }
    if ((entry.mode === "link" || entry.mode === "a2a") && !entry.url) {
      console.warn(`${where} '${entry.id}': ${entry.mode}-mode agent-remote needs url — dropped`);
      return null;
    }
    if (entry.mode !== "chat" && entry.mode !== "link" && entry.mode !== "a2a") {
      console.warn(`${where} '${entry.id}': unknown mode '${entry.mode}' — dropped`);
      return null;
    }
    return entry;
  }
  if (entry.type === "app") {
    if (entry.kind === "link" && entry.url) return entry;
    if (entry.kind === "nango-connect" && entry.nangoUrl) return entry;
    if (entry.kind === "external-service" && entry.url) return entry;
    console.warn(`${where} '${entry.id}': kind must be "link" (with url), "nango-connect" (with nangoUrl), or "external-service" (with url) — dropped`);
    return null;
  }
  console.warn(`${where} '${entry.id}': unknown type '${entry.type}' — dropped`);
  return null;
}

function validateDoc(doc, source) {
  const agents = [];
  const apps = [];
  const seen = new Set();
  for (const e of [...(doc?.agents ?? []), ...(doc?.apps ?? [])]) {
    const v = validateEntry(e, source);
    if (!v) continue;
    if (seen.has(v.id)) {
      console.warn(`[catalog] ${source}: duplicate id '${v.id}' — second occurrence dropped`);
      continue;
    }
    seen.add(v.id);
    (v.type === "app" ? apps : agents).push(v);
  }
  return { agents, apps };
}

async function loadLocal() {
  // readJsonOr: missing file is silent (fresh installs); an unreadable or
  // unparsable file warns with the path and degrades to the empty catalog.
  localEntries = validateDoc(
    readJsonOr(catalogFile(), { agents: [], apps: [] }, { label: "catalog" }),
    "agents.json",
  );
}

async function loadCloud() {
  if (!CLOUD_URL) return;
  try {
    const r = await fetch(CLOUD_URL, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    cloudEntries = validateDoc(await r.json(), "cloud");
    persistCloudCache();
  } catch (err) {
    // Cloud outage never empties the catalog: keep the last-good entries.
    console.warn(`[catalog] AGENTS_CONFIG_URL fetch failed (keeping last-good): ${err.message}`);
  }
}

// Merge by id: built-in → registry → packs → user presets → agents.json →
// cloud (later wins, so the cloud is the live control plane even for ids
// first defined elsewhere, and local files override remote registry, pack,
// and user-preset entries). End-user compositions outrank market packs but
// stay beneath the operator's file and the cloud control plane — the same
// "local overrides remote, cloud stays supreme" reading the pack source
// established (add-custom-presets D2). Registry agents arrive catalog-shaped
// from registry-bridge and pass the same validation as the other sources.
//
// The pack source (add-pack-marketplace) reads the cell's installed-pack state
// directly — pack agents are persona-only entries (no baseUrl/model/credential
// by design), so they bypass validateEntry's endpoint requirement and get a
// light sanity filter instead; the rest of the chat-entry machinery (local
// persona presets, picker, selection) treats them like any other chat entry.
// The role-level resource summary (add-persona-resource-sets D5): the skill
// and MCP counts of ONE persona's effective set, computed from the installed
// manifest + install report (the same snapshot the derivation composes from).
// Undeclared dimensions default to the pack-level counts; declared ones
// intersect with what the pack owns here (a declaration naming a
// collision-skipped skill narrows further — the report is the truth).
function personaResourceSummary(installed, agent) {
  const ownedSkills = new Set(
    (installed.report?.skills ?? [])
      .filter((r) => r.status === "installed" || r.status === "replaced")
      .map((r) => r.name),
  );
  const packRefs = new Set(
    (installed.manifest?.mcpServers ?? [])
      .map((m) => (typeof m?.registryName === "string" ? m.registryName : null))
      .filter(Boolean),
  );
  const decl = agent?.resources;
  if (!decl || typeof decl !== "object") return { skillCount: ownedSkills.size, mcpCount: packRefs.size, declared: false };
  const count = (declared, own) =>
    Array.isArray(declared) ? declared.filter((n) => own.has(n)).length : own.size;
  return {
    skillCount: count(decl.skills, ownedSkills),
    mcpCount: count(decl.mcpServers, packRefs),
    declared: true,
  };
}

function packAgentDoc(locale = "zh") {
  if (!db.isDbReady()) return { agents: [], apps: [] };
  const agents = [];
  const isEn = typeof locale === "string" && locale.toLowerCase().startsWith("en");
  const installedPacks = projectPackList(db.listInstalledPacks(), { locale });
  for (const installed of installedPacks) {
    // Only agents that actually materialized: a skipped agent (id owned by
    // another pack at install time) must not re-enter the catalog through
    // this pack's manifest — the install report is the record of what the
    // pack truly owns here.
    const reportAgents = new Map(
      (installed.report?.agents ?? []).map((r) => [r.id, r.status]),
    );
    for (const a of packPersonas(installed)) {
      if (!a?.id || !a.name) {
        console.warn(`[catalog] pack '${installed.name}': agent entry missing id or name — dropped`);
        continue;
      }
      // A pack face (persona-less pack, lib/pack-face.js) is not in
      // manifest.agents, so it has no per-agent install row; the pack's own
      // MCP install report is its source of truth and it is always materialized
      // when the pack is installed. Declared agents keep the ownership gate.
      if (!a.packFace && reportAgents.get(a.id) !== "installed") continue;
      const entry = {
        id: a.id,
        type: "agent-remote",
        mode: "chat",
        name: a.name,
        description: a.description || (isEn ? `Role from the "${installed.name}" pack` : `来自智能体「${installed.name}」的角色`),
        persona: a.persona,
        // Memory constitution (add-agent-self-iteration): passthrough for the
        // persona composition tail.
        memory: a.memory ?? undefined,
        tags: Array.isArray(a.tags) ? a.tags : undefined,
        icon: a.icon,
        packId: installed.packId,
        packName: installed.name,
        resourceSummary: personaResourceSummary(installed, a),
      };
      // Cluster metadata (agent-cluster-platform): add clusterId and related
      // fields when the pack declares cluster metadata.
      if (installed.manifest?.cluster) {
        const cluster = installed.manifest.cluster;
        entry.clusterId = installed.packId;
        entry.clusterName = cluster.name;
        entry.isDefaultAgent = cluster.defaultAgents?.includes(a.id) ?? false;
      }
      agents.push(entry);
    }
  }
  return { agents, apps: [] };
}

// The user-defined source (add-custom-presets D2): one persona-only chat
// entry per user_presets row. Persona-only by construction (the CRUD route
// rejects endpoint/model/credential-shaped fields), so like the pack source
// these bypass validateEntry's chat-endpoint requirement. The resource
// summary is composition-time truth: declared references intersected with
// what the cell actually has — enabled skill rows and installed servers
// (mcp.json operator layer plus enabled DB rows). An unavailable reference
// counts zero here and is omitted at composition; it regains effect when it
// becomes available again, with no stored state to repair.
function customPresetDoc() {
  if (!db.isDbReady()) return { agents: [], apps: [] };
  const operatorServers = readJsonOr(MCP_CONFIG_PATH, {}, { label: "mcp-config" }).mcpServers || {};
  const skillNames = new Set(
    db.listCustomSkills().filter((s) => s.enabled !== false).map((s) => s.name),
  );
  const serverNames = new Set([
    ...Object.keys(operatorServers),
    ...db.listExtensionConfigs().filter((c) => c.type === "mcp" && c.enabled !== false).map((c) => c.name),
  ]);
  const agents = [];
  for (const row of db.listUserPresets()) {
    agents.push({
      id: row.id,
      type: "agent-remote",
      mode: "chat",
      name: row.name,
      persona: row.persona,
      tags: row.tags.length ? row.tags : undefined,
      icon: row.icon,
      customPreset: true,
      resourceSummary: {
        skillCount: row.skills.filter((n) => skillNames.has(n)).length,
        mcpCount: row.mcpServers.filter((n) => serverNames.has(n)).length,
        declared: true,
      },
    });
  }
  return { agents, apps: [] };
}

// App entries in agents.json (and a cloud control-plane document) may carry
// `name_en` / `description_en` display overlays alongside the zh main track.
// Project them at request time only; the merged zh path stays byte-identical.
function localizeCatalogApp(entry, locale) {
  if (!entry || entry.type !== "app" || !locale || locale === "zh") return entry;
  if (entry.name_en === undefined && entry.description_en === undefined) return entry;
  return {
    ...entry,
    name: pickLocalized(entry.name, entry.name_en, locale),
    description: pickLocalized(entry.description, entry.description_en, locale),
  };
}

function localizeSourceApps(doc, locale) {
  if (!doc || locale === "zh" || !Array.isArray(doc.apps)) return doc;
  return { ...doc, apps: doc.apps.map((a) => localizeCatalogApp(a, locale)) };
}

function merged(locale = "zh") {
  mergedCalls += 1;
  const byId = new Map();
  const registryDoc = validateDoc(
    { agents: getAgentEntries(), apps: [] },
    "registry",
  );
  for (const doc of [
    { agents: [BUILT_IN], apps: [] },
    registryDoc,
    packAgentDoc(locale),
    customPresetDoc(),
    localizeSourceApps(localEntries, locale),
    localizeSourceApps(cloudEntries, locale),
  ]) {
    if (!doc) continue;
    for (const e of [...doc.agents, ...doc.apps]) byId.set(e.id, e);
  }
  const all = [...byId.values()];
  return { agents: all.filter((e) => e.type !== "app"), apps: all.filter((e) => e.type === "app") };
}

// Client-facing serializer: whitelists display fields only. Secrets (apiKey,
// apiKeyEnv, resolved keys) never reach the browser (design D5). Pack-sourced
// entries additionally carry their packId (+ display name) so picker surfaces
// can badge them as focused roles (add-pack-agent-scoping); custom-preset
// entries carry their `customPreset` marker for the same purpose
// (add-custom-presets D2). Cluster metadata (agent-cluster-platform): entries
// from packs with cluster declarations carry clusterId, clusterName, and
// isDefaultAgent for UI grouping and "Load entire cluster" affordances.
function serialize(entry) {
  const base = { id: entry.id, type: entry.type, name: entry.name || entry.id };
  // Optional display fields (all optional, all whitelisted — not secrets).
  if (entry.description) base.description = entry.description;
  if (entry.icon) base.icon = entry.icon;
  if (Array.isArray(entry.tags)) base.tags = entry.tags;
  if (entry.version) base.version = entry.version;
  if (entry.featured === true) base.featured = true;
  if (entry.packId) {
    base.packId = entry.packId;
    if (entry.packName) base.packName = entry.packName;
  }
  if (entry.customPreset) base.customPreset = true;
  // Cluster metadata (agent-cluster-platform): add cluster fields when present.
  if (entry.clusterId) {
    base.clusterId = entry.clusterId;
    if (entry.clusterName) base.clusterName = entry.clusterName;
    if (typeof entry.isDefaultAgent === "boolean") base.isDefaultAgent = entry.isDefaultAgent;
  }
  // Role-level resource summary (add-persona-resource-sets D5; custom presets
  // ride the same shape) — additive serialization; older clients ignore the
  // unknown field.
  if ((entry.packId || entry.customPreset) && entry.resourceSummary) {
    const { skillCount, mcpCount, declared } = entry.resourceSummary;
    base.resourceSummary = { skillCount, mcpCount, declared };
  }
  if (entry.type === "agent-remote") {
    base.mode = entry.mode;
    if (entry.mode === "chat") base.model = entry.model;
    if (entry.mode === "link" || entry.mode === "a2a") base.url = entry.url;
  } else if (entry.type === "app") {
    base.kind = entry.kind;
    // Brand attribution (appCatalog.ts brandOf): authored in the catalog,
    // consumed by the app-center grid. Crm-desk/fleet-templates carried this
    // for months without it reaching the client — they silently sorted last.
    if (entry.line) base.line = entry.line;
    if (entry.kind === "link") base.url = entry.url;
    if (entry.kind === "external-service") {
      base.url = entry.url;
      if (entry.embedded !== undefined) base.embedded = entry.embedded;
      if (Array.isArray(entry.features)) base.features = entry.features;
    }
  }
  return base;
}

// Role visibility: an entry with a non-empty roles[] is served only when the
// user's groups intersect it. No user (auth off) means the requester is the
// machine owner — everything is visible, matching requireAdmin and market
// visibility semantics.
function visible(entry, user) {
  if (!entry.roles?.length) return true;
  if (!user) return true;
  return (user.groups ?? []).some((g) => entry.roles.includes(g));
}

// Hidden roles (add-agent-roster-management D1): the requester's "don't show me
// this one" set, applied ONLY here — this is the human-facing projection. The
// dispatch roster (getChatAgentEntries / mergedView) stays unfiltered on
// purpose: a cron job or fleet post bound to a now-hidden role must keep
// resolving it, or hiding a role would break a live binding with
// `Unknown agent preset`. `local` is the runtime carrier, not a partner — it is
// never hidden even if the stored set names it.
function notHidden(entry, hidden) {
  if (!hidden || hidden.size === 0) return true;
  if (entry.id === "local") return true;
  return !hidden.has(entry.id);
}

export function getCatalogFor(user, { locale, acceptLanguage } = {}) {
  const tag = resolveLocale({ locale, acceptLanguage });
  const cat = merged(tag);
  const hidden = new Set(db.getHiddenAgents?.() ?? []);
  return {
    agents: cat.agents.filter((e) => visible(e, user) && notHidden(e, hidden)).map(serialize),
    apps: cat.apps.filter((e) => visible(e, user)).map(serialize),
  };
}

// Full (unredacted) entries for server-side use. The remote-agent key is
// resolved here at call time: literal apiKey, else apiKeyEnv → process.env.
export function getAgentEntry(id) {
  const e = merged().agents.find((a) => a.id === id);
  if (!e) return null;
  if (e.type === "agent-remote" && e.mode === "chat") {
    return { ...e, apiKey: e.apiKey || (e.apiKeyEnv ? process.env[e.apiKeyEnv] : undefined) };
  }
  return e;
}

// Every chat-mode remote agent, unfiltered by requester. The deployment turns
// each one into a local persona preset (dsh-profile.writeCatalogAgentPresets),
// so identity here is a persona's authority — a role-gated entry must still have
// its preset ready for the groups allowed to select it.
// All merged agent entries (every type/mode). Discovery surfaces slice what
// they need (add-agent-delegation-a2a: the a2a family); humans keep
// getChatAgentEntries.
export function listAgents() {
  return merged().agents;
}

export function getChatAgentEntries() {
  return merged().agents.filter((a) => a.type === "agent-remote" && a.mode === "chat");
}

// One merged catalog, read once and reused. `merged()` re-reads the registry
// snapshot, the installed packs and the user presets, so a caller that
// resolved one target per member paid that read PER MEMBER: a 60-post fleet
// roster cost ~1.8s of blocked event loop — long enough to delay every
// other request in the cell, including the chat WebSocket handshake that
// carries the transcript (measured: same transcript switch, 1.2s idle vs
// 3.9s while the roster read was in flight). A view snapshots ONE merge and
// answers the same two lookups, so a roster costs one merge per request.
export function mergedView() {
  const cat = merged();
  const byId = new Map(cat.agents.map((a) => [a.id, a]));
  return {
    chatAgentEntries: cat.agents.filter((a) => a.type === "agent-remote" && a.mode === "chat"),
    agentEntry(id) {
      const e = byId.get(id) || null;
      if (!e) return null;
      if (e.type === "agent-remote" && e.mode === "chat") {
        return { ...e, apiKey: e.apiKey || (e.apiKeyEnv ? process.env[e.apiKeyEnv] : undefined) };
      }
      return e;
    },
  };
}

export function getAppEntry(id) {
  return merged().apps.find((a) => a.id === id) || null;
}

// List ALL apps (all kinds). Used for general iteration when the server needs
// to know what's available without a specific id lookup. For external-service
// proxy routing, use getExternalServices() instead.
export function getAllApps() {
  return merged().apps;
}

// List all external-service apps (NEW API-style embedded services). Used by
// server.js to resolve the /external/:appId proxy to the right upstream.
// Only external-service apps are returned — link/nango-connect have their own
// routing (/api/apps/:id/connect for nango, plain link for `link`).
export function getExternalServices() {
  return merged().apps.filter((a) => a.kind === "external-service");
}

// Re-read both sources; broadcast `catalog_changed` when the merged catalog
// changed. Returns the refreshed, redacted catalog for the requesting user.
export async function refresh(user = null) {
  await Promise.all([loadLocal(), loadCloud()]);
  notifyIfChanged();
  return getCatalogFor(user);
}

// Re-broadcast when the merged catalog changed (shared by refresh + the
// async initial cloud merge). `changeFn` lets the server re-derive what depends
// on the catalog — the vertical-pack persona presets — from the new entries.
function notifyIfChanged() {
  const cat = merged();
  const sig = JSON.stringify({ agents: cat.agents.map(serialize), apps: cat.apps.map(serialize) });
  if (sig !== lastSignature) {
    lastSignature = sig;
    broadcastFn?.({ type: "catalog_changed" });
    try { changeFn?.(); } catch (e) { console.warn(`[catalog] change handler failed: ${e.message}`); }
  }
}

export async function initCatalog({ broadcast, onChange }) {
  broadcastFn = broadcast;
  changeFn = onChange ?? null;
  try {
    cloudCachePath = path.join(storeDir("data"), CLOUD_CACHE_NAME);
  } catch {
    cloudCachePath = null;
  }
  // Local catalog first: boot readiness must not wait on the cloud fetch (a
  // slow/unreachable AGENTS_CONFIG_URL costs up to its 10s timeout). The
  // durable last-good cloud doc seeds alongside it — the boot catalog is the
  // FULL one whenever the process has ever seen a successful fetch, which is
  // what keeps a cloud-defined deployment preset composable through an outage.
  // The live fetch then merges asynchronously (broadcasts catalog_changed on a
  // real change); the periodic refresh below keeps syncing.
  await loadLocal();
  seedCloudFromCache();
  notifyIfChanged();
  void loadCloud()
    .then(() => notifyIfChanged())
    .catch((e) => console.warn(`[catalog] initial cloud refresh failed: ${e.message}`));
  if (REFRESH_SECS > 0) {
    timer = setInterval(
      () => refresh().catch((e) => console.warn(`[catalog] periodic refresh failed: ${e.message}`)),
      REFRESH_SECS * 1000
    );
    timer.unref?.();
  }
}

export function stopCatalog() {
  if (timer) clearInterval(timer);
  timer = null;
}
