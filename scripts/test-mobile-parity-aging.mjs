// Pure-rule tests for the 「计划中」 aging candidates of mobile-parity-gate.
//
// What these pin (openspec: mobile-parity-aging-and-ledger, blueprint story
// product-blueprints/mobile-clients.yaml#S-mobile-version-drift-gate A3):
//   • a fresh 「计划中」 entry stays quiet — 0 candidates, verdict pass;
//   • an aged 「计划中」 entry (since older than maxPlannedAgeDays, default 14,
//     MOBILE_PLANNED_MAX_AGE_DAYS overrides) produces kind
//     mobile-parity-aged-planned candidates naming the route and the client,
//     while the classification itself remains legal (verdict stays pass);
//   • a 「计划中」 entry without a valid `since` (YYYY-MM-DD, real calendar day)
//     is a problem → the gate goes red.
import test from "node:test";
import assert from "node:assert/strict";
import {
  AGED_PLANNED_CANDIDATE_KIND,
  DEFAULT_PLANNED_MAX_AGE_DAYS,
  buildParityReport,
  evaluateParity,
  parseIsoDayMs,
  plannedAgeDays,
  renderParityMarkdown,
  resolvePlannedMaxAgeDays,
} from "./mobile-parity-gate.mjs";

const NOW = "2026-12-31T06:00:00.000Z";

// node --test's default reporter (spec) no longer prints TAP's `# pass N`, but
// the change acceptance greps stdout for it. Emit the classic TAP summary too
// (counted only after a test body finishes without throwing).
let passed = 0;
const t = (name, fn) => test(name, async () => {
  await fn();
  passed += 1;
});
process.on("exit", () => {
  console.log(`# pass ${passed}`);
});

const pageRoutes = ["/", "/knowledge", "/share"].map((pattern) => ({ pattern, source: "web/src/App.tsx" }));
const webRoutes = { pageRoutes, redirectRoutes: [], all: pageRoutes };
const miniapp = { pages: ["pages/chat/index", "pages/knowledge/index"], mainPages: ["pages/chat/index", "pages/knowledge/index"], subPackages: [] };
const appRoutes = ["/", "/knowledge"];

const withSince = (obj, since) => (since === null ? { ...obj } : { ...obj, since });

function classificationWith(plannedSince) {
  return {
    schema: "mobile-parity-classification/1",
    entries: [
      {
        web: "/",
        capability: "首页/落地",
        miniapp: { status: "已有", ref: "pages/chat/index" },
        app: { status: "已有", ref: "/" },
      },
      {
        web: "/share",
        capability: "分享",
        miniapp: { status: "明确不做", reason: "分享由 web 承接" },
        app: { status: "明确不做", reason: "分享由 web 承接" },
      },
      {
        web: "/knowledge",
        capability: "知识/文档",
        miniapp: withSince({ status: "计划中", reason: "控制面读优先（O3）" }, plannedSince),
        app: withSince({ status: "计划中", reason: "控制面读优先（O3）" }, plannedSince),
      },
    ],
  };
}

function evaluate(plannedSince, opts = {}) {
  return evaluateParity({
    webRoutes,
    miniapp,
    appRoutes,
    classification: classificationWith(plannedSince),
    now: NOW,
    ...opts,
  });
}

t("parseIsoDayMs: accepts a real YYYY-MM-DD day and rejects malformed / impossible dates", () => {
  assert.equal(parseIsoDayMs("2026-12-30"), Date.parse("2026-12-30T00:00:00.000Z"));
  for (const bad of [null, undefined, "", "2026-12-3", "2026/12/30", "2026-13-01", "2026-02-31", "2026-02-30", "not-a-day"]) {
    assert.equal(parseIsoDayMs(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
});

t("plannedAgeDays: counts whole days since `since` and goes negative for a future date", () => {
  assert.equal(plannedAgeDays("2026-12-30", Date.parse(NOW)), 1);
  assert.equal(plannedAgeDays("2026-12-31", Date.parse(NOW)), 0);
  assert.equal(plannedAgeDays("2027-01-02", Date.parse(NOW)), -2);
  assert.equal(plannedAgeDays("2026-02-31", Date.parse(NOW)), null);
});

t("resolvePlannedMaxAgeDays: default 14, explicit option wins, env overrides, junk env falls back", () => {
  const saved = process.env.MOBILE_PLANNED_MAX_AGE_DAYS;
  try {
    delete process.env.MOBILE_PLANNED_MAX_AGE_DAYS;
    assert.equal(DEFAULT_PLANNED_MAX_AGE_DAYS, 14);
    assert.equal(resolvePlannedMaxAgeDays(undefined), 14);
    assert.equal(resolvePlannedMaxAgeDays(3), 3);
    process.env.MOBILE_PLANNED_MAX_AGE_DAYS = "7";
    assert.equal(resolvePlannedMaxAgeDays(undefined), 7);
    assert.equal(resolvePlannedMaxAgeDays(2), 2, "explicit option beats the env override");
    process.env.MOBILE_PLANNED_MAX_AGE_DAYS = "not-a-number";
    assert.equal(resolvePlannedMaxAgeDays(undefined), 14);
  } finally {
    if (saved === undefined) delete process.env.MOBILE_PLANNED_MAX_AGE_DAYS;
    else process.env.MOBILE_PLANNED_MAX_AGE_DAYS = saved;
  }
});

t("fresh 计划中 (since 1 day ago): verdict pass, 0 candidates, 0 aged", () => {
  const ev = evaluate("2026-12-30");
  assert.equal(ev.ok, true, ev.problems.join("; "));
  assert.deepEqual(ev.problems, []);
  assert.equal(ev.unclassified.length, 0);
  assert.equal(ev.candidates.length, 0);
  assert.equal(ev.agedPlanned.length, 0);
  assert.equal(ev.counts.agedPlanned, 0);
  assert.equal(ev.counts.candidates, 0);
  assert.equal(ev.counts.classified, 3);
  assert.equal(ev.items.find((i) => i.web === "/knowledge").verdict, "classified");
});

t("aged 计划中 (since 40 days ago): candidates named per route+client, verdict still pass", () => {
  const ev = evaluate("2026-11-21");
  assert.equal(ev.ok, true, "老化不判红，分类本身仍合法");
  assert.deepEqual(ev.problems, []);
  assert.equal(ev.unclassified.length, 0);
  assert.equal(ev.agedPlanned.length, 2);
  assert.equal(ev.counts.agedPlanned, 2);
  assert.equal(ev.candidates.length, 2);
  assert.equal(ev.counts.candidates, 2);

  for (const client of ["miniapp", "app"]) {
    const c = ev.candidates.find((x) => x.client === client);
    assert.ok(c, `missing aging candidate for ${client}`);
    assert.equal(c.kind, AGED_PLANNED_CANDIDATE_KIND);
    assert.equal(c.kind, "mobile-parity-aged-planned");
    assert.equal(c.webRoute, "/knowledge");
    assert.equal(c.since, "2026-11-21");
    assert.ok(c.ageDays >= 40, `expected ageDays >= 40, got ${c.ageDays}`);
    assert.equal(c.maxPlannedAgeDays, 14);
    assert.match(c.id, new RegExp(`^mobile-parity-aged-planned-knowledge-${client}$`));
    assert.match(c.title, /老化/);
    assert.match(c.title, /\/knowledge/);
    assert.ok(c.missing.some((m) => m.includes(client)), "candidate must name the client");
    assert.deepEqual(c.suggestedScope, ["scripts/mobile-parity-classification.json", client]);
  }
});

t("threshold boundary: exactly 14 days old is aged, 13 days old is fresh", () => {
  const boundary = evaluate("2026-12-17", { now: "2026-12-31T00:00:00.000Z" }); // 14 days
  assert.equal(boundary.agedPlanned.length, 2);
  assert.equal(boundary.ok, true);
  const fresh = evaluate("2026-12-18", { now: "2026-12-31T00:00:00.000Z" }); // 13 days
  assert.equal(fresh.agedPlanned.length, 0);
  assert.equal(fresh.candidates.length, 0);
  assert.equal(fresh.ok, true);
});

t("maxPlannedAgeDays option and MOBILE_PLANNED_MAX_AGE_DAYS env override the 14-day default", () => {
  const saved = process.env.MOBILE_PLANNED_MAX_AGE_DAYS;
  try {
    delete process.env.MOBILE_PLANNED_MAX_AGE_DAYS;
    const relaxed = evaluate("2026-12-30", { maxPlannedAgeDays: 100 });
    assert.equal(relaxed.agedPlanned.length, 0);
    const strict = evaluate("2026-12-30", { maxPlannedAgeDays: 1 });
    assert.equal(strict.agedPlanned.length, 2);
    assert.equal(strict.candidates.length, 2);
    assert.equal(strict.ok, true);

    process.env.MOBILE_PLANNED_MAX_AGE_DAYS = "1";
    const viaEnv = evaluate("2026-12-30");
    assert.equal(viaEnv.agedPlanned.length, 2, "env override must switch aging on");
    assert.equal(viaEnv.candidates[0].maxPlannedAgeDays, 1);
    assert.equal(viaEnv.ok, true);
  } finally {
    if (saved === undefined) delete process.env.MOBILE_PLANNED_MAX_AGE_DAYS;
    else process.env.MOBILE_PLANNED_MAX_AGE_DAYS = saved;
  }
});

t("missing since on 计划中 → problem, entry invalid, gate red (ok=false)", () => {
  const ev = evaluate(null);
  assert.equal(ev.ok, false);
  assert.equal(ev.candidates.some((c) => c.kind === AGED_PLANNED_CANDIDATE_KIND), false);
  assert.equal(ev.agedPlanned.length, 0);
  const joined = ev.problems.join("\n");
  assert.match(joined, /miniapp: 计划中 requires since \(YYYY-MM-DD\)/);
  assert.match(joined, /app: 计划中 requires since \(YYYY-MM-DD\)/);
  const item = ev.items.find((i) => i.web === "/knowledge");
  assert.equal(item.verdict, "invalid");
  assert.ok(item.problems.some((p) => p.includes("since")));
  assert.equal(ev.unclassified.length, 1);
  // invalid entry still yields a drift candidate so Tide can consume the gap
  assert.ok(ev.candidates.some((c) => c.kind === "mobile-parity-drift" && c.webRoute === "/knowledge"));
});

t("invalid since (impossible calendar day) → problem and gate red", () => {
  const ev = evaluate("2026-02-31");
  assert.equal(ev.ok, false);
  const joined = ev.problems.join("\n");
  assert.match(joined, /miniapp: 计划中 since "2026-02-31" is not a real calendar date/);
  assert.match(joined, /app: 计划中 since "2026-02-31" is not a real calendar date/);
  assert.equal(ev.agedPlanned.length, 0);
});

t("report: agedPlanned lands in the JSON report and the markdown lists the 老化 section + candidates", () => {
  const ev = evaluate("2026-11-21");
  const report = buildParityReport({
    evaluation: ev,
    generatedAt: NOW,
    sourceCommit: "test-commit",
    inputs: {
      web: { file: "web/src/App.tsx", pageRoutes: 3, redirectRoutes: 0 },
      miniapp: { file: "miniapp/src/app.config.ts", mainPages: 2, subPackages: 0 },
      app: { dir: "app/src/app", routes: 2 },
      classification: { file: "scripts/mobile-parity-classification.json", schema: "mobile-parity-classification/1", entries: 3 },
    },
  });
  assert.equal(report.verdict, "pass");
  assert.equal(report.agedPlanned.length, 2);
  assert.equal(report.counts.agedPlanned, 2);
  assert.equal(report.candidates.length, 2);

  const md = renderParityMarkdown(report);
  assert.match(md, /老化「计划中」清单/);
  assert.match(md, /\| `\/knowledge` \| 知识\/文档 \| miniapp \| 2026-11-21 \|/);
  assert.match(md, /mobile-parity-aged-planned-knowledge-miniapp/);
  assert.match(md, /mobile-parity-aged-planned-knowledge-app/);
  assert.match(md, /生成的 Tide 候选（未分类\/失效\/老化计划中条目）/);
  assert.match(md, /docs\/verification\/mobile-r27-rollout\//);
});

t("fresh report: no 老化 section and 0 aged in counts", () => {
  const ev = evaluate("2026-12-30");
  const report = buildParityReport({
    evaluation: ev,
    generatedAt: NOW,
    sourceCommit: "test-commit",
    inputs: {
      web: { file: "web/src/App.tsx", pageRoutes: 3, redirectRoutes: 0 },
      miniapp: { file: "miniapp/src/app.config.ts", mainPages: 2, subPackages: 0 },
      app: { dir: "app/src/app", routes: 2 },
      classification: { file: "scripts/mobile-parity-classification.json", schema: "mobile-parity-classification/1", entries: 3 },
    },
  });
  assert.equal(report.verdict, "pass");
  assert.deepEqual(report.agedPlanned, []);
  assert.equal(report.counts.agedPlanned, 0);
  assert.equal(report.candidates.length, 0);
  const md = renderParityMarkdown(report);
  assert.doesNotMatch(md, /老化「计划中」清单/);
  assert.match(md, /老化「计划中」（超阈值产候选，不判红） \| 0 \|/);
});
