// scope-team-knowledge-boundary: the library retrieval boundary is pure math
// in server/library-boundary.js. These cases pin the two defects the change
// closes: (1) a member with no binding MUST NOT see the whole account, and
// (2) a member bound to a team still sees its own project's pages.
import assert from "node:assert/strict";
import { test } from "node:test";
import { conceptInBoundary, docInBoundary, resolveBoundary } from "../server/library-boundary.js";

const HOME = ["col-a-1", "col-a-2"];
const OTHER = ["col-b-1"];
const SHARED = ["col-shared"];

test("no marker, no binding = the pre-change whole-account view", () => {
  const boundary = resolveBoundary({});
  assert.equal(boundary.active, false);
  assert.equal(conceptInBoundary("team-b/x", boundary), true);
  assert.equal(docInBoundary(["col-b-1"], boundary), true);
});

test("a bound member with NO binding sees nothing account-level (deny by default)", () => {
  const boundary = resolveBoundary({ bound: true });
  assert.equal(boundary.active, true);
  assert.equal(boundary.collections.size, 0, "an unbound member's document view is empty");
  assert.equal(conceptInBoundary("team-a/x", boundary), false, "another team's page is not visible");
  assert.equal(docInBoundary(["col-a-1"], boundary), false, "account documents are not visible");
  assert.equal(docInBoundary([], boundary), false, "a loose document is not a back door to the account");
});

test("member A sees team A pages, not team B (and vice versa)", () => {
  const a = resolveBoundary({ projectId: "team-a", bound: true, collectionsInProject: HOME, sharedCollections: SHARED });
  const b = resolveBoundary({ projectId: "team-b", bound: true, collectionsInProject: OTHER, sharedCollections: SHARED });
  assert.equal(conceptInBoundary("team-a", a), true);
  assert.equal(conceptInBoundary("team-b", a), false);
  assert.equal(conceptInBoundary("team-b", b), true);
  assert.equal(conceptInBoundary("team-a", b), false);
  assert.equal(conceptInBoundary(undefined, a), true, "the explicit shared bucket stays visible");
});

test("a collection binding still sees its team's project pages", () => {
  // Collections narrow the document view; the project comes from the profile,
  // so a collection-bound member is not locked out of project pages.
  const boundary = resolveBoundary({ projectId: "team-a", collectionIds: ["col-a-1"], bound: true, collectionsInProject: HOME, sharedCollections: SHARED });
  assert.deepEqual([...boundary.collections].sort(), ["col-a-1", "col-shared"]);
  assert.equal(conceptInBoundary("team-a", boundary), true);
  assert.equal(conceptInBoundary("team-b", boundary), false);
});

test("project binding alone unions the project's collections with shared", () => {
  const boundary = resolveBoundary({ projectId: "team-a", bound: true, collectionsInProject: HOME, sharedCollections: SHARED });
  assert.deepEqual([...boundary.collections].sort(), ["col-a-1", "col-a-2", "col-shared"]);
  assert.equal(docInBoundary(["col-a-2"], boundary), true);
  assert.equal(docInBoundary(["col-b-1"], boundary), false);
});
