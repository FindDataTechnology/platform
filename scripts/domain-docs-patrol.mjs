#!/usr/bin/env node
// Deterministic domain-solution documentation patrol.
//
// This is the cheap, always-on half of the domain document self-iteration
// loop. It never calls a model: it reads the checked-in object library,
// computes coverage gaps for every domain, and (with `--enqueue`) turns each
// gapy domain into one Tide active change with a domain frontmatter. Tide's
// normal gap scanner then picks those changes up; a sprint (e.g. with
// `--mode solution-design`) updates the canonical capability-solution
// instance and runs the object-template gate.
//
// Usage:
//   node scripts/domain-docs-patrol.mjs [--repo <dir>] [--json]
//   node scripts/domain-docs-patrol.mjs --enqueue [--json] [--dry-run] [--strict]
//
// Exit codes: 0 = clean or enqueued (report written); 1 = --strict and gaps,
// or invalid arguments / unreadable repo.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildObjectLibrary } from "../facet/object-routes.js";
import { collectPatternLag } from "../lib/domain-pattern.js";

export const DOMAIN_DOCS_PATROL_SCHEMA = "domain-docs-patrol/1";
const DOMAINS_FILES = ["web/public/domains.json", "facet/web/public/domains.json"];

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Collect deterministic capability-solution gaps for a repo. Pure read.
 * @returns {{ok: boolean, domains: number, gaps: Array, byDomain: Map, runtime: object|null, errors: string[]}}
 */
export function collectDomainDocGaps({ repoRoot = process.cwd(), objectsDir = null, env = process.env } = {}) {
  const root = path.resolve(repoRoot);
  const libDir = objectsDir ? path.resolve(objectsDir) : path.join(root, "objects");
  const errors = [];
  if (!isDir(libDir)) {
    return { ok: false, domains: 0, gaps: [], byDomain: new Map(), runtime: null, errors: [`objects dir missing: ${libDir}`] };
  }
  const gapByKey = new Map();
  let domainCount = 0;
  let runtime = null;
  for (const rel of DOMAINS_FILES) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    let lib;
    try {
      lib = buildObjectLibrary({ dir: libDir, source: "repo", env, webDist: path.dirname(file) });
    } catch (err) {
      errors.push(`${rel}: cannot build object library: ${err?.message || err}`);
      continue;
    }
    if (!runtime && lib.skillRuntime) {
      const rt = lib.skillRuntime;
      runtime = {
        skills: rt.skills ?? 0,
        ready: rt.ready ?? 0,
        partial: rt.partial ?? 0,
        missing: rt.missing ?? 0,
        none: rt.none ?? 0,
        installedPacks: rt.installedPacks ?? 0,
        installedServers: rt.installedServers ?? 0,
      };
    }
    const mode = lib.modes.find((m) => m.id === "solution-design");
    if (!mode?.coverage) {
      errors.push(`${rel}: solution-design mode has no domain coverage`);
      continue;
    }
    domainCount = Math.max(domainCount, mode.coverage.summary?.domains || 0);
    for (const doc of mode.coverage.documents || []) {
      for (const item of doc.items || []) {
        if (item.status === "ok") continue;
        const key = `${item.domainId}::${doc.id}`;
        if (!gapByKey.has(key)) {
          gapByKey.set(key, {
            domainId: item.domainId,
            label: item.label || item.domainId,
            documentId: doc.id,
            title: doc.title || doc.id,
            status: item.status,
            instanceId: item.instanceId || null,
            version: item.version || null,
          });
        }
      }
    }
    if ((lib.counts?.invalidInstances || 0) > 0) {
      for (const inst of lib.instances.filter((i) => !i.integrity?.ok)) {
        errors.push(`${rel}: invalid object instance ${inst.ref || inst.id}: ${(inst.integrity?.errors || []).map((e) => e.code).join(",") || "unknown"}`);
      }
    }
  }
  if (!domainCount) errors.push("no domain catalogs found (web/public/domains.json or facet/web/public/domains.json)");
  const gaps = [...gapByKey.values()].sort((a, b) => a.domainId.localeCompare(b.domainId) || a.documentId.localeCompare(b.documentId));
  const byDomain = new Map();
  for (const gap of gaps) {
    if (!byDomain.has(gap.domainId)) byDomain.set(gap.domainId, []);
    byDomain.get(gap.domainId).push(gap);
  }
  return { ok: errors.length === 0, domains: domainCount, gaps, byDomain, runtime, errors };
}

/** Stable active-change id for one domain's solution document gap. */
export function domainDocChangeId(domainId) {
  const safe = String(domainId ?? "").trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!safe) throw new Error(`invalid domain id: ${JSON.stringify(domainId)}`);
  return `domain-docs-${safe}`;
}

function changeFiles({ domainId, label, gaps }) {
  const changeId = domainDocChangeId(domainId);
  const instanceId = `${domainId}-solution`;
  const statuses = [...new Set(gaps.map((g) => g.status))].join(", ");
  const gapLines = gaps
    .map((g) => `- \`${g.documentId}\`：${g.status}${g.instanceId ? `（实例 \`${g.instanceId}\`）` : ""}`)
    .join("\n");
  const proposal = `---
domain: ${domainId}
generated-by: domain-docs-patrol
change-id: ${changeId}
---

# 领域方案文档迭代：${label}（${domainId}）

确定性巡检（\`scripts/domain-docs-patrol.mjs\`）发现该领域的 capability-solution 文档存在缺口：

${gapLines}

用 \`modes/solution-design/mode.json\` 工作包更新 canonical 对象实例
\`objects/instances/${instanceId}/instance.json\`，补齐能力、岗位、技能、证据与 refs，
保持声明与仓库真实对象/技能目录一致，通过 \`facet object-template validate\` 与
\`node scripts/check-domain-documents.mjs\`。

本 change 只在巡检发现缺口时生成；领域恢复 ok 后由正常 Tide 流程收尾归档。
`;
  const tasks = `# 领域方案文档迭代：${domainId}

- [ ] 更新 \`objects/instances/${instanceId}/instance.json\`（${statuses}），补齐能力/岗位/证据/refs 并把 status 设为 review 或 approved
- [ ] 运行 \`node scripts/check-domain-documents.mjs\`，确认 \`${domainId}\` 的 capability-solution 校验通过
- [ ] 运行 \`node scripts/domain-docs-patrol.mjs\`，确认该领域不再有缺口
`;
  return { changeId, proposal, tasks };
}

/**
 * Deterministically create active change folders for gapy domains.
 * Idempotent: an existing \`openspec/changes/<id>\` is never overwritten.
 */
export function enqueueDomainDocChanges({ repoRoot = process.cwd(), gaps = [], dryRun = false } = {}) {
  const root = path.resolve(repoRoot);
  const byDomain = new Map();
  for (const gap of gaps) {
    if (!byDomain.has(gap.domainId)) byDomain.set(gap.domainId, []);
    byDomain.get(gap.domainId).push(gap);
  }
  const enqueued = [];
  const existing = [];
  const wouldEnqueue = [];
  for (const [domainId, domainGaps] of [...byDomain.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const files = changeFiles({ domainId, label: domainGaps[0].label || domainId, gaps: domainGaps });
    const changeDir = path.join(root, "openspec", "changes", files.changeId);
    if (fs.existsSync(changeDir)) {
      existing.push({ domainId, changeId: files.changeId, path: path.relative(root, changeDir) });
      continue;
    }
    if (dryRun) {
      wouldEnqueue.push({ domainId, changeId: files.changeId, path: path.relative(root, changeDir) });
      continue;
    }
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(path.join(changeDir, "proposal.md"), files.proposal);
    fs.writeFileSync(path.join(changeDir, "tasks.md"), files.tasks);
    enqueued.push({ domainId, changeId: files.changeId, path: path.relative(root, changeDir) });
  }
  return { enqueued, existing, wouldEnqueue };
}

/** Stable active-change id for one domain's pattern-lag upgrade. */
export function domainPatternChangeId(domainId) {
  const safe = String(domainId ?? "").trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!safe) throw new Error(`invalid domain id: ${JSON.stringify(domainId)}`);
  return `domain-pattern-${safe}`;
}

function patternChangeFiles(lag) {
  const changeId = domainPatternChangeId(lag.domain);
  const proposal = `---
domain: ${lag.domain}
generated-by: domain-pattern-lag-patrol
change-id: ${changeId}
---

# 领域范式版本升级：${lag.domain}（${lag.pin} → ${lag.latestPin}）

确定性巡检（\`scripts/domain-docs-patrol.mjs\` / \`collectPatternLag\`）发现该领域的蓝图 pin
落后于最新范式版本：

- 当前：\`${lag.blueprint}\` 的 \`pattern: ${lag.pin}\`
- 最新：\`${lag.latestPin}\`

按 \`docs/domain-patterns/README.md\` §7 升级流程：用构造器一次性升级蓝图 pin 与对照表
（自动抬 version、补 updated/history），再跑构造器 verify，未过门项按 Tide 待办闭环处理。
`;
  const tasks = `# 领域范式版本升级：${lag.domain}

- [ ] 运行 \`node scripts/domain-pattern.mjs diff --domain ${lag.domain}\`，确认 ${lag.pin} → ${lag.latestPin} 的字段变更
- [ ] 运行 \`node scripts/domain-pattern.mjs apply --domain ${lag.domain} --write --upgrade\`，同步升级 \`${lag.blueprint}\` 与 \`docs/domain-patterns/domain-pattern-map.yaml\`（version +1、updated、history 自动补）
- [ ] 运行 \`node scripts/domain-pattern.mjs verify --domain ${lag.domain}\`，记录 gap 并按需立 Tide 待办
- [ ] 运行 \`node scripts/check-domain-patterns.mjs --strict\`，确认 ${lag.domain} 不再落后
`;
  return { changeId, proposal, tasks };
}

/** Deterministically create upgrade changes for domains behind the latest pattern version. */
export function enqueuePatternLagChanges({ repoRoot = process.cwd(), lag = [], dryRun = false } = {}) {
  const root = path.resolve(repoRoot);
  const enqueued = [];
  const existing = [];
  const wouldEnqueue = [];
  for (const item of [...lag].sort((a, b) => a.domain.localeCompare(b.domain))) {
    const files = patternChangeFiles(item);
    const changeDir = path.join(root, "openspec", "changes", files.changeId);
    if (fs.existsSync(changeDir)) {
      existing.push({ domainId: item.domain, changeId: files.changeId, path: path.relative(root, changeDir) });
      continue;
    }
    if (dryRun) {
      wouldEnqueue.push({ domainId: item.domain, changeId: files.changeId, path: path.relative(root, changeDir) });
      continue;
    }
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(path.join(changeDir, "proposal.md"), files.proposal);
    fs.writeFileSync(path.join(changeDir, "tasks.md"), files.tasks);
    enqueued.push({ domainId: item.domain, changeId: files.changeId, path: path.relative(root, changeDir) });
  }
  return { enqueued, existing, wouldEnqueue };
}

function parseArgs(argv) {
  const out = { repo: process.cwd(), json: false, enqueue: false, dryRun: false, strict: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--repo") out.repo = argv[++i] || out.repo;
    else if (arg === "--json") out.json = true;
    else if (arg === "--enqueue") out.enqueue = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--strict") out.strict = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return out;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(String(err?.message || err));
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    console.log(`Usage: node scripts/domain-docs-patrol.mjs [--repo <dir>] [--enqueue] [--dry-run] [--json] [--strict]`);
    return;
  }
  const collected = collectDomainDocGaps({ repoRoot: args.repo });
  const patternLag = collectPatternLag({ root: args.repo });
  const result = {
    schema: DOMAIN_DOCS_PATROL_SCHEMA,
    checkedAt: new Date().toISOString(),
    domains: collected.domains,
    ok: collected.ok && collected.gaps.length === 0 && patternLag.length === 0,
    gapCount: collected.gaps.length,
    gapDomains: [...collected.byDomain.keys()].sort(),
    gaps: collected.gaps,
    patternLagCount: patternLag.length,
    patternLag,
    runtime: collected.runtime,
    errors: collected.errors,
    ...(args.enqueue
      ? {
          enqueue: enqueueDomainDocChanges({ repoRoot: args.repo, gaps: collected.gaps, dryRun: args.dryRun }),
          enqueuePatternLag: enqueuePatternLagChanges({ repoRoot: args.repo, lag: patternLag, dryRun: args.dryRun }),
        }
      : {}),
  };
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `[domain-docs-patrol] domains=${result.domains} gaps=${result.gapCount} gapDomains=${result.gapDomains.join(",") || "-"} patternLag=${result.patternLagCount}`,
    );
    for (const gap of result.gaps) {
      console.log(`  - ${gap.domainId} ${gap.documentId}=${gap.status}${gap.instanceId ? ` (${gap.instanceId})` : ""}`);
    }
    for (const lag of result.patternLag) {
      console.log(`  - ${lag.domain} pattern ${lag.pin} → ${lag.latestPin}`);
    }
    if (result.enqueue) {
      console.log(
        `  enqueue: created=${result.enqueue.enqueued.length} existing=${result.enqueue.existing.length}${args.dryRun ? ` wouldCreate=${result.enqueue.wouldEnqueue.length}` : ""}`,
      );
      console.log(
        `  enqueuePatternLag: created=${result.enqueuePatternLag.enqueued.length} existing=${result.enqueuePatternLag.existing.length}${args.dryRun ? ` wouldCreate=${result.enqueuePatternLag.wouldEnqueue.length}` : ""}`,
      );
    }
    for (const e of result.errors) console.error(`FAIL ${e}`);
  }
  if (collected.errors.length) process.exitCode = 1;
  else if (args.strict && (collected.gaps.length || patternLag.length)) process.exitCode = 1;
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().catch((err) => {
    console.error(err?.stack || String(err));
    process.exitCode = 1;
  });
}