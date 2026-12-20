// proxy-local-plugin —— exec 适配器面的第一个真实消费者（openspec: local-plugin-set D2）
//
// 这份测试要证明的不是「插件写了 registerAdapter」，而是**宿主契约真的接通了**：
//   · 装 → 适配器名进 harness registry，create() 能产出形状合法的适配器（assertAdapter 过）；
//   · 停用/卸载 → create() 拒答 -32005（宿主把工厂换成拒答桩，结构保证，不是插件自觉）；
//   · 声明与实现不一致 → 激活期就抛（声明是装之前被审过的那一份，挂的面必须能被它解释）。
//
// 一个实测事实必须写在这里：**kernel 的 harness registry 是只增的**（register 没有
// 反注册，见 facet/plugin-host.js deactivate 的头注）。所以「卸后 harnessNames()
// 不含该名」在今天的宿主里不成立——名字留作拒答桩，可观察契约是 create() 抛 -32005。
// 这不是本测试的妥协，是宿主语义；判据冲突已报给调度岗（要字面满足需改
// facet/plugin-host.js 或 packages/facet-kernel/src/harness.js，均在白名单外）。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPluginHost } from "../../facet/plugin-host.js";
import { createHarnessRegistry } from "../../packages/facet-kernel/src/harness.js";
import { FACET_EXEC_KINDS, validateFacetPlugin } from "../../lib/plugin-contribution-spec.js";
import { ADAPTER_NAME, DECLARATIVE_CODE, EXEC_KIND } from "./facet-plugin/index.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const PACK_DIR = path.join(REPO, "packs", "proxy-local");
const PACK_MANIFEST = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "manifest.json"), "utf8"));

const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), "proxy-local-plugin-run-"));
process.on("exit", () => {
  try {
    fs.rmSync(tmpParent, { recursive: true, force: true });
  } catch {
    /* 退出路径上不再抛 */
  }
});
const tmpRoot = () => fs.mkdtempSync(path.join(tmpParent, "host-"));

/** 负例：声明 exec ["k8s"] 却注册 "local" 的副本（声明解释不了实现）。 */
function writeMismatchedPack(dir) {
  const packDir = path.join(dir, "mismatched-proxy-local");
  fs.mkdirSync(path.join(packDir, "facet-plugin"), { recursive: true });
  const manifest = JSON.parse(JSON.stringify(PACK_MANIFEST));
  manifest.facetPlugin.provides.exec = ["k8s"];
  fs.writeFileSync(path.join(packDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.writeFileSync(
    path.join(packDir, "facet-plugin", "index.mjs"),
    [
      "export const plugin = {",
      '  id: "proxy-local",',
      "  routes: [],",
      "  registerAdapter({ register }) { register('local', () => ({ start(){}, turn(){}, stop(){}, pid(){ return null; }, capabilities(){ return {}; } })); },",
      "};",
      "",
    ].join("\n"),
    "utf8",
  );
  return packDir;
}

test("2.1 声明：provides.exec 落在宿主闭集里，且适配器名可被这份声明解释", () => {
  const declaration = PACK_MANIFEST.facetPlugin;
  assert.deepEqual(validateFacetPlugin(declaration), []);
  assert.equal(declaration.id, "proxy-local");
  assert.deepEqual(declaration.provides.exec, ["local"]);
  // change 的 tasks 写的是 ["spawn"]；宿主的 exec kind 是闭集，spawn 是「形态」不是
  // 「值」。适配器名才是自由的那个，且必须 ∈ 声明——下面两条钉住这层关系。
  assert.ok(FACET_EXEC_KINDS.includes(EXEC_KIND), `'${EXEC_KIND}' must be a host exec kind`);
  assert.equal(ADAPTER_NAME, EXEC_KIND, "the registered adapter name must be the declared exec kind");
});

test("2.1 真装：harnessNames 含该名，create() 产出形状合法的声明式适配器", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, harness, operator: "proxy-local-test" });

  host.install({ source: PACK_DIR });
  await host.sync({ force: true });

  const listed = host.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, "proxy-local");
  assert.deepEqual(listed[0].exec, ["local"], "列表投影要能读出 provides.exec");
  assert.equal(listed[0].active, true, "注册了适配器 = 有面");
  assert.ok(host.harnessNames().includes(ADAPTER_NAME), "装后适配器名必须在 harness registry 里");

  const adapter = harness.create(ADAPTER_NAME, {});
  assert.equal(adapter.name, ADAPTER_NAME);
  assert.equal(adapter.pid(), null, "声明式适配器不起进程");
  assert.deepEqual(adapter.capabilities(), {}, "不声称任何能力（调用方按 absence 降级）");
  assert.deepEqual(await adapter.start(), { mode: "direct", proxy: "off" });
  assert.equal(adapter.status().started, true);
  await adapter.stop();
  assert.equal(adapter.status().started, false);
  await assert.rejects(
    () => adapter.turn("hello"),
    (err) => err.code === DECLARATIVE_CODE,
    "声明式适配器必须结构性拒答 turn，而不是假装跑一轮",
  );
});

test("2.1/2.2 停用：create() 拒答 -32005（名字留作拒答桩——kernel 注册表只增）", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, harness, operator: "proxy-local-test" });
  host.install({ source: PACK_DIR });
  await host.sync({ force: true });
  assert.ok(host.harnessNames().includes(ADAPTER_NAME));

  host.disable("proxy-local");
  assert.equal(host.list()[0].state, "disabled");
  assert.equal(host.list()[0].active, false);
  assert.throws(() => harness.create(ADAPTER_NAME), (err) => err.code === -32005, "停用后必须拒答");
  assert.equal(
    host.harnessNames().includes(ADAPTER_NAME),
    true,
    "实测事实：kernel registry 只增，停用是「换成拒答工厂」而不是删名字",
  );

  // 再启用：同一个名字重新可用（fresh 工厂，不是缓存的旧实例）。
  host.enable("proxy-local");
  await host.sync({ force: true });
  assert.ok(host.harnessNames().includes(ADAPTER_NAME));
  const adapter = harness.create(ADAPTER_NAME);
  assert.deepEqual(adapter.capabilities(), {});
});

test("2.2 卸载：create() 拒答、列表清空、审计事件三件齐（posture 同 audit-ledger）", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, harness, operator: "proxy-local-test" });
  host.install({ source: PACK_DIR });
  await host.sync({ force: true });

  host.remove("proxy-local");
  await host.sync({ force: true });

  assert.deepEqual(host.list(), []);
  assert.throws(() => harness.create(ADAPTER_NAME), (err) => err.code === -32005, "卸载后必须拒答");
  assert.equal(host.harnessNames().includes(ADAPTER_NAME), true, "同上：名字留作拒答桩");

  const actions = host.events().map((entry) => entry.action);
  assert.deepEqual(actions, ["add", "disable", "remove"], "remove 先 disable 再 remove 是宿主纪律");
});

test("2.2 负例：声明解释不了实现（exec k8s 却注册 local）⇒ 激活期失败，不留半个工厂", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, harness, operator: "proxy-local-test" });
  host.install({ source: writeMismatchedPack(root) });
  await host.sync({ force: true });

  const listed = host.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].active, false);
  assert.match(String(listed[0].error), /not declared in provides\.exec/, `activation must fail loudly: ${listed[0].error}`);
  assert.equal(host.harnessNames().includes(ADAPTER_NAME), false, "失败的激活不能留下可用的工厂");
});
