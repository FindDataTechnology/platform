#!/usr/bin/env node
// ── ability-domain-import ────────────────────────────────────────────────────
// Migrate the domain ability declarations in `web/public/domains.json` into
// deterministic `ability/1` manifests + an honest migration report, grouped by
// source packId for later pack-manifest `abilityRefs` writeback.
//
// openspec: ability-domain-import
//
// Usage:
//   node scripts/ability-domain-import.mjs [--domains <path>] [--catalog <path>]
//     [--skills-dir <dir>]... [--base-url <url>] [--token <token>]
//     [--user <email>] [--groups <csv>]
//     [--packs-dir <dir>]... [--write-pack-refs]
//     [--version <semver>] [--report <file>] [--out <file>] [--apply]
//
// Defaults to dry-run: no HTTP writes, no store changes. `--report` writes the
// migration report JSON to a file; without it the report is printed on stdout.
// `--apply` publishes ready manifests via `POST <base-url>/api/abilities`
// after a `GET <base-url>/api/abilities/:id` existence check (idempotent);
// blocked abilities are never published.
//
// The script never reads local production credentials: tokens/identity only
// come from explicit CLI flags.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import {
  abilityDigest,
  isValidSemver,
  validateAbilityManifest,
} from "../packages/facet-kernel/src/ability.js";
import { applyPackRefWritebacks, buildPackRefPlan } from "../lib/ability-pack-refs.js";

const SCRIPT_NAME = "ability-domain-import.mjs";
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_DOMAINS_PATH = path.join(REPO_ROOT, "web", "public", "domains.json");
export const DEFAULT_CATALOG_PATH = path.join(REPO_ROOT, "objects", "skills-catalog.json");
export const DEFAULT_VERSION = "1.0.0";
export const REPORT_SCHEMA = "ability-import-report/1";
export const APPLY_SCHEMA = "ability-import-apply/1";
export const SUMMARY_SCHEMA = "ability-import-summary/1";

const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const USAGE = `Usage:
  node scripts/ability-domain-import.mjs [options]

Options:
  --domains <path>        domains.json path (default: web/public/domains.json)
  --catalog <path>        skills-catalog.json path (default: objects/skills-catalog.json)
  --skills-dir <dir>      directory containing <skill>/SKILL.md (repeatable;
                          also read from FACET_ABILITY_SKILLS_DIRS, colon-separated)
  --base-url <url>        Facet base URL: fetch skill content from
                          /api/skills-catalog/:name/content; required with --apply
  --token <token>         sent as x-facet-token header (only when provided)
  --user <email>          sent as base64url x-facet-user JSON (default groups: creators)
  --groups <csv>          groups for x-facet-user (default: creators)
  --facet-user <value>    raw x-facet-user header value passthrough (wins over --user)
  --packs-dir <dir>       root containing local pack manifests (repeatable);
                          required to plan/apply pack abilityRefs writeback
  --write-pack-refs       plan pack manifest abilityRefs writeback (dry-run);
                          combine with --apply to write the manifests
  --version <semver>      manifest version (default: ${DEFAULT_VERSION})
  --report <file>         write migration report JSON to file
  --out <file>            write ready ability/1 manifests array to file
  --apply                 publish ready manifests via HTTP API (idempotent)
  --help                  show this help
`;

function fail(message) {
  throw new Error(message);
}

function trimStr(value) {
  return typeof value === "string" ? value.trim() : "";
}

function readJsonFile(file, label) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    fail(`cannot read ${label} '${file}': ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    fail(`invalid JSON in ${label} '${file}': ${err.message}`);
  }
}

const VALUE_FLAGS = new Set([
  "--domains",
  "--catalog",
  "--skills-dir",
  "--base-url",
  "--token",
  "--user",
  "--groups",
  "--facet-user",
  "--packs-dir",
  "--version",
  "--report",
  "--out",
]);
const BOOL_FLAGS = new Set(["--apply", "--write-pack-refs", "--help"]);

export function parseArgs(argv = []) {
  const opts = {
    domains: null,
    catalog: null,
    skillsDirs: [],
    packsDirs: [],
    writePackRefs: false,
    baseUrl: null,
    token: null,
    user: null,
    groups: ["creators"],
    facetUser: null,
    version: DEFAULT_VERSION,
    report: null,
    out: null,
    apply: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (typeof raw !== "string" || !raw) continue;
    let flag = raw;
    let value = null;
    const eq = raw.indexOf("=");
    if (raw.startsWith("--") && eq > 0) {
      flag = raw.slice(0, eq);
      value = raw.slice(eq + 1);
    }
    if (BOOL_FLAGS.has(flag)) {
      if (value !== null) fail(`flag ${flag} does not take a value`);
      if (flag === "--apply") opts.apply = true;
      if (flag === "--write-pack-refs") opts.writePackRefs = true;
      if (flag === "--help") opts.help = true;
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) fail(`unknown argument '${raw}'`);
    if (value === null) {
      if (i + 1 >= argv.length) fail(`flag ${flag} requires a value`);
      value = argv[i + 1];
      i += 1;
    }
    switch (flag) {
      case "--domains":
        opts.domains = value;
        break;
      case "--catalog":
        opts.catalog = value;
        break;
      case "--skills-dir":
        if (!trimStr(value)) fail("--skills-dir requires a non-empty directory");
        opts.skillsDirs.push(value);
        break;
      case "--packs-dir":
        if (!trimStr(value)) fail("--packs-dir requires a non-empty directory");
        opts.packsDirs.push(value);
        break;
      case "--base-url":
        opts.baseUrl = value;
        break;
      case "--token":
        opts.token = value;
        break;
      case "--user":
        opts.user = value;
        break;
      case "--groups":
        opts.groups = String(value)
          .split(",")
          .map((g) => g.trim())
          .filter(Boolean);
        break;
      case "--facet-user":
        opts.facetUser = value;
        break;
      case "--version":
        opts.version = value;
        break;
      case "--report":
        opts.report = value;
        break;
      case "--out":
        opts.out = value;
        break;
      default:
        fail(`unknown argument '${raw}'`);
    }
  }
  return opts;
}

export function normalizeBaseUrl(raw) {
  const text = trimStr(raw);
  if (!text) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    fail(`invalid --base-url '${raw}'`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") fail(`--base-url must use http(s): '${raw}'`);
  return text.replace(/\/+$/, "");
}

export function buildRequestHeaders({ token = null, user = null, groups = ["creators"], facetUser = null } = {}) {
  const headers = { accept: "application/json" };
  if (trimStr(token)) headers["x-facet-token"] = String(token);
  if (trimStr(facetUser)) {
    headers["x-facet-user"] = String(facetUser);
  } else if (trimStr(user)) {
    const doc = { email: String(user).trim(), groups: (Array.isArray(groups) ? groups : []).map((g) => String(g)) };
    headers["x-facet-user"] = Buffer.from(JSON.stringify(doc), "utf8").toString("base64url");
  }
  return headers;
}

/** Merge catalog mcpServers + mcpToolsByServer across the used skills (dedup,
 * first-seen order, never marks required). */
export function aggregateMcpServers(skillNames = [], catalogByName = new Map()) {
  const servers = new Map();
  const ensure = (name) => {
    if (!servers.has(name)) servers.set(name, new Set());
    return servers.get(name);
  };
  for (const skillName of skillNames) {
    const entry = catalogByName.get(skillName);
    if (!entry || typeof entry !== "object") continue;
    const declared = Array.isArray(entry.mcpServers) ? entry.mcpServers : [];
    const toolsByServer = entry.mcpToolsByServer && typeof entry.mcpToolsByServer === "object" ? entry.mcpToolsByServer : {};
    for (const raw of declared) {
      const name = trimStr(raw);
      if (!name) continue;
      const tools = ensure(name);
      const list = Array.isArray(toolsByServer[name]) ? toolsByServer[name] : [];
      for (const tool of list) {
        const t = trimStr(tool);
        if (t) tools.add(t);
      }
    }
    for (const [rawName, list] of Object.entries(toolsByServer)) {
      const name = trimStr(rawName);
      if (!name) continue;
      const tools = ensure(name);
      for (const tool of Array.isArray(list) ? list : []) {
        const t = trimStr(tool);
        if (t) tools.add(t);
      }
    }
  }
  return [...servers.entries()].map(([registryName, tools]) => ({
    registryName,
    allowTools: [...tools],
  }));
}

/** Build one deterministic ability/1 manifest from a domains.json declaration. */
export function buildAbilityManifest({ domain, ability, version, skillContents = [], mcpServers = [] }) {
  const label = trimStr(ability?.label) || trimStr(ability?.label_en);
  const description = trimStr(ability?.description) || trimStr(ability?.description_en);
  const packId = trimStr(ability?.packId);
  const manifest = {
    schema: "ability/1",
    id: ability.id,
    name: label,
    description,
    owner: `finddata/${domain.id}`,
    domain: domain.id,
    version,
    contract: {
      input: "用户自然语言请求；domains.json 未声明更细的输入结构，由纳入的 skills 指引处理。",
      output: description,
      boundary: `迁移自 web/public/domains.json（domain=${domain.id}${packId ? `, packId=${packId}` : ""}）；仅嵌入已存在于来源的 SKILL.md 原文，不生成占位技能，不声明未登记权限。`,
      verifiers: [],
    },
    skills: skillContents.map(({ name, content }) => ({ name, content })),
    mcpServers,
    permissions: [],
  };
  // 界面出口声明（bind-ability-to-dashboard）：域名声明里有就原样带进 manifest，
  // 没有就不写键——旧 ability 的 manifest 字节不变。
  for (const key of ["surfaces", "widgets", "actions", "ops"]) {
    if (ability?.[key] !== undefined) manifest[key] = ability[key];
  }
  return manifest;
}

export function indexCatalog(catalog, catalogPath = "skills-catalog") {
  if (!catalog || typeof catalog !== "object" || !Array.isArray(catalog.skills)) {
    fail(`catalog '${catalogPath}' must contain a skills array`);
  }
  const byName = new Map();
  for (const entry of catalog.skills) {
    if (!entry || typeof entry !== "object") continue;
    const name = trimStr(entry.name) || trimStr(entry.id);
    if (name && !byName.has(name)) byName.set(name, entry);
  }
  return byName;
}

/** Resolve skill content from local skills dirs first, then remote catalog API. */
export function createSkillResolver({ skillsDirs = [], baseUrl = null, headers = {}, fetchImpl = fetch } = {}) {
  const cache = new Map();
  const lookup = async (skillName) => {
    const name = trimStr(skillName);
    if (!name || !SKILL_NAME_RE.test(name) || name.includes("..")) return null;
    for (const dir of skillsDirs) {
      const file = path.join(dir, name, "SKILL.md");
      let exists = false;
      try {
        exists = fs.existsSync(file) && fs.statSync(file).isFile();
      } catch {
        exists = false;
      }
      if (!exists) continue;
      let content = "";
      try {
        content = fs.readFileSync(file, "utf8");
      } catch {
        content = "";
      }
      if (content.trim()) return { name, content, source: file };
    }
    if (baseUrl) {
      const url = `${baseUrl}/api/skills-catalog/${encodeURIComponent(name)}/content`;
      let res;
      try {
        res = await fetchImpl(url, { headers });
      } catch (err) {
        fail(`skill content fetch failed for '${name}': ${err.message}`);
      }
      if (res.status === 404) return null;
      if (!res.ok) fail(`skill content fetch failed for '${name}': HTTP ${res.status} from ${url}`);
      let body = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      const content = typeof body?.content === "string" ? body.content : "";
      if (content.trim()) return { name, content, source: url };
    }
    return null;
  };
  return async function resolveSkillContent(skillName) {
    const name = trimStr(skillName);
    if (!cache.has(name)) cache.set(name, lookup(name));
    return cache.get(name);
  };
}

/**
 * Build the migration report + ready manifests from parsed inputs.
 * `resolveSkillContent(name)` returns `{ name, content }` or null.
 */
export async function buildDomainImport({
  domainsDoc,
  catalog,
  version = DEFAULT_VERSION,
  resolveSkillContent,
  domainsLabel = "domains.json",
  catalogLabel = "skills-catalog.json",
}) {
  if (!isValidSemver(version)) fail(`invalid version '${version}' (expected semver x.y.z)`);
  if (!domainsDoc || typeof domainsDoc !== "object" || !Array.isArray(domainsDoc.domains)) {
    fail(`domains '${domainsLabel}' must contain a domains array`);
  }
  const catalogByName = indexCatalog(catalog, catalogLabel);
  const seenAbilityIds = new Set();
  const items = [];
  const manifests = [];
  const packBindings = {};
  const packSeenRefs = new Map();

  for (const domain of domainsDoc.domains) {
    if (!domain || typeof domain !== "object") continue;
    const domainId = trimStr(domain.id);
    const abilities = Array.isArray(domain.abilities) ? domain.abilities : [];
    if (!abilities.length) continue;
    if (!domainId) fail(`domain with abilities is missing id in '${domainsLabel}'`);
    for (const ability of abilities) {
      if (!ability || typeof ability !== "object") fail(`domain '${domainId}' contains a non-object ability`);
      const id = trimStr(ability.id);
      if (!id) fail(`domain '${domainId}' contains an ability without id`);
      if (seenAbilityIds.has(id)) fail(`duplicate ability id '${id}' across domains`);
      seenAbilityIds.add(id);
      const declaredSkills = (Array.isArray(ability.skills) ? ability.skills : []).map((s) => trimStr(s)).filter(Boolean);
      if (declaredSkills.length === 0) {
        // Declared ability with no skills cannot be migrated honestly: fail
        // instead of emitting an empty/placeholder manifest.
        fail(`ability '${id}' (domain '${domainId}') declares no skills`);
      }
      const uniqueSkills = [...new Set(declaredSkills)];
      const skillContents = [];
      const missingSkills = [];
      for (const skillName of uniqueSkills) {
        const resolved = typeof resolveSkillContent === "function" ? await resolveSkillContent(skillName) : null;
        const content = typeof resolved?.content === "string" ? resolved.content : "";
        if (content.trim()) skillContents.push({ name: skillName, content });
        else missingSkills.push(skillName);
      }
      const mcpServers = aggregateMcpServers(uniqueSkills, catalogByName);
      const status = missingSkills.length === 0 ? "ready" : "blocked";
      const item = {
        id,
        domain: domainId,
        packId: trimStr(ability.packId) || null,
        version,
        status,
        missingSkills,
        skills: skillContents.map((s) => s.name),
        mcpServers,
      };
      if (status === "ready") {
        const manifest = buildAbilityManifest({ domain, ability, version, skillContents, mcpServers });
        const verdict = validateAbilityManifest(manifest);
        if (!verdict.ok) {
          const details = verdict.errors.map((e) => `${e.entry || "manifest"}: ${e.error}`).join("; ");
          fail(`ability '${id}' produced an invalid ability/1 manifest: ${details}`);
        }
        const digest = abilityDigest(manifest);
        item.digest = digest;
        manifests.push({ id, domain: domainId, packId: trimStr(ability.packId) || null, manifest, digest });
      }
      items.push(item);

      const packId = trimStr(ability.packId);
      if (packId) {
        if (!packBindings[packId]) {
          packBindings[packId] = {
            pack: trimStr(ability.pack) || trimStr(ability.packName) || packId,
            abilityRefs: [],
          };
          packSeenRefs.set(packId, new Set());
        }
        const seen = packSeenRefs.get(packId);
        if (!seen.has(id)) {
          seen.add(id);
          packBindings[packId].abilityRefs.push({ id, range: "*" });
        }
      }
    }
  }

  const totals = {
    declared: items.length,
    ready: items.filter((i) => i.status === "ready").length,
    blocked: items.filter((i) => i.status === "blocked").length,
    missingSkills: items.reduce((sum, i) => sum + i.missingSkills.length, 0),
  };

  const report = {
    schema: REPORT_SCHEMA,
    totals,
    items,
    packBindings,
  };
  report.packRefPlan = buildPackRefPlan(report);
  return { report, manifests };
}

async function fetchJsonSafe(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function errorTextFromBody(body, status) {
  if (body && typeof body === "object") {
    const err = typeof body.error === "string" && body.error ? body.error : "";
    const msg = typeof body.message === "string" && body.message ? body.message : "";
    if (err && msg) return `${err}: ${msg}`;
    if (err) return err;
    if (msg) return msg;
  }
  return `HTTP ${status}`;
}

/** Publish ready manifests: GET existence check then POST only when absent. */
export async function applyReadyManifests({
  baseUrl,
  headers = {},
  report,
  manifests,
  fetchImpl = fetch,
}) {
  const manifestById = new Map(manifests.map((entry) => [entry.id, entry]));
  const summary = {
    schema: APPLY_SCHEMA,
    applied: [],
    skipped: [],
    blocked: report.items.filter((item) => item.status === "blocked").map((item) => item.id),
    failed: [],
  };
  for (const item of report.items) {
    if (item.status !== "ready") continue;
    const entry = manifestById.get(item.id);
    if (!entry) {
      summary.failed.push({ id: item.id, version: item.version, step: "prepare", error: "ready item has no manifest" });
      continue;
    }
    const idSegment = encodeURIComponent(item.id);
    const checkUrl = `${baseUrl}/api/abilities/${idSegment}`;
    let checkRes;
    try {
      checkRes = await fetchImpl(checkUrl, { method: "GET", headers });
    } catch (err) {
      summary.failed.push({ id: item.id, version: item.version, step: "check", error: err.message });
      continue;
    }
    if (checkRes.status !== 404) {
      if (!checkRes.ok) {
        const body = await fetchJsonSafe(checkRes);
        summary.failed.push({ id: item.id, version: item.version, step: "check", status: checkRes.status, error: errorTextFromBody(body, checkRes.status) });
        continue;
      }
      const body = await fetchJsonSafe(checkRes);
      const ability = body && typeof body === "object" ? body.ability ?? body : null;
      const versions = Array.isArray(ability?.versions) ? ability.versions : [];
      const exists =
        versions.some((v) => (typeof v === "string" ? v : v?.version) === item.version) ||
        ability?.version === item.version;
      if (exists) {
        summary.skipped.push({ id: item.id, version: item.version, reason: "exists" });
        continue;
      }
    }
    const postUrl = `${baseUrl}/api/abilities`;
    let postRes;
    try {
      postRes = await fetchImpl(postUrl, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ manifest: entry.manifest }),
      });
    } catch (err) {
      summary.failed.push({ id: item.id, version: item.version, step: "publish", error: err.message });
      continue;
    }
    const body = await fetchJsonSafe(postRes);
    if (!postRes.ok) {
      summary.failed.push({
        id: item.id,
        version: item.version,
        step: "publish",
        status: postRes.status,
        error: errorTextFromBody(body, postRes.status),
      });
      continue;
    }
    if (body && body.unchanged === true) {
      summary.skipped.push({ id: item.id, version: item.version, reason: "unchanged" });
    } else {
      summary.applied.push({
        id: item.id,
        version: item.version,
        digest: typeof body?.digest === "string" && body.digest ? body.digest : entry.digest,
        status: postRes.status,
      });
    }
  }
  return summary;
}

function resolveOptionPath(value, cwd) {
  return path.resolve(cwd, value);
}

export async function runImport(opts, { cwd = process.cwd(), env = process.env, fetchImpl = fetch } = {}) {
  const domainsPath = opts.domains ? resolveOptionPath(opts.domains, cwd) : DEFAULT_DOMAINS_PATH;
  const catalogPath = opts.catalog ? resolveOptionPath(opts.catalog, cwd) : DEFAULT_CATALOG_PATH;
  const version = opts.version || DEFAULT_VERSION;
  if (!isValidSemver(version)) fail(`invalid --version '${version}' (expected semver x.y.z)`);
  const baseUrl = normalizeBaseUrl(opts.baseUrl);
  if (opts.apply && !baseUrl) fail("--apply requires --base-url");

  const cliDirs = (opts.skillsDirs || []).map((d) => resolveOptionPath(d, cwd));
  const envDirs = String(env?.FACET_ABILITY_SKILLS_DIRS || "")
    .split(":")
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => resolveOptionPath(d, cwd));
  const skillsDirs = [...new Set([...cliDirs, ...envDirs])];
  const missingDirs = skillsDirs.filter((d) => !fs.existsSync(d));
  const warnings = [];
  for (const dir of missingDirs) warnings.push(`skills dir does not exist: ${dir}`);
  if (!skillsDirs.length && !baseUrl) warnings.push("no --skills-dir / FACET_ABILITY_SKILLS_DIRS / --base-url given: every skill will be missing (all abilities blocked)");

  const domainsDoc = readJsonFile(domainsPath, "domains");
  const catalog = readJsonFile(catalogPath, "catalog");
  const headers = buildRequestHeaders(opts);
  const resolveSkillContent = createSkillResolver({ skillsDirs, baseUrl, headers, fetchImpl });
  const { report, manifests } = await buildDomainImport({
    domainsDoc,
    catalog,
    version,
    resolveSkillContent,
    domainsLabel: domainsPath,
    catalogLabel: catalogPath,
  });

  const reportPath = opts.report ? resolveOptionPath(opts.report, cwd) : null;
  const outPath = opts.out ? resolveOptionPath(opts.out, cwd) : null;
  if (reportPath) {
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(manifests.map((m) => m.manifest), null, 2)}\n`);
  }

  let applySummary = null;
  if (opts.apply) {
    applySummary = await applyReadyManifests({ baseUrl, headers, report, manifests, fetchImpl });
  }

  let packRefWriteback = null;
  if (opts.writePackRefs) {
    const packDirs = (opts.packsDirs || []).map((d) => resolveOptionPath(d, cwd));
    let eligibleAbilityIds = null;
    if (opts.apply && applySummary) {
      eligibleAbilityIds = new Set([
        ...applySummary.applied.map((item) => item.id),
        ...applySummary.skipped.filter((item) => item.reason === "exists" || item.reason === "unchanged").map((item) => item.id),
      ]);
    }
    packRefWriteback = applyPackRefWritebacks({
      report,
      eligibleAbilityIds,
      packsDirs: packDirs,
      apply: Boolean(opts.apply),
    });
    if (!opts.apply && packDirs.length === 0) {
      warnings.push("--write-pack-refs without --packs-dir: no local pack manifests were scanned");
    }
  }
  return { report, manifests, applySummary, packRefWriteback, reportPath, outPath, warnings, version };
}

export async function main(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const cwd = io.cwd || process.cwd();
  const env = io.env || process.env;
  const fetchImpl = io.fetchImpl || fetch;
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    stderr.write(`ability-domain-import: ${err.message}\n`);
    return 1;
  }
  if (opts.help) {
    stdout.write(USAGE);
    return 0;
  }
  let result;
  try {
    result = await runImport(opts, { cwd, env, fetchImpl });
  } catch (err) {
    stderr.write(`ability-domain-import: ${err.message}\n`);
    return 1;
  }
  for (const warning of result.warnings) stderr.write(`ability-domain-import: warning: ${warning}\n`);
  const { report, applySummary, packRefWriteback, reportPath, outPath } = result;

  if (opts.apply) {
    for (const f of applySummary.failed) {
      stderr.write(`ability-domain-import: ${f.step} failed for '${f.id}@${f.version}': ${f.error}\n`);
    }
    const payload = {
      ...applySummary,
      totals: report.totals,
      ...(packRefWriteback ? { packRefWriteback } : {}),
      ...(reportPath ? { report: reportPath } : {}),
      ...(outPath ? { out: outPath } : {}),
    };
    stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return applySummary.failed.length || packRefWriteback?.failed ? 1 : 0;
  }

  if (reportPath) {
    const payload = {
      schema: SUMMARY_SCHEMA,
      mode: "dry-run",
      totals: report.totals,
      report: reportPath,
      ...(packRefWriteback ? { packRefWriteback } : {}),
      ...(outPath ? { out: outPath } : {}),
    };
    stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else if (packRefWriteback) {
    stdout.write(`${JSON.stringify({ ...report, packRefWriteback }, null, 2)}\n`);
  } else {
    stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
  return 0;
}

if (isScriptEntry(SCRIPT_NAME, import.meta.url, process.argv[1])) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((err) => {
    process.stderr.write(`ability-domain-import: ${err?.stack || err}\n`);
    process.exitCode = 1;
  });
}