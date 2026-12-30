#!/usr/bin/env node
/**
 * scripts/pack-dashboard-install-proof.mjs — 装卸 pack 后看板真的出现 / 真的消失。
 *
 *   node scripts/pack-dashboard-install-proof.mjs --base http://127.0.0.1:3222 \
 *        --pack bench --evidence <dir>
 *
 * 用服务自己的库（db.js，同一 PLATFORM_PG_URI）做一次安装、一次卸载，并在每一步
 * 用**真实 HTTP**读面取证：
 *   1. 安装   → /api/dashboards 出现 pack:<id>:*，/api/pack-dashboard/... 200
 *   2. 抹掉磁盘产物（模拟"刚装完还没物化"）→ 仍 200（路由即时物化，不用重启）
 *   3. 卸载   → /api/dashboards 不再出现，/api/pack-dashboard/... 404（不给残留）
 * 截图由调用方用 Chrome 拍（脚本只输出可断言的事实）。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const value = (name, fallback = null) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};
const base = String(value("base", "http://127.0.0.1:3222")).replace(/\/+$/, "");
const packId = String(value("pack", "bench"));
const evidenceDir = value("evidence", null);
const DASHBOARD_DIR = process.env.PLATFORM_DATA_DIR
  ? path.join(process.env.PLATFORM_DATA_DIR, "pack-dashboards")
  : path.join(ROOT, "pack-dashboards");

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "packs", packId, "manifest.json"), "utf8"));
const DB = await import(path.join(ROOT, "db.js"));
await DB.initDb();

const results = [];
const record = (step, ok, detail) => {
  results.push({ step, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"}  ${step}: ${detail}`);
};

async function boards() {
  const res = await fetch(`${base}/api/dashboards`, { cache: "no-store" });
  if (!res.ok) throw new Error(`/api/dashboards HTTP ${res.status}`);
  const payload = await res.json();
  return (payload.dashboards ?? []).filter((board) => board.packId === packId || String(board.key ?? "").startsWith(`pack:${packId}:`));
}

const packRoot = path.join(DASHBOARD_DIR, packId);
fs.rmSync(packRoot, { recursive: true, force: true });
DB.deleteInstalledPack(packId);
const before = await boards();
record("uninstalled baseline", before.length === 0, `${before.length} boards`);

// installed_packs.version 是 bigint：取 manifest 版本的主号（"0.1.0" → 1，纯 0 记 1）。
const rawVersion = String(manifest.version ?? "1").split(".")[0];
const versionInt = Math.max(1, Number.parseInt(rawVersion, 10) || 1);
DB.upsertInstalledPack({ packId, name: manifest.name ?? packId, version: versionInt, manifest, report: {}, source: "market" });
const afterInstall = await boards();
record("install → board appears", afterInstall.length > 0, afterInstall.map((b) => b.key).join(", ") || "none");

fs.rmSync(packRoot, { recursive: true, force: true });
record("disk wiped (not yet materialized)", !fs.existsSync(packRoot), packRoot);
if (afterInstall.length > 0) {
  const href = `${base}${afterInstall[0].href}`;
  const res = await fetch(href);
  record("first read materializes on demand", res.status === 200, `${href} → ${res.status}`);
}

DB.deleteInstalledPack(packId);
const afterUninstall = await boards();
record("uninstall → board disappears", afterUninstall.length === 0, `${afterUninstall.length} boards`);
if (afterInstall.length > 0) {
  const res = await fetch(`${base}${afterInstall[0].href}`);
  record("uninstalled URL is 404", res.status === 404, `→ ${res.status}`);
}

if (evidenceDir) {
  fs.mkdirSync(evidenceDir, { recursive: true });
  const file = path.join(evidenceDir, "pack-dashboard-install-proof.json");
  fs.writeFileSync(file, JSON.stringify({ base, packId, sampledAt: new Date().toISOString(), results }, null, 2));
  console.log(`evidence ${file}`);
}
const failed = results.filter((r) => !r.ok);
if (failed.length > 0) {
  console.error(`pack-dashboard-install-proof: ${failed.length} check(s) failed`);
  process.exit(1);
}
console.log("✓ install/uninstall proof ok");
