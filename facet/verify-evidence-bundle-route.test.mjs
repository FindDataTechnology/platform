// ── /api/tide/evidence-bundle route tests (2026-12-26) ──────────────────────
//
// The customer-facing evidence showcase must be an explicitly safe projection:
// only opted-in scenarios and visibility="customer" artifacts, artifact bytes
// re-hashed on every request, and emails/tokens refused before publishing.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";
import { buildBundleFromSpec, sha256Hex, VERIFY_EVIDENCE_SPEC_SCHEMA } from "../lib/verify-evidence-bundle.js";
import { mapRawEvidenceToBundle } from "../lib/verify-evidence-map.js";
import { registerTideOverviewRoutes } from "./tide-overview-routes.js";

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function makeSpec(dir) {
  mkdirSync(path.join(dir, "fixture"), { recursive: true });
  writeFileSync(path.join(dir, "fixture", "shot.png"), PNG_1PX);
  writeFileSync(path.join(dir, "fixture", "trace.txt"), "internal trace: GET /api/x -> 200\n");
  writeFileSync(path.join(dir, "fixture", "customer-trace.txt"), "customer-visible summary trace\n");
  const spec = {
    schema: VERIFY_EVIDENCE_SPEC_SCHEMA,
    bundleId: "bundle-route-1",
    changeId: "change-route",
    taskId: "task-route",
    title: "录音纪要验收",
    commit: "b54cdb4d4d",
    branch: "main",
    environment: { name: "本地 macOS + 隔离 PG + mock lane", kind: "local" },
    executedAt: "2026-12-26T03:00:00.000Z",
    verifier: "tide-verifier",
    verdict: "pass",
    summary: "界面交互通过。",
    scenarios: [
      {
        id: "ui-flow",
        title: "手机界面录音到送入话题",
        customerTitle: "手机长录音、实时字幕与 AI 纪要",
        result: "pass",
        evidenceMode: "mixed",
        note: "界面来自真实导出包与浏览器；接口为本地 mock，后端另有 HTTP E2E。",
        steps: ["打开录音面板", "暂停看到实时字幕"],
        expected: "界面各阶段可见并可送入话题",
        actual: "截图与请求记录一致",
        artifacts: [
          { id: "shot", kind: "screenshot", src: "fixture/shot.png", file: "shots/01.png", caption: "暂停并显示实时转写", visibility: "customer", redacted: true },
          { id: "internal-trace", kind: "trace", src: "fixture/trace.txt", file: "traces/internal.txt", caption: "内部浏览器调用记录", visibility: "internal" },
          { id: "customer-trace", kind: "trace", src: "fixture/customer-trace.txt", file: "traces/customer.txt", caption: "客户可读验证摘要", visibility: "customer" },
        ],
      },
    ],
    customerView: {
      visible: true,
      title: "手机录音：从实时字幕到 AI 纪要进话题",
      summary: "用户可在手机上完成录音、查看实时字幕与 AI 纪要，并送入话题。",
      highlights: ["连续界面截图", "修正后的纪要随消息送入话题"],
      scenarioIds: ["ui-flow"],
    },
    redactions: ["截图不含账号、邮箱、令牌与内部路径"],
    repro: { commands: ["node --test facet/verify-evidence-bundle-route.test.mjs"] },
  };
  const specPath = path.join(dir, "spec.json");
  writeFileSync(specPath, JSON.stringify(spec, null, 2));
  return specPath;
}

function buildDemo(dir, outName = "bundles/demo") {
  const out = path.join(dir, outName);
  buildBundleFromSpec({ specPath: makeSpec(dir), outDir: out });
  return { out, relBundle: `${outName}/bundle.json` };
}

function buildMappedDemo(dir) {
  const changeId = "change-route-mapped";
  const commit = "b54cdb4d4d";
  const rawDir = path.join(dir, "raw-import");
  const filesDir = path.join(rawDir, "files");
  mkdirSync(filesDir, { recursive: true });
  writeFileSync(path.join(filesDir, "shot.png"), PNG_1PX);
  const rawReceipt = {
    schema: "ci-evidence-raw-import/1",
    kind: "raw",
    importedAt: "2026-12-26T09:44:00.000Z",
    changeId,
    commit,
    rawRoot: "files",
    source: {
      provider: "github",
      repository: "o/r",
      runId: "51929741413",
      runUrl: "https://github.com/o/r/actions/runs/51929741413",
      workflowName: "ci-raw-evidence-smoke",
      workflowPath: ".github/workflows/ci-raw-evidence-smoke.yml",
      event: "push",
      headSha: commit,
      headBranch: "ci-raw-evidence-smoke",
      testedCommits: [commit],
      runStartedAt: "2026-12-26T09:42:21Z",
      runUpdatedAt: "2026-12-26T09:43:04Z",
      artifact: {
        id: "1",
        name: "ci-evidence-raw",
        sizeBytes: 100,
        expiresAt: "2027-01-25T00:00:00Z",
        archiveSha256: "a".repeat(64),
      },
    },
    files: [{ path: "shot.png", bytes: PNG_1PX.length, sha256: sha256Hex(PNG_1PX) }],
    fileCount: 1,
    totalBytes: PNG_1PX.length,
  };
  writeFileSync(path.join(rawDir, "import-receipt.json"), JSON.stringify(rawReceipt, null, 2));
  const mapSpec = {
    schema: VERIFY_EVIDENCE_SPEC_SCHEMA,
    bundleId: "bundle-route-mapped-1",
    changeId,
    title: "CI mapped evidence",
    commit: "0000000000000000000000000000000000000000",
    environment: { name: "GitHub Actions ubuntu-latest", kind: "ci" },
    verifier: "tide-verifier",
    verdict: "pass",
    summary: "Mapped from raw CI artifact.",
    scenarios: [
      {
        id: "ui-flow",
        title: "UI",
        result: "pass",
        evidenceMode: "mock",
        note: "synthetic 1px screenshot",
        steps: ["run"],
        expected: "ok",
        actual: "ok",
        artifacts: [
          { id: "shot", kind: "screenshot", src: "shot.png", file: "shots/01.png", caption: "screenshot", visibility: "customer" },
        ],
      },
    ],
    customerView: {
      visible: true,
      title: "Mapped CI evidence",
      summary: "Mapped CI evidence",
      highlights: ["screenshot"],
      scenarioIds: ["ui-flow"],
    },
    repro: { commands: ["gh run view 1"] },
  };
  const mapPath = path.join(dir, "mapping-spec.json");
  writeFileSync(mapPath, JSON.stringify(mapSpec, null, 2));
  const workspace = path.join(dir, "ws");
  mkdirSync(workspace, { recursive: true });
  const mapped = mapRawEvidenceToBundle({ raw: rawDir, mapPath, workspace, evidenceRoot: dir, expectedCommit: commit });
  return { mapped, relBundle: `${mapped.bundleId}/bundle.json`, evidenceDir: mapped.evidencePath };
}

async function withServer(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "verify-bundle-route-"));
  const prev = process.env.FACET_EVIDENCE_DIR;
  process.env.FACET_EVIDENCE_DIR = dir;
  const app = express();
  app.use(express.json());
  registerTideOverviewRoutes(app, { resolveUser: () => ({ email: "t@local", via: "local" }) });
  const srv = app.listen(0);
  const port = srv.address().port;
  try {
    await fn(`http://127.0.0.1:${port}`, dir);
  } finally {
    srv.close();
    if (prev === undefined) delete process.env.FACET_EVIDENCE_DIR;
    else process.env.FACET_EVIDENCE_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("serves customer view with only customer artifacts and working evidence URLs", async () => {
  await withServer(async (base, dir) => {
    const { relBundle } = buildDemo(dir);
    const r = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(relBundle)}`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("cache-control") ?? "", /no-store/);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.bundle.bundleId, "bundle-route-1");
    assert.equal(body.bundle.verdict, "pass");
    assert.equal(body.customerView.schema, "verify-evidence-customer/1");
    assert.equal(body.customerView.scenarios.length, 1);
    assert.equal(body.customerView.scenarios[0].title, "手机长录音、实时字幕与 AI 纪要");
    assert.deepEqual(body.customerView.scenarios[0].artifacts.map((a) => a.id), ["shot", "customer-trace"]);
    assert.equal(JSON.stringify(body.customerView).includes("internal-trace"), false, "internal artifact id never leaks");
    assert.equal(JSON.stringify(body.customerView).includes("steps"), false);
    assert.equal(JSON.stringify(body.customerView).includes("b54cdb4d4d"), false);

    const shot = body.customerView.scenarios[0].artifacts.find((a) => a.id === "shot");
    assert.equal(shot.url, `/api/tide/evidence?path=${encodeURIComponent("bundles/demo/shots/01.png")}`);
    const img = await fetch(`${base}${shot.url}`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG_1PX);

    const trace = body.customerView.scenarios[0].artifacts.find((a) => a.id === "customer-trace");
    const traceRes = await fetch(`${base}${trace.url}`);
    assert.equal(traceRes.status, 200);
    assert.match(traceRes.headers.get("content-type") ?? "", /text\/plain/);
    assert.match(await traceRes.text(), /customer-visible summary trace/);
  });
});

test("rejects traversal, non-json, missing manifest, and malformed bundles", async () => {
  await withServer(async (base, dir) => {
    const { relBundle } = buildDemo(dir);
    const esc = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent("../../../../etc/passwd")}`);
    assert.equal(esc.status, 400);
    assert.equal((await esc.json()).error.reason, "path_escapes_evidence_root");

    const noPath = await fetch(`${base}/api/tide/evidence-bundle`);
    assert.equal(noPath.status, 400);

    const nonJson = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent("bundles/demo/summary.md")}`);
    assert.equal(nonJson.status, 415);

    const missing = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent("bundles/none/bundle.json")}`);
    assert.equal(missing.status, 404);

    // Invalid manifest: wrong schema.
    mkdirSync(path.join(dir, "broken"), { recursive: true });
    writeFileSync(path.join(dir, "broken", "bundle.json"), JSON.stringify({ schema: "verify-evidence-bundle/0" }));
    const invalid = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent("broken/bundle.json")}`);
    assert.equal(invalid.status, 422);
    const invalidBody = await invalid.json();
    assert.equal(invalidBody.error.reason, "invalid_verify_evidence_bundle");
    assert.ok(invalidBody.error.details.length > 0);

    // Malformed JSON.
    writeFileSync(path.join(dir, "broken", "bad.json"), "{not json");
    const badJson = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent("broken/bad.json")}`);
    assert.equal(badJson.status, 422);

    // Unsafe artifact path inside an otherwise valid manifest is rejected as invalid.
    const unsafe = JSON.parse(readFileSync(path.join(dir, relBundle), "utf8"));
    unsafe.scenarios[0].artifacts[1].path = "../outside.txt";
    writeFileSync(path.join(dir, "broken", "escape.json"), JSON.stringify(unsafe));
    const escaped = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent("broken/escape.json")}`);
    assert.equal(escaped.status, 422);
  });
});

test("fails closed when an artifact is tampered or missing (409)", async () => {
  await withServer(async (base, dir) => {
    const { out, relBundle } = buildDemo(dir);
    writeFileSync(path.join(out, "shots", "01.png"), Buffer.from("tampered bytes"));
    const tampered = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(relBundle)}`);
    assert.equal(tampered.status, 409);
    const tb = await tampered.json();
    assert.equal(tb.error.reason, "artifact_integrity_failed");
    assert.ok(tb.error.details.some((e) => e.includes("sha256_mismatch")));

    rmSync(path.join(out, "shots", "01.png"));
    const missing = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(relBundle)}`);
    assert.equal(missing.status, 409);
    assert.ok((await missing.json()).error.details.some((e) => e.includes("missing")));
  });
});

test("returns 404 when customer view is not opted in, 409 when it leaks emails/tokens", async () => {
  await withServer(async (base, dir) => {
    const first = buildDemo(dir, "bundles/hidden");
    const bundlePath = path.join(dir, first.relBundle);
    const hidden = JSON.parse(readFileSync(bundlePath, "utf8"));
    hidden.customerView.visible = false;
    writeFileSync(bundlePath, JSON.stringify(hidden));
    const hiddenRes = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(first.relBundle)}`);
    assert.equal(hiddenRes.status, 404);
    assert.equal((await hiddenRes.json()).error.reason, "customer_view_unavailable");

    const second = buildDemo(dir, "bundles/unsafe");
    const unsafePath = path.join(dir, second.relBundle);
    const unsafe = JSON.parse(readFileSync(unsafePath, "utf8"));
    unsafe.customerView.summary = "请联系 owner@corp.test 获取授权";
    writeFileSync(unsafePath, JSON.stringify(unsafe));
    const unsafeRes = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(second.relBundle)}`);
    assert.equal(unsafeRes.status, 409);
    const ub = await unsafeRes.json();
    assert.equal(ub.error.reason, "customer_view_unsafe");
    assert.ok(ub.error.details.some((e) => e.includes("email")));
  });
});
test("lists customer-visible bundles only and hides internal/broken ones", async () => {
  await withServer(async (base, dir) => {
    const visible = buildDemo(dir, "bundles/demo");
    const hidden = buildDemo(dir, "bundles/hidden");
    const hiddenPath = path.join(dir, hidden.relBundle);
    const hiddenBundle = JSON.parse(readFileSync(hiddenPath, "utf8"));
    hiddenBundle.customerView.visible = false;
    writeFileSync(hiddenPath, JSON.stringify(hiddenBundle));

    const unsafe = buildDemo(dir, "bundles/unsafe");
    const unsafePath = path.join(dir, unsafe.relBundle);
    const unsafeBundle = JSON.parse(readFileSync(unsafePath, "utf8"));
    unsafeBundle.customerView.summary = "请联系 owner@corp.test";
    writeFileSync(unsafePath, JSON.stringify(unsafeBundle));

    buildDemo(dir, "bundles/tampered");
    writeFileSync(path.join(dir, "bundles/tampered/shots/01.png"), Buffer.from("tampered"));

    const r = await fetch(`${base}/api/tide/evidence-bundles`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("cache-control") ?? "", /no-store/);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.count, 1);
    assert.equal(body.skipped, 3, "hidden + unsafe + tampered are excluded");
    assert.equal(body.bundles.length, 1);
    const b = body.bundles[0];
    assert.equal(b.path, visible.relBundle);
    assert.equal(b.bundleId, "bundle-route-1");
    assert.equal(b.title, "手机录音：从实时字幕到 AI 纪要进话题", "customer title, not internal title");
    assert.equal(b.verdict, "pass");
    assert.equal(b.scenarioCount, 1);
    assert.equal(b.artifactCount, 2, "only customer-visible artifacts count; internal-trace is excluded");
    for (const internal of ["changeId", "commit", "steps", "traces", "internal-trace"]) {
      assert.equal(JSON.stringify(body).includes(internal), false, `${internal} never appears in list response`);
    }
    assert.equal(JSON.stringify(body).includes("owner@corp.test"), false, "unsafe bundle content never leaks");
    // The listed path opens through the existing detail route.
    const detail = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(b.path)}`);
    assert.equal(detail.status, 200);
  });
});

test("lists nothing when the evidence root is missing or unset", async () => {
  await withServer(async (base, dir) => {
    rmSync(dir, { recursive: true, force: true });
    const r = await fetch(`${base}/api/tide/evidence-bundles`);
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.count, 0);
    assert.equal(body.skipped, 0);
    assert.deepEqual(body.bundles, []);
    mkdirSync(dir, { recursive: true });
  });
});


test("serves mapped CI evidence only while its provenance receipt and snapshots match", async () => {
  await withServer(async (base, dir) => {
    const { mapped, relBundle, evidenceDir } = buildMappedDemo(dir);
    assert.equal(mapped.ok, true);
    const okRes = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(relBundle)}`);
    assert.equal(okRes.status, 200);
    assert.equal((await okRes.json()).bundle.bundleId, "bundle-route-mapped-1");

    const bundleFile = path.join(evidenceDir, "bundle.json");
    const bundle = JSON.parse(readFileSync(bundleFile, "utf8"));
    bundle.title = "edited after mapping";
    writeFileSync(bundleFile, JSON.stringify(bundle, null, 2));
    const tampered = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(relBundle)}`);
    assert.equal(tampered.status, 409);
    const body = await tampered.json();
    assert.equal(body.error.reason, "evidence_provenance_failed");
    assert.ok(body.error.details.some((d) => /sha256 mismatch/.test(d)));

    const list = await (await fetch(`${base}/api/tide/evidence-bundles`)).json();
    assert.equal(list.count, 0);
    assert.equal(list.skipped, 1);
  });

  await withServer(async (base, dir) => {
    const { relBundle, evidenceDir } = buildMappedDemo(dir);
    writeFileSync(path.join(evidenceDir, "raw-import-receipt.json"), "{}\n");
    const tampered = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(relBundle)}`);
    assert.equal(tampered.status, 409);
    const body = await tampered.json();
    assert.equal(body.error.reason, "evidence_provenance_failed");
    assert.ok(body.error.details.some((d) => /raw import receipt snapshot/.test(d)));
  });
});
