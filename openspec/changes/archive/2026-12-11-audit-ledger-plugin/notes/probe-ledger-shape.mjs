// probe-ledger-shape.mjs —— 验证岗补充探针（openspec: audit-ledger-plugin）
//
// 逐条对 spec 的 Scenario 取真实返回，不靠断言转述：
//   1. 声明校验：validateFacetPlugin(真 manifest.facetPlugin) → []；越界变体 → 点名错误
//   2. plugin list 投影（CLI 读的同一份 host.list()）：id=audit / packId=audit-ledger / routes / surfaces
//   3. 订阅收事件：add(audit) 后 add(demo) 再 disable(audit) → 台账行形状五字段，disable 行也带 declarationHash
//   4. disable 后静默：再 add 第三个插件 → 不新增行
//
// 复跑：node openspec/changes/audit-ledger-plugin/notes/probe-ledger-shape.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = fileURLToPath(new URL("../../../../../", import.meta.url));
const PACK_DIR = path.join(REPO, "packs", "audit-ledger");
const { createPluginHost } = await import(pathToFileURL(path.join(REPO, "facet", "plugin-host.js")).href);
const { validateFacetPlugin } = await import(pathToFileURL(path.join(REPO, "lib", "plugin-contribution-spec.js")).href);
const manifest = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "manifest.json"), "utf8"));

// 1. 声明校验
console.log("1) validateFacetPlugin(真实 manifest.facetPlugin) =", JSON.stringify(validateFacetPlugin(manifest.facetPlugin)));
console.log("   declaration =", JSON.stringify(manifest.facetPlugin));
const trespass = validateFacetPlugin({ ...manifest.facetPlugin, provides: { ...manifest.facetPlugin.provides, routes: ["/api/packs"] } });
console.log("2) 越界 routes=['/api/packs'] →", JSON.stringify(trespass));

const root = fs.mkdtempSync(path.join(os.tmpdir(), "audit-shape-probe-"));
function pkg(id) {
  const dir = fs.mkdtempSync(path.join(root, `pkg-${id}-`));
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ name: id, version: "0.0.1", facetPlugin: { id, provides: { surfaces: [id] }, contributes: ["service"], requires: { core: ">=0.5" } } }));
  fs.mkdirSync(path.join(dir, "facet-plugin"));
  fs.writeFileSync(path.join(dir, "facet-plugin", "index.mjs"), "export const plugin = { routes: [] };\n");
  return dir;
}
try {
  const host = createPluginHost({ root, operator: () => "verifier" });
  await host.open();
  host.install({ source: PACK_DIR });
  await host.sync({ force: true });

  // 3. plugin list 投影
  console.log("3) host.list()（facet plugin list 读同一份）= ", JSON.stringify(host.list(), null, 0));

  host.install({ source: pkg("demo-a") });
  host.disable("demo-a");

  // 4. 台账行（含 disable 行）
  const ledger = path.join(root, "state", "audit", "events.jsonl");
  const rows = fs.readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  console.log(`4) events.jsonl 行数=${rows.length}`);
  for (const r of rows) console.log("   ", JSON.stringify({ ...r, declarationHash: r.declarationHash ? `${r.declarationHash.slice(0, 12)}…` : r.declarationHash }));
  const bad = rows.filter((r) => Object.keys(r).sort().join(",") !== "action,at,declarationHash,operator,pluginId");
  console.log("   非五字段行数 =", bad.length);

  // 5. 本插件停用后静默
  host.disable("audit");
  const before = rows.length;
  host.install({ source: pkg("demo-b") });
  const after = fs.readFileSync(ledger, "utf8").trim().split("\n").length;
  console.log(`5) disable(audit) 后 add(demo-b)：行数 ${before} → ${after}（必须相等 = 静默）`);

  await host.close();
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
