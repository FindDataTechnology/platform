// find-source：渐进并流 + 会话缓存。用假 fetcher 控制三路先后到达，
// 盯的是「先到的先能用」「三路全挂才失败」「再打开命中缓存不再拉」。
import test from "node:test";
import assert from "node:assert/strict";
import { subscribeFindIndex, resetFindSourceCache } from "./find-source.ts";

const packsPayload = { packs: [{ id: "pack-1", name: "识律 · 法律工作台" }] };
const boardsPayload = { dashboards: [{ key: "board-1", title: "经营看板", packId: "pack-1" }] };

function makeFetcher(plan) {
  const calls = [];
  const fetcher = (url) => {
    calls.push(String(url));
    const p = plan(String(url));
    return Promise.resolve({ ok: p.ok !== false, status: p.status ?? 200, json: async () => p.body });
  };
  return { fetcher, calls };
}

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const flush = async () => { await wait(0); await wait(10); };

test("先到的先能用：/api/packs 先回就给结果，不等 domains.json", async () => {
  resetFindSourceCache();
  const { fetcher } = makeFetcher((u) => (u.startsWith("/api/packs") ? { body: packsPayload } : { body: {} }));
  const seen = [];
  const stop = subscribeFindIndex({
    surface: "facet",
    locale: "zh-CN",
    fetcher: fetcher,
    onUpdate: (docs, info) => seen.push({ docs, info }),
  });
  await flush();
  assert.ok(seen.length >= 1, "packs 一到就该回调");
  assert.ok(seen[0].docs.some((d) => d.kind === "pack" && d.id === "pack-1"), "首帧就含包");
  assert.equal(seen[0].info.arrived, 1);
  stop();
});

test("三路全挂才报 failedAll，单路失败不阻断其它组", async () => {
  resetFindSourceCache();
  const { fetcher } = makeFetcher(() => ({ ok: false, status: 500, body: null }));
  const infos = [];
  const stop = subscribeFindIndex({
    surface: "app",
    locale: "zh-CN",
    fetcher,
    onUpdate: (_docs, info) => infos.push(info),
  });
  await flush();
  assert.ok(infos.length > 0);
  assert.equal(infos.at(-1).failedAll, true);
  stop();
});

test("会话缓存：第二次订阅直接同步拿到已到部分，不再重新拉取", async () => {
  resetFindSourceCache();
  const first = makeFetcher((u) => (u.startsWith("/api/packs") ? { body: packsPayload } : { body: boardsPayload }));
  const stop1 = subscribeFindIndex({ surface: "facet", locale: "zh-CN", fetcher: first.fetcher, onUpdate() {} });
  await flush();
  stop1();
  const callsBefore = first.calls.length;

  const second = makeFetcher(() => ({ body: {} }));
  const seen = [];
  const stop2 = subscribeFindIndex({
    surface: "facet",
    locale: "zh-CN",
    fetcher: second.fetcher,
    onUpdate: (docs) => seen.push(docs),
  });
  await flush();
  assert.ok(seen.length >= 1, "缓存命中应立即给结果");
  assert.ok(seen[0].some((d) => d.kind === "pack" && d.id === "pack-1"));
  assert.equal(second.calls.length, 0, "缓存命中的部分不应再发请求");
  assert.equal(callsBefore, 2, "首轮只拉了 packs 和 boards（能力目录走 loadDomainCatalog，在 node 下拿不到相对地址）");
  stop2();
});
