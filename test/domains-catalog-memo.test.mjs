// 目录读取记忆：每请求重读 630KB + 重解析是首页/看板卡死的根因之一，这里锁住
// 三件事——同一份没改的文件只解析一次、改了立刻生效、随附的 ability-catalog.json
// 单独改动也要失效。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ABILITY_CATALOG_ENV,
  DOMAINS_CATALOG_ENV,
  readDomainsCatalogText,
  resetDomainsCatalogMemo,
} from "../lib/domains-catalog.js";

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "domains-catalog-memo-"));
}

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

test("memo: unchanged catalog file is parsed once and reused", () => {
  const dir = tmpdir();
  const file = path.join(dir, "domains.json");
  write(file, { domains: [{ id: "alpha", tagline: "v1" }] });
  const env = { [DOMAINS_CATALOG_ENV]: file };
  resetDomainsCatalogMemo();

  const first = readDomainsCatalogText({ env, fallbackFile: path.join(dir, "missing.json") });
  const second = readDomainsCatalogText({ env, fallbackFile: path.join(dir, "missing.json") });
  assert.equal(second, first, "同一份未改文件应复用同一次解析结果");
  assert.equal(second.data.domains[0].tagline, "v1");
});

test("memo: an in-place edit invalidates the cached read", () => {
  const dir = tmpdir();
  const file = path.join(dir, "domains.json");
  write(file, { domains: [{ id: "alpha", tagline: "v1" }] });
  const env = { [DOMAINS_CATALOG_ENV]: file };
  resetDomainsCatalogMemo();

  readDomainsCatalogText({ env, fallbackFile: null });
  write(file, { domains: [{ id: "alpha", tagline: "v2-hot" }] });
  const after = readDomainsCatalogText({ env, fallbackFile: null });
  assert.equal(after.data.domains[0].tagline, "v2-hot");
});

test("memo: editing the companion ability catalog alone invalidates the merged read", () => {
  const dir = tmpdir();
  const file = path.join(dir, "domains.json");
  const ability = path.join(dir, "ability-catalog.json");
  write(file, { domains: [{ id: "alpha", tagline: "mounted" }] });
  write(ability, {
    schema: "ability-catalog/v1",
    abilityCatalog: [{ id: "a1", label: "A1", skills: [] }],
    domainBindings: [{ domainId: "alpha", abilityId: "a1", relation: "owns" }],
  });
  const env = { [DOMAINS_CATALOG_ENV]: file, [ABILITY_CATALOG_ENV]: ability };
  resetDomainsCatalogMemo();

  const first = readDomainsCatalogText({ env, fallbackFile: null });
  assert.equal(first.data.abilityCatalog[0].id, "a1");

  write(ability, {
    schema: "ability-catalog/v1",
    abilityCatalog: [
      { id: "a1", label: "A1", skills: [] },
      { id: "a2", label: "A2", skills: [] },
    ],
    domainBindings: [
      { domainId: "alpha", abilityId: "a1", relation: "owns" },
      { domainId: "alpha", abilityId: "a2", relation: "owns" },
    ],
  });
  const second = readDomainsCatalogText({ env, fallbackFile: null });
  assert.equal(second.companionFile, ability);
  assert.equal(second.data.abilityCatalog.length, 2, "companion 改动后不能吃旧缓存");
});

test("memo: a broken runtime file still falls back to the bundled catalog", () => {
  const dir = tmpdir();
  const runtime = path.join(dir, "runtime", "domains.json");
  const fallbackFile = path.join(dir, "dist", "domains.json");
  write(runtime, { domains: [{ id: "alpha", tagline: "mounted" }] });
  write(fallbackFile, { domains: [{ id: "alpha", tagline: "bundled" }] });
  const env = { [DOMAINS_CATALOG_ENV]: runtime };
  resetDomainsCatalogMemo();

  assert.equal(readDomainsCatalogText({ env, fallbackFile }).data.domains[0].tagline, "mounted");
  fs.writeFileSync(runtime, "{not json");
  const fallback = readDomainsCatalogText({ env, fallbackFile });
  assert.equal(fallback.file, fallbackFile);
  assert.equal(fallback.data.domains[0].tagline, "bundled");
});
