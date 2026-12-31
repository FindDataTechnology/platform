import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EVIDENCE_INDEX_SCHEMA,
  STORE_LISTING_SCHEMA,
  buildStoreListing,
  fileKind,
  renderStoreListingMarkdown,
  resolveEvidenceMarkers,
} from "../../../../../e2e/mobile-evidence-index.mjs";
import { expectedRecordingPath, validateCatalog } from "../../../../../e2e/mobile-checkpoints.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const COMMIT = "c".repeat(40);

test("fileKind classifies screenshots/recordings/artifacts", () => {
  assert.equal(fileKind(".png"), "screenshot");
  assert.equal(fileKind(".JPG"), "screenshot", "extensions are normalized case-insensitively");
  assert.equal(fileKind(".mp4"), "recording");
  assert.equal(fileKind(".mov"), "recording");
  assert.equal(fileKind(".json"), "artifact");
});

test("resolveEvidenceMarkers derives scheme + language from flow/id/path and honours metadata", () => {
  assert.deepEqual(
    resolveEvidenceMarkers({ flow: "language-switch", id: "language-02-settings-en", path: "language-switch/x.png" }),
    { scheme: "light", language: "en" },
  );
  assert.deepEqual(
    resolveEvidenceMarkers({ flow: "language-switch", id: "language-01-settings-zh", path: "language-switch/x.png" }),
    { scheme: "light", language: "zh" },
  );
  assert.deepEqual(
    resolveEvidenceMarkers({ flow: "dark-home", id: "home-01-start", path: "dark-home/x.png" }),
    { scheme: "dark", language: "zh" },
  );
  assert.deepEqual(
    resolveEvidenceMarkers({
      flow: "tabs",
      id: "tabs-01-work",
      path: "tabs/x.png",
      meta: { scheme: "dark", language: "en" },
    }),
    { scheme: "dark", language: "en" },
  );
  assert.deepEqual(resolveEvidenceMarkers({}), { scheme: "light", language: "zh" });
});

test("buildStoreListing emits App Store + WeChat review sources and honest limitations", () => {
  const index = {
    schema: EVIDENCE_INDEX_SCHEMA,
    generatedAt: "2026-12-31T00:00:00.000Z",
    sourceCommit: COMMIT,
    platform: "android",
    run: {
      repository: "FindDataTechnology/platform",
      runId: "123",
      runUrl: "https://github.com/FindDataTechnology/platform/actions/runs/123",
      workflow: "app-e2e",
      event: "workflow_dispatch",
      ref: "refs/heads/main",
      sha: COMMIT,
    },
    checkpoints: [
      {
        id: "language-02-settings-en",
        flow: "language-switch",
        path: "language-switch/run/takeScreenshot/language-02-settings-en.png",
        capability: "settings",
        title: "Settings in English",
        description: "English UI copy.",
        story: { android: "us-mcd-android-cloud" },
        scheme: "light",
        language: "en",
        sourceCommit: COMMIT,
      },
    ],
    recordings: [
      {
        id: "language-switch-walkthrough",
        flow: "language-switch",
        path: "language-switch/run/startRecording/language-switch-walkthrough.mp4",
        capability: "settings",
        flowTitle: "语言切换",
        scheme: "light",
        language: "zh",
        sourceCommit: COMMIT,
      },
    ],
  };
  const listing = buildStoreListing(index);
  assert.equal(listing.schema, STORE_LISTING_SCHEMA);
  assert.equal(listing.sourceCommit, COMMIT);
  assert.equal(listing.summary.screenshots, 1);
  assert.equal(listing.summary.recordings, 1);
  assert.equal(listing.appStore.reviewScreenshots[0].language, "en");
  assert.equal(listing.appStore.reviewScreenshots[0].sourceCommit, COMMIT);
  assert.equal(listing.wechat.reviewScreenshots[0].path, index.checkpoints[0].path);
  assert.equal(listing.descriptionSources[0].title, "Settings in English");
  assert.ok(listing.limitations.some((line) => line.includes("不可得")));
  const markdown = renderStoreListingMarkdown(listing);
  assert.match(markdown, /上架材料索引（android）/);
  assert.ok(markdown.includes(COMMIT));
  assert.ok(markdown.includes("App Store 审核截图"));
  assert.ok(markdown.includes("微信审核截图"));
  assert.ok(markdown.includes("本机不可得"));
});

test("CLI writes sourceCommit / scheme / language index + store listing, and fails on missing screenshot", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-evidence-index-test-"));
  try {
    const catalog = validateCatalog({ root: REPO }).catalog;
    for (const [flow, entry] of Object.entries(catalog.flows)) {
      const dir = path.join(root, flow, "run", "takeScreenshot");
      fs.mkdirSync(dir, { recursive: true });
      for (const cp of entry.checkpoints) {
        fs.writeFileSync(path.join(dir, `${cp.id}.png`), `fake png ${flow} ${cp.id}`);
      }
      const recDir = path.join(root, flow, "run", "startRecording");
      fs.mkdirSync(recDir, { recursive: true });
      fs.writeFileSync(path.join(recDir, `${expectedRecordingPath(flow)}.mp4`), `fake mp4 ${flow}`);
    }
    const indexScript = path.join(REPO, "e2e/mobile-evidence-index.mjs");
    const env = {
      ...process.env,
      SOURCE_COMMIT: COMMIT,
      GITHUB_SHA: COMMIT,
      GITHUB_RUN_ID: "777",
      GITHUB_WORKFLOW: "app-e2e",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/main",
      GITHUB_JOB: "android",
    };
    const ok = spawnSync(process.execPath, [indexScript, root, "android"], {
      cwd: REPO,
      encoding: "utf8",
      env,
    });
    assert.equal(ok.status, 0, ok.stderr);
    const written = JSON.parse(fs.readFileSync(path.join(root, "index.json"), "utf8"));
    assert.equal(written.sourceCommit, COMMIT);
    assert.equal(written.schema, EVIDENCE_INDEX_SCHEMA);
    assert.ok(written.checkpoints.length > 0);
    for (const cp of written.checkpoints) {
      assert.equal(cp.sourceCommit, COMMIT);
      assert.ok(["light", "dark"].includes(cp.scheme), `${cp.id} scheme`);
      assert.ok(["zh", "en"].includes(cp.language), `${cp.id} language`);
      assert.ok(cp.path.endsWith(".png"));
    }
    for (const rec of written.recordings) {
      assert.equal(rec.sourceCommit, COMMIT);
      assert.ok(rec.path.endsWith(".mp4"));
      assert.ok(rec.flowTitle, `${rec.flow} flowTitle`);
    }
    const enCheckpoint = written.checkpoints.find((cp) => cp.id === "language-02-settings-en");
    assert.ok(enCheckpoint, "language-02-settings-en checkpoint missing");
    assert.equal(enCheckpoint.language, "en");
    assert.equal(enCheckpoint.scheme, "light");

    // Generated store-listing files must not feed back into files[] hashes.
    assert.ok(fs.existsSync(path.join(root, "store-listing.json")));
    assert.ok(fs.existsSync(path.join(root, "store-listing.md")));
    assert.ok(!written.files.some((f) => f.path === "store-listing.json" || f.path === "store-listing.md"));
    const listing = JSON.parse(fs.readFileSync(path.join(root, "store-listing.json"), "utf8"));
    assert.equal(listing.schema, STORE_LISTING_SCHEMA);
    assert.equal(listing.sourceCommit, COMMIT);
    assert.equal(listing.summary.screenshots, written.checkpoints.length);
    assert.equal(listing.summary.recordings, written.recordings.length);
    const markdown = fs.readFileSync(path.join(root, "store-listing.md"), "utf8");
    assert.ok(markdown.includes(COMMIT));
    assert.ok(markdown.includes("不可得"));

    // Negative: deleting a screenshot must make the index CLI exit non-zero.
    fs.rmSync(path.join(root, "capture", "run", "takeScreenshot", "03-paused-live-caption.png"));
    const broken = spawnSync(process.execPath, [indexScript, root, "android"], {
      cwd: REPO,
      encoding: "utf8",
      env,
    });
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /missing checkpoint: capture\/03-paused-live-caption/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
