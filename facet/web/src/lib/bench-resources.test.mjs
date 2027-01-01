// facet 知验台主视图的投影测试（openspec: bench-contract-parity 3.1/3.2/3.3）
//
// 判据来自 spec 的两条 scenario，不是「组件见过一遍」：
//   • 三域夹具渲染计数正确 —— 且合计由行复算，与 payload 的 totals 对得上。
//   • 不可见域不出现 —— 裁剪发生在共享投影里（组件拿到的是裁好的列表），
//     不是 CSS 隐藏：`domains` 里没有它，`hiddenByVisibility` 把它记成数。
//   • 未接入态 —— 没配置就没有请求（resolveBenchOverviewUrl 返回 null）。
//
// Run: node --test facet/web/src/lib/bench-resources.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const {
  coverageOf,
  coveragePercent,
  domainLabel,
  isStale,
  projectBenchOverview,
  resolveBenchOverviewUrl,
  FACET_STANDALONE_ORIGIN,
  STALE_AFTER_DAYS,
} = await import("./bench-resources.ts");

const NOW = new Date("2026-12-11T00:00:00Z");

/** The payload shape the producer's anonymous overview actually returns. */
function payload(overrides = {}) {
  return {
    as_of: "2026-12-10T08:00:00Z",
    ontology_versions: [
      {
        domain_key: "legal",
        version: 7,
        digest: "sha256:aaa",
        published_at: "2026-12-10T08:00:00Z",
        counts: { entities: 42, relations: 11, by_tier: { gold: 40, silver: 2, bronze: 0 } },
      },
      {
        domain_key: "finance",
        version: 3,
        digest: "sha256:bbb",
        published_at: "2026-09-01T00:00:00Z",
        counts: { entities: 8, relations: 2, by_tier: { gold: 8, silver: 0, bronze: 0 } },
      },
      {
        domain_key: "data-ontology",
        version: 1,
        digest: "sha256:ccc",
        published_at: "2026-11-30T00:00:00Z",
        counts: { entities: 5, relations: 4 },
      },
    ],
    totals: { domains: 3, entities: 55, relations: 17, by_tier: { gold: 48, silver: 2, bronze: 0 } },
    ...overrides,
  };
}

test("三域夹具：每域计数正确，合计由行复算", () => {
  const view = projectBenchOverview(payload(), { now: NOW });
  assert.equal(view.state, "ok");
  if (view.state !== "ok") return;
  assert.deepEqual(view.domains.map((d) => d.key), ["data-ontology", "finance", "legal"]);
  const legal = view.domains.find((d) => d.key === "legal");
  assert.equal(legal.entities, 42);
  assert.equal(legal.relations, 11);
  assert.equal(legal.version, 7);
  assert.equal(legal.title, "Legal");
  assert.equal(view.totals.domains, 3);
  assert.equal(view.totals.entities, 55);
  assert.equal(view.totals.relations, 17);
  // 复算 == payload 自己的 totals：两个来源必须同答案，否则卡片与合计会分叉。
  assert.equal(view.totals.entities, payload().totals.entities);
});

test("未知域回退键名，不臆造一个好名字", () => {
  assert.equal(domainLabel("legal", "zh"), "法律");
  assert.equal(domainLabel("legal", "ja"), "法務");
  assert.equal(domainLabel("legal", "en-GB"), "Legal");
  assert.equal(domainLabel("some-new-domain", "zh"), "some-new-domain");
  assert.equal(domainLabel("", "zh"), "");
});

test("覆盖率：三态分计，可手算复核；不给对齐计数就是 null（不编造）", () => {
  assert.equal(coverageOf(undefined), null);
  assert.equal(coverageOf({ aligned: 3 }), null); // 缺项 ≠ 0
  const cov = coverageOf({ aligned: 6, intentional: 2, pending: 2 });
  assert.deepEqual(cov, { aligned: 6, intentional: 2, pending: 2, ratio: 0.6 });
  // 「有意不对齐」不并进「待补」：并进去会是 6/10 与 6/8 的差别。
  assert.equal(cov.ratio, 6 / (6 + 2 + 2));
  // 生产方今天不带 alignment —— 卡片必须显示「未取得」而不是 0%。
  const view = projectBenchOverview(payload(), { now: NOW });
  assert.equal(view.state === "ok" && view.domains.every((d) => d.coverage === null), true);
});

test("覆盖率读数与 payload 一致（带 alignment 时）", () => {
  const withAlignment = payload();
  withAlignment.ontology_versions[0].counts.alignment = { aligned: 30, intentional: 2, pending: 10 };
  const view = projectBenchOverview(withAlignment, { now: NOW });
  assert.equal(view.state, "ok");
  if (view.state !== "ok") return;
  const legal = view.domains.find((d) => d.key === "legal");
  assert.deepEqual(legal.coverage, { aligned: 30, intentional: 2, pending: 10, ratio: 30 / 42 });
  // 卡片印的数由 ratio 算出，不由第二处算术算出。
  assert.equal(coveragePercent(legal.coverage), "71%");
  assert.equal(coveragePercent(null), null);
  assert.equal(coveragePercent({ aligned: 0, intentional: 0, pending: 0, ratio: null }), null);
});

test("不可见域不出现：login/private 对匿名访客被裁掉，并留下可解释的计数", () => {
  const p = payload();
  p.ontology_versions[1].visibility = "login";
  p.ontology_versions[2].visibility = "private";
  const anon = projectBenchOverview(p, { now: NOW, signedIn: false });
  assert.equal(anon.state, "ok");
  if (anon.state !== "ok") return;
  assert.deepEqual(anon.domains.map((d) => d.key), ["legal"]);
  assert.equal(anon.hiddenByVisibility, 2);
  // 登录后三域全在 —— 裁剪只对匿名，且判定不在组件里。
  const member = projectBenchOverview(p, { now: NOW, signedIn: true });
  assert.equal(member.state === "ok" && member.domains.length, 3);
  assert.equal(member.state === "ok" && member.hiddenByVisibility, 0);
});

test("缺省可见性按 public（spec「默认公开」），未知值也走默认", () => {
  const p = payload();
  p.ontology_versions[0].visibility = "typo-in-config";
  const view = projectBenchOverview(p, { now: NOW, signedIn: false });
  assert.equal(view.state, "ok");
  if (view.state !== "ok") return;
  assert.equal(view.domains.find((d) => d.key === "legal").visibility, "public");
  assert.equal(view.hiddenByVisibility, 0);
});

test("陈旧不伪装新鲜：as_of 是数据的时间，不是渲染时钟", () => {
  const view = projectBenchOverview(payload(), { now: NOW });
  assert.equal(view.state, "ok");
  if (view.state !== "ok") return;
  assert.equal(view.domains.find((d) => d.key === "finance").stale, true);
  assert.equal(view.domains.find((d) => d.key === "legal").stale, false);
  assert.equal(view.asOf, "2026-12-10T08:00:00Z");
  // 解析不了的时间 = 不知道，不是「新鲜」也不是「陈旧」。
  assert.equal(isStale(null, NOW), null);
  assert.equal(isStale("not-a-date", NOW), null);
  // 边界按「超过 N 天」：整 30 天算新鲜，31 天才陈旧（不四舍五入成昨天）。
  assert.equal(isStale("2026-11-10T00:00:00Z", NOW, STALE_AFTER_DAYS), true);
  assert.equal(isStale("2026-11-11T00:00:00Z", NOW, STALE_AFTER_DAYS), false);
});

test("未接入态：standalone 没配置就不发请求（不是 404 一次一次）", () => {
  assert.equal(resolveBenchOverviewUrl({}, FACET_STANDALONE_ORIGIN), null);
  assert.equal(resolveBenchOverviewUrl({}, "https://facet.example.com"), "/api/public/overview");
  assert.equal(
    resolveBenchOverviewUrl({ VITE_BENCH_BASE_URL: "https://bench.example.com/" }, FACET_STANDALONE_ORIGIN),
    "https://bench.example.com/api/public/overview",
  );
  // 未配置 == 未接入：投影没有 payload 时给 empty，不是伪造一个空表。
  assert.deepEqual(projectBenchOverview(null, { now: NOW }), { state: "empty" });
  assert.deepEqual(projectBenchOverview({}, { now: NOW }), { state: "empty" });
});

test("全被裁掉时不留一个空表：state=ok 且带 hidden 计数", () => {
  const p = payload();
  for (const row of p.ontology_versions) row.visibility = "login";
  const view = projectBenchOverview(p, { now: NOW, signedIn: false });
  assert.equal(view.state, "ok");
  if (view.state !== "ok") return;
  assert.deepEqual(view.domains, []);
  assert.equal(view.hiddenByVisibility, 3);
});
