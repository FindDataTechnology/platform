import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateAbilityManifest } from "../packages/facet-kernel/src/ability.js";
import { validateAbilityComposition } from "../lib/ability-composition.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(here, "browser-control", "ability.json"), "utf8"));
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("us-ability-browser-control A1: 清单过内核与组合校验，声明面恰为 contract 三 op", () => {
  assert.equal(manifest.schema, "ability/1");
  assert.equal(manifest.id, "browser-control");
  assert.equal(manifest.version, "1.0.0");
  const kernel = validateAbilityManifest(manifest);
  assert.equal(kernel.ok, true, JSON.stringify(kernel.errors));
  const composition = validateAbilityComposition(manifest, { root });
  assert.equal(composition.ok, true, JSON.stringify(composition.errors));
  assert.deepEqual(composition.declared_surfaces, ["contract"]);
  assert.deepEqual(
    manifest.contract.ops.map((o) => o.name).sort(),
    ["context", "judge", "lease"],
  );
  for (const src of manifest.sources) {
    assert.ok(fs.existsSync(path.join(root, src)), `missing source ${src}`);
  }
});

test("us-ability-browser-control A2: providers 与 facet/browser-domain/providers 实际文件及 facet/index.js 接线一一对应", () => {
  const dir = path.join(root, "facet/browser-domain/providers");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort();
  const declaredFiles = manifest.providers.map((p) => path.basename(p.file)).sort();
  assert.deepEqual(declaredFiles, files, "providers 列举与 providers 目录实际文件不一致（多一个或少一个都判红）");
  const indexSrc = read("facet/index.js");
  for (const p of manifest.providers) {
    assert.ok(fs.existsSync(path.join(root, p.file)), `missing provider file ${p.file}`);
    const wired = indexSrc.includes(`browserProviders.${p.name} =`) || indexSrc.includes(`browserProviders["${p.name}"] =`);
    assert.ok(wired, `facet/index.js 未接线 provider ${p.name}`);
  }
  // provider 名字是能力契约的一部分：改名单/换引擎必须动这份清单（与 broker.test.mjs 的注册键一致）
  assert.deepEqual(manifest.providers.map((p) => p.name).sort(), ["cdp-cloud", "playwright", "steel"]);
});

test("us-ability-browser-control A3: 声明的 op 路由与 broker.js 注册的 /api/browser 路由对得上", () => {
  const src = read("facet/browser-domain/broker.js");
  const found = new Set();
  for (const m of src.matchAll(/router\.(?:post|get)\("([^"]+)"/g)) {
    found.add(`/api/browser${m[1]}`.replace(/\/\*$/, ""));
  }
  const declared = new Set();
  for (const op of manifest.contract.ops) for (const r of op.routes) declared.add(r);
  assert.deepEqual([...declared].sort(), [...found].sort(), "能力声明的 op 路由与 broker 实际注册路由不一致");
  // context op 不暴露 HTTP 路由：它的实现是 owner 登录态存储模块
  const contextOp = manifest.contract.ops.find((o) => o.name === "context");
  assert.deepEqual(contextOp.routes, []);
  assert.ok(fs.existsSync(path.join(root, "facet/browser-domain/context-store.js")));
});
