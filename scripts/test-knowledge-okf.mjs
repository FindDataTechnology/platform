import test from "node:test";
import assert from "node:assert/strict";
import {
  parsePage,
  dumpPage,
  splitFrontmatter,
  conceptIdFromRel,
  isReservedRel,
  resolveLink,
  extractLinks,
  trustTier,
  currentVerifications,
  statusOf,
  isCurrent,
  isStale,
  conceptMeta,
} from "../knowledge-okf.js";

test("frontmatter round-trips and preserves unknown keys", () => {
  const raw = `---
type: Decision
title: 退款政策
x-acme-owner: alice
unknown_nested:
  keep: me
---
正文 [[not-a-link]] and [real](/howto/refund.md)
`;
  const page = splitFrontmatter(raw);
  assert.equal(page.frontmatter.type, "Decision");
  assert.equal(page.frontmatter["x-acme-owner"], "alice");
  const again = splitFrontmatter(dumpPage({ frontmatter: page.frontmatter, body: page.body }));
  assert.deepEqual(again.frontmatter, page.frontmatter);
  assert.equal(again.body, page.body);
});

test("a markdown file without type is still parseable", () => {
  const page = parsePage("# just prose\n");
  assert.equal(page.frontmatter.type, undefined);
});

test("concept id and reserved filenames", () => {
  assert.equal(conceptIdFromRel("decisions/refund.md"), "decisions/refund");
  assert.equal(isReservedRel("index.md"), true);
  assert.equal(isReservedRel("sub/log.md"), true);
  assert.equal(isReservedRel("sub/page.md"), false);
});

test("links resolve relative and root-relative; non-md and external are not concepts", () => {
  assert.deepEqual(resolveLink("decisions/a.md", "refund.md"), {
    kind: "concept",
    id: "decisions/refund",
    rel: "decisions/refund.md",
  });
  assert.deepEqual(resolveLink("decisions/a.md", "/howto/refund.md"), {
    kind: "concept",
    id: "howto/refund",
    rel: "howto/refund.md",
  });
  assert.equal(resolveLink("a.md", "https://example.com/x.md").kind, "external");
  assert.equal(resolveLink("a.md", "image.png").kind, "asset");
  assert.equal(resolveLink("a.md", "#section").kind, "anchor");
  assert.equal(resolveLink("a.md", "../../outside.md").kind, "external");
});

test("extractLinks skips images", () => {
  const links = extractLinks("![img](pic.png) [a](/a.md) [b](b.md)");
  assert.deepEqual(links.map((l) => l.target), ["/a.md", "b.md"]);
});

test("trust tier: human review, machine confirmation, unverified", () => {
  const base = { type: "Note", generated: { by: "agent:x/1", at: "2026-11-01T00:00:00Z" } };
  assert.equal(trustTier(base), "unverified");
  assert.equal(
    trustTier({ ...base, verified: { by: "process:nightly", at: "2026-11-02T00:00:00Z" } }),
    "machine-confirmed",
  );
  assert.equal(
    trustTier({ ...base, verified: { by: "human:alice", at: "2026-11-02T00:00:00Z" } }),
    "human-reviewed",
  );
  assert.equal(trustTier({ ...base, verified: { by: "team:ops", at: "2026-11-02T00:00:00Z" } }), "machine-confirmed");
});

test("an agent rewrite after human review drops the tier", () => {
  const before = {
    type: "Note",
    generated: { by: "agent:x/1", at: "2026-11-01T00:00:00Z" },
    verified: { by: "human:alice", at: "2026-11-05T00:00:00Z" },
  };
  assert.equal(trustTier(before), "human-reviewed");
  const after = { ...before, generated: { by: "agent:x/1", at: "2026-11-06T00:00:00Z" } };
  assert.equal(trustTier(after), "unverified");
  assert.equal(currentVerifications(after).length, 0);
});

test("verification before generation is history, not current", () => {
  const fm = {
    generated: { at: "2026-11-10T00:00:00Z" },
    verified: [
      { by: "human:alice", at: "2026-11-01T00:00:00Z" },
      { by: "process:x", at: "2026-11-11T00:00:00Z" },
    ],
  };
  assert.equal(trustTier(fm), "machine-confirmed");
});

test("bare verified mapping is treated as a one-item list", () => {
  const fm = {
    generated: { at: "2026-11-01T00:00:00Z" },
    verified: { by: "human:bob", at: "2026-11-02T00:00:00Z" },
  };
  assert.equal(currentVerifications(fm).length, 1);
  assert.equal(trustTier(fm), "human-reviewed");
});

test("lifecycle: unknown status is not current; stale is flagged", () => {
  assert.equal(statusOf({}), "stable");
  assert.equal(isCurrent({ status: "draft" }), true);
  assert.equal(isCurrent({ status: "stable" }), true);
  assert.equal(isCurrent({ status: "deprecated" }), false);
  assert.equal(isCurrent({ status: "weird" }), false);
  assert.equal(isStale({ stale_after: "2020-01-01" }), true);
  assert.equal(isStale({ stale_after: "2999-01-01" }), false);
});

test("conceptMeta derives the read model", () => {
  const meta = conceptMeta({
    rel: "decisions/refund.md",
    body: "x",
    frontmatter: {
      type: "Decision",
      title: "退款政策",
      status: "stable",
      generated: { by: "agent:x/1", at: "2026-11-01T00:00:00Z" },
      verified: { by: "human:alice", at: "2026-11-02T00:00:00Z" },
      stale_after: "2999-01-01",
    },
  });
  assert.equal(meta.id, "decisions/refund");
  assert.equal(meta.trust, "human-reviewed");
  assert.equal(meta.stale, false);
});
