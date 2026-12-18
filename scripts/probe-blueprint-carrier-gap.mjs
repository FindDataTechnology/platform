#!/usr/bin/env node
// ── probe-blueprint-carrier-gap: 一个产品的无载体故事数真的下降了吗？ ────────
//
// WHY (2026-12-18): carrier 骨架的自动 acceptance 是
// `check-product-blueprint.mjs --strict <file>` + command-succeeds——那份检查
// 今天就是绿的（strict 只验蓝图形态，不管故事有没有 links.changes）。一条
// 故事都不挂也能判 pass（「判据不判对象」家族，与 deepen 轴同一个洞，见
// probe-blueprint-depth-gap.mjs）。本探针把「unlinked 计数下降」变成判词。
//
//   node scripts/probe-blueprint-carrier-gap.mjs <product> <max-unlinked-exclusive>
//
// exit 0 = 该产品无载体故事数 < max-unlinked-exclusive（真的挂上了载体）
// exit 1 = 未下降（输出当前读数与目标）
// exit 2 = 判不出（产品不存在/读面失败——判不出不是通过）
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [product, maxRaw] = process.argv.slice(2);
const maxUnlinked = Number(maxRaw);

if (!product || !Number.isFinite(maxUnlinked)) {
  console.error("usage: probe-blueprint-carrier-gap.mjs <product> <max-unlinked-exclusive>");
  process.exit(2);
}

let board;
try {
  const out = execFileSync(process.execPath, [path.join(REPO, "scripts", "tide-blueprint.mjs"), "list", "--json", "--product", product], {
    encoding: "utf8",
    timeout: 120_000,
    cwd: REPO,
  });
  board = JSON.parse(out.slice(out.indexOf("{"))).boards?.[0];
} catch (err) {
  console.error(`probe: story readout failed — ${err?.message ?? err}`);
  process.exit(2);
}

if (!board || product !== board.product?.id) {
  console.error(`probe: product '${product}' not in story readout — cannot judge`);
  process.exit(2);
}

const stories = Array.isArray(board.stories) ? board.stories : [];
const unlinked = stories.filter((s) => !(Array.isArray(s.changes) && s.changes.length > 0)).length;
console.log(`probe: ${product} unlinked stories now=${unlinked} (total=${stories.length}); required < ${maxUnlinked}`);
if (unlinked < maxUnlinked) {
  console.log("probe: carrier gap shrank — pass");
  process.exit(0);
}
console.error(`probe: carrier gap did not shrink below ${maxUnlinked} — not done`);
process.exit(1);
