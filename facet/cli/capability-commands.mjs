// ── facet capability: capability-set/1 assembly command family ──────────────
//
// The user-facing surface of capability assembly (kernel:
// packages/facet-kernel/src/capability-assembly.js, host catalog:
// lib/capability-catalog.js):
//
//   facet capability catalog [--packs-dir <dir>] [--pack <id>] [--json]
//       List the capability atoms of the packs in the directory (default: the
//       repo packs/, or dist/guides in a published install; FACET_PACKS_DIR
//       overrides). Declared atoms (manifest.capabilities[]) come first, then
//       derived atoms for undeclared skills / mcpServers.
//
//   facet capability resolve --goal "<text>" [--role <r>] [--require <id,id>]
//          [--max-tokens N] [--max-optional N] [--allow-permission <a,b>]*
//          [--allow-all-permissions] [--principal <kind:id> --rbac-policies <file>]
//          [--packs-dir <dir>]
//       Assemble a capability-set/1 snapshot for the goal: required (explicit
//       --require ∪ role atoms ∪ dependency closure) + ranked optional within
//       the token budget and optional cap + deferred one-line pointers +
//       excluded (permission). Permissions are fail-closed: no grant, no atom
//       that declares permissions. Grants come from --allow-permission flags
//       and/or the agent RBAC decision point (--principal + --rbac-policies:
//       each catalog permission is decided as action "call" on resource
//       "capability:<permission>" with defaultEffect "deny"; decisions are
//       reported as permissionDecisions[]). Output is one JSON object per
//       line; errors are structured JSON on stderr ({ok:false,error:{code,message,details?}}).
//
//   facet capability profile list|resolve ...
//       Team/role capability profiles (capability-profile/1, kernel
//       packages/facet-kernel/src/capability-profile.js): `list` shows the
//       profiles under capability-profiles/ (FACET_PROFILES_DIR / --profiles-dir);
//       `resolve --profile <file>` resolves each role's needs into a
//       capability-set/1 snapshot + context manifest. Declared `permissions`
//       are requests only — grants come from --allow-permission and/or the RBAC
//       decision point (--principal + --rbac-policies); ungranted atoms end up
//       excluded(reason=permission) (required ones → PERMISSION_DENIED).
//
//   facet capability attribute|propose ...
//       Verification-driven growth loop (kernel capability-attribution.js):
//       `attribute` joins work-store tasks/evidence/ledger capabilitySet refs
//       with the catalog into per-capability attribution (selection, execution
//       entry rate, acceptance pass rate, deferred/excluded distributions, cost
//       deviation vs real usage tokens); `propose` turns it into human-approval
//       revision drafts for capability-manifest / resource / team-profile /
//       verification-system (drafts only, never auto-applied).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { catalogFromPacksDir } from "../../lib/capability-catalog.js";
import {
  normalizeRbacPolicies,
  parsePrincipalSpec,
  permissionsFromCatalog,
  rbacPermissionDecisions,
} from "../../lib/capability-permissions.js";
import {
  defaultProfilesDir,
  loadCapabilityProfileFile,
  loadCapabilityProfilesDir,
} from "../../lib/capability-profiles.js";
import { capabilityAttribution, proposeCapabilityRevisions } from "../../packages/facet-kernel/src/capability-attribution.js";
import { resolveCapabilitySet } from "../../packages/facet-kernel/src/capability-assembly.js";
import { resolveCapabilityProfile } from "../../packages/facet-kernel/src/capability-profile.js";
import { createWorkStore } from "../../packages/facet-kernel/src/work-store.js";
import { resolveWorkRoot, resolveWorkSpace } from "./work-session.mjs";

export const CAPABILITY_USAGE = [
  "usage: facet capability <catalog|resolve|profile|attribute|propose> [options]",
  "",
  "  catalog [--packs-dir <dir>] [--pack <id>] [--json]",
  "  resolve --goal <text> [--role <r>] [--require <id,id>] [--max-tokens N]",
  "          [--max-optional N] [--allow-permission <a,b>]... [--allow-all-permissions]",
  "          [--principal <kind:id> --rbac-policies <file>] [--packs-dir <dir>] [--json]",
  "  profile list [--profiles-dir <dir>] [--json]",
  "  profile resolve --profile <file> [--role <id>] [--packs-dir <dir>]",
  "          [--allow-permission <a,b>]... [--allow-all-permissions]",
  "          [--principal <kind:id> --rbac-policies <file>] [--json]",
  "  attribute [--root <dir>] [--space <name>] [--since <iso>] [--until <iso>]",
  "          [--store <postgres-url>] [--packs-dir <dir>] [--json]",
  "  propose   (same inputs as attribute) [--json]",
  "",
  "common options: --packs-dir <dir>   pack directory (default: repo packs/ or FACET_PACKS_DIR)",
  "                --json              accepted explicitly (output is JSON by default)",
  "rbac options:   --principal <kind:id>      ask the agent RBAC decision point for declared permissions",
  "                --rbac-policies <file>    JSON policies ([...] or {policies:[...]}); needs --principal",
  "profile options: --profiles-dir <dir>  directory of capability profiles (default: repo capability-profiles/)",
  "work options:   --root <dir> --space <name> --store <url>   work book read by attribute/propose",
].join("\n");

const BOOLEAN_FLAGS = new Set(["json", "help", "allow-all-permissions"]);
const REPEATABLE_FLAGS = new Set(["allow-permission", "require"]);

function parseCapabilityArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else {
        const next = argv[i + 1];
        if (next === undefined || (typeof next === "string" && next.startsWith("--"))) {
          value = true;
        } else {
          value = next;
          i += 1;
        }
      }
      if (REPEATABLE_FLAGS.has(name)) {
        const list = Array.isArray(flags[name]) ? flags[name] : [];
        const parts = typeof value === "string" ? value.split(",").map((s) => s.trim()).filter(Boolean) : [];
        flags[name] = [...list, ...parts];
      } else {
        flags[name] = value;
      }
      continue;
    }
    positional.push(token);
  }
  return { flags, positional };
}

function usageError(message) {
  return Object.assign(new Error(message), { code: "USAGE", exitCode: 2 });
}

function logOf(deps) {
  return typeof deps.log === "function" ? deps.log : (line) => console.log(line);
}

function logErrorOf(deps) {
  return typeof deps.logError === "function" ? deps.logError : (line) => console.error(line);
}

function errorPayload(err) {
  const code = typeof err?.code === "string" && err.code ? err.code : "CAPABILITY_CLI_ERROR";
  return {
    ok: false,
    error: {
      code,
      message: err?.message || String(err),
      ...(err?.details && typeof err.details === "object" ? { details: err.details } : {}),
    },
  };
}

/** Default packs directory: deps.packsDir > FACET_PACKS_DIR > repo packs/ > dist/guides. */
export function defaultPacksDir(deps = {}) {
  if (typeof deps.packsDir === "string" && deps.packsDir) return path.resolve(deps.packsDir);
  const env = deps.env ?? process.env;
  if (typeof env?.FACET_PACKS_DIR === "string" && env.FACET_PACKS_DIR.trim()) return path.resolve(env.FACET_PACKS_DIR.trim());
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const cand of [path.resolve(here, "..", "..", "packs"), path.join(here, "dist", "guides")]) {
    if (fs.existsSync(path.join(cand, "facet-guide", "manifest.json"))) return cand;
  }
  return null;
}

function positiveIntFlag(flags, name) {
  const raw = flags[name];
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || Math.floor(n) !== n) throw usageError(`--${name} needs a positive integer (got '${raw}')`);
  return n;
}

function readPoliciesJson(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    throw Object.assign(new Error(`cannot read rbac policies file '${filePath}': ${err?.code ?? err?.message ?? err}`), {
      code: "INVALID_POLICY",
      details: { file: filePath },
    });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw Object.assign(new Error(`rbac policies file '${filePath}' is not valid JSON: ${err?.message || err}`), {
      code: "INVALID_POLICY",
      details: { file: filePath },
    });
  }
}

/**
 * Permission grants for one resolve: static --allow-permission flags (and
 * --allow-all-permissions) unioned with grants from the agent RBAC decision
 * point when --principal + --rbac-policies are given. Both RBAC flags must be
 * given together; a missing flag is a USAGE error, an unreadable/invalid policy
 * document is INVALID_POLICY — never silently treated as "no permissions".
 * Returns `{permissions, permissionDecisions|null}`.
 */
export function resolvePermissionFlags(flags, atoms) {
  const base = Array.isArray(flags["allow-permission"]) ? flags["allow-permission"] : [];
  const permissions = [...base];
  if (flags["allow-all-permissions"] === true) permissions.push("*");
  const hasPrincipal = flags.principal !== undefined;
  const hasPolicies = flags["rbac-policies"] !== undefined;
  if (!hasPrincipal && !hasPolicies) return { permissions, permissionDecisions: null };
  if (hasPrincipal !== hasPolicies) throw usageError("--principal <kind:id> and --rbac-policies <file> must be given together");
  if (typeof flags.principal !== "string" || !flags.principal.trim()) throw usageError("--principal needs <kind:id>");
  if (typeof flags["rbac-policies"] !== "string" || !flags["rbac-policies"].trim()) throw usageError("--rbac-policies needs <file>");
  const principal = parsePrincipalSpec(flags.principal);
  const policiesFile = path.resolve(flags["rbac-policies"]);
  const normalized = normalizeRbacPolicies(readPoliciesJson(policiesFile));
  if (!normalized.ok) {
    throw Object.assign(new Error(`invalid rbac policies: ${normalized.errors.join("; ")}`), {
      code: "INVALID_POLICY",
      details: { file: policiesFile, errors: normalized.errors },
    });
  }
  const decided = rbacPermissionDecisions({
    principal,
    policies: normalized.policies,
    permissions: permissionsFromCatalog(atoms),
  });
  return {
    permissions: [...new Set([...permissions, ...decided.granted])],
    permissionDecisions: decided.decisions,
  };
}

function cmdCatalog({ flags, positional, deps }) {
  if (positional.length > 1) throw usageError(`catalog takes no positional arguments (got '${positional[1]}')`);
  const packsDir = flags["packs-dir"] ? path.resolve(String(flags["packs-dir"])) : defaultPacksDir(deps);
  if (!packsDir) throw Object.assign(new Error("找不到 packs 目录——传 --packs-dir <dir> 或设 FACET_PACKS_DIR"), { code: "PACKS_DIR_NOT_FOUND" });
  const { atoms, skipped, packCount } = catalogFromPacksDir(packsDir);
  const packFilter = typeof flags.pack === "string" ? flags.pack.trim() : null;
  const rows = packFilter ? atoms.filter((a) => a.pack === packFilter) : atoms;
  const out = {
    ok: true,
    packsDir,
    packs: packCount,
    count: rows.length,
    atoms: rows.map((a) => ({
      id: a.id,
      pack: a.pack,
      kind: a.kind,
      ref: a.ref,
      summary: a.summary,
      cost: a.cost ?? null,
      origin: a.origin,
      ...(a.roles?.length ? { roles: a.roles } : {}),
      ...(a.permissions?.length ? { permissions: a.permissions } : {}),
      ...(a.requires?.length ? { requires: a.requires } : {}),
    })),
    skipped,
  };
  logOf(deps)(JSON.stringify(out));
  return 0;
}

function cmdResolve({ flags, positional, deps }) {
  if (positional.length > 1) throw usageError(`resolve takes no positional arguments (got '${positional[1]}')`);
  const goal = typeof flags.goal === "string" ? flags.goal.trim() : "";
  if (!goal) throw usageError("resolve needs --goal <text>");
  const packsDir = flags["packs-dir"] ? path.resolve(String(flags["packs-dir"])) : defaultPacksDir(deps);
  if (!packsDir) throw Object.assign(new Error("找不到 packs 目录——传 --packs-dir <dir> 或设 FACET_PACKS_DIR"), { code: "PACKS_DIR_NOT_FOUND" });
  const { atoms, skipped, packCount } = catalogFromPacksDir(packsDir);
  const { permissions, permissionDecisions } = resolvePermissionFlags(flags, atoms);
  const role = typeof flags.role === "string" ? flags.role.trim() : null;
  const required = flags.require ?? [];
  const budget = {};
  const maxTokens = positiveIntFlag(flags, "max-tokens");
  if (maxTokens !== undefined) budget.maxTokens = maxTokens;
  const maxOptional = positiveIntFlag(flags, "max-optional");
  const capabilitySet = resolveCapabilitySet({
    goal,
    role,
    catalog: atoms,
    permissions,
    budget,
    required,
    ...(maxOptional !== undefined ? { maxOptional } : {}),
  });
  logOf(deps)(
    JSON.stringify({
      ok: true,
      packsDir,
      packs: packCount,
      skipped,
      capabilitySet,
      ...(permissionDecisions ? { permissionDecisions } : {}),
    }),
  );
  return 0;
}

function parseInstantFlag(raw, name) {
  if (raw === true) throw usageError(`${name} needs an ISO instant or epoch milliseconds`);
  const text = String(raw ?? "").trim();
  if (!text) throw usageError(`${name} needs an ISO instant or epoch milliseconds`);
  if (/^\d+$/.test(text)) return Number(text);
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw usageError(`${name} is not a valid instant: ${text}`);
  return ms;
}

function strFlagValue(flags, name) {
  const v = flags[name];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function resolvePacksDir(flags, deps) {
  if (flags["packs-dir"] === true) throw usageError("--packs-dir needs a directory");
  const dir = flags["packs-dir"] !== undefined ? path.resolve(String(flags["packs-dir"])) : defaultPacksDir(deps);
  if (!dir) throw Object.assign(new Error("找不到 packs 目录——传 --packs-dir <dir> 或设 FACET_PACKS_DIR"), { code: "PACKS_DIR_NOT_FOUND" });
  if (!fs.existsSync(dir)) throw Object.assign(new Error(`packs directory does not exist: ${dir}`), { code: "INVALID_CATALOG", details: { packsDir: dir } });
  return dir;
}

/**
 * Load a capability profile by file path or bare id (id looked up under
 * defaultProfilesDir as `<id>.yaml|.yml|.json`). Missing → PROFILE_NOT_FOUND.
 */
export function loadProfileRef(profileRef, deps = {}) {
  const raw = typeof profileRef === "string" ? profileRef.trim() : "";
  if (!raw) throw usageError("--profile needs a profile file path or id");
  const direct = path.resolve(raw);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return loadCapabilityProfileFile(direct);
  if (!raw.includes("/") && !raw.includes("\\")) {
    const dir = defaultProfilesDir(deps);
    if (dir) {
      for (const name of [`${raw}.yaml`, `${raw}.yml`, `${raw}.json`]) {
        const cand = path.join(dir, name);
        if (fs.existsSync(cand)) return loadCapabilityProfileFile(cand);
      }
    }
  }
  throw Object.assign(new Error(`capability profile '${raw}' not found`), { code: "PROFILE_NOT_FOUND", details: { profile: raw } });
}

/**
 * Permission grants for a profile resolve. Declared `permissions` are requests
 * only; grants = static --allow-permission / --allow-all-permissions flags ∪
 * RBAC allow verdicts (--principal + --rbac-policies, fail-closed, no cache).
 * Returns `{ grants: {[roleId]: string[]}, decisionsByRole, rbac }`.
 */
export function profileGrantsFromFlags({ flags, profile, onlyRole = null }) {
  const hasPrincipal = flags.principal !== undefined;
  const hasPolicies = flags["rbac-policies"] !== undefined;
  if (hasPrincipal !== hasPolicies) throw usageError("--principal <kind:id> and --rbac-policies <file> must be given together");
  let principal = null;
  let policies = null;
  if (hasPrincipal) {
    if (typeof flags.principal !== "string" || !flags.principal.trim()) throw usageError("--principal needs <kind:id>");
    if (typeof flags["rbac-policies"] !== "string" || !flags["rbac-policies"].trim()) throw usageError("--rbac-policies needs <file>");
    principal = parsePrincipalSpec(flags.principal);
    const policiesFile = path.resolve(flags["rbac-policies"]);
    const normalized = normalizeRbacPolicies(readPoliciesJson(policiesFile));
    if (!normalized.ok) {
      throw Object.assign(new Error(`invalid rbac policies: ${normalized.errors.join("; ")}`), {
        code: "INVALID_POLICY",
        details: { file: policiesFile, errors: normalized.errors },
      });
    }
    policies = normalized.policies;
  }
  const staticPermissions = [...(Array.isArray(flags["allow-permission"]) ? flags["allow-permission"] : [])];
  if (flags["allow-all-permissions"] === true) staticPermissions.push("*");
  const rolesInScope = profile.roles.filter((r) => onlyRole == null || r.id === onlyRole);
  const requestedAll = [...new Set(rolesInScope.flatMap((r) => r.permissions ?? []))].sort();
  const rbac = principal ? rbacPermissionDecisions({ principal, policies, permissions: requestedAll }) : null;
  const grantAll = staticPermissions.includes("*");
  const grants = {};
  const decisionsByRole = {};
  for (const role of rolesInScope) {
    const requested = [...new Set(role.permissions ?? [])];
    const granted = new Set(staticPermissions.filter((p) => p !== "*"));
    if (grantAll) granted.add("*");
    const roleDecisions = [];
    for (const permission of requested) {
      const decision = rbac?.decisions.find((d) => d.permission === permission) ?? null;
      if (decision && decision.verdict === "allow") granted.add(permission);
      if (decision) roleDecisions.push(decision);
    }
    grants[role.id] = [...granted];
    decisionsByRole[role.id] = roleDecisions;
  }
  return { grants, decisionsByRole, rbac };
}

function cmdProfile({ flags, positional, deps }) {
  const action = positional[1] ?? "list";
  if (action === "list") {
    if (positional.length > 2) throw usageError(`profile list takes no positional arguments (got '${positional[2]}')`);
    const dir = flags["profiles-dir"] !== undefined ? path.resolve(String(flags["profiles-dir"])) : defaultProfilesDir(deps);
    if (!dir) throw Object.assign(new Error("找不到 capability-profiles 目录——传 --profiles-dir <dir> 或设 FACET_PROFILES_DIR"), { code: "PROFILES_DIR_NOT_FOUND" });
    const { profiles, skipped } = loadCapabilityProfilesDir(dir);
    logOf(deps)(
      JSON.stringify({
        ok: true,
        profilesDir: dir,
        count: profiles.length,
        profiles: profiles.map(({ file, profile }) => ({
          file: path.basename(file),
          id: profile.id,
          name: profile.name ?? profile.id,
          roles: profile.roles.map((r) => r.id),
        })),
        skipped,
      }),
    );
    return 0;
  }
  if (action === "resolve") {
    if (positional.length > 2) throw usageError(`profile resolve takes no positional arguments (got '${positional[2]}')`);
    const fileFlag = strFlagValue(flags, "profile");
    if (!fileFlag) throw usageError("profile resolve needs --profile <file>");
    const { file, profile } = loadProfileRef(fileFlag, deps);
    const packsDir = resolvePacksDir(flags, deps);
    const { atoms, skipped, packCount } = catalogFromPacksDir(packsDir);
    if (!Array.isArray(atoms) || atoms.length === 0) {
      throw Object.assign(new Error(`capability catalog is empty (packsDir=${packsDir})`), { code: "INVALID_CATALOG", details: { packsDir, skipped } });
    }
    if (flags.role === true) throw usageError("--role needs a role id");
    const onlyRole = strFlagValue(flags, "role");
    if (onlyRole != null && !profile.roles.some((r) => r.id === onlyRole)) {
      throw usageError(`--role '${onlyRole}' is not declared in profile '${profile.id}' (roles: ${profile.roles.map((r) => r.id).join(", ")})`);
    }
    const { grants, decisionsByRole, rbac } = profileGrantsFromFlags({ flags, profile, onlyRole });
    const resolved = resolveCapabilityProfile({ profile, catalog: atoms, grants, onlyRole });
    if (rbac) {
      for (const roleEntry of resolved.roles) roleEntry.permissionDecisions = decisionsByRole[roleEntry.roleId] ?? [];
    }
    logOf(deps)(JSON.stringify({ ok: true, profilePath: file, packsDir, packs: packCount, skipped, resolved }));
    return 0;
  }
  throw usageError(`unknown profile action '${action}' (expected list|resolve)`);
}

// Read the work book the same way `facet work` does: same root/space/store
// resolution, same backend switch — attribution never reads a second book.
function readWorkBook({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const root = resolveWorkRoot({ root: strFlagValue(flags, "root"), env, home: deps.home });
  const space = resolveWorkSpace({ space: strFlagValue(flags, "space"), env });
  const storeUrl =
    strFlagValue(flags, "store") ??
    (typeof env?.FACET_WORK_STORE_URL === "string" && env.FACET_WORK_STORE_URL ? env.FACET_WORK_STORE_URL : null);
  const backend =
    typeof env?.FACET_WORK_STORE_BACKEND === "string" && env.FACET_WORK_STORE_BACKEND
      ? env.FACET_WORK_STORE_BACKEND
      : storeUrl
        ? "postgres"
        : "auto";
  const store = createWorkStore({ dir: path.join(root, "work"), backend, url: storeUrl });
  try {
    return {
      root,
      space,
      backend: store.backend ?? backend,
      tasks: store.listTasks(space),
      evidence: store.listRecords("evidence"),
      ledger: store.listRecords("ledger"),
    };
  } finally {
    store.close?.();
  }
}

function attributionInputs({ flags, deps }) {
  const book = readWorkBook({ flags, deps });
  const packsDir = flags["packs-dir"] !== undefined ? path.resolve(String(flags["packs-dir"])) : defaultPacksDir(deps);
  let atoms = [];
  let packs = 0;
  let skipped = [];
  if (packsDir && fs.existsSync(packsDir)) ({ atoms, skipped, packCount: packs } = catalogFromPacksDir(packsDir));
  const window = {};
  if (flags.since !== undefined) window.since = parseInstantFlag(flags.since, "--since");
  if (flags.until !== undefined) window.until = parseInstantFlag(flags.until, "--until");
  const attribution = capabilityAttribution({
    tasks: book.tasks,
    evidence: book.evidence,
    ledger: book.ledger,
    catalog: atoms,
    window: Object.keys(window).length > 0 ? window : null,
  });
  return { book, packsDir, packs, skipped, attribution };
}

function cmdAttribute({ flags, positional, deps }) {
  if (positional.length > 1) throw usageError(`attribute takes no positional arguments (got '${positional[1]}')`);
  const { book, packsDir, packs, skipped, attribution } = attributionInputs({ flags, deps });
  logOf(deps)(JSON.stringify({ ok: true, root: book.root, space: book.space, backend: book.backend, packsDir, packs, skipped, attribution }));
  return 0;
}

function cmdPropose({ flags, positional, deps }) {
  if (positional.length > 1) throw usageError(`propose takes no positional arguments (got '${positional[1]}')`);
  const { book, packsDir, packs, skipped, attribution } = attributionInputs({ flags, deps });
  const proposals = proposeCapabilityRevisions(attribution, { generatedAt: new Date().toISOString() });
  logOf(deps)(JSON.stringify({ ok: true, root: book.root, space: book.space, backend: book.backend, packsDir, packs, skipped, attribution, proposals }));
  return 0;
}

/**
 * Entry point for `facet capability ...`. Returns the process exit code.
 * `deps` is injectable for tests: env / packsDir / profilesDir / log / logError.
 */
export async function capabilityMain(argv = [], deps = {}) {
  const { flags, positional } = parseCapabilityArgs(Array.isArray(argv) ? argv : []);
  const sub = positional[0] ?? "help";
  try {
    if (sub === "help" || flags.help === true) {
      logOf(deps)(CAPABILITY_USAGE);
      return 0;
    }
    switch (sub) {
      case "catalog":
        return cmdCatalog({ flags, positional, deps });
      case "resolve":
        return cmdResolve({ flags, positional, deps });
      case "profile":
        return cmdProfile({ flags, positional, deps });
      case "attribute":
        return cmdAttribute({ flags, positional, deps });
      case "propose":
        return cmdPropose({ flags, positional, deps });
      default:
        throw Object.assign(new Error(`unknown capability subcommand '${sub}'`), { code: "UNKNOWN_COMMAND", exitCode: 2 });
    }
  } catch (err) {
    const payload = errorPayload(err);
    logErrorOf(deps)(JSON.stringify(payload));
    if (Number.isInteger(err?.exitCode)) return err.exitCode;
    if (payload.error.code === "USAGE" || payload.error.code === "UNKNOWN_COMMAND") return 2;
    return 1;
  }
}