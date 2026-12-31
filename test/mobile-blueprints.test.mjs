// Pure-rule tests for the phone's blueprint story view (S-mobile-control-plane-read A1).
//
// Pins the failures this round closed:
//   • 手机控制面只有 Tide 轮次 / 能力目录 / 机群，没有「故事跑到哪一步」；
//   • 没有 status 的故事不能被读成 ready —— 那会把「蓝图从没承诺的事」显示成可交付；
//   • payload 既没有 stories 也没有 blueprints 时，摘要数字必须是 null（读不到），
//     不能是 0（那会读成「一条故事都没有」）；
//   • 缺席（404）与没库（503）复用控制面错误类，页面照旧分「没有这个面 / 读不到」。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  MOBILE_BLUEPRINTS_CLIENTS,
  MOBILE_BLUEPRINTS_CORE_REL,
  MOBILE_BLUEPRINTS_ENDPOINT,
  MOBILE_BLUEPRINTS_ROUTE_REL,
  evaluateMobileBlueprints,
  parseStringConstExpr,
} from "../scripts/mobile-parity-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

async function loadKernel() {
  // control-plane now imports ./mobile-time (round 19); ship that file next to
  // the copied sources with a real extension so Node can resolve it.
  const timeSrc = read("packages/core/src/mobile-time.ts");
  const controlSrc = read("packages/core/src/mobile-control-plane.ts")
    .replace(/^import \{ http \} from "\.\/api\/http";$/m, "const http = async (url) => globalThis.__bpHttp(url);")
    .replace('from "./mobile-time"', 'from "./mobile-time.mts"');
  const blueprintsSrc = read("packages/core/src/mobile-blueprints.ts")
    .replace(/^import \{ http \} from "\.\/api\/http";$/m, "const http = async (url) => globalThis.__bpHttp(url);")
    .replace('from "./mobile-control-plane"', 'from "./mobile-control-plane.mts"');
  assert.ok(!blueprintsSrc.includes("./api/http"), "http import must be stubbed");
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-blueprints-"));
  writeFileSync(path.join(dir, "mobile-time.mts"), timeSrc);
  writeFileSync(path.join(dir, "mobile-control-plane.mts"), controlSrc);
  writeFileSync(path.join(dir, "mobile-blueprints.mts"), blueprintsSrc);
  return import(pathToFileURL(path.join(dir, "mobile-blueprints.mts")).href);
}

const m = await loadKernel();

const STORY = (over = {}) => ({
  id: "S-a",
  blueprint: "mobile-clients",
  blueprintVersion: 5,
  iWant: "在手机上看故事状态",
  status: "ready",
  statusKnown: true,
  statusDeclared: true,
  acceptanceCount: 2,
  roles: ["R-field"],
  ...over,
});

test("normalizeBlueprintStory keeps the declared status and never promotes a missing one", () => {
  const ready = m.normalizeBlueprintStory(STORY());
  assert.deepEqual([ready.status, ready.statusKnown, ready.statusDeclared, ready.acceptanceCount], ["ready", true, true, 2]);

  const bare = m.normalizeBlueprintStory({ id: "S-b", iWant: "没写状态" });
  assert.deepEqual([bare.status, bare.statusKnown, bare.statusDeclared], ["unknown", false, false]);
  assert.equal(bare.acceptanceCount, null, "缺 acceptanceCount 是 null，不是 0");

  const spelled = m.normalizeBlueprintStory({ id: "S-c", status: "VERIFIED" });
  assert.equal(spelled.status, "verified");
  assert.equal(m.normalizeBlueprintStory({}), null, "没有 id 的行不产生故事");
});

test("an explicit empty row set is a real zero, not absent", () => {
  const report = m.normalizeBlueprintReport({ ok: true, blueprints: [], stories: [], summary: { stories: 0, verified: 0, ready: 0, unknown: 0 } });
  assert.equal(report.absent, false);
  assert.deepEqual([report.digest.total, report.digest.verified, report.digest.ready, report.digest.unknown], [0, 0, 0, 0]);
  assert.deepEqual(report.stories, []);
});

test("a payload with neither stories nor blueprints is absent with null numbers", () => {
  for (const payload of [{ ok: true }, { ok: true, blueprints: "nope" }, null]) {
    const report = m.normalizeBlueprintReport(payload);
    assert.equal(report.absent, true, `payload ${JSON.stringify(payload)} 应判缺席`);
    assert.deepEqual([report.digest.total, report.digest.verified, report.digest.unknown], [null, null, null]);
  }
});

test("nested stories expand when the flat list is missing, inheriting the blueprint version", () => {
  const report = m.normalizeBlueprintReport({
    ok: true,
    blueprints: [{ id: "mobile-clients", version: 5, updated: "2026-12-30", storyCount: 2, done: 1, stories: [STORY(), STORY({ id: "S-b", status: "verified" })] }],
  });
  assert.equal(report.stories.length, 2);
  assert.ok(report.stories.every((s) => s.blueprint === "mobile-clients" && s.blueprintVersion === 5));
  assert.deepEqual([report.digest.verified, report.digest.ready, report.digest.total], [1, 1, 2]);
});

test("the server summary wins for totals while status buckets come from the rows", () => {
  const report = m.normalizeBlueprintReport({
    ok: true,
    blueprints: [{ id: "mobile-clients", version: 5 }],
    stories: [STORY(), STORY({ id: "S-b", status: "unknown", statusDeclared: false, statusKnown: false })],
    summary: { stories: 2, verified: 0, ready: 1, unknown: 1 },
  });
  assert.deepEqual([report.digest.total, report.digest.ready, report.digest.unknown], [2, 1, 1]);
  assert.deepEqual(report.digest.byStatus, { ready: 1, unknown: 1 });
});

test("groupStoriesByBlueprint keeps doc order and puts orphan stories last", () => {
  const report = m.normalizeBlueprintReport({
    ok: true,
    blueprints: [{ id: "z-blue", version: 1 }, { id: "a-blue", version: 2 }],
    stories: [STORY({ blueprint: "a-blue" }), STORY({ id: "S-z", blueprint: "z-blue" }), STORY({ id: "S-x", blueprint: "gone" })],
  });
  const groups = m.groupStoriesByBlueprint(report);
  assert.deepEqual(groups.map((g) => [g.doc?.id ?? g.stories[0].blueprint, g.stories.map((s) => s.id)]), [
    ["z-blue", ["S-z"]],
    ["a-blue", ["S-a"]],
    ["gone", ["S-x"]],
  ]);
});

test("fetchBlueprintReport maps 404 to absent and 503 to unavailable", async () => {
  const calls = [];
  globalThis.__bpHttp = async (url) => {
    calls.push(url);
    return { status: globalThis.__bpStatus, ok: globalThis.__bpStatus === 200, json: async () => globalThis.__bpBody };
  };

  globalThis.__bpStatus = 404;
  await assert.rejects(() => m.fetchBlueprintReport(), (e) => e.name === "ControlPlaneAbsentError");

  globalThis.__bpStatus = 503;
  await assert.rejects(() => m.fetchBlueprintReport(), (e) => e.name === "ControlPlaneUnavailableError");

  globalThis.__bpStatus = 200;
  globalThis.__bpBody = { ok: true, blueprints: [{ id: "mobile-clients", version: 5 }], stories: [STORY()], summary: { stories: 1, verified: 0, ready: 1, unknown: 0 } };
  const report = await m.fetchBlueprintReport({ blueprint: "mobile-clients" });
  assert.equal(report.stories.length, 1);
  assert.equal(m.PRODUCT_BLUEPRINTS_ROUTE, "/api/product-blueprints");
  assert.ok(calls.at(-1).startsWith("/api/product-blueprints?blueprint=mobile-clients"));
});

// ── the parity gate's blueprint section ─────────────────────────────────────

const REAL = {
  coreSource: read(MOBILE_BLUEPRINTS_CORE_REL),
  routeSource: read(MOBILE_BLUEPRINTS_ROUTE_REL),
  serverSource: read("server.js"),
  clients: Object.fromEntries(Object.entries(MOBILE_BLUEPRINTS_CLIENTS).map(([c, d]) => [c, read(d.file)])),
};

test("parity gate: the repo's own kernel + route + both phone pages pass", () => {
  const section = evaluateMobileBlueprints(REAL);
  assert.deepEqual(section.problems, []);
  assert.equal(section.ok, true);
  assert.equal(section.schema, "mobile-blueprints-parity/1");
  assert.equal(section.endpoint, MOBILE_BLUEPRINTS_ENDPOINT);
  assert.equal(parseStringConstExpr(REAL.coreSource, "PRODUCT_BLUEPRINTS_ROUTE"), MOBILE_BLUEPRINTS_ENDPOINT);
  assert.deepEqual(Object.keys(section.clients).sort(), ["app", "miniapp"]);
  assert.ok(Object.values(section.clients).every((c) => c.wired));
});

test("parity gate: a page that bakes the endpoint literal or drops statusKnown is named", () => {
  const broken = { ...REAL, clients: { ...REAL.clients, miniapp: REAL.clients.miniapp.replace("statusKnown", "statusGuess") } };
  const section = evaluateMobileBlueprints(broken);
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => p.startsWith("miniapp:") && p.includes("statusKnown")));

  const baked = { ...REAL, clients: { ...REAL.clients, app: `${REAL.clients.app}\nconst x = "${MOBILE_BLUEPRINTS_ENDPOINT}";` } };
  assert.ok(evaluateMobileBlueprints(baked).problems.some((p) => p.includes("端点字面量")));

  // 写方法出现在只读面上、面写了但没挂上 —— 两条各自独立报红。
  const writing = { ...REAL, routeSource: `${REAL.routeSource}\napp.post("/api/product-blueprints", () => {});` };
  assert.ok(evaluateMobileBlueprints(writing).problems.some((p) => p.includes("写方法")));
  assert.ok(evaluateMobileBlueprints({ ...REAL, serverSource: "// nothing" }).problems.some((p) => p.includes("registerProductBlueprintRoutes")));
});

test("parity gate: a phantom /* in JSX text is reported as its own cause, not as a missing marker", () => {
  // 这一轮真的踩到：`product-blueprints/*.yaml` 写进 JSX 文本后，剥离注释把这之后
  // 整段吃掉，所有标记都"消失"，检查却像是页面没写。
  const poisoned = REAL.clients.miniapp.replace("故事写在 product-blueprints 目录的 yaml 里", "故事写在 product-blueprints/*.yaml 里");
  const section = evaluateMobileBlueprints({ ...REAL, clients: { ...REAL.clients, miniapp: poisoned } });
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => p.includes("幽灵块注释")), "应点名幽灵块注释这个真原因");
});
