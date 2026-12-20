// ── 市场面判据读实现真身（fix-ci-ci-20261215-4 1.1 回归钉）────────────────────
//
// CI run 49508400227 的根因家族：判据测试用 readFileSync 读旧路径的**源文本**
// 来钉不变量，而实现已搬进 packages/facet-market/（旧路径只剩 re-export shim，
// facet-market-boundary 1.1）——钉全缺，判据在 CI 上恒红。同一次 run 里两个
// shim 各咬一口：shard 5 的 gateway/market.js（f2b120f05 改读真身）、shard 4 的
// gateway/packs.js（test-pack-badge 读 shim，9db816e13 改读真身）。本钉自动
// 认所有 `// Re-export shim` 头文件的 gateway/*.js，守住车道面不再长出读 shim
// 源文本的判据。
//
// 范围只扫 scripts/ 与 test/ 的顶层 .mjs（本卡白名单面）。fd-payments/test/
// 同族但不在本卡白名单内，由其自有修复面负责，此处不扫（扫了会把 HEAD 上
// 仍在修的文件判红，反而放大 CI 面）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const LANE_DIRS = ["scripts", "test"];

// 过渡 shim 由文件自身的头注释认领，新 shim 落地即自动纳管，不用改本钉。
function reexportShims() {
  return readdirSync(join(ROOT, "gateway"))
    .filter((n) => n.endsWith(".js"))
    .filter((n) => readFileSync(join(ROOT, "gateway", n), "utf8").startsWith("// Re-export shim"));
}

function shimSourceTextReaders(shims) {
  const offenders = [];
  for (const dir of LANE_DIRS) {
    for (const name of readdirSync(join(ROOT, dir))) {
      if (!name.endsWith(".mjs") || name === "test-market-judge-real-source.mjs") continue;
      const lines = readFileSync(join(ROOT, dir, name), "utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (!shims.some((s) => lines[i].includes(`gateway/${s}`))) continue;
        // 读 shim 源文本的形态：readFileSync 紧邻该路径（同行或下一行）。
        const window = `${lines[i]}\n${lines[i + 1] ?? ""}`;
        if (/readFileSync|readFileSyncSync|\.promises\.readFile/.test(window)) {
          offenders.push(`${dir}/${name}:${i + 1}`);
        }
      }
    }
  }
  return offenders;
}

test("no unit-lane judge test reads a gateway re-export shim's source text", () => {
  const offenders = shimSourceTextReaders(reexportShims());
  assert.deepEqual(
    offenders,
    [],
    "判据必须读实现真身 packages/facet-market/src/*.js，" +
      "不得 readFileSync gateway/ 下沉成 shim 的旧路径源文本（CI run 49508400227 根因）；" +
      `越界判据：${offenders.join(", ")}`,
  );
});

test("shim 仍在过渡期——本钉的守卫对象存在", () => {
  // shim 删除（硬切换到包路径）的那次提交可以一并撤掉本钉。
  const shims = reexportShims();
  assert.deepEqual(shims.sort(), ["market.js", "packs.js"], "gateway/ 过渡 shim 应仍是这两件");
  const market = readFileSync(join(ROOT, "gateway/market.js"), "utf8");
  assert.match(market, /export \* from "\.\.\/packages\/facet-market\/src\/market\.js"/);
  const packs = readFileSync(join(ROOT, "gateway/packs.js"), "utf8");
  assert.match(packs, /export \* from "\.\.\/packages\/facet-market\/src\/packs\.js"/);
});
