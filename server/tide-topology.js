// Tide topology contract (tide-v2-task-lease-acp-workers ③).
//
// The six PERMISSION roles are not six resident turns: runtime materialization
// collapses them into conductor / worker / gate. This module is the single
// declaration + validation of that mapping, and it pins the pack facts the
// change requires (skills, per-role tool faces, implementer harness, supervisor
// mode with zero handoffs). Validation stays pure — callers pass parsed
// manifests; `readTidePackInputs` below is the one place that touches disk.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getHarness } from "../lib/harness-catalog.js";
import { validateOrchestration } from "./fleet-orchestration.js";

export const TIDE_PERMISSION_ROLES = Object.freeze([
  "tide-dispatch",
  "tide-proposer",
  "tide-implementer",
  "tide-reviewer",
  "tide-verifier",
  "tide-steward",
]);

// Six permission labels -> three runtime presets. Every label appears exactly
// once; proposer rides the conductor lane (it opens changes, it does not run a
// resident loop of its own).
export const TIDE_RUNTIME_PRESETS = Object.freeze({
  conductor: Object.freeze(["tide-dispatch", "tide-proposer", "tide-steward"]),
  worker: Object.freeze(["tide-implementer"]),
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

export const TIDE_ROLE_TOOLS = Object.freeze({
  "tide-dispatch": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
  "tide-proposer": Object.freeze(["memory_query", "memory_read_page", "memory_write_page", "blueprint_drafts_list"]),
  "tide-implementer": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
  "tide-reviewer": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
  "tide-verifier": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
  "tide-steward": Object.freeze(["memory_query", "memory_read_page", "memory_write_page"]),
});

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

function skillContentOk(content) {
  if (typeof content !== "string" || !content.startsWith("---")) return false;
  return /name:\s*tide-openspec-workflow/.test(content) && /description:\s*\S/.test(content);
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
  if (!skill || !skillContentOk(skill.content)) {
    fail(errors, "TIDE_SKILL_MISSING", `roles pack must declare '${TIDE_SKILL}' with full SKILL.md content (frontmatter name+description)`);
  }
  const agents = Array.isArray(rolesManifest?.agents) ? rolesManifest.agents : [];
  const ids = agents.map((a) => a?.id);
  if (agents.length !== 6) fail(errors, "TIDE_ROLE_COUNT", `roles pack must declare exactly 6 permission roles (got ${agents.length})`);
  for (const role of TIDE_PERMISSION_ROLES) {
    if (!ids.includes(role)) fail(errors, "TIDE_ROLE_MISSING", `roles pack is missing permission role '${role}'`);
  }
  if (new Set(ids).size !== ids.length) fail(errors, "TIDE_ROLE_DUPLICATE", "roles pack declares duplicate agent ids");

  const mcpByName = new Map(
    (Array.isArray(rolesManifest?.mcpServers) ? rolesManifest.mcpServers : []).map((m) => [m?.registryName, m]),
  );
  for (const agent of agents) {
    const role = agent?.id;
    if (!TIDE_PERMISSION_ROLES.includes(role)) continue;
    const skillsRef = agent?.resources?.skills;
    if (!Array.isArray(skillsRef) || !skillsRef.includes(TIDE_SKILL)) {
      fail(errors, "TIDE_ROLE_SKILL_MISSING", `role '${role}' must narrow resources.skills to '${TIDE_SKILL}'`);
    }
    const tools = agent?.resources?.mcpTools;
    if (!tools || typeof tools !== "object" || Array.isArray(tools)) {
      fail(errors, "TIDE_ROLE_MCP_TOOLS_REQUIRED", `role '${role}' must declare resources.mcpTools by evidence duty`);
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
        continue;
      }
      for (const tool of list) {
        declared.add(tool);
        if (!packList.includes(tool)) {
          fail(errors, "TIDE_ROLE_MCP_TOOLS_WIDEN", `role '${role}' tool '${tool}' is outside the pack allowlist for '${server}'`);
        }
        const policy = roleTools[role] ?? [];
        if (!policy.includes(tool)) {
          fail(errors, "TIDE_ROLE_MCP_TOOLS_WIDEN", `role '${role}' tool '${tool}' exceeds its duty-level tool face`);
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
    if (keptServers) {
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
  if (members.length !== 6) fail(errors, "TIDE_FLEET_MEMBERS", `fleet must keep all 6 permission members (got ${members.length})`);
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
