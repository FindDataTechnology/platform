// skill-materialize.js — DB custom skills → SKILL.md files in a watched dir.
//
// dsh-skill-filesystem Chokidar-watches every dir in its customSkillDirs and
// hot-reloads SKILL.md add/change/unlink live (no process restart). The DB is
// the durable store; this module mirrors each custom_skills row into a
// <name>/SKILL.md file so the agent sees DB skills exactly like file skills —
// at startup AND on runtime CRUD.
//
// add-pack-agent-scoping: pack-owned rows (originPackId) materialize under a
// per-pack root (custom-skills/packs/<safePackId>/…), because the skills
// patch scopes by listing roots and discovery does not recurse — a pack's
// skills must live in a root of their own to be focusable. User rows keep the
// flat root. The DB stays the durable store: an installed pack re-materializes
// into the pack root on the first boot after upgrade, no user action.
//
// add-external-skill-install (刀二): a row may carry a directory tree — an
// auxiliary `files` map and captured upstream `frontmatter`. writeSkill then
// materializes the whole tree (SKILL.md + auxiliary files, reconciling stale
// ones away) and re-emits the stored frontmatter with name/description from
// the row. Rows without those fields (every legacy row) produce byte-identical
// output to before.
//
// Atomic writes (temp+rename) match documents.js / writeMcpPatch. The dir is a
// runtime artifact under PLATFORM_DATA_DIR (gitignored), rebuilt idempotently
// from the DB on startup.
import { mkdirSync, readlinkSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import yaml from "js-yaml";
import { atomicWriteTextSync } from "./lib/persistence.js";
import { planSkillAuxFiles, AUX_SKIP_REASONS } from "./lib/skill-files.js";
import { storeDir } from "./paths.js";
import { hashOf, record, hashTree, list, retract } from "./lib/applied-ledger.js";

const MATERIALIZE_DIR = storeDir("custom-skills");
// The reserved per-pack subtree. safeDir() can produce this segment for a
// skill literally named "packs" — see rebuildFromDb for how the two coexist.
const PACKS_SEGMENT = "packs";
const PACKS_DIR = join(MATERIALIZE_DIR, PACKS_SEGMENT);
// The reserved per-persona subtree INSIDE a pack root (add-persona-resource-
// sets D3). Same coexistence caveat: a pack skill literally named "personas"
// would collide — accepted quirk, mirrored from PACKS_SEGMENT.
export const PERSONAS_SEGMENT = "personas";
// The reserved custom-preset subtree (add-custom-presets D3): one compose
// root per preset under custom-skills/presets/<presetId>/ — symlinks to the
// materialized dirs wherever they live (user root or pack roots). Same
// coexistence caveat as PACKS_SEGMENT, same reconciliation rules.
export const PRESETS_SEGMENT = "presets";
const PRESETS_DIR = join(MATERIALIZE_DIR, PRESETS_SEGMENT);
// The skill-router subtree: one router skill per scope under
// custom-skills/router/<safeName>/. Same disposable-artifact contract as the
// per-pack/per-persona roots — rebuilt from the durable store on patch write.
export const ROUTER_SEGMENT = "router";
const ROUTER_DIR = join(MATERIALIZE_DIR, ROUTER_SEGMENT);
// Ledger provenance for every byte the router writes (design D6). Bump when
// the router content shape changes so an old ledger entry can be told apart.
export const SKILL_ROUTER_PACK_ID = "facet:skill-router";
export const SKILL_ROUTER_VERSION = 1;
// The router description must stay small enough to keep the router useful;
// names are dropped whole when the budget runs out, never cut mid-name.
export const ROUTER_DESCRIPTION_BUDGET = 1200;

// Sanitize a skill name into a safe filesystem segment. dsh-skill-filesystem
// keys skills off the frontmatter `name`, not the dir, so the dir name only
// needs to be filesystem-safe and stable across writes.
function safeDir(name) {
  return String(name).replace(/[^A-Za-z0-9._-]/g, "_");
}

/**
 * The on-disk segment for one skill name — the public form of `safeDir`.
 *
 * Callers that walk a composed root and look the entry back up in the DB MUST
 * key on this, not on the raw name: `dsh-skill-filesystem` keys skills off the
 * frontmatter `name`, so a perfectly valid skill called "数据 助手" lives in
 * `_____/`. A raw-name lookup silently sees zero skills for every such row.
 */
export function skillDirName(name) {
  return safeDir(name);
}

/**
 * Directory entries of `root` that are skill dirs, following symlinks.
 *
 * The persona and custom-preset compose roots LINK each skill dir
 * (`symlinkSync(..., "dir")`), and `Dirent.isDirectory()` is false for a link —
 * so a plain `filter((e) => e.isDirectory())` sees zero skills there. The
 * router composes from exactly these roots, which made routing a silent no-op
 * on custom presets and persona-scoped cells. Dangling links are skipped rather
 * than thrown on (a skills dir routinely outlives one target).
 */
export function listSkillDirNames(root) {
  let entries = [];
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (e.isDirectory()) { out.push(e.name); continue; }
    if (!e.isSymbolicLink()) continue;
    try { if (statSync(join(root, e.name)).isDirectory()) out.push(e.name); } catch { /* dangling link */ }
  }
  return out.sort();
}

// The root holding one pack's materialized skills.
export function packSkillsRoot(packId) {
  return join(PACKS_DIR, safeDir(packId));
}

// Every pack root that exists on disk — the full-mode skills patch lists them
// all (a focused preset lists only its own; see dsh-profile.deriveScope).
export function listPackSkillsRoots() {
  try {
    return readdirSync(PACKS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(PACKS_DIR, d.name));
  } catch {
    return []; // no packs subtree yet — nothing installed
  }
}

// The per-persona compose root (add-persona-resource-sets D3):
// packs/<packId>/personas/<agentId>/<skillName> → relative symlink into the
// pack root. Disposable runtime artifact like every root here — rebuilt from
// the durable store on every skills-patch write, never edited in place.
export function personaSkillsRoot(packId, agentId) {
  return join(packSkillsRoot(packId), PERSONAS_SEGMENT, safeDir(agentId));
}

// The per-preset compose root for a custom preset (add-custom-presets D3):
// presets/<presetId>/<skillName> → relative symlink into the user root or
// whichever pack root owns the skill. Same disposable-artifact contract.
export function customPresetSkillsRoot(presetId) {
  return join(PRESETS_DIR, safeDir(presetId));
}

// A row's root: pack-owned rows live under the pack root, user rows flat.
function rootFor(skill) {
  return skill?.originPackId ? packSkillsRoot(skill.originPackId) : MATERIALIZE_DIR;
}

function skillFilePath(skill) {
  return join(rootFor(skill), safeDir(skill.name), "SKILL.md");
}

// Render a custom_skills row into a SKILL.md the filesystem plugin can load.
// The body is the user's `content`; the frontmatter carries name+description.
// The runtime's parser THROWS on legacy camelCase invocation keys and then
// ignores the whole file, so those keys are filtered out here (storage-side
// filtering is the first line; this is the invariant guard).
const REJECTED_FRONTMATTER_KEYS = ["disableModelInvocation", "modelInvocable", "userInvocable"];

function renderSkillMd({ name, description, content, frontmatter }) {
  const desc = (description || "").replace(/\n/g, " ");
  if (frontmatter && typeof frontmatter === "object") {
    const kept = {};
    for (const [k, v] of Object.entries(frontmatter)) {
      if (REJECTED_FRONTMATTER_KEYS.includes(k)) continue;
      kept[k] = v;
    }
    // Platform record wins for name/description; every other stored field
    // (whenToUse, user-invocable, disable-model-invocation, metadata, …)
    // rides through so the runtime keeps consuming it.
    kept.name = name;
    kept.description = desc;
    const yamlText = yaml.dump(kept, { lineWidth: -1, noRefs: true }).trimEnd();
    return `---\n${yamlText}\n---\n\n${content || ""}\n`;
  }
  return `---\nname: ${name}\ndescription: ${desc}\n---\n\n${content || ""}\n`;
}

// A stored auxiliary path is written only when it stays inside the skill dir.
// The install path validated before storing; this is the last-line guard so a
// hand-edited DB value can never escape the tree.
function safeAuxPath(dir, relPath) {
  if (typeof relPath !== "string" || !relPath || relPath.includes("\0")) return null;
  const target = resolve(dir, relPath);
  if (target !== dir && !target.startsWith(dir + sep)) return null;
  return target;
}

// Last-line guards for the auxiliary tree. The pack-manifest / external-sources
// validators (PACK_LIMITS.maxSkillAuxFiles=64, maxSkillFileChars=512KiB) enforce
// these at parse/publish time, but a hand-edited DB row or a hand-built
// skillContents can skip those layers — the writer must not trust upstream.
// Kept in lockstep with PACK_LIMITS by scripts/test-compose-acp-skill-tree.mjs.
const MAX_AUX_FILES = 64;
const MAX_AUX_FILE_CHARS = 512 * 1024;

// Reconcile the skill dir against the stored auxiliary set: write each stored
// file (atomic), then delete files that are neither SKILL.md nor stored.
// `mode` is the serving-plane override (see writeSkillTree); null keeps the
// platform-store default (0600) every dsh-materialized row has always used.
//
// Which stored files become disk files is lib/skill-files.js planSkillAuxFiles,
// not a decision taken here: the same pure plan is unit-tested without a
// filesystem, and its text rule now admits LICENSE/NOTICE (a vendored skill's
// license must survive materialization — pack-skill-provenance D4).
function materializeAuxFiles(dir, files, mode = null) {
  const plan = planSkillAuxFiles(files, { maxFiles: MAX_AUX_FILES, maxFileChars: MAX_AUX_FILE_CHARS });
  if (plan.refused) {
    // Fail loud on the whole aux set rather than writing a partial tree that
    // would read as a complete skill while silently missing files.
    console.warn(`[skill-materialize] refusing ${plan.refused.count} auxiliary files (> ${plan.refused.maxFiles}); none written`);
    return;
  }
  for (const { path, reason } of plan.skipped) {
    if (reason === AUX_SKIP_REASONS.UNSAFE_PATH) console.warn(`[skill-materialize] skipping unsafe auxiliary path "${path}"`);
    else if (reason === AUX_SKIP_REASONS.SKILL_MD) console.warn(`[skill-materialize] skipping unsafe auxiliary path "${path}"`);
    else if (reason === AUX_SKIP_REASONS.NON_TEXT) console.warn(`[skill-materialize] skipping non-text auxiliary file "${path}"`);
    else console.warn(`[skill-materialize] skipping oversized auxiliary file "${path}"`);
  }
  const wanted = new Set();
  const opts = mode == null ? undefined : { mode };
  for (const { path, body } of plan.write) {
    const target = safeAuxPath(dir, path);
    if (!target) {
      console.warn(`[skill-materialize] skipping unsafe auxiliary path "${path}"`);
      continue;
    }
    wanted.add(target);
    mkdirSync(dirname(target), { recursive: true });
    // Bytes verbatim: no trimming, no header stripping. A vendored file's
    // SPDX header is what the publish preflight matches provenance against.
    atomicWriteTextSync(target, body, opts);
  }
  // Stale sweep: any file under the dir that is not SKILL.md and not in the
  // stored set is removed (a reinstall whose package dropped a file, junk).
  const walk = (d) => {
    let dirEntries = [];
    try { dirEntries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of dirEntries) {
      const p = join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (p === join(dir, "SKILL.md")) continue;
      if (!wanted.has(p)) {
        try { rmSync(p, { force: true }); } catch { /* best-effort */ }
      }
    }
  };
  walk(dir);
}

/**
 * The SKILL.md path for a row (exported so a writer can assert the file it just
 * materialized actually exists — promotion must not report success on a row
 * whose file never landed; see skill-evolution promote()).
 */
export function skillFilePathOf(skill) {
  return skillFilePath(skill);
}

// Write one skill's SKILL.md atomically (temp+rename), plus its auxiliary
// files when the row carries them. Returns true on success.
export function writeSkill(skill) {
  if (!skill || !skill.name) return false;
  if (skill.enabled === false) {
    removeSkill(skill);
    return true;
  }
  const file = skillFilePath(skill);
  atomicWriteTextSync(file, renderSkillMd(skill));
  if (skill.files && typeof skill.files === "object") {
    materializeAuxFiles(dirname(file), skill.files);
  }
  return true;
}

// Write one skill's whole directory tree at an ARBITRARY dir — not a DB row's
// own root — so every materializer that lands pack skills renders them the same
// way writeSkill does: SKILL.md (stored frontmatter re-emitted when the row
// carries one) plus the auxiliary `files` tree, reconciled.
//
// The ACP workspace materializer (agent-runner/compose-acp.js) needs exactly
// this at a harness-native target; it cannot call writeSkill because that
// resolves its own root from originPackId. A skill with NO frontmatter writes
// the body verbatim, which keeps the pre-tree callers byte-identical.
// `files` path escapes / SKILL.md collisions are the guard in materializeAuxFiles
// (safeAuxPath): skipped, never allowed to escape the dir.
//
// `mode` defaults to 0644, NOT the 0600 the platform store uses: the ACP
// workspace is read by a harness child that may run under a different uid than
// the materializer (ensureHomeOwnership's repair case), and a 0600 skill is the
// EACCES-on-its-own-skills brick that guard exists for. 0644 is also what the
// pre-tree ACP materializer's writeFileSync produced.
export function writeSkillTree(dir, skill = {}, { mode = 0o644 } = {}) {
  const fm = skill?.frontmatter && typeof skill.frontmatter === "object" ? skill.frontmatter : null;
  const fmName = typeof fm?.name === "string" && fm.name ? fm.name : null;
  const fmDesc = typeof fm?.description === "string" ? fm.description : "";
  const name = String(skill?.name ?? fmName ?? basename(dir));
  const description = String(skill?.description ?? fmDesc);
  const content = String(skill?.content ?? "");
  atomicWriteTextSync(
    join(dir, "SKILL.md"),
    fm ? renderSkillMd({ name, description, content, frontmatter: fm }) : content,
    { mode },
  );
  if (skill?.files && typeof skill.files === "object") {
    materializeAuxFiles(dir, skill.files, mode);
  }
  return join(dir, "SKILL.md");
}

// Remove one skill's materialized dir (Chokidar fires unlink → hot-remove).
// Accepts the row (or a row-shaped { name, originPackId }) so pack-owned
// skills remove from the pack root; a bare string keeps the legacy flat-root
// meaning (user skills).
export function removeSkill(skillOrName) {
  const skill = typeof skillOrName === "string" ? { name: skillOrName } : skillOrName;
  if (!skill?.name) return;
  const dir = join(rootFor(skill), safeDir(skill.name));
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* already gone */ }
}

// Remove a whole pack's root (uninstall). Skills skipped at install never
// materialized here — foreign same-named skills live in other roots and are
// untouched by design. The personas/ subtree lives inside the pack root, so
// it goes with it (add-persona-resource-sets D3).
export function removePackSkills(packId) {
  try { rmSync(packSkillsRoot(packId), { recursive: true, force: true }); } catch { /* already gone */ }
}

// Build (or rebuild) one persona's compose root: a dir of relative symlinks
// `packs/<packId>/personas/<agentId>/<skill>` → the skill's materialized dir.
// Idempotent from the caller-supplied owned rows: only names that are BOTH
// declared and owned-by-this-pack get a link (a declaration naming a skill
// skipped at install — a foreign collision — never materialized, so it
// silently narrows; the install report is the truth, D5). An absent/empty
// declaration yields no root at all (a stale root is removed). Returns the
// root path, or null when nothing should exist.
//
// add-focus-overlay: `declaredSkills` may be null with an `overlay` present —
// the whole-pack owned set is then the base the diff applies over (the forced
// compose-root path for an adjusted undeclared persona). The overlay's
// removeSkills drops members; its addSkills draws from `addableRows` — the
// locally-materialized universe the caller passes (every enabled custom-skill
// row, any pack or the user root) — so a skill owned by ANOTHER pack composes
// into the role through a cross-root link and stops when its pack leaves.
// Adds that resolve to nothing (renamed away, pack uninstalled) are dangling:
// ignored silently with one warn, like the MCP layer.
export function buildPersonaSkillsRoot(packId, agentId, declaredSkills, ownedRows, overlay = null, addableRows = null) {
  const root = personaSkillsRoot(packId, agentId);
  const owned = new Set((ownedRows ?? []).map((r) => r?.name).filter(Boolean));
  const addable = new Map((addableRows ?? []).map((r) => [r?.name, r]).filter(([n]) => n));
  // Declared set when declared; whole-pack ONLY when an overlay adjusts an
  // undeclared persona (the forced compose-root path) — with no overlay the
  // absent-declaration contract stands: no root at all.
  const base = Array.isArray(declaredSkills)
    ? declaredSkills
    : overlay ? [...owned] : [];
  let wanted = [...new Set(base)].filter((n) => owned.has(n));
  let danglingAdds = [];
  if (overlay) {
    const removed = new Set(overlay.removeSkills ?? []);
    wanted = wanted.filter((n) => !removed.has(n));
    for (const name of overlay.addSkills ?? []) {
      if (wanted.includes(name)) continue;
      if (addable.has(name)) wanted.push(name);
      else danglingAdds.push(name);
    }
  }
  // One skill name → its symlink target, relative to the persona root:
  // this pack's own root (`../../<skill>`), another pack's root
  // (`../../../<pack>/<skill>`), or the flat user root (`../../../<skill>`).
  const targetFor = (name) => {
    if (owned.has(name)) return join("..", "..", safeDir(name));
    const row = addable.get(name);
    if (row?.originPackId && row.originPackId !== packId) {
      return join("..", "..", "..", safeDir(row.originPackId), safeDir(name));
    }
    return join("..", "..", "..", safeDir(name));
  };
  if (wanted.length === 0) {
    try { rmSync(root, { recursive: true, force: true }); } catch { /* already gone */ }
    return null;
  }
  if (danglingAdds.length) {
    console.warn(`[skill-materialize] overlay dangling skill adds ignored: [${danglingAdds.join(", ")}]`);
  }
  mkdirSync(root, { recursive: true });
  const wantedDirs = new Set(wanted.map((n) => safeDir(n)));
  // Wipe stale entries (a name dropped from the declaration, or junk).
  let entries = [];
  try { entries = readdirSync(root); } catch { /* root absent */ }
  for (const entry of entries) {
    if (!wantedDirs.has(entry)) {
      try { rmSync(join(root, entry), { recursive: true, force: true }); } catch { /* best-effort */ }
    }
  }
  for (const name of wanted) {
    const link = join(root, safeDir(name));
    const target = targetFor(name);
    let current = null;
    try { current = readlinkSync(link); } catch { /* absent or not a link */ }
    if (current === target) continue; // idempotent — already the right link
    try { rmSync(link, { recursive: true, force: true }); } catch { /* best-effort */ }
    symlinkSync(target, link, "dir");
  }
  return root;
}

// Build (or rebuild) one custom preset's compose root
// (presets/<presetId>/<skill> → relative symlink). The declared set IS the
// row's reference list, and it draws from the WHOLE enabled-materialized
// universe (`enabledRows`, any pack's root or the user root) — the DB rows
// behind those dirs are the availability truth, so a reference whose pack
// uninstalled simply drops out here and returns on reinstall
// (composition-time truth, add-custom-presets D3). The overlay applies the
// same add/remove rules as pack roles; dangling adds warn once and are inert.
// Returns the root path, or null when nothing composes (empty declaration —
// the preset focuses to the baseline alone; a stale root is removed).
export function buildCustomPresetSkillsRoot(presetId, declaredSkills, enabledRows, overlay = null) {
  const root = customPresetSkillsRoot(presetId);
  const addable = new Map((enabledRows ?? []).map((r) => [r?.name, r]).filter(([n]) => n));
  const available = new Set(addable.keys());
  let wanted = [...new Set(declaredSkills ?? [])].filter((n) => available.has(n));
  let danglingAdds = [];
  if (overlay) {
    const removed = new Set(overlay.removeSkills ?? []);
    wanted = wanted.filter((n) => !removed.has(n));
    for (const name of overlay.addSkills ?? []) {
      if (wanted.includes(name)) continue;
      if (addable.has(name)) wanted.push(name);
      else danglingAdds.push(name);
    }
  }
  if (wanted.length === 0) {
    try { rmSync(root, { recursive: true, force: true }); } catch { /* already gone */ }
    return null;
  }
  if (danglingAdds.length) {
    console.warn(`[skill-materialize] overlay dangling skill adds ignored: [${danglingAdds.join(", ")}]`);
  }
  mkdirSync(root, { recursive: true });
  const wantedDirs = new Set(wanted.map((n) => safeDir(n)));
  let entries = [];
  try { entries = readdirSync(root); } catch { /* root absent */ }
  for (const entry of entries) {
    if (!wantedDirs.has(entry)) {
      try { rmSync(join(root, entry), { recursive: true, force: true }); } catch { /* best-effort */ }
    }
  }
  for (const name of wanted) {
    const link = join(root, safeDir(name));
    // presets/<id>/<skill> sits two levels above MATERIALIZE_DIR, so both
    // targets are two `..` hops: the flat user root (`../../<skill>`) or
    // another pack's root (`../../packs/<pack>/<skill>`) — unlike the pack
    // persona root's three-hop layout.
    const row = addable.get(name);
    const target = row?.originPackId
      ? join("..", "..", PACKS_SEGMENT, safeDir(row.originPackId), safeDir(name))
      : join("..", "..", safeDir(name));
    let current = null;
    try { current = readlinkSync(link); } catch { /* absent or not a link */ }
    if (current === target) continue; // idempotent — already the right link
    try { rmSync(link, { recursive: true, force: true }); } catch { /* best-effort */ }
    symlinkSync(target, link, "dir");
  }
  return root;
}

// Remove one custom preset's compose root (preset deletion). Cross-pack
// materialized dirs it linked into are other owners' content — untouched.
export function removeCustomPresetSkills(presetId) {
  try { rmSync(customPresetSkillsRoot(presetId), { recursive: true, force: true }); } catch { /* already gone */ }
}

// ── Skill routing (openspec: harness-skill-router) ───────────────────────────
// One router skill replaces N individual descriptions in the system prompt.
// The router body is the only description the model sees; each routed skill is
// still callable by name through a stub (or, on harnesses without a stub face,
// by reading the path the body gives).

function frontmatterOf(skill) {
  const fm = skill?.frontmatter;
  if (!fm) return null;
  return typeof fm === "string" ? (() => { try { return JSON.parse(fm); } catch { return null; } })() : fm;
}

/**
 * Skills that stay direct (and therefore keep their own description): user
 * said user-invocable only, user said model must not auto-invoke, the user
 * kept it direct, it already has a same-named entry in the target, or the
 * caller explicitly excluded it. Pure: callers pass the live rows, never a
 * materialized router member table.
 */
export function routedSkills({ skills, directOverrides = [], targetExistingNames = [], keepOut = [] }) {
  const direct = new Set(directOverrides);
  const existing = new Set(targetExistingNames);
  const keep = new Set(keepOut);
  return (skills ?? []).filter((s) => {
    if (!s?.name) return false;
    const fm = frontmatterOf(s);
    if (fm && fm["user-invocable"] === false) return false;
    if (fm && fm["disable-model-invocation"] === true) return false;
    if (direct.has(s.name) || existing.has(s.name) || keep.has(s.name)) return false;
    return true;
  });
}

// Build the router description: whole skill names that fit, then a remainder
// note. Never emit half a skill name, even when the budget is tiny.
export function routerDescription(skills, budget = ROUTER_DESCRIPTION_BUDGET) {
  const list = skills ?? [];
  const count = String(list.length);
  const suffix = (omitted) => `另有 ${omitted} 个，列在本技能正文`;
  if (list.length === 0) return `技能路由：无被路由技能`;
  let out = `${count} 个技能经路由读取：`;
  const included = [];
  for (const s of list) {
    const candidate = included.length ? `${out}, ${s.name}` : `${out}${s.name}`;
    if (candidate.length > budget) break;
    out = candidate;
    included.push(s.name);
  }
  const omitted = list.length - included.length;
  if (omitted === 0) return out.replace(/：$/, "");
  const withSuffix = `${out}—${suffix(omitted)}`;
  if (withSuffix.length <= budget) return withSuffix;
  const bare = `${count} 个技能经路由读取，${suffix(omitted)}`;
  if (bare.length <= budget) return bare;
  return suffix(omitted).slice(0, budget);
}

function renderRouterMd({ name, skills }) {
  const rows = (skills ?? []).map((s) => {
    const skillMd = join(resolve(s.dir), "SKILL.md");
    return `- **${s.name}**\n  描述：${String(s.description || "").replace(/\n/g, " ")}\n  文件：${skillMd}`;
  });
  return `---\nname: ${name}\ndescription: ${routerDescription(skills)}\n---\n\n` +
    `需要某个技能时，先读它的 SKILL.md 再遵循其内容。\n\n${rows.join("\n")}\n`;
}

export function routerRootPath(name) {
  return join(ROUTER_DIR, safeDir(name));
}

/**
 * Write one scope's router skill: SKILL.md plus .skills/<skill> symlinks to
 * each routed skill's own directory. `extraSymlinkSkills` are linked but not
 * listed in the body (direct skills that must stay callable alongside the
 * router). Idempotent; refuses when the router dir would live inside a routed
 * skill dir (self-reference would make the symlink loop back on itself).
 */
export function buildRouterRoot({ name, skills, extraSymlinkSkills = [], root = routerRootPath(name), harness = null } = {}) {
  const routed = (skills ?? []).filter((s) => s?.name && s?.dir);
  const extras = (extraSymlinkSkills ?? []).filter((s) => s?.name && s?.dir);
  const routerRoot = resolve(root);
  for (const s of routed) {
    const skillDir = resolve(s.dir);
    if (routerRoot === skillDir || routerRoot.startsWith(skillDir + sep)) {
      throw new Error(`router dir ${routerRoot} is inside routed skill dir ${skillDir}; refusing to create a self-referencing router`);
    }
  }
  mkdirSync(join(routerRoot, ".skills"), { recursive: true });
  atomicWriteTextSync(join(routerRoot, "SKILL.md"), renderRouterMd({ name, skills: routed }));
  const wanted = new Set([...routed.map((s) => safeDir(s.name)), ...extras.map((s) => safeDir(s.name))]);
  let entries = [];
  try { entries = readdirSync(join(routerRoot, ".skills")); } catch { /* absent */ }
  for (const entry of entries) {
    if (!wanted.has(entry)) {
      try { rmSync(join(routerRoot, ".skills", entry), { recursive: true, force: true }); } catch { /* best-effort */ }
    }
  }
  for (const s of [...routed, ...extras]) {
    const link = join(routerRoot, ".skills", safeDir(s.name));
    const target = relative(dirname(link), resolve(s.dir));
    let current = null;
    try { current = readlinkSync(link); } catch { /* absent or not a link */ }
    if (current === target) continue; // idempotent — already the right link
    try { rmSync(link, { recursive: true, force: true }); } catch { /* best-effort */ }
    symlinkSync(target, link, "dir");
  }
  if (harness) {
    record({
      harness, kind: "skills", path: routerRoot, hash: hashTree(routerRoot),
      packId: SKILL_ROUTER_PACK_ID, version: String(SKILL_ROUTER_VERSION),
    });
  }
  return routerRoot;
}

// The stub is a real SKILL.md: YAML frontmatter MUST start on the first byte
// (dsh's parser reads `---` at file start), so the managed-block marker lives
// in the body, not above the frontmatter. The ledger records the body marker;
// retract finds it there.
// The exact bytes `applied-ledger.retract` will hash for a marker: from
// `<!-- marker:begin -->` through `<!-- marker:end -->`, inclusive.
function managedBlockOf(text, marker) {
  const begin = `<!-- ${marker}:begin -->`;
  const end = `<!-- ${marker}:end -->`;
  const start = text.indexOf(begin);
  const stop = text.indexOf(end);
  if (start === -1 || stop === -1 || stop < start) return "";
  return text.slice(start, stop + end.length);
}

function stubText(name, skillMd) {
  const marker = stubMarker(name);
  return `---\nname: ${name}\ndescription: ""\ndisable-model-invocation: true\n---\n\n<!-- ${marker}:begin -->\n使用 /${name} 调用。完整技能文件：${skillMd}\n<!-- ${marker}:end -->\n`;
}

function stubMarker(name) {
  return `facet:skill-router:stub:${safeDir(name)}`;
}

/**
 * Write user-only stubs for routed skills in a sibling `stubRoot` tree.
 * `readers` names every harness that reads the directory; `understands`
 * decides whether that harness honors disable-model-invocation. When not every
 * reader honors the flag the whole directory is skipped — a leaked description
 * is worse than a direct skill.
 */
export function writeRoutingStubs({ root, skills, readers = [], understands = () => false, stubRoot = null } = {}) {
  const list = (skills ?? []).filter((s) => s?.name && s?.dir);
  if (list.length === 0) return { written: 0 };
  if (!readers.length || !readers.every((r) => understands(r))) {
    return { written: 0, reason: readers.length ? "not every harness reading this directory understands disable-model-invocation" : "no reader harness declared" };
  }
  // Stubs live in a sibling tree, not inside the router dir: the router record
  // is a tree hash, and retracting a stub must not make the router look edited.
  const stubsDir = stubRoot ? resolve(stubRoot) : resolve(root + ".stubs");
  mkdirSync(stubsDir, { recursive: true });
  let written = 0;
  for (const s of list) {
    const link = join(stubsDir, safeDir(s.name));
    const skillMd = join(resolve(s.dir), "SKILL.md");
    const text = stubText(s.name, skillMd).trimEnd();
    rmSync(link, { recursive: true, force: true });
    mkdirSync(link, { recursive: true });
    atomicWriteTextSync(join(link, "SKILL.md"), text);
    // `retract` hashes the block BETWEEN the markers (not the whole file), and
    // the marker now sits in the body below the frontmatter — so the recorded
    // hash must be the block's own bytes.
    record({
      harness: readers[0], kind: "commands", path: join(link, "SKILL.md"),
      hash: hashOf(managedBlockOf(text, stubMarker(s.name))),
      marker: stubMarker(s.name), packId: SKILL_ROUTER_PACK_ID, version: String(SKILL_ROUTER_VERSION),
    });
    written += 1;
  }
  return { written, stubRoot: stubsDir };
}

// A command stub for a commands-dir harness (Claude Code): one markdown file
// whose name is the slash command and whose body loads the real skill.
export function writeRouterCommandStubs({ dir, skills, harness = "claude-code" } = {}) {
  const list = (skills ?? []).filter((s) => s?.name && s?.dir);
  if (list.length === 0) return { written: 0 };
  mkdirSync(dir, { recursive: true });
  let written = 0;
  for (const s of list) {
    const file = join(dir, `${safeDir(s.name)}.md`);
    const skillMd = join(resolve(s.dir), "SKILL.md");
    const marker = `facet:skill-router:command:${safeDir(s.name)}`;
    const text = `<!-- ${marker}:begin -->\n# /${s.name}\n\nRead the skill file and follow it: ${skillMd}\n<!-- ${marker}:end -->\n`;
    atomicWriteTextSync(file, text);
    record({
      harness, kind: "commands", path: file, hash: hashOf(managedBlockOf(text, marker)),
      marker, packId: SKILL_ROUTER_PACK_ID, version: String(SKILL_ROUTER_VERSION),
    });
    written += 1;
  }
  return { written };
}

// Retract every router-written byte for one harness: stub/command files first
// (so their paths still exist), then the router directory itself. A hand-edited
// stub comes back as MODIFIED and is left for the caller to confirm.
export function retractRouterWrites(harness = "dsh") {
  const records = list({ harness, packId: SKILL_ROUTER_PACK_ID })
    .sort((a, _b) => (a.kind === "skills" ? 1 : -1));
  const out = { removed: 0, modified: 0, missing: 0 };
  for (const rec of records) {
    const res = retract(rec);
    if (res.outcome === "removed") out.removed += 1;
    else if (res.outcome === "modified") out.modified += 1;
    else if (res.outcome === "missing") out.missing += 1;
  }
  return out;
}

// Rebuild both materialization roots from the DB: wipe stale entries, write
// every enabled row. Idempotent — safe to call on every startup. Returns the
// list of skills that failed to write (caller may retry).
export function rebuildFromDb(listCustomSkills) {
  let failures = [];
  mkdirSync(MATERIALIZE_DIR, { recursive: true });
  const rows = listCustomSkills() || [];
  const userRows = rows.filter((s) => !s.originPackId);
  const packRows = rows.filter((s) => s.originPackId);

  // Flat root: wipe stale dirs not backed by a current USER row. This is also
  // the no-action migration — pack rows no longer belong here, so their
  // pre-scoping flat dirs are stale by definition and are rewritten into the
  // pack root below. The reserved `packs` and `presets` subtrees are skipped
  // here and reconciled next (packs) / at patch-write time (presets); the one
  // collision (a user skill literally named "packs") materializes as
  // packs/SKILL.md and survives like any user dir.
  const liveFlat = new Set(userRows.map((s) => safeDir(s.name)));
  let entries = [];
  try { entries = readdirSync(MATERIALIZE_DIR); } catch { /* dir absent */ }
  for (const entry of entries) {
    if (entry === PACKS_SEGMENT || entry === PRESETS_SEGMENT) continue;
    if (!liveFlat.has(entry)) {
      try { rmSync(join(MATERIALIZE_DIR, entry), { recursive: true, force: true }); }
      catch { /* best-effort */ }
    }
  }

  // Pack roots: a root with no current rows is stale (uninstalled pack, or
  // junk); inside a live root, skill dirs the pack no longer owns go too
  // (an upgrade that dropped a skill). The reserved personas/ subtree is
  // reconciled by buildPersonaSkillsRoot at patch-write time — skip it here.
  const byPack = new Map();
  for (const s of packRows) {
    const key = safeDir(s.originPackId);
    if (!byPack.has(key)) byPack.set(key, []);
    byPack.get(key).push(s);
  }
  for (const packRoot of listPackSkillsRoots()) {
    const packKey = basename(packRoot);
    if (!byPack.has(packKey)) {
      try { rmSync(packRoot, { recursive: true, force: true }); } catch { /* best-effort */ }
      continue;
    }
    const livePack = new Set(byPack.get(packKey).map((s) => safeDir(s.name)));
    let skillDirs = [];
    try { skillDirs = readdirSync(packRoot); } catch { /* root absent */ }
    for (const d of skillDirs) {
      if (d === PERSONAS_SEGMENT) continue;
      if (!livePack.has(d)) {
        try { rmSync(join(packRoot, d), { recursive: true, force: true }); } catch { /* best-effort */ }
      }
    }
  }

  for (const skill of rows) {
    try {
      if (!writeSkill(skill)) failures.push(skill.name);
    } catch (e) {
      console.warn(`[skill-materialize] write failed for "${skill.name}": ${e.message}`);
      failures.push(skill.name);
    }
  }
  return { dir: MATERIALIZE_DIR, failures };
}

export { MATERIALIZE_DIR };
