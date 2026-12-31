// ── tide-proposer-sweep: 提案岗回合脚本 ──────────────────────────────────────
//
// 常驻 change 载体（tide-proposer-proactive-round D1）：launcher 每 2h 拍起
// `--role proposer` 回合，本脚本读台账 gaps、为每个领域创建 change 骨架。
//
// Pure functions (testable without DB):
//   selectGapsFromEvents(events, batchSize, isTaken) → string[]
//   selectShallowFromEvents(events, batchSize, isTaken) → {domain, depthGap}[]
//   selectCarrierFromEvents(events, batchSize, isTaken) → {product, unlinked, stories}[]
//   changeAlreadyFiled(repoRoot, changeId) → boolean   (live OR archived namesake)
//   roundPlan(repoRoot, events, batchSize) → { axis, gaps?|shallow?|carriers? }
//   createChangeSkeleton({ domain, repoRoot, dryRun }) → { path, files, created }
//
// CLI: node scripts/tide-proposer-sweep.mjs [--batch N] [--repo ROOT] [--dry-run]
// Batch cap also overridable via TIDE_PROPOSER_BATCH (design D2).
// Exit 0 = no-op (no gaps) or proposals created, 1 = failure

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isPgBackend, pgSyncDb } from "../lib/tide-sync-db.js";
import { load as loadYaml } from "js-yaml";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

// ── Pure: extract gaps from drive.proposal_suggestions events ───────────

/**
 * Select up to batchSize gap domains from the most recent usable event.
 * Events are { kind, detail } objects; detail is JSON string with { gaps: string[] }.
 * Returns gaps in stable order, capped at batchSize.
 * @param {Array<{id?: number, kind: string, detail: string}>} events
 * @param {number} batchSize - max gaps per round (default 2)
 * @param {(domain: string) => boolean} [isTaken] - domains already having a change dir;
 *   filtered before the cap so a batch slot goes to a new domain, not an overwrite
 * @returns {string[]} gap domains
 */
export function selectGapsFromEvents(events, batchSize = 2, isTaken = () => false) {
  if (!Array.isArray(events) || events.length === 0) return [];
  // Take the most recent events
  const sorted = [...events].sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
  for (const event of sorted) {
    if (event.kind !== "drive.proposal_suggestions") continue;
    try {
      const detail = JSON.parse(event.detail);
      const gaps = detail.gaps ?? [];
      if (!Array.isArray(gaps)) continue;
      // The NEWEST well-formed event defines the world — an empty list is a
      // real answer ("no missing domains now"). Falling through to an older
      // event with gaps resurrected domains covered since (measured
      // 2026-12-14: re-proposed add-domain-video-creation/-wanxing although
      // both had blueprints). Only a MALFORMED newest event falls back.
      return gaps.filter((domain) => !isTaken(domain)).slice(0, batchSize);
    } catch {
      continue; // malformed event → skip
    }
  }
  return [];
}

/**
 * Select up to batchSize SHALLOW domains from the most recent usable event.
 * User goal 2026-12-14 「按领域深度优化蓝图」: once every domain is covered,
 * the missing-gap selector returns [] and the proposer round is a silent
 * no-op while 15 domains sit at depthGap 12. Shallow selection is the depth
 * half: an event carrying `depthGaps: [{domain, depthGap}]` yields the
 * deepest domains first (stable tie-break by domain id).
 * @param {Array<{id?: number, kind: string, detail: string}>} events
 * @param {number} batchSize
 * @param {(domain: string) => boolean} [isTaken] - a depth-expansion change
 *   already exists for this domain
 * @returns {Array<{domain: string, depthGap: number}>}
 */
export function selectShallowFromEvents(events, batchSize = 2, isTaken = () => false) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const sorted = [...events].sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
  for (const event of sorted) {
    if (event.kind !== "drive.proposal_suggestions") continue;
    // NEWEST usable event only (same rule as the missing-gap selector): an old
    // event's depth list may describe a state that has since changed.
    try {
      const detail = JSON.parse(event.detail);
      const rows = Array.isArray(detail.depthGaps) ? detail.depthGaps : [];
      return rows
        .filter((r) => r && typeof r.domain === "string" && Number(r.depthGap) > 0 && !isTaken(r.domain))
        .sort((a, b) => Number(b.depthGap) - Number(a.depthGap) || String(a.domain).localeCompare(String(b.domain)))
        .slice(0, batchSize)
        .map((r) => ({ domain: r.domain, depthGap: Number(r.depthGap) }));
    } catch {
      continue;
    }
  }
  return [];
}

/**
 * Select up to batchSize products whose stories have NO carrier change (the
 * third discovery axis, 2026-12-15). A story with an empty links.changes can
 * never climb to verified — the aggregator needs a carrier's gate evidence —
 * so an unlinked story is invisible work that the pump must name.
 * @param {Array<{id?: number, kind: string, detail: string}>} events
 * @param {number} batchSize
 * @param {(product: string) => boolean} [isTaken] - carrier change already filed
 * @returns {Array<{product: string, unlinked: number, stories: string[]}>}
 */
export function selectCarrierFromEvents(events, batchSize = 2, isTaken = () => false) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const sorted = [...events].sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
  for (const event of sorted) {
    if (event.kind !== "drive.proposal_suggestions") continue;
    // Newest well-formed event defines the world (same rule as the other
    // selectors); rows arrive pre-sorted by unlinked count.
    try {
      const detail = JSON.parse(event.detail);
      const rows = Array.isArray(detail.storyGaps) ? detail.storyGaps : [];
      return rows
        .filter((r) => r && typeof r.product === "string" && Number(r.unlinked) > 0 && !isTaken(r.product))
        .slice(0, batchSize)
        .map((r) => ({ product: r.product, unlinked: Number(r.unlinked), stories: Array.isArray(r.stories) ? r.stories : [] }));
    } catch {
      continue;
    }
  }
  return [];
}

/**
 * Select up to batchSize products whose stories HAVE carrier changes but those
 * stories' scenarios lack evidence (the FOURTH discovery axis, 2026-12-18).
 * A change that declared only part of its stories' scenarios archives green
 * and nobody files the next batch — measured 2026-12-18: 11 products, 169
 * scenarios with no producer, tide-dashboard alone 32.
 * @param {Array<{id?: number, kind: string, detail: string}>} events
 * @param {number} batchSize
 * @param {(product: string) => boolean} [isTaken] - an evidence-batch change
 *   is already in flight for this product
 * @returns {Array<{product: string, totalMissingScenarios: number, storiesWithGaps: number, details: Object[]}>}
 */
export function selectEvidenceFromEvents(events, batchSize = 2, isTaken = () => false) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const sorted = [...events].sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
  for (const event of sorted) {
    if (event.kind !== "drive.proposal_suggestions") continue;
    // Newest well-formed event defines the world (same rule as the other
    // selectors); rows arrive pre-sorted by missing-scenario count.
    try {
      const detail = JSON.parse(event.detail);
      const rows = Array.isArray(detail.evidenceGaps) ? detail.evidenceGaps : [];
      return rows
        .filter((r) => r && typeof r.product === "string" && Number(r.totalMissingScenarios) > 0 && !isTaken(r.product))
        .slice(0, batchSize)
        .map((r) => ({
          product: r.product,
          totalMissingScenarios: Number(r.totalMissingScenarios),
          storiesWithGaps: Number(r.storiesWithGaps) || 0,
          details: Array.isArray(r.details) ? r.details : [],
        }));
    } catch {
      continue;
    }
  }
  return [];
}

// ── Pure: domain id → the blueprint file that actually declares it ──────────

/**
 * Resolve the blueprint file that owns a domain. A domain id is NOT a product
 * file name: `yizuo-platform` is declared by `yizuo.yaml`, and `facet` by
 * facet-core/facet-market/tide-dashboard's `uses.domains`. Blindly writing
 * `product-blueprints/<domain>.yaml` put a nonexistent file on the card's
 * whitelist (measured 2026-12-18: deepen-yizuo-platform), so the pump resolves
 * first. Order: same-name file → a `uses.domains` declarer whose FILE NAME is
 * a prefix of the domain or vice versa (`yizuo` ⊂ `yizuo-platform`; measured
 * 2026-12-18: agent-rbac.yaml also lists yizuo-platform, but the stories live
 * in yizuo.yaml — alphabetical-first alone picks the wrong owner) → doc's own
 * `product:` field match → first declarer in filename order (stable) →
 * nothing matches → null, and the caller skips.
 * @param {string} domain - domain or product id (e.g. "yizuo-platform")
 * @param {string} repoRoot - repository root
 * @returns {string|null} repo-relative path (e.g. "product-blueprints/yizuo.yaml")
 */
export function blueprintFileFor(domain, repoRoot) {
  const dir = path.join(repoRoot, "product-blueprints");
  const sameName = `${domain}.yaml`;
  if (existsSync(path.join(dir, sameName))) return `product-blueprints/${sameName}`;
  let names;
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".yaml") || n.endsWith(".yml")).sort();
  } catch {
    return null; // no product-blueprints dir → nothing declares it
  }
  const declarers = [];
  for (const name of names) {
    let doc;
    try {
      doc = loadYaml(readFileSync(path.join(dir, name), "utf8"));
    } catch {
      continue; // unparseable blueprint is not a declarer
    }
    const domains = doc?.uses?.domains;
    const declaresDomain = Array.isArray(domains) && domains.map(String).includes(domain);
    const ownsProduct = doc?.product != null && String(doc.product) === domain;
    if (!declaresDomain && !ownsProduct) continue;
    const stem = name.replace(/\.ya?ml$/, "");
    // Name affinity: the file whose stem and the domain prefix each other owns
    // the domain (yizuo ↔ yizuo-platform), ahead of mere declarers like
    // agent-rbac.yaml whose domains list mentions everything downstream.
    const affinity = stem.startsWith(domain) || domain.startsWith(stem);
    declarers.push({ name, affinity, ownsProduct });
  }
  const pick = declarers.find((d) => d.affinity) ?? declarers.find((d) => d.ownsProduct) ?? declarers[0];
  return pick ? `product-blueprints/${pick.name}` : null;
}

// ── Pure: create change skeleton for a domain ────────────────────────────

/**
 * Create a change skeleton directory for a domain.
 * Never overwrites an existing change (a re-run must not reset an in-flight
 * change's proposal/tasks checkboxes). With dryRun, reports `created` without
 * touching disk — the round prints what it would file, which is what
 * `--dry-run` acceptance reads (writes on a dry run polluted a live tree).
 * @param {Object} opts
 * @param {string} opts.domain - domain id (e.g. "investment-research")
 * @param {string} opts.repoRoot - repository root
 * @param {boolean} [opts.dryRun] - don't write; report created/not
 * @returns {{ path: string, files: string[], created: boolean }} created files
 */
export function createChangeSkeleton({ domain, repoRoot, dryRun = false }) {
  const changeId = `add-domain-${domain}`;
  const changeDir = path.join(repoRoot, "openspec", "changes", changeId);

  const files = [
    path.join(changeDir, ".openspec.yaml"),
    path.join(changeDir, "proposal.md"),
    path.join(changeDir, "tasks.md"),
    path.join(changeDir, "tasks.yaml"),
  ];

  if (changeAlreadyFiled(repoRoot, changeId)) {
    return { path: changeDir, files, created: false };
  }
  if (dryRun) return { path: changeDir, files, created: true };

  mkdirSync(changeDir, { recursive: true });

  writeFileSync(
    path.join(changeDir, ".openspec.yaml"),
    `schema: spec-driven\nskip_specs: true\n`
  );

  writeFileSync(
    path.join(changeDir, "proposal.md"),
    `# Proposal: ${changeId}\n\n## Why\n\n领域 \`${domain}\` 的产品蓝图缺口（由 tide-proposer-sweep 自动发现）。\n\n## What Changes\n\n为 \`${domain}\` 领域创建产品蓝图（product-blueprints/${domain}.yaml）。\n\n## 判据\n\n- 蓝图 yaml 通过 \`node scripts/check-product-blueprint.mjs --strict\`\n`
  );

  writeFileSync(
    path.join(changeDir, "tasks.md"),
    `# 任务：${changeId}\n\n- [ ] 1.1 创建 ${domain} 领域产品蓝图\n`
  );

  writeFileSync(
    path.join(changeDir, "tasks.yaml"),
    `tasks:\n  - id: "1.1"\n    kind: implement\n    role: tide-proposer\n    change: "${changeId}"\n    files:\n      - product-blueprints/${domain}.yaml\n    acceptance:\n      - id: blueprint-strict-green\n        kind: command-succeeds\n        command: node scripts/check-product-blueprint.mjs --strict product-blueprints/${domain}.yaml\n    cls: codeable\n`
  );

  return { path: changeDir, files, created: true };
}

/**
 * Create a depth-expansion change skeleton: deepen `<domain>`'s blueprint with
 * new user stories up to its depth target. Idempotent like the missing-domain
 * skeleton (never resets an in-flight change). The blueprint is RESOLVED, not
 * guessed: a domain id is not a file name (`yizuo-platform` lives in
 * `yizuo.yaml`), and a card whitelisting a nonexistent file is undeliverable
 * from the moment it is filed. Unresolvable domain → not filed.
 * @param {Object} opts
 * @param {string} opts.domain
 * @param {number} opts.depthGap
 * @param {string} opts.repoRoot
 * @param {boolean} [opts.dryRun]
 * @returns {{path: string, files: string[], created: boolean, blueprint?: string|null, skipped?: string}}
 */
export function createShallowSkeleton({ domain, depthGap, repoRoot, dryRun = false }) {
  const changeId = `deepen-${domain}`;
  const changeDir = path.join(repoRoot, "openspec", "changes", changeId);
  const blueprint = blueprintFileFor(domain, repoRoot);
  if (!blueprint) {
    // No file declares this domain → filing a card would name a phantom path.
    return { path: changeDir, files: [], created: false, blueprint: null, skipped: "no-blueprint-file" };
  }
  const files = [
    path.join(changeDir, ".openspec.yaml"),
    path.join(changeDir, "proposal.md"),
    path.join(changeDir, "tasks.md"),
    path.join(changeDir, "tasks.yaml"),
  ];
  if (changeAlreadyFiled(repoRoot, changeId)) {
    return { path: changeDir, files, created: false, blueprint };
  }
  if (dryRun) return { path: changeDir, files, created: true, blueprint };
  mkdirSync(changeDir, { recursive: true });
  writeFileSync(path.join(changeDir, ".openspec.yaml"), "schema: spec-driven\nskip_specs: true\n");
  writeFileSync(
    path.join(changeDir, "proposal.md"),
    `# Proposal: ${changeId}\n\n## Why\n\n领域 \`${domain}\` 的蓝图深度缺口 ${depthGap} 条（目标 = 入口面 × 2；由 tide-proposer-sweep 按 drive 的 depthGaps 读数自动立案）。\n覆盖已全清，缺的不是领域而是**故事深度**（用户 2026-12-14「按领域深度优化蓝图」）。\n\n## What Changes\n\n为 \`${domain}\` 增补用户故事（含给定/当/则验收场景，证据锚真实来源），使该域 depthGaps 读数下降。\n\n## 判据\n\n- 蓝图 yaml 通过 strict；\n- \`node scripts/tide-blueprint.mjs depth --json\` 中该域 depthGap 严格小于立案时的 ${depthGap}。\n`
  );
  writeFileSync(path.join(changeDir, "tasks.md"), `# 任务：${changeId}\n\n- [ ] 1.1 为 ${domain} 增补 ${depthGap >= 4 ? 4 : depthGap} 条用户故事\n`);
  writeFileSync(
    path.join(changeDir, "tasks.yaml"),
    `tasks:\n  - id: "1.1"\n    kind: implement\n    role: tide-implementer\n    change: "${changeId}"\n    files:\n      - ${blueprint}\n    acceptance:\n      - id: depth-gap-shrinks\n        kind: command-succeeds\n        command: node scripts/probe-blueprint-depth-gap.mjs ${domain} ${depthGap}\n        note: "探针判对象：该域 depthGap 严格小于立案时的 ${depthGap}（command-succeeds 只看 exit code，不比读数就是假判据）"\n    cls: codeable\n  - id: "2.1"\n    kind: review\n    role: tide-reviewer\n    change: "${changeId}"\n    needs: ["1.1"]\n    files: []\n    acceptance:\n      - id: strict\n        kind: command-succeeds\n        command: npx openspec validate ${changeId} --strict\n    cls: codeable\n`
  );
  return { path: changeDir, files, created: true, blueprint };
}

/**
 * Create a carrier change skeleton: attach listed stories of one product to a
 * change that can carry their evidence (each story gains this change id in
 * links.changes; the implement card judges the blueprint still passes strict).
 * Idempotent; never resets an in-flight change.
 */
export function createCarrierSkeleton({ product, stories, repoRoot, dryRun = false }) {
  const changeId = `carry-${product}-stories`;
  const changeDir = path.join(repoRoot, "openspec", "changes", changeId);
  // `product` is the doc's own `product:` field, which may differ from the file
  // name — resolve it so the card never whitelists a phantom path.
  const blueprint = blueprintFileFor(product, repoRoot);
  if (!blueprint) {
    return { path: changeDir, files: [], created: false, blueprint: null, skipped: "no-blueprint-file" };
  }
  const files = [
    path.join(changeDir, ".openspec.yaml"),
    path.join(changeDir, "proposal.md"),
    path.join(changeDir, "tasks.md"),
    path.join(changeDir, "tasks.yaml"),
  ];
  if (changeAlreadyFiled(repoRoot, changeId)) {
    return { path: changeDir, files, created: false };
  }
  if (dryRun) return { path: changeDir, files, created: true };
  mkdirSync(changeDir, { recursive: true });
  const storyList = stories.slice(0, 10);
  writeFileSync(path.join(changeDir, ".openspec.yaml"), "schema: spec-driven\nskip_specs: true\n");
  writeFileSync(
    path.join(changeDir, "proposal.md"),
    `# Proposal: ${changeId}\n\n## Why\n\n蓝图 \`${product}\` 有 ${stories.length} 条故事没有任何承载 change（stories-without-carrier 轴，用户 2026-12-15 点题「发现和管理机制」）——没有载体就没有 gate 证据，故事永远到不了 verified。\n\n## What Changes\n\n为下列故事各挂一个可判的承载 change：${storyList.map((x) => `\`${x}\``).join("、")}${stories.length > 10 ? " 等" : ""}；本 change 在蓝图侧为它们补 links.changes，实施卡落一条可判的验收场景。\n\n## 判据\n\n- 蓝图 strict 通过；\n- \`node scripts/tide-blueprint.mjs list\` 中该产品 stories-without-carrier 计数下降。\n`
  );
  writeFileSync(path.join(changeDir, "tasks.md"), `# 任务：${changeId}\n\n- [ ] 1.1 为 ${product} 的 ${storyList.length} 条故事挂载体并落可判场景\n`);
  writeFileSync(
    path.join(changeDir, "tasks.yaml"),
    `tasks:\n  - id: "1.1"\n    kind: implement\n    role: tide-implementer\n    change: "${changeId}"\n    files:\n      - ${blueprint}\n    acceptance:\n      - id: carriers-attached\n        kind: command-succeeds\n        command: node scripts/check-product-blueprint.mjs --strict ${blueprint}\n        note: "为 storyGaps 里的故事补 links.changes 与可判场景后 strict 仍绿；计数下降由下一轮 drive 的 storyGaps 读数证明"\n    cls: codeable\n`
  );
  return { path: changeDir, files, created: true };
}

export function createEvidenceSkeleton({ product, details, repoRoot, dryRun = false }) {
  const stories = (Array.isArray(details) ? details : [])
    .filter((d) => d && typeof d.storyId === "string" && Array.isArray(d.missingScenarios) && d.missingScenarios.length > 0)
    // Deepest stories first; the per-batch scenario cap then spends the batch on
    // the stories that close the most of the gap.
    .sort((a, b) => b.missingScenarios.length - a.missingScenarios.length);
  // One batch stays reviewable: cap scenarios per change, the NEXT batch picks
  // up the rest on a later proposer round.
  const MAX_SCENARIOS = 24;
  const picked = [];
  let total = 0;
  for (const d of stories) {
    if (total >= MAX_SCENARIOS) break;
    const ids = d.missingScenarios.slice(0, MAX_SCENARIOS - total);
    picked.push({ storyId: d.storyId, scenarios: ids });
    total += ids.length;
  }
  if (picked.length === 0) return { path: null, files: [], created: false, changeId: null };

  // Same rule the deepen/carrier skeletons already follow, and the one evidence
  // lacked (defect B2, measured 2026-12-19): a card whitelisting a blueprint file
  // that does not exist is undeliverable from the moment it is filed. The ledger's
  // evidenceGaps names products (`ai-native-language`) that no
  // product-blueprints/*.yaml declares — its stories live in an archived change —
  // so the hard-coded `product-blueprints/<product>.yaml` whitelist was a phantom.
  // Resolve it the way they do; unresolvable → not filed.
  const blueprint = blueprintFileFor(product, repoRoot);
  if (!blueprint) {
    return { path: null, files: [], created: false, changeId: null, blueprint: null, skipped: "no-blueprint-file" };
  }

  // Batch discipline: while one batch is IN FLIGHT for this product the round
  // must not stack another (the proposal's idempotency rule); once every batch
  // is archived the NEXT number is the continuation the proposal asks for.
  const changesDir = path.join(repoRoot, "openspec", "changes");
  const archiveDir = path.join(changesDir, "archive");
  const batchRe = new RegExp(`^${product.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-story-evidence-batch(\\d+)$`);
  const readNames = (dir) => { try { return readdirSync(dir); } catch { return []; } };
  for (const name of readNames(changesDir)) {
    if (batchRe.test(name)) return { path: null, files: [], created: false, changeId: name }; // in flight → skip
  }
  let maxBatch = 0;
  for (const name of readNames(archiveDir)) {
    // Archived dirs carry a date prefix (`2026-12-18-<changeId>`).
    const m = name.replace(/^\d{4}-\d{2}-\d{2}-/, "").match(batchRe);
    if (m) maxBatch = Math.max(maxBatch, Number(m[1]));
  }
  const changeId = `${product}-story-evidence-batch${maxBatch + 1}`;
  // Defect B1 (measured 2026-12-19): the --dry-run acceptance command really
  // created the batch dirs and probe file, because this skeleton never took
  // `dryRun` while deepen/carrier did. Report `created` without writing, before
  // any mkdirSync below.
  if (dryRun) return { path: path.join(changesDir, changeId), files: [], created: true, changeId, blueprint };

  const changeDir = path.join(changesDir, changeId);
  const probeRel = `scripts/test-${product}-stories.mjs`;
  const probePath = path.join(repoRoot, probeRel);
  const files = [
    path.join(changeDir, ".openspec.yaml"),
    path.join(changeDir, "proposal.md"),
    path.join(changeDir, "tasks.md"),
    path.join(changeDir, "tasks.yaml"),
    path.join(changeDir, "acceptance.yaml"),
    probePath,
  ];
  mkdirSync(changeDir, { recursive: true });

  writeFileSync(path.join(changeDir, ".openspec.yaml"), "schema: spec-driven\nskip_specs: true\n");

  const scenarioCount = total;
  writeFileSync(
    path.join(changeDir, "proposal.md"),
    `# Proposal: ${changeId}\n\n## Why\n\n蓝图 \`${product}\` 有 ${stories.length} 条已挂 change 的故事场景没有证据（第四发现轴 evidenceGaps，2026-12-18）——上一批证据 change 只声明了一部分就归档，剩下的场景永远停在 covered=false。本批接 ${scenarioCount} 个场景：\n\n${picked.map((p) => `- \`${p.storyId}\`：${p.scenarios.join(", ")}`).join("\n")}\n\n## What Changes\n\n1. \`${probeRel}\`：${scenarioCount} 条场景判据（TODO 桩先红，逐条换成真实锚）。\n2. \`openspec/changes/${changeId}/acceptance.yaml\`：${scenarioCount} 条 dotted 声明。\n3. 蓝图 \`${product}\` 的故事双侧登记（links.changes 挂本 change）。\n\n## 判据\n\n- \`node scripts/check-story-acceptance-decl.mjs ${changeId}\` 通过（故事/场景存在且双侧登记）；\n- 下一轮 \`tide-blueprint board\` 中该产品 evidenceGaps 读数下降。\n`
  );

  writeFileSync(
    path.join(changeDir, "tasks.md"),
    `# 任务：${changeId}\n\n- [ ] 1.1 ${product} 的 ${scenarioCount} 个场景探针锚换成真实断言并双侧登记\n`
  );

  writeFileSync(
    path.join(changeDir, "tasks.yaml"),
    `review_verify: combined\ntasks:\n  - id: "1.1"\n    kind: implement\n    role: tide-implementer\n    change: ${changeId}\n    files:\n      - ${blueprint}\n      - ${probeRel}\n      - openspec/changes/${changeId}/acceptance.yaml\n    acceptance:\n      - id: links-and-decl\n        kind: command-succeeds\n        command: node scripts/check-story-acceptance-decl.mjs ${changeId}\n    cls: codeable\n  - id: "2.1"\n    kind: verify\n    role: tide-verifier\n    change: ${changeId}\n    needs: ["1.1"]\n    files: []\n    acceptance:\n      - id: decl-valid\n        kind: command-succeeds\n        command: node scripts/check-story-acceptance-decl.mjs ${changeId}\n    cls: codeable\n`
  );

  const decl = picked
    .flatMap((p) =>
      p.scenarios.map(
        (sc) => `  - story: ${p.storyId}\n    scenario: ${sc}\n    kind: command-succeeds\n    target: node ${probeRel} --story ${p.storyId} --scenario ${sc}\n    expect: "pass"`
      )
    )
    .join("\n");
  writeFileSync(
    path.join(changeDir, "acceptance.yaml"),
    `# ${product} 场景证据声明（story-evidence-binding 格式，${scenarioCount} 场景）。\nscenarios:\n${decl}\n`
  );

  // Probe: append-only. An existing probe (a previous batch's) keeps its real
  // anchors; the new scenarios simply have no anchor yet, which the probe
  // reports as `unknown scenario` exit 2 — an honest red, not a fake pass.
  if (!existsSync(probePath)) {
    mkdirSync(path.dirname(probePath), { recursive: true });
    const checks = picked
      .flatMap((p) =>
        p.scenarios.map(
          (sc) => `  "${p.storyId}.${sc}": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },`
        )
      )
      .join("\n");
    writeFileSync(
      probePath,
      `#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario (bare run is not a unit test)
// ${product} 故事场景判据（openspec: ${changeId} 起手，后续批次续写）。
// 每个场景必须是真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(\`--\${n}\`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node ${probeRel} --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(\`fail \${story}.\${scenario}: \${msg}\`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
void read;

const CHECKS = {
${checks}
};
const check = CHECKS[\`\${story}.\${scenario}\`];
if (!check) { console.error(\`fail: unknown scenario \${story}.\${scenario}\`); process.exit(2); }
console.log(\`pass \${story}.\${scenario}: \${check()}\`);
`
    );
  }

  return { path: changeDir, files, created: true, changeId };
}

// ── Pure: is a change id already filed (live or archived)? ─────────────────

/**
 * A change id is "taken" when a change of that name exists, whether in flight
 * (`openspec/changes/<id>`) or archived (`openspec/changes/archive/<date>-<id>`).
 * Checking only the live dir let an archived namesake re-propose every round:
 * archived changes carry a `YYYY-MM-DD-` prefix, so a bare `existsSync` misses
 * them and the pump refiles the white account (measured 2026-12-18: deepen-data-ontology
 * / deepen-ecommerce re-filed though both archived 2026-12-15/16).
 * @param {string} repoRoot
 * @param {string} changeId
 * @returns {boolean}
 */
export function changeAlreadyFiled(repoRoot, changeId) {
  const changesDir = path.join(repoRoot, "openspec", "changes");
  if (existsSync(path.join(changesDir, changeId))) return true;
  const archiveDir = path.join(changesDir, "archive");
  if (!existsSync(archiveDir)) return false;
  return readdirSync(archiveDir).some(
    (name) => name === changeId || name.replace(/^\d{4}-\d{2}-\d{2}-/, "") === changeId
  );
}

// ── Pure: what does this round act on? (axis + items) ──────────────────────

/**
 * Pick the round's axis and items. FOUR axes in priority order — missing
 * domains, shallow domains, carrier-less stories, evidence gaps — each filtered
 * by changeAlreadyFiled (live OR archived) BEFORE the batch cap, so an archived
 * namesake can't eat a slot. This wiring is the bug's actual surface: a
 * selector unit test with an injected isTaken stays green even if main() calls
 * the wrong predicate; this function is what main() must call.
 * @param {string} repoRoot
 * @param {Array<{id?: number, kind: string, detail: string}>} events
 * @param {number} batchSize
 * @returns {{axis: "none"|"gaps"|"shallow"|"carriers"|"evidence", gaps?: string[], shallow?: Array<{domain: string, depthGap: number}>, carriers?: Array<{product: string, unlinked: number, stories: string[]}>, evidence?: Array<{product: string, totalMissingScenarios: number, details: Object[]}>}}
 */
export function roundPlan(repoRoot, events, batchSize = 2, { retirePaperAxes = false } = {}) {
  const filed = (id) => changeAlreadyFiled(repoRoot, id);
  // Axis priority (2026-12-19): evidence gaps FIRST. The user goal is story
  // evidence chains (verified 82/359); with depthGaps permanently non-empty
  // (12 domains), a depth-first order starves the evidence axis forever
  // (2h/round ⇒ never reaches it). Missing domains stay first (a domain with
  // no blueprint at all is the largest gap), then evidence, then depth,
  // then carriers.
  const gaps = selectGapsFromEvents(events, batchSize, (d) => filed(`add-domain-${d}`));
  if (gaps.length > 0) return { axis: "gaps", gaps };
  // 2026-12-20 development-lanes：evidence / shallow / carriers 三条轴是
  // 「纸面 change 流水线」（story-evidence / deepen-* / carry-*-stories），
  // 把 BDD 退化成台账。CLI（main）传 retirePaperAxes=true 退场它们——只保留
  // 缺蓝图领域的骨架；能力切片由提案岗按目标契约立厚 change（见 proposer persona）。
  if (retirePaperAxes) return { axis: "none" };
  // Evidence axis: a product's NEXT evidence batch is a numbered id (evidence
  // batch 1, 2, …). "Filed" must not block batch N+1 because batch N exists —
  // only an in-flight change for the SAME number counts, and
  // createEvidenceSkeleton picks the next free number.
  const evidence = selectEvidenceFromEvents(events, batchSize, () => false);
  if (evidence.length > 0) return { axis: "evidence", evidence };
  const shallow = selectShallowFromEvents(events, batchSize, (d) => filed(`deepen-${d}`));
  if (shallow.length > 0) return { axis: "shallow", shallow };
  const carriers = selectCarrierFromEvents(events, batchSize, (p) => filed(`carry-${p}-stories`));
  if (carriers.length > 0) return { axis: "carriers", carriers };
  return { axis: "none" };
}

// ── Pure: resolve the round's WIP cap ──────────────────────────────────────

/**
 * Resolve the batch size for this round: default 2, `--batch N` flag, and
 * `TIDE_PROPOSER_BATCH` env (launcher-facing override, wins over the flag —
 * design D2). Clamped to [1, 10]; invalid values fall through.
 * @param {string[]} args - CLI args (only --batch is consulted)
 * @param {Object} env - env map, defaults to process.env
 * @returns {number} batch size in [1, 10]
 */
export function resolveBatchSize(args, env = process.env) {
  let batchSize = 2;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--batch" && args[i + 1]) {
      const n = Number.parseInt(args[i + 1], 10);
      if (Number.isFinite(n)) batchSize = n;
      i++;
    }
  }
  if (env.TIDE_PROPOSER_BATCH) {
    const n = Number.parseInt(env.TIDE_PROPOSER_BATCH, 10);
    if (Number.isFinite(n)) batchSize = n;
  }
  if (batchSize < 1) batchSize = 1;
  if (batchSize > 10) batchSize = 10;
  return batchSize;
}

// ── CLI entry ────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const batchSize = resolveBatchSize(args);
  const dryRun = args.includes("--dry-run");
  let root = repoRoot;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--repo" && args[i + 1]) {
      root = args[i + 1];
      i++;
    }
  }

  // Read gaps from ledger (wave_events table)
  let events = [];
  try {
    const q = "SELECT id, kind, detail FROM wave_events WHERE kind='drive.proposal_suggestions' ORDER BY id DESC LIMIT 20";
    if (isPgBackend()) {
      // PG 优先（2026-12-19 直连面迁移）：PgSyncDatabase 同接口（detail 经桥归一为 JSON 串）。
      events = pgSyncDb().prepare(q).all();
    } else {
      const Database = (await import("better-sqlite3")).default;
      const dbPath = process.env.TIDE_DB || path.join(process.env.HOME, ".facet", "tide.db");
      if (existsSync(dbPath)) {
        const db = new Database(dbPath, { readonly: true });
        try {
          events = db.prepare(q).all();
        } finally {
          db.close();
        }
      }
    }
  } catch {
    // No ledger → no-op, don't block
  }

  // 2026-12-20：纸面骨架轴退场（development-lanes）；只留缺蓝图领域。
  const plan = roundPlan(root, events, batchSize, { retirePaperAxes: true });

  if (plan.axis === "none") {
    console.log("proposer-sweep: no pending blueprint-gap domains（纸面骨架轴已退场：story-evidence / deepen-* / carry-*-stories 不再自动立账；请按目标契约立厚 change）");
    process.exit(0);
  }

  if (plan.axis === "evidence") {
    const made3 = [];
    for (const { product, totalMissingScenarios, details } of plan.evidence) {
      const skeleton = createEvidenceSkeleton({ product, details, repoRoot: root, dryRun });
      if (!skeleton.created) {
        // Two different reasons land on `created:false` and they must not read
        // the same: "already in flight" is idempotence; "no blueprint declares
        // this product" is a phantom gap the ledger still reports
        // (ai-native-language) and naming it is what lets the next round decide
        // where those scenarios belong instead of re-filing forever.
        if (skeleton.skipped === "no-blueprint-file") {
          console.log(`proposer-sweep: evidence batch for '${product}' skipped — no product-blueprints/*.yaml declares it (phantom gap)`);
          continue;
        }
        console.log(`proposer-sweep: evidence batch for '${product}' already in flight (${skeleton.changeId}), skipped`);
        continue;
      }
      made3.push(product);
      console.log(`proposer-sweep: created ${skeleton.changeId} (missing=${totalMissingScenarios}) at ${skeleton.path}`);
    }
    console.log(`proposer-sweep: ${made3.length} evidence batch(es) created from ${plan.evidence.length} product(s)`);
    process.exit(0);
  }

  if (plan.axis === "carriers") {
    const made2 = [];
    for (const { product, unlinked, stories } of plan.carriers) {
      const skeleton = createCarrierSkeleton({ product, stories, repoRoot: root, dryRun });
      if (!skeleton.created) { console.log(`proposer-sweep: carrier change for '${product}' already exists, skipped`); continue; }
      made2.push(product);
      console.log(`proposer-sweep: created carry-${product}-stories (unlinked=${unlinked}) at ${skeleton.path}`);
    }
    console.log(`proposer-sweep: ${made2.length} carrier change(s) created from ${plan.carriers.length} product(s)`);
    process.exit(0);
  }

  if (plan.axis === "shallow") {
    const made = [];
    for (const { domain, depthGap } of plan.shallow) {
      const skeleton = createShallowSkeleton({ domain, depthGap, repoRoot: root, dryRun });
      if (!skeleton.created) {
        if (skeleton.skipped === "no-blueprint-file") {
          console.log(`proposer-sweep: domain '${domain}' has no blueprint file — skipped`);
          continue;
        }
        console.log(`proposer-sweep: deepen change for '${domain}' already exists, skipped`);
        continue;
      }
      made.push({ domain, depthGap, path: skeleton.path });
      console.log(`proposer-sweep: created deepen-${domain} (depthGap=${depthGap}) at ${skeleton.path}`);
    }
    console.log(`proposer-sweep: ${made.length} deepen change(s) created from ${plan.shallow.length} shallow domain(s)`);
    process.exit(0);
  }

  const created = [];
  for (const domain of plan.gaps) {
    const skeleton = createChangeSkeleton({ domain, repoRoot: root, dryRun });
    if (!skeleton.created) {
      console.log(`proposer-sweep: change for domain '${domain}' already exists, skipped`);
      continue;
    }
    created.push({ domain, path: skeleton.path });
    console.log(`proposer-sweep: created change for domain '${domain}' at ${skeleton.path}`);
  }

  console.log(`proposer-sweep: ${created.length} change(s) created from ${plan.gaps.length} gap(s)`);
}

export { main };

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`proposer-sweep: ${err?.message ?? err}`);
    process.exit(1);
  });
}