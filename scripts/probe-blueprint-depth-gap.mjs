#!/usr/bin/env node
// ── probe-blueprint-depth-gap: 一个域的真实深度判据 ─────────────────────────
//
// WHY (2026-12-14, deepen-* 骨架自动立案时发现): 自动生成的 acceptance 是
// `node scripts/tide-blueprint.mjs depth --json` + command-succeeds——退出码恒 0，
// note 里写的「该域 depthGap 严格小于 N」gate 根本不读。交付一条故事都没加也能
// 判 pass（「判据不判对象」家族第 N 例）。本探针把 note 变成判词：
//
//   node scripts/probe-blueprint-depth-gap.mjs <domain> <max-gap-exclusive>
//
// exit 0 = 该域 depthGap < max-gap-exclusive（真的变浅了）
// exit 1 = 未变浅（输出当前读数与目标）
// exit 2 = 判不出（域不存在/读面失败——判不出不是通过）
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [domain, maxRaw] = process.argv.slice(2);
const maxGap = Number(maxRaw);

if (!domain || !Number.isFinite(maxGap)) {
  console.error("usage: probe-blueprint-depth-gap.mjs <domain> <max-gap-exclusive>");
  process.exit(2);
}

let rows;
try {
  const out = execFileSync(process.execPath, [path.join(REPO, "scripts", "tide-blueprint.mjs"), "depth"], {
    encoding: "utf8",
    timeout: 120_000,
    cwd: REPO,
  });
  rows = JSON.parse(out.slice(out.indexOf("[")));
} catch (err) {
  console.error(`probe: depth readout failed — ${err?.message ?? err}`);
  process.exit(2);
}

const row = rows.find((r) => r.domain === domain);
if (!row) {
  console.error(`probe: domain '${domain}' not in depth readout (${rows.length} domains) — cannot judge`);
  process.exit(2);
}

console.log(`probe: ${domain} depthGap now=${row.depthGap} (stories=${row.stories} target=${row.target}); required < ${maxGap}`);
if (row.depthGap < maxGap) {
  console.log("probe: gap shrank — pass");
  process.exit(0);
}
console.error(`probe: gap did not shrink below ${maxGap} — not done`);
process.exit(1);
