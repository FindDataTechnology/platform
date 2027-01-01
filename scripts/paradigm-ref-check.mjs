#!/usr/bin/env node
// 注册表 ↔ fleet-packs 能力引用同步检查（只读）。
// 用法: node scripts/paradigm-ref-check.mjs --packs <fleet-packs dir> [--out <json>]
// 以本仓 abilities/、docs/ability-portfolio/ability-manifests/ 与
// web/public/domains.json#abilityCatalog 的并集作为已知 ability 目录；
// fleet-packs 任一 manifest 的 abilityRefs.id 找不到声明即失败。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const packsRoot = arg("--packs");
if (!packsRoot) {
  console.error("usage: node scripts/paradigm-ref-check.mjs --packs <fleet-packs dir> [--out <json>]");
  process.exit(2);
}

function walkManifests(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === ".git" || ent.name === "node_modules") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkManifests(full, out);
    else if (ent.isFile() && ent.name === "manifest.json") out.push(full);
  }
  return out;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

const known = new Set();
const sources = [];
for (const dir of ["abilities"]) {
  const base = path.join(ROOT, dir);
  if (!fs.existsSync(base)) continue;
  for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const file = path.join(base, ent.name, "ability.json");
    if (!fs.existsSync(file)) continue;
    const doc = readJson(file);
    if (doc?.id) known.add(doc.id);
  }
  sources.push(`${dir}/*/ability.json`);
}
const manifestDir = path.join(ROOT, "docs/ability-portfolio/ability-manifests");
if (fs.existsSync(manifestDir)) {
  for (const name of fs.readdirSync(manifestDir)) {
    if (!name.endsWith(".ability.json")) continue;
    const doc = readJson(path.join(manifestDir, name));
    if (doc?.id) known.add(doc.id);
  }
  sources.push("docs/ability-portfolio/ability-manifests/*.ability.json");
}
const domainsFile = path.join(ROOT, "web/public/domains.json");
if (fs.existsSync(domainsFile)) {
  const doc = readJson(domainsFile);
  for (const a of doc?.abilityCatalog || []) if (a?.id) known.add(a.id);
  sources.push("web/public/domains.json#abilityCatalog");
}

const refs = new Map();
const unknown = [];
let manifests = 0;
for (const file of walkManifests(packsRoot)) {
  manifests += 1;
  const doc = readJson(file);
  for (const raw of doc.abilityRefs || []) {
    const id = typeof raw === "string" ? raw.split("@")[0] : raw?.id;
    if (!id) continue;
    if (!refs.has(id)) refs.set(id, []);
    refs.get(id).push(path.relative(packsRoot, file));
    if (!known.has(id)) unknown.push({ id, file: path.relative(packsRoot, file) });
  }
}
const report = {
  schema: "paradigm-ref-sync/1",
  ok: unknown.length === 0,
  packsRoot,
  manifests,
  knownAbilities: known.size,
  referenced: [...refs.keys()].sort(),
  refs: Object.fromEntries([...refs.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
  unknown,
  sources,
};
const out = arg("--out");
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ ok: report.ok, manifests, referenced: report.referenced.length, knownAbilities: report.knownAbilities, unknown: report.unknown }, null, 1));
process.exit(report.ok ? 0 : 1);
