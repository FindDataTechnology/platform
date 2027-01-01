import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { distributeMain } from "./distribute-commands.mjs";

async function invoke(argv, deps = {}) {
  const out = [];
  const err = [];
  const code = await distributeMain(argv, {
    log: (line) => out.push(String(line)),
    logError: (line) => err.push(String(line)),
    ...deps,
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

function fakeFdPages(packDir) {
  const script = path.join(packDir, "fake-fd-pages.mjs");
  const log = path.join(packDir, "fake-fd-pages.log");
  fs.writeFileSync(
    script,
    `import fs from "node:fs";
const args = process.argv.slice(2);
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
const cmd = args[0];
if (cmd === "preflight") {
  if (process.env.FAKE_FAIL === "preflight") {
    console.log(JSON.stringify({ ok: false, errors: [{ code: "content_blocked", message: "blocked for test" }], warnings: [], summary: { fileCount: 1 }, securityScan: { status: "blocked" } }));
  } else {
    console.log(JSON.stringify({ ok: true, errors: [], warnings: [], summary: { fileCount: 3 }, securityScan: { status: "clean" } }));
  }
} else if (cmd === "publish") {
  console.log(JSON.stringify({ site: { id: "sit_test_1", currentVersion: 1 }, share: { id: "sh_test_1", slug: "slug-test", url: "https://pages.example.test/p/slug-test/" } }));
} else if (cmd === "shares") {
  console.log(JSON.stringify({ shares: [{ id: "sh_test_1", slug: "slug-test", url: "https://pages.example.test/p/slug-test/", status: "active" }], total: 1 }));
} else if (cmd === "version" && args[1] === "upload") {
  console.log(JSON.stringify({ version: { version: 2 }, activated: true }));
} else {
  console.error(JSON.stringify({ error: { code: "unexpected", message: "unexpected args: " + args.join(" ") } }));
  process.exit(1);
}
`,
  );
  return { script, log, env: { ...process.env, FD_PAGES_CLI: script, FAKE_LOG: log } };
}

test("distribute --publish fd-pages publishes, rebuilds with real url, uploads final version", async () => {
  const packDir = fixturePack();
  const outDir = path.join(packDir, "published");
  const fake = fakeFdPages(packDir);
  const r = await invoke(
    [packDir, "--out", outDir, "--pack-id", "pack-test-1", "--targets", "workbuddy", "--publish", "fd-pages", "--slug", "slug-test", "--now", "2027-01-01T00:00:00.000Z", "--json"],
    { env: fake.env },
  );
  assert.equal(r.code, 0, JSON.stringify(r.out));
  const summary = r.out[0];
  assert.equal(summary.publish.publicUrl, "https://pages.example.test/p/slug-test/");
  assert.equal(summary.publish.qrUrl, "https://pages.example.test/p/slug-test/qr.svg");
  assert.equal(summary.publish.siteId, "sit_test_1");
  assert.equal(summary.publish.shareId, "sh_test_1");
  assert.equal(summary.publish.version, 2);
  assert.equal(summary.share.publicUrl, "https://pages.example.test/p/slug-test/");
  const fd = summary.targets.find((t) => t.id === "fd-pages");
  assert.equal(fd.status, "published");
  assert.equal(fd.mode, "auto");
  assert.equal(fd.version, 2);

  const html = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
  assert.match(html, /https:\/\/pages\.example\.test\/p\/slug-test\//);
  assert.match(html, /data:image\/svg\+xml;base64,/);
  const release = JSON.parse(fs.readFileSync(path.join(outDir, "release.json"), "utf8"));
  assert.equal(release.share.publicUrl, "https://pages.example.test/p/slug-test/");
  assert.equal(release.publish.siteId, "sit_test_1");
  assert.equal(release.targets.find((t) => t.id === "fd-pages").status, "published");
  assert.equal(release.targets.find((t) => t.id === "workbuddy").status, "ready");
  assert.ok(fs.existsSync(path.join(outDir, "qr.svg")));

  const calls = fs.readFileSync(fake.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls.map((c) => c[0]), ["preflight", "publish", "version"]);
  assert.equal(calls[2][1], "upload");
  assert.ok(calls[2].includes("sit_test_1"));
  assert.ok(!JSON.stringify(summary).includes("PAGES_API_TOKEN"));
});

test("distribute --publish fd-pages --site-id reuses existing site share", async () => {
  const packDir = fixturePack();
  const outDir = path.join(packDir, "published-reuse");
  const fake = fakeFdPages(packDir);
  const r = await invoke([packDir, "--out", outDir, "--pack-id", "pack-test-1", "--publish", "fd-pages", "--site-id", "sit_test_1", "--json"], { env: fake.env });
  assert.equal(r.code, 0, JSON.stringify(r.out));
  assert.equal(r.out[0].publish.siteId, "sit_test_1");
  assert.equal(r.out[0].publish.publicUrl, "https://pages.example.test/p/slug-test/");
  const calls = fs.readFileSync(fake.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls.map((c) => c[0]), ["preflight", "shares", "version"]);
});

test("distribute --publish fd-pages reports preflight failure without marking published", async () => {
  const packDir = fixturePack();
  const outDir = path.join(packDir, "published-blocked");
  const fake = fakeFdPages(packDir);
  const r = await invoke([packDir, "--out", outDir, "--pack-id", "pack-test-1", "--publish", "fd-pages", "--json"], {
    env: { ...fake.env, FAKE_FAIL: "preflight" },
  });
  assert.equal(r.code, 1);
  assert.equal(r.out[0].ok, false);
  assert.equal(r.out[0].error.code, "fd_pages_preflight_failed");
  assert.match(r.out[0].error.message, /content_blocked/);
  assert.ok(fs.existsSync(path.join(outDir, "release.json")));
  const release = JSON.parse(fs.readFileSync(path.join(outDir, "release.json"), "utf8"));
  assert.equal(release.targets.find((t) => t.id === "fd-pages").status, "ready");
});

test("distribute rejects combining --publish fd-pages with --public-url", async () => {
  const packDir = fixturePack();
  const r = await invoke([packDir, "--publish", "fd-pages", "--public-url", "https://example.test/p/", "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.out[0].error.message, /cannot be combined/);
});
