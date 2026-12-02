import test from "node:test";
import assert from "node:assert/strict";
import {
  insertMarkdownLink,
  markdownLinkFor,
  matchLinkTarget,
} from "../web/src/lib/knowledge-link.ts";

const pages = [
  { id: "notes/alpha", title: "Alpha Note" },
  { id: "decisions/refund", title: "Refund policy" },
  { id: "notes/beta", title: "Beta" },
];

test("markdownLinkFor writes a standard link to the concept path", () => {
  assert.equal(markdownLinkFor(pages[1]), "[Refund policy](/decisions/refund.md)");
  assert.equal(markdownLinkFor({ id: "notes/x" }), "[notes/x](/notes/x.md)");
});

test("insertMarkdownLink inserts at the cursor and replaces a selection", () => {
  const link = "[Beta](/notes/beta.md)";
  assert.deepEqual(insertMarkdownLink("hello ", link, 6), {
    body: `hello ${link}`,
    cursor: 6 + link.length,
  });
  assert.deepEqual(insertMarkdownLink("a XX b", link, 2, 4), {
    body: `a ${link} b`,
    cursor: 2 + link.length,
  });
});

test("matchLinkTarget resolves exact id, exact title, then substring", () => {
  assert.equal(matchLinkTarget("decisions/refund", pages)?.id, "decisions/refund");
  assert.equal(matchLinkTarget("alpha note", pages)?.id, "notes/alpha");
  assert.equal(matchLinkTarget("beta", pages)?.id, "notes/beta");
  assert.equal(matchLinkTarget("  ", pages), null);
  assert.equal(matchLinkTarget("missing", pages), null);
});
