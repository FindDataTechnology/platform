#!/usr/bin/env node
// §6.1 对拍命令：比对 packages/facet-kernel/src/* 与最近发布物
// 用法：node scripts/diff-kernel-vs-published.mjs [version]
//   version: 可选，默认 source-of-truth.json 的 publishedVersion
// 退出码：0=无差异，1=文件内容漂移，2=仅版本漂移，3=版本+内容漂移

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import crypto from "node:crypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const truthPath = path.join(root, "packages/facet-kernel/source-of-truth.json");
const truth = JSON.parse(fs.readFileSync(truthPath, "utf8"));
const publishedVersion = process.argv[2] ?? truth.publishedVersion ?? "0.1.2";
const localSrc = path.join(root, "packages/facet-kernel/src");
const pkgName = "@finddatatechnology/facet-kernel";

function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 12);
}

function listSrcFiles(dir) {
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith(".js") || f.endsWith(".d.ts"))
    .sort();
}

// 1. 拉取并解包发布物到临时目录
const tmpDir = fs.mkdtempSync(path.join("/tmp", "facet-kernel-diff-"));
try {
  execSync(`npm pack ${pkgName}@${publishedVersion}`, { cwd: tmpDir, stdio: "ignore" });
  const tgz = fs.readdirSync(tmpDir).find((f) => f.endsWith(".tgz"));
  execSync(`tar -xzf ${tgz}`, { cwd: tmpDir, stdio: "ignore" });
  const publishedSrc = path.join(tmpDir, "package", "src");

  const localFiles = listSrcFiles(localSrc);
  const publishedFiles = listSrcFiles(publishedSrc);

  let versionDrift = false;
  let contentDrift = false;
  const details = [];

  // 版本比对
  const localPkg = JSON.parse(fs.readFileSync(path.join(root, "packages/facet-kernel/package.json"), "utf8"));
  if (localPkg.version !== publishedVersion) {
    versionDrift = true;
    details.push(`version: local ${localPkg.version} vs published ${publishedVersion}`);
  }

  // 文件集合比对
  const allFiles = new Set([...localFiles, ...publishedFiles]);
  for (const f of allFiles) {
    const localPath = path.join(localSrc, f);
    const pubPath = path.join(publishedSrc, f);
    const localExists = fs.existsSync(localPath);
    const pubExists = fs.existsSync(pubPath);

    if (!localExists && pubExists) {
      contentDrift = true;
      details.push(`file missing locally: ${f} (in published)`);
    } else if (localExists && !pubExists) {
      contentDrift = true;
      details.push(`file missing in published: ${f} (local only)`);
    } else {
      const localHash = hashFile(localPath);
      const pubHash = hashFile(pubPath);
      if (localHash !== pubHash) {
        contentDrift = true;
        details.push(`content drift: ${f} (local=${localHash} pub=${pubHash})`);
      }
    }
  }

  // 输出
  if (!versionDrift && !contentDrift) {
    console.log("✓ 对拍通过：本地源码与发布物完全一致");
    process.exit(0);
  }

  if (versionDrift && !contentDrift) {
    console.log("✗ 仅版本漂移：");
    for (const d of details) console.log(`  ${d}`);
    process.exit(2);
  }

  if (contentDrift && !versionDrift) {
    console.log("✗ 文件内容漂移：");
    for (const d of details) console.log(`  ${d}`);
    process.exit(1);
  }

  console.log("✗ 版本+内容双漂移：");
  for (const d of details) console.log(`  ${d}`);
  process.exit(3);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}