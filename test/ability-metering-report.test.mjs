// ability-metering-report CLI：真实读 JSONL 文件复算（A10 去重 / A11 云-本地效率账）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "ability-metering-report.mjs");

const sample = (traceId, durationMs = 1200) => ({
  traceId,
  tenant: "tenant-a",
  subject: "metering@example.com",
  abilityId: "phone-farm",
  version: "1.2.0",
  digest: "sha256:phone1",
  tool: "tap",
  mode: "cloud",
  residency: "on-demand",
  status: "ok",
  durationMs,
  bytesIn: 10,
  bytesOut: 2048,
  warmHit: true,
});

function runReport(lines, extraArgs = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ability-metering-report-"));
  const file = path.join(dir, "samples.jsonl");
  try {
    fs.writeFileSync(file, `${lines.join("\n")}\n`);
    return spawnSync(process.execPath, [SCRIPT, file, "--json", ...extraArgs], { cwd: ROOT, encoding: "utf8" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("A10 含 trace 重放的 JSONL 文件出 deduped=1", () => {
  const lines = [
    JSON.stringify(sample("t-1")),
    JSON.stringify(sample("t-2", 800)),
    JSON.stringify(sample("t-1")),
  ];
  const res = runReport(lines);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const out = JSON.parse(res.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.report.deduped, 1);
  assert.equal(out.report.totals.calls, 2);
  assert.equal(out.report.totals.durationMs, 2000);
  assert.deepEqual(out.rejected, []);
});

test("A11 云侧 vs 本机常驻资源账输出 U/h/R，R=360", () => {
  const cloud = { provisionedUnits: 120, unit: "slot-second", source: "pool" };
  const local = { provisionedUnits: 43200, unit: "slot-second", source: "always-on" };
  const res = runReport(
    [JSON.stringify(sample("t-1")), JSON.stringify(sample("t-2", 800)), JSON.stringify(sample("t-1"))],
    ["--cloud", JSON.stringify(cloud), "--local", JSON.stringify(local)],
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const out = JSON.parse(res.stdout);
  assert.equal(out.efficiency.ok, true);
  assert.equal(out.efficiency.metrics.R, 360);
  assert.equal(out.efficiency.metrics.U, Number((2 / 120).toFixed(4)));
  assert.equal(out.efficiency.metrics.h, 1);
  assert.equal(out.efficiency.metrics.inputs.localResource, 43200);
  assert.equal(out.efficiency.metrics.inputs.cloudResource, 120);
});
