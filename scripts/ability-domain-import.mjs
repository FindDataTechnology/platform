#!/usr/bin/env node
// Ability domain importer — turns web/public/domains.json ability declarations
// into validated ability/1 manifests + an honest gap report. Dry-run by
// default; --apply publishes ready manifests through the Facet HTTP API.
//
// Honesty rules: never fabricate skill content, never mark MCP servers
// required, never overwrite immutable published versions. Missing local skill
// content may be fetched from GET /api/skills-catalog/:name/content when
// --base-url is provided; otherwise the ability is reported as blocked.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { abilityDigest, validateAbilityManifest } from "../packages/facet-kernel/src/ability.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = {
    domains: path.join(REPO_ROOT, "web/public/domains.json"),
    catalog: path.join(REPO_ROOT, "objects/skills-catalog.json"),
    skillsDirs: [],
    baseUrl: null,
    token: null,
    user: null,
    version: "1.0.0",
    report: null,
    out: null,
    apply: false,
    help: false,
  };
  const envDirs = String(process.env.FACET_ABILITY_SKILLS_DIRS || "")
    .split(":")
    .map((d) => d.trim())
    .filter(Boolean);
  args.skillsDirs.push(...envDirs);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case "--domains": args.domains = next(); break;
      case "--catalog": args.catalog = next(); break;
      case "--skills-dir": args.skillsDirs.push(next()); break;
      case "--base-url": args.baseUrl = next().replace(/\/+$/, ""); break;
      case "--token": args.token = next(); break;
      case "--user": args.user = next(); break;
      case "--version": args.version = next(); break;
      case "--report": args.report = next(); break;
      case "--out": args.out = next(); break;
      case "--apply": args.apply = true; break;
      case "--help":
      case "-h": args.help = true; break;
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(args.version)) {
    throw new Error(`--version must be semver (got ${args.version})`);
  }
  if (args.apply && !args.baseUrl) throw new Error("--apply requires --base-url (never guesses a target)");
  return args;
}

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`cannot read ${label} ${file}: ${err?.message || err}`);
  }
}

function apiHeaders(args) {
  const headers = { accept: "application/json" };
  if (args.token) headers["x-facet-token"] = args.token;
  if (args.user) headers["x-facet-user"] = args.user;
  return headers;
}

async function readRemoteSkillContent(args, name) {
  if (!args.baseUrl) return null;
  try {
    const response = await fetch(`${args.baseUrl}/api/skills-catalog/${encodeURIComponent(name)}/content`, {
      headers: apiHeaders(args),
    });
    if (!response.ok) return null;
    const body = await response.json().catch(() => null);
    const content = typeof body?.content === "string" ? body.content.trim() : "";
    return content || null;
  } catch {
    return null;
  }
}

function readLocalSkillContent(skillsDirs, name) {
  for (const dir of skillsDirs) {
    const candidates = [
      path.join(dir, name, "SKILL.md"),
      path.join(dir, name, "skill.md"),
      path.join(dir, `${name}.md`),
    ];
    for (const file of candidates) {
      try {
        if (!fs.statSync(file).isFile()) continue;
        const content = fs.readFileSync(file, "utf8").trim();
        if (content) return { content, source: file };
      } catch {
        /* try next candidate */
      }
    }
  }
  return null;
}

function catalogMcpForSkill(catalogBySkill, skillName) {
  const entry = catalogBySkill.get(skillName);
  if (!entry) return [];
  const servers = new Map();
  for (const raw of Array.isArray(entry.mcpServers) ? entry.mcpServers : []) {
    const name = typeof raw === "string" ? raw.trim() : String(raw?.registryName ?? raw?.name ?? "").trim();
    if (!name) continue;
    if (!servers.has(name)) servers.set(name, new Set());
  }
  for (const [server, tools] of Object.entries(entry.mcpToolsByServer && typeof entry.mcpToolsByServer === "object" ? entry.mcpToolsByServer : {})) {
    const name = String(server || "").trim();
    if (!name) continue;
    if (!servers.has(name)) servers.set(name, new Set());
    if (Array.isArray(tools)) for (const tool of tools) if (typeof tool === "string" && tool.trim()) servers.get(name).add(tool.trim());
  }
  return [...servers.entries()].map(([registryName, tools]) => ({ registryName, allowTools: [...tools].sort() }));
}

function mergeMcp(target, additions) {
  for (const addition of additions) {
    const existing = target.get(addition.registryName);
    if (!existing) {
      target.set(addition.registryName, new Set(addition.allowTools));
      continue;
    }
    for (const tool of addition.allowTools) existing.add(tool);
  }
}

export async function buildImportPlan(args) {
  const domainsDoc = readJson(args.domains, "domains");
  const catalogDoc = fs.existsSync(args.catalog) ? readJson(args.catalog, "skills catalog") : { skills: [] };
  const catalogBySkill = new Map();
  for (const entry of Array.isArray(catalogDoc.skills) ? catalogDoc.skills : []) {
    for (const key of [entry?.id, entry?.name]) {
      if (typeof key === "string" && key.trim() && !catalogBySkill.has(key.trim())) catalogBySkill.set(key.trim(), entry);
    }
  }
  const skillsDirs = args.skillsDirs.map((dir) => path.resolve(dir));
  const items = [];
  const readyManifests = [];
  const packBindingsMap = new Map();
  let missingSkillsTotal = 0;

  for (const domain of Array.isArray(domainsDoc.domains) ? domainsDoc.domains : []) {
    for (const ability of Array.isArray(domain.abilities) ? domain.abilities : []) {
      const id = typeof ability?.id === "string" ? ability.id.trim() : "";
      if (!id) continue;
      const declaredSkills = Array.isArray(ability.skills) ? ability.skills.map((s) => String(s || "").trim()).filter(Boolean) : [];
      const missingSkills = [];
      const resolvedSkills = [];
      for (const skillName of declaredSkills) {
        let found = readLocalSkillContent(skillsDirs, skillName);
        if (!found) {
          const remote = await readRemoteSkillContent(args, skillName);
          if (remote) found = { content: remote, source: "http" };
        }
        if (!found) {
          missingSkills.push(skillName);
          continue;
        }
        resolvedSkills.push({ name: skillName, content: found.content });
      }
      missingSkillsTotal += missingSkills.length;
      const mcpMap = new Map();
      for (const skill of resolvedSkills) mergeMcp(mcpMap, catalogMcpForSkill(catalogBySkill, skill.name));
      const mcpServers = [...mcpMap.entries()]
        .map(([registryName, tools]) => ({ registryName, allowTools: [...tools].sort() }))
        .sort((a, b) => a.registryName.localeCompare(b.registryName));
      const label = String(ability.label || ability.name || id);
      const description = String(ability.description || ability.description_en || label);
      const status = declaredSkills.length > 0 && missingSkills.length === 0 ? "ready" : "blocked";
      const manifest = status === "ready"
        ? {
            schema: "ability/1",
            id,
            name: label,
            description,
            owner: `finddata/${domain.id}`,
            domain: domain.id,
            version: args.version,
            contract: {
              input: `按 domains.json 领域「${domain.label || domain.id}」声明的输入使用（迁移声明，未细化输入契约）`,
              output: description,
              boundary: `迁移自 domains.json（${domain.id}/${id}）；未在 domains.json 声明的边界不臆造。`,
              verifiers: [],
            },
            skills: resolvedSkills.map((skill) => ({ name: skill.name, content: skill.content })),
            mcpServers,
            permissions: [],
          }
        : null;
      let digest = null;
      if (manifest) {
        const verdict = validateAbilityManifest(manifest);
        if (!verdict.ok) {
          throw new Error(`generated manifest for ${id} failed validation: ${verdict.errors.map((e) => e.error).join("; ")}`);
        }
        digest = abilityDigest(manifest);
        readyManifests.push(manifest);
      }
      items.push({
        id,
        domain: domain.id,
        version: args.version,
        status,
        missingSkills,
        skills: resolvedSkills.map((skill) => skill.name),
        mcpServers,
        ...(digest ? { digest } : {}),
      });
      const packId = typeof ability.packId === "string" && ability.packId.trim() ? ability.packId.trim() : null;
      if (packId && status === "ready") {
        const existing = packBindingsMap.get(packId) ?? { pack: String(ability.pack || packId), abilityRefs: [] };
        if (!existing.abilityRefs.some((ref) => ref.id === id)) existing.abilityRefs.push({ id, range: "*" });
        packBindingsMap.set(packId, existing);
      }
    }
  }
  const packBindings = Object.fromEntries(
    [...packBindingsMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([packId, entry]) => [
      packId,
      { pack: entry.pack, abilityRefs: entry.abilityRefs.slice().sort((a, b) => a.id.localeCompare(b.id)) },
    ]),
  );
  const report = {
    schema: "ability-import-report/1",
    version: args.version,
    totals: {
      declared: items.length,
      ready: items.filter((item) => item.status === "ready").length,
      blocked: items.filter((item) => item.status === "blocked").length,
      missingSkills: missingSkillsTotal,
    },
    items,
    packBindings,
  };
  return { report, readyManifests };
}

async function applyReadyManifests(args, readyManifests, report) {
  const summary = { requested: readyManifests.length, published: 0, skippedExisting: 0, blocked: report.totals.blocked, failed: 0, httpPosts: 0, items: [] };
  for (const manifest of readyManifests) {
    const id = manifest.id;
    const version = manifest.version;
    let exists = false;
    const getResponse = await fetch(`${args.baseUrl}/api/abilities/${encodeURIComponent(id)}`, { headers: apiHeaders(args) });
    if (getResponse.status === 200) {
      const body = await getResponse.json().catch(() => null);
      const versions = Array.isArray(body?.versions) ? body.versions.map((entry) => entry?.version) : [];
      exists = version === body?.version || versions.includes(version);
    } else if (getResponse.status !== 404) {
      summary.failed += 1;
      summary.items.push({ id, action: "error", status: getResponse.status, error: `GET failed with ${getResponse.status}` });
      continue;
    }
    if (exists) {
      summary.skippedExisting += 1;
      summary.items.push({ id, version, action: "skipped_existing" });
      continue;
    }
    const postResponse = await fetch(`${args.baseUrl}/api/abilities`, {
      method: "POST",
      headers: { ...apiHeaders(args), "content-type": "application/json" },
      body: JSON.stringify({ manifest }),
    });
    summary.httpPosts += 1;
    const body = await postResponse.json().catch(() => null);
    if (postResponse.ok) {
      summary.published += 1;
      summary.items.push({ id, version, action: body?.unchanged ? "unchanged" : "published", status: postResponse.status });
    } else {
      summary.failed += 1;
      summary.items.push({ id, version, action: "error", status: postResponse.status, error: body?.error || body?.message || `HTTP ${postResponse.status}` });
    }
  }
  return summary;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`ability-domain-import: ${err.message}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(`Usage: node scripts/ability-domain-import.mjs [options]
  --domains <file>       domains.json (default web/public/domains.json)
  --catalog <file>       skills-catalog.json (default objects/skills-catalog.json)
  --skills-dir <dir>     skill root directory (repeatable; env FACET_ABILITY_SKILLS_DIRS colon-separated)
  --base-url <url>       Facet base URL (also enables /api/skills-catalog/:name/content fallback)
  --token <token>        sent as x-facet-token
  --user <email>         sent as x-facet-user
  --version <semver>     version to publish (default 1.0.0)
  --report <file>        write ability-import-report/1 JSON here
  --out <file>           write ready ability/1 manifests array here
  --apply                POST ready manifests to --base-url (idempotent; skips existing versions)
`);
    return;
  }
  try {
    const { report, readyManifests } = await buildImportPlan(args);
    if (args.out) {
      fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
      fs.writeFileSync(args.out, `${JSON.stringify(readyManifests, null, 2)}\n`);
    }
    if (args.apply) {
      report.apply = await applyReadyManifests(args, readyManifests, report);
    }
    if (args.report) {
      fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
      fs.writeFileSync(args.report, `${JSON.stringify(report, null, 2)}\n`);
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (args.apply && report.apply.failed > 0) process.exit(1);
  } catch (err) {
    console.error(`ability-domain-import: ${err?.message || err}`);
    process.exit(1);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
