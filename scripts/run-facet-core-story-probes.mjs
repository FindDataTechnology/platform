#!/usr/bin/env node
// 跑 facet-core 全部场景探针（acceptance.yaml 驱动的 runner）。
// 退出码：0=全 pass｜1=有 fail（具名）
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const decl = readFileSync(path.join(ROOT, "openspec/changes/facet-core-story-evidence/acceptance.yaml"), "utf8");
const pairs = [...decl.matchAll(/story: (\S+)[\s\S]*?scenario: (\S+)/g)].map((m) => [m[1], m[2]]);
if (pairs.length === 0) { console.error("no scenarios declared"); process.exit(2); }
let failed = 0;
for (const [story, scenario] of pairs) {
  try {
    execFileSync("node", ["scripts/test-facet-core-stories.mjs", "--story", story, "--scenario", scenario], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], timeout: 120_000, encoding: "utf8" });
  } catch (e) {
    failed++;
    console.error(`✗ ${story}.${scenario}: ${String(e?.stderr ?? "").trim().split("\n").pop()}`);
  }
}
console.log(`${pairs.length - failed}/${pairs.length} scenarios pass`);
process.exit(failed ? 1 : 0);
