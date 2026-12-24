// Tide topology contract (tide-v2-task-lease-acp-workers ③).
//
// The seven PERMISSION roles are not seven resident turns: runtime
// materialization collapses them into conductor / worker / gate. This module is
// the single declaration + validation of that mapping, and it pins the pack
// facts the change requires (skills, per-role tool faces, implementer harness,
// supervisor mode with zero handoffs). Validation stays pure — callers pass
// parsed manifests; `readTidePackInputs` below is the one place that touches
// disk.
//
// 第七岗 `tide-operator`（openspec: ops-break-glass-operator）: 集群运维岗。
// 2026-12-13 某节点 24h 内五次 DiskPressure，每次都靠「正好在线的会话手拨
// kubectl」止血，且 b7 代为操作后被用户指为越权——编制里没有运维岗，运维动作
// 只能落在「不是任何岗位的人」头上。该岗的输入是告警/巡检发现，输出是处置动作
// + 证据落盘；它不实施产品代码、不合并。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getHarness } from "../lib/harness-catalog.js";
import { effectiveMcpTools } from "../lib/pack-manifest.js";
import { validateOrchestration } from "./fleet-orchestration.js";
import { TOOL_FACE_NAMES, toolFaceRules } from "../agent-runner/harness/acp-config-dir.js";

export const TIDE_PERMISSION_ROLES = Object.freeze([
  "tide-dispatch",
  "tide-proposer",
  "tide-implementer",
  "tide-reviewer",
  "tide-verifier",
  "tide-steward",
  "tide-operator",
]);

// The count is DERIVED, never restated: the two slot checks below (roles pack
// agents / fleet members) used to hard-code `!== 6` in two places, so adding a
// role meant finding both or shipping a gate that contradicts its own table.
// One number, one source.
export const TIDE_ROLE_COUNT = TIDE_PERMISSION_ROLES.length;

// Seven permission labels -> three runtime presets. Every label appears exactly
// once; proposer rides the conductor lane (it opens changes, it does not run a
// resident loop of its own).
//
// `tide-operator` rides `worker`: its duty is to ACT on the cluster (diagnose →
// remediate → verify), not to judge a change. It is not a second implementer —
// the pack grants it no product-code write face (resources.toolFace `docs`, see
// the pack) — but the preset is a runtime-collapse lane, not a capability
// claim, and a remediation turn is work, not a verdict.
export const TIDE_RUNTIME_PRESETS = Object.freeze({
  conductor: Object.freeze(["tide-dispatch", "tide-proposer", "tide-steward"]),
  worker: Object.freeze(["tide-implementer", "tide-operator"]),
  gate: Object.freeze(["tide-reviewer", "tide-verifier"]),
});

export const TIDE_SKILL = "tide-openspec-workflow";

// Duty-level tool faces. The pack allowlist is the outer bound; these are the
// duty face each permission label must declare **exactly** — asking for more is
// a widen, declaring less is a role that can no longer exercise its duty. Both
// directions are named by the gate because a one-sided edit (pack updated,
// topology not — or the reverse) is exactly how a promised channel goes dead.
// The reviewer gained memory_write_page for its verdict page (openspec:
// redesign-tide-reviewer-role); nobody but the merge lane gets handoff tools.
// The proposer alone gained the blueprint-author read-only leaf so a filed
// change can cite the owner's in-progress draft; blueprint_save /
// blueprint_validate stay closed to it (openspec: blueprint-authoring-skills).
export const TIDE_MEMORY_SERVER = "fd-memory";

// The blueprint read face rides ONE server. A leaf moved onto another server
// still materializes (the moved server's allowlist can be widened to match),
// and `fd-memory/blueprint_drafts_list` is a tool that server does not serve —
// a promised, dead channel that the declaration checks read green.
export const TIDE_BLUEPRINT_SERVER = "blueprint-author";

// The blueprint face is ONE read-only leaf. The proposer may cite a draft, not
// save or validate one, and no third `blueprint_*` leaf is a second read lane:
// the requirement says "the blueprint face MUST be exactly this one tool", so
// every extra leaf is the same contract violation whichever read/write axis it
// claims. Kept as a constant because the server allowlist and the role
// declaration are two faces of the same promise and must not drift.
export const TIDE_BLUEPRINT_LEAF = "blueprint_drafts_list";

/** A blueprint-face tool that is not the one read-only leaf, or null when clean. */
export function blueprintFaceViolation(tool) {
  const name = String(tool ?? "");
  if (!name.startsWith("blueprint_") || name === TIDE_BLUEPRINT_LEAF) return null;
  return name;
}

/**
 * Blueprint leaves the runtime actually hands to one agent, as [server, tool].
 *
 * The exclusivity rule is a DELIVERY rule (spec R1 S2), so the judge reads the
 * materialized face — `resources.mcpServers` keep-set × `resources.mcpTools`
 * narrowing × the pack allowlist — never the declaration alone.
 */
function deliveredBlueprintRows(rolesManifest, agent) {
  const rows = [];
  for (const [server, leaves] of Object.entries(effectiveMcpTools(rolesManifest, agent))) {
    for (const tool of Array.isArray(leaves) ? leaves : []) {
      if (String(tool ?? "").startsWith("blueprint_")) rows.push([server, tool]);
    }
  }
  return rows;
}

// The proposer is a RECON post, not an automation runner (openspec:
// blueprint-authoring-skills / tide-proposer-recon "工具面不超范围"): browser
// automation belongs to other posts or to later changes. The ban is an
// invariant of the post, not of whichever duty table a caller injects — a
// caller that widens the table, the pack allowlist and the role declaration
// together must still be judged red. Family prefixes are matched against the
// tool name AND the server name: a `playwright-mcp` server with a neutral
// `snapshot` leaf is still browser automation. `ego` covers the ego-browser
// lane's tool family.
//
// The family list is not "whatever we remembered": the platform's own starter
// registry (`market-starters.json`) files a `puppeteer` MCP under
// `category: "Browser"`, and the original three-prefix table did not match it —
// measured 2026-12-23 on a live-pack clone with the pack allowlist, the role
// `mcpServers` / `mcpTools`, and the injected duty table all agreeing, the
// validator returned `ok=true codes=[]` while `effectiveMcpTools` really
// delivered `{"puppeteer": ["snapshot"]}`. A ban whose families come from a
// hand-kept list is one registry entry away from reading green, so the driver
// products the registry actually names are listed explicitly. Order matters:
// `chromium` sits before `chrome` so it resolves to its own family.
export const TIDE_PROPOSER_FORBIDDEN_PREFIXES = Object.freeze([
  "playwright",
  "puppeteer",
  "selenium",
  "webdriver",
  "chromium",
  "chrome",
  "browser",
  "ego",
]);

/** The browser-class family a tool name belongs to, or null when it is clean. */
export function proposerForbiddenTool(tool) {
  const name = String(tool ?? "").toLowerCase();
  return TIDE_PROPOSER_FORBIDDEN_PREFIXES.find((prefix) => name.startsWith(prefix)) ?? null;
}

/** The browser-class family a server name belongs to, or null when it is clean. */
export function proposerForbiddenServer(server) {
  return proposerForbiddenTool(server);
}

// Registry-search APIs are a second post-level ban (tide-proposer-recon
// "工具面不超范围"): Tavily / Brave / Serper / SerpAPI / Perplexity / Exa-style
// servers need a NEW registry entry, so granting one to the proposer is a
// separate change. The platform's own bundled `websearch` MCP is NOT in this
// family — it already exists, and its `web_search` / `web_read` leaves are not
// "newly registered" — so the match keys on the server family and on
// family-prefixed leaf names, never on the neutral `web_search` leaf alone.
export const TIDE_PROPOSER_SEARCH_FAMILIES = Object.freeze([
  "tavily",
  "brave",
  "serper",
  "serpapi",
  "perplexity",
  "exa",
]);

// Compared after lowering and stripping non-alphanumerics, so `brave-search`,
// `brave_search` and `braveSearch` are one family.
const SEARCH_SERVER_RULES = Object.freeze([
  ["tavily", /^tavily/],
  ["brave", /^brave/],
  ["serper", /^serper/],
  ["serpapi", /^serpapi/],
  ["perplexity", /^perplexity/],
  // Bare `exa` is too short for a prefix test (`example` starts with it), so
  // this family matches its registry spellings exactly (separators are already
  // stripped, hence `examcp`).
  ["exa", /^(exa|exa(search|api|mcp).*)$/],
]);

const SEARCH_TOOL_RULES = Object.freeze([
  ["tavily", /^tavily/],
  ["brave", /^brave/],
  ["serper", /^serper/],
  ["serpapi", /^serpapi/],
  ["perplexity", /^perplexity/],
  ["exa", /^exa(search|answer)/],
]);

const searchName = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** The registry-search family a server name belongs to, or null when it is clean. */
export function proposerForbiddenSearchServer(server) {
  const name = searchName(server);
  return SEARCH_SERVER_RULES.find(([, pattern]) => pattern.test(name))?.[0] ?? null;
}

/** The registry-search family a tool name belongs to, or null when it is clean. */
export function proposerForbiddenSearchTool(tool) {
  const name = searchName(tool);
  return SEARCH_TOOL_RULES.find(([, pattern]) => pattern.test(name))?.[0] ?? null;
}

/**
 * Resolve a declared built-in tool face, or `null` when the rules table cannot
 * name it.
 *
 * `toolFaceRules` deliberately THROWS on an unknown name — it is the
 * materializer, and silently applying an empty face would be worse. A VALIDATOR
 * must not inherit that: it has to return a verdict, because a thrown error
 * books no row and a gate that dies on its input reads as "no finding" to every
 * caller that catches. Measured 2026-12-23: a proposer declaring
 * `resources.toolFace: "web-browser"` (or `"playwright"`) made
 * `validateTideTopology` throw `TOOL_FACE_UNKNOWN` instead of judging the face.
 * The publish-time enum is a different gate on a different input; the validator
 * is handed staged copies and raw manifests, so it must judge what it is given.
 */
export function resolveToolFace(toolFace) {
  try {
    return toolFaceRules(String(toolFace));
  } catch {
    return null;
  }
}

/**
 * POST-LEVEL probe ban for the proposer, across every face a tool can arrive on.
 *
 * The proposer is a RECON post: no browser automation, no registry-search API
 * (`tide-proposer-recon` "工具面不超范围"). The ban must key on the face the
 * capability would be DELIVERED from, not on whether the role happens to carry
 * a declaration: measured 2026-12-23 on a live-pack clone, a proposer that kept
 * `playwright-mcp` / `snapshot` (or `brave-search` / `web_search`) with
 * `resources.mcpTools` omitted really received the capability, while the
 * validator returned only TIDE_ROLE_MCP_TOOLS_REQUIRED — the post-level gate
 * sat after the missing-declaration `continue` and never ran. This helper is
 * pure and returns rows instead of pushing into an error array, so every shape
 * can be tested without a pack.
 */
export function proposerFaceViolations({ roleTools, agent, delivered }) {
  const rows = [];
  const tools = agent?.resources?.mcpTools;
  const declaration = tools && typeof tools === "object" && !Array.isArray(tools) ? tools : {};
  const deliveredFace = delivered ?? {};
  const faces = [
    ["duty face", Array.isArray(roleTools) ? roleTools : []],
    ["pack declaration", Object.values(declaration).flat().filter((t) => typeof t === "string")],
  ];
  for (const [server, leaves] of Object.entries(deliveredFace)) {
    faces.push([`delivered face from '${server}'`, Array.isArray(leaves) ? leaves : []]);
  }
  const toolFace = agent?.resources?.toolFace;
  // A DECLARED built-in face must resolve to one of the six. The guard used to be
  // `typeof toolFace === "string" && toolFace.length > 0`, so a staged copy
  // declaring a non-string face was read as "no face declared at all": measured
  // 2026-12-24 on the clean export of the live pack, `resources.toolFace = 42`
  // returned `ok=true codes=[]`. The publish gate (`lib/pack-manifest.js:2724`)
  // does book the shape, but this validator is handed staged copies and raw
  // manifests too, and its own Scenario says "不在六面枚举" without restricting
  // that to strings — a value it cannot resolve is an unjudgeable face, not a
  // clean one. Absent (`undefined` / `null`) stays clean: not declaring a face is
  // a different axis. Book it; never throw (that class is the row below).
  if (toolFace !== undefined && toolFace !== null) {
    const shown = typeof toolFace === "string" ? `'${toolFace}'` : JSON.stringify(toolFace) ?? String(toolFace);
    const rules = typeof toolFace === "string" && toolFace.length > 0 ? resolveToolFace(toolFace) : null;
    if (rules) faces.push(["built-in allow rules", rules.allow]);
    // An unresolvable built-in face is not a clean face. Before this branch the
    // call to `toolFaceRules` THREW out of `validateTideTopology`, so the whole
    // verdict — every MCP row included — was replaced by an exception; a caller
    // that catches per pack records "could not judge", not "red". Book it as a
    // row with its own code so the verdict survives.
    else
      rows.push({
        kind: "toolFace",
        code: "TIDE_ROLE_TOOL_FACE_UNKNOWN",
        face: toolFace,
        error: `role 'tide-proposer' declares built-in tool face ${shown} which is not one of ${TOOL_FACE_NAMES.join("|")} — an unresolvable built-in face cannot be judged clean`,
      });
  }
  const booked = new Set();
  for (const [face, faceTools] of faces) {
    for (const tool of faceTools) {
      const family = proposerForbiddenTool(tool);
      if (!family || booked.has(tool)) continue;
      booked.add(tool);
      rows.push({
        kind: "browser",
        family,
        tool,
        error: `role 'tide-proposer' ${face} carries browser-class tool '${tool}' (${family}) — browser automation is not part of the proposer's face`,
      });
    }
  }
  const serverBooked = new Set();
  const bookServer = (label, server) => {
    const family = proposerForbiddenServer(server);
    if (!family || serverBooked.has(server)) return;
    serverBooked.add(server);
    rows.push({
      kind: "browser",
      family,
      server,
      error: `role 'tide-proposer' ${label} carries browser-class server '${server}' (${family}) — browser automation is not part of the proposer's face`,
    });
  };
  for (const server of Object.keys(declaration)) bookServer("pack declaration server", server);
  for (const server of Object.keys(deliveredFace)) bookServer("delivered face server", server);

  const searchBooked = new Set();
  const bookSearch = (label, value, family) => {
    if (!family) return;
    const key = `${label}\u0000${family}\u0000${value}`;
    if (searchBooked.has(key)) return;
    searchBooked.add(key);
    rows.push({
      kind: "search",
      family,
      value,
      error: `role 'tide-proposer' ${label} carries registry-search capability '${value}' (${family}) — a search API needs a new registry entry, which is not part of the proposer's face`,
    });
  };
  for (const tool of Array.isArray(roleTools) ? roleTools : []) {
    bookSearch("duty face tool", tool, proposerForbiddenSearchTool(tool));
  }
  for (const [server, leaves] of Object.entries(declaration)) {
    bookSearch("pack declaration server", server, proposerForbiddenSearchServer(server));
    for (const tool of Array.isArray(leaves) ? leaves : []) {
      bookSearch("pack declaration tool", tool, proposerForbiddenSearchTool(tool));
    }
  }
  for (const [server, leaves] of Object.entries(deliveredFace)) {
    bookSearch("delivered face server", server, proposerForbiddenSearchServer(server));
    for (const tool of Array.isArray(leaves) ? leaves : []) {
      bookSearch("delivered face tool", tool, proposerForbiddenSearchTool(tool));
    }
  }
  return rows;
}

export const TIDE_ROLE_TOOLS = Object.freeze({
  "tide-dispatch": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
  "tide-proposer": Object.freeze(["memory_query", "memory_read_page", "memory_write_page", "blueprint_drafts_list"]),
  "tide-implementer": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
  "tide-reviewer": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
  "tide-verifier": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
  "tide-steward": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
  // The operator's cluster write actions (kubectl / ssh) are NOT MCP leaves:
  // they ride the built-in command face, constrained by the playbook skill and
  // judged by its evidence-to-disk rule. The MCP face is the same memory read
  // face every other role carries — "查历史事故结论" is the whole point (design
  // D2), and memory_write_page is what lets the next incident start from a
  // recorded conclusion instead of a live session's memory.
  "tide-operator": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
});

// ── operator playbook (openspec: ops-break-glass-operator R2) ────────────────
//
// The gate double-books the playbook the same way it double-books tools: the
// operator MUST reference the skill, and the pack MUST actually ship it (a
// reference to a skill nobody ships is a promised, dead channel — the exact
// shape `TIDE_SKILL_MISSING` exists to catch one level up).
export const TIDE_OPERATOR_ROLE = "tide-operator";
export const TIDE_OPERATOR_PLAYBOOK = "tide-node-incident-playbook";

// ── CLI-verb duty (merge-steward-lane 2.2 / 3.1) ───────────────────────────
//
// `TIDE_ROLE_TOOLS` above is the MCP LEAF table. A `tide` CLI verb is not an MCP
// leaf: putting `review-state` / `admit` / `merge` / `archive` there would fire
// TIDE_ROLE_MCP_TOOLS_WIDEN (no pack allowTools entry) AND
// TIDE_ROLE_MCP_TOOLS_REQUIRED (a pack that cannot declare a leaf that does not
// exist) — the exact double failure recorded while 2.2 was first attempted.
// So the two duties this change grants get their OWN double book:
//   · platform side — this table;
//   · pack side     — `resources.cliVerbs` on each `tide-coding-roles` agent,
//                     which is a DIFFERENT repo (`fleet-packs`, cross-repo
//                     dispatch). Until that half lands the gap is REPORTED as
//                     `pending` — never hidden, never counted as green.
export const TIDE_ROLE_CLI_VERBS = Object.freeze({
  // The reviewer's executable exit (design 决策 2): a verdict is a ledger row,
  // and this verb is the only CLI writer of it.
  "tide-reviewer": Object.freeze(["review-state"]),
  // The merge round's GATE. `merge` / `archive` are NOT `tide` verbs and never
  // were: the steward moves commits with `git merge` and archives with
  // `openspec archive` (its prompt says so, and toolFace=merge is what lets it
  // run git). Declaring them here would be a dead channel — the command table
  // check proved it (`TIDE_ROLE_CLI_VERB_NOT_A_COMMAND`, measured 2026-12-12).
  // So the platform grants exactly the one verb the steward cannot do without.
  "tide-steward": Object.freeze(["admit"]),
  // 用户 12-12：「不存在不是智能体的岗位」。调度岗的调账动词（drive 的 dry-run
  // 审读+真跑）与提案岗的蓝图读面（blueprint board/show 找缺口）此前无 lane
  // 承接；两岗进编制后，各自的 CLI 动词在此双账登记。
  "tide-dispatch": Object.freeze(["drive", "status"]),
  "tide-proposer": Object.freeze(["blueprint"]),
  // 第七岗的 CLI 动词（用户 12-13：「为什么是你操作，而不是运维岗操作？」）：
  // `tide inspect` 是平台已有的「在跑平面巡检」动词（orphan runner / 任务尾巴 /
  // 台账对账），也就是运维岗的定期动作面；处置本身走 playbook 里的集群命令，
  // 不进 MCP 叶表。不授予 `dispatch` / `admit`：运维岗不派活、不合并。
  "tide-operator": Object.freeze(["inspect"]),
});

/** Pack-declared CLI verbs: `agents[].resources.cliVerbs` (absent = undeclared). */
export function packCliVerbsOf(rolesManifest) {
  const out = new Map();
  const agents = Array.isArray(rolesManifest?.agents) ? rolesManifest.agents : [];
  for (const agent of agents) {
    if (typeof agent?.id !== "string" || !agent.id.trim()) continue;
    const declared = agent?.resources?.cliVerbs;
    if (declared === undefined) continue;
    out.set(agent.id, Array.isArray(declared) ? declared.filter((v) => typeof v === "string" && v.trim()) : []);
  }
  return out;
}

/**
 * Judge the CLI-verb duty table against (a) the real `tide` verb set and (b) the
 * pack's declaration, both directions.
 *
 * `tideCommands` is injected on purpose: this module must not import the CLI
 * bundle (server -> scripts would drag the whole command graph into every
 * reader). A caller that omits it still gets the structural halves plus the
 * pack double book, and `checkedCommands: false` says so out loud — a skipped
 * judgement is reported, not passed off as one.
 */
export function validateRoleCliVerbs({
  cliVerbs = TIDE_ROLE_CLI_VERBS,
  tideCommands = null,
  roleTools = TIDE_ROLE_TOOLS,
  rolesManifest = null,
} = {}) {
  const errors = [];
  const pending = [];
  const checkedCommands = Array.isArray(tideCommands) && tideCommands.length > 0;
  const commands = checkedCommands ? new Set(tideCommands) : null;
  const packVerbs = rolesManifest ? packCliVerbsOf(rolesManifest) : null;
  const owner = new Map();

  for (const [role, verbs] of Object.entries(cliVerbs ?? {})) {
    if (!TIDE_PERMISSION_ROLES.includes(role)) {
      errors.push({ code: "TIDE_ROLE_CLI_VERB_UNKNOWN_ROLE", error: `cli verb table names unknown permission role '${role}'` });
      continue;
    }
    if (!Array.isArray(verbs) || verbs.length === 0) {
      errors.push({ code: "TIDE_ROLE_CLI_VERB_REQUIRED", error: `role '${role}' declares an empty CLI-verb duty` });
      continue;
    }
    const mcpLeaves = new Set(roleTools?.[role] ?? []);
    for (const verb of verbs) {
      // The trap that made 2.2 blocked: a CLI verb smuggled into an MCP table.
      if (mcpLeaves.has(verb)) {
        errors.push({ code: "TIDE_ROLE_CLI_VERB_IS_MCP_LEAF", error: `role '${role}' verb '${verb}' is an MCP leaf — CLI verbs do not ride TIDE_ROLE_TOOLS` });
      }
      if (checkedCommands && !commands.has(verb)) {
        errors.push({ code: "TIDE_ROLE_CLI_VERB_NOT_A_COMMAND", error: `role '${role}' verb '${verb}' is not a 'tide' CLI command` });
      }
      const claimedBy = owner.get(verb);
      if (claimedBy && claimedBy !== role) {
        errors.push({ code: "TIDE_ROLE_CLI_VERB_SHARED", error: `verb '${verb}' is granted to both '${claimedBy}' and '${role}'` });
      } else {
        owner.set(verb, role);
      }
    }
    if (!packVerbs) continue;
    if (!packVerbs.has(role)) {
      // Cross-repo half outstanding: the pack is a separate checkout/commit.
      pending.push({ role, verbs: [...verbs], reason: "pack does not declare resources.cliVerbs (cross-repo: fleet-packs/tide/tide-coding-roles)" });
      continue;
    }
    const declared = new Set(packVerbs.get(role));
    for (const verb of verbs) {
      if (!declared.has(verb)) {
        errors.push({ code: "TIDE_ROLE_CLI_VERB_UNBOOKED", error: `role '${role}' verb '${verb}' is granted by the topology but not declared by the pack` });
      }
    }
    for (const verb of declared) {
      if (!verbs.includes(verb)) {
        errors.push({ code: "TIDE_ROLE_CLI_VERB_WIDEN", error: `role '${role}' pack declares CLI verb '${verb}' that the topology does not grant` });
      }
    }
  }
  // A pack may not mint a verb for a role the topology never grants at all.
  if (packVerbs) {
    for (const [role, declaredList] of packVerbs) {
      const granted = cliVerbs?.[role] ?? [];
      for (const verb of declaredList) {
        if (granted.includes(verb)) continue;
        if (!TIDE_PERMISSION_ROLES.includes(role)) {
          errors.push({ code: "TIDE_ROLE_CLI_VERB_UNKNOWN_ROLE", error: `pack declares CLI verbs for unknown role '${role}'` });
          continue;
        }
        if (errors.some((e) => e.code === "TIDE_ROLE_CLI_VERB_WIDEN" && e.error.includes(`role '${role}'`) && e.error.includes(`'${verb}'`))) continue;
        errors.push({ code: "TIDE_ROLE_CLI_VERB_WIDEN", error: `role '${role}' pack declares CLI verb '${verb}' that the topology does not grant` });
      }
    }
  }
  return { ok: errors.length === 0, errors, pending, checkedCommands };
}

// ── pack layout reader (openspec: build-tide-pack-from-topology) ────────────
//
// The cast gate needs the two manifests, not the validator's judgment. Before
// this reader every caller re-derived the layout (`<packsRoot>/tide/<pack>/
// manifest.json`) by hand, and a cast that staged copies elsewhere had to
// re-implement the join — the kind of duplication that drifts silently. Path
// math is pure; JSON reading is injectable so it is testable without a disk.

export const TIDE_PACK_DIRS = Object.freeze({
  roles: "tide-coding-roles",
  fleet: "tide-coding-fleet",
});

function readJsonFile(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Manifest paths of the two tide packs inside a fleet-packs checkout. */
export function tidePackPaths({ packsRoot, tideDir = "tide" } = {}) {
  if (typeof packsRoot !== "string" || packsRoot.length === 0) {
    throw new Error("tidePackPaths: packsRoot is required");
  }
  const base = tideDir ? join(packsRoot, tideDir) : packsRoot;
  return {
    roles: join(base, TIDE_PACK_DIRS.roles, "manifest.json"),
    fleet: join(base, TIDE_PACK_DIRS.fleet, "manifest.json"),
  };
}

/**
 * Thin reader: hand `validateTideTopology` its two inputs.
 *
 * Explicit `rolesPath` / `fleetPath` win over `packsRoot` (a cast stages copies
 * outside the repo); both must be given together — half a pair is a caller bug,
 * not a pack state, so it throws instead of reading one path and guessing.
 */
export function readTidePackInputs({ packsRoot, tideDir, rolesPath, fleetPath, readJson = readJsonFile } = {}) {
  if (Boolean(rolesPath) !== Boolean(fleetPath)) {
    throw new Error("readTidePackInputs: give both rolesPath and fleetPath, or neither (then packsRoot)");
  }
  const paths = rolesPath ? { roles: rolesPath, fleet: fleetPath } : tidePackPaths({ packsRoot, tideDir });
  return {
    rolesManifest: readJson(paths.roles),
    fleetManifest: readJson(paths.fleet),
    paths,
  };
}

function fail(errors, code, error) {
  errors.push({ code, error });
}

function frontmatterOk(content, name) {
  if (typeof content !== "string" || !content.startsWith("---")) return false;
  return new RegExp(`name:\\s*${name}`).test(content) && /description:\s*\S/.test(content);
}

/**
 * Validate the two tide pack manifests. Returns { ok, errors, warnings }.
 * Errors are structured so the publish/ship gate can name the exact field.
 */
export function validateTideTopology({ rolesManifest, fleetManifest, runtimePresets = TIDE_RUNTIME_PRESETS, roleTools = TIDE_ROLE_TOOLS, cliVerbs = TIDE_ROLE_CLI_VERBS, tideCommands = null } = {}) {
  const errors = [];
  const warnings = [];

  // ── roles pack ────────────────────────────────────────────────────────────
  const skills = Array.isArray(rolesManifest?.skills) ? rolesManifest.skills : [];
  const skill = skills.find((s) => s?.name === TIDE_SKILL);
  if (!skill || !frontmatterOk(skill.content, TIDE_SKILL)) {
    fail(errors, "TIDE_SKILL_MISSING", `roles pack must declare '${TIDE_SKILL}' with full SKILL.md content (frontmatter name+description)`);
  }
  // The operator's playbook is a pack FACT, not a persona promise: without the
  // shipped skill the lane owns a recipe it cannot read, and the incident
  // knowledge the change exists to accumulate would live only in chat history.
  const playbook = skills.find((s) => s?.name === TIDE_OPERATOR_PLAYBOOK);
  if (!playbook || !frontmatterOk(playbook.content, TIDE_OPERATOR_PLAYBOOK)) {
    fail(
      errors,
      "TIDE_OPERATOR_PLAYBOOK_MISSING",
      `roles pack must ship '${TIDE_OPERATOR_PLAYBOOK}' with full SKILL.md content (frontmatter name+description)`,
    );
  }
  const agents = Array.isArray(rolesManifest?.agents) ? rolesManifest.agents : [];
  const ids = agents.map((a) => a?.id);
  if (agents.length !== TIDE_ROLE_COUNT) fail(errors, "TIDE_ROLE_COUNT", `roles pack must declare exactly ${TIDE_ROLE_COUNT} permission roles (got ${agents.length})`);
  for (const role of TIDE_PERMISSION_ROLES) {
    if (!ids.includes(role)) fail(errors, "TIDE_ROLE_MISSING", `roles pack is missing permission role '${role}'`);
  }
  if (new Set(ids).size !== ids.length) fail(errors, "TIDE_ROLE_DUPLICATE", "roles pack declares duplicate agent ids");

  const mcpByName = new Map(
    (Array.isArray(rolesManifest?.mcpServers) ? rolesManifest.mcpServers : []).map((m) => [m?.registryName, m]),
  );
  // `mcpByName` keeps only the LAST entry per registryName, but the pack still
  // DECLARES every entry in the list. The server-layer scans below used to read
  // the Map alone, so a duplicate entry placed before the winning one was
  // invisible: measured 2026-12-23 on a live-pack clone, a shadowed
  // `fd-memory` allowlist carrying `blueprint_drafts_list` and a shadowed
  // `blueprint-author` allowlist carrying `blueprint_save` both returned
  // `ok=true codes=[]`. R2 says the ban applies to "pack 的 server 清单本身",
  // so scan every declared entry, not just the surviving one. (The same
  // last-wins read exists in `effectiveMcpTools`; a shadowed entry is therefore
  // not a live channel — it is a declaration defect, and it is still booked.)
  const mcpEntries = (Array.isArray(rolesManifest?.mcpServers) ? rolesManifest.mcpServers : []).filter(
    (m) => m && typeof m === "object",
  );
  // The one-server rule has a SERVER-layer face the role narrowing never shows:
  // a `blueprint_*` leaf parked in another server's `allowTools` names no role at
  // all, so every check below reads green while the pack has declared a home the
  // server cannot serve. It is one edit away from delivery — any role that keeps
  // that server without an mcpTools narrowing is already booked WIDEN, and one
  // that narrows it to this leaf is booked WRONG_SERVER. The allowlist itself is
  // where the leaf "appears on another server" (R2), so judge it there, once, and
  // not per role (which would repeat the same row seven times).
  for (const entry of mcpEntries) {
    const server = entry.registryName;
    if (server === TIDE_BLUEPRINT_SERVER) continue;
    const leaves = Array.isArray(entry?.allowTools) ? entry.allowTools : [];
    for (const tool of leaves) {
      if (!String(tool ?? "").startsWith("blueprint_")) continue;
      fail(
        errors,
        "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER",
        `server '${server}' allowlist carries blueprint leaf '${tool}' — the blueprint read face must ride '${TIDE_BLUEPRINT_SERVER}'`,
      );
    }
  }
  // The blueprint server's OWN allowlist is the other half of the same rule.
  // This check must not `continue` past the home server: the allowlist is where
  // a write face (blueprint_save / blueprint_validate), a third read leaf
  // (blueprint_export) or a NEUTRAL leaf (memory_query) first appears, and
  // every role declaration is filtered by it. Measured 2026-12-22 before this
  // branch: widening the home allowlist and the proposer's mcpTools to
  // `blueprint_save` together returned `ok=true errors=[]`, and the leaf really
  // materialized — the spec's "blueprint face is exactly one leaf" had no judge
  // at the declaration layer. Measured 2026-12-23 for the neutral half:
  // widening the home allowlist and the proposer's narrowing to `memory_query`
  // again returned `ok=true codes=[]` while `effectiveMcpTools` delivered it —
  // the "exactly" clause was only judged for `blueprint_*` names, so any other
  // leaf rode in as part of the blueprint face. The face is one leaf, so judge
  // membership by equality, not by prefix.
  for (const entry of mcpEntries) {
    if (entry.registryName !== TIDE_BLUEPRINT_SERVER) continue;
    // An unpinned home entry (`fullSurface: true` or no `allowTools`) declares
    // the server's WHOLE surface, and that surface includes the write face.
    // `effectiveMcpTools` then lets a role narrowing through unfiltered, so
    // the one-leaf rule has to judge the entry itself even when no role keeps
    // the server. Measured 2026-12-23 on a clean export of the live pack:
    // `blueprint-author` unpinned (with the proposer's declaration removed)
    // returned only the role's missing-duty row — the pack had declared the
    // whole face and the server layer read green.
    if (!Array.isArray(entry.allowTools)) {
      fail(
        errors,
        "TIDE_ROLE_MCP_TOOLS_FORBIDDEN",
        `server '${TIDE_BLUEPRINT_SERVER}' entry is unpinned (fullSurface / no allowTools) — the blueprint face is exactly '${TIDE_BLUEPRINT_LEAF}', so the reference must name that one leaf`,
      );
      continue;
    }
    for (const tool of Array.isArray(entry.allowTools) ? entry.allowTools : []) {
      if (tool === TIDE_BLUEPRINT_LEAF) continue;
      const isBlueprint = String(tool ?? "").startsWith("blueprint_");
      fail(
        errors,
        "TIDE_ROLE_MCP_TOOLS_FORBIDDEN",
        isBlueprint
          ? `server '${TIDE_BLUEPRINT_SERVER}' allowlist carries blueprint tool '${tool}' — the blueprint face is exactly '${TIDE_BLUEPRINT_LEAF}'`
          : `server '${TIDE_BLUEPRINT_SERVER}' allowlist carries non-blueprint tool '${tool}' — the blueprint face is exactly '${TIDE_BLUEPRINT_LEAF}', so every other leaf on it is part of that face`,
      );
    }
  }
  // The memory obligation has a SERVER-layer face the per-role narrowing cannot
  // show. The role loop below only judges `mcpTools`, so a pack that narrows
  // `fd-memory`'s own `allowTools` past a memory tool books every declaring role
  // as WIDEN while never saying the memory server itself can no longer serve
  // it — and `effectiveMcpTools` really drops the leaf. Measured 2026-12-22 on a
  // real pack copy: dropping `memory_query` from the allowlist returned zero
  // TIDE_ROLE_MCP_TOOLS_REQUIRED rows, though spec R3 S2 requires the memory
  // server's own shortfall to be booked REQUIRED. Judge the declaration once,
  // at the server, and not seven times through the roles.
  // Same all-entries read as the blueprint scan above: `mcpByName` is last-wins,
  // so a shadowed `fd-memory` entry that drops a duty tool was invisible —
  // measured 2026-12-23 on a live-pack clone, prepending an `fd-memory` entry
  // without `memory_query` returned `ok=true codes=[]` while the clean entry
  // won the runtime fold. A shadowed entry is a declaration defect, not a live
  // channel, but R3 S2 bans the missing tool from the pack's `fd-memory`
  // declaration, not from the surviving duplicate only.
  for (const memory of mcpEntries.filter((m) => m.registryName === TIDE_MEMORY_SERVER)) {
    if (!Array.isArray(memory?.allowTools)) continue;
    for (const required of ["memory_query", "memory_read_page"]) {
      if (!memory.allowTools.includes(required)) {
        fail(
          errors,
          "TIDE_ROLE_MCP_TOOLS_REQUIRED",
          `server '${TIDE_MEMORY_SERVER}' allowlist must keep '${required}' — narrowing the memory reference must not weaken the memory duty`,
        );
      }
    }
  }
  for (const agent of agents) {
    const role = agent?.id;
    if (!TIDE_PERMISSION_ROLES.includes(role)) {
      // The roster red is booked above (TIDE_ROLE_MISSING), but the blueprint
      // exclusivity rule is NOT the roster's to skip: spec R1 S2 says every
      // role — roster or not — must be judged for the leaf. Measured
      // 2026-12-23: renaming `tide-verifier` to `tide-ghost` and narrowing it
      // onto `blueprint-author: ["blueprint_drafts_list"]` delivered the leaf
      // while the validator returned only `TIDE_ROLE_MISSING` (about the
      // absent verifier). Judge the DELIVERED face, since that is where the
      // capability actually arrives; a declaration that never materializes is
      // a dead channel, not a granted leaf.
      for (const [server, tool] of deliveredBlueprintRows(rolesManifest, agent)) {
        fail(
          errors,
          "TIDE_ROLE_MCP_TOOLS_FORBIDDEN",
          `role '${role}' outside TIDE_PERMISSION_ROLES receives blueprint tool '${tool}' from server '${server}' — only 'tide-proposer' holds the blueprint read face`,
        );
      }
      continue;
    }
    const skillsRef = agent?.resources?.skills;
    if (!Array.isArray(skillsRef) || !skillsRef.includes(TIDE_SKILL)) {
      fail(errors, "TIDE_ROLE_SKILL_MISSING", `role '${role}' must narrow resources.skills to '${TIDE_SKILL}'`);
    }
    // Same double book as TIDE_SKILL above, one role narrower: the operator's
    // duty IS the playbook, so referencing it is not optional.
    if (role === TIDE_OPERATOR_ROLE && !(Array.isArray(skillsRef) && skillsRef.includes(TIDE_OPERATOR_PLAYBOOK))) {
      fail(
        errors,
        "TIDE_OPERATOR_PLAYBOOK_NOT_REFERENCED",
        `role '${role}' must carry '${TIDE_OPERATOR_PLAYBOOK}' in resources.skills — the remediation recipe is its duty, not an optional read`,
      );
    }
    const tools = agent?.resources?.mcpTools;
    if (!tools || typeof tools !== "object" || Array.isArray(tools)) {
      fail(errors, "TIDE_ROLE_MCP_TOOLS_REQUIRED", `role '${role}' must declare resources.mcpTools by evidence duty`);
      // The two POST-LEVEL bans (tide-proposer-recon "工具面不超范围") must not
      // sit behind this branch's `continue`: an omitted `mcpTools` is one more
      // way the pack allowlist reaches the role, not a declaration to skip.
      // Measured 2026-12-23 on a live-pack clone: a proposer that kept
      // `playwright-mcp` / `snapshot` or `brave-search` / `web_search` but
      // omitted `mcpTools` really received each capability, while the validator
      // booked only the REQUIRED row above. Judge the delivered face here, on
      // the same values the role loop would have passed at its end.
      if (role === "tide-proposer") {
        const delivered = effectiveMcpTools(rolesManifest, agent);
        for (const row of proposerFaceViolations({ roleTools: roleTools[role], agent, delivered })) {
          fail(errors, row.code ?? "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", row.error);
        }
      }
      // …but a missing narrowing is NOT neutral: `effectiveMcpTools` then lets
      // the whole pack allowlist through for every server the role keeps (or
      // for the whole pack when `resources.mcpServers` is missing too). Measured
      // 2026-12-23 on a clone of the live pack — a non-proposer with BOTH lists
      // omitted materialized `blueprint-author: ["blueprint_drafts_list"]`,
      // and the validator returned only the REQUIRED row above: the delivery
      // face, which is where R1 S2 says the ban lives, had no judge on this
      // shape. Book what is actually delivered, then continue.
      // The proposer is the owner: its missing narrowing is a REQUIRED row
      // about its own duty face, already booked above (and no other role can
      // inherit the leaf from it).
      if (role !== "tide-proposer") {
        for (const [server, tool] of deliveredBlueprintRows(rolesManifest, agent)) {
          fail(
            errors,
            "TIDE_ROLE_MCP_TOOLS_FORBIDDEN",
            `role '${role}' has no mcpTools narrowing and receives blueprint tool '${tool}' from server '${server}' — only 'tide-proposer' holds the blueprint read face`,
          );
        }
      }
      continue;
    }
    const declared = new Set();
    for (const [server, list] of Object.entries(tools)) {
      const entry = mcpByName.get(server);
      if (!entry) {
        fail(errors, "TIDE_ROLE_MCP_UNKNOWN", `role '${role}' references undeclared MCP server '${server}'`);
        continue;
      }
      const packList = Array.isArray(entry.allowTools) ? entry.allowTools : [];
      if (!Array.isArray(list) || list.length === 0) {
        fail(errors, "TIDE_ROLE_MCP_TOOLS_REQUIRED", `role '${role}' mcpTools['${server}'] must be a non-empty array`);
        // A malformed narrowing is not neutral either: `effectiveMcpTools`
        // (lib/pack-manifest.js:890) reads a non-array `mcpTools[server]` as
        // "no narrowing", so that server's whole allowlist applies — measured
        // 2026-12-23 on a clone of the live pack: a reviewer with
        // `mcpTools['blueprint-author']` set to a string / object / null
        // really received `blueprint_drafts_list`, while the validator booked
        // only the REQUIRED row about the shape. R1 S2 puts the ban on the
        // delivered face, so judge what the malformed declaration delivers.
        if (role !== "tide-proposer") {
          for (const [deliveredServer, tool] of deliveredBlueprintRows(rolesManifest, agent)) {
            fail(
              errors,
              "TIDE_ROLE_MCP_TOOLS_FORBIDDEN",
              `role '${role}' has a malformed mcpTools['${deliveredServer}'] narrowing and receives blueprint tool '${tool}' from server '${deliveredServer}' — only 'tide-proposer' holds the blueprint read face`,
            );
          }
        }
        continue;
      }
      for (const tool of list) {
        // A narrowing is a list of TOOL NAMES. A non-string entry is a shape
        // defect, and before this guard it took the WHOLE verdict down:
        // `tool.startsWith` below threw a TypeError out of
        // `validateTideTopology`. Measured 2026-12-24 on a clean export of the
        // live pack (`git archive HEAD`, manifest sha256 `90065df2b165`) —
        // `mcpTools['blueprint-author'] = [null]` (proposer), `[42]`
        // (reviewer) and `[{ name: … }]` (proposer) each returned
        // `THREW TypeError` instead of rows, so every blueprint AND memory
        // finding disappeared at once and a caller that catches per pack
        // records "could not judge" rather than red. Same class as the
        // unresolvable `toolFace` above: the validator must judge the input it
        // is handed, never die on it. Book the shape and skip the entry —
        // `effectiveMcpTools` drops non-string leaves, so nothing is delivered
        // and this is a declaration defect, not a granted capability.
        if (typeof tool !== "string") {
          fail(
            errors,
            "TIDE_ROLE_MCP_TOOLS_REQUIRED",
            `role '${role}' mcpTools['${server}'] entry ${JSON.stringify(tool)} is not a tool name — a narrowing must be a list of tool-name strings`,
          );
          continue;
        }
        declared.add(tool);
        if (!packList.includes(tool)) {
          fail(errors, "TIDE_ROLE_MCP_TOOLS_WIDEN", `role '${role}' tool '${tool}' is outside the pack allowlist for '${server}'`);
        }
        const policy = roleTools[role] ?? [];
        if (!policy.includes(tool)) {
          fail(errors, "TIDE_ROLE_MCP_TOOLS_WIDEN", `role '${role}' tool '${tool}' exceeds its duty-level tool face`);
        }
        // The blueprint read face has ONE home. A `blueprint_*` leaf on any
        // other server is a promised, dead channel: the leaf still materializes
        // because that server's allowlist can be widened to match, but the
        // server does not serve the tool. Judge every role, not only the
        // proposer — a second role gaining the leaf elsewhere is the same hole.
        if (tool.startsWith("blueprint_") && server !== TIDE_BLUEPRINT_SERVER) {
          fail(
            errors,
            "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER",
            `role '${role}' declares blueprint leaf '${tool}' on server '${server}' — the blueprint read face must ride '${TIDE_BLUEPRINT_SERVER}'`,
          );
        }
        // The home server is not exempt from the "exactly one leaf" rule: a
        // write face or an extra read leaf narrowed onto it is still part of
        // the role's blueprint face, and materializes because the allowlist
        // already carries it. The server-layer check above judges the source of
        // the capability; this one names the role that received it, so a pack
        // that widens the allowlist alone and one that narrows a role onto it
        // each red on their own shape (each branch reachable on its own).
        if (server === TIDE_BLUEPRINT_SERVER) {
          const extra = blueprintFaceViolation(tool);
          if (extra) {
            fail(
              errors,
              "TIDE_ROLE_MCP_TOOLS_FORBIDDEN",
              `role '${role}' declares blueprint tool '${extra}' on server '${TIDE_BLUEPRINT_SERVER}' — the blueprint face is exactly '${TIDE_BLUEPRINT_LEAF}'`,
            );
          } else if (tool !== TIDE_BLUEPRINT_LEAF) {
            // A neutral leaf (e.g. memory_query) narrowed onto the home server
            // is part of the same face. On a pinned entry the server-layer scan
            // above catches it; on an unpinned entry the role narrowing is the
            // only place it appears, and that is exactly the shape measured
            // 2026-12-23: the write leaf and a neutral leaf both materialized
            // while only the write leaf was booked. Judge membership by
            // equality, not by the `blueprint_` prefix.
            fail(
              errors,
              "TIDE_ROLE_MCP_TOOLS_FORBIDDEN",
              `role '${role}' declares non-blueprint tool '${tool}' on server '${TIDE_BLUEPRINT_SERVER}' — the blueprint face is exactly '${TIDE_BLUEPRINT_LEAF}', so every other leaf on it is part of that face`,
            );
          } else if (role !== "tide-proposer") {
            // The read leaf has exactly one owner. A non-proposer whose pack
            // declaration and narrowing agree still gains the capability at
            // delivery time; the duty table alone cannot carry this half
            // because a caller may widen it together with the pack.
            fail(
              errors,
              "TIDE_ROLE_MCP_TOOLS_FORBIDDEN",
              `role '${role}' declares the blueprint read leaf on server '${TIDE_BLUEPRINT_SERVER}' — only 'tide-proposer' holds it`,
            );
          }
        }
      }
      // The memory duty is pinned to the memory server. Other servers a role
      // may reference (blueprint-author) carry their own leaves; forcing the
      // memory tools onto every server made the second server impossible.
      if (server === TIDE_MEMORY_SERVER) {
        for (const required of ["memory_query", "memory_read_page"]) {
          if (!list.includes(required)) {
            fail(errors, "TIDE_ROLE_MCP_TOOLS_REQUIRED", `role '${role}' must keep '${required}'`);
          }
        }
      }
    }
    // The role's `resources.mcpServers` list is the face `effectiveMcpTools`
    // actually materializes (lib/pack-manifest.js: keep-set filter). A
    // one-sided edit of THAT list is the same double-book failure this gate
    // exists for, one field lower, so both directions are booked here too:
    //   · mcpTools declares a server the role does not keep → the declared
    //     leaves are dropped at materialization (a promised, dead channel);
    //   · the role keeps a server with no mcpTools narrowing → the pack-level
    //     allowlist applies unfiltered (the role gains leaves by omission).
    const keptServers = Array.isArray(agent?.resources?.mcpServers) ? agent.resources.mcpServers : null;
    // An `mcpTools` object that simply lacks the key for an unfiltered server is
    // read by `effectiveMcpTools` (lib/pack-manifest.js:890) the same way as a
    // missing whole object or a malformed entry — "no narrowing", so that
    // server's allowlist applies whole. The WIDEN row above names the
    // declaration gap; R1 S2 puts the exclusivity ban on the DELIVERED face, so
    // a non-proposer that really receives a blueprint leaf on that path must be
    // booked FORBIDDEN too (measured 2026-12-23 on a live-pack clone: reviewer
    // keeping `blueprint-author` with the `blueprint-author` key absent from
    // `mcpTools` materialized the leaf while only WIDEN was booked).
    const bookDeliveredBlueprint = (server, keptLabel) => {
      if (role === "tide-proposer") return;
      for (const [deliveredServer, tool] of deliveredBlueprintRows(rolesManifest, agent)) {
        if (deliveredServer !== server) continue;
        fail(
          errors,
          "TIDE_ROLE_MCP_TOOLS_FORBIDDEN",
          `role '${role}' ${keptLabel} without an mcpTools narrowing and receives blueprint tool '${tool}' from server '${deliveredServer}' — only 'tide-proposer' holds the blueprint read face`,
        );
      }
    };
    if (keptServers === null) {
      // An ABSENT list is not neutral: effectiveMcpTools (lib/pack-manifest.js)
      // treats a missing resources.mcpServers as "keep the whole pack". With a
      // second server in the pack that default hands its leaves to every role,
      // so each un-narrowed server is booked as the widen it is.
      for (const server of mcpByName.keys()) {
        if (!(server in tools)) {
          fail(
            errors,
            "TIDE_ROLE_MCP_TOOLS_WIDEN",
            `role '${role}' omits resources.mcpServers, so it keeps '${server}' by default without an mcpTools narrowing — the pack allowlist would apply unfiltered`,
          );
          bookDeliveredBlueprint(server, `omits resources.mcpServers, so it keeps '${server}' by default`);
        }
      }
    } else {
      for (const server of Object.keys(tools)) {
        if (!keptServers.includes(server)) {
          fail(
            errors,
            "TIDE_ROLE_MCP_TOOLS_REQUIRED",
            `role '${role}' declares mcpTools['${server}'] but does not keep '${server}' in resources.mcpServers — the declared leaves would never be delivered`,
          );
        }
      }
      for (const server of keptServers) {
        if (!mcpByName.has(server)) {
          fail(errors, "TIDE_ROLE_MCP_UNKNOWN", `role '${role}' keeps undeclared MCP server '${server}' in resources.mcpServers`);
        } else if (!(server in tools)) {
          fail(
            errors,
            "TIDE_ROLE_MCP_TOOLS_WIDEN",
            `role '${role}' keeps '${server}' in resources.mcpServers without an mcpTools narrowing — the pack allowlist would apply unfiltered`,
          );
          bookDeliveredBlueprint(server, `keeps '${server}' in resources.mcpServers`);
        }
      }
    }
    // The duty face is also the floor. A role that stops declaring a tool the
    // topology grants it is a pack that cannot do its duty — the measurable case
    // is the reviewer's verdict page with no memory_write_page behind it: the
    // persona would promise a channel the harness cannot call.
    for (const tool of roleTools[role] ?? []) {
      if (!declared.has(tool)) {
        fail(errors, "TIDE_ROLE_MCP_TOOLS_REQUIRED", `role '${role}' must declare duty tool '${tool}' granted by TIDE_ROLE_TOOLS`);
      }
    }
    // The proposer's complete face carries no browser automation. This is a
    // post-level invariant (tide-proposer-recon "工具面不超范围"), so it is
    // judged on every face at once — duty table, pack declaration, the
    // materialized grant and the built-in allow rules — and NOT inherited from
    // whichever table was injected: a caller that widens all of them together
    // would otherwise read green.
    if (role === "tide-proposer") {
      const delivered = effectiveMcpTools(rolesManifest, agent);
      // The ban must survive a MISSING declaration: measured 2026-12-23 on a
      // live-pack clone, a proposer that kept `playwright-mcp` / `snapshot`
      // (or `brave-search` / `web_search`) with `resources.mcpTools` omitted
      // really received the capability, while this gate sat after the
      // missing-declaration `continue` and never ran — only REQUIRED was
      // booked. Probe the delivered face here, before any declaration branch.
      for (const row of proposerFaceViolations({ roleTools: roleTools[role], agent, delivered })) {
        fail(errors, row.code ?? "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", row.error);
      }
    }
  }

  const implementer = agents.find((a) => a?.id === "tide-implementer");
  const harness = implementer?.serving?.harness;
  if (implementer?.serving?.protocol !== "a2a") {
    fail(errors, "TIDE_IMPLEMENTER_SERVING", "tide-implementer must declare serving.protocol 'a2a'");
  }
  // Accepted shapes (flotilla catalog unification, 2026-12-11): the legacy id
  // 'claude-code', the session layer 'flotilla' (default profile), or
  // 'flotilla:<profile>' where profile is one of the flotilla record's
  // declared profiles (doubao included). Anything else is still rejected.
  const flotillaRec = getHarness("flotilla");
  const flotillaProfiles = Array.isArray(flotillaRec?.execute?.profiles) ? flotillaRec.execute.profiles : [];
  const flotillaMatch = typeof harness === "string" ? harness.match(/^flotilla(?::([a-z0-9-]+))?$/) : null;
  if (harness !== "claude-code" && !flotillaMatch) {
    fail(errors, "TIDE_HARNESS_NOT_DECLARED", `tide-implementer must declare serving.harness 'claude-code' or 'flotilla[:profile]' (got ${JSON.stringify(harness)})`);
  } else if (flotillaMatch && flotillaMatch[1] && !flotillaProfiles.includes(flotillaMatch[1])) {
    fail(errors, "TIDE_HARNESS_NOT_DECLARED", `harness ${JSON.stringify(harness)} names profile '${flotillaMatch[1]}' which is not declared in the flotilla catalog record`);
  } else {
    // The execute-verified check keys on the flotilla record when the session
    // layer is asked for; its verified.execute stays null until the real-machine
    // gun (5.2) runs — the fail is the honest gate, not a bug.
    const recordId = flotillaMatch ? "flotilla" : harness;
    const rec = getHarness(recordId);
    if (!rec) fail(errors, "TIDE_HARNESS_NOT_VERIFIED", `harness '${recordId}' is not in lib/harness-catalog.json`);
    else if (rec.verified?.execute !== "full" || !rec.execute) {
      fail(errors, "TIDE_HARNESS_NOT_VERIFIED", `harness '${recordId}' is not execute-verified (execute=${rec.verified?.execute ?? "none"})`);
    }
  }

  // ── runtime preset collapse ───────────────────────────────────────────────
  const lanes = Object.keys(runtimePresets ?? {});
  if (lanes.length !== 3 || !lanes.includes("conductor") || !lanes.includes("worker") || !lanes.includes("gate")) {
    fail(errors, "TIDE_RUNTIME_PRESETS", "runtime presets must be exactly conductor / worker / gate");
  }
  const covered = [];
  for (const [lane, members] of Object.entries(runtimePresets ?? {})) {
    if (!Array.isArray(members) || members.length === 0) fail(errors, "TIDE_RUNTIME_PRESETS", `runtime preset '${lane}' has no permission roles`);
    for (const role of members ?? []) {
      if (!TIDE_PERMISSION_ROLES.includes(role)) fail(errors, "TIDE_RUNTIME_PRESETS", `runtime preset '${lane}' names unknown role '${role}'`);
      if (covered.includes(role)) fail(errors, "TIDE_RUNTIME_PRESETS", `role '${role}' is mapped to more than one runtime preset`);
      covered.push(role);
    }
  }
  for (const role of TIDE_PERMISSION_ROLES) {
    if (!covered.includes(role)) fail(errors, "TIDE_RUNTIME_PRESETS", `permission role '${role}' has no runtime preset`);
  }

  // ── fleet template ────────────────────────────────────────────────────────
  const fleet = fleetManifest?.fleet;
  const members = Array.isArray(fleet?.members) ? fleet.members : [];
  if (members.length !== TIDE_ROLE_COUNT) fail(errors, "TIDE_FLEET_MEMBERS", `fleet must keep all ${TIDE_ROLE_COUNT} permission members (got ${members.length})`);
  for (const role of TIDE_PERMISSION_ROLES) {
    if (!members.some((m) => m?.ref === role)) fail(errors, "TIDE_FLEET_MEMBER_MISSING", `fleet is missing member '${role}'`);
  }
  const orchestration = fleet?.orchestration ?? null;
  if (orchestration?.mode !== "supervisor") {
    fail(errors, "TIDE_FLEET_MODE", `fleet.orchestration.mode must be 'supervisor' (got ${JSON.stringify(orchestration?.mode)})`);
  }
  const handoffs = (orchestration?.edges ?? []).filter((e) => e?.kind === "handoff");
  if (handoffs.length > 0) {
    fail(errors, "TIDE_FLEET_HANDOFF_FORBIDDEN", `fleet must declare 0 handoff edges (got ${handoffs.length}: ${handoffs.map((e) => `${e.from}->${e.to}`).join(", ")})`);
  }
  const projected = members.map((m) => ({
    id: m.ref,
    parentId: m.parentRef ?? null,
    targetKind: m.target?.kind === "pack-preset" ? "persona" : m.target?.kind,
  }));
  const check = validateOrchestration({ members: projected, orchestration });
  if (!check.ok) errors.push(...check.errors.map((e) => ({ code: e.code ?? "TIDE_ORCHESTRATION_INVALID", error: e.error })));
  warnings.push(...check.warnings);

  // ── CLI-verb duty (merge-steward-lane 2.2 / 3.1) ──────────────────────────
  // Same double book as the MCP face, on the verb face: platform grants, pack
  // declares. `pending` is the cross-repo half that has not landed yet; it is
  // returned (a reader can see exactly which role still owes a declaration)
  // and never folded into `ok`.
  const cli = validateRoleCliVerbs({ cliVerbs, tideCommands, roleTools, rolesManifest });
  if (!cli.ok) errors.push(...cli.errors);

  return { ok: errors.length === 0, errors, warnings, cliVerbs: cli };
}
