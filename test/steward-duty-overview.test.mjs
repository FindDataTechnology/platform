import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildStewardDutyOverview,
  listDutyReports,
  normalizeDutyReport,
  summarizeDutyReports,
  STEWARD_DUTY_OVERVIEW_SCHEMA,
} from "../lib/steward-duty-overview.js";
import {
  registerStewardDutyRoutes,
  STEWARD_DUTY_OVERVIEW_ROUTE,
} from "../facet/steward-duty-routes.js";

function report(overrides = {}) {
  return {
    schema: "steward-duty-report/1",
    duty: "tide-watch",
    runAt: "2026-12-25T21:30:05.000Z",
    harness: "doubao",
    planned: { assignee: { id: "planner", name: "计划官" } },
    chat: { ok: true, elapsedMs: 52000, harness: "doubao", error: null },
    verdict: {
      status: "healthy",
      validated: true,
      errors: [],
      output: {
        status: "healthy",
        summary: "泵心跳新鲜，18 槽位在跑",
        changes: [],
        evidence: [{ command: "pgrep", result: "18" }],
        escalate: null,
        needsUserDecision: false,
      },
    },
    memory: { wired: true, role: "planner", recalled: { memories: 2, knowledge: 1, skipped: [] }, written: true },
    ...overrides,
  };
}

test("normalizeDutyReport supports current and legacy verdict shapes", () => {
  const current = normalizeDutyReport(report(), { file: "a.json" });
  assert.equal(current.status, "healthy");
  assert.equal(current.validated, true);
  assert.equal(current.assignee.id, "planner");
  assert.equal(current.summary, "泵心跳新鲜，18 槽位在跑");
  assert.equal(current.evidenceCount, 1);
  assert.equal(current.memory.wired, true);

  const legacy = normalizeDutyReport({
    schema: "steward-duty-report/1",
    duty: "tide-watch",
    runAt: "2026-12-24T17:49:51.310Z",
    verdict: { status: "issue", validated: true, errors: [], output: null },
  }, { file: "legacy.json" });
  assert.equal(legacy.status, "issue");
  assert.equal(legacy.validated, true);
  assert.equal(legacy.summary, "");
});

test("listDutyReports reads a directory, sorts newest first, skips broken files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "steward-overview-"));
  fs.writeFileSync(path.join(dir, "20261225-213005-tide-watch-healthy.json"), JSON.stringify(report()));
  fs.writeFileSync(path.join(dir, "20261225-220005-tide-watch-issue.json"), JSON.stringify(report({
    runAt: "2026-12-25T22:00:05.000Z",
    verdict: {
      status: "issue",
      validated: true,
      errors: [],
      output: {
        status: "issue",
        summary: "磁盘接近红线",
        changes: [],
        evidence: [],
        escalate: { to: "steward", reason: "磁盘低于 2GiB", options: ["清理", "扩容"] },
        needsUserDecision: true,
      },
    },
    escalationDelivery: { ok: true, queued: true, id: "amsg_1", occurrences: 1, state: "open" },
  })));
  fs.writeFileSync(path.join(dir, "broken.json"), "{not json");
  fs.writeFileSync(path.join(dir, "ignore.txt"), "x");
  const listed = listDutyReports({ reportDir: dir });
  assert.equal(listed.ok, true);
  assert.equal(listed.files, 3);
  assert.equal(listed.reports.length, 2);
  assert.equal(listed.reports[0].file, "20261225-220005-tide-watch-issue.json");
  assert.equal(listed.errors.length, 1);
  assert.equal(listed.errors[0].file, "broken.json");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("summarizeDutyReports counts, staleness, and deduped escalation deliveries", () => {
  const now = Date.parse("2026-12-25T22:05:00.000Z");
  const rows = [
    normalizeDutyReport(report({
      runAt: "2026-12-25T22:00:05.000Z",
      verdict: {
        status: "issue", validated: true, errors: [],
        output: {
          status: "issue", summary: "磁盘告急", changes: [], evidence: [],
          escalate: { to: "steward", reason: "磁盘告急", options: ["A", "B"] }, needsUserDecision: true,
        },
      },
      escalationDelivery: { ok: true, queued: true, id: "amsg_1", occurrences: 2, state: "open" },
    }), { file: "r2.json" }),
    normalizeDutyReport(report({
      verdict: {
        status: "issue", validated: true, errors: [],
        output: {
          status: "issue", summary: "磁盘告急（重复）", changes: [], evidence: [],
          escalate: { to: "steward", reason: "磁盘告急", options: ["A", "B"] }, needsUserDecision: true,
        },
      },
      escalationDelivery: { ok: true, queued: true, id: "amsg_1", occurrences: 3, state: "open" },
    }), { file: "r1.json" }),
    normalizeDutyReport(report({ runAt: "2026-12-24T10:00:00.000Z" }), { file: "r0.json" }),
  ];
  const s = summarizeDutyReports(rows, { now, recentLimit: 2 });
  assert.equal(s.counts.total, 3);
  assert.equal(s.counts.issue, 2);
  assert.equal(s.counts.healthy, 1);
  assert.equal(s.counts.last24h, 2);
  assert.equal(s.stale, false);
  assert.equal(s.latest.status, "issue");
  assert.equal(s.recent.length, 2);
  assert.equal(s.escalations.deliveredCount, 1);
  assert.equal(s.escalations.recent[0].occurrences, 3);
  assert.equal(s.escalations.recent[0].needsUserDecision, true);
});

test("summarizeDutyReports marks a healthy round older than 2h as stale", () => {
  const rows = [normalizeDutyReport(report({ runAt: "2026-12-25T18:00:00.000Z" }), { file: "old.json" })];
  const s = summarizeDutyReports(rows, { now: Date.parse("2026-12-25T21:00:00.000Z") });
  assert.equal(s.latest.status, "healthy");
  assert.equal(s.stale, true);
});

test("buildStewardDutyOverview assembles reports + live escalations + work card", async () => {
  const now = Date.parse("2026-12-25T22:05:00.000Z");
  const overview = await buildStewardDutyOverview({
    env: {},
    home: "/tmp/nonexistent-home",
    now,
    listReports: () => ({ ok: true, files: 1, errors: [], reports: [normalizeDutyReport(report(), { file: "r.json" })] }),
    openEscalations: () => ({ ok: true, backend: "pg", count: 1, messages: [{ id: "amsg_1", title: "值守升级" }] }),
    readWorkCard: () => ({
      ok: true, space: "tide", backend: "postgres", found: true,
      card: { id: "steward-tide-watch", state: "pending", cadence: { kind: "every", every: { number: 30, unit: "minute" } }, nextAt: "2026-12-25T21:30:00.000Z" },
    }),
  });
  assert.equal(overview.ok, true);
  assert.equal(overview.schema, STEWARD_DUTY_OVERVIEW_SCHEMA);
  assert.equal(overview.readOnly, true);
  assert.equal(overview.latest.status, "healthy");
  assert.equal(overview.escalations.open, 1);
  assert.equal(overview.escalations.live.messages[0].id, "amsg_1");
  assert.equal(overview.workCard.card.id, "steward-tide-watch");
});

function fakeApp() {
  const routes = [];
  return {
    routes,
    get(path, handler) { routes.push({ method: "GET", path, handler }); },
    options(path, handler) { routes.push({ method: "OPTIONS", path, handler }); },
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    json(data) { this.body = data; return this; },
    sendStatus(code) { this.statusCode = code; return this; },
  };
}

test("GET /api/steward-duty/overview: auth + payload + CORS", async () => {
  const app = fakeApp();
  registerStewardDutyRoutes(app, {
    resolveUser: (req) => req.user ?? null,
    buildOverview: async () => ({ ok: true, readOnly: true, latest: { status: "healthy" } }),
  });
  const route = app.routes.find((r) => r.method === "GET");
  assert.equal(route.path, STEWARD_DUTY_OVERVIEW_ROUTE);

  const anon = fakeRes();
  await route.handler({ query: {} }, anon);
  assert.equal(anon.statusCode, 401);
  assert.equal(anon.headers["Access-Control-Allow-Origin"], "*");

  const ok = fakeRes();
  await route.handler({ query: { limit: "5" }, user: { email: "owner@local" } }, ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.schema, STEWARD_DUTY_OVERVIEW_SCHEMA);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.headers["Cache-Control"], "no-store");
});