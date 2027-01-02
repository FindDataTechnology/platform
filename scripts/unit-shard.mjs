#!/usr/bin/env node
// ── Partition the unit suite by FILE LIST ───────────────────────────────────
//
// Why this exists: the unit suite is ~63 min on a cold 2-core runner, and it is
// the gate's throughput ceiling (openspec: slim-unit-suite-runtime). The one
// lever nobody had pulled is `--test-concurrency=1`'s SCOPE: it serialises
// every file to protect a handful of files that share global state. Separate
// machines are not that hazard — they are separate processes AND separate
// filesystems — so splitting the FILE LIST across runners keeps the invariant
// (each file still runs alone, in order) while cutting wall clock ~N×.
//
// It must never be `--test-shard`: that flag partitions the FLATTENED CASE
// list, so one file's cases land on different runners and run concurrently.
// scripts/test-unit-shard-safety.mjs measured it and pins the ban.
//
// Usage
//   node scripts/unit-shard.mjs --list                 # every file, one per line
//   node scripts/unit-shard.mjs --shard 3/8            # this shard's files
//   node scripts/unit-shard.mjs --shard 3/8 --manifest /tmp/shard.json
//   node scripts/unit-shard.mjs --check-artifacts /tmp/shards
//   node scripts/unit-shard.mjs --run --shard 3/8      # exec node --test on it
//
// `--run` is what a developer uses instead of the full suite:
//   npm run test:unit:shard -- 3 8
import { spawnSync } from "node:child_process";
import { isAreaPath } from "../lib/ci-path-tier.js";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 可被测试指向一座临时仓（--run 的逐文件超时/预算行为要能在假仓上验）。
const REPO = process.env.UNIT_SHARD_REPO
  ? path.resolve(process.env.UNIT_SHARD_REPO)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const UNIT_GLOB = "scripts/test-*.mjs";

/**
 * The one definition of "the unit suite's file list". As of 2026-11-15 it is a
 * UNION, not the old single glob: an audit that day found directories of tests
 * no lane ran — `lib/*.test.js` (129 tests, all green), `agent-runner/test/`
 * (37, all green), `test/*.test.mjs` (84 after two repairs). The old glob
 * answered "which files does the runner take" with "whatever scripts/ happens
 * to hold", so a test written anywhere else was born orphaned:
 * `test/supply-instance-report.test.mjs` was authored against vitest (which the
 * repo does not declare) and had never executed once;
 * `test/memory-dashboard.test.mjs` had rotted after a page import changed and
 * nobody could know. New directories must join this union (or their files must
 * carry the lane-skip marker below); a NEW FILE in a listed directory joins
 * automatically — that direction is the whole point.
 */
export const UNIT_DIRS = [
  // Suffix form too (`tide.test.mjs`): 2026-12-11 audit found four
  // `scripts/*.test.mjs` (tide CLI 23-assertion suite, env-round, repo-inflight,
  // task-classify) that the old `test-` prefix predicate never picked up —
  // authored, committed, and never run by any lane.
  { dir: "scripts", test: (f) => (f.startsWith("test-") && f.endsWith(".mjs")) || f.endsWith(".test.mjs") },
  // Both extensions: `fleet-senses.test.mjs` sat beside `.test.js` files and
  // fell through the `.js`-only predicate.
  { dir: "lib", test: (f) => f.endsWith(".test.js") || f.endsWith(".test.mjs") },
  { dir: "test", test: (f) => f.endsWith(".test.mjs") },
  // 2026-12-14: facet/*.test.mjs (10 files, 107 assertions — evidence chain,
  // role-prefs, human board, board dispatch…) were born orphaned: authored in
  // this directory because the modules live there, never run by any lane.
  // Measured green before onboarding.
  { dir: "facet", test: (f) => f.endsWith(".test.mjs") },
  { dir: "agent-runner/test", test: (f) => f.endsWith(".test.mjs") },
  // `tools/` gained split-facet-repo.test.mjs with facet-own-repo 1.3 (landed
  // 2026-12-16 via the rescue census); it sat outside every lane — the exact
  // "authored, committed, never run" shape this list exists to prevent.
  { dir: "tools", test: (f) => f.endsWith(".test.mjs") },
  // `gateway/` gained facet-proxy.test.mjs with knowledge-public-artifact-face
  // 1.1 (2026-12-17): the proxy forwarder's own tests, authored beside the
  // module and — by the exact shape this list prevents — run by no lane.
  { dir: "gateway", test: (f) => f.endsWith(".test.mjs") },
  // `server/` was missing until 2026-11-25, so `grant-verify.test.js` and
  // `routes/erp-shop-proxy.test.js` were authored, committed and NEVER RUN by
  // CI — the coverage gate only failed because it scans for exactly this, and
  // because nobody had published a snapshot since they landed. Both pass
  // (17/17 serial); they simply had no lane.
  { dir: "server", test: (f) => f.endsWith(".test.js") || f.endsWith(".test.mjs") },
  // 2026-12-17: knowledge-standalone-deploy 2.1's route suite landed as .test.mjs
  // and the .js-only predicate left it in no lane (coverage gate caught it).
  { dir: "server/routes", test: (f) => f.endsWith(".test.js") || f.endsWith(".test.mjs") },
  // `packages/chat-kit/` shipped a `test/` dir that the old OTHER_LANES excuse
  // ("exercised through app/ and miniapp/ lanes") never actually ran — the
  // package is consumed by web/, not app/miniapp. Wire it in so a published
  // chat-kit change is gated by its own controller/consumer tests.
  { dir: "packages/chat-kit/test", test: (f) => f.endsWith(".test.mjs") },
  // notify (memory_notify) landed agent-event-bus/ and notification-channels/
  // tests beside their modules; nested lib dirs are not matched by the
  // top-level `lib` predicate, so they sat outside every lane (coverage gate
  // 2026-12-19). Both measured green before onboarding.
  // live-stage 1.2–1.4 (2026-12-31) landed its test/ dir with 4 suites (16 cases
  // green) outside every lane — same coverage-gate catch as lib/test above.
  { dir: "live-stage/test", test: (f) => f.endsWith(".test.mjs") },
  // memory-share-package 1.1 (2026-12-31) authored its suites under lib/test/,
  // a directory neither the top-level `lib` predicate nor any lane matched —
  // coverage gate flagged both as files no shard would ever run. 18 cases green.
  { dir: "lib/test", test: (f) => f.endsWith(".test.mjs") },
  { dir: "lib/agent-event-bus", test: (f) => f.endsWith(".test.js") || f.endsWith(".test.mjs") },
  { dir: "lib/notification-channels", test: (f) => f.endsWith(".test.js") || f.endsWith(".test.mjs") },
  // `server/workbench/` landed with the tide wave workbench (2026-12-06) and
  // sat outside every lane, so the coverage gate flagged index.test.mjs as a
  // file no shard would ever run. Wire the subdirectory in rather than moving
  // the test: the module under test lives beside it.
  { dir: "server/workbench", test: (f) => f.endsWith(".test.mjs") },
  // `packages/facet-kernel/src` held session.test.js (the kernel's own unit
  // suite) since facet-kernel-session-runtime 1.x with no lane — the same
  // orphan shape. Its spawn-heavy dsh-contract.test.js declares lane-skip on
  // line 1 (real dsh runtime + local stub), so only the pure unit test joins
  // the shards.
  { dir: "packages/facet-kernel/src", test: (f) => f.endsWith(".test.js") },
  // `facet/cli/` gains its first unit test with facet-init-pack-factory 1.x
  // (init.test.mjs). Without this entry the file runs nowhere: the suite is
  // this list, so a test beside the CLI is born orphaned — the same shape the
  // comment above describes for lib/, test/ and server/.
  { dir: "facet/cli", test: (f) => f.endsWith(".test.mjs") },
  // `packs/tide-guide/` 的 test-skills.test.mjs 随 skill-suite 落地（2026-12-15），
  // 同形孤儿：写在包旁、无 lane 认领——coverage 闸在 4cd5cd9c shard 7 实证。
  { dir: "packs/tide-guide", test: (f) => f.endsWith(".test.mjs") },
  // (bare { dir: "facet" } 在文件上部已声明——50a611d75 加 facet/*.test.mjs
  //  纳管时重复加了一次，分片把顶层测试算两遍；2026-12-14 删重复)
  // `fd-payments/` (openspec: add-payment-ledger-infrastructure) is a
  // self-contained service core whose tests live beside their modules — the
  // directory is meant to be extractable to its own repo unchanged, so moving
  // the tests into test/ would be the wrong fix. Declared here so the money
  // invariants are in the same lane as everything else.
  { dir: "fd-payments/test", test: (f) => f.endsWith(".test.mjs") },
  // `facet/browser-domain/` (facet-browser-capability-domain): tests live beside
  // their modules like fd-payments, one level under `facet/` — and `unitFiles`
  // walks only the top level of a lane dir, so the bare `{ dir: "facet" }` entry
  // above does NOT reach them (caught by the coverage gate on 2026-12-10).
  { dir: "facet/browser-domain", test: (f) => f.endsWith(".test.mjs") },
  // 2027-01-02: providers/playwright.provider.test.mjs 新增在 browser-domain 的
  // 一级子目录（unitFiles 只看顶层目录，browser-domain 那条看不见）。
  { dir: "facet/browser-domain/providers", test: (f) => f.endsWith(".test.mjs") },
  // `research/ai-native-language/` (diagnose.test.mjs + parser.test.mjs) was
  // authored beside the modules and sat outside every lane; the coverage gate
  // flagged both files on 2026-12-26. Measured green (10 tests) before onboarding.
  { dir: "research/ai-native-language", test: (f) => f.endsWith(".test.mjs") },
  // agent-runner's top-level tests (acp-task-runner.test.js): `agent-runner/test`
  // was a lane but files beside it were not.
  { dir: "agent-runner", test: (f) => f.endsWith(".test.js") || f.endsWith(".test.mjs") },
  // `facet/web/src/lib/` (facet-settings-surface D): the browser-local BYOK
  // provider's pure validation/merge logic, tested beside its module. Without
  // this entry the file ran nowhere — the coverage gate caught it same-night.
  { dir: "facet/web/src/lib", test: (f) => f.endsWith(".test.mjs") },
  // 2026-12-14: the multi-pack-hub gate-alias test lives one level up
  // (`facet/web/src/`), so the lib entry above cannot see it — the coverage
  // gate named it by file ("no lane runs").
  { dir: "facet/web/src", test: (f) => f.endsWith(".test.mjs") },
  // `packs/<name>/` plugin tests (local-plugin-set, 2026-12-11): the mcp-local /
  // proxy-local plugin suites live beside their manifests — the coverage gate
  // caught both orphaned on snapshot 4168221. One entry cannot glob nested
  // dirs (`unitFiles` walks a lane dir's TOP level only), so the two pack dirs
  // are named; a future pack adds its dir here the same way.
  { dir: "packs/mcp-local", test: (f) => f.endsWith(".test.mjs") },
  { dir: "packs/proxy-local", test: (f) => f.endsWith(".test.mjs") },
  // `packs/exec-k8s/` (openspec: packs-exec-k8s-adapter): the cluster adapter's
  // contract suite — fake kube client, no cluster, no credentials. Named like its
  // siblings; the real-cluster round stays a deploy-side environment gate.
  { dir: "packs/exec-k8s", test: (f) => f.endsWith(".test.mjs") },
  // Nested script dirs: the coverage gate's TOP_DECLARED scan only ever read a
  // lane's top level, so subdirectories under scripts/ and lib/ were invisible
  // BOTH as orphans and as runnable — six read-only-decision suites (tide CLI,
  // env-round, repo-inflight, task-classify, bench-contract-parity, harness-
  // delivery-matrix) sat authored-but-never-run. Found by making the scan
  // recursive (2026-12-11); wired in rather than moved.
  { dir: "scripts/lib", test: (f) => f.endsWith(".test.mjs") },
  // `opt/platform/` (steel-cells-cold-data-to-rustfs): the cold-data offsite
  // module is a node-side platform module whose tests live beside it. It sat
  // outside every lane, so its 16 assertions never ran in CI — the same
  // born-orphaned shape as lib/, test/, server/ above. Declared here so the
  // offsite contract (hot-DB exclusion, listing-is-verification, prune gate)
  // is gated per commit.
  { dir: "opt/platform", test: (f) => f.endsWith(".test.mjs") },
  // 2026-12-29 test-debt audit: 14 web test files (186 tests) existed beside
  // their modules and were excluded by the coverage gate as "web has no unit
  // lane yet" — authored, committed, never run. Node 26 runs the .ts files
  // directly (TS type stripping, no Vite build needed); all 14 pass.
  { dir: "web/src/lib", test: (f) => f.endsWith(".test.ts") || f.endsWith(".test.mjs") },
  { dir: "web/src/components/chat-kit", test: (f) => f.endsWith(".test.mjs") },
  { dir: "web/src/components/recruitment", test: (f) => f.endsWith(".test.ts") },
  { dir: "web/src/components/console", test: (f) => f.endsWith(".test.ts") },
  // 2026-12-29 test-debt audit: package-local suites that no lane ran even
  // though the same directories' siblings were already wired (chat-kit/test,
  // facet-kernel/src). All 4 suites (117 tests) pass under node --test.
  { dir: "packages/chat-kit/src/composer", test: (f) => f.endsWith(".test.mjs") },
  { dir: "packages/facet-acceptance/src", test: (f) => f.endsWith(".test.mjs") },
  { dir: "packages/facet-market/src", test: (f) => f.endsWith(".test.mjs") },
  { dir: "packages/facet-runtime/src", test: (f) => f.endsWith(".test.mjs") },
  // abilities/ 于 2026-12-31 落地 chat/meeting 能力与范式能力套件；顶层两个
  // 文件与 components/tests/toolkit 三组子目录此前都不在任何 lane（coverage 闸
  // 在 CI 快照上点名 8 个孤儿）。unitFiles 只扫顶层，子目录逐个登记。
  { dir: "abilities", test: (f) => f.endsWith(".test.mjs") },
  { dir: "abilities/chat/components", test: (f) => f.endsWith(".test.mjs") },
  { dir: "abilities/chat/tests", test: (f) => f.endsWith(".test.mjs") },
  { dir: "abilities/chat/toolkit", test: (f) => f.endsWith(".test.mjs") },
  { dir: "abilities/meeting/components", test: (f) => f.endsWith(".test.mjs") },
  { dir: "abilities/meeting/tests", test: (f) => f.endsWith(".test.mjs") },
  { dir: "abilities/meeting/toolkit", test: (f) => f.endsWith(".test.mjs") },
];

/**
 * tide + facet 子集判据（CI area 档）——直接复用 lib/ci-path-tier.js 的
 * isAreaPath，**不保留第二份白名单**。
 *
 * 2026-12-20 事故：这里曾有一份与 lib/ci-path-tier.js 逐行复制的判定，注释
 * 写着「同源」但没有任何代码钉住。area 热补改了 lib 侧（server/tide-gate.js
 * 归 area）而这份副本没跟上时，CI 分档判 area、unit-shard --area 却按另一套
 * 口径筛文件，两类红（测试期望漂移 / 子集不一致）都只会在快照上暴露。
 * 现在两边是同一个函数：改一处不可能再漂移。
 */
export const isTideFacetAreaFile = isAreaPath;

export function unitFiles(repo = REPO) {
  const out = [];
  for (const { dir, test } of UNIT_DIRS) {
    const base = path.join(repo, dir);
    if (!existsSync(base)) continue; // e.g. a snapshot crop that dropped the dir
    for (const f of readdirSync(base)) if (test(f)) out.push(`${dir}/${f}`);
  }
  return out.sort();
}

/**
 * Some suites are WORKSPACE acceptance tests, not repo tests: they compare this
 * repo against a sibling that only exists in the authoring workspace (fd-wire's
 * `docs/` and `openspec/`, an out-of-repo `reports/`). In a single-repo CI
 * checkout they cannot resolve — and a red there says nothing about the code
 * they claim to check.
 *
 * They declare it in their first lines:
 *   // workspace-only: needs finddata/{docs,openspec,reports}
 *
 * When the workspace is absent those files are dropped from the shard list AND
 * named in the log, so "fewer tests ran" is never silent. When it IS present
 * they run exactly as before.
 */
const WORKSPACE_MARK = /^\s*\/\/\s*workspace-only:/m;

/**
 * A test that cannot run under `node --test` must SAY so, in its first lines:
 *   // lane-skip: <why> (e.g. needs a browser, needs a paid API key)
 * The skip is printed every run, so "fewer tests ran" is never silent — and a
 * file WITHOUT a marker that cannot run makes the lane red, which is the point:
 * silence is how `supply-instance-report.test.mjs` sat unexecuted for weeks.
 */
const LANE_SKIP_MARK = /^\s*\/\/\s*lane-skip:/m;

export function workspacePresent(repo = REPO) {
  return existsSync(path.join(repo, "..", "docs")) && existsSync(path.join(repo, "..", "openspec"));
}

export function declaresWorkspaceOnly(repo, file) {
  return WORKSPACE_MARK.test(readFileSync(path.join(repo, file), "utf8").slice(0, 4000));
}

export function declaresLaneSkip(repo, file) {
  return LANE_SKIP_MARK.test(readFileSync(path.join(repo, file), "utf8").slice(0, 4000));
}

/** unitFiles minus the ones that cannot run here, each kind of skip named. */
export function runnableFiles(repo = REPO) {
  const all = unitFiles(repo);
  const skipped = all.filter(
    (f) => (declaresLaneSkip(repo, f) || (!workspacePresent(repo) && declaresWorkspaceOnly(repo, f))),
  );
  return { files: all.filter((f) => !skipped.includes(f)), skipped };
}

/** Round-robin by sorted position, not contiguous blocks: slow files are
 * spread out (they cluster by topic, and topics cluster alphabetically), and
 * shard sizes stay within one file of each other.
 */
export function shardFiles(files, index, count) {
  if (!Number.isInteger(count) || count < 1) throw new Error(`shard count must be >= 1, got ${count}`);
  if (!Number.isInteger(index) || index < 1 || index > count) throw new Error(`shard index must be 1..${count}, got ${index}`);
  return files.filter((_, i) => i % count === index - 1);
}

function parseShard(spec) {
  const m = /^(\d+)\/(\d+)$/.exec(String(spec ?? ""));
  if (!m) throw new Error(`--shard wants <index>/<count> (e.g. 1/8), got ${JSON.stringify(spec)}`);
  return { index: Number(m[1]), count: Number(m[2]) };
}

/**
 * The split alone, with no artifacts: proves a shard assignment is an exact
 * partition of `files`. `checkArtifacts` proves something stronger (what each
 * runner actually OWNED), but it needs the manifests to survive the trip between
 * jobs — and they do not when the account's artifact storage is full (measured
 * 2026-11-14: ~575 MB against the free plan's 500 MB, so all eight shards were
 * green on tests and red on `upload-artifact`). This is the honest fallback: it
 * still says something true, and it needs no storage at all.
 *
 * Takes the assignment rather than computing it so a test can hand it a broken
 * one — a check whose red path is unreachable is a check nobody has verified.
 */
export function checkSplit(assigned, files) {
  const problems = [];
  const flat = assigned.flat();
  if (flat.length !== files.length) problems.push(`assigned ${flat.length} file(s), suite is ${files.length}`);
  const dupes = flat.filter((f, i) => flat.indexOf(f) !== i);
  if (dupes.length) problems.push(`assigned twice: ${[...new Set(dupes)].slice(0, 5).join(", ")}`);
  const unassigned = files.filter((f) => !flat.includes(f));
  if (unassigned.length) problems.push(`assigned to no shard: ${unassigned.slice(0, 5).join(", ")}`);
  const sizes = assigned.map((a) => a.length);
  const spread = sizes.length ? Math.max(...sizes) - Math.min(...sizes) : 0;
  if (spread > 1) problems.push(`shards differ by ${spread} file(s): ${sizes.join(",")}`);
  return problems;
}

/** Assert the published shard manifests together are exactly the suite. */
export function checkArtifacts(dir, files) {
  const manifests = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")));
  const problems = [];
  if (manifests.length === 0) problems.push(`no shard manifests in ${dir}`);

  const counts = new Set(manifests.map((m) => m.count));
  if (counts.size > 1) problems.push(`shards disagree on count: ${[...counts].join(", ")}`);
  const count = manifests[0]?.count ?? 0;

  const seenIndexes = manifests.map((m) => m.index).sort((a, b) => a - b);
  const expectedIndexes = Array.from({ length: count }, (_, i) => i + 1);
  if (JSON.stringify(seenIndexes) !== JSON.stringify(expectedIndexes)) {
    problems.push(`shard indexes are ${seenIndexes.join(",")} but ${count} shards were declared`);
  }

  const flat = manifests.flatMap((m) => m.files);
  const dupes = flat.filter((f, i) => flat.indexOf(f) !== i);
  if (dupes.length) problems.push(`files claimed by more than one shard: ${[...new Set(dupes)].slice(0, 5).join(", ")}`);

  const ran = new Set(flat);
  const missing = files.filter((f) => !ran.has(f));
  const extra = flat.filter((f) => !files.includes(f));
  if (missing.length) problems.push(`${missing.length} suite file(s) ran on NO shard: ${missing.slice(0, 5).join(", ")}`);
  if (extra.length) problems.push(`${extra.length} file(s) ran that are not in the suite: ${extra.slice(0, 5).join(", ")}`);

  return problems;
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const suite = unitFiles();
  const { files, skipped } = runnableFiles();
  // 2026-12-20 巡检 #24 例外热补：--area tide-facet —— 只跑 tide + facet 子集
  // （CI area 档用：ci-path-tier.js area → ci-tiered-plan run_unit ["tide-facet"]
  // → workflow 给 unit-shard 传这个开关；判据就是 lib/ci-path-tier.js 的
  // isAreaPath（isTideFacetAreaFile 是它的别名，不是副本）。不给 --area 时
  // 字节等价于原行为。
  const areaArg = arg("--area");
  let scoped = files;
  if (areaArg !== undefined) {
    if (areaArg !== "tide-facet") {
      console.error(`[unit-shard] unknown --area ${JSON.stringify(areaArg)}（只支持 tide-facet）`);
      process.exit(2);
    }
    scoped = files.filter((f) => isTideFacetAreaFile(f));
  }
  if (skipped.length) {
    console.error(
      `[unit-shard] 跳过 ${skipped.length} 个文件（workspace-only：仓外兄弟不在场；lane-skip：文件自己声明不能在本车道跑）——跳过必须逐个点名，不许静默：\n` +
        skipped.map((f) => `  · ${f}`).join("\n"),
    );
  }

  if (argv.includes("--check-artifacts")) {
    const problems = checkArtifacts(arg("--check-artifacts"), scoped);
    if (problems.length) {
      console.error(`[unit-shard] 分片并集不等于全集（${scoped.length} 个文件）：`);
      for (const p of problems) console.error(`  · ${p}`);
      process.exit(1);
    }
    console.log(
      `[unit-shard] ✓ 所有分片并集 == 本次可跑全集（${scoped.length} 个文件，无重复、无遗漏；套件共 ${suite.length} 个，跳过的 ${skipped.length} 个已在上面点名）`,
    );
    return 0;
  }

  if (argv.includes("--list")) {
    console.log(suite.join("\n"));
    return 0;
  }
  if (argv.includes("--list-runnable")) {
    console.log(scoped.join("\n"));
    return 0;
  }

  // The split alone, with no artifacts — see checkSplit() for why this exists.
  if (argv.includes("--check-split")) {
    const { count } = parseShard(`1/${arg("--check-split")}`);
    const assigned = Array.from({ length: count }, (_, i) => shardFiles(scoped, i + 1, count));
    const problems = checkSplit(assigned, scoped);
    if (problems.length) {
      console.error(`[unit-shard] 分片划分不是严格划分（${count} 片 / ${scoped.length} 个文件）：`);
      for (const p of problems) console.error(`  · ${p}`);
      return 1;
    }
    const sizes = assigned.map((a) => a.length);
    const spread = sizes.length ? Math.max(...sizes) - Math.min(...sizes) : 0;
    console.log(
      `[unit-shard] ✓ ${count} 片是 ${scoped.length} 个可跑文件的严格划分（无重复、无遗漏，最大差 ${spread} 个文件）`,
    );
    return 0;
  }

  const { index, count } = parseShard(arg("--shard"));
  const mine = shardFiles(scoped, index, count);

  const manifest = arg("--manifest");
  if (manifest) {
    mkdirSync(path.dirname(manifest), { recursive: true });
    writeFileSync(manifest, `${JSON.stringify({ shard: index, index, count, total: scoped.length, files: mine }, null, 2)}\n`);
  }

  if (argv.includes("--run")) {
    // Everything after a bare `--` is forwarded, so the caller can add
    // reporters or flags without this script growing a parser.
    const sep = argv.indexOf("--");
    const passthrough = sep === -1 ? [] : argv.slice(sep + 1);
    console.error(
      `[unit-shard] 分片 ${index}/${count}：${mine.length}/${scoped.length} 个文件` +
        (mine.length === 0 ? "（该分片是空的——分片数超过了文件数？）" : ""),
    );

    // ── 逐文件跑，每个文件有独立的墙钟上限 ────────────────────────────────
    // 为什么不是一次 `node --test <全部文件>`：2026-11-27 实测 shard 2 连续三次
    // 烧掉整条 45 分钟 job——父进程在等一个永不退出的子进程，日志停在某个文件的
    // 中途，**没有任何一行说清是哪个文件**。一个挂住的文件不该让整片变成黑盒，
    // 也不该花掉整条 job 的预算。
    //
    // 逐文件 spawn 保持「每个文件单独跑、按顺序」这一不变量（比原来更严），
    // 代价是每文件多一次 node 启动（~50ms × 124 ≈ 6s）。
    const fileLimit = Number(process.env.UNIT_SHARD_FILE_TIMEOUT_MS || 180000);
    const budget = Number(process.env.UNIT_SHARD_BUDGET_MS || 1200000);
    const started = Date.now();
    const failed = [];
    const timedOut = [];
    const overBudget = [];
    // A file whose cases all reported pass but whose process never exited, even
    // under --test-force-exit. The assertions are green; something in the file
    // leaks a handle that only the CI stdin/socket environment keeps alive.
    // Dropping it into timedOut reddens the shard for a framework detail, so it
    // gets its own class and stays visible in the summary.
    const leaked = [];
    for (const file of mine) {
      if (Date.now() - started > budget) {
        overBudget.push(file);
        continue;
      }
      console.error(`[unit-shard] ▶ ${file}`);
      // NODE_TEST_CONTEXT 会让被 spawn 的 node 以为自己是某个测试的子进程；
      // 从 `node --test` 里调用本脚本（自测）时它会污染退出码。
      const childEnv = { ...process.env };
      delete childEnv.NODE_TEST_CONTEXT;
      // Two-pass, because --test-force-exit is not free.
      //
      // It exists for the real leak: a file that finishes every case but keeps a
      // listener/timer open never exits, and the whole shard then runs to the
      // job timeout (measured 2026-11-25). But it also breaks files that are
      // fine: it ends the process the first moment the loop looks idle, and
      // node then reports the cases still queued behind the current turn as
      // `Promise resolution is still pending but the event loop has already
      // resolved` — 2026-11-27, test-fleet-memory lost its last two cases that
      // way while passing 7/7 without the flag.
      //
      // So: run plainly first. Only a file that fails to EXIT gets the flag,
      // and that retry is reported, because a green-with-force-exit is weaker
      // evidence than a green without it.
      // stdout is captured rather than inherited so a file that gets SIGKILLed
      // at the budget still leaves evidence: without it a timeout is a bare
      // "somewhere in this file" (test-broadcast-routes hung twice that way and
      // nobody could tell which case). Output is re-emitted below, so the log
      // reads the same; only its timing moves to per-file.
      const runOnce = (extraFlags) => {
        // Per-file test-timeout: the framework default (60s) is the per-CASE
        // ceiling, and a file whose single case legitimately needs longer on a
        // starved runner (awaiting a real async chain — measured 2026-12-11:
        // paper-trading 401 case starved to 60s+ on 3 snapshots) must be able
        // to say so. The file declares `// test-timeout: <ms>` on any of its
        // first lines; the file budget (180s) still bounds the whole run.
        let caseTimeout = 60000;
        try {
          const head = readFileSync(path.join(REPO, file), "utf8").slice(0, 2000);
          const m = /^\/\/ test-timeout: (\d+)/m.exec(head);
          if (m) caseTimeout = Number(m[1]);
        } catch { /* unreadable header: keep default */ }
        const r = spawnSync(
          process.execPath,
          ["--test", "--test-concurrency=1", `--test-timeout=${caseTimeout}`, ...extraFlags, ...passthrough, file],
          { cwd: REPO, env: childEnv, stdio: ["ignore", "pipe", "inherit"], timeout: fileLimit, killSignal: "SIGKILL" },
        );
        if (r.stdout && r.stdout.length) process.stdout.write(r.stdout);
        r.captured = r.stdout ? r.stdout.toString("utf8") : "";
        return r;
      };
      let res = runOnce([]);
      const neverExited = res.error?.code === "ETIMEDOUT" || (res.signal && res.status === null);
      if (neverExited) {
        console.error(`[unit-shard] ↻ ${file} 未自行退出（用例可能全绿但进程挂着）——加 --test-force-exit 重跑`);
        res = runOnce(["--test-force-exit"]);
      }
      const hitTimeout = res.error?.code === "ETIMEDOUT" || (res.signal && res.status === null);
      if (hitTimeout) {
        const out = res.captured ?? "";
        // A hung run never reaches the summary block, so "green" here means:
        // it emitted at least one passing case and no failing one.
        const greenAll = /^\s*✔/m.test(out) && !/^\s*✖/m.test(out);
        if (greenAll) {
          leaked.push(file);
          console.error(`[unit-shard] ⚠ ${file}：所有用例通过但进程不退出（--test-force-exit 也挂）——记为泄漏，不计失败`);
          for (const l of out.split("\n").filter((l) => l.trim()).slice(-6)) console.error(`[unit-shard]   | ${l.slice(0, 200)}`);
          continue;
        }
        timedOut.push(file);
        console.error(`[unit-shard] ✖ 超时（>${Math.round(fileLimit / 1000)}s，已杀掉）：${file}`);
        const lines = (res.captured ?? "").split("\n").filter((l) => l.trim());
        const lastCase = [...lines].reverse().find((l) => /^[\s]*[✔✖ℹ]/.test(l));
        console.error(`[unit-shard]   最后一条用例输出：${lastCase ? lastCase.trim().slice(0, 160) : "(没有输出——卡在模块顶层或首个用例之前)"}`);
        for (const l of lines.slice(-12)) console.error(`[unit-shard]   | ${l.slice(0, 200)}`);
      } else if (res.status !== 0) {
        failed.push(file);
        // Print WHY. A bare file name in the summary made every shard red
        // undiagnosable from the CI log alone (measured 2026-12-14: shard 4
        // failed tide-harness-accounting in 1.4s, green locally, and the log
        // carried no output at all). Last 20 non-empty lines, like timedOut.
        const lines = (res.captured ?? "").split("\n").filter((l) => l.trim());
        for (const l of lines.slice(-20)) console.error(`[unit-shard]   | ${l.slice(0, 220)}`);
      }
    }
    if (timedOut.length || failed.length || overBudget.length) {
      console.error(
        `[unit-shard] 分片 ${index}/${count} 未全绿：失败 ${failed.length}，超时 ${timedOut.length}，预算跳过 ${overBudget.length}` +
          (overBudget.length ? `（整片预算 ${Math.round(budget / 1000)}s 用尽）` : ""),
      );
      for (const f of [...timedOut.map((f) => `TIMEOUT ${f}`), ...failed.map((f) => `FAIL ${f}`), ...overBudget.map((f) => `OVER-BUDGET ${f}`)]) {
        console.error(`  · ${f}`);
      }
      return 1;
    }
    if (leaked.length) {
      console.error(`[unit-shard] ⚠ 分片 ${index}/${count} 全绿，但有 ${leaked.length} 个文件进程未退出（用例全通过）：`);
      for (const f of leaked) console.error(`  · LEAK ${f}`);
    }
    console.error(`[unit-shard] ✓ 分片 ${index}/${count} 全绿（${mine.length} 个文件）`);
    return 0;
  }

  console.log(mine.join("\n"));
  return 0;
}

if (isEntrypoint(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(`[unit-shard] ${e.message}`);
    process.exit(2);
  }
}
