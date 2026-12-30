// ── tide-meta-records.test.mjs ─────────────────────────────────────────────
//
// 元层记录（docs/meta/records/*.json）必须可机检：
//   · lintChain(doc).ok === true（A1–A12 全过、五段齐全）；
//   · change.id 形如 change:meta-<slug>；change.specs 的每个 spec:<cap>
//     都有 docs/meta/specs/<cap>.md；
//   · 每条 .json 有同名 .md 人读复盘；context.tideChanges 引用的 Tide change
//     目录必须真实存在于 openspec/changes/<id>/，或已归档在
//     openspec/changes/archive/<date>-<id>/（归档不是删除——改完了才进 archive）。
//   node --test test/tide-meta-records.test.mjs
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { lintChain } from "../lib/commitment-chain.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const META = path.join(REPO, "docs", "meta");
const RECORDS = path.join(META, "records");

test("docs/meta/records：每条元层记录 lint ok、spec 文档在、同名复盘在、引用的 Tide change 在", (t) => {
  // workspace-only: context.tideChanges 校验要 openspec/changes/<id>/ 在场——
  // make-public-snapshot 整树剪掉 openspec/changes/，公开快照仓结构性不可满足。
  if (!existsSync(path.join(REPO, "openspec", "changes"))) {
    return t.skip("no openspec/changes/ (public snapshot) — workspace-only acceptance");
  }
  assert.ok(existsSync(RECORDS), "缺少 docs/meta/records/");
  const files = readdirSync(RECORDS)
    .filter((f) => f.endsWith(".json"))
    .sort();
  assert.ok(files.length > 0, "至少要有 1 条元层记录");
  for (const f of files) {
    const doc = JSON.parse(readFileSync(path.join(RECORDS, f), "utf8"));
    const res = lintChain(doc);
    assert.equal(
      res.ok,
      true,
      `${f} 必须 lint ok：violations=${JSON.stringify(res.violations)} missing=${JSON.stringify(res.missing)}`,
    );
    assert.match(doc.change.id, /^change:meta-[a-z0-9][a-z0-9-]*$/, `${f}: change.id 必须是 change:meta-<slug>`);
    for (const s of doc.change.specs) {
      const cap = String(s).replace(/^spec:/, "");
      assert.ok(existsSync(path.join(META, "specs", `${cap}.md`)), `${f}: ${s} 缺 docs/meta/specs/${cap}.md`);
    }
    assert.ok(existsSync(path.join(RECORDS, f.replace(/\.json$/, ".md"))), `${f}: 缺同名 .md 人读复盘`);
    const archived = readdirSync(path.join(REPO, "openspec", "changes", "archive")).filter((d) => d !== "archive");
    for (const id of doc?.context?.tideChanges ?? []) {
      const live = existsSync(path.join(REPO, "openspec", "changes", id));
      // archive dirs are named <YYYY-MM-DD>-<id> (openspec archive convention)
      const inArchive = archived.some((d) => d === id || d.endsWith(`-${id}`));
      assert.ok(live || inArchive, `${f}: context.tideChanges 引用了不存在的 change：${id}（不在 openspec/changes/ 也不在 archive/）`);
    }
  }
});