import test from "node:test";
import assert from "node:assert/strict";
import {
  PARITY_TRANSPORTS,
  buildParityReport,
  compareAbilityMounts,
  diffToolSurfaces,
  normalizeToolSurface,
  validateParityVariance,
} from "./ability-parity.js";

const mount = (over = {}) => ({
  digest: "sha256:aaaa",
  contract: { input: "query", output: "rows", boundary: "只读" },
  toolSurface: [
    { name: "legal", tools: ["search", "verify"] },
    { name: "storage", tools: ["read"] },
  ],
  promptSegment: "先核验效力，再给结论。\n不要臆造案号。",
  scenarioStructure: ["确认范围", "检索", "核验", "出结论"],
  ...over,
});

const host = (over = {}) => ({ id: "wanxing-pool", kernelVersion: "2.1.0", transport: "http", mount: mount(), ...over });

test("compareAbilityMounts treats the five semantic fields as byte-equal, ignoring field order", () => {
  const left = mount();
  const right = mount({
    contract: { boundary: "只读", output: "rows", input: "query" },
    toolSurface: [
      { name: "storage", tools: ["read"] },
      { name: "legal", tools: ["verify", "search"] },
    ],
  });
  assert.deepEqual(compareAbilityMounts(left, right), { same: true, diffs: [] });
});

test("compareAbilityMounts normalizes CRLF and surrounding whitespace in prompt segments", () => {
  const r = compareAbilityMounts(mount(), mount({ promptSegment: "  先核验效力，再给结论。\r\n不要臆造案号。  " }));
  assert.equal(r.same, true);
});

test("compareAbilityMounts localizes a tool-surface drift to server and tool", () => {
  const r = compareAbilityMounts(mount(), mount({ toolSurface: [{ name: "legal", tools: ["search"] }, { name: "storage", tools: ["read"] }] }));
  assert.equal(r.same, false);
  assert.deepEqual(r.diffs, [{ field: "toolSurface", server: "legal", tool: "verify", reason: "tool-missing-in-right" }]);
});

test("diffToolSurfaces reports a whole server that only exists on one side", () => {
  const diffs = diffToolSurfaces(mount().toolSurface, [{ name: "legal", tools: ["search", "verify"] }]);
  assert.deepEqual(diffs, [{ server: "storage", tool: null, reason: "server-missing-in-right" }]);
});

test("normalizeToolSurface dedupes and sorts", () => {
  assert.deepEqual(normalizeToolSurface([{ name: "b", tools: ["y", "x", "x"] }, { name: "a", tools: [] }]), [
    { name: "a", tools: [] },
    { name: "b", tools: ["x", "y"] },
  ]);
});

test("validateParityVariance refuses to let enhancement claim a semantic field", () => {
  const r = validateParityVariance({ transport: "http", enhancement: [{ field: "toolSurface", note: "多一个工具" }] });
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].code, "PARITY_ENHANCEMENT_SEMANTIC");
});

test("validateParityVariance accepts declared quality enhancements and known transports", () => {
  assert.equal(PARITY_TRANSPORTS.includes("http"), true);
  assert.equal(validateParityVariance({ transport: "http-stream", enhancement: [{ field: "latency", note: "warm 池命中 200ms" }] }).ok, true);
  assert.equal(validateParityVariance({ transport: "carrier-pigeon" }).errors[0].code, "PARITY_TRANSPORT_UNKNOWN");
});

test("buildParityReport passes when every host matches the baseline", () => {
  const report = buildParityReport({
    baseline: { kernelVersion: "2.1.0", mount: mount() },
    hosts: [host(), host({ id: "local-cell", transport: "stdio", enhancement: [{ field: "latency", note: "本机 stdio 更低" }] })],
  });
  assert.equal(report.verdict, "parity");
  assert.equal(report.errors.length, 0);
  assert.deepEqual(report.hosts.map((h) => h.status), ["parity", "parity"]);
});

test("buildParityReport blocks on kernel-version skew before comparing semantics", () => {
  const report = buildParityReport({
    baseline: { kernelVersion: "2.1.0", mount: mount() },
    hosts: [host({ kernelVersion: "2.2.0" })],
  });
  assert.equal(report.verdict, "blocked");
  assert.equal(report.hosts[0].reason, "kernel-version-mismatch");
  assert.deepEqual(report.hosts[0].kernelVersion, { baseline: "2.1.0", host: "2.2.0" });
  assert.equal(report.hosts[0].diffs.length, 0);
});

test("buildParityReport blocks the whole bundle when one host drifts", () => {
  const report = buildParityReport({
    baseline: { kernelVersion: "2.1.0", mount: mount() },
    hosts: [host(), host({ id: "local-cell", mount: mount({ scenarioStructure: ["确认范围", "检索", "出结论"] }) })],
  });
  assert.equal(report.verdict, "blocked");
  assert.equal(report.hosts[1].status, "blocked");
  assert.deepEqual(report.hosts[1].diffs, [{ field: "scenarioStructure", reason: "value-mismatch" }]);
});

test("buildParityReport blocks when the baseline mount is missing", () => {
  const report = buildParityReport({ baseline: { kernelVersion: "2.1.0" }, hosts: [host()] });
  assert.equal(report.verdict, "blocked");
  assert.equal(report.errors[0].code, "PARITY_BASELINE_MISSING");
});

test("buildParityReport carries a bad variance declaration into errors with the host id", () => {
  const report = buildParityReport({
    baseline: { kernelVersion: "2.1.0", mount: mount() },
    hosts: [host({ enhancement: [{ field: "digest" }] })],
  });
  assert.equal(report.verdict, "blocked");
  assert.equal(report.errors[0].code, "PARITY_ENHANCEMENT_SEMANTIC");
  assert.equal(report.errors[0].host, "wanxing-pool");
});
