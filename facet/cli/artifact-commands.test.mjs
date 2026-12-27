// CLI tests for `facet artifact ...` (with in-memory store, temp files).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { artifactMain } from "./artifact-commands.mjs";
import { makeMemoryArtifactStore } from "../../test/artifact-memory-store.mjs";

let NOW = 1_800_000_000_000;
function clock() { NOW += 1000; return NOW; }

async function invoke(argv, { store, tenant = "cli-test" } = {}) {
  const logs = [];
  const errors = [];
  const code = await artifactMain(argv, {
    store,
    tenant,
    actor: "cli@example.com",
    now: clock,
    log: (line) => logs.push(line),
    logError: (line) => errors.push(line),
  });
  return {
    code,
    result: logs.length ? JSON.parse(logs[logs.length - 1]) : null,
    error: errors.length ? JSON.parse(errors[errors.length - 1]) : null,
  };
}

test("CLI register --file loads html, infers renderer, lists, reviews, publishes, archives", async () => {
  const store = makeMemoryArtifactStore();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-cli-"));
  const file = path.join(dir, "architecture-intro.html");
  fs.writeFileSync(file, "<!doctype html><html><body>Tide 架构</body></html>", "utf8");

  let out = await invoke(["register", "--file", file, "--title", "Tide 产品架构", "--kind", "architecture", "--summary", "一套底座", "--source", "goal:tide", "--tag", "tide", "--tag", "intro"], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.ok, true);
  assert.equal(out.result.created, true);
  const id = out.result.artifact.id;
  assert.equal(out.result.artifact.kind, "architecture");
  assert.equal(out.result.artifact.renderer, "html");
  assert.equal(out.result.artifact.status, "draft");
  assert.equal(out.result.artifact.sources.length, 1);
  assert.deepEqual(out.result.artifact.tags, ["tide", "intro"]);
  assert.ok(out.result.artifact.content.includes("Tide 架构"));

  out = await invoke(["list", "--kind", "architecture", "--q", "Tide"], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.count, 1);
  assert.equal(out.result.stats.humanFacing, 1);
  assert.equal("content" in out.result.artifacts[0], false);

  out = await invoke(["show", id], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.artifact.id, id);
  assert.equal(out.result.artifact.reviewState.state, "pending");

  out = await invoke(["publish", id], { store });
  assert.equal(out.code, 1);
  assert.equal(out.error.error.code, "ARTIFACT_APPROVAL_REQUIRED");

  out = await invoke(["review", id, "--decision", "approve", "--note", "通过"], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.artifact.status, "approved");
  assert.equal(out.result.review.decision, "approve");

  out = await invoke(["publish", id, "--note", "首次发布"], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.artifact.status, "published");
  assert.ok(out.result.artifact.publishedAt);

  out = await invoke(["archive", id, "--note", "被新版替代"], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.artifact.status, "archived");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("CLI register reads a JSON descriptor and honors explicit overrides", async () => {
  const store = makeMemoryArtifactStore();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-cli-"));
  const descriptor = path.join(dir, "artifact.json");
  fs.writeFileSync(descriptor, JSON.stringify({
    title: "边界契约说明",
    kind: "spec",
    content: "# 规范\n\n- 评审绑定 revision\n- 内容变化作废旧评审",
    sources: ["file:artifact-ledger.js"],
    tags: ["artifact"],
  }), "utf8");

  let out = await invoke(["register", "--file", descriptor, "--summary", "CLI 描述文件"], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.artifact.title, "边界契约说明");
  assert.equal(out.result.artifact.kind, "spec");
  assert.equal(out.result.artifact.renderer, "markdown");
  assert.equal(out.result.artifact.summary, "CLI 描述文件");

  out = await invoke(["review", out.result.artifact.id, "--decision", "request_change", "--note", "补一节"], { store });
  assert.equal(out.result.artifact.status, "changes_requested");
  assert.equal(out.result.artifact.reviewState.state, "changes_requested");

  // Re-register with changed content bumps revision and resets approval.
  const descriptor2 = path.join(dir, "artifact-v2.json");
  fs.writeFileSync(descriptor2, JSON.stringify({
    id: out.result.artifact.id,
    title: "边界契约说明",
    kind: "spec",
    content: "# 规范 v2\n\n- 补齐血缘",
  }), "utf8");
  out = await invoke(["register", "--file", descriptor2], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.created, false);
  assert.equal(out.result.artifact.revision, 2);
  assert.equal(out.result.artifact.status, "draft");
  assert.equal(out.result.artifact.reviewState.state, "pending");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("CLI validation errors are JSON on stderr with exit codes", async () => {
  const store = makeMemoryArtifactStore();
  let out = await invoke(["register", "--content", "hello"], { store });
  assert.equal(out.code, 2);
  assert.equal(out.error.ok, false);
  assert.equal(out.error.error.code, "USAGE");
  out = await invoke(["review", "missing", "--decision", "approve"], { store });
  assert.equal(out.code, 1);
  assert.equal(out.error.error.code, "ARTIFACT_NOT_FOUND");
  out = await invoke(["publish"], { store });
  assert.equal(out.code, 2);
  out = await invoke(["bogus"], { store });
  assert.equal(out.code, 2);
  out = await invoke(["stats"], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.stats.total, 0);
});

test("CLI A1/A2: preview draft without touching online; spec-invalid publish names fields and keeps online", async () => {
  const store = makeMemoryArtifactStore();
  const onlineV1 = JSON.stringify({ panels: [{ id: "p1", title: "收入" }] });
  let out = await invoke(["register", "--id", "art-cli-a1", "--title", "收入看板", "--kind", "dashboard", "--content", onlineV1], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.artifact.renderer, "json");
  out = await invoke(["review", "art-cli-a1", "--decision", "approve"], { store });
  assert.equal(out.code, 0);
  out = await invoke(["publish", "art-cli-a1", "--note", "上线 r1"], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.published.version, "r1");

  const draftV2 = JSON.stringify({ panels: [{ id: "p1", title: "收入 v2" }] });
  const draftV3 = JSON.stringify({ panels: [{ id: "p1", title: "收入 v3" }] });
  out = await invoke(["register", "--id", "art-cli-a1", "--title", "收入看板", "--kind", "dashboard", "--content", draftV2], { store });
  assert.equal(out.result.artifact.revision, 2);
  out = await invoke(["register", "--id", "art-cli-a1", "--title", "收入看板", "--kind", "dashboard", "--content", draftV3], { store });
  assert.equal(out.result.artifact.revision, 3);
  assert.equal(out.result.artifact.hasUnpublishedChanges, true);
  assert.equal(out.result.published.version, "r1");
  assert.equal(out.result.published.content, onlineV1);

  out = await invoke(["preview", "art-cli-a1"], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.draft.revision, 3);
  assert.equal(out.result.draft.content, draftV3);
  assert.equal(out.result.published.version, "r1");
  assert.equal(out.result.published.content, onlineV1);

  // Invalid structure: publish is rejected with the offending field; online stays r1.
  const invalidV4 = JSON.stringify({ panels: [{ id: "p2" }] });
  out = await invoke(["register", "--id", "art-cli-a1", "--title", "收入看板", "--kind", "dashboard", "--content", invalidV4], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.artifact.revision, 4);
  assert.equal(out.result.artifact.publishGate.reason, "ARTIFACT_SPEC_INVALID");
  out = await invoke(["review", "art-cli-a1", "--decision", "approve"], { store });
  assert.equal(out.code, 0);
  out = await invoke(["publish", "art-cli-a1"], { store });
  assert.equal(out.code, 1);
  assert.equal(out.error.error.code, "ARTIFACT_SPEC_INVALID");
  assert.ok(out.error.error.details.fields.includes("content.panels[0].title"), JSON.stringify(out.error));
  assert.ok(out.error.error.fields.includes("content.panels[0].title"), JSON.stringify(out.error));
  assert.ok(out.error.error.errors.some((e) => e.field === "content.panels[0].title"), JSON.stringify(out.error));
  out = await invoke(["show", "art-cli-a1"], { store });
  assert.equal(out.result.published.version, "r1");
  assert.equal(out.result.published.content, onlineV1);
  assert.equal(out.result.draft.revision, 4);

  // Fix draft + approve + publish moves online forward.
  const fixedV5 = JSON.stringify({ panels: [{ id: "p2", title: "订单" }] });
  out = await invoke(["register", "--id", "art-cli-a1", "--title", "收入看板", "--kind", "dashboard", "--content", fixedV5], { store });
  assert.equal(out.result.artifact.revision, 5);
  out = await invoke(["review", "art-cli-a1", "--decision", "approve"], { store });
  assert.equal(out.code, 0);
  out = await invoke(["publish", "art-cli-a1"], { store });
  assert.equal(out.code, 0);
  assert.equal(out.result.published.version, "r5");
  assert.equal(out.result.published.content, fixedV5);
  assert.equal(out.result.hasUnpublishedChanges, false);
});