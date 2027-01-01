#!/usr/bin/env node
// tide align — 当前蓝图 story 生命周期 × 活跃 change 的确定性对齐检查（只读）。
//
//   tide align [--strict] [--json] [--root <repo>]
//
// exit 0 = 对齐（--strict 时还要求 0 warning）
// exit 1 = 有 stale/quarantined/契约漂移（或 --strict 有未 pin 的 legacy 行）
// exit 2 = 用法 / 蓝图读不了 / 台账读不了（不是“对齐通过”）
import { existsSync } from "node:fs";
import path from "node:path";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { loadBlueprints } from "./check-product-blueprint.mjs";
import { buildAlignReport, storyMapOfBlueprints } from "../lib/direction-evolution.js";
import { listChanges } from "../lib/tide-change-store.js";

function parseArgs(argv) {
  const flags = { json: false, strict: false, includeLanded: false, root: process.cwd(), help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") flags.json = true;
    else if (arg === "--strict") flags.strict = true;
    else if (arg === "--include-landed") flags.includeLanded = true;
    else if (arg === "--root") flags.root = path.resolve(argv[++i] ?? "");
    else if (arg.startsWith("--root=")) flags.root = path.resolve(arg.slice("--root=".length));
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else return { error: `未知参数: ${arg}` };
  }
  return flags;
}

function usage() {
  return [
    "用法: tide align [--strict] [--json] [--root <repo>]",
    "",
    "读取当前 product-blueprints/*.yaml 与 PG changes 活跃行，逐条裁决：",
    "  STORY_UNLINKED / STORY_MISSING / STORY_RETIRED / STORY_SUPERSEDED / STORY_CONTRACT_CHANGED",
    "  CHANGE_QUARANTINED / DISPOSITION_PHASE_MISMATCH / DISPOSITION_INVALID",
    "  STORY_HASH_UNPINNED（warning；--strict 视为失败）",
    "",
    "exit 0=对齐；1=有漂移/未 pin；2=参数或读取失败（不是通过）。",
  ].join("\n");
}

export async function alignMain(argv = []) {
  const flags = parseArgs(argv);
  if (flags.error) {
    console.error(`tide align: ${flags.error}`);
    return 2;
  }
  if (flags.help) {
    console.log(usage());
    return 0;
  }
  const root = flags.root || process.cwd();
  if (!existsSync(path.join(root, "product-blueprints"))) {
    console.error(`tide align: 找不到 ${path.join(root, "product-blueprints")}（用 --root 指定仓库根）`);
    return 2;
  }
  let blueprints;
  try {
    blueprints = loadBlueprints(root);
  } catch (err) {
    console.error(`tide align: 读取蓝图失败: ${err?.message ?? err}`);
    return 2;
  }
  const parseErrors = blueprints.filter((b) => b.parseError);
  if (parseErrors.length > 0) {
    for (const b of parseErrors) console.error(`tide align: 蓝图解析失败 ${b.rel}: ${b.parseError}`);
    return 2;
  }
  let changes;
  try {
    changes = await listChanges({});
  } catch (err) {
    console.error(`tide align: 读取 changes 台账失败: ${err?.message ?? err}`);
    return 2;
  }
  const report = buildAlignReport({
    changes,
    storiesById: storyMapOfBlueprints(blueprints),
    includeLanded: flags.includeLanded,
    now: Date.now(),
  });
  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const c = report.counts;
    console.log(
      `tide align: ${report.ok ? (flags.strict ? (report.strictOk ? "OK(strict)" : "WARN(strict)") : "OK") : "DRIFT"}`
      + ` · checked=${c.checked} ok=${c.ok} stale=${c.stale} quarantined=${c.quarantined}`
      + ` errors=${c.errors} warnings=${c.warnings}`,
    );
    for (const row of report.rows) {
      if (row.errors.length === 0 && row.warnings.length === 0) continue;
      console.log(`  ${row.changeId} [${row.phase}] status=${row.status} recommended=${row.recommended ?? "-"}${row.recommendedReason ? `(${row.recommendedReason})` : ""}`);
      for (const e of row.errors) console.log(`    ✗ ${e.code}${e.storyId ? ` @${e.storyId}` : ""}: ${e.message}`);
      for (const w of row.warnings) console.log(`    ! ${w.code}${w.storyId ? ` @${w.storyId}` : ""}: ${w.message}`);
    }
  }
  const pass = flags.strict ? report.strictOk : report.ok;
  return pass ? 0 : 1;
}

if (isScriptEntry("tide-align.mjs", import.meta.url)) {
  alignMain(process.argv.slice(2)).then((code) => process.exit(code)).catch((err) => {
    console.error(`tide align: ${err?.message ?? err}`);
    process.exit(2);
  });
}