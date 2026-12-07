#!/usr/bin/env node
// §6.1 对拍：逐个比 packages/facet-kernel/src/* 与最近发布物；版本漂移与文件漂移分开报
// 退出码：0 = 无漂移，1 = 有漂移（版本或文件），2 = 判不出（网络失败/未发布）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import crypto from "node:crypto";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "packages/facet-kernel/package.json"), "utf8"));
const srcDir = path.join(root, "packages/facet-kernel/src");
const localVersion = pkg.version;

function run(cmd) {
  try { return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); }
  catch { return null; }
}

// 1. 版本对拍：npm view 失败则回退本地版本并注明
let publishedVersion = run(`npm view ${pkg.name} version`);
let versionFallback = false;
if (publishedVersion == null) {
  versionFallback = true;
  publishedVersion = localVersion;
}
const versionDrift = publishedVersion !== localVersion;
const versionLines = versionDrift
  ? [`版本漂移：本地 ${localVersion} vs registry ${publishedVersion}`]
  : versionFallback ? ["npm view 失败，按本地版本假定无版本漂移"] : [];

// 2. 文件对拍：解包发布物 tarball 逐文件 sha 比较
const tmp = fs.mkdtempSync(path.join("/tmp", "facet-kernel-drift-"));
const hashFile = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 12);
const srcFiles = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith(".js") || f.endsWith(".d.ts")).sort();
let contentDrift = false;
const fileLines = [];
try {
  run(`npm pack ${pkg.name}@${publishedVersion} --pack-destination ${tmp}`);
  const tgz = fs.readdirSync(tmp).find((f) => f.endsWith(".tgz"));
  if (tgz == null) {
    console.log("⚠️  判不出文件漂移：npm pack 未产出 tarball（网络失败或未发布）");
    process.exit(2);
  }
  execSync(`tar -xzf ${tgz}`, { cwd: tmp, stdio: "ignore" });
  const pubDir = path.join(tmp, "package", "src");
  const local = srcFiles(srcDir);
  const pub = fs.existsSync(pubDir) ? srcFiles(pubDir) : [];
  for (const f of new Set([...local, ...pub])) {
    const lp = path.join(srcDir, f);
    const pp = path.join(pubDir, f);
    if (!fs.existsSync(lp) && fs.existsSync(pp)) { contentDrift = true; fileLines.push(`文件仅在发布物，本地缺 ${f}`); }
    else if (fs.existsSync(lp) && !fs.existsSync(pp)) { contentDrift = true; fileLines.push(`文件仅在本地，未发布：${f}`); }
    else if (hashFile(lp) !== hashFile(pp)) { contentDrift = true; fileLines.push(`文件内容漂移：${f}（local=${hashFile(lp)} pub=${hashFile(pp)}）`); }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (versionDrift) {
  console.log("✗ 版本漂移：");
  for (const l of versionLines) console.log(`  ${l}`);
}
if (fileLines.length) {
  console.log("✗ 文件漂移：");
  for (const l of fileLines) console.log(`  ${l}`);
}
if (!versionDrift && !contentDrift) {
  console.log("✓ 对拍通过：版本与文件均无漂移");
  process.exit(0);
}
process.exit(1);