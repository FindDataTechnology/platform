// Tool allowlist derivation — the ONE definition shared with the cell's
// deriveScope (dsh-profile.js), so a deployed role and its in-cell persona
// can never disagree about which tools a reference exposes.
import crypto from "node:crypto";
import path from "node:path";
import { effectiveMcpTools } from "./pack-manifest.js";

// ── Skill-body access token ─────────────────────────────────────────────────
// Private packs' skill.md is not-found to anonymous callers (pack-visibility
// gate in gateway/packs.js), but the registry fetches skill_md_url anonymously
// at deploy validation. A short-lived HMAC token bound to pack+version+skill
// rides the URL instead of re-opening the body to everyone. Token secrets and
// verification errors never reach logs. TTL bounds the URL's usefulness once
// the deploy finished.
// shortcut: 10-minute TTL assumes the registry validates during the deploy
// request; lengthen if registration becomes asynchronous.
export const SKILL_TOKEN_TTL_SEC = 600;

export function signSkillToken({ packId, version, skill, secret, ttlSec = SKILL_TOKEN_TTL_SEC, now = Date.now() }) {
  const body = Buffer.from(JSON.stringify({ p: packId, v: Number(version), s: skill, exp: Math.floor(now / 1000) + ttlSec })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifySkillToken(token, { packId, version, skill, secret, now = Date.now() }) {
  if (typeof token !== "string" || !secret) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [body, sig] = parts;
  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(body).digest("base64url"));
  const got = Buffer.from(sig);
  if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) return false;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  return (
    payload.p === packId &&
    Number(payload.v) === Number(version) &&
    payload.s === skill &&
    typeof payload.exp === "number" &&
    payload.exp * 1000 > now
  );
}

// ── Agent serving deploy library (openspec: add-a2a-agent-serving, D3/D4) ───
//
// Composes registry-native assets for a pack role that carries a serving
// contract and pushes them to the mcp-gateway-registry:
//   • each of the role's skills → a registry skill entry under
//     `packs/<packId>/<skill>` with group visibility (the registry is already
//     the skills distribution plane; the runner pulls content from there);
//   • the role → ONE registry agent entry (supported_protocol "a2a") whose
//     `metadata` carries only the small deployment descriptor — persona,
//     MCP references, skill paths, contract echo. The full manifest and skill
//     bodies never ride in the agent entry (design D3: no size blowups).
//
// The registered `url` is the runner backend; once the registry's A2A reverse
// proxy is enabled (ops precondition 1.5) the registry stores it as the proxy
// backend and advertises the gateway route instead.
//
// `fetchImpl(path, init)` receives registry-relative paths so tests can stub
// the wire without a server; the default impl prefixes REGISTRY_URL.

const EFFECTIVE_WITHIN_SECS = 300; // runner poll interval bound (design D4)

// ── Deployment secrets (add-deployment-secrets D1/D2/D6) ────────────────────
// The shape + display rules for deployer-provided, per-agent named secrets,
// shared by the two enforcement points the same way validateRhythm is: the
// deploy gate (gateway/packs.js validates and stores) and the runner's
// composition anchor (agent-runner/compose.js re-checks before pinning).
// Names are short lowercase identifiers — YAML-safe and namespaced away from
// the credentials file's uppercase provider refs (LLM_API_KEY, …).
export const SECRET_NAME_RE = /^[a-z0-9_]{1,32}$/;
export const SECRET_LIMITS = { perAgent: 4, valueBytes: 8 * 1024 };

// What a log line, audit record, or deploy surface may show for one secret
// (design D6): the reference's head plus the value's last four — but only
// when the value is long enough that four characters identify rather than
// disclose. The full value never appears outside the internal fetch route.
export function maskSecretRef(ref, value = "") {
  const head = String(ref ?? "ws_").slice(0, 8);
  const v = String(value ?? "");
  return v.length >= 8 ? `${head}…${v.slice(-4)}` : `${head}…`;
}

// The registry's A2A reverse proxy (1.30.0, #1734) maps /agent/{path}/** onto
// the registered URL's ORIGIN and drops its path — one agent per origin. A
// multi-tenant runner therefore serves each agent on its own port, assigned
// deterministically from the agent key so the deploy side (which registers
// the URL) and the runner (which binds the listener) agree without talking.
export function agentPortFor(agentKey, { base = 8791, span = 32 } = {}) {
  let h = 0;
  for (const ch of String(agentKey)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return base + (h % span);
}

// Effective listen port (add-port-collision-avoidance): a descriptor
// `port_override` the deploy side stamped to dodge a hash collision wins when
// it is an integer inside the runner's own span; anything else falls back to
// the path hash. ONE definition shared by the deploy (URL) and the runner
// (bind) — the two can never disagree about where an agent serves.
export function resolveAgentPort(entryLike, { base = 8791, span = 32 } = {}) {
  const override = Number(entryLike?.metadata?.port_override);
  if (Number.isInteger(override) && override >= base && override < base + span) return override;
  return agentPortFor(entryLike?.path ?? entryLike?.key ?? "", { base, span });
}

// Plan an agent's port against a slice's occupancy (add-port-collision-
// avoidance): a valid existing override stays put (no churn), a free hash
// slot is taken as-is, a taken one ring-probes the next free slot, and a
// full span throws (a deploy refuses; a failover tries the next runner).
// `occupied` maps port → owning path.
export function planAgentPort(path, { base = 8791, span = 32, occupied = new Map(), existing = null, runnerLabel = "default" } = {}) {
  const taken = (p) => occupied.has(p) && occupied.get(p) !== path;
  const kept = existing?.metadata?.port_override;
  const keptPort = resolveAgentPort({ path, metadata: { port_override: kept } }, { base, span });
  // A kept override is honored only while its slot is still FREE (fix-kept-
  // override-occupancy): a stale kept value pointing at a slot another agent
  // now owns (a later deploy ring-probed into it) would proxy THIS agent's
  // traffic into that agent's listener (live 2026-10-25: the xunshu block
  // served the wire analyst's port). Occupied kept slot → re-probe below.
  if (Number.isInteger(kept) && keptPort === kept && !taken(keptPort)) return { port: keptPort, override: kept };
  const hashPort = agentPortFor(path, { base, span });
  if (!taken(hashPort)) return { port: hashPort, override: null };
  for (let i = 1; i < span; i += 1) {
    const port = base + ((hashPort - base + i) % span);
    if (!taken(port)) return { port, override: port };
  }
  throw Object.assign(
    new Error(`runner '${runnerLabel}' port span exhausted (${span} slots) — raise its AGENT_RUNNER_PORT_SPAN or move agents to another runner`),
    { status: 400 },
  );
}

function pick(fetchImpl, registryUrl, token) {
  if (fetchImpl) return fetchImpl;
  const base = String(registryUrl || "").replace(/\/+$/, "");
  if (!base) throw new Error("deployToRegistry: registryUrl (or fetchImpl) is required");
  return (path, init = {}) =>
    fetch(base + path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    });
}

async function registryCall(doFetch, method, path, body) {
  const res = await doFetch(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw Object.assign(new Error(`registry ${method} ${path} failed (${res.status}): ${JSON.stringify(detail).slice(0, 400)}`), {
      status: 502,
    });
  }
  return res.json().catch(() => ({}));
}

// Writable-entry projection (give-acp-members-fleet-attribution 1.1, live
// 2026-12-08): the registry's GET answers the PUBLIC display url
// (`https://<gateway>/agent/<path>/`) and keeps the executor address in
// `proxy_target_url`. Writing that display url straight back makes the entry's
// backend point at the gateway itself, and the registry refuses the write with
// `SelfLoopBackendError` — a 500, so upsert's 404/422 register fallback never
// fires and every GET-merge-PUT (fleet_post, paused) died silently behind a
// fire-and-forget catch. A proxied entry must be written back with its backend.
export function writableEntryPayload(entry) {
  if (!entry || typeof entry !== "object") return entry;
  // `proxy_target_url` is the PUT-side field, but the registry's GET answers it
  // as null (live finding 2026-12-08, image sha-968ae70) and exposes the
  // executor address as `proxy_pass_url` instead. Without that fallback every
  // GET-merge-PUT still sends the gateway display url and dies on
  // `SelfLoopBackendError` (500) — the same silent fleet_post failure, one
  // field later.
  const raw = [entry.proxy_target_url, entry.proxy_pass_url]
    .find((v) => typeof v === "string" && v.trim());
  const backend = raw ? raw.trim() : "";
  if (!backend) return entry;
  return { ...entry, url: backend, is_proxied: true, proxy_target_url: backend };
}

// Upsert: PUT the canonical path; create via POST when it does not exist yet.
async function upsert(doFetch, putPath, postPath, payload) {
  const put = await doFetch(putPath, { method: "PUT", body: JSON.stringify(payload) });
  if (put.ok) return put.json().catch(() => ({}));
  // 404 = not created yet; 422 = the registry's PUT validates a NARROWER shape
  // than its own GET returns (the GET-expanded entry carries proxy fields PUT
  // rejects — live finding 2026-10-07, model_attributes_type), so a GET-merge-PUT
  // like setAgentPaused's lands here. Both recover via the create-side register
  // twin — the same ladder the service-config write path already rides. 401/403
  // (auth) and other statuses still throw, never masked as a shape problem.
  if (put.status === 404 || put.status === 422) return registryCall(doFetch, "POST", postPath, payload);
  const detail = await put.json().catch(() => ({}));
  throw Object.assign(
    new Error(`registry PUT ${putPath} failed (${put.status}): ${JSON.stringify(detail).slice(0, 400)}`),
    { status: 502 },
  );
}

// Paginated list read (registry-list-completeness). The registry defaults to
// limit=20 and reports {total_count, has_next}; one page is NOT the full set.
// Returns every entry, and logs a read that cannot complete instead of
// passing a prefix off as whole.
const LIST_PAGE_LIMIT = 500;
const LIST_MAX_PAGES = 100;

async function listAllPages(doFetch, path, { log = console } = {}) {
  const items = [];
  let offset = 0;
  let complete = false;
  let reportedTotal = null;
  const seenFirst = new Set();
  for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
    // Deliberately NOT registryCall: a bare doFetch(path) keeps the wire shape
    // of the old single-page read (fetch defaults to GET; stubs and older
    // registries key on the methodless form).
    const res = await doFetch(`${path}?limit=${LIST_PAGE_LIMIT}&offset=${offset}`);
    if (!res.ok) throw new Error(`registry GET ${path} failed (${res.status})`);
    const doc = await res.json().catch(() => ({}));
    const rows = Array.isArray(doc) ? doc : (doc?.agents ?? doc?.servers ?? doc?.skills ?? doc?.items ?? []);
    const firstPath = rows.length ? (rows[0]?.path ?? rows[0]?.name ?? null) : null;
    if (page > 0 && firstPath !== null && seenFirst.has(firstPath)) break;
    if (firstPath !== null) seenFirst.add(firstPath);
    items.push(...rows);
    const total = Number.isFinite(Number(doc?.total_count)) ? Number(doc.total_count) : null;
    if (total !== null) reportedTotal = total;
    const hasNext =
      typeof doc?.has_next === "boolean"
        ? doc.has_next
        : total !== null
          ? items.length < total
          : rows.length >= LIST_PAGE_LIMIT;
    if (!hasNext) {
      complete = true;
      break;
    }
    if (rows.length === 0) break;
    const nextOffset = offset + rows.length;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }
  if (!complete) {
    log.warn?.(
      `[agent-serving] ${path}: truncated read — retrieved ${items.length} of ${reportedTotal ?? "?"} entries`,
    );
  }
  return items;
}

export function listServingAgents(manifest) {
  return (manifest?.agents ?? []).filter((a) => a?.serving !== undefined);
}

// ── Service config resolution (agent-service-config D1) ─────────────────────
// One precedence definition, every enforcement point (descriptor compose,
// config write route, upgrade re-resolution): a request-level override wins
// (its `undefined` = not given this request), then the deployment's preserved
// config_overrides, then the serving declaration. Explicit nulls clear:
// rhythm null = no rhythm at all; budget/model null = back to the declared
// default. Nulls are still RECORDED in config_overrides — a reset is a pin
// (the display layer distinguishes), but resolution treats it as cleared.
export function resolveServiceConfig({ serving = {}, overrides = {}, rhythmOverride, budgetOverride, modelOverride, packRuntimeProfile, profileOverride } = {}) {
  const has = (key) => Object.hasOwn(overrides ?? {}, key);
  const rhythm =
    rhythmOverride !== undefined
      ? rhythmOverride
      : has("rhythm")
        ? overrides.rhythm
        : (serving.rhythm ?? null);
  const declaredBudget = serving.budget?.turnMinutes ?? null;
  const budgetMinutes =
    budgetOverride != null
      ? budgetOverride
      : has("budgetMinutes")
        ? (overrides.budgetMinutes ?? declaredBudget)
        : declaredBudget;
  const model =
    modelOverride !== undefined
      ? modelOverride
      : has("model")
        ? (overrides.model ?? serving.model ?? null)
        : (serving.model ?? null);
  // Runtime profile tier (runtime-profile-tier D2): deploy override → agent
  // declaration → pack default → `standard`. A stored explicit null clears
  // back down the ladder. Source rides alongside so the read face can say
  // whether the effective tier came from a declaration, a deployer override,
  // or the built-in default.
  let runtimeProfile;
  let runtimeProfileSource;
  if (profileOverride !== undefined) {
    runtimeProfile = profileOverride ?? "standard";
    runtimeProfileSource = "deploy";
  } else if (has("runtimeProfile") && overrides.runtimeProfile != null) {
    runtimeProfile = overrides.runtimeProfile;
    runtimeProfileSource = "deploy";
  } else if (serving.runtimeProfile) {
    runtimeProfile = serving.runtimeProfile;
    runtimeProfileSource = "agent";
  } else if (packRuntimeProfile) {
    runtimeProfile = packRuntimeProfile;
    runtimeProfileSource = "pack";
  } else {
    runtimeProfile = "standard";
    runtimeProfileSource = "standard";
  }
  return { rhythm: rhythm ?? null, budgetMinutes, model, runtimeProfile, runtimeProfileSource };
}

// The role's effective skill subset: its declaration, else the whole pack's.
//
// 返回数组是为了既有三处调用（skillPaths / 部署描述符 / 物化路径）不必改签名，
// 但它**会静默丢弃解析不到的声明**——一个能力无声消失。需要知道「少了什么」
// 的调用方用 roleSkillReport()（capability-layer 引入），它给出 resolved 与
// unresolved 两段并带原因。两函数共用同一份解析，不各写一遍。
function roleSkills(manifest, agent) {
  return roleSkillReport(manifest, agent).resolved;
}

/**
 * @returns {{resolved: Array, unresolved: Array<{name, reason}>, declared: boolean}}
 * reason 取闭集：not-declared（pack 与角色都没有）/ not-visible（存在但不可见）。
 */
export function roleSkillReport(manifest, agent) {
  const packSkills = Array.isArray(manifest?.skills) ? manifest.skills : [];
  const byName = new Map(packSkills.filter((s) => s?.name).map((s) => [s.name, s]));
  const declared = agent?.resources?.skills;
  if (!Array.isArray(declared)) return { resolved: packSkills, unresolved: [], declared: false };

  const resolved = [];
  const unresolved = [];
  const lineage = agent?.resources?.lineage?.skills ?? null;
  for (const name of declared) {
    const own = byName.get(name);
    if (own) { resolved.push(own); continue; }
    // 扩展条目（capability-layer）：pack 没有、但声明里带了出处。
    // 它没有正文与描述可返回，只能如实给一个最小条目——正文在角色自己的
    // 物化根里，不在 pack 里，这里不假装知道。
    if (lineage && lineage[name]) { resolved.push({ name, description: null, content: null, _extension: true }); continue; }
    unresolved.push({ name, reason: "not-declared" });
  }
  return { resolved, unresolved, declared: true };
}

function roleMcp(manifest, agent) {
  const declared = agent?.resources?.mcpServers;
  if (Array.isArray(declared)) {
    const byName = new Map((manifest.mcpServers ?? []).map((m) => [m.registryName, m]));
    return declared.map((name) => byName.get(name)?.registryName ?? name);
  }
  return (manifest.mcpServers ?? []).map((m) => m.registryName);
}

// Compose the AgentCard fields for the registry entry: manual card fields
// override; absent fields derive from the role's display identity. v1 always
// streams (the adapter implements message/stream), so streaming is forced on.
export function composeAgentCard(manifest, agent) {
  const card = agent.serving?.card ?? {};
  const tags = [...new Set([...(manifest.tags ?? []), ...(agent.tags ?? [])])].slice(0, 10);
  return {
    name: card.name ?? agent.name,
    description: card.description ?? `${manifest.name} · ${manifest.description || agent.name}`,
    tags,
    capabilities: { streaming: true, ...(card.capabilities ?? {}) },
    skills: card.skills ?? [],
    // Sample prompts ride verbatim when declared (add-agent-card-examples);
    // absent keeps the card shape byte-identical to the pre-change form.
    ...(Array.isArray(card.examples) && card.examples.length > 0 ? { examples: card.examples } : {}),
  };
}

// Named notification channels are administrator-bound rows (bot_channels); the
// deployer may only reference one. The rule is the channel admin route's own
// (server/routes/bots.js) — same shape definition, two enforcement points.
export const NOTIFY_CHANNEL_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// The small deployment descriptor the runner materializes from (metadata).
// `rhythmOverride` (add-agent-residency D7): the deployer's rhythm override —
// effective immediately, the manifest default ignored when present. `null`
// means "clear back to none", `undefined` means "no override given".
// `budgetOverride` (add-serving-budgets D2): the deployer's per-agent turn
// budget in minutes — the contract's declaration ignored when present; `null`
// means "clear back to the contract (else absent)", `undefined` means "no
// override given".
// `modelOverride` (agent-service-config / ADR-0019): the deployer's per-agent
// model — resolved precedence 部署者覆盖 → contract declaration → runner
// default; `null` clears back to the contract (else runner default).
// `configOverrides` (agent-service-config D1): the deployment's MERGED sparse
// override set `{ rhythm?, budgetMinutes?, model? }` — the 服务配置 truth
// source. Recorded verbatim (explicit nulls included: a pin is a pin even
// when it equals today's default); every upgrade re-resolves the effective
// fields from THIS object × the new version's serving declarations, so
// covered dimensions survive and uncovered ones follow the new default.
// `notifyChannel` (add-agent-notifications D2): the deployer's notification
// channel binding for this agent — a string binds, `null`/`undefined` leave
// the field absent (unbound / explicitly unbound; the deploy route resolves
// the omitted-means-keep semantics before calling here).
// `workspace` (facet-mcp-foundation-v1 3.1): the contract's data-workspace
// declaration — the runner materializes a private `<home>/data` volume for it
// (SQLite and other GB-scale durable data, separate from the state files) and
// exports AGENT_DATA_DIR (+ AGENT_DATA_QUOTA_MB when quotaMb is declared) to
// the child. Emitted only when enabled — absent keeps the legacy layout.
// The pack's pure-declaration modules, keyed so the descriptor spreads straight
// in. Only non-empty sets ride: a pack declaring none produces `{}`, so the
// descriptor is byte-identical to the pre-capability shape.
function declarativeModules(manifest) {
  const out = {};
  for (const kind of ["instructions", "commands", "rules", "subagents"]) {
    const v = manifest?.[kind];
    if (Array.isArray(v) && v.length > 0) out[kind] = v;
  }
  return out;
}

// ── Shared-disk declaration: which one drives the member's disk ─────────────
// openspec:shared-agent-workspace「舰队级共享盘声明必须被运行域存储并被运行时
// 消费」. Two declarations can put a member on a shared disk:
//   · fleet-level  `fleets.workspace = {root, members}` — the team's disk, stored
//     in the run domain so the runtime (not just the supply UI) can read it;
//   · agent-level  `serving.workspace.shared = {root, tenant?, unit?}` — this
//     role's own disk, more specific.
// Both declared and inconsistent: the agent-level one WINS, and the composed
// record names the winner (`workspaceSource`) — never a silent pick, never a
// second declaration the deployer has to repeat per agent.
// Pure on purpose: no descriptor, no DB, no env — every composition scenario of
// the spec (fleet drives / agent overrides / neither declared) is decided here
// alone, including the rule that an agent-level declaration only counts when
// that role opted into a workspace at all (`enabled` is the sole trigger).
export const SHARED_WORKSPACE_SOURCE = Object.freeze({ AGENT: "agent", FLEET: "fleet" });

// The ONE tenant normalization both claim paths must agree on: the turn path
// derives `fleet.ownerEmail` as trim+lower (server/fleet-shared-workspace.js),
// so a runner that skipped either step would claim in a different lease
// namespace on the same disk. Kept here (not in each caller) because every
// composeDescriptor caller used to re-implement it — or forget to.
export function normalizeWorkspaceTenant(value) {
  return String(value ?? "").trim().toLowerCase();
}

// The LEASE KEY (`unit`) of a disk: the claim lives at
// `/v1/tenants/<tenant>/claim/<unit>` (fd-workspace-mcp). A unit names a DISK, so
// every writer of one directory must be able to derive the same key from the
// declaration alone — that is the whole fence. Two rules that broke it:
//   · the key came from the AGENT (`descriptor.agentId || agentKey`, the
//     agent-runner fallback): two members of one team writing one root claimed two
//     units and each held "a lock" nobody else could see — concurrent writes with
//     no mutual exclusion;
//   · the key came from the FLEET ID: right for a fleet, but a desktop seat loads
//     the declaration without an id and falls back to the constant "fleet", which
//     merges every team's disk onto ONE key (two unrelated disks serialize on it).
// Nothing about the agent (id, home, key) or about who else is deployed may enter
// this function: `path.resolve` makes "…/shared" and "…/shared/" one disk, and the
// digest keeps the key fixed-width and path-safe for the service URL.
export function deriveSharedWorkspaceUnit(root) {
  const resolved = path.resolve(String(root ?? "").trim());
  return `ws-${crypto.createHash("sha256").update(resolved).digest("hex").slice(0, 16)}`;
}

// `fleetId` stays in the signature because every caller passes it, but it no
// longer decides anything: a lease key that carries an identity puts two locks
// on one disk (see the `unit` derivation below). Kept — not deleted — so the
// callers keep compiling while the key becomes a function of the disk alone.
export function resolveSharedWorkspace({ fleetWorkspace = null, fleetId = null, fleetTenant = null, agentWorkspace = null } = {}) {
  // A root is the disk's NAME: whitespace around it is not part of the name (the
  // write face, `normalizeFleetWorkspace`, already trims), and a root that is
  // only whitespace is not a declaration at all. Without the trim, `"   "` would
  // pass the truthiness test below and `agent-runner/compose.js` — whose only
  // guard is `if (root)` — would materialize a directory literally named three
  // spaces: a disk nobody can name, and a member written where no peer looks.
  const rawFleetRoot = fleetWorkspace && typeof fleetWorkspace === "object" ? fleetWorkspace.root : null;
  const fleetRoot = typeof rawFleetRoot === "string" ? rawFleetRoot.trim() : "";
  // Tenant is a COMPOSITION-TIME derivation, never part of the stored
  // declaration (the fleet row keeps `{root, members}` only). The fleet OWNER
  // is the derivation the turn path claims under, so it out-ranks any tenant
  // left inside the row: a stale value must not fork the lease namespace.
  // The declared tenant remains only as the legacy fallback for callers that
  // cannot name the owner. Empty stays empty — the runner refuses rather than
  // inventing a tenant to claim under, which is what the turn path does too.
  const tenant =
    normalizeWorkspaceTenant(fleetTenant) ||
    normalizeWorkspaceTenant(fleetWorkspace && typeof fleetWorkspace === "object" ? fleetWorkspace.tenant : null);
  // The lease key is the DISK's name at EVERY path (the agent arm below, the
  // runner's fallbacks and the cell turn path all derive it from the root).
  // It used to key on the FLEET ID here — an identity, not a disk: two fleets
  // of one owner pointing at one org disk claimed `fleet_A` / `fleet_B`, and a
  // desktop seat (no id) fell back to the constant "fleet". It then honored a
  // hand-written `unit` in old rows, while the SAME row's cell turn path
  // (`resolveTurnFleetWorkspace`) derived from the root — two invisible locks
  // on one directory. `unit` is an internal lease key, never a declaration
  // field: every writer must reach the same key from the declaration alone.
  const fleet =
    fleetRoot
      ? {
          root: fleetRoot,
          tenant,
          unit: deriveSharedWorkspaceUnit(fleetRoot),
        }
      : null;
  const agentShared = agentWorkspace?.enabled === true ? agentWorkspace.shared : null;
  // Only a well-formed object with a non-empty (post-trim) string root is a
  // declaration: a half-valid shape is dropped here rather than propagated, so
  // the runner never materializes a disk nobody named. Same trim rule as the
  // fleet-level root above — one shape contract, both declaration levels.
  const agentRoot = agentShared && typeof agentShared === "object" && typeof agentShared.root === "string" ? agentShared.root.trim() : "";
  if (agentRoot) {
    // The unit (lease key) is the DISK's name, never the agent's: a member that
    // points at the fleet's own root must claim under the fleet's unit (the same
    // key its teammates and the turn path use), and a disk of its own must claim
    // under a key derived from that root — never `descriptor.agentId`, which is
    // how two members of one team ended up holding two locks on one directory.
    const sameDiskAsFleet = Boolean(fleetRoot) && path.resolve(agentRoot) === path.resolve(fleetRoot);
    // A deployer-typed `unit` is NOT a declaration: it used to be honored here
    // while the fleet arm and the cell turn path derive the key from the disk,
    // so one root ended up with two locks (`hand-written-unit` vs `ws-<hash>`).
    // The key is a function of the disk alone at every level / every path.
    const unit = sameDiskAsFleet && fleet ? fleet.unit : deriveSharedWorkspaceUnit(agentRoot);
    return {
      shared: {
        root: agentRoot,
        // The tenant is the lease NAMESPACE, not a label: `.../tenants/<tenant>/claim/...`.
        // An agent-level declaration is typed by a deployer, so the same owner
        // arrives as "Owner@Example.COM" here and as the derived (trim+lower)
        // fleet owner on the turn path. Passing it through verbatim would put
        // two members on ONE disk in two namespaces that never see each other's
        // claim. Same single rule (`normalizeWorkspaceTenant`) as the fleet arm
        // above; blank stays blank so the runner still refuses it.
        ...(typeof agentShared.tenant === "string" ? { tenant: normalizeWorkspaceTenant(agentShared.tenant) } : {}),
        unit,
      },
      source: SHARED_WORKSPACE_SOURCE.AGENT,
    };
  }
  return fleet ? { shared: fleet, source: SHARED_WORKSPACE_SOURCE.FLEET } : null;
}

export function composeDescriptor({ packId, version, manifest, agent, skillPaths, rhythmOverride, budgetOverride, modelOverride, configOverrides, notifyChannel, billingKeyRef, secretRefs, connectorBindings = null, runnerId = null, portOverride = null, harness, desktopSeat = false, registryPath = null, deployerEmail = null, preservedHarness = null, fleetWorkspace = null, fleetId = null, fleetTenant = null }) {
  const paths = skillPaths ?? roleSkills(manifest, agent).map((s) => `packs/${packId}/${s.name}`);
  // Tool allowlists (add-mcp-tool-scoping D6): the role's effective per-server
  // allowlists ride the descriptor — bounded small (PACK_LIMITS: ≤5 servers ×
  // ≤64 leaf names), so the "no size blowups" rule (design D3) holds while the
  // runner's private homes filter tools with the SAME definition the cell's
  // deriveScope uses (lib/pack-manifest.js effectiveMcpTools).
  const mcpTools = effectiveMcpTools(manifest, agent);
  const descriptor = {
    protocol: "a2a",
    packId,
    packVersion: version,
    agentId: agent.id,
    agentName: agent.name,
    persona: agent.persona,
    skills: paths,
    mcpServers: roleMcp(manifest, agent),
    ...(Object.keys(mcpTools).length ? { mcpTools } : {}),
    // Declarative modules (harness-library-modules §6): the four pure-declaration
    // kinds ride the descriptor so an ACP deployment materializes them where its
    // harness reads them. Absent when the pack declares none — the descriptor
    // then has exactly the shape it had before, which is what §3.4 pins.
    ...(declarativeModules(manifest)),
    // Public-face declaration (fix-serving-public-facing D1): a pack that
    // declares `publicFacing: true` faces VISITORS. The cell path has always
    // honored this (dsh-profile's PUBLIC_FACING_DENIED_TOOLS + the public-only
    // MCP keep list), but the a2a deploy path never carried the flag to the
    // runner at all — so a deployed customer agent booted with the FULL
    // internal tool face (fleet dispatch, fleet-architect, owner memory) while
    // the pack advertised itself as customer-facing. The descriptor is the
    // only channel the runner has; without this field compose.js cannot apply
    // the deny list it already imports.
    ...(manifest.publicFacing === true ? { public_facing: true } : {}),
    // Fleet assignment (add-runner-fleet-sharding D1): routes the hosting
    // filter; absent = the default runner's slice (legacy behavior).
    ...(runnerId ? { runner_id: runnerId } : {}),
    // Desktop seat placement (add-desktop-fleet-runner ③): distribution-only
    // — the entry's A2A origin is a loopback placeholder (home NAT), and the
    // cloud scheduler never re-points seat-tagged entries.
    ...(desktopSeat ? { desktop_seat: true } : {}),
    // Collision-avoided port (add-port-collision-avoidance): present only
    // when the hash slot was taken; the runner binds exactly this.
    ...(portOverride != null ? { port_override: portOverride } : {}),
    // The registry path rides the descriptor (add-deploy-tenancy): the
    // matters plane resolves the deployment by PATH (unique across
    // deployers), not by (pack, agent) which tenancy makes ambiguous.
    ...(registryPath ? { agent_path: registryPath } : {}),
  };
  // The three effective dimensions resolve through ONE precedence function —
  // request override → preserved config_overrides → serving declaration —
  // shared with the config write route and every upgrade re-resolution.
  const resolved = resolveServiceConfig({
    serving: agent.serving ?? {},
    overrides: configOverrides,
    rhythmOverride,
    budgetOverride,
    modelOverride,
    packRuntimeProfile: manifest?.serving?.runtimeProfile,
  });
  // Harness selection (add-harness-adapter D5 + preserve-harness-on-redeploy):
  // three-state: undefined = absent (use preserved), null = explicit clear,
  // string = deployer choice. Precedence: request → preserved → serving → null.
  // The preserved harness is the deployer's last choice from metadata.harness
  // (readExistingDeploymentState). Explicit null clears back to the serving
  // declaration (or nothing).
  const effectiveHarness =
    harness !== undefined
      ? (harness === null
          ? (typeof agent.serving?.harness === "string" && agent.serving.harness ? agent.serving.harness : null)
          : harness)
      : (preservedHarness
          ? preservedHarness
          : (typeof agent.serving?.harness === "string" && agent.serving.harness ? agent.serving.harness : null));
  if (effectiveHarness) descriptor.harness = effectiveHarness;
  // Tool-face tier (add-serving-tool-face): the contract's DECLARED built-in
  // tool reduction. Emitted only when declared — absent keeps the descriptor
  // byte-identical to the pre-key shape (the full face applies).
  if (agent.serving?.toolFace) descriptor.tool_face = agent.serving.toolFace;
  // Per-role built-in tool face (acp-readonly-role-tool-face): the role's
  // `resources.toolFace` declaration — a DIFFERENT axis from `tool_face` above
  // (serving's full/chat reduction) — rides the descriptor so the ACP
  // materializer can write the harness permission face. Emitted only when
  // declared: absent keeps the descriptor byte-identical and the legacy
  // (unrestricted) face applies.
  if (agent.resources?.toolFace) descriptor.toolFace = agent.resources.toolFace;
  if (resolved.rhythm) descriptor.effective_rhythm = resolved.rhythm;
  // Notification binding: the channel NAME only — the destination lives in the
  // platform's admin-managed channel table, and the runner forwards addressed
  // to this name. Absent = the deployment can be asked to notify nobody yet.
  if (notifyChannel != null) descriptor.notify_channel = notifyChannel;
  // Effective turn budget: pure duration, never runtime configuration.
  if (resolved.budgetMinutes != null) descriptor.effective_budget_minutes = resolved.budgetMinutes;
  // Effective model (ADR-0019): the choice itself was lane-validated at the
  // write surface, never here.
  if (resolved.model) descriptor.effective_model = resolved.model;
  // Runtime profile tier (runtime-profile-tier): the resolved tier + its
  // source ride the descriptor so the runner materializes the right shape and
  // the read face can show "declared / deploy override". The all-silent case
  // resolves to `standard` with source `standard` and emits NO extra keys —
  // the descriptor keeps its pre-change shape byte-identical.
  if (resolved.runtimeProfileSource !== "standard") {
    descriptor.runtime_profile = resolved.runtimeProfile;
    descriptor.runtime_profile_source = resolved.runtimeProfileSource;
  }
  // The merged override set (D1) — the config surface's truth source. Empty
  // set omitted: entries without deployer choices keep the legacy shape.
  if (configOverrides != null && Object.keys(configOverrides).length > 0) descriptor.config_overrides = configOverrides;
  // Billing key REFERENCE only (add-agent-platform-ops): the value lives in
  // the platform's store and reaches the runner over the authenticated
  // internal route — the registry never sees a secret.
  if (billingKeyRef != null) descriptor.billing_key_ref = billingKeyRef;
  // Deployer identity (add-acp-input-request-owner): runner-carried harnesses
  // have no per-user profile, so owner-scoped tools (input-request's
  // x-input-request-owner) need to know whose card this is. The value comes
  // from the deploy action's AUTHORIZATION context (never a request field) and
  // emitted only when present — an entry deployed before this key existed
  // keeps its exact shape, and the runner's deployment-level fallback applies.
  const deployer = typeof deployerEmail === "string" ? deployerEmail.trim().toLowerCase() : "";
  if (deployer) descriptor.deployer_email = deployer;
  // Deployment secrets (add-deployment-secrets D2): the same discipline —
  // per-name opaque references only, values stay platform-side.
  if (secretRefs != null && Object.keys(secretRefs).length > 0) descriptor.secret_refs = secretRefs;
  // Deployment-scoped connector bindings (add-deployment-binding-grant 3.x): a
  // served agent has no session, so the token minted at deploy time reaches it
  // as a deployment secret. The descriptor carries the REFERENCE and the row it
  // stands for — never the token (same discipline as secret_refs).
  if (Array.isArray(connectorBindings) && connectorBindings.length > 0) {
    descriptor.connector_bindings = connectorBindings.map((row) => ({
      // The declaration's own key (add-served-agent-connector-access D2): a
      // mediated call names the binding the AGENT asked for, and this is the
      // only name that survives from the manifest to the serving plane.
      ...(typeof row.key === "string" && row.key ? { key: row.key } : {}),
      serverName: row.serverName,
      url: row.url,
      // The secret's NAME, not its reference: the reference already rides
      // descriptor.secret_refs (the runner fetches by that map), so the row
      // only needs to say which fetched value authenticates this server.
      secretName: row.secretName,
    }));
  }
  // Data workspace (facet-mcp-foundation-v1 3.1): the effective declaration
  // only — enabled is the sole trigger (the runner re-checks before it
  // materializes anything); a malformed quotaMb is dropped here rather than
  // propagated, so the registry never carries a half-valid bound.
  const workspace = agent.serving?.workspace;
  // Fleet-level shared disk (land-fleet-workspace-on-run-domain 2.2, landed as
  // openspec:shared-agent-workspace): the fleet's `{root}` is the declaration
  // every member of the team converges on, carried on the run domain's fleet row
  // so a from-template cast needs no per-agent restatement. Precedence lives in
  // resolveSharedWorkspace — agent-level (more specific) wins — and the composed
  // record says which one drove the disk (`workspaceSource`) so the read face
  // can tell, rather than silently picking a side.
  // The agent-level shared declaration only counts when this role opted into a
  // workspace at all (`enabled` stays the sole trigger) — that rule lives in
  // resolveSharedWorkspace, so the fleet's declaration is what turns the shared
  // disk on for a member that declared no workspace of its own.
  const sharedDecl = resolveSharedWorkspace({ fleetWorkspace, fleetId, fleetTenant, agentWorkspace: workspace });
  if (workspace?.enabled === true) {
    descriptor.workspace = { enabled: true };
    if (Number.isInteger(workspace.quotaMb) && workspace.quotaMb > 0) descriptor.workspace.quotaMb = workspace.quotaMb;
    // Shared workspace (openspec: shared-agent-workspace): carry the shared
    // { root, tenant, unit } so the runner places members on that disk and
    // bills its storage (meter-hosted-workspace-disk).
    if (sharedDecl) {
      descriptor.workspace.shared = sharedDecl.shared;
      descriptor.workspace.workspaceSource = sharedDecl.source;
    }
  } else if (sharedDecl) {
    // Fleet declares a disk, agent opt-in absent: the fleet declaration turns
    // the shared workspace on (the runner's only trigger is `enabled`).
    descriptor.workspace = { enabled: true, shared: sharedDecl.shared, workspaceSource: sharedDecl.source };
  }
  // Legacy alias (pre-contract field name): descriptors used to say
  // `sharedSource` and existing callers assert it. Same value, one source of
  // truth — drop the alias once those callers read `workspaceSource`.
  if (descriptor.workspace?.workspaceSource) descriptor.workspace.sharedSource = descriptor.workspace.workspaceSource;
  // Facade identification (add-principal-facade): when this role is the
  // pack's declared reception, the descriptor carries the marker + billing
  // stance for the discovery faces (wanxing catalog/card read it from the
  // registry entry's metadata). Attribution is deployment bookkeeping
  // (deployed_by) — never a manifest claim.
  if (manifest.facade?.reception === agent.id) {
    descriptor.facade = { stance: manifest.facade.stance ?? "hosted" };
  }
  // 团队编制事实（openspec: team-derivation 3.2）。
  //
  // 与 `facade` 同一条通路：discovery 面（万星公开目录、agent 详情页）从 registry
  // entry 的 metadata 读它。携带的是**摘要**，不是完整 roster——D3 的「不许体积
  // 膨胀」在这里同样适用：一个 6 岗模板的 roster 含 persona 片段会撑大每一条
  // agent entry，而 discovery 面要的只是「这支队有几岗、每岗报哪几个数」。
  //
  // 完整 roster 在 `GET /api/packs/:id` 的 `team` 键里（详情面用）。两处同源
  // （都来自 manifest 的 fleet.members），但粒度不同、消费者不同。
  const posts = Array.isArray(manifest.fleet?.members) ? manifest.fleet.members : [];
  if (posts.length > 0) {
    descriptor.team = {
      postCount: posts.length,
      // 槽位键是契约（报数按它对账），岗位标题是展示——这里只带键与 ref。
      posts: posts.map((m) => ({
        ref: typeof m?.ref === "string" ? m.ref : null,
        kpiSlots: Array.isArray(m?.kpiSlots)
          ? m.kpiSlots.map((k) => k?.key).filter((k) => typeof k === "string")
          : [],
      })),
    };
  }
  // Fleet formation flag (openspec: unify-pillar-surfaces D8 / 4.4).
  //
  // The machine face needs to tell THREE states apart when it renders the
  // dashboard paragraph: a pack that declares a team console, a team-capable
  // pack with no console, and a pack that is one agent and nothing else. The
  // last one can only be stated if the face knows the pack carries no
  // formation — which is why this is a boolean fact and not merely the absence
  // of `team`.
  //
  // Set whenever the manifest declares a fleet AT ALL, not only when members
  // parse: `fleet: {…}` with an empty members list is still a formation
  // declaration. Absent key ⇒ the consumer reads "no formation declared".
  if (manifest.fleet && typeof manifest.fleet === "object") {
    descriptor.fleet = true;
  }
  return descriptor;
}

// ── Service config write-time validation (agent-service-config D2) ──────────
// One shape definition, two enforcement points (deploy route + config write
// route), the way validateRhythm is shared. A model choice is legal only
// inside BOTH the deployment key's authorized lanes (sub2api group binding,
// fetched live) and the contract's optional whitelist. Returns the error
// string or null — refusals name the violated constraint, never mutate.
export function modelChoiceError({ model, whitelist, lanes, roster = null }) {
  if (whitelist && !whitelist.includes(model)) {
    return `model '${model}' is not in the pack's serving.modelWhitelist`;
  }
  if (lanes != null && !lanes.includes(model)) {
    return `model '${model}' is not authorized on the deployment key's billing lanes`;
  }
  // Runner roster (add-deploy-roster-gate): lanes authorize the KEY; the
  // roster is what the hosting runner's dsh tree can actually resolve. A
  // lane-passing, roster-absent model fails silently in the child (provider
  // resolution error → empty answer → a billed turn that returned nothing).
  // null/undefined = roster unknowable (older runner, no heartbeat field) —
  // degrade open like an unknown lane set; an empty list is a KNOWN-empty
  // roster and refuses every choice.
  if (roster != null && !roster.includes(model)) {
    return `model '${model}' is not in the hosting runner's model roster (available: ${roster.join(", ")})`;
  }
  return null;
}

// Pause/resume a deployed agent (add-agent-residency D5): the registry entry's
// metadata is the single source of truth — the runner polls it (the same ≤5min
// propagation plane as deploy) and answers callers with an explicit paused
// error. GET-merge-PUT so the write carries whatever else the entry holds;
// the registry has no partial-metadata endpoint in the versions we run.
export async function setAgentPaused({ registryUrl, token, fetchImpl, agentPath, paused }) {
  const doFetch = pick(fetchImpl, registryUrl, token);
  const res = await doFetch(`/api/agents${agentPath}`);
  if (!res.ok) {
    throw Object.assign(new Error(`registry GET ${agentPath} failed (${res.status})`), { status: 502 });
  }
  const entry = await res.json();
  if (!entry || typeof entry !== "object") {
    throw Object.assign(new Error(`registry entry ${agentPath} unreadable`), { status: 502 });
  }
  entry.metadata = { ...(entry.metadata ?? {}), paused: paused === true };
  if (!paused) delete entry.metadata.paused;
  await upsert(doFetch, `/api/agents${agentPath}`, "/api/agents/register", writableEntryPayload(entry));
  return { agentPath, paused: paused === true };
}

// Write/clear fleet attribution coordinates on an agent's registry metadata
// (give-acp-members-fleet-attribution 1.1/1.2). The runner reads
// `entry.metadata.fleet_post` at spawn and writes the three headers into
// fleet bridge rows — without it an ACP post's report_status falls back to
// "the single in-flight turn" attribution. Null clears: a member no longer
// in any fleet (reassignment/dissolve) must not keep stale coordinates.
export async function setAgentFleetPost({ registryUrl, token, fetchImpl, agentPath, fleetPost }) {
  const doFetch = pick(fetchImpl, registryUrl, token);
  const res = await doFetch(`/api/agents${agentPath}`);
  if (!res.ok) {
    throw Object.assign(new Error(`registry GET ${agentPath} failed (${res.status})`), { status: 502 });
  }
  const entry = await res.json();
  if (!entry || typeof entry !== "object") {
    throw Object.assign(new Error(`registry entry ${agentPath} unreadable`), { status: 502 });
  }
  if (fleetPost) {
    entry.metadata = { ...(entry.metadata ?? {}), fleet_post: fleetPost };
  } else {
    entry.metadata = { ...(entry.metadata ?? {}) };
    delete entry.metadata.fleet_post;
  }
  await upsert(doFetch, `/api/agents${agentPath}`, "/api/agents/register", writableEntryPayload(entry));
  return { agentPath, fleetPost: fleetPost ?? null };
}

// The deployment-scoped state the live entry already carries, or the fresh
// defaults. Two reads in one GET (agent-service-config D1): the notify
// binding AND the merged config_overrides — the descriptor is their only
// store, so a deploy that omits a dimension means KEEP (add-agent-notifications
// D2, rhythms' 省略=保留, and now the whole config surface's upgrade
// survival). 404 = no entry yet (fresh deploy → defaults); any other failure
// refuses the deploy — a binding or override silently dropped on an
// unrelated redeploy is the failure mode this read exists to prevent.
async function readExistingDeploymentState(doFetch, agentPath) {
  const res = await doFetch(`/api/agents${agentPath}`);
  if (res.status === 404) return { notifyChannel: null, configOverrides: {}, harness: null };
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw Object.assign(
      new Error(`registry GET ${agentPath} failed (${res.status}): ${JSON.stringify(detail).slice(0, 200)}`),
      { status: 502 },
    );
  }
  const entry = await res.json().catch(() => null);
  const channel = entry?.metadata?.notify_channel;
  const raw = entry?.metadata?.config_overrides;
  const configOverrides =
    raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};
  return {
    notifyChannel: typeof channel === "string" && channel ? channel : null,
    configOverrides,
    // Preserved harness (preserve-harness-on-redeploy): the deployer's last
    // choice rides metadata.harness. String = a harness was chosen; null = none.
    harness: typeof entry?.metadata?.harness === "string" ? entry.metadata.harness : null,
  };
}

// Deploy reassurance (fix-deploy-toggle-probe-race). In the registry, POST
// .../toggle?enabled=true is idempotent for the STATE (an already-enabled
// agent early-returns) but its real payload is the side effect: EVERY call
// re-probes the backend card and persists health_status, then marks nginx
// dirty — the only automatic heal, because the registry's periodic health
// loop covers MCP servers only (fork source read 2026-10-06:
// agent_routes._refresh_agent_health runs on the toggle route, not on a
// schedule). A fresh deploy's first probe lands before the runner's listener
// is up, persists "unhealthy", and sticks until a manual re-toggle — the
// -32033 that opens a new deployment. Re-fire the toggle across the runner's
// ≤5min pickup window. Best-effort, log-only, timer-unref'd: a deploy's
// response never waits on it, and a restarted gateway just loses the ladder
// (manual toggle stays the fallback, as before).
// DEPLOY_REASSURANCE_DELAYS_MS is the PRODUCTION ladder. Tests must never run
// it: `deployToRegistry` has ten direct call sites across the suites, and any
// one that forgets the `reassuranceDelays` argument silently schedules 90s/210s/
// 330s timers — which is how "author deploys a version" came to take 5.5
// minutes and then fail on its own timing (mainline 978b05088, 335360ms).
// One override point instead of ten call-site patches: set
// DEPLOY_REASSURANCE_DELAYS_MS=10,20 in the test process.
function reassuranceDelaysFromEnv() {
  const raw = process.env.DEPLOY_REASSURANCE_DELAYS_MS;
  if (!raw) return null;
  const parsed = raw
    .split(",")
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0);
  return parsed.length ? parsed : null;
}

export const DEPLOY_REASSURANCE_DELAYS_MS = Object.freeze(reassuranceDelaysFromEnv() ?? [90_000, 210_000, 330_000]);

export function scheduleDeployReassurance({ doFetch, path, delays = DEPLOY_REASSURANCE_DELAYS_MS, log = console }) {
  for (const delay of delays) {
    const timer = setTimeout(async () => {
      const label = `+${Math.round(delay / 1000)}s`;
      try {
        const res = await doFetch(`/api/agents${path}/toggle?enabled=true`, { method: "POST" });
        if (!res?.ok) throw new Error(`HTTP ${res?.status}`);
        log.log?.(`[agent-serving] ${path} deploy reassurance re-toggle ok (${label})`);
      } catch (e) {
        log.warn?.(`[agent-serving] ${path} deploy reassurance re-toggle failed (${label}): ${e.message}`);
      }
    }, delay);
    timer.unref?.(); // never hold a process (or a test runner) open for reassurance
  }
}

export async function deployToRegistry({
  packId,
  version,
  manifest,
  runnerBaseUrl,
  packsPublicBase,
  // Private-pack deploy support: signs a pack+version+skill-bound token onto
  // skill_md_url so the registry's anonymous validation fetch is admitted
  // without opening the body to anonymous readers. Absent ⇒ legacy URL.
  skillTokenSecret = "",
  registryUrl,
  token,
  fetchImpl,
  rhythmOverrides = {},
  budgetOverrides = {},
  modelOverrides = {},
  // Harness selection (add-harness-adapter D5): per-agent harness NAME
  // overrides, deploy-time only (a redeploy that omits one falls back to the
  // role's serving declaration — harness is not deployment state, it is a
  // composition input; the runner's allowlist resolves the name).
  harnessOverrides = {},
  notifyChannels = {},
  billingKeys = {},
  secretRefs = {},
  // agentId → [{serverName,url,secretRef}] (add-deployment-binding-grant 3.x)
  connectorBindings = {},
  // Fleet host map (fix-fleet-host-occupancy): runner id → backend hostname,
  // plus the default (untagged) runner's hostname — occupancy is grouped by
  // physical host, not by tag. Unset = the legacy tag-based behavior.
  fleetHostsByRunnerId = null,
  defaultRunnerHost = null,
  // Deploy tenancy (add-deploy-tenancy D1): a suffix appended to every
  // agent's registry path (/packs/<id>/<agent><suffix>) — the deployer
  // segment for non-author deploys. Null = the legacy unsuffixed path
  // (author deploys and all pre-tenancy entries, byte-identical).
  pathSuffix = null,
  // Agent subset selection (add-deploy-agent-selection): names the serving
  // agents this deploy composes. null/absent = every serving agent — the
  // pre-selection contract, byte for byte.
  onlyAgents = null,
  // Fleet sharding (add-runner-fleet-sharding D2): which runner this deploy is
  // assigned to, and ITS port geometry for the registered serving URL. Absent
  // runnerId = untagged (the default runner's slice) — byte-identical to the
  // single-runner era, including the default agentPortFor base/span.
  runnerId = null,
  desktopSeat = false,
  runnerPortBase = 8791,
  runnerPortSpan = 32,
  // Deployer identity (add-acp-input-request-owner): the deploying session's
  // email, from the caller's authorization context. Rides every composed
  // descriptor so runner-carried harnesses can own owner-scoped tools.
  deployerEmail = null,
  reassuranceDelays, // test seam; production uses DEPLOY_REASSURANCE_DELAYS_MS
  skillGroups = String(process.env.AGENT_SERVING_SKILL_GROUPS || "pack-deployers")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
}) {
  if (!manifest?.name || !packId || !Number.isInteger(Number(version))) {
    throw Object.assign(new Error("packId, version, and manifest are required"), { status: 400 });
  }
  if (!runnerBaseUrl) throw Object.assign(new Error("runnerBaseUrl is required (AGENT_SERVING_RUNNER_URL)"), { status: 500 });
  // The registry fetches skill_md_url ANONYMOUSLY at registration (live
  // finding 2026-09-30): pack skills need a publicly-readable raw-md URL,
  // served by the pack gateway's public route (gateway/packs.js). The same
  // body is synthesized WITH frontmatter there — the registry parses it for
  // metadata, the inline skill_md_content we also send is the storage truth.
  if (!packsPublicBase) throw Object.assign(new Error("packsPublicBase is required (AGENT_SERVING_PACKS_URL — the pack gateway's public origin)"), { status: 500 });

  const serving = listServingAgents(manifest);
  if (serving.length === 0) {
    const ids = (manifest.agents ?? []).map((a) => a?.id).filter(Boolean).join(", ") || "(no agents)";
    throw Object.assign(
      new Error(`no agent in this pack carries a serving contract — nothing to deploy (agents: ${ids})`),
      { status: 400 },
    );
  }
  // The selection resolves against the serving list itself (defense in depth:
  // callers validate, the library enforces) — an unknown id refuses the deploy
  // before any registry write.
  let deployList = serving;
  if (onlyAgents != null) {
    if (!Array.isArray(onlyAgents) || onlyAgents.length === 0) {
      throw Object.assign(new Error("onlyAgents must be a non-empty array of serving agent ids"), { status: 400 });
    }
    const byId = new Map(serving.map((a) => [a.id, a]));
    deployList = [];
    for (const id of onlyAgents) {
      const agent = byId.get(id);
      if (!agent) {
        throw Object.assign(new Error(`onlyAgents: '${id}' is not a serving agent of this pack`), { status: 400 });
      }
      deployList.push(agent);
    }
  }

  const doFetch = pick(fetchImpl, registryUrl, token);
  const deployed = [];
  // Port occupancy for this deploy's runner slice (add-port-collision-
  // avoidance): best-effort listing — a registry hiccup degrades to the pure
  // hash behavior (the pre-fleet contract) rather than failing the deploy.
  // Occupancy is per PHYSICAL BACKEND HOST (fix-fleet-host-occupancy): fleet
  // auto-placement tags new deploys with a runner id, but legacy untagged
  // agents are hosted by the SAME default runner — filtering by the tag
  // alone split one physical port space into two imaginary ones and let a
  // fresh deploy collide with a legacy listener (live 2026-10-25, K9). A row
  // shares this deploy's port space when its resolved backend host equals
  // the target host; an unknown fleet row is conservatively INCLUDED.
  const occupancyHost = new URL(runnerBaseUrl).hostname;
  const hostOfEntry = (e) => {
    const rid = e?.metadata?.runner_id ?? null;
    if (rid && fleetHostsByRunnerId) return fleetHostsByRunnerId.get(rid) ?? occupancyHost;
    return defaultRunnerHost ?? occupancyHost;
  };
  const inPortSpace = (e) => hostOfEntry(e) === occupancyHost;
  const portBase = Number.isInteger(runnerPortBase) ? runnerPortBase : 8791;
  const portSpan = Number.isInteger(runnerPortSpan) ? runnerPortSpan : 32;
  const slicePorts = new Map(); // port → path
  const sliceEntries = new Map(); // path → existing entry (override stability)
  try {
    const rows = await listAllPages(doFetch, "/api/agents");
    // Two passes, order-free (fix-occupancy-self-masking): a stale kept
    // override can claim the same port as another agent's hash slot, and a
    // single ordered pass lets whichever row sorts first MASK the live owner
    // (live 2026-10-25: the xunshu block proxied the wire analyst's port).
    // Pass 1 claims every HASH slot (stable identity); pass 2 adds override
    // slots only where still free — an override that lost its slot to a hash
    // is exactly the collision the planner must re-probe.
    for (const e of rows) {
      if (!e?.path || !inPortSpace(e)) continue;
      sliceEntries.set(e.path, e);
      if (e.metadata?.port_override != null) continue; // overrides in pass 2
      const port = resolveAgentPort(e, { base: portBase, span: portSpan });
      if (!slicePorts.has(port)) slicePorts.set(port, e.path);
    }
    for (const e of rows) {
      if (!e?.path || !inPortSpace(e)) continue;
      if (e.metadata?.port_override == null) continue;
      const port = resolveAgentPort(e, { base: portBase, span: portSpan });
      if (!slicePorts.has(port)) slicePorts.set(port, e.path);
    }
  } catch (err) {
    // Degradation must be visible (fix-runner-port-collision): a silent empty
    // occupancy map let a hash collision reach the runner as a listener bind
    // failure in production (2026-10-25, ledger §15.33). The deploy still
    // proceeds with pure hash assignment — a registry hiccup must not refuse
    // a deploy — but the lost collision detection is announced.
    console.warn(`[agent-serving] port-occupancy listing failed (${err?.message ?? err}) — collision detection degraded to pure hash for this deploy; a taken slot may surface as a runner-side listener bind failure`);
  }
  // Ring-probe the next free slot for a path whose hash slot is taken. Keeps
  // a valid existing override stable (no churn); a full span fails loudly. A
  // slot held by the path ITSELF (a redeploy's own listing row) counts as free.
  const resolvePortFor = (path, existing) =>
    planAgentPort(path, { base: portBase, span: portSpan, occupied: slicePorts, existing, runnerLabel: runnerId ?? "default" });
  // The registry stores skills under a NAME-derived path (the pack-scoped
  // path we send is advisory — live finding 2026-09-30). The descriptor must
  // reference the ACTUAL stored path, which the upsert response carries.
  const actualSkillPath = new Map();
  // Phase B register payloads: built serially (port claiming must stay
  // ordered), written concurrently after the loop (see the Promise.all below).
  const registrations = [];

  for (const agent of deployList) {
    // Skill upserts for one agent run concurrently: each is an independent
    // registry write (name-keyed), and the per-skill cost includes the
    // registry-side security scan that dominates deploy wall time when a
    // pack serves many skills. Agents stay sequential (below); only the
    // skill fan-out within one agent parallelizes.
    const skills = roleSkills(manifest, agent);
    await Promise.all(
      skills.map(async (skill) => {
      // Skills are keyed by NAME registry-wide (the pack-scoped path is
      // advisory): resolve the ACTUAL stored path by name first, so an
      // in-place upgrade PUTs the row it means to update instead of falling
      // through to POST and hitting the name conflict.
      let putPath = `/api/skills/packs/${packId}/${skill.name}`;
      try {
        const byName = await doFetch(`/api/skills/${encodeURIComponent(skill.name)}`);
        if (byName.ok) {
          const doc = await byName.json();
          // The stored path carries the /skills/ prefix; the API route adds
          // it — strip it, or the PUT targets /api/skills/skills/<name>.
          if (doc?.path) putPath = `/api/skills/${String(doc.path).replace(/^\/+skills\//, "")}`;
        }
      } catch { /* lookup miss → pack-path upsert below */ }
      const stored = await upsert(
        doFetch,
        putPath,
        "/api/skills",
        {
          path: `packs/${packId}/${skill.name}`,
          name: skill.name,
          description: skill.description,
          skill_md_url: `${String(packsPublicBase).replace(/\/+$/, "")}/api/packs/${packId}/versions/${version}/skills/${skill.name}.md${
            manifest.visibility === "private" && skillTokenSecret
              ? `?skillToken=${encodeURIComponent(signSkillToken({ packId, version, skill: skill.name, secret: skillTokenSecret }))}`
              : ""
          }`,
          // The registry's skill write contract moved to `content` (live
          // 2026-12-31: POST /api/skills rejects a row whose `content` is not
          // a non-empty string — 400 "content 必须是非空字符串" — while the
          // old `skill_md_content` key is still echoed for older registries).
          content: skill.content,
          skill_md_content: skill.content,
          visibility: "group",
          allowed_groups: skillGroups,
        },
      );
      // The descriptor carries the skill name the registry's content route
      // actually serves (GET /api/skills/<name>/content). The live registry
      // (2026-12-31) answers POST /api/skills with `{ skill: { name, ... } }`
      // and no stored path — the old pack-path fallback then 404s at the
      // runner's cold-start skill fetch (`packs/<packId>/<name>/content`).
      const storedPath = stored?.path ?? stored?.skill?.path ?? stored?.skill?.name ?? skill.name;
      actualSkillPath.set(skill.name, String(storedPath).replace(/^\/+skills\//, ""));
      }),
    );

    const path = `/packs/${packId}/${agent.id}${pathSuffix ?? ""}`;
    const card = composeAgentCard(manifest, agent);
    // Deployment-scoped state (notify binding + merged config_overrides):
    // deploy-request three-state per dimension — an explicit value binds/
    // overrides, explicit null clears, and an OMITTED dimension keeps what
    // the live entry already carries (read back here, since the descriptor
    // replaced by this deploy is its only store).
    const existingState = await readExistingDeploymentState(doFetch, path);
    const notifyChannel = Object.hasOwn(notifyChannels, agent.id)
      ? notifyChannels[agent.id]
      : existingState.notifyChannel;
    // Merge the config surface: request overrides land on top of the
    // preserved set (agent-service-config D1 — overrides are deployment
    // state, upgrades re-resolve from this object × the new manifest).
    const configOverrides = { ...existingState.configOverrides };
    if (Object.hasOwn(rhythmOverrides, agent.id)) {
      configOverrides.rhythm = rhythmOverrides[agent.id];
    }
    if (Object.hasOwn(budgetOverrides, agent.id)) {
      configOverrides.budgetMinutes = budgetOverrides[agent.id];
    }
    if (Object.hasOwn(modelOverrides, agent.id)) {
      configOverrides.model = modelOverrides[agent.id];
    }
    for (const key of Object.keys(configOverrides)) {
      if (configOverrides[key] === undefined) delete configOverrides[key];
    }
    // Resolve this agent's port against the slice occupancy (kept overrides
    // stay put; displaced hashes ring-probe; full spans fail the deploy), then
    // claim the slot so later agents of the SAME deploy cannot collide either.
    // Fresh single-entry read first (fix-stale-override-revert): the LIST
    // snapshot can lag a just-landed manual port_override (read-after-write
    // through the registry front), and planning from the stale value reverts
    // the manual fix and re-collides the slot (live 2026-10-25: a manual
    // override was reverted to the occupied hash port, so the nginx block
    // proxied ANOTHER agent's listener). The agent's own GET is authoritative
    // for the kept-override decision; on a registry hiccup the list snapshot
    // stands (same degradation posture as the occupancy map).
    let existing = sliceEntries.get(path);
    try {
      const gr = await doFetch(`/api/agents${path}`);
      if (gr.ok) {
        const live = await gr.json();
        if (live && typeof live === "object" && (live.path === path || live.id)) {
          existing = { path, metadata: live.metadata ?? existing?.metadata ?? {} };
        }
      }
    } catch { /* the list snapshot stands */ }
    const { port, override: portOverride } = resolvePortFor(path, existing);
    slicePorts.set(port, path);
    const descriptor = composeDescriptor({
      packId,
      version,
      manifest,
      agent,
      skillPaths: roleSkills(manifest, agent).map((s) => actualSkillPath.get(s.name) ?? s.name),
      desktopSeat: desktopSeat === true,
      rhythmOverride: Object.hasOwn(rhythmOverrides, agent.id)
        ? rhythmOverrides[agent.id]
        : undefined,
      budgetOverride: Object.hasOwn(budgetOverrides, agent.id)
        ? budgetOverrides[agent.id]
        : undefined,
      modelOverride: Object.hasOwn(modelOverrides, agent.id)
        ? modelOverrides[agent.id]
        : undefined,
      // Harness (add-harness-adapter D5 + preserve-harness-on-redeploy):
      // three-state: undefined = absent (use preserved from existing state),
      // null = explicit clear (falls back to serving declaration), string =
      // deployer choice. composeDescriptor resolves: request → preserved → serving.
      harness: Object.hasOwn(harnessOverrides, agent.id) ? harnessOverrides[agent.id] : undefined,
      preservedHarness: existingState.harness,
      configOverrides,
      notifyChannel: notifyChannel ?? undefined,
      billingKeyRef: Object.hasOwn(billingKeys, agent.id) ? billingKeys[agent.id] : undefined,
      secretRefs: Object.hasOwn(secretRefs, agent.id) ? secretRefs[agent.id] : undefined,
      connectorBindings: Object.hasOwn(connectorBindings, agent.id) ? connectorBindings[agent.id] : null,
      // Fleet assignment (add-runner-fleet-sharding D2): the tag routes the
      // hosting filter; absent = the default runner's slice.
      ...(runnerId ? { runnerId } : {}),
      // Collision-avoided port (add-port-collision-avoidance): stamped only
      // when the hash slot was taken — absent = the legacy hash contract.
      ...(portOverride != null ? { portOverride } : {}),
      registryPath: path,
      deployerEmail,
    });
    const origin = new URL(runnerBaseUrl); // per-agent port (see agentPortFor)
    const payload = {
      path,
      name: card.name,
      description: card.description,
      url: `${origin.protocol}//${origin.hostname}:${port}`, // one agent per origin (registry #1734)
      // The nginx agent block prefers proxy_pass_url over url for the BACKEND
      // (fix-proxy-pass-url-always): url is the gateway-FACING shape, so an
      // entry without the backend truth made the block proxy to the registry
      // itself — every proxied turn died in an auth loop (live 2026-10-25,
      // K9). Always write the backend origin; it is runner-side truth only.
      proxy_pass_url: `http://${origin.hostname}:${port}`,
      version: String(version),
      provider: { organization: "paas-pack", url: registryUrl || undefined },
      capabilities: card.capabilities,
      streaming: true,
      skills: card.skills,
      tags: card.tags,
      // Sample prompts ride the registry entry verbatim when declared
      // (add-agent-card-examples) — the catalog/card faces read entry.examples.
      ...(Array.isArray(card.examples) && card.examples.length > 0 ? { examples: card.examples } : {}),
      supported_protocol: "a2a",
      default_input_modes: ["text"],
      default_output_modes: ["text"],
      preferred_transport: "jsonrpc",
      // Private packs deploy privately on the registry (openspec:
      // pack-visibility) — discovery hides them from everyone else.
      visibility: manifest.visibility === "private" ? "private" : "public",
      metadata: descriptor,
    };
    // Registration is the deploy's dominant cost: the registry runs its
    // security scan synchronously inside the register call (a2a-scanner
    // subprocess, up to ~60s/agent — 2026-11-07 batch-6 deploys timed out at
    // exactly 120s × 3 agents). Port claiming MUST stay sequential (above),
    // but the register+toggle fan-out parallelizes: agents are independent
    // rows, and the registry scans concurrently.
    registrations.push({ path, payload, agentId: agent.id, descriptor, card });
  }

  // Phase B: register all agents concurrently, in payload order.
  const registered = await Promise.all(
    registrations.map(async ({ path, payload, agentId, descriptor, card }) => {
      await upsert(doFetch, `/api/agents${path}`, "/api/agents/register", payload);
      // The registry's registration security scan FETCHES the backend card; the
      // runner hasn't polled the new entry yet, so the scan fails and DISABLES
      // the agent (live finding 2026-09-30) — the runner's list filter would
      // then never see it (chicken-and-egg). Re-enable right after the upsert:
      // the scan's disable lands during the register call, so this wins.
      try {
        await doFetch(`/api/agents${path}/toggle?enabled=true`, { method: "POST" });
      } catch { /* keep going — the ops flow can toggle manually */ }
      // …and keep re-firing across the runner's pickup window: the immediate
      // toggle above can only probe a backend that is not listening yet
      // (scheduleDeployReassurance has the full story).
      scheduleDeployReassurance({ doFetch, path, ...(reassuranceDelays ? { delays: reassuranceDelays } : {}) });
      // harness = the effective deployed harness; null means "runner default".
      return { agentId, agentPath: path, skills: descriptor.skills, card, harness: descriptor.harness ?? null };
    }),
  );
  deployed.push(...registered);

  return {
    deployed,
    agentPath: deployed[0]?.agentPath,
    skills: [...new Set([...actualSkillPath.values()])],
    effectiveWithinSecs: EFFECTIVE_WITHIN_SECS,
  };
}
