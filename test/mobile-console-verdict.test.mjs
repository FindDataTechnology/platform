// Pure-rule tests for the viewport gate's console / HTTP error verdicts
// (round 21) and its "a blank page is not a pass" rule.
//
// Contract being pinned: a page that logs an uncaught exception, gets a 4xx/5xx
// from the API it calls, or prints console errors is a FAIL unless the failure
// is a recorded, narrow, reasoned environment exemption. The allowlist itself
// is validated: catch-all patterns and entries without a reason are rejected,
// so "mute the gate" cannot be done by editing the JSON.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONSOLE_ALLOWLIST_SCHEMA,
  classifyConsole,
  evaluatePage,
  isCatchAllPattern,
  isLoopbackBase,
  validateConsoleAllowlist,
} from "../scripts/mobile-viewport-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWLIST_FILE = path.join(ROOT, "scripts", "mobile-console-allowlist.json");
const readAllowlist = () => JSON.parse(readFileSync(ALLOWLIST_FILE, "utf8"));

const okPage = (over = {}) => ({
  viewportWidth: 390,
  scrollWidth: 390,
  overflowPx: 0,
  offenders: [],
  smallTargets: [],
  interactiveCount: 8,
  scripts: [{ url: "http://x/assets/index-abc.js", bytes: 1000 }],
  initialJsBytes: 1000,
  lcp: { ms: 800, element: "h1" },
  backdrop: { color: "rgb(255, 255, 255)" },
  ...over,
});

test("allowlist: the checked-in file is valid and every entry is narrowed to a condition", () => {
  const doc = readAllowlist();
  assert.equal(doc.schema, CONSOLE_ALLOWLIST_SCHEMA);
  assert.deepEqual(validateConsoleAllowlist(doc), []);
  // The api-backed CI lane now boots a real FACET service for /api/abilities,
  // answers POST /api/warm with a single-process 202, and skips the optional
  // zhiyu poll via /api/config.zhiyuEnabled=false — no loopback waiver should
  // be needed for the 11-route gate to stay green.
  assert.equal(doc.entries.length, 0, "checked-in allowlist must stay empty; fix the loopback environment instead of waiving a route");
  for (const e of doc.entries) {
    assert.equal(e.condition, "loopback", `${e.id} 必须限定回环跑法，否则等于对生产也豁免`);
    assert.ok(String(e.review || "").length > 8, `${e.id} 缺 review（什么时候删）`);
  }
});

test("allowlist: catch-all patterns are rejected (a muted gate is not an allowlist)", () => {
  for (const p of [".*", "^.*$", "^", "(?:.*)", "[\\s\\S]*"]) {
    const problems = validateConsoleAllowlist({
      schema: CONSOLE_ALLOWLIST_SCHEMA,
      entries: [{ id: "x", kind: "console", pattern: p, reason: "这条想豁免一切", condition: "loopback" }],
    });
    assert.ok(
      problems.some((x) => x.includes("通配")),
      `pattern ${JSON.stringify(p)} 应被拒：${problems.join(" ; ")}`,
    );
  }
  // 空 pattern 走的是「缺 pattern」，同样是拒
  const empty = validateConsoleAllowlist({
    schema: CONSOLE_ALLOWLIST_SCHEMA,
    entries: [{ id: "x", kind: "console", pattern: "  ", reason: "这条想豁免一切", condition: "loopback" }],
  });
  assert.ok(empty.some((x) => x.includes("缺 pattern")), empty.join(" ; "));
  assert.equal(isCatchAllPattern(".*"), true);
  assert.equal(isCatchAllPattern("^404 GET /api/projects$"), false);
});

test("allowlist: missing id / reason / bad kind / unscoped resource class are rejected", () => {
  const doc = (e) => ({ schema: CONSOLE_ALLOWLIST_SCHEMA, entries: [e] });
  assert.ok(validateConsoleAllowlist(doc({ kind: "console", pattern: "^abc$", reason: "写清了原因的条目" })).some((p) => p.includes("缺 id")));
  assert.ok(
    validateConsoleAllowlist(doc({ id: "a", kind: "console", pattern: "^abc$", reason: "短" })).some((p) => p.includes("reason")),
  );
  assert.ok(
    validateConsoleAllowlist(doc({ id: "a", kind: "network", pattern: "^abc$", reason: "写清了原因的条目" })).some((p) =>
      p.includes("kind"),
    ),
  );
  // 「笼统豁免 Failed to load resource 整类」被拒，要豁免就按 HTTP 状态登记
  const vague = validateConsoleAllowlist(
    doc({ id: "a", kind: "console", pattern: "^Failed to load resource", reason: "想一条豁免所有加载失败" }),
  );
  assert.ok(vague.some((p) => p.includes("Failed to load resource")), vague.join(" ; "));
  // 按状态豁免是可以的
  const specific = validateConsoleAllowlist(
    doc({ id: "b", kind: "console", pattern: "^Failed to load resource: the server responded with a status of 404", reason: "旧实例缺路由造成的 404 回声" }),
  );
  assert.deepEqual(specific, []);
  // 重复 id 与坏 condition
  const dup = validateConsoleAllowlist({
    schema: CONSOLE_ALLOWLIST_SCHEMA,
    entries: [
      { id: "a", kind: "console", pattern: "^x$", reason: "写清了原因的条目", condition: "sometimes" },
      { id: "a", kind: "console", pattern: "^y$", reason: "写清了原因的条目" },
    ],
  });
  assert.ok(dup.some((p) => p.includes("condition")));
  assert.ok(dup.some((p) => p.includes("id 重复")));
});

test("isLoopbackBase: only loopback hosts are loopback", () => {
  assert.equal(isLoopbackBase("http://127.0.0.1:4180"), true);
  assert.equal(isLoopbackBase("http://localhost:4173"), true);
  assert.equal(isLoopbackBase("https://pages.finddatatech.cloud"), false);
});

test("console verdict: an uncaught exception is always a violation, allowlist or not", () => {
  const r = classifyConsole({
    pageErrors: ["TypeError: Cannot read properties of undefined (reading 'x')"],
    allowlist: [{ id: "any", kind: "console", pattern: "^TypeError", reason: "故意写一条想豁免异常的" }],
  });
  assert.equal(r.violations.length, 1);
  assert.equal(r.violations[0].kind, "page-error");
});

test("console verdict: 5xx never passes; 4xx passes only via a matching entry whose condition holds", () => {
  const allow = [
    { id: "old-404", kind: "http", pattern: "^404 GET /api/projects$", condition: "loopback", reason: "旧实例缺路由" },
  ];
  const loop = classifyConsole({ httpErrors: [{ status: 502, method: "GET", path: "/api/x" }], allowlist: allow, loopback: true });
  assert.equal(loop.violations[0].kind, "http-5xx");

  const noEntry = classifyConsole({ httpErrors: [{ status: 404, method: "GET", path: "/api/projects" }], allowlist: [], loopback: true });
  assert.equal(noEntry.violations[0].kind, "http-4xx");

  const hit = classifyConsole({
    httpErrors: [{ status: 404, method: "GET", path: "/api/projects" }],
    allowlist: allow,
    loopback: true,
  });
  assert.equal(hit.violations.length, 0);
  assert.deepEqual(hit.usedEntries, ["old-404"]);

  // 同一条豁免，对非回环（生产域名）跑法不生效 → 仍然是违规
  const prod = classifyConsole({
    httpErrors: [{ status: 404, method: "GET", path: "/api/projects" }],
    allowlist: allow,
    loopback: false,
  });
  assert.equal(prod.violations[0].kind, "http-4xx");
});

test("console verdict: echoes are separated from exemptions", () => {
  // 4xx 的浏览器回声：只有确实有已豁免的 4xx 才按回声放过
  const withExempt = classifyConsole({
    httpErrors: [{ status: 404, method: "GET", path: "/api/projects" }],
    allowlist: [{ id: "old-404", kind: "http", pattern: "^404 GET /api/projects$", condition: "loopback", reason: "旧实例缺路由" }],
    consoleErrors: ["Failed to load resource: the server responded with a status of 404 (Not Found)"],
    loopback: true,
  });
  assert.equal(withExempt.violations.length, 0);
  assert.ok(withExempt.exempted.some((e) => e.rule === "echo-of-exempt-http"));

  const withoutExempt = classifyConsole({
    consoleErrors: ["Failed to load resource: the server responded with a status of 404 (Not Found)"],
    loopback: true,
  });
  assert.equal(withoutExempt.violations[0].kind, "console-error");

  // 门自己拦的第三方请求：ERR_FAILED / 点了名的 CORS 文案 记在被拦回声里；不拦外部时必须判红
  const blocked = classifyConsole({
    consoleErrors: [
      "Failed to load resource: net::ERR_FAILED",
      "Access to fetch at 'https://wanxing.finddatatech.cloud/api/x' from origin 'http://127.0.0.1:4180' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header",
    ],
    blockedExternals: ["https://wanxing.finddatatech.cloud/copilot.js", "https://wanxing.finddatatech.cloud/api/x"],
    blockExternal: true,
  });
  assert.equal(blocked.violations.length, 0);
  assert.equal(blocked.exempted.filter((e) => e.rule === "echo-of-blocked-external").length, 2);

  const allowed = classifyConsole({
    consoleErrors: ["Failed to load resource: net::ERR_FAILED"],
    blockedExternals: ["https://wanxing.finddatatech.cloud/copilot.js"],
    blockExternal: false,
  });
  assert.equal(allowed.violations[0].kind, "console-error");
});

const wsAllowEntry = {
  id: "loopback-ws-root-200",
  kind: "console",
  condition: "loopback",
  pattern: "^WebSocket connection to 'ws://127\\.0\\.0\\.1:\\d+/' failed: Error during WebSocket handshake: Unexpected response code: 200$",
  reason: "合成用例：验证回环 WS 握手 200 回声可由窄条目豁免（真清单保持为空）",
  review: "仅测试内使用，不对真的 checked-in 清单放行",
};

test("console verdict: WebSocket handshake failure is a violation unless a loopback entry matches it", () => {
  const text = "WebSocket connection to 'ws://127.0.0.1:4180/' failed: Error during WebSocket handshake: Unexpected response code: 200";
  const allow = [wsAllowEntry];
  const loop = classifyConsole({ consoleErrors: [text], allowlist: allow, loopback: true });
  assert.equal(loop.violations.length, 0);
  assert.deepEqual(loop.usedEntries, ["loopback-ws-root-200"]);
  const prod = classifyConsole({ consoleErrors: [text], allowlist: allow, loopback: false });
  assert.equal(prod.violations[0].kind, "console-error");
});

test("evaluatePage: a rendered page with an exempted loopback console error passes; the same page without the allowlist fails", () => {
  const measurement = okPage({
    consoleErrors: 1,
    consoleErrorTexts: ["WebSocket connection to 'ws://127.0.0.1:4180/' failed: Error during WebSocket handshake: Unexpected response code: 200"],
    httpErrors: [],
    pageErrors: [],
    blockedExternals: [],
  });
  const strict = evaluatePage({ url: "http://127.0.0.1:4180/", measurement, scheme: "light", consoleAllowlist: [], loopback: true });
  assert.equal(strict.ok, false);
  assert.ok(strict.violations.some((v) => v.kind === "console-error"));

  const allowed = evaluatePage({
    url: "http://127.0.0.1:4180/",
    measurement,
    scheme: "light",
    consoleAllowlist: [wsAllowEntry],
    loopback: true,
  });
  assert.equal(allowed.ok, true, allowed.violations.map((v) => v.message).join(" ; "));
  assert.equal(allowed.metrics.consoleExempted, 1);
});

test("evaluatePage: a page with zero interactive controls is a violation (blank page is not a pass)", () => {
  const blank = evaluatePage({
    url: "http://127.0.0.1:4180/inbox",
    measurement: okPage({ interactiveCount: 0, h1: "" }),
    scheme: "light",
    loopback: true,
    consoleAllowlist: readAllowlist().entries,
  });
  assert.equal(blank.ok, false);
  assert.ok(blank.violations.some((v) => v.kind === "no-interactive"), blank.violations.map((v) => v.kind).join(","));
});
