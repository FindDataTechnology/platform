// pack-memory-scope-runtime 3.1 / 3.2 — `write.authority` decides a MISSING RIGHT,
// which is why the refusal is a 403 and not a paragraph in a persona.
//
// The precedence is the narrowest of declaration and grant:
//
//   private          may not write `target: shared` at all — a private conclusion
//                    is not evidence for the rest of the pack
//   shared           may, unless the token carries no pack rw
//   undeclared       legacy: the pre-change behaviour stands (D6). Legacy is a
//                    compatibility promise, NOT an authorization, so a token with
//                    no pack rw is still refused — with a different code, because
//                    "you never declared" and "your declaration was overruled"
//                    need different fixes
//
// Shapes this module cannot interpret are refused rather than defaulted: an
// unknown authority or target is a 403. A gate that guesses is not a gate.
//
//   node --test openspec/changes/pack-memory-scope-runtime/tests/

import test from "node:test";
import assert from "node:assert/strict";

import { adjudicateMemoryWrite } from "../../../../lib/pack-memory.js";

const declare = (authority) => ({ write: { authority } });

test("private cannot write shared; writing its own partition still works", () => {
  const refused = adjudicateMemoryWrite({ declaration: declare("private"), target: "shared" });
  assert.equal(refused.ok, false);
  assert.equal(refused.allowed, false);
  assert.equal(refused.status, 403);
  assert.equal(refused.code, "write_authority_private");
  assert.match(refused.error, /authority=private/, "the refusal names the authority that refused it");
  assert.equal(refused.declared, "private");
  assert.equal(refused.effective, "private", "nothing narrowed it; the rule simply says no");

  const own = adjudicateMemoryWrite({ declaration: declare("private"), target: "own" });
  assert.equal(own.allowed, true);
  assert.equal(own.status, 200);
  assert.equal(own.code, "write_target_own");
});

test("shared can write shared", () => {
  const allowed = adjudicateMemoryWrite({ declaration: declare("shared"), target: "shared" });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.code, "write_authority_shared");
  assert.equal(allowed.enforced, "shared");
});

test("the implementation role cannot push its execution history into shared", () => {
  // tide-implementer is the private role of tasks 4.1: the page it produces is the
  // record of ITS work, and the shared partition is the pack's decision surface.
  const worker = adjudicateMemoryWrite({ declaration: declare("private"), target: "shared" });
  assert.equal(worker.allowed, false);
  assert.equal(worker.code, "write_authority_private");

  // The conductor's wave decision is the opposite case.
  const conductor = adjudicateMemoryWrite({ declaration: declare("shared"), target: "shared" });
  assert.equal(conductor.allowed, true);
});

test("a grant narrower than the declaration wins, and says so in the row's words", () => {
  const refused = adjudicateMemoryWrite({
    declaration: declare("shared"),
    target: "shared",
    grant: { packRw: false },
  });
  assert.equal(refused.allowed, false);
  assert.equal(refused.status, 403);
  assert.equal(refused.code, "write_authority_grant_narrower");
  assert.equal(refused.declared, "shared", "the declaration is still reported as declared");
  assert.equal(refused.effective, "none", "the effective rule is none");
  assert.equal(refused.enforced, "denied");
  assert.match(refused.error, /declared=shared/);
  assert.match(refused.error, /effective=none/);
});

test("a grant can never widen a private declaration", () => {
  const refused = adjudicateMemoryWrite({
    declaration: declare("private"),
    target: "shared",
    grant: { packRw: true },
  });
  assert.equal(refused.allowed, false);
  assert.equal(refused.code, "write_authority_private");
});

test("undeclared keeps legacy behaviour — and legacy is not a grant", () => {
  for (const declaration of [undefined, null, {}, { write: {} }]) {
    const legacy = adjudicateMemoryWrite({ declaration, target: "shared" });
    assert.equal(legacy.allowed, true, JSON.stringify(declaration));
    assert.equal(legacy.code, "write_authority_legacy");
    assert.equal(legacy.declared, null);
    assert.equal(legacy.enforced, "legacy");
  }

  const noGrant = adjudicateMemoryWrite({ declaration: null, target: "shared", grant: { packRw: false } });
  assert.equal(noGrant.allowed, false);
  assert.equal(noGrant.code, "memory_grant_denied", "a different code: the fix is a grant, not a declaration");
  assert.equal(noGrant.enforced, "denied");
});

test("an authority the module cannot interpret is refused, not defaulted", () => {
  for (const authority of ["local", "project", "shared-or-own", "", 3]) {
    const refused = adjudicateMemoryWrite({ declaration: declare(authority), target: "shared" });
    assert.equal(refused.allowed, false, JSON.stringify(authority));
    assert.equal(refused.code, "write_authority_invalid", JSON.stringify(authority));
    assert.equal(refused.status, 403);
  }
});

test("a target that is neither own nor shared is refused", () => {
  for (const target of ["fleet", "person", "Shared", undefined]) {
    if (target === undefined) continue; // documented default is own
    const refused = adjudicateMemoryWrite({ declaration: declare("shared"), target });
    assert.equal(refused.allowed, false, String(target));
    assert.equal(refused.code, "memory_target_invalid");
  }
  const defaulted = adjudicateMemoryWrite({ declaration: declare("shared") });
  assert.equal(defaulted.target, "own", "the default target is the writer's own partition");
  assert.equal(defaulted.allowed, true);
});

test("every verdict is internally consistent", () => {
  const cases = [
    { declaration: declare("private"), target: "shared" },
    { declaration: declare("private"), target: "own" },
    { declaration: declare("shared"), target: "shared" },
    { declaration: declare("shared"), target: "shared", grant: { packRw: false } },
    { declaration: null, target: "shared" },
    { declaration: null, target: "shared", grant: { packRw: false } },
    { declaration: declare("junk"), target: "shared" },
    { declaration: declare("shared"), target: "junk" },
  ];
  for (const input of cases) {
    const verdict = adjudicateMemoryWrite(input);
    assert.equal(verdict.allowed, verdict.status === 200, JSON.stringify(input));
    assert.equal(verdict.ok, verdict.allowed, JSON.stringify(input));
    assert.equal(verdict.error === null, verdict.allowed, JSON.stringify(input));
    assert.equal(typeof verdict.enforced, "string", "the read face has a value to render");
  }
});
