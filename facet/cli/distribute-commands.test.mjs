import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { distributeMain } from "./distribute-commands.mjs";

async function invoke(argv) {
  const out = [];
  const err = [];
  const code = await distributeMain(argv, {
    log: (line) => out.push(String(line)),
    logError: (line) => err.push(String(line)),
  });
  const parse = (lines) =>
    lines.map((line) => {
      try { return JSON.parse(line); } catch { return line; }
    });
  return { code, out: parse(out), err: parse(err) };
}

function fixturePack() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `facet-distribute-${process.pid}-`));
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({
      name: "模型训练工作台",
      version: "1.0.0",
      description: "测试用 pack 分发",
      skills: [{ name: "demo", description: "演示", content: "# demo" }],
      dashboards: [{ id: "board", title: "看板", entry: "web/index.html", files: { "web/index.html": "<h1>board</h1>" } }],
    }),
  );
  return dir;
}

test("distribute writes bundle and release.json; json summary stays machine-readable", async () => {
  const packDir = fixturePack();
  const outDir = path.join(packDir, "out");
  const r = await invoke([
    packDir,
    "--out",
    outDir,
    "--pack-id",
    "pack-test-1",
    "--targets",
    "workbuddy,wechat,doubao",
    "--public-url",
    "https://share.example.test/demo.html",
    "--now",
    "2027-01-01T00:00:00.000Z",
    "--json",
  ]);
  assert.equal(r.code, 0);
  assert.equal(r.err.length, 0);
  assert.equal(r.out.length, 1);
  const summary = r.out[0];
  assert.equal(summary.ok, true);
  assert.equal(summary.pack.id, "pack-test-1");
  assert.equal(summary.share.publicUrl, "https://share.example.test/demo.html");
  assert.ok(summary.files.includes("index.html"));
  assert.ok(summary.files.includes("release.json"));
  assert.ok(fs.existsSync(path.join(outDir, "index.html")));
  assert.ok(fs.existsSync(path.join(outDir, "qr.svg")));
  assert.ok(fs.existsSync(path.join(outDir, "release.json")));
  const release = JSON.parse(fs.readFileSync(path.join(outDir, "release.json"), "utf8"));
  assert.equal(release.schema, "pack-distribution-plan/1");
  assert.equal(release.share.publicUrl, "https://share.example.test/demo.html");
  assert.ok(release.artifacts.some((a) => a.path === "index.html"));
  assert.ok(!release.artifacts.some((a) => a.path === "release.json"));
});

test("distribute --dry-run plans without writing", async () => {
  const packDir = fixturePack();
  const outDir = path.join(packDir, "dry-out");
  const r = await invoke([packDir, "--out", outDir, "--targets", "codex", "--dry-run", "--json"]);
  assert.equal(r.code, 0);
  assert.equal(r.out[0].dryRun, true);
  assert.equal(fs.existsSync(outDir), false);
});

test("distribute rejects missing path and invalid public url with structured errors", async () => {
  let r = await invoke(["/definitely/not/a/pack", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(r.out[0].ok, false);
  assert.equal(r.out[0].error.code, "distribute_failed");

  const packDir = fixturePack();
  r = await invoke([packDir, "--public-url", "not-a-url", "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.out[0].error.message, /--public-url must be a valid URL/);
});

test("distribute --help prints usage", async () => {
  const r = await invoke(["--help"]);
  assert.equal(r.code, 0);
  assert.match(r.out[0], /usage: facet distribute/);
});
