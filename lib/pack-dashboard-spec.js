// ── Pack-native dashboard spec (openspec: pack-native-dashboards D1–D4) ─────
//
// One definition of what a manifest `dashboard` section may say, shared by the
// three places that must agree: the manifest validator (`lib/pack-manifest.js`
// — both the publish gate and the cell install gate), the installer
// (`pack-store.js`, which materializes the bytes), and the host route
// (`facet/pack-dashboard-routes.js`, which serves them). A second copy of these
// rules anywhere is the bug this module exists to prevent.
//
// `dashboard` (a pack carrying its own UI code) is NOT the derived dashboard
// pillar (`lib/pack-pillars.js` → `derivePillars(manifest).dashboard`, built
// from `console.blocks`). They coexist on purpose: `console` is the declarative
// face the platform renders with zero code, `dashboard` is the code face the
// platform only hosts. Neither degrades into the other.
//
// The section is an ASSET POINTER, not configuration: no URL / endpoint /
// credential key at any depth (the same structural discipline as the console
// section — `findForbiddenKey` is imported, not re-implemented). The bytes
// themselves ride `dashboard.files`, a path→text map with the exact posture of
// `skill.files`: the market manifest is the only install channel for a pack, so
// whatever makes it into an install must be inside it. There is deliberately no
// second transport that could deliver "the same" dashboard with different bytes.
//
// Zero server deps: node builtins only. The manifest validator imports this
// module in the gateway process.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { findForbiddenKey } from "./console-blocks-spec.js";
import { isTextFilePath, safePackagePath } from "./skill-files.js";

// The audit file written next to the materialized assets. It is the per-file
// hash record ("who wrote these bytes, and are they still the ones the pack
// declared"), never read by the host route — the route serves declared assets
// only, so a tampered audit file cannot widen what is reachable.
export const DASHBOARD_AUDIT_FILE = "dashboard.json";

// Reserved store subdirectory (under PLATFORM_DATA_DIR) — one tree per pack.
export const DASHBOARD_STORE_SUBDIR = "pack-dashboards";

export const DASHBOARD_LIMITS = Object.freeze({
  // Policy ceiling (proposal: maxDashboardBytes): a dashboard that needs more
  // than this is a bundle nobody audits. Chars, not bytes, for the per-file cap
  // — matching maxSkillFileChars' convention; the aggregate is real UTF-8 bytes
  // because it is a disk/transfer bound, not a content bound.
  maxDashboardBytes: 2 * 1024 * 1024,
  maxDashboardFileChars: 512 * 1024,
  maxDashboardFiles: 64,
  maxTitleChars: 80,
  // iframe height hint. Bounded so a declaration cannot ask a host for a
  // 10-screen-tall frame; the host is free to clamp further.
  minHeight: 120,
  maxHeight: 4000,
  // A pack is a product bundle, not a dashboard farm: a bounded list keeps the
  // manifest, install preview and hub readable while supporting several boards
  // per pack (pack-native-dashboards multiple-dashboards extension).
  maxDashboards: 8,
});

// The only keys a legacy single `dashboard` section may carry. `files` is the
// asset carrier; the other four are the pointer. Anything else is refused by
// name. Kept as the legacy contract so existing tests and packs stay unchanged.
export const DASHBOARD_SECTION_KEYS = Object.freeze(["entry", "assetsDir", "title", "height", "files", "requiredGroups"]);

// A `dashboards[]` entry is the same asset pointer plus a stable id used in the
// hosted URL and catalog key. `id` is URL-safe so a dashboard href is stable.
export const DASHBOARD_ENTRY_KEYS = Object.freeze(["id", ...DASHBOARD_SECTION_KEYS]);
export const DASHBOARD_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// The reserved directory under a pack's dashboard root where multiple boards
// live (`<root>/.dashboards/<id>/`). A dot-prefixed segment cannot collide with
// a declared assetsDir (dotfiles are refused everywhere) and keeps the legacy
// single-dashboard layout byte-identical at the pack root.
export const DASHBOARD_MULTI_SUBDIR = ".dashboards";

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** A path segment that is safe to use as one directory name. */
export function safePackSegment(packId) {
  return String(packId).replace(/[^A-Za-z0-9._-]/g, "_");
}

/**
 * Normalize a declared `assetsDir` to a bracketed-free relative directory
 * ("web/", "web", "./web/" → "web"). Returns null for anything that is not a
 * plain relative directory inside the pack: absolute paths, drive letters,
 * backslashes, NUL, `..` segments, and the empty/root directory (a dashboard
 * that owns the whole pack root would make every skill file reachable under
 * the dashboard URL).
 */
export function normalizeAssetsDir(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const clean = safePackagePath(raw.replace(/\/+$/, ""));
  if (!clean) return null;
  return clean;
}

/** Does `path` (pack-root-relative) sit inside `assetsDir`? */
export function isWithinAssetsDir(path, assetsDir) {
  if (typeof path !== "string" || typeof assetsDir !== "string" || !assetsDir) return false;
  return path.startsWith(`${assetsDir}/`);
}

/** `path` relative to `assetsDir`, or null when it is not inside it. */
export function dashboardRelPath(path, assetsDir) {
  if (!isWithinAssetsDir(path, assetsDir)) return null;
  const rel = path.slice(assetsDir.length + 1);
  return rel || null;
}

function isDotfilePath(path) {
  return path.split("/").some((seg) => seg.startsWith("."));
}

function byteLength(text) {
  return Buffer.byteLength(String(text ?? ""), "utf8");
}

/** sha256 of one asset body — the per-file audit value. */
export function dashboardFileHash(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

/**
 * The store directory of one pack's dashboard assets. Pure path arithmetic so
 * the installer and the host route can never disagree about where the bytes
 * live: both call this with their own store base.
 */
export function dashboardRootFor(baseDir, packId, dashboardId = null) {
  const packRoot = join(baseDir, safePackSegment(packId));
  // No id → the legacy single-dashboard root (the pack directory itself).
  // A multi-dashboard id lives in a dot-prefixed subdir that no declared
  // assetsDir can collide with (dotfiles are refused by the validator).
  if (dashboardId === null || dashboardId === undefined) return packRoot;
  return join(packRoot, DASHBOARD_MULTI_SUBDIR, safePackSegment(dashboardId));
}

function validateDashboardFields(section, limits, { at = "dashboard", allowedKeys = DASHBOARD_SECTION_KEYS } = {}) {
  const errors = [];
  if (section === undefined || section === null) return errors;
  if (!isPlainObject(section)) {
    errors.push({ error: `${at} must be an object`, entry: at });
    return errors;
  }

  for (const key of Object.keys(section)) {
    if (!allowedKeys.includes(key)) {
      errors.push({
        error: `${at} has unknown key '${key}' (only ${allowedKeys.join(", ")})`,
        entry: at,
      });
    }
  }

  // The console posture, inherited verbatim: a declaration is exposure, not
  // configuration. Checked structurally at every depth, so a nested object
  // cannot smuggle `url`/`token` past the top-level key scan.
  const forbidden = findForbiddenKey(section, at);
  if (forbidden) {
    errors.push({
      error: `${at} must not carry a data-access key (found '${forbidden}')`,
      entry: forbidden,
    });
  }

  const assetsDir = normalizeAssetsDir(section.assetsDir);
  if (!assetsDir) {
    errors.push({
      error: `${at}.assetsDir must be a relative directory inside the pack (no absolute path, no '..', not the pack root)`,
      entry: `${at}.assetsDir`,
    });
  }

  if (typeof section.title !== "string" || !section.title.trim()) {
    errors.push({ error: `${at}.title must be a non-empty string`, entry: `${at}.title` });
  } else if (section.title.length > limits.maxTitleChars) {
    errors.push({
      error: `${at}.title must be at most ${limits.maxTitleChars} characters`,
      entry: `${at}.title`,
    });
  }

  if (section.requiredGroups !== undefined) {
    if (
      !Array.isArray(section.requiredGroups) ||
      section.requiredGroups.length > 32 ||
      section.requiredGroups.some((g) => typeof g !== "string" || !g.trim() || g.length > 80)
    ) {
      errors.push({
        error: `${at}.requiredGroups must be an array of at most 32 non-empty group names`,
        entry: `${at}.requiredGroups`,
      });
    }
  }

  if (section.height !== undefined) {
    if (
      !Number.isInteger(section.height) ||
      section.height < limits.minHeight ||
      section.height > limits.maxHeight
    ) {
      errors.push({
        error: `${at}.height must be a whole number of pixels between ${limits.minHeight} and ${limits.maxHeight}`,
        entry: `${at}.height`,
      });
    }
  }

  const entry = typeof section.entry === "string" ? safePackagePath(section.entry) : null;
  if (!entry) {
    errors.push({
      error: `${at}.entry must be a relative path inside the pack (no absolute path, no '..')`,
      entry: `${at}.entry`,
    });
  } else if (assetsDir && !isWithinAssetsDir(entry, assetsDir)) {
    errors.push({
      error: `${at}.entry '${entry}' must live inside ${at}.assetsDir '${assetsDir}/'`,
      entry: `${at}.entry`,
    });
  } else if (isDotfilePath(entry)) {
    errors.push({ error: `${at}.entry '${entry}' must not be a dotfile`, entry: `${at}.entry` });
  }

  const files = section.files;
  if (!isPlainObject(files) || Object.keys(files).length === 0) {
    errors.push({
      error: `${at}.files must carry the dashboard's static assets (a path→text map, like skill.files)`,
      entry: `${at}.files`,
    });
    return errors;
  }

  const paths = Object.keys(files);
  if (paths.length > limits.maxDashboardFiles) {
    errors.push({
      error: `${at}.files accepts at most ${limits.maxDashboardFiles} entries`,
      entry: `${at}.files`,
    });
  }

  let totalBytes = 0;
  for (const rawPath of paths) {
    const entryPath = `${at}.files['${rawPath}']`;
    const clean = safePackagePath(rawPath);
    if (!clean) {
      errors.push({ error: "asset path must stay inside the pack (no absolute path, no '..')", entry: entryPath });
      continue;
    }
    if (isDotfilePath(clean)) {
      errors.push({ error: `asset '${clean}' must not be a dotfile`, entry: entryPath });
      continue;
    }
    if (assetsDir && !isWithinAssetsDir(clean, assetsDir)) {
      errors.push({
        error: `asset '${clean}' must live inside ${at}.assetsDir '${assetsDir}/'`,
        entry: entryPath,
      });
      continue;
    }
    const body = files[rawPath];
    if (typeof body !== "string") {
      errors.push({ error: "asset body must be a string (text assets only in v1)", entry: entryPath });
      continue;
    }
    if (!isTextFilePath(clean, body.slice(0, 64))) {
      errors.push({ error: `asset '${clean}' is not a text asset (v1 carries html/js/css/json/svg…)`, entry: entryPath });
      continue;
    }
    if (body.length > limits.maxDashboardFileChars) {
      errors.push({
        error: `asset '${clean}' is ${body.length} chars, above the ${limits.maxDashboardFileChars} char per-file limit`,
        entry: entryPath,
      });
      continue;
    }
    totalBytes += byteLength(body);
  }

  if (totalBytes > limits.maxDashboardBytes) {
    errors.push({
      error: `${at} assets total ${totalBytes} bytes, above the ${limits.maxDashboardBytes} byte limit`,
      entry: `${at}.files`,
      code: "dashboard_too_large",
    });
  }

  if (entry && assetsDir && isWithinAssetsDir(entry, assetsDir) && !Object.hasOwn(files, entry)) {
    errors.push({
      error: `${at}.entry '${entry}' is not among ${at}.files (the pack must carry the file it points at)`,
      entry: `${at}.entry`,
      code: "dashboard_entry_missing",
    });
  }

  return errors;
}

/**
 * Validate a manifest `dashboard` section. Pure; returns [] when absent.
 * Errors use the shape the manifest validator already speaks
 * ({ error, entry?, code? }). Legacy single-dashboard contract, unchanged.
 */
export function validateDashboardSection(section, limits = DASHBOARD_LIMITS) {
  return validateDashboardFields(section, limits, { at: "dashboard", allowedKeys: DASHBOARD_SECTION_KEYS });
}

/** Validate one `dashboards[]` entry: legacy fields plus a URL-safe unique id. */
export function validateDashboardEntry(entry, limits = DASHBOARD_LIMITS, { at = "dashboard" } = {}) {
  const errors = [];
  if (entry === undefined || entry === null) return errors;
  if (!isPlainObject(entry)) return [{ error: `${at} must be an object`, entry: at }];
  if (typeof entry.id !== "string" || !DASHBOARD_ID_RE.test(entry.id)) {
    errors.push({
      error: `${at}.id must match [a-z0-9][a-z0-9._-]{0,63} (URL-safe, stable in hosted dashboard URLs)`,
      entry: `${at}.id`,
    });
  }
  errors.push(...validateDashboardFields(entry, limits, { at, allowedKeys: DASHBOARD_ENTRY_KEYS }));
  return errors;
}

/** Validate a manifest `dashboards` array (multiple boards in one pack). */
export function validateDashboardsSection(dashboards, limits = DASHBOARD_LIMITS, { legacyDashboard = false } = {}) {
  const errors = [];
  if (dashboards === undefined || dashboards === null) return errors;
  if (!Array.isArray(dashboards)) {
    return [{ error: "dashboards must be an array of dashboard entries", entry: "dashboards" }];
  }
  if (dashboards.length === 0) {
    return [{ error: "dashboards must declare at least one dashboard when present (omit the section for none)", entry: "dashboards" }];
  }
  if (dashboards.length > limits.maxDashboards) {
    errors.push({
      error: `dashboards accepts at most ${limits.maxDashboards} entries`,
      entry: "dashboards",
    });
  }
  const seen = new Map();
  if (legacyDashboard) seen.set("default", "dashboard");
  dashboards.forEach((entry, i) => {
    const at = `dashboards[${i}]`;
    errors.push(...validateDashboardEntry(entry, limits, { at }));
    const id = typeof entry?.id === "string" ? entry.id : "";
    if (id) {
      if (seen.has(id)) {
        errors.push({
          error: `dashboard id '${id}' is declared twice (first at ${seen.get(id)})`,
          entry: `${at}.id`,
          code: "dashboard_id_duplicate",
        });
      } else {
        seen.set(id, at);
      }
    }
  });
  return errors;
}

/**
 * Normalize the two manifest spellings into one ordered descriptor list.
 * Legacy `dashboard` becomes `{ id: "default", legacy: true }`; `dashboards[]`
 * entries keep their declared id and `{ legacy: false }`. Pure and total.
 */
export function normalizeDashboardDeclarations(manifest) {
  const out = [];
  const legacy = manifest?.dashboard;
  if (isPlainObject(legacy)) {
    out.push({ id: "default", legacy: true, section: legacy });
  }
  const many = manifest?.dashboards;
  if (Array.isArray(many)) {
    for (const entry of many) {
      if (!isPlainObject(entry)) continue;
      const id = typeof entry.id === "string" && DASHBOARD_ID_RE.test(entry.id) ? entry.id : null;
      if (!id) continue;
      out.push({ id, legacy: false, section: entry });
    }
  }
  return out;
}

/** Find one declared dashboard descriptor by id (or the legacy default). */
export function findDashboardDeclaration(manifest, dashboardId = null) {
  const decls = normalizeDashboardDeclarations(manifest);
  if (!decls.length) return null;
  if (!dashboardId) {
    // Bare URL: legacy single dashboard first; a pack declaring only
    // `dashboards[]` also serves its first board at the old bare URL when the
    // caller did not ask for a specific id.
    return decls.find((d) => d.legacy) ?? decls[0];
  }
  return decls.find((d) => d.id === dashboardId) ?? null;
}

/**
 * Turn a validated section into the install plan: the exact bytes to write,
 * where, and their hashes. Pure over the section — no filesystem. `ok` is
 * false when the section would not validate, and callers must not write a
 * partial plan (an install that silently drops one asset reads as a complete
 * dashboard that is broken).
 */
export function planDashboardAssets(section, limits = DASHBOARD_LIMITS) {
  const isEntry = isPlainObject(section) && Object.hasOwn(section, "id");
  const errors = isEntry
    ? validateDashboardEntry(section, limits, { at: "dashboard" })
    : validateDashboardSection(section, limits);
  if (errors.length > 0) return { ok: false, errors, files: [] };

  const assetsDir = normalizeAssetsDir(section.assetsDir);
  const files = Object.keys(section.files)
    .sort()
    .map((rawPath) => {
      const path = safePackagePath(rawPath);
      const text = section.files[rawPath];
      return {
        path,
        rel: dashboardRelPath(path, assetsDir),
        text,
        bytes: byteLength(text),
        sha256: dashboardFileHash(text),
      };
    });

  return {
    ok: true,
    errors: [],
    ...(isEntry ? { id: section.id } : {}),
    entry: safePackagePath(section.entry),
    assetsDir,
    title: section.title,
    height: section.height ?? null,
    files,
    fileCount: files.length,
    totalBytes: files.reduce((n, f) => n + f.bytes, 0),
  };
}

/**
 * Validate + plan every dashboard a manifest declares (legacy `dashboard` plus
 * optional `dashboards[]`). Pure. A single invalid board fails the whole pack
 * plan — never a partial install that claims success while dropping a board.
 */
export function planPackDashboards(manifest, limits = DASHBOARD_LIMITS) {
  const errors = [];
  const legacy = isPlainObject(manifest?.dashboard);
  if (manifest?.dashboard !== undefined && manifest?.dashboard !== null) {
    errors.push(...validateDashboardSection(manifest.dashboard, limits));
  }
  const manyErrors = validateDashboardsSection(manifest?.dashboards, limits, { legacyDashboard: legacy });
  if (manyErrors.length) {
    // Re-label errors under their declared array path for callers that merge
    // into the manifest error stream. validateDashboardsSection already uses
    // `dashboards[i]...`; legacy dashboard errors stay `dashboard...`.
    errors.push(...manyErrors);
  }
  if (errors.length > 0) return { ok: false, errors, dashboards: [] };

  const plans = [];
  for (const decl of normalizeDashboardDeclarations(manifest)) {
    const plan = planDashboardAssets(decl.section, limits);
    if (!plan.ok) return { ok: false, errors: plan.errors, dashboards: [] };
    plans.push({
      ...plan,
      id: decl.id,
      legacy: decl.legacy,
      rootKey: decl.legacy ? null : decl.id,
    });
  }
  return { ok: true, errors: [], dashboards: plans };
}

/**
 * The disclosure a host shows before/at install (spec: 人对可执行前端有知情权).
 * Accepts a plan or a raw section; a section that does not plan cleanly still
 * discloses what it claims, with `valid: false` — a preview must never render
 * an invalid declaration as if it were installable.
 */
export function dashboardDisclosure(sectionOrPlan, limits = DASHBOARD_LIMITS) {
  if (!sectionOrPlan) return null;
  const plan = sectionOrPlan.files && Array.isArray(sectionOrPlan.files) && "ok" in sectionOrPlan
    ? sectionOrPlan
    : planDashboardAssets(sectionOrPlan, limits);
  if (!plan.files || plan.files.length === 0) {
    // Invalid-but-declared: disclose the claimed shape without pretending it plans.
    return {
      present: true,
      valid: false,
      title: typeof sectionOrPlan.title === "string" ? sectionOrPlan.title : null,
      entry: typeof sectionOrPlan.entry === "string" ? sectionOrPlan.entry : null,
      assetsDir: normalizeAssetsDir(sectionOrPlan.assetsDir),
      fileCount: isPlainObject(sectionOrPlan.files) ? Object.keys(sectionOrPlan.files).length : 0,
      bytes: isPlainObject(sectionOrPlan.files)
        ? Object.values(sectionOrPlan.files).reduce((n, v) => n + byteLength(v), 0)
        : 0,
      files: [],
    };
  }
  return {
    present: true,
    valid: plan.ok === true,
    title: plan.title ?? null,
    entry: plan.entry ?? null,
    assetsDir: plan.assetsDir ?? null,
    fileCount: plan.fileCount,
    bytes: plan.totalBytes,
    files: plan.files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 })),
  };
}

// ── Materialization (installer side) ────────────────────────────────────────

function readAudit(root) {
  try {
    const doc = JSON.parse(readFileSync(join(root, DASHBOARD_AUDIT_FILE), "utf8"));
    return doc && typeof doc === "object" ? doc : null;
  } catch {
    return null;
  }
}

function listFilesUnder(root, dir = root, out = []) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const abs = join(dir, e.name);
    if (e.isDirectory()) listFilesUnder(root, abs, out);
    else if (e.isFile()) out.push(relative(root, abs).split(sep).join("/"));
  }
  return out;
}

/**
 * Write one pack's dashboard assets under `root`, reconciling against what a
 * previous version left there (spec: 更新时按资产集差量替换与旧文件清理).
 *
 * - `plan === null` → the pack no longer declares a dashboard: the tree goes.
 * - Files the new plan does not declare are removed, so an upgrade can never
 *   leave an executable artifact from the old version reachable at the same URL.
 * - `dashboard.json` records title/entry/assetsDir + per-file sha256 and the
 *   aggregate hash; it is written LAST, so a crash mid-write leaves a tree the
 *   next install reconciles rather than an audit file that vouches for bytes
 *   that are not there.
 *
 * Returns { written, removed, fileCount, totalBytes, hash } or null when the
 * pack has no dashboard.
 */
export function materializeDashboardAssets({ root, plan, preserve = [] }) {
  if (!plan) {
    const existed = readAudit(root) !== null || listFilesUnder(root).length > 0;
    if (existed) rmSync(root, { recursive: true, force: true });
    return null;
  }
  if (!plan.ok) {
    throw Object.assign(new Error("Cannot materialize an invalid dashboard plan"), {
      code: "dashboard_plan_invalid",
      details: plan.errors,
    });
  }

  const declared = new Set(plan.files.map((f) => f.path));
  const preservePrefixes = (Array.isArray(preserve) ? preserve : []).filter(
    (p) => typeof p === "string" && p && !p.includes("/") && !p.startsWith(".") === false,
  );
  const removed = [];
  for (const existing of listFilesUnder(root)) {
    if (existing === DASHBOARD_AUDIT_FILE) continue;
    if (declared.has(existing)) continue;
    // A legacy pack root can also contain sibling storage owned by another
    // section (e.g. `.dashboards/**` for `dashboards[]` boards). Never sweep
    // those when reconciling the legacy board's own files.
    if (preservePrefixes.some((prefix) => existing === prefix || existing.startsWith(`${prefix}/`))) continue;
    rmSync(join(root, existing), { force: true });
    removed.push(existing);
  }

  const written = [];
  for (const f of plan.files) {
    const abs = join(root, f.path);
    // Belt and braces on the write path: the plan already rejected traversal,
    // but a bug here would write outside the pack's own tree.
    const inside = resolve(abs);
    const base = resolve(root);
    if (inside !== base && !inside.startsWith(base + sep)) {
      throw Object.assign(new Error(`Refusing to write dashboard asset outside its root: ${f.path}`), {
        code: "dashboard_escape",
      });
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.text, "utf8");
    written.push(f.path);
  }

  const aggregate = createHash("sha256");
  for (const f of plan.files) {
    aggregate.update(f.path);
    aggregate.update("\0");
    aggregate.update(f.sha256);
    aggregate.update("\0");
  }
  const hash = aggregate.digest("hex");

  const audit = {
    title: plan.title,
    entry: plan.entry,
    assetsDir: plan.assetsDir,
    height: plan.height,
    fileCount: plan.fileCount,
    totalBytes: plan.totalBytes,
    hash,
    files: plan.files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 })),
  };
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, DASHBOARD_AUDIT_FILE), `${JSON.stringify(audit, null, 2)}\n`, "utf8");

  return { written, removed, fileCount: plan.fileCount, totalBytes: plan.totalBytes, hash };
}

/**
 * Materialize ALL dashboards for one pack under `baseDir` (the pack-dashboards
 * store root), reconciling stale multi-dashboard directories. Legacy single
 * board keeps the original root layout; `dashboards[]` boards live under
 * `<packRoot>/.dashboards/<id>/`. Returns an array of per-board results.
 */
export function materializePackDashboards({ baseDir, packId, plans = [] }) {
  const packRoot = join(baseDir, safePackSegment(packId));
  const results = [];
  const keepIds = new Set(plans.filter((p) => p.legacy !== true).map((p) => p.id));
  for (const plan of plans) {
    const root = plan.legacy === true
      ? packRoot
      : dashboardRootFor(baseDir, packId, plan.id);
    const result = materializeDashboardAssets({
      root,
      plan,
      preserve: plan.legacy === true ? [DASHBOARD_MULTI_SUBDIR] : [],
    });
    results.push({ id: plan.id, legacy: plan.legacy === true, root, result });
  }
  // Remove boards dropped from the declaration. Also sweep a legacy layout
  // when the pack switched from a single `dashboard` to only `dashboards[]`.
  const legacyKept = plans.some((p) => p.legacy === true);
  if (!legacyKept && plans.length > 0) {
    // The legacy root is now shared with multi storage; remove only files not
    // owned by the `.dashboards` container (keep the container itself).
    const multiDir = join(packRoot, DASHBOARD_MULTI_SUBDIR);
    for (const existing of listFilesUnder(packRoot)) {
      if (existing === DASHBOARD_AUDIT_FILE || existing.startsWith(`${DASHBOARD_MULTI_SUBDIR}/`)) continue;
      rmSync(join(packRoot, existing), { force: true });
    }
    // Also drop the stale legacy audit so a bare URL cannot leak an old board's
    // metadata (serving uses the manifest declaration, not this file).
    rmSync(join(packRoot, DASHBOARD_AUDIT_FILE), { force: true });
    void multiDir;
  }
  if (plans.length === 0) {
    removeDashboardAssets(packRoot);
    return results;
  }
  const multiDir = join(packRoot, DASHBOARD_MULTI_SUBDIR);
  let stale = [];
  try {
    stale = readdirSync(multiDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !keepIds.has(e.name))
      .map((e) => e.name);
  } catch {
    stale = [];
  }
  for (const id of stale) rmSync(join(multiDir, id), { recursive: true, force: true });
  return results;
}

/** Remove a pack's dashboard tree (uninstall). Idempotent. */
export function removeDashboardAssets(root) {
  let existed = false;
  try {
    existed = statSync(root).isDirectory();
  } catch {
    existed = false;
  }
  if (existed) rmSync(root, { recursive: true, force: true });
  return { removed: existed };
}

/** Read back the audit record (tests, ops). Never used to widen serving. */
export function readDashboardAudit(root) {
  return readAudit(root);
}
