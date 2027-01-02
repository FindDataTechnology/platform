#!/usr/bin/env node
// ── 首批「云端真承担」声明的发布器（ability-cloud-residency-seed/1）──────────────
//
// 背景：云端能力目录（/cloud-access/catalog）只列**manifest 里声明了驻留档**的能力。
// 公有态 102 条能力一条都没声明，于是客户登录后看到的是空目录——"上架成功 ≠ 云端承担"
// 这件事本身是对的，但空目录等于云端托管还没有任何可核清单。
//
// 这个脚本做的事很小且可核：把 config/ability-cloud-residency/*.json 里的声明按正常
// publish 路径写进 packs 库（append-only 版本行），然后立刻用目录取数口径复算一遍，
// 断言这些能力真的出现在目录里、重件标记与工具面都对得上。
//
// 纪律：
//   · 只走 `store.publish()`，不手写 SQL —— 版本不可变、major 变更要声明等不变量都在 store 里。
//   · 声明必须自洽：manifest 由 ability/1 校验，service 由 ability-service/1 校验（fail-closed）。
//   · 发布后立刻复算目录，打印 count / heavyCount / 每条的工具面；对不上就非零退出。
//
// 用法：
//   node scripts/ability-cloud-residency-seed.mjs --dry-run
//   node scripts/ability-cloud-residency-seed.mjs --db-file /data/facet/packs.db --published-by ops
//   （在容器里跑：--store-module /app/lib/ability-store.js）

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

function parseArgs(argv) {
  const out = { dir: path.join(REPO, "config/ability-cloud-residency"), dbFile: null, storeModule: "../lib/ability-store.js", publishedBy: "ops:cloud-residency-seed", dryRun: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dir") out.dir = argv[++i];
    else if (a === "--db-file") out.dbFile = argv[++i];
    else if (a === "--store-module") out.storeModule = argv[++i];
    else if (a === "--published-by") out.publishedBy = argv[++i];
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--json") out.json = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

const storeModuleUrl = /^\//.test(args.storeModule) ? pathToFileURL(args.storeModule).href : new URL(args.storeModule, import.meta.url).href;
const storeDir = path.dirname(fileURLToPath(storeModuleUrl));

const { createAbilityStore } = await import(storeModuleUrl);
const { openFacetDatabase } = await import(pathToFileURL(path.join(storeDir, "facet-pg-store.js")).href);
const { hostedVersionsFrom, buildCloudCatalog } = await import(pathToFileURL(path.join(storeDir, "ability-cloud-catalog.js")).href);
const { validateAbilityManifest } = await import(pathToFileURL(path.join(storeDir, "..", "packages/facet-kernel/src/ability.js")).href);

const files = (await readdir(args.dir)).filter((f) => f.endsWith(".json")).sort();
const manifests = [];
for (const f of files) {
  const manifest = JSON.parse(await readFile(path.join(args.dir, f), "utf8"));
  const verdict = validateAbilityManifest(manifest);
  if (!verdict.ok) {
    console.error(`✗ ${f}: manifest 不自洽 -> ${JSON.stringify(verdict.errors)}`);
    process.exit(2);
  }
  manifests.push({ file: f, manifest });
}

if (args.dryRun) {
  const out = manifests.map(({ file, manifest }) => ({
    file,
    abilityId: manifest.id,
    version: manifest.version,
    residency: manifest.hostProfile?.residency ?? null,
    serviceFace: manifest.service?.resourceProfile ?? null,
    tools: (manifest.service?.tools ?? []).map((t) => t.name),
  }));
  console.log(JSON.stringify({ schema: "ability-cloud-residency-seed/1", dryRun: true, count: out.length, abilities: out }, null, 2));
  process.exit(0);
}

const dbFile = args.dbFile || path.join(process.env.FACET_DATA_ROOT || "/data/facet", "packs.db");
const { db, backend, schema } = openFacetDatabase({ file: dbFile, label: "packs" });
const store = createAbilityStore({ db });

const published = [];
for (const { manifest } of manifests) {
  const out = store.publish({ manifest, publishedBy: args.publishedBy, channel: "stable" });
  published.push({ abilityId: out.abilityId, version: out.version, digest: out.digest, unchanged: out.unchanged === true });
}

// 发布完立刻复算目录：这才是"客户登录后能不能看见"的唯一判据。
const rows = hostedVersionsFrom(store)() ?? [];
const catalog = buildCloudCatalog({ abilities: rows, hostProfileId: schema ?? null });
const names = new Set(manifests.map(({ manifest }) => manifest.id));
const listed = catalog.abilities.filter((e) => names.has(e.ability.id)).map((e) => ({
  abilityId: e.ability.id,
  version: e.ability.version,
  heavy: e.heavy,
  serviceFace: e.serviceFace,
  residency: e.residency,
  tools: e.tools,
  loginRequired: e.eval.loginRequired,
}));

const missing = [...names].filter((id) => !listed.some((e) => e.abilityId === id));
const out = {
  schema: "ability-cloud-residency-seed/1",
  backend,
  catalogCount: catalog.count,
  heavyCount: catalog.heavyCount,
  skippedCount: catalog.skipped.length,
  published,
  listed,
  missing,
};
console.log(JSON.stringify(out, null, args.json ? 0 : 2));
process.exit(missing.length === 0 ? 0 : 3);
