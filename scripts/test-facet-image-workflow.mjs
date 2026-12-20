#!/usr/bin/env node
// Verify workflow path isolation for facet vs paas image pipelines (tide-facet-paas-separation 1.3).
// This test asserts YAML-level path filters — it does NOT run GitHub Actions, it only parses
// the workflow files and checks the path predicates match the spec.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(fileURLToPath(import.meta.url), "../..");

function loadYaml(path) {
  const content = readFileSync(path, "utf8");
  // Simple YAML parser for the subset we need (on: push: paths/path-ignore)
  // We only need to extract the paths arrays under on.push
  const lines = content.split("\n");
  let inOn = false;
  let inPush = false;
  let inPaths = false;
  let inPathsIgnore = false;
  let paths = [];
  let pathsIgnore = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const indent = line.match(/^(\s*)/)[1].length;

    if (line.trim().startsWith("on:")) {
      inOn = true;
      inPush = false;
      continue;
    }
    if (inOn && line.trim().startsWith("push:")) {
      inPush = true;
      continue;
    }
    if (inPush && line.trim().startsWith("paths:")) {
      inPaths = true;
      inPathsIgnore = false;
      continue;
    }
    if (inPush && line.trim().startsWith("paths-ignore:")) {
      inPathsIgnore = true;
      inPaths = false;
      continue;
    }
    if (inPush && indent === 4 && !line.trim().startsWith("#")) {
      // Back to a new key at push level
      inPaths = false;
      inPathsIgnore = false;
    }

    if (inPaths && line.trim().startsWith("- ")) {
      paths.push(line.trim().slice(2).replace(/^["']|["']$/g, ""));
    }
    if (inPathsIgnore && line.trim().startsWith("- ")) {
      pathsIgnore.push(line.trim().slice(2).replace(/^["']|["']$/g, ""));
    }
  }
  return { paths, pathsIgnore };
}

const FACET_IMAGE = resolve(REPO, ".github/workflows/facet-image.yml");
const IMAGE_PUBLISH = resolve(REPO, ".github/workflows/image-publish.yml");

const facet = loadYaml(FACET_IMAGE);
const paas = loadYaml(IMAGE_PUBLISH);

// The isolation predicate, extracted so the negative control below can feed it
// mutated samples and prove the assertions actually fire on regressed data.
function assertIsolation(facetPaths, paasIgnore) {
  assert.ok(facetPaths.includes("facet/**"), "facet-image.yml must have paths: ['facet/**', ...]");
  assert.ok(facetPaths.includes(".github/workflows/facet-image.yml"), "facet-image.yml must also watch its own workflow file");
  // 2026-12-21 superseded（facet 独立瘦身镜像 4594274226）：Dockerfile.facet 复制并
  // import server/（facet/cli/facet.js 多处 ../../server/ 依赖）——facet 镜像内嵌
  // server 代码，改 server/ 不重铸 = 市场面停在旧 server 码。监听是 REQUIRED。
  assert.ok(facetPaths.includes("server/**"), "facet-image.yml MUST watch server/** — facet 镜像内嵌并 import server/ 代码");

  assert.ok(paasIgnore.includes("facet/**"), "image-publish.yml must have paths-ignore: ['facet/**', ...]");
  assert.ok(paasIgnore.includes(".github/workflows/facet-image.yml"), "image-publish.yml must also ignore the facet workflow file");
  // 对照（spec「路径隔离（负例先行）」AND 半）：改 server/ 仍须照常触发 paas image。
  assert.ok(!paasIgnore.includes("server/**"), "image-publish.yml must NOT ignore server/** — 改 server/ 仍须触发 paas 镜像（对照）");
}

// 两条车道必须推不同镜像名：若 IMAGE_NAME 撞车（都用 platform），facet 构建会覆盖
// paas 的 :main tag——路径隔离再对也冻结 paas 发版（spec「facet 的发布失败不冻结 paas」）。
function assertDistinctImageNames(facetName, paasName) {
  assert.ok(facetName && paasName, "both workflows must declare env IMAGE_NAME");
  assert.notEqual(facetName, paasName, "facet lane must NOT publish to the paas image name — 同 tag 通道 = facet 构建仍能冻结 paas 发版");
}

// shortcut: 只取第一个 IMAGE_NAME 声明（env 块内唯一）；若一文件多处声明需升级为结构化解析。
function loadImageName(path) {
  const m = readFileSync(path, "utf8").match(/^\s+IMAGE_NAME:\s*(\S+)/m);
  return m ? m[1] : "";
}

// facet 车道必须是正向 paths（白名单触发），不是 paths-ignore（黑名单）。
// 有人把 facet-image.yml 改成 paths-ignore 会把隔离反转成「除了 facet/** 全触发」，
// 路径断言全绿也拦不住这种翻转——这条 pin 是防反转的。
function assertFacetLaneIsPositiveFilter(facetPaths, facetPathsIgnore) {
  assert.ok(facetPaths.length > 0, "facet-image.yml must filter with paths (positive), not paths-ignore");
  assert.equal(facetPathsIgnore.length, 0, "facet-image.yml must NOT use paths-ignore — 负向过滤会把隔离反转成全触发");
}

// 两条车道都必须只跑 main 分支：丢了 branches 过滤，任何分支推送都会铸对应镜像。
// （image-publish 丢了 = 冻结 paas 发版；facet-image 丢了 = facet:main 被 feature 分支推送覆盖。）
function assertTriggersOnlyMain(label, branches) {
  assert.ok(branches.length > 0, `${label} must declare on.push.branches`);
  assert.deepEqual(branches, ["main"], `${label} must trigger on main ONLY — 任何额外分支会让 feature 分支推送铸镜像并覆盖 :main tag`);
}

// shortcut: 同 loadImageName，只匹配 push 块下的 branches 行；若 branches 移到 workflow_dispatch 下需升级。
function loadBranches(path) {
  const lines = readFileSync(path, "utf8").split("\n");
  let inPush = false;
  const branches = [];
  for (const line of lines) {
    if (line.trim().startsWith("on:")) { inPush = false; continue; }
    if (line.trim().startsWith("push:")) { inPush = true; continue; }
    if (inPush && line.trim().startsWith("branches:")) {
      for (const b of line.slice(line.indexOf("[") + 1, line.indexOf("]")).split(",")) {
        const clean = b.trim().replace(/^["']|["']$/g, "");
        if (clean) branches.push(clean);
      }
    }
  }
  return branches;
}

const facetImageName = loadImageName(FACET_IMAGE);
const paasImageName = loadImageName(IMAGE_PUBLISH);
const facetBranches = loadBranches(FACET_IMAGE);
const paasBranches = loadBranches(IMAGE_PUBLISH);

console.log("Facet paths:", facet.paths, "| IMAGE_NAME:", facetImageName);
console.log("Paas paths-ignore:", paas.pathsIgnore, "| IMAGE_NAME:", paasImageName);
console.log("Facet branches:", facetBranches, "| Paas branches:", paasBranches);

// Test 1: both workflows parse and the isolation predicate holds on the real files.
assert.ok(facet.paths.length > 0, "facet-image.yml must be parsed successfully");
assert.ok(paas.pathsIgnore.length > 0, "image-publish.yml must be parsed successfully");
assertIsolation(facet.paths, paas.pathsIgnore);
assertDistinctImageNames(facetImageName, paasImageName);

// Test 1b: facet lane uses positive paths filter, NOT paths-ignore (prevents silent inversion)
assertFacetLaneIsPositiveFilter(facet.paths, facet.pathsIgnore);

// Test 1c: 两条车道都声明 branches: [main] — 防止 feature 分支推送铸/覆盖镜像。
assertTriggersOnlyMain("facet-image.yml", facetBranches);
assertTriggersOnlyMain("image-publish.yml", paasBranches);

// Test 2: negative control — the predicate must fire on mutated (regressed) samples,
// so a real regression in either workflow cannot slip through as a false green.
assert.throws(() => assertIsolation([], []), "facet paths 丢掉 facet/** 必须判红");
assert.throws(() => assertIsolation(["facet/**"], ["facet/**", ".github/workflows/facet-image.yml"]), "facet paths 丢掉自监视键必须判红");
assert.throws(() => assertIsolation(["facet/**", ".github/workflows/facet-image.yml"], ["facet/**", ".github/workflows/facet-image.yml"]), "facet 车道丢掉 server/** 必须判红（镜像内嵌 server 代码）");
assert.throws(() => assertIsolation(["facet/**", ".github/workflows/facet-image.yml"], ["server/**", ".github/workflows/facet-image.yml"]), "paas paths-ignore 丢掉 facet/** 必须判红");
assert.throws(() => assertIsolation(["facet/**", ".github/workflows/facet-image.yml"], ["facet/**"]), "paas paths-ignore 丢掉自监视键必须判红");
assert.throws(() => assertIsolation(["facet/**", ".github/workflows/facet-image.yml"], ["**"]), "paas paths-ignore 放宽成 ** 必须判红（对照半失效）");
assert.throws(() => assertDistinctImageNames("platform", "platform"), "两条车道 IMAGE_NAME 撞车必须判红（facet 撞回 paas name = tag 通道仍被冻结）");

// Test 2b: negative controls for positive-filter assertion
assert.throws(() => assertFacetLaneIsPositiveFilter([], ["facet/**"]), "facet 车道退化为 paths-ignore 必须判红");
assert.throws(() => assertFacetLaneIsPositiveFilter(["facet/**"], ["facet/**"]), "facet 车道两边都有时（paths + paths-ignore）必须判红");

// Test 2c: negative controls for branches assertions
assert.throws(() => assertTriggersOnlyMain("image-publish.yml", []), "image-publish.yml 丢掉 branches 必须判红");
assert.throws(() => assertTriggersOnlyMain("image-publish.yml", ["feature/**"]), "image-publish.yml branches 不是 main 必须判红");
assert.throws(() => assertTriggersOnlyMain("image-publish.yml", ["main", "develop"]), "image-publish.yml branches 多于 main 必须判红");
assert.throws(() => assertTriggersOnlyMain("facet-image.yml", []), "facet-image.yml 丢掉 branches 必须判红");
assert.throws(() => assertTriggersOnlyMain("facet-image.yml", ["main", "develop"]), "facet-image.yml branches 多于 main 必须判红");

// Test 3: 事件级触发矩阵 —— 把 spec Scenario「路径隔离（负例先行）」的 WHEN/THEN
// （「只改 facet/web 并推送 → paas 不触发、facet 触发」「改 server/ 仍触发 paas」）
// 落成可执行断言。前面的断言只对拍配置字符串；配置全对也可能被 GitHub 语义误读，
// 这一矩阵按 GitHub 的 paths / paths-ignore 语义直接算「这次推送会不会触发」。
// shortcut: 只实现本仓可能用到的三种 pattern 形状（`**`、`dir/**` 与精确路径）；出现其他形状需升级。
function pathMatches(file, pattern) {
  if (pattern === "**") return true; // GitHub: `**` 匹配任意路径（误加的笼统 ignore 会冻结整条车道）
  if (pattern.endsWith("/**")) {
    const dir = pattern.slice(0, -3);
    return file === dir || file.startsWith(dir + "/");
  }
  return file === pattern;
}

// GitHub semantics: with paths, runs iff ANY changed file matches; with
// paths-ignore, runs iff ANY changed file is NOT ignored.
function workflowTriggers(cfg, changedFiles) {
  if (cfg.paths.length > 0) return changedFiles.some((f) => cfg.paths.some((p) => pathMatches(f, p)));
  if (cfg.pathsIgnore.length > 0) return changedFiles.some((f) => !cfg.pathsIgnore.some((p) => pathMatches(f, p)));
  return true;
}

function assertTriggerMatrix(facetCfg, paasCfg) {
  const cases = [
    { changed: ["facet/web/src/app.ts"], facet: true, paas: false, why: "只改 facet/web：facet 触发、paas 不触发（spec 负例先行）" },
    { changed: ["server/task-flow.js"], facet: true, paas: true, why: "只改 server/：两条车道都触发（facet 镜像内嵌 server 代码，2026-12-21 瘦身镜像）" },
    { changed: ["facet/web/src/app.ts", "server/task-flow.js"], facet: true, paas: true, why: "混改两面：两条车道都触发" },
    { changed: [".github/workflows/facet-image.yml"], facet: true, paas: false, why: "只改 facet 车道自身 workflow：facet 触发、paas 不触发" },
  ];
  for (const c of cases) {
    assert.equal(workflowTriggers(facetCfg, c.changed), c.facet, `facet lane: ${c.why}`);
    assert.equal(workflowTriggers(paasCfg, c.changed), c.paas, `paas lane: ${c.why}`);
  }
}

assertTriggerMatrix(facet, paas);

// 负例：矩阵必须对真回归判红，否则上面四条只是一组恒真断言。
assert.throws(
  () => assertTriggerMatrix(facet, { paths: [], pathsIgnore: [] }),
  "paas 去掉 paths-ignore 后 facet/web 变更会触发 paas 镜像，矩阵必须判红"
);
assert.throws(
  () => assertTriggerMatrix({ paths: ["facet/**"], pathsIgnore: [] }, paas),
  "facet 车道丢掉 server/** 后改 server/ 不再重铸 facet 镜像，矩阵必须判红"
);
assert.throws(
  () => assertTriggerMatrix(facet, { paths: [], pathsIgnore: ["facet/**", ".github/workflows/facet-image.yml", "server/**"] }),
  "paas 把 server/** 也 ignore 后改 server/ 不再触发 paas，矩阵必须判红（对照半失效）"
);
assert.throws(
  () => assertTriggerMatrix({ paths: [], pathsIgnore: ["facet/**"] }, paas),
  "facet 车道退化为 paths-ignore 后 facet/web 变更不再触发，矩阵必须判红"
);

console.log("Trigger matrix (spec Scenario 路径隔离负例先行) passed.");
console.log("All workflow path filter assertions passed.");