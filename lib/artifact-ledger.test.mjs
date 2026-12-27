// Pure core tests for work-artifact/1 (no PG, no filesystem).
import test from "node:test";
import assert from "node:assert/strict";
import {
  ARTIFACT_SCHEMA,
  normalizeArtifact,
  normalizeArtifactReview,
  deriveArtifactReviewState,
  canPublishArtifact,
  summarizeArtifact,
  buildArtifactStats,
  annotateArtifactFreshness,
  inferArtifactRenderer,
  validateArtifactSpec,
  buildPublishedSnapshot,
} from "./artifact-ledger.js";

const NOW = 1_800_000_000_000;

test("normalizes a human-facing architecture html artifact and infers renderer", () => {
  const artifact = normalizeArtifact(
    {
      title: "Tide 产品架构",
      kind: "architecture",
      summary: "一套底座，多种领域 Pack",
      content: "<!doctype html><html><body>架构</body></html>",
      sources: ["goal:tide-plan", { kind: "change", ref: "add-artifact-ledger" }],
      tags: ["tide", "architecture", "tide"],
    },
    { now: NOW, actor: "owner@example.com" },
  );
  assert.equal(artifact.schema, ARTIFACT_SCHEMA);
  assert.equal(artifact.renderer, "html");
  assert.equal(artifact.audience, "human");
  assert.equal(artifact.status, "draft");
  assert.equal(artifact.revision, 1);
  assert.equal(artifact.version, "r1");
  assert.equal(artifact.owner, "owner@example.com");
  assert.equal(artifact.sources.length, 2);
  assert.deepEqual(artifact.tags, ["tide", "architecture"]);
  assert.ok(artifact.checksum.length === 64);
  assert.ok(artifact.contentChecksum.length === 64);
  assert.match(artifact.id, /^art-[a-z0-9-]+$/);
});

test("infers renderer vocabulary for architecture, diagram, evidence, json and links", () => {
  assert.equal(inferArtifactRenderer({ kind: "architecture", path: "/x/a.html" }), "html");
  assert.equal(inferArtifactRenderer({ kind: "architecture", path: "/x/a.md" }), "markdown");
  assert.equal(inferArtifactRenderer({ kind: "diagram", content: "flowchart LR\nA-->B" }), "diagram");
  assert.equal(inferArtifactRenderer({ kind: "diagram", content: "<svg></svg>" }), "image");
  assert.equal(inferArtifactRenderer({ kind: "evidence", contentType: "application/json", path: "e.json" }), "evidence");
  assert.equal(inferArtifactRenderer({ kind: "report", path: "/x/report.json" }), "json");
  assert.equal(inferArtifactRenderer({ kind: "architecture", url: "https://example.com/arch" }), "link");
  assert.throws(() => inferArtifactRenderer({ kind: "doc", renderer: "nope" }), (e) => e.code === "ARTIFACT_RENDERER_INVALID");
});

test("requires a title and at least one source payload; rejects invalid enums", () => {
  assert.throws(() => normalizeArtifact({ content: "x" }), (e) => e.code === "ARTIFACT_TITLE_REQUIRED");
  assert.throws(() => normalizeArtifact({ title: "x" }), (e) => e.code === "ARTIFACT_SOURCE_REQUIRED");
  assert.throws(() => normalizeArtifact({ title: "x", content: "y", kind: "nope" }), (e) => e.code === "ARTIFACT_KIND_INVALID");
  assert.throws(() => normalizeArtifact({ title: "x", content: "y", audience: "robot" }), (e) => e.code === "ARTIFACT_AUDIENCE_INVALID");
  assert.throws(() => normalizeArtifact({ title: "x", content: "y", status: "published" }), (e) => e.code === "ARTIFACT_INITIAL_STATUS_INVALID");
});

test("changing content bumps revision and invalidates old approval; unchanged save preserves revision/status", () => {
  const first = normalizeArtifact(
    { id: "art-demo", title: "架构图", kind: "architecture", content: "<html>v1</html>" },
    { now: NOW, actor: "author@example.com" },
  );
  first.status = "approved";
  const review = normalizeArtifactReview({ decision: "approve", actor: "reviewer@example.com" }, { artifact: first, now: NOW + 10 });
  assert.equal(deriveArtifactReviewState(first, [review]).state, "approved");
  assert.equal(canPublishArtifact(first, [review]).ok, true);

  const unchanged = normalizeArtifact({ id: "art-demo", content: "<html>v1</html>" }, { now: NOW + 20, existing: first, actor: "author@example.com" });
  assert.equal(unchanged.revision, 1);
  assert.equal(unchanged.status, "approved");

  const changed = normalizeArtifact({ id: "art-demo", content: "<html>v2</html>" }, { now: NOW + 30, existing: first, actor: "author@example.com" });
  assert.equal(changed.revision, 2);
  assert.equal(changed.version, "r2");
  assert.equal(changed.status, "draft");
  assert.equal(changed.publishedAt, null);
  const state = deriveArtifactReviewState(changed, [review]);
  assert.equal(state.state, "pending");
  assert.equal(canPublishArtifact(changed, [review]).ok, false);
  assert.equal(canPublishArtifact(changed, [review]).reason, "ARTIFACT_APPROVAL_REQUIRED");
});

test("review state follows latest decision on the current revision and rejects stale reviews", () => {
  const artifact = normalizeArtifact({ id: "art-demo", title: "规范", kind: "spec", content: "# v1" }, { now: NOW });
  const approve = normalizeArtifactReview({ decision: "approve", actor: "a@example.com" }, { artifact, now: NOW + 1 });
  const comment = normalizeArtifactReview({ decision: "comment", actor: "b@example.com", note: "看看" }, { artifact, now: NOW + 2 });
  assert.equal(deriveArtifactReviewState(artifact, [approve, comment]).state, "approved");
  const request = normalizeArtifactReview({ decision: "request_change", actor: "b@example.com", note: "补图" }, { artifact, now: NOW + 3 });
  const state = deriveArtifactReviewState(artifact, [approve, comment, request]);
  assert.equal(state.state, "changes_requested");
  assert.equal(state.latestDecision.decision, "request_change");
  assert.equal(canPublishArtifact(artifact, [approve, comment, request]).ok, false);
  assert.throws(
    () => normalizeArtifactReview({ decision: "approve", actor: "a@example.com", revision: 9 }, { artifact, now: NOW + 4 }),
    (e) => e.code === "ARTIFACT_REVISION_STALE",
  );
  assert.throws(
    () => normalizeArtifactReview({ decision: "approve", actor: "" }, { artifact, now: NOW + 4 }),
    (e) => e.code === "ARTIFACT_REVIEW_ACTOR_REQUIRED",
  );
});

test("summaries, stats and freshness expose the human collaboration contract", () => {
  const a = normalizeArtifact({ id: "art-a", title: "架构", kind: "architecture", content: "<html>a</html>" }, { now: NOW });
  const b = normalizeArtifact({ id: "art-b", title: "报告", kind: "report", content: "# 报告", audience: "both" }, { now: NOW + 1 });
  const review = normalizeArtifactReview({ decision: "approve", actor: "r@example.com" }, { artifact: a, now: NOW + 2 });
  const sa = summarizeArtifact(a, [review]);
  const sb = summarizeArtifact(b, []);
  assert.equal(sa.reviewState.state, "approved");
  assert.equal(sa.canPublish, true);
  assert.equal(sa.hasContent, true);
  assert.equal("content" in sa, false);
  assert.equal(sa.kindLabel, "架构");
  const stats = buildArtifactStats([sa, sb]);
  assert.equal(stats.total, 2);
  assert.equal(stats.humanFacing, 2);
  assert.equal(stats.byKind.architecture, 1);
  assert.equal(stats.byRenderer.html, 1);
  const fresh = annotateArtifactFreshness({ ...a, path: "/tmp/a.html" }, () => ({ exists: true, mtimeMs: NOW + 10_000 }));
  assert.equal(fresh.freshness.state, "modified");
  const missing = annotateArtifactFreshness({ ...a, path: "/tmp/missing.html" }, () => ({ exists: false }));
  assert.equal(missing.freshness.state, "missing");
  const external = annotateArtifactFreshness(normalizeArtifact({ id: "art-link", title: "链接", kind: "architecture", url: "https://example.com" }, { now: NOW }));
  assert.equal(external.freshness.state, "external");
});

test("validateArtifactSpec reports non-compliant fields and gates publish", () => {
  const valid = normalizeArtifact(
    {
      id: "art-dash",
      title: "经营看板",
      kind: "dashboard",
      content: JSON.stringify({ panels: [{ id: "p1", title: "收入" }] }),
    },
    { now: NOW },
  );
  assert.equal(valid.renderer, "json");
  assert.deepEqual(validateArtifactSpec(valid).errors, []);

  const badStructure = normalizeArtifact(
    { id: "art-dash", spec: { panels: [{ id: "p1" }] } },
    { now: NOW + 1, existing: valid },
  );
  assert.equal(badStructure.status, "draft");
  const specCheck = validateArtifactSpec(badStructure);
  assert.equal(specCheck.ok, false);
  assert.ok(specCheck.errors.some((e) => e.field === "spec.panels[0].title"));
  const approved = normalizeArtifactReview({ decision: "approve", actor: "r@example.com" }, { artifact: badStructure, now: NOW + 2 });
  const gate = canPublishArtifact(badStructure, [approved]);
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, "ARTIFACT_SPEC_INVALID");
  assert.ok(gate.fields.includes("spec.panels[0].title"));

  const badJson = normalizeArtifact(
    { id: "art-dash", content: "{\"panels\":[{\"id\":\"p2\"}]}" },
    { now: NOW + 3, existing: valid },
  );
  assert.ok(validateArtifactSpec(badJson).errors.some((e) => e.field === "content.panels[0].title"));

  const badHtml = normalizeArtifact(
    { id: "art-html", title: "看板", kind: "dashboard", content: "plain text" },
    { now: NOW },
  );
  assert.ok(validateArtifactSpec(badHtml).errors.some((e) => e.field === "content"));

  const badSpecType = normalizeArtifact(
    { id: "art-type", title: "看板", kind: "dashboard", content: JSON.stringify({ panels: [] }), spec: "oops" },
    { now: NOW },
  );
  assert.ok(validateArtifactSpec(badSpecType).errors.some((e) => e.field === "spec"));

  const inlineSpec = normalizeArtifact(
    { id: "art-form", title: "录入表单", kind: "form", content: JSON.stringify({ fields: [{ name: "x" }] }) },
    { now: NOW },
  );
  assert.ok(validateArtifactSpec(inlineSpec).errors.some((e) => e.field === "content.fields[0].type"));
});

test("published snapshot keeps online version isolated from summary of the working draft", () => {
  const v1 = normalizeArtifact({ id: "art-pub", title: "看板", kind: "dashboard", content: "<html>v1</html>" }, { now: NOW });
  const snapshot = buildPublishedSnapshot(v1, { now: NOW + 10, actor: "publisher" });
  assert.equal(snapshot.status, "published");
  assert.equal(snapshot.publishedAt, NOW + 10);
  const v2 = normalizeArtifact({ id: "art-pub", content: "<html>v2</html>" }, { now: NOW + 20, existing: v1 });
  const summary = summarizeArtifact(v2, [], { includeContent: true, published: snapshot });
  assert.equal(summary.hasPublished, true);
  assert.equal(summary.hasUnpublishedChanges, true);
  assert.equal(summary.publishedVersion, "r1");
  assert.match(summary.content, /v2/);
  assert.match(summary.published.content, /v1/);
});