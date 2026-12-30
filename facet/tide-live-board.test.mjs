// ── Tide verification live board tests ──────────────────────────────────────
//
// Covers publishing a verified iteration into the evidence root (idempotent,
// staged/atomic replacement), live board HTTP verification (success + failure
// paths), and a pass iteration whose scenarios have no screenshots/videos.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";
import express from "express";
import { dump as dumpYaml } from "js-yaml";
import { syncVerificationIteration } from "../lib/tide-verification.js";
import {
  LiveBoardError,
  publishIterationToEvidenceRoot,
  verifyLiveBoard,
} from "../lib/tide-verification-live-board.js";
import { registerTideOverviewRoutes } from "./tide-overview-routes.js";

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "tide-verification-live-board.mjs");
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const WEBM_BYTES = Buffer.from("fake-webm-evidence-bytes");

function writeFile(root, rel, content) {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

function makeFixture({ visual = true } = {}) {
  const workspace = mkdtempSync(path.join(tmpdir(), "tide-live-board-ws-"));
  const acceptance = [
    // biome-ignore lint/suspicious/noThenProperty: blueprint acceptance schema uses given/when/then
    { id: "A1", given: "已有 node 测试", when: "运行测试", ["then"]: "结果固化" },
  ];
  if (visual) {
    // biome-ignore lint/suspicious/noThenProperty: blueprint acceptance schema uses given/when/then
    acceptance.push({ id: "A2", given: "已有截图和录屏", when: "打开客户证据页", ["then"]: "用户能看到演示实际状态" });
  }
  writeFile(
    workspace,
    "product-blueprints/demo.yaml",
    dumpYaml({
      schema: "product-blueprint/v1",
      version: 1,
      updated: "2026-12-30",
      product: "demo",
      user_stories: [{ id: "us-demo", title: "演示故事", status: "ready", acceptance }],
    }),
  );
  writeFile(workspace, "tests/demo.test.mjs", "// fixture\n");
  if (visual) writeFile(workspace, "e2e/demo.spec.js", "// fixture\n");
  const bindings = [
    {
      id: "demo-node",
      blueprint: "product-blueprints/demo.yaml",
      story: "us-demo",
      scenario: "A1",
      title: "演示 node 验证",
      evidenceMode: "mock",
      note: "临时夹具",
      tests: [{ kind: "node", file: "tests/demo.test.mjs" }],
    },
  ];
  if (visual) {
    bindings.push({
      id: "demo-browser",
      blueprint: "product-blueprints/demo.yaml",
      story: "us-demo",
      scenario: "A2",
      title: "演示客户证据页",
      customerTitle: "演示：用户可见的本次迭代实际界面",
      evidenceMode: "mock",
      note: "路由 mock 渲染",
      visual: true,
      tests: [{ kind: "playwright", file: "e2e/demo.spec.js", titleIncludes: "Demo screen" }],
    });
  }
  writeFile(
    workspace,
    "verification/verification.yaml",
    dumpYaml({ schema: "tide-verification-manifest/1", version: 1, updated: "2026-12-30", bindings }),
  );
  writeFile(workspace, "results/logs/demo.tap", "ok 1 - demo works\n");
  writeFile(
    workspace,
    "results/node-results.json",
    JSON.stringify({
      schema: "tide-verification-node-results/1",
      files: [
        {
          file: "tests/demo.test.mjs",
          ok: true,
          exitCode: 0,
          tests: [{ title: "demo works", status: "passed", ok: true }],
          logs: [{ name: "demo.tap", kind: "log", path: "logs/demo.tap" }],
        },
      ],
    }),
  );
  const resultFiles = ["results/node-results.json"];
  if (visual) {
    writeFile(workspace, "results/shots/demo.png", PNG_1PX);
    writeFile(workspace, "results/shots/demo.webm", WEBM_BYTES);
    writeFile(
      workspace,
      "results/playwright.json",
      JSON.stringify({
        suites: [
          {
            file: "e2e/demo.spec.js",
            specs: [
              {
                title: "Demo screen",
                ok: true,
                tests: [
                  {
                    results: [
                      {
                        status: "passed",
                        attachments: [
                          { name: "screenshot", contentType: "image/png", path: "shots/demo.png" },
                          { name: "video", contentType: "video/webm", path: "shots/demo.webm" },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    resultFiles.push("results/playwright.json");
  }
  const res = syncVerificationIteration({
    workspace,
    manifestPath: "verification/verification.yaml",
    resultFiles,
    outDir: path.join(workspace, "verification/iterations/ci-777"),
    iterationId: "ci-777",
    commit: "1234567890abcdef1234567890abcdef12345678",
    runId: "777",
    repo: "FindDataTechnology/platform",
    runUrl: "https://github.com/FindDataTechnology/platform/actions/runs/777",
    executedAt: "2026-12-30T10:00:00.000Z",
    updateWorkspace: true,
  });
  assert.equal(res.ok, true);
  return { workspace, iterationDir: res.iterationDir, iterationId: "ci-777", visual, res };
}

function listFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(dir, ent.name);
      const next = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(abs, next);
      else if (ent.isFile()) out.push({ rel: next, bytes: statSync(abs).size, buf: readFileSync(abs) });
    }
  };
  walk(root, "");
  return out;
}

async function withServer(evidenceDir, fn) {
  const prev = process.env.FACET_EVIDENCE_DIR;
  process.env.FACET_EVIDENCE_DIR = evidenceDir;
  const app = express();
  app.use(express.json());
  registerTideOverviewRoutes(app, { resolveUser: () => ({ email: "t@local", via: "local" }) });
  const srv = app.listen(0);
  const port = srv.address().port;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    srv.close();
    if (prev === undefined) delete process.env.FACET_EVIDENCE_DIR;
    else process.env.FACET_EVIDENCE_DIR = prev;
  }
}

test("pass iteration with only non-visual scenarios has a visible zero-attachment customer view", async () => {
  const fixture = makeFixture({ visual: false });
  const evidenceDir = mkdtempSync(path.join(tmpdir(), "tide-live-board-ev-"));
  try {
    assert.equal(fixture.res.customerView.scenarios.length, 1);
    assert.deepEqual(fixture.res.customerView.scenarios[0].artifacts, []);
    assert.deepEqual(fixture.res.bundle.customerView.scenarioIds, ["demo-node"]);
    const published = await publishIterationToEvidenceRoot({
      iterationDir: fixture.iterationDir,
      evidenceRoot: evidenceDir,
      verify: false,
    });
    assert.equal(published.ok, true);
    await withServer(evidenceDir, async (base) => {
      const list = await (await fetch(`${base}/api/tide/evidence-bundles`)).json();
      assert.equal(list.count, 1);
      assert.equal(list.skipped, 0);
      assert.equal(list.bundles[0].customerVisible, true);
      assert.equal(list.bundles[0].scenarioCount, 1);
      assert.equal(list.bundles[0].artifactCount, 0);
      const detail = await (await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(list.bundles[0].path)}`)).json();
      assert.equal(detail.ok, true);
      assert.equal(detail.bundle.scenarios, 1);
      assert.equal(detail.bundle.artifacts, 0);
      assert.equal(detail.customerView.scenarios.length, 1);
      assert.equal(detail.customerView.scenarios[0].id, "demo-node");
      assert.deepEqual(detail.customerView.scenarios[0].artifacts, []);
      assert.equal(detail.customerView.scenarios[0].result, "pass");
      assert.ok(detail.customerView.scenarios[0].expected.length > 0);
      assert.ok(detail.customerView.scenarios[0].actual.length > 0);
      assert.deepEqual(detail.customerView.scenarios[0].testSelectors, ["node:tests/demo.test.mjs"]);
    });
  } finally {
    rmSync(fixture.workspace, { recursive: true, force: true });
    rmSync(evidenceDir, { recursive: true, force: true });
  }
});

test("publish is idempotent and atomically replaces the evidence root directory", async () => {
  const fixture = makeFixture();
  const evidenceDir = mkdtempSync(path.join(tmpdir(), "tide-live-board-ev-"));
  try {
    const sourceBefore = listFiles(fixture.iterationDir);
    const first = await publishIterationToEvidenceRoot({
      iterationDir: fixture.iterationDir,
      evidenceRoot: evidenceDir,
      verify: false,
    });
    assert.equal(first.ok, true);
    assert.equal(first.sourceUnchanged, true);
    assert.equal(first.replaced, false);
    assert.equal(first.idempotent, false);
    assert.equal(first.relativePath, "tide-verification-ci-777/bundle.json");
    assert.equal(statSync(first.destDir).isDirectory(), true);

    const destFiles = listFiles(first.destDir);
    assert.deepEqual(
      destFiles.map((f) => [f.rel, f.buf.length, f.buf.toString("base64")]),
      listFiles(fixture.iterationDir).map((f) => [f.rel, f.buf.length, f.buf.toString("base64")]),
    );

    const second = await publishIterationToEvidenceRoot({
      iterationDir: fixture.iterationDir,
      evidenceRoot: evidenceDir,
      verify: false,
    });
    assert.equal(second.ok, true);
    assert.equal(second.replaced, true);
    assert.equal(second.idempotent, true);
    assert.equal(second.digest, first.digest);
    assert.deepEqual(
      readdirSync(evidenceDir).sort(),
      ["tide-verification-ci-777"],
      "no temp/backup directories are left behind",
    );

    // Corrupt the published copy and add an extra file; the next publish swaps
    // in a clean staged copy and restores the exact source digest.
    writeFileSync(path.join(first.destDir, "extra.txt"), "stale");
    writeFileSync(path.join(first.destDir, "bundle.json"), "tampered");
    const third = await publishIterationToEvidenceRoot({
      iterationDir: fixture.iterationDir,
      evidenceRoot: evidenceDir,
      verify: false,
    });
    assert.equal(third.ok, true);
    assert.equal(third.replaced, true);
    assert.equal(third.idempotent, false);
    assert.equal(third.digest, first.digest);
    assert.deepEqual(
      listFiles(first.destDir).map((f) => [f.rel, f.buf.length, f.buf.toString("base64")]),
      sourceBefore.map((f) => [f.rel, f.buf.length, f.buf.toString("base64")]),
      "source iteration bytes are unchanged",
    );
    assert.deepEqual(readdirSync(evidenceDir).sort(), ["tide-verification-ci-777"]);

    await assert.rejects(
      () => publishIterationToEvidenceRoot({ iteration: "does-not-exist", workspace: fixture.workspace, evidenceRoot: evidenceDir }),
      (err) => err instanceof LiveBoardError && err.code === "ITERATION_NOT_FOUND",
    );
  } finally {
    rmSync(fixture.workspace, { recursive: true, force: true });
    rmSync(evidenceDir, { recursive: true, force: true });
  }
});

test("CLI publish and verify succeed against the live board, and verify fails with concrete reasons", async () => {
  const fixture = makeFixture();
  const evidenceDir = mkdtempSync(path.join(tmpdir(), "tide-live-board-ev-"));
  try {
    await withServer(evidenceDir, async (base) => {
      const { stdout: publishOut } = await execFileAsync(process.execPath, [
        CLI,
        "publish",
        "--iteration",
        "ci-777",
        "--workspace",
        fixture.workspace,
        "--evidence-root",
        evidenceDir,
        "--base-url",
        base,
      ]);
      const published = JSON.parse(publishOut);
      assert.equal(published.ok, true);
      assert.equal(published.verification.ok, true);
      assert.equal(published.verification.list.skipped, 0);
      assert.equal(published.verification.bundle.scenarioCount, 2);
      assert.equal(published.verification.bundle.artifactCount, 2);
      assert.equal(published.verification.media.httpStatus, 200);
      assert.equal(published.verification.media.contentType, "image/png");

      const { stdout: verifyOut } = await execFileAsync(process.execPath, [
        CLI,
        "verify",
        "--iteration",
        "ci-777",
        "--workspace",
        fixture.workspace,
        "--evidence-root",
        evidenceDir,
        "--base-url",
        base,
      ]);
      const verified = JSON.parse(verifyOut);
      assert.equal(verified.ok, true);
      assert.equal(verified.bundleId, "tide-iteration-ci-777");
      assert.deepEqual(verified.detail.scenarioIds, ["demo-node", "demo-browser"]);
      assert.equal(verified.media.kind, "screenshot");
      assert.equal(verified.media.bytes, PNG_1PX.length);

      // Failure: an extra broken bundle makes the list skipped=1 -> fail closed.
      const brokenDir = path.join(evidenceDir, "broken-bundle");
      mkdirSync(brokenDir, { recursive: true });
      writeFileSync(path.join(brokenDir, "bundle.json"), "{not json");
      let failed;
      try {
        await verifyLiveBoard({
          iterationDir: fixture.iterationDir,
          evidenceRoot: evidenceDir,
          baseUrl: base,
        });
      } catch (err) {
        failed = err;
      }
      assert.ok(failed instanceof LiveBoardError, "verify should fail on skipped bundle");
      assert.equal(failed.code, "LIST_SKIPPED_NONZERO");
      rmSync(brokenDir, { recursive: true, force: true });

      // Failure: CLI exits non-zero with concrete reason when published copy is missing.
      const missingEvidence = mkdtempSync(path.join(tmpdir(), "tide-live-board-empty-"));
      try {
        let cliErr = null;
        try {
          await execFileAsync(process.execPath, [
            CLI,
            "verify",
            "--iteration",
            "ci-777",
            "--workspace",
            fixture.workspace,
            "--evidence-root",
            missingEvidence,
            "--base-url",
            base,
          ]);
        } catch (err) {
          cliErr = err;
        }
        assert.ok(cliErr, "verify CLI must exit non-zero");
        assert.equal(cliErr.code, 1);
        const payload = JSON.parse(cliErr.stdout);
        assert.equal(payload.ok, false);
        assert.equal(payload.error.code, "PUBLISHED_DIR_MISSING");
      } finally {
        rmSync(missingEvidence, { recursive: true, force: true });
      }

      // Failure: tampering the published attachment breaks copy integrity.
      const shotRel = path.join("tide-verification-ci-777", "artifacts", "demo-browser", "01-screenshot.png");
      writeFileSync(path.join(evidenceDir, shotRel), Buffer.from("tampered"));
      let tamperedErr = null;
      try {
        await verifyLiveBoard({
          iterationDir: fixture.iterationDir,
          evidenceRoot: evidenceDir,
          baseUrl: base,
        });
      } catch (err) {
        tamperedErr = err;
      }
      assert.ok(tamperedErr instanceof LiveBoardError);
      assert.equal(tamperedErr.code, "PUBLISHED_COPY_MISMATCH");
    });
  } finally {
    rmSync(fixture.workspace, { recursive: true, force: true });
    rmSync(evidenceDir, { recursive: true, force: true });
  }
});

test("verify fails closed on a mismatched customer media content-type", async () => {
  const fixture = makeFixture();
  const evidenceDir = mkdtempSync(path.join(tmpdir(), "tide-live-board-ev-"));
  try {
    const published = await publishIterationToEvidenceRoot({
      iterationDir: fixture.iterationDir,
      evidenceRoot: evidenceDir,
      verify: false,
    });
    await withServer(evidenceDir, async (base) => {
      const realFetch = globalThis.fetch;
      const fakeFetch = async (url, init) => {
        const res = await realFetch(url, init);
        if (String(url).includes("/api/tide/evidence?path=")) {
          return new Response(Buffer.from("not an image"), {
            status: 200,
            headers: { "content-type": "text/plain" },
          });
        }
        return res;
      };
      let err = null;
      try {
        await verifyLiveBoard({
          iterationDir: fixture.iterationDir,
          evidenceRoot: evidenceDir,
          baseUrl: base,
          fetchImpl: fakeFetch,
        });
      } catch (caught) {
        err = caught;
      }
      assert.ok(err instanceof LiveBoardError);
      assert.equal(err.code, "MEDIA_CONTENT_TYPE_INVALID");
      assert.equal(published.ok, true);
    });
  } finally {
    rmSync(fixture.workspace, { recursive: true, force: true });
    rmSync(evidenceDir, { recursive: true, force: true });
  }
});