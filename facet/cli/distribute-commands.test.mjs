import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { distributeMain } from "./distribute-commands.mjs";
import { fdPagesRevokeShare } from "../../lib/fd-pages-publisher.js";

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
  console.log(JSON.stringify({ site: { id: "sit_test_1", currentVersion: 1 }, share: { id: "sh_test_1", slug: "slug-test", url: "https://pages.example.test/p/slug-test/", expiresAt: "2027-02-01T00:00:00.000Z" } }));
} else if (cmd === "shares") {
  const statusIdx = args.indexOf("--status");
  const status = statusIdx >= 0 ? args[statusIdx + 1] : null;
  if (status === "revoked" && process.env.FAKE_REVOKE_MODE === "already") {
    console.log(JSON.stringify({ shares: [{ id: "sh_test_1", slug: "slug-test", status: "revoked" }], total: 1 }));
  } else {
    console.log(JSON.stringify({ shares: [{ id: "sh_test_1", slug: "slug-test", url: "https://pages.example.test/p/slug-test/", status: "active", expiresAt: "2027-02-01T00:00:00.000Z" }], total: 1 }));
  }
} else if (cmd === "revoke") {
  if (process.env.FAKE_REVOKE_MODE === "already") {
    console.error(JSON.stringify({ error: { code: "share_not_found", message: "active share not found" } }));
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, share: { id: args[2], status: "revoked" } }));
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
  assert.equal(summary.publish.expiresAt, "2027-02-01T00:00:00.000Z");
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
  assert.equal(release.publish.expiresAt, "2027-02-01T00:00:00.000Z");
  assert.equal(release.targets.find((t) => t.id === "fd-pages").status, "published");
  assert.equal(release.targets.find((t) => t.id === "workbuddy").status, "ready");
  assert.ok(fs.existsSync(path.join(outDir, "qr.svg")));

  const calls = fs.readFileSync(fake.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls.map((c) => c[0]), ["preflight", "publish", "version"]);
  assert.equal(calls[2][1], "upload");
  assert.ok(calls[2].includes("sit_test_1"));
  assert.ok(!JSON.stringify(summary).includes("PAGES_API_TOKEN"));
});

test("distribute --publish fd-pages --telemetry embeds an opt-in no-cookie beacon and rejects non-fd-pages telemetry", async () => {
  const packDir = fixturePack();
  const outDir = path.join(packDir, "published-telemetry");
  const fake = fakeFdPages(packDir);
  const r = await invoke(
    [packDir, "--out", outDir, "--pack-id", "pack-test-1", "--publish", "fd-pages", "--telemetry", "--telemetry-endpoint", "https://facet.example.test/api/pack-distribute/events", "--now", "2027-01-01T00:00:00.000Z", "--json"],
    { env: fake.env },
  );
  assert.equal(r.code, 0, JSON.stringify(r.out));
  const summary = r.out[0];
  assert.equal(summary.telemetry.enabled, true);
  assert.equal(summary.telemetry.cookies, false);
  assert.equal(summary.telemetry.endpoint, "https://facet.example.test/api/pack-distribute/events");
  assert.deepEqual(summary.telemetry.events, ["view", "qr_click", "copy_command"]);

  const html = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
  assert.match(html, /"siteId":"sit_test_1"/);
  assert.match(html, /"shareId":"sh_test_1"/);
  assert.match(html, /"endpoint":"https:\/\/facet\.example\.test\/api\/pack-distribute\/events"/);
  assert.match(html, /sendBeacon/);
  assert.match(html, /send\("view"\)/);
  assert.match(html, /copy_command/);
  assert.match(html, /qr_click/);
  assert.match(html, /无 Cookie 访问统计/);
  assert.doesNotMatch(html, /页面为静态快照，不自动采集访问数据/);

  const release = JSON.parse(fs.readFileSync(path.join(outDir, "release.json"), "utf8"));
  assert.equal(release.telemetry.enabled, true);
  assert.equal(release.telemetry.cookies, false);
  assert.ok(release.guardrails.some((g) => /不使用 Cookie/.test(g)));

  const noTelemetryDir = path.join(packDir, "published-no-telemetry");
  const r2 = await invoke([packDir, "--out", noTelemetryDir, "--pack-id", "pack-test-1", "--publish", "fd-pages", "--json"], { env: fake.env });
  assert.equal(r2.code, 0, JSON.stringify(r2.out));
  assert.equal(r2.out[0].telemetry, null);
  const plainHtml = fs.readFileSync(path.join(noTelemetryDir, "index.html"), "utf8");
  assert.match(plainHtml, /页面为静态快照，不自动采集访问数据/);
  assert.doesNotMatch(plainHtml, /sendBeacon/);

  const r3 = await invoke([packDir, "--out", path.join(packDir, "bad-telemetry"), "--telemetry", "--json"]);
  assert.equal(r3.code, 1);
  assert.match(r3.out[0].error.message, /--telemetry requires --publish fd-pages/);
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

test("distribute --publish fd-pages --record writes a release ledger record", async () => {
  const { createMemoryPackDistributionReleaseStore } = await import("../../lib/pack-distribution-release-store.js");
  const store = createMemoryPackDistributionReleaseStore();
  const packDir = fixturePack();
  const outDir = path.join(packDir, "published-recorded");
  const fake = fakeFdPages(packDir);
  const r = await invoke(
    [packDir, "--out", outDir, "--pack-id", "pack-test-1", "--publish", "fd-pages", "--record", "--tenant", "t1", "--actor", "alice", "--now", "2027-01-01T00:00:00.000Z", "--json"],
    { env: fake.env, releaseStore: store },
  );
  assert.equal(r.code, 0, JSON.stringify(r.out));
  const summary = r.out[0];
  assert.match(summary.releaseId, /^pdr_[0-9a-f]{16}$/);
  assert.equal(summary.record.id, summary.releaseId);
  assert.equal(summary.record.created, true);
  assert.equal(summary.record.status, "published");
  assert.equal(summary.record.tenantId, "t1");
  const list = await store.listReleases({ tenantId: "t1" });
  assert.equal(list.length, 1);
  assert.equal(list[0].packId, "pack-test-1");
  assert.equal(list[0].publicUrl, "https://pages.example.test/p/slug-test/");
  assert.equal(list[0].createdBy, "alice");
});

test("distribute --record rejects dry-run and ready-only bundles", async () => {
  const { createMemoryPackDistributionReleaseStore } = await import("../../lib/pack-distribution-release-store.js");
  const store = createMemoryPackDistributionReleaseStore();
  const packDir = fixturePack();
  let r = await invoke([packDir, "--out", path.join(packDir, "out"), "--record", "--dry-run", "--json"], { releaseStore: store });
  assert.equal(r.code, 1);
  assert.match(r.out[0].error.message, /--record cannot be combined with --dry-run/);

  r = await invoke([packDir, "--out", path.join(packDir, "out2"), "--record", "--json"], { releaseStore: store });
  assert.equal(r.code, 1);
  assert.equal(r.out[0].error.code, "PACK_DISTRIBUTION_RELEASE_INVALID");
  assert.match(r.out[0].error.message, /published/);
});

test("distribute releases record/list/show/revoke manages the ledger", async () => {
  const { createMemoryPackDistributionReleaseStore } = await import("../../lib/pack-distribution-release-store.js");
  const store = createMemoryPackDistributionReleaseStore();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `facet-dist-release-${process.pid}-`));
  const releaseFile = path.join(dir, "release.json");
  fs.writeFileSync(
    releaseFile,
    JSON.stringify({
      schema: "pack-distribution-plan/1",
      generatedAt: "2027-01-01T10:00:00.000Z",
      pack: { id: "pack-ledger-1", name: "台账测试 Pack", version: "1.0.0" },
      share: { publicUrl: "https://pages.example.test/p/ledger/" },
      publish: {
        target: "fd-pages",
        siteId: "sit_ledger",
        shareId: "sh_ledger",
        slug: "ledger",
        publicUrl: "https://pages.example.test/p/ledger/",
        qrUrl: "https://pages.example.test/p/ledger/qr.svg",
        version: 1,
        publishedAt: "2027-01-01T10:00:00.000Z",
      },
      targets: [
        { id: "workbuddy", label: "WorkBuddy", status: "ready" },
        {
          id: "fd-pages",
          label: "fd-pages 静态托管",
          status: "published",
          siteId: "sit_ledger",
          shareId: "sh_ledger",
          publicUrl: "https://pages.example.test/p/ledger/",
          qrUrl: "https://pages.example.test/p/ledger/qr.svg",
          version: 1,
          publishedAt: "2027-01-01T10:00:00.000Z",
        },
      ],
    }),
  );

  let r = await invoke(["releases", "record", releaseFile, "--tenant", "t1", "--actor", "alice", "--json"], { releaseStore: store });
  assert.equal(r.code, 0, JSON.stringify(r.out));
  const id = r.out[0].release.id;
  assert.equal(r.out[0].created, true);
  assert.equal(r.out[0].release.createdBy, "alice");

  r = await invoke(["releases", "list", "--tenant", "t1", "--status", "published", "--json"], { releaseStore: store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].count, 1);
  assert.equal(r.out[0].releases[0].id, id);

  r = await invoke(["releases", "show", id, "--tenant", "t1", "--json"], { releaseStore: store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].release.packName, "台账测试 Pack");
  assert.equal(r.out[0].release.release.schema, "pack-distribution-plan/1");

  r = await invoke(["releases", "show", "pdr_missing", "--tenant", "t1", "--json"], { releaseStore: store });
  assert.equal(r.code, 1);
  assert.equal(r.out[0].error.code, "PACK_DISTRIBUTION_RELEASE_NOT_FOUND");

  r = await invoke(["releases", "revoke", id, "--tenant", "t1", "--actor", "bob", "--reason", "下线", "--json"], { releaseStore: store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].release.status, "revoked");
  assert.equal(r.out[0].release.revokedBy, "bob");
  assert.equal(r.out[0].release.revokeReason, "下线");
  assert.equal(r.out[0].platformRevoked, false);

  r = await invoke(["releases", "list", "--tenant", "t1", "--json"], { releaseStore: store });
  assert.equal(r.out[0].releases[0].status, "revoked");
});


test("fdPagesRevokeShare revokes a share and treats an already-revoked share as idempotent", async () => {
  const packDir = fixturePack();
  const fake = fakeFdPages(packDir);
  const ok = fdPagesRevokeShare("sit_test_1", "sh_test_1", { env: fake.env, now: "2027-01-01T00:00:00.000Z" });
  assert.equal(ok.revoked, true);
  assert.equal(ok.alreadyRevoked, false);
  assert.equal(ok.target, "fd-pages");
  assert.equal(ok.siteId, "sit_test_1");
  assert.equal(ok.shareId, "sh_test_1");
  let calls = fs.readFileSync(fake.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls.at(-1), ["revoke", "sit_test_1", "sh_test_1", "--json"]);

  const again = fdPagesRevokeShare("sit_test_1", "sh_test_1", {
    env: { ...fake.env, FAKE_REVOKE_MODE: "already" },
    now: "2027-01-01T00:00:00.000Z",
  });
  assert.equal(again.revoked, true);
  assert.equal(again.alreadyRevoked, true);
  calls = fs.readFileSync(fake.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls.at(-1), ["shares", "--site", "sit_test_1", "--status", "revoked", "--json"]);
});

test("fdPagesRevokeShare http mode revokes through management API without CLI and stays idempotent", async () => {
  const calls = [];
  const fetchOk = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", auth: init.headers?.Authorization });
    return { ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify({ ok: true }) };
  };
  const res = await fdPagesRevokeShare("sit_test_1", "sh_test_1", {
    http: true,
    env: { FD_PAGES_URL: "http://fd-pages.internal:80/", PAGES_API_TOKEN: "tok_test" },
    fetchImpl: fetchOk,
    now: "2027-01-01T00:00:00.000Z",
  });
  assert.equal(res.revoked, true);
  assert.equal(res.alreadyRevoked, false);
  assert.deepEqual(calls, [
    {
      url: "http://fd-pages.internal:80/v1/sites/sit_test_1/shares/sh_test_1",
      method: "DELETE",
      auth: "Bearer tok_test",
    },
  ]);

  const calls2 = [];
  const fetchAlready = async (url, init = {}) => {
    calls2.push({ url, method: init.method || "GET" });
    if ((init.method || "GET") === "DELETE") {
      return {
        ok: false,
        status: 404,
        statusText: "Not Found",
        text: async () => JSON.stringify({ error: { code: "share_not_found", message: "active share not found" } }),
      };
    }
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => JSON.stringify({ shares: [{ id: "sh_test_1", status: "revoked" }] }),
    };
  };
  const again = await fdPagesRevokeShare("sit_test_1", "sh_test_1", {
    http: true,
    env: { FD_PAGES_URL: "http://fd-pages.internal", FD_PAGES_TOKEN: "tok_test" },
    fetchImpl: fetchAlready,
    now: "2027-01-01T00:00:00.000Z",
  });
  assert.equal(again.revoked, true);
  assert.equal(again.alreadyRevoked, true);
  assert.deepEqual(
    calls2.map((c) => `${c.method} ${c.url}`),
    [
      "DELETE http://fd-pages.internal/v1/sites/sit_test_1/shares/sh_test_1",
      "GET http://fd-pages.internal/v1/shares?status=revoked&site_id=sit_test_1",
    ],
  );

  await assert.rejects(
    () => fdPagesRevokeShare("sit_test_1", "sh_test_1", { http: true, env: {}, fetchImpl: fetchOk }),
    (err) => err instanceof Error && err.code === "fd_pages_http_unconfigured",
  );
});

test("distribute releases revoke --platform revokes fd-pages share and records ledger audit", async () => {
  const { createMemoryPackDistributionReleaseStore } = await import("../../lib/pack-distribution-release-store.js");
  const store = createMemoryPackDistributionReleaseStore();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `facet-dist-platform-revoke-${process.pid}-`));
  const releaseFile = path.join(dir, "release.json");
  fs.writeFileSync(
    releaseFile,
    JSON.stringify({
      schema: "pack-distribution-plan/1",
      generatedAt: "2027-01-01T10:00:00.000Z",
      pack: { id: "pack-platform-1", name: "平台撤回测试 Pack", version: "1.0.0" },
      share: { publicUrl: "https://pages.example.test/p/platform/" },
      publish: {
        target: "fd-pages",
        siteId: "sit_platform",
        shareId: "sh_platform",
        slug: "platform",
        publicUrl: "https://pages.example.test/p/platform/",
        qrUrl: "https://pages.example.test/p/platform/qr.svg",
        version: 1,
        publishedAt: "2027-01-01T10:00:00.000Z",
      },
      targets: [
        {
          id: "fd-pages",
          label: "fd-pages 静态托管",
          status: "published",
          siteId: "sit_platform",
          shareId: "sh_platform",
          publicUrl: "https://pages.example.test/p/platform/",
          qrUrl: "https://pages.example.test/p/platform/qr.svg",
          version: 1,
          publishedAt: "2027-01-01T10:00:00.000Z",
        },
      ],
    }),
  );
  const rec = await invoke(["releases", "record", releaseFile, "--tenant", "t1", "--json"], { releaseStore: store });
  assert.equal(rec.code, 0, JSON.stringify(rec.out));
  const id = rec.out[0].release.id;
  const calls = [];
  const r = await invoke(
    ["releases", "revoke", id, "--tenant", "t1", "--actor", "carol", "--reason", "平台下线", "--platform", "--json"],
    {
      releaseStore: store,
      fdPagesRevokeShare: async (siteId, shareId, opts) => {
        calls.push({ siteId, shareId, now: opts.now ?? null });
        return { target: "fd-pages", siteId, shareId, revoked: true, alreadyRevoked: false, revokedAt: "2027-01-01T00:00:00.000Z" };
      },
    },
  );
  assert.equal(r.code, 0, JSON.stringify(r.out));
  assert.deepEqual(calls, [{ siteId: "sit_platform", shareId: "sh_platform", now: null }]);
  assert.equal(r.out[0].platformRevoked, true);
  assert.equal(r.out[0].platformRevocation.alreadyRevoked, false);
  assert.equal(r.out[0].release.status, "revoked");
  assert.equal(r.out[0].release.revokedBy, "carol");
  assert.equal(r.out[0].release.revokeReason, "平台下线");
  assert.match(r.out[0].note, /fd-pages 真实撤回/);

  const bad = await invoke(["releases", "list", "--platform", "--tenant", "t1", "--json"], { releaseStore: store });
  assert.equal(bad.code, 1);
  assert.match(bad.out[0].error.message, /--platform is only valid/);
});
