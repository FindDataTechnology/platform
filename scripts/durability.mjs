#!/usr/bin/env node
// 资产耐久性 CLI：规范锁 + 产物缓存
//
//   node scripts/durability.mjs inventory [--json]
//   node scripts/durability.mjs lock [--write] [--json]
//   node scripts/durability.mjs check [--strict] [--json]
//   node scripts/durability.mjs plan [--domain <id>] [--verbose] [--json]
//   node scripts/durability.mjs rebuild [--domain <id>] [--write] [--receipt <file>] [--json]
//   node scripts/durability.mjs ability-change --from a.json --to b.json [--json]

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  DURABILITY_CLASSES,
  DURABILITY_LOCK_PATH,
  buildSpecLock,
  classifyAbilityChange,
  durabilityStatus,
  inventoryAssets,
  planRebuild,
  rebuildArtifacts,
  writeSpecLock,
} from "../lib/asset-durability.js";

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json" || arg === "--write" || arg === "--strict" || arg === "--verbose") {
      out[arg.slice(2)] = true;
    } else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("--")) {
        out[key] = true;
      } else {
        out[key] = val;
        i += 1;
      }
    } else {
      out._.push(arg);
    }
  }
  return out;
}

function pad(s, n) {
  const str = String(s);
  const width = [...str].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  return str + " ".repeat(Math.max(0, n - width));
}

function printList(items, limit = 20) {
  for (const item of items.slice(0, limit)) {
    console.log(`    - ${item}`);
  }
  if (items.length > limit) console.log(`    … 其余 ${items.length - limit} 条见 --json`);
}

function cmdInventory(opts) {
  const root = path.resolve(opts.root || process.cwd());
  const res = inventoryAssets({ root });
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }
  if (!res.ok) {
    console.error(`资产分层失败：${JSON.stringify(res.error)}`);
    return 1;
  }
  console.log(`资产分层 · ${res.schema} · policy v${res.policyVersion} · ${res.total} 个受管文件`);
  for (const [cls, meta] of Object.entries(DURABILITY_CLASSES)) {
    console.log(`  ${pad(meta.label, 14)} ${String(res.counts[cls] || 0).padStart(4)}  ${meta.change.padEnd(12)} ${meta.description}`);
    if (opts.verbose) {
      for (const rule of res.rules.filter((r) => r.class === cls)) {
        console.log(`      · ${rule.id}: ${rule.count} (${rule.glob})${rule.versioning ? ` [${rule.versioning}]` : ""}`);
      }
    }
  }
  return 0;
}

function cmdLock(opts) {
  const root = path.resolve(opts.root || process.cwd());
  if (opts.write) {
    const res = writeSpecLock({ root });
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else if (res.ok) console.log(`规范锁已写入 ${DURABILITY_LOCK_PATH}：${res.entries.length} 条版本化规范`);
    else console.error(`规范锁构建失败：${JSON.stringify(res.errors)}`);
    return res.ok ? 0 : 1;
  }
  const res = buildSpecLock({ root });
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }
  if (!res.ok) {
    console.error(`规范锁构建失败：${JSON.stringify(res.errors)}`);
    return 1;
  }
  const byVersioning = {};
  for (const e of res.entries) byVersioning[e.versioning] = (byVersioning[e.versioning] || 0) + 1;
  console.log(`规范锁预演（未写盘）：${res.entries.length} 条版本化规范`);
  for (const [k, v] of Object.entries(byVersioning)) console.log(`  ${k}: ${v}`);
  console.log(`  写入请运行：node scripts/durability.mjs lock --write`);
  return 0;
}

function cmdCheck(opts) {
  const root = path.resolve(opts.root || process.cwd());
  const res = durabilityStatus({ root, strict: Boolean(opts.strict) });
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }
  console.log(`耐久性检查 · ${res.ok ? "PASS" : "FAIL"}`);
  const lock = res.specLock;
  console.log(
    `  规范锁：锁定 ${lock.counts?.locked ?? 0} · 匹配 ${lock.counts?.matched ?? 0} · 升级 ${lock.counts?.advanced ?? 0} · 新增待锁 ${lock.counts?.unlocked ?? 0} · 违规 ${(lock.violations || []).length}`,
  );
  const boundary = res.artifactBoundary;
  console.log(`  产物边界：受管生成文件 ${boundary.counts?.checked ?? 0} · 违规 ${(boundary.violations || []).length}`);
  const t = res.rebuild.totals;
  console.log(
    `  重生缓存：${t.freshDomains}/${t.liveDomains} 领域命中缓存 (${Math.round((t.cacheHitRatio || 0) * 100)}%) · 待重建文件 ${t.filesToRebuild} · 孤儿产物 ${t.orphanArtifacts}`,
  );
  if (res.violations.length > 0) {
    console.log("  违规：");
    printList(res.violations.map((v) => `${v.code} ${v.path || v.domain || ""} — ${v.message}`));
  }
  if (res.info.length > 0) {
    console.log("  提示：");
    printList(res.info.map((v) => `${v.code} ${v.path || v.key || ""} — ${v.message}`), 10);
  }
  return res.ok ? 0 : 1;
}

function summarizePlanLine(row) {
  const pat = row.pattern ? `${row.pattern.id}@${row.pattern.version}` : "-";
  const state = pad(row.state, 8);
  if (row.skipped) return `  [${state}] ${row.domain} (${row.skipped})`;
  if (row.state === "error") return `  [${state}] ${row.domain} ERROR ${row.error}`;
  const extra = row.filesToRebuild.length > 0 ? `rebuild=${row.filesToRebuild.length}` : `fresh=${row.artifactsUpToDate || 0}`;
  const orphan = row.orphanArtifacts?.length ? ` orphan=${row.orphanArtifacts.length}` : "";
  return `  [${state}] ${pad(row.domain, 20)} ${pad(pat, 30)} ${extra}${orphan} key=${(row.cacheKey || "").slice(0, 10)}`;
}

function printPlan(res, { verbose = false, domain = null } = {}) {
  const t = res.totals || {};
  console.log(`重生计划 · ${res.schema}`);
  console.log(
    `  ${t.freshDomains ?? 0}/${t.liveDomains ?? 0} 领域命中缓存 (${Math.round((t.cacheHitRatio || 0) * 100)}%) · 待重建 ${t.filesToRebuild ?? 0} 文件 · 待重建领域 ${t.staleDomains ?? 0} · 阻塞 ${t.blockedDomains ?? 0} · 孤儿产物 ${t.orphanArtifacts ?? 0}`,
  );
  const rows = res.domains.filter((r) => (domain ? r.domain === domain : true));
  const interesting = verbose ? rows : rows.filter((r) => r.state !== "fresh" || r.orphanArtifacts?.length);
  if (interesting.length === 0) {
    console.log("  所有受管产物与锁定规范一致，无待重建项（100% cache hit）");
  } else {
    for (const row of interesting) {
      console.log(summarizePlanLine(row));
      if (row.filesToRebuild?.length && (verbose || row.state === "stale")) {
        for (const f of row.filesToRebuild) console.log(`      - ${f.file} (${f.action || f.status})`);
      }
      if (row.orphanArtifacts?.length) {
        for (const o of row.orphanArtifacts) console.log(`      ! orphan ${o.path} (${o.patternId}@${o.version} != ${o.expected.patternId}@${o.expected.version})`);
      }
    }
  }
}

function cmdPlan(opts) {
  const root = path.resolve(opts.root || process.cwd());
  const domain = typeof opts.domain === "string" ? opts.domain : null;
  const res = planRebuild({ root, domain });
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }
  if (res.error) {
    console.error(`重生计划失败：${JSON.stringify(res.error)}`);
    return 1;
  }
  printPlan(res, { verbose: Boolean(opts.verbose), domain });
  return res.ok ? 0 : 1;
}

function cmdRebuild(opts) {
  const root = path.resolve(opts.root || process.cwd());
  const domain = typeof opts.domain === "string" ? opts.domain : null;
  const write = Boolean(opts.write);
  const res = rebuildArtifacts({ root, domain, write });
  if (typeof opts.receipt === "string") {
    fs.mkdirSync(path.dirname(path.resolve(opts.receipt)), { recursive: true });
    fs.writeFileSync(path.resolve(opts.receipt), `${JSON.stringify(res, null, 2)}\n`, "utf8");
  }
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }
  if (res.error) {
    console.error(`重生失败：${JSON.stringify(res.error)}`);
    return 1;
  }
  const tBefore = res.before?.totals || {};
  if (res.dryRun) {
    console.log(`重生演练（未写盘）· ${res.ok ? "PASS" : "FAIL"}`);
    console.log(
      `  计划重建 ${res.planned.length} 个文件 · 当前 ${tBefore.freshDomains}/${tBefore.liveDomains} 领域已命中缓存 · 待重建领域 ${res.domains.length}`,
    );
    for (const d of res.domains) {
      console.log(`  - ${d.domain} (${d.filesToRebuild.length} files, key=${(d.cacheKey || "").slice(0, 10)})`);
      for (const f of d.filesToRebuild) console.log(`      ${f.file} (${f.action})`);
    }
    if (res.domains.length === 0) console.log("  无需重建");
    return res.ok ? 0 : 1;
  }
  const tAfter = res.after?.totals || {};
  console.log(`重生完成 · ${res.ok ? "PASS" : "FAIL"}`);
  console.log(
    `  写入 ${res.written.length} 个文件 · 剩余待重建 ${tAfter.staleDomains ?? 0} 领域 / ${tAfter.filesToRebuild ?? 0} 文件 · outputsDigest=${(res.outputsDigest || "").slice(0, 12)}`,
  );
  for (const d of res.domains || []) {
    console.log(`  - ${d.domain}: ${d.written?.length || 0} written · after=${d.afterState}`);
    for (const f of d.written || []) console.log(`      ${f.file} (${f.action})`);
  }
  if (res.blocked?.length) {
    console.log("  阻塞：");
    printList(res.blocked.map((b) => `${b.file} — ${b.reason}`));
  }
  return res.ok ? 0 : 1;
}

function cmdAbilityChange(opts) {
  if (typeof opts.from !== "string" || typeof opts.to !== "string") {
    console.error("用法：node scripts/durability.mjs ability-change --from <prev.json> --to <next.json>");
    return 2;
  }
  let previous;
  let next;
  try {
    previous = JSON.parse(fs.readFileSync(path.resolve(opts.from), "utf8"));
    next = JSON.parse(fs.readFileSync(path.resolve(opts.to), "utf8"));
  } catch (error) {
    console.error(`读取 manifest 失败：${error.message}`);
    return 2;
  }
  const res = classifyAbilityChange(previous, next);
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }
  console.log(`Ability 变更判定 · ${res.ok ? "PASS" : "FAIL"} · ${res.kind} (${res.code})`);
  if (res.previous) {
    console.log(`  ${res.previous.id}@${res.previous.version} → ${res.next.id}@${res.next.version}`);
    console.log(`  specDigest: ${res.previous.specDigest?.slice(0, 12)} → ${res.next.specDigest?.slice(0, 12)}`);
    if (res.changedSpecFields?.length) console.log(`  changedSpecFields: ${res.changedSpecFields.join(", ")}`);
    if (res.implementationFieldsChanged?.length) console.log(`  implementationFieldsChanged: ${res.implementationFieldsChanged.join(", ")}`);
    console.log(`  trainingImpact: ${res.trainingImpact}`);
  }
  console.log(`  ${res.message}`);
  return res.ok ? 0 : 1;
}

const argv = process.argv.slice(2);
const command = argv[0] || "check";
const opts = parseArgs(argv.slice(1));
let code = 2;
switch (command) {
  case "inventory":
    code = cmdInventory(opts);
    break;
  case "lock":
    code = cmdLock(opts);
    break;
  case "check":
    code = cmdCheck(opts);
    break;
  case "plan":
    code = cmdPlan(opts);
    break;
  case "rebuild":
    code = cmdRebuild(opts);
    break;
  case "ability-change":
    code = cmdAbilityChange(opts);
    break;
  default:
    console.error(`未知子命令：${command}`);
    console.error("支持：inventory | lock | check | plan | rebuild | ability-change");
    code = 2;
}
process.exitCode = code;
