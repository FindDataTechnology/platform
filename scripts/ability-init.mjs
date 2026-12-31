#!/usr/bin/env node
// 零配置入口（D6）：复制样板工程到目标目录，可选就地自检。
// node scripts/ability-init.mjs --template fan-axial --out <dir> [--self-check]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.dirname(here);

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};

const template = flag("--template") ?? "fan-axial";
const out = flag("--out");
if (!out) {
  console.error("usage: node scripts/ability-init.mjs --template <name> --out <dir> [--self-check]");
  process.exit(2);
}

const source = path.join(repoRoot, "samples/verification", template);
if (!fs.existsSync(source)) {
  console.error(`TEMPLATE_NOT_FOUND: ${source}`);
  process.exit(2);
}

const target = path.resolve(out);
fs.mkdirSync(target, { recursive: true });
for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  fs.copyFileSync(path.join(source, entry.name), path.join(target, entry.name));
}

console.log(`样板已生成：${target}（模板 ${template}）`);
console.log("下一步：");
console.log(`  cd ${target} && node check.mjs      # 自检`);
console.log("  edit metrics.yaml                   # 改指标契约（owner 由签字人填）");
console.log(`  node ${path.join("scripts", "verification-scan.mjs")} --spec <domain-spec.json>   # 想换领域先跑四问`);

if (args.includes("--self-check")) {
  const result = spawnSync(process.execPath, [path.join(target, "check.mjs")], { cwd: target, encoding: "utf8" });
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  process.exit(result.status ?? 1);
}

process.exit(0);
