import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectDoctorReport, formatReport, parseArgs, runCli, ROOT_DIR } from "./ciyuan-doctor.mjs";

const NOW = "2026-12-29T06:30:00.000Z";
const CHECK_IDS = ["health", "admin_read", "endpoint_consistency", "mcp_binding", "mcp_channel", "local_recipe", "local_ports", "gaps"];

function layerWith({ doctorChecks, tools } = {}) {
  const checks =
    doctorChecks ||
    CHECK_IDS.map((id) => ({ id, label: id, status: "pass", detail: "ok", fix: null }));
  return {
    status: "ok",
    gaps: [],
    details: {
      mcpBinding: { bound: true, servers: ["ciyuan-admin"], tools: (tools || ["ciyuan_get_dashboard", "ciyuan_get_ops_overview", "ciyuan_list_groups", "ciyuan_list_accounts", "ciyuan_get_runtime_status", "ciyuan_get_doctor"]).map((name) => ({ name, server: "ciyuan-admin" })) },
      doctor: {
        status: "ok",
        checkedAt: NOW,
        summary: { total: checks.length, pass: checks.filter((c) => c.status === "pass").length, warn: checks.filter((c) => c.status === "warn").length, fail: 0, skip: 0 },
        checks,
      },
    },
  };
}

function mockFetch(body, { status = 200, ok = status >= 200 && status < 300 } = {}) {
  return async (url, opts) => {
    assert.equal(String(url), "http://facet.test/api/infra/ciyuan/summary");
    assert.ok(opts?.signal);
    return { ok, status, json: async () => body };
  };
}

test("parseArgs reads env defaults and CLI overrides", () => {
  const defaults = parseArgs([], { FACET_URL: "http://127.0.0.1:3155/", FACET_TOKEN: "tok" });
  assert.equal(defaults.facetUrl, "http://127.0.0.1:3155");
  assert.equal(defaults.token, "tok");
  assert.equal(defaults.json, false);
  assert.equal(defaults.timeoutMs, 8000);
  const custom = parseArgs(["--facet-url", "http://x/", "--json", "--timeout", "1500", "--token", "abc"], {});
  assert.deepEqual(custom, { facetUrl: "http://x", token: "abc", json: true, timeoutMs: 1500, help: false });
  assert.throws(() => parseArgs(["--bogus"], {}), /unknown argument/);
});

test("collectDoctorReport merges FACET doctor with pack manifest self-check", async () => {
  const report = await collectDoctorReport({ facetUrl: "http://facet.test", fetchImpl: mockFetch({ ok: true, layer: layerWith(), generatedAt: NOW }) });
  assert.equal(report.doctor.status, "ok");
  assert.equal(report.doctor.summary.total, 9);
  assert.equal(report.doctor.summary.fail, 0);
  const pack = report.doctor.checks.find((c) => c.id === "pack_manifest");
  assert.equal(pack.status, "pass");
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "packs", "ciyuan", "manifest.json"), "utf8"));
  assert.match(pack.detail, new RegExp(`ciyuan v${manifest.version}`));
  assert.equal(report.pack.version, manifest.version);
  assert.match(formatReport(report), /整体：通过（ok）/);
});

test("collectDoctorReport flags outdated manifest and missing snapshot tools", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-doctor-"));
  try {
    fs.mkdirSync(path.join(tmp, "packs", "ciyuan"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "packs", "ciyuan", "manifest.json"),
      JSON.stringify({
        id: "ciyuan",
        version: "0.1.0",
        skills: [{ name: "ciyuan-admin" }],
        mcpServers: [{ allowTools: ["ciyuan_get_dashboard"] }],
        dashboards: [{ files: { "web/index.html": "<html>Pack 0.1.0</html>" } }],
      }),
    );
    const layer = layerWith({ tools: ["ciyuan_get_dashboard"] });
    const report = await collectDoctorReport({ facetUrl: "http://facet.test", fetchImpl: mockFetch({ ok: true, layer }), rootDir: tmp });
    const pack = report.doctor.checks.find((c) => c.id === "pack_manifest");
    assert.equal(pack.status, "fail");
    assert.match(pack.fix, /ciyuan-local-deploy/);
    assert.match(pack.fix, /ciyuan_get_runtime_status/);
    assert.match(pack.fix, /ciyuan_get_doctor/);
    assert.equal(report.doctor.status, "fail");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("collectDoctorReport rejects old snapshots and HTTP errors", async () => {
  await assert.rejects(
    () => collectDoctorReport({ facetUrl: "http://facet.test", fetchImpl: mockFetch({ ok: true, layer: { status: "ok", details: {} } }) }),
    /details\.doctor/,
  );
  await assert.rejects(
    () => collectDoctorReport({ facetUrl: "http://facet.test", fetchImpl: mockFetch({}, { status: 503 }) }),
    /HTTP 503/,
  );
});

test("runCli emits JSON, maps exit codes and prints help", async () => {
  const out = [];
  const err = [];
  const io = {
    env: {},
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    fetchImpl: mockFetch({ ok: true, layer: layerWith() }),
  };
  const ok = await runCli(["--facet-url", "http://facet.test", "--json"], io);
  assert.equal(ok, 0);
  assert.equal(JSON.parse(out.join("\n")).doctor.status, "ok");

  const failLayer = layerWith({
    doctorChecks: CHECK_IDS.map((id) => ({ id, label: id, status: id === "health" ? "fail" : "pass", detail: "x", fix: id === "health" ? "fix it" : null })),
  });
  const fail = await runCli(["--facet-url", "http://facet.test"], { ...io, stdout: () => {}, fetchImpl: mockFetch({ ok: true, layer: failLayer }) });
  assert.equal(fail, 1);
  assert.equal(await runCli(["--facet-url", "http://facet.test"], { ...io, fetchImpl: mockFetch({}, { status: 500 }) }), 2);
  assert.equal(await runCli(["--bogus"], { ...io }), 2);
  assert.ok(err.length >= 2);
  const helpOut = [];
  assert.equal(await runCli(["--help"], { env: {}, stdout: (s) => helpOut.push(s), stderr: () => {} }), 0);
  assert.match(helpOut.join("\n"), /用法：node scripts\/ciyuan-doctor\.mjs/);
});