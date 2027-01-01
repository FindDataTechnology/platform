// Pure-rule tests for phone offline honesty (S-mobile-offline-honest A1/A2).
//
// Pins the failures this round closed:
//   • 断网时列表显示「空」或「读取失败」，用户分不清「系统坏了」和「只是没网」；
//   • 缓存没有时间戳 —— 不知道看到的是几分钟前还是昨天的数据；
//   • 待发队列把重复提交报成成功，或遇到第一个网络错误就整队丢弃；
//   • 内核里出现 navigator.onLine / 客户端存储 —— 三端又会各写一套「多久算旧」。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  MOBILE_OFFLINE_ADAPTERS,
  MOBILE_OFFLINE_CLIENTS,
  MOBILE_OFFLINE_CORE_REL,
  evaluateMobileOffline,
} from "../scripts/mobile-parity-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

async function loadKernel() {
  const src = read("packages/core/src/mobile-offline.ts").replace(/^export interface /gm, "interface ");
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-offline-"));
  writeFileSync(path.join(dir, "mobile-offline.mts"), src);
  return import(pathToFileURL(path.join(dir, "mobile-offline.mts")).href);
}

/** In-memory MobileStore. */
function memStore() {
  const map = new Map();
  return {
    map,
    get: (k) => (map.has(k) ? map.get(k) : null),
    set: (k, v) => {
      map.set(k, v);
    },
    remove: (k) => {
      map.delete(k);
    },
  };
}

test("缓存写入带 savedAt，读回拿到数据与时间戳", async () => {
  const k = await loadKernel();
  const store = memStore();
  await k.writeCache(store, "s", { count: 3 }, 1000);
  const got = await k.readCache(store, "s");
  assert.deepEqual(got, { data: { count: 3 }, savedAt: 1000 });
});

test("缓存缺失/损坏/错 schema/时间戳非数一律返回 null，不返回空列表", async () => {
  const k = await loadKernel();
  const store = memStore();
  assert.equal(await k.readCache(store, "missing"), null);
  store.set("bad", "{not json");
  assert.equal(await k.readCache(store, "bad"), null);
  store.set("wrong", JSON.stringify({ schema: "other/1", savedAt: 1, data: [] }));
  assert.equal(await k.readCache(store, "wrong"), null);
  store.set("noStamp", JSON.stringify({ schema: k.MOBILE_OFFLINE_SCHEMA, data: [] }));
  assert.equal(await k.readCache(store, "noStamp"), null);
  store.set("stampStr", JSON.stringify({ schema: k.MOBILE_OFFLINE_SCHEMA, savedAt: "1", data: [] }));
  assert.equal(await k.readCache(store, "stampStr"), null);
});

test("缓存老化文案：刚刚 / 分钟 / 小时 / 天", async () => {
  const k = await loadKernel();
  const now = 1_700_000_000_000;
  assert.equal(k.cacheAgeLabel(now - 30_000, now), "刚刚");
  assert.equal(k.cacheAgeLabel(now - 5 * 60_000, now), "5 分钟前");
  assert.equal(k.cacheAgeLabel(now - 3 * 3_600_000, now), "3 小时前");
  assert.equal(k.cacheAgeLabel(now - 2 * 86_400_000, now), "2 天前");
});

test("离线横幅只说离线；在线/未知一个字都不说", async () => {
  const k = await loadKernel();
  const now = 1_700_000_000_000;
  assert.equal(k.offlineBannerText("online", now - 1000, now), "");
  assert.equal(k.offlineBannerText("unknown", null, now), "");
  const withCache = k.offlineBannerText("offline", now - 12 * 60_000, now);
  assert.match(withCache, /离线/);
  assert.match(withCache, /12 分钟前/);
  const noCache = k.offlineBannerText("offline", null, now);
  assert.match(noCache, /离线/);
  assert.match(noCache, /没有缓存/);
});

test("探测：只有传输层真抛错才算离线；有响应算在线；超时是未知", async () => {
  const k = await loadKernel();
  const offline = await k.probeConnectivity({
    url: "/api/config",
    fetchImpl: async () => {
      throw new Error("Network request failed");
    },
  });
  assert.equal(offline, "offline");
  const online = await k.probeConnectivity({ url: "/api/config", fetchImpl: async () => ({ status: 503 }) });
  assert.equal(online, "online", "服务端答了 503 也是「在线」，只是它拒绝了");
  const unknown = await k.probeConnectivity({
    url: "/api/config",
    fetchImpl: () => new Promise(() => {}),
    timeoutMs: 10,
  });
  assert.equal(unknown, "unknown");
  assert.equal(await k.probeConnectivity({ url: "/api/config" }), "unknown");
});

test("待发队列：按入队顺序，同 id 重复入队是空操作", async () => {
  const k = await loadKernel();
  let queue = [];
  queue = k.enqueueOutbox(queue, { id: "a:1", label: "A", endpoint: "/api/x", method: "POST", body: {}, queuedAt: 1 });
  queue = k.enqueueOutbox(queue, { id: "b:1", label: "B", endpoint: "/api/y", method: "POST", body: {}, queuedAt: 2 });
  queue = k.enqueueOutbox(queue, { id: "a:1", label: "A", endpoint: "/api/x", method: "POST", body: {}, queuedAt: 3 });
  assert.deepEqual(
    queue.map((a) => a.id),
    ["a:1", "b:1"],
  );
  assert.equal(k.outboxPending(queue), 2);
});

test("重放判定：2xx 生效、409/412 已被先裁定、其余失败", async () => {
  const k = await loadKernel();
  assert.equal(k.classifyReplayOutcome(200), "applied");
  assert.equal(k.classifyReplayOutcome(204), "applied");
  assert.equal(k.classifyReplayOutcome(409), "duplicate");
  assert.equal(k.classifyReplayOutcome(412), "duplicate");
  assert.equal(k.classifyReplayOutcome(400), "failed");
  assert.equal(k.classifyReplayOutcome(500), "failed");
});

test("重放按序执行，409 记为已被先裁定，队列清空", async () => {
  const k = await loadKernel();
  const queue = [
    { id: "a:1", label: "A", endpoint: "/api/x", method: "POST", queuedAt: 1 },
    { id: "b:reject", label: "B", endpoint: "/api/y", method: "POST", queuedAt: 2 },
  ];
  const seen = [];
  const { results, remaining } = await k.replayOutbox({
    queue,
    send: async (action) => {
      seen.push(action.id);
      return action.id === "a:1" ? { status: 200 } : { status: 409, data: { error: "first resolution wins" } };
    },
  });
  assert.deepEqual(seen, ["a:1", "b:reject"]);
  assert.deepEqual(
    results.map((r) => [r.id, r.outcome]),
    [
      ["a:1", "applied"],
      ["b:reject", "duplicate"],
    ],
  );
  assert.deepEqual(remaining, []);
});

test("重放遇到传输错误：当前及之后全部留在队列，不丢也不假装成功", async () => {
  const k = await loadKernel();
  const queue = [
    { id: "a:1", label: "A", endpoint: "/api/x", method: "POST", queuedAt: 1 },
    { id: "b:1", label: "B", endpoint: "/api/y", method: "POST", queuedAt: 2 },
    { id: "c:1", label: "C", endpoint: "/api/z", method: "POST", queuedAt: 3 },
  ];
  const { results, remaining } = await k.replayOutbox({
    queue,
    send: async (action) => {
      if (action.id === "b:1") throw new Error("Network request failed");
      return { status: 200 };
    },
  });
  assert.equal(results[0].outcome, "applied");
  assert.equal(results[1].outcome, "pending");
  assert.equal(results[2].outcome, "pending");
  assert.deepEqual(
    remaining.map((a) => a.id),
    ["b:1", "c:1"],
  );
});

test("落盘队列解析：坏 JSON / 缺字段的行被丢弃，合法行保留", async () => {
  const k = await loadKernel();
  assert.deepEqual(k.parseOutbox("not json"), []);
  assert.deepEqual(k.parseOutbox(null), []);
  const rows = [
    { id: "ok:1", endpoint: "/api/x", method: "POST", queuedAt: 5, label: "OK" },
    { id: "", endpoint: "/api/x", method: "POST", queuedAt: 5 },
    { id: "noEnd", method: "POST", queuedAt: 5 },
    { id: "badStamp", endpoint: "/api/x", method: "POST", queuedAt: "5" },
  ];
  const parsed = k.parseOutbox(JSON.stringify(rows));
  assert.deepEqual(
    parsed.map((a) => a.id),
    ["ok:1"],
  );
  assert.equal(k.parseOutbox(k.serializeOutbox(parsed)).length, 1);
});

test("真实工作区通过离线门（内核 + 两端适配层 + 两端待办页都接上）", async () => {
  const coreSource = read(MOBILE_OFFLINE_CORE_REL);
  const adapters = {};
  for (const [client, decl] of Object.entries(MOBILE_OFFLINE_ADAPTERS)) adapters[client] = read(decl.file);
  const clients = {};
  for (const [client, decl] of Object.entries(MOBILE_OFFLINE_CLIENTS)) clients[client] = read(decl.file);
  const section = evaluateMobileOffline({ coreSource, adapters, clients });
  assert.deepEqual(section.problems, []);
  assert.equal(section.ok, true);
  assert.equal(section.clients.miniapp.wired, true);
  assert.equal(section.clients.app.wired, true);
});

test("离线门判红：内核丢了 duplicate / 409 语义、混进 navigator.onLine", () => {
  const good = read(MOBILE_OFFLINE_CORE_REL);
  const noDup = good.replace(/"duplicate"/g, '"ok"');
  assert.ok(evaluateMobileOffline({ coreSource: noDup }).problems.some((p) => /duplicate/.test(p)));
  const noConflict = good.replace(/status === 409 \|\| status === 412/g, "false");
  assert.ok(evaluateMobileOffline({ coreSource: noConflict }).problems.some((p) => /409/.test(p)));
  const coupled = `${good}\nexport const onLine = () => navigator.onLine;\n`;
  assert.ok(evaluateMobileOffline({ coreSource: coupled }).problems.some((p) => /耦合/.test(p)));
});

test("离线门判红：适配层缺失 / 页面没有离线横幅或待发条数", () => {
  const clients = {};
  for (const [client, decl] of Object.entries(MOBILE_OFFLINE_CLIENTS)) clients[client] = read(decl.file);
  const missingBanner = { ...clients, miniapp: clients.miniapp.replace(/mp-inbox-offline/g, "mp-inbox-x") };
  assert.ok(evaluateMobileOffline({ coreSource: read(MOBILE_OFFLINE_CORE_REL), clients: missingBanner }).problems.some((p) => /离线横幅/.test(p)));
  const noPending = { ...clients, app: clients.app.replace(/inbox\.pendingNote/g, "inbox.x") };
  assert.ok(evaluateMobileOffline({ coreSource: read(MOBILE_OFFLINE_CORE_REL), clients: noPending }).problems.some((p) => /待发条数/.test(p)));
  const missingAdapter = evaluateMobileOffline({
    coreSource: read(MOBILE_OFFLINE_CORE_REL),
    adapters: { miniapp: read(MOBILE_OFFLINE_ADAPTERS.miniapp.file) },
  });
  assert.ok(missingAdapter.problems.some((p) => /app: 离线适配层缺失/.test(p)));
});
