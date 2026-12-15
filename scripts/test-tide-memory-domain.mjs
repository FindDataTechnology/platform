// add-tide-memory-domains 1.1: the tide memory declaration is READ and
// classified, never copied.
//
// The claims a later refactor would get wrong without a red test:
//   · "no declaration" is `pending`, not green — the current fleet-packs shape;
//   · a declared key compiles into exactly the policy document the pack root
//     receives (no platform default masquerading as a declaration);
//   · an unknown key is refused by the shared vocabulary (this module must not
//     carry a second copy of the closed set);
//   · both judge prompts get their page-metadata sentence from one function.
//
//   node --test scripts/test-tide-memory-domain.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compilePackMemoryPolicy } from "../lib/pack-memory-policy.js";
import {
  TIDE_MEMORY_KEY_BY,
  TIDE_MEMORY_KEY_BY_PATH,
  tideMemoryKeyOf,
  tideMemoryPolicyState,
  verdictPageMetaLine,
  verdictPagePath,
} from "../lib/tide-memory-domain.js";

const PACK = "tide-coding-roles";

// The shapes measured on fleet-packs' remote main (eb22904b): roles carries no
// `memory` block at all; the fleet template carries four axes and no `schema`.
const ROLES_MAIN = {
  name: "tide-coding-roles",
  description: "six-role coding pack",
  agents: [{ role: "tide-implementer" }],
};
const FLEET_MAIN = {
  name: "tide-coding-fleet",
  memory: {
    store: { home: "member" },
    read: { scope: "own+shared" },
    write: { authority: "private" },
    process: { distill: "on" },
  },
};

const withKeyBy = (keyBy, extra = {}) => ({ memory: { schema: { key_by: keyBy, ...extra } } });

test("the roles pack on fleet-packs main declares nothing -> pending, not green", () => {
  const s = tideMemoryPolicyState({ manifest: ROLES_MAIN, packId: PACK });
  assert.equal(s.state, "pending");
  assert.equal(s.ok, false, "pending must never read as ok/green");
  assert.equal(s.keyBy, null);
  assert.equal(s.declared, null);
  assert.deepEqual(s.doc, {}, "nothing to write = no policy row, so no index");
  assert.equal(s.rootKey, "d-tide-coding-roles", "the root is known even when the declaration is missing");
  assert.deepEqual(s.errors, []);
});

test("the fleet template's four axes stay pending but its process axis survives the compile", () => {
  const s = tideMemoryPolicyState({ manifest: FLEET_MAIN, packId: "tide-coding-fleet" });
  assert.equal(s.state, "pending");
  assert.equal(s.ok, false);
  assert.deepEqual(s.doc, { distill: "on" }, "declared process keys still compile; only key_by is missing");
});

test("an empty memory block declares nothing -> pending, not invalid", () => {
  // `memory: {}` is what an author leaves behind after deleting the last axis.
  // It is "nothing declared" (pending), not a malformed block (invalid): the
  // compile has nothing to refuse and nothing to write, so the read face must
  // not accuse the pack of a declaration error it never made.
  const s = tideMemoryPolicyState({ manifest: { memory: {} }, packId: PACK });
  assert.equal(s.state, "pending");
  assert.equal(s.ok, false);
  assert.deepEqual(s.doc, {});
  assert.deepEqual(s.errors, []);
});

test("a declared change key -> declared, doc is exactly {key_by:'change'}", () => {
  const s = tideMemoryPolicyState({ manifest: withKeyBy("change"), packId: PACK });
  assert.equal(s.state, "declared");
  assert.equal(s.ok, true);
  assert.equal(s.keyBy, "change");
  assert.equal(s.declared, "change");
  assert.deepEqual(s.doc, { key_by: "change" });
  assert.equal(s.rootKey, "d-tide-coding-roles");
});

// ── The compile result, in the spec's own terms ─────────────────────────────
//
// Spec scenario 「roles 声明 change 即编译进根策略文档」 is about the COMPILE
// result: `compilePackMemoryPolicy(manifest.memory, {packId})` must return
// `ok:true`, `doc.key_by === "change"`, `empty:false`. The state object only
// reports the compiled doc, so pin the upstream sentence here too: a refactor
// that manufactured `declared` from a private shape check (instead of the
// platform compile) would leave these assertions red even while the state
// happened to read right.

test("a declared change key compiles to the row the spec names: ok, key_by, empty:false", () => {
  const compiled = compilePackMemoryPolicy(withKeyBy("change").memory, { packId: PACK });
  assert.equal(compiled.ok, true);
  assert.equal(compiled.rootKey, "d-tide-coding-roles");
  assert.equal(compiled.empty, false, "an empty document is the CLEAR operation, never a declaration");
  assert.deepEqual(compiled.doc, { key_by: "change" });
});

test("nothing declared compiles to an empty document — the CLEAR operation, never a write", () => {
  // This is WHY pending is not a writable state: an empty document is the CLEAR
  // operation on the shared pack root, so "no declaration" must land as no write
  // at all. A read face that treated pending as "write {}" would delete the
  // policy of every sibling team under `d-tide-coding-roles`.
  const compiled = compilePackMemoryPolicy(ROLES_MAIN.memory, { packId: PACK });
  assert.equal(compiled.ok, true);
  assert.equal(compiled.empty, true, "no policy row to write");
  assert.deepEqual(compiled.doc, {});
});

test("process + change compile together in policy order", () => {
  const s = tideMemoryPolicyState({
    manifest: { memory: { process: { distill: "off" }, schema: { key_by: "change" } } },
    packId: PACK,
  });
  assert.equal(s.state, "declared");
  assert.deepEqual(Object.keys(s.doc), ["distill", "key_by"], "policy key order is fixed, declaration order discarded");
  assert.deepEqual(s.doc, { distill: "off", key_by: "change" });
});

test("a realistic five-axis declaration: execution axes validate but never enter the policy row", () => {
  // The manifest a pack author actually writes carries store/read/write too.
  // They are validated by the compile (a typo is a typo) but they execute on the
  // member's own path, so the root policy row must stay exactly `{distill,
  // key_by}` — a carried `home`/`scope`/`authority` would be a field the row
  // normalizer does not know, on a root shared by every team landed from the pack.
  const s = tideMemoryPolicyState({
    manifest: {
      memory: {
        store: { home: "member" },
        read: { scope: "own+shared" },
        write: { authority: "private" },
        process: { distill: "on" },
        schema: { key_by: "change", domain: "dev" },
      },
    },
    packId: PACK,
  });
  assert.equal(s.state, "declared");
  assert.deepEqual(s.doc, { distill: "on", key_by: "change" });
});

test("an unknown key is refused by the shared vocabulary and names every known key", () => {
  const s = tideMemoryPolicyState({ manifest: withKeyBy("sprint"), packId: PACK });
  assert.equal(s.state, "invalid");
  assert.equal(s.ok, false);
  assert.equal(s.declared, "sprint", "the value the author wrote is still reported");
  assert.equal(s.errors[0].code, "schema_key_by_invalid");
  // The error text comes from lib/pack-memory.js; both dev keys must appear,
  // which is what proves this module did not grow its own private list.
  assert.match(s.errors[0].error, /wave/);
  assert.match(s.errors[0].error, /change/);
});

test("a domain that disagrees with the key is refused, not resolved by picking a side", () => {
  const s = tideMemoryPolicyState({
    manifest: withKeyBy("change", { domain: "invest" }),
    packId: PACK,
  });
  assert.equal(s.state, "invalid");
  assert.equal(s.errors[0].code, "schema_domain_mismatch");
});

test("a matching schema.domain is accepted but NOT carried into the policy doc", () => {
  // The realistic pack author writes both spellings (`key_by: change`,
  // `domain: dev`). `domain` is a read-face label and the memory service derives
  // it from `key_by`, so the compiled row must stay `{key_by:"change"}`: a
  // `domain` key leaking into the policy document is a field the row normalizer
  // does not know, on a root shared by every team landed from this pack.
  const s = tideMemoryPolicyState({ manifest: withKeyBy("change", { domain: "dev" }), packId: PACK });
  assert.equal(s.state, "declared");
  assert.equal(s.declared, "change");
  assert.deepEqual(s.doc, { key_by: "change" }, "domain is not carried; only key_by reaches the policy row");
});

test("a known but wrong key (wave) is invalid for these packs, and the effective value is reported", () => {
  const s = tideMemoryPolicyState({ manifest: withKeyBy("wave"), packId: PACK });
  assert.equal(s.state, "invalid");
  assert.equal(s.ok, false);
  assert.equal(s.keyBy, "wave", "gate output must be able to say 'effective: wave', not just 'invalid'");
  assert.equal(s.errors[0].code, "schema_key_by_not_expected");
  assert.match(s.errors[0].error, /"change"/);
});

test("expectKeyBy:null accepts any valid key (the knob exists, the default does not move)", () => {
  const s = tideMemoryPolicyState({ manifest: withKeyBy("wave"), packId: PACK, expectKeyBy: null });
  assert.equal(s.state, "declared");
  assert.equal(s.keyBy, "wave");
  assert.equal(TIDE_MEMORY_KEY_BY, "change", "the tide default is change");

  // The knob is symmetric: naming a key expects exactly that key, and still
  // refuses another valid key rather than degrading into "any".
  const asked = tideMemoryPolicyState({ manifest: withKeyBy("wave"), packId: PACK, expectKeyBy: "wave" });
  assert.equal(asked.state, "declared");
  assert.equal(asked.keyBy, "wave");
  const refused = tideMemoryPolicyState({ manifest: withKeyBy("change"), packId: PACK, expectKeyBy: "wave" });
  assert.equal(refused.state, "invalid");
  assert.equal(refused.errors[0].code, "schema_key_by_not_expected");
});

test("a blank or non-string expectKeyBy is refused, never read as 'any'", () => {
  // `""` / 7 used to collapse into "accept any valid key": one typo in the knob
  // would silently disable the six-role check and let `wave` read as declared.
  // The throw happens before the manifest is inspected, so the same bad knob
  // throws on an empty pack too — a caller bug must not be data-dependent.
  for (const [knob, manifest] of [
    ["", withKeyBy("wave")],
    [" ", withKeyBy("wave")],
    [7, withKeyBy("wave")],
    ["change ", withKeyBy("change")],
    ["cha nge", withKeyBy("change")],
    [["change"], null],
  ]) {
    assert.throws(
      () => tideMemoryPolicyState({ manifest, packId: PACK, expectKeyBy: knob }),
      TypeError,
      `expectKeyBy=${JSON.stringify(knob)} must throw, not read as any`,
    );
  }
});

test("a missing manifest is pending; a broken pack id is invalid, never pending", () => {
  const missing = tideMemoryPolicyState({ manifest: null, packId: PACK });
  assert.equal(missing.state, "pending");

  const broken = tideMemoryPolicyState({ manifest: withKeyBy("change"), packId: "roles/other" });
  assert.equal(broken.state, "invalid");
  assert.equal(broken.errors[0].code, "pack_id_invalid");

  // Forgetting the packId is a caller bug, not "nothing declared": without a
  // root there is no row to write, and calling it pending would put a green
  // `--report` on a gate that can never land the declaration.
  const noPack = tideMemoryPolicyState({ manifest: withKeyBy("change") });
  assert.equal(noPack.state, "invalid");
  assert.equal(noPack.ok, false);
  assert.equal(noPack.errors[0].code, "pack_id_invalid");
  assert.equal(noPack.rootKey, null);
});

test("every state carries the same fields, so a gate prints one shape", () => {
  // scripts/check-tide-memory-domain.mjs prints {pack, declared, effective, state}
  // straight off this object in all three branches. A branch that omitted
  // `declared` (or `keyBy`) would print `undefined` on exactly the state the
  // author is looking at — the report would still exit 0 and still be wrong.
  const states = [
    tideMemoryPolicyState({ manifest: withKeyBy("change"), packId: PACK }),
    tideMemoryPolicyState({ manifest: ROLES_MAIN, packId: PACK }),
    tideMemoryPolicyState({ manifest: withKeyBy("sprint"), packId: PACK }),
  ];
  const keySets = states.map((s) => Object.keys(s).sort().join(","));
  assert.equal(new Set(keySets).size, 1, `state objects differ: ${keySets.join(" | ")}`);
  assert.deepEqual(
    Object.keys(states[0]).sort(),
    ["declared", "doc", "errors", "keyBy", "ok", "rootKey", "state"],
    "the public shape is pinned; the gate destructures exactly these",
  );
});

test("every return path carries the gate's shape, including a compile refusal", () => {
  // The previous shape test sampled three returns: declared, pending, and an
  // expected-key mismatch. The `!compiled.ok` path was never in it, yet it is a
  // row the gate prints on a real bad edit (a typo'd companion axis) and on a
  // caller bug (no packId). Add a field to that branch alone and the gate would
  // emit a different shape on exactly the row the author is trying to fix while
  // the suite stayed green — the drift this pins is not hypothetical.
  const branches = {
    declared: tideMemoryPolicyState({ manifest: withKeyBy("change"), packId: PACK }),
    pending: tideMemoryPolicyState({ manifest: ROLES_MAIN, packId: PACK }),
    "invalid:expected": tideMemoryPolicyState({ manifest: withKeyBy("wave"), packId: PACK }),
    "invalid:compile": tideMemoryPolicyState({
      manifest: { memory: { schema: { key_by: "change" }, read: { scope: "own" } } },
      packId: PACK,
    }),
    "invalid:root": tideMemoryPolicyState({ manifest: withKeyBy("change") }),
  };
  assert.equal(branches["invalid:compile"].state, "invalid", "fixture must reach the compile refusal");
  assert.equal(branches["invalid:compile"].errors[0].code, "read_scope_unexecutable");
  assert.equal(branches["invalid:root"].errors[0].code, "pack_id_invalid", "fixture must reach the missing-root refusal");
  const shape = Object.keys(branches.declared).sort().join(",");
  for (const [name, state] of Object.entries(branches)) {
    assert.equal(Object.keys(state).sort().join(","), shape, `${name} prints a different row shape`);
  }
});

test("tideMemoryKeyOf reads the raw declaration without compiling", () => {
  assert.deepEqual(tideMemoryKeyOf(withKeyBy("change")), {
    declared: "change",
    path: TIDE_MEMORY_KEY_BY_PATH,
  });
  assert.deepEqual(tideMemoryKeyOf(FLEET_MAIN), { declared: null, path: TIDE_MEMORY_KEY_BY_PATH });
  assert.deepEqual(tideMemoryKeyOf(null), { declared: null, path: TIDE_MEMORY_KEY_BY_PATH });
  // A non-string value is "nothing declared" for this read; the compile step is
  // what names it invalid, so the two never disagree about what was written.
  assert.equal(tideMemoryKeyOf({ memory: { schema: { key_by: 7 } } }).declared, null);
});

test("declared keeps the literal the author wrote, so one gate line cannot carry two versions of it", () => {
  // A trimmed `declared` would print `change` while the compile error prints the
  // padded literal — two accounts of "what was written" on the same line. Report
  // raw; let the compile judge it.
  const padded = { memory: { schema: { key_by: " change " } } };
  const s = tideMemoryPolicyState({ manifest: padded, packId: PACK });
  assert.equal(s.state, "invalid");
  assert.equal(s.declared, " change ", "declared is the literal, not a cleaned-up value");
  assert.equal(s.errors[0].code, "schema_key_by_invalid");
  assert.ok(
    s.errors[0].error.includes('" change "'),
    "the error text names the same literal; the row and the refusal must agree",
  );

  // An empty/blank string is a written value too: reported verbatim, refused by
  // the closed vocabulary — never silently collapsed into "nothing declared".
  for (const literal of ["", "   "]) {
    const m = { memory: { schema: { key_by: literal } } };
    assert.equal(tideMemoryKeyOf(m).declared, literal);
    assert.equal(tideMemoryPolicyState({ manifest: m, packId: PACK }).state, "invalid");
  }
});

test("the page path is tide/<wave>/review/<change>", () => {
  assert.equal(
    verdictPagePath("add-tide-memory-domains", "backlog-1797148963969-v6d7gf"),
    "tide/backlog-1797148963969-v6d7gf/review/add-tide-memory-domains",
  );
});

test("verdictPageMetaLine carries path, change key, ledger ref and the authority boundary", () => {
  const change = "add-tide-memory-domains";
  const wave = "backlog-1797148963969-v6d7gf";
  const line = verdictPageMetaLine(change, wave);

  assert.equal(line.includes("\n"), false, "prompts join with \\n; this must stay one element");
  assert.ok(line.includes(`tide/${wave}/review/${change}`), "page path");
  assert.ok(line.includes(`change: ${change}`), "frontmatter change key");
  assert.ok(line.includes(`ledger_ref: task_ledger:change=${change}`), "ledger ref");
  assert.ok(line.includes("verdict"));
  assert.ok(line.includes("reasons"));
  assert.match(line, /wave_reviews/);
  assert.match(line, /task_ledger/, "the ledger is named as an authority, not just the review table");
  assert.match(line, /tide review-state/, "admission is the ledger verb's row, not the page");
  assert.match(line, /权威/);
  assert.ok(line.includes("缺 `change` 键的页不计入按 change 的判词召回"), "an unkeyed page is not silently recalled");
  assert.equal(verdictPageMetaLine(change, wave), line, "same inputs, same sentence");
});

test("a missing wave keeps a visible placeholder instead of guessing one", () => {
  // The combined judge prompt may be built without a wave (the plan module has no
  // wave in scope). `tide/<wave>/…` is a placeholder a reader can fill, never a
  // silently invented wave the page would be filed under.
  const line = verdictPageMetaLine("add-tide-memory-domains", "<wave>");
  assert.ok(line.includes("tide/<wave>/review/add-tide-memory-domains"));
  assert.ok(line.includes("change: add-tide-memory-domains"));
});

test("blank or path-breaking names are refused instead of sanitized", () => {
  assert.throws(() => verdictPageMetaLine("", "w"), TypeError);
  assert.throws(() => verdictPageMetaLine("c", "  "), TypeError);
  assert.throws(() => verdictPageMetaLine("c", "w/1"), TypeError);
  assert.throws(() => verdictPageMetaLine("c`", "w"), TypeError);
  assert.throws(() => verdictPagePath("c", "../w"), TypeError);
  assert.throws(() => verdictPagePath(null, "w"), TypeError);
});

test("a backslash or a bare .. cannot be smuggled into a page path", () => {
  // Each guard is pinned by a name that trips NOTHING ELSE, because the obvious
  // fixture does not reach it: `../w` throws on its slash, so deleting the
  // traversal guard outright left this suite green. `..` carries no whitespace
  // and no separator, and `w\1` carries no slash — an assertion on either can
  // only pass through the guard it names.
  assert.throws(() => verdictPagePath("c", "w\\1"), /no whitespace/, "a backslash is a path separator too");
  assert.throws(() => verdictPagePath("..", "w"), /parent traversal/, "bare .. as the change");
  assert.throws(() => verdictPagePath("c", ".."), /parent traversal/, "bare .. as the wave");
  assert.throws(() => verdictPageMetaLine("..", "w"), /parent traversal/, "the meta line hands the name to the same guard");
});

test("a padded name is refused, not trimmed into a page nobody dispatched", () => {
  // `" c "` must not become page `…/review/c`: a trimmed name files the page under
  // an id that appears nowhere in the wave, and the gate's own report would show
  // a change the dispatcher never issued. The contract is "refused, not
  // sanitized" — whitespace around a real id is a typo, not an encoding.
  for (const [change, wave] of [
    [" c ", "w"],
    ["c", " w"],
  ]) {
    assert.throws(
      () => verdictPagePath(change, wave),
      /whitespace is refused, not trimmed/,
      `${JSON.stringify([change, wave])} must throw, not be trimmed`,
    );
  }
  // Interior whitespace was already refused; the padded form now agrees with it.
  assert.throws(() => verdictPagePath("a b", "w"), /no whitespace/);
});

test("a bare . segment and control characters are refused, not normalized away", () => {
  // `.` is a no-op path segment: `tide/./review/<change>` normalizes to
  // `tide/review/<change>`, i.e. the wave the dispatcher named is dropped from
  // the page's address — the same "filed under an id nobody dispatched" failure
  // as a trimmed name, reached through the one token shape the `..` guard misses.
  assert.throws(() => verdictPagePath("c", "."), /bare \. segment/, "a lone . as the wave");
  assert.throws(() => verdictPagePath(".", "w"), /bare \. segment/, "a lone . as the change");
  assert.throws(() => verdictPageMetaLine(".", "w"), /bare \. segment/, "the meta line hands the name to the same guard");

  // A control character is not an id: it is unprintable in the page store and
  // in every gate line that quotes the page. Refused, not escaped into a second
  // spelling of the same key. (Whitespace keeps its own message, above.)
  assert.throws(() => verdictPagePath("c\u0000", "w"), /control/, "NUL is not escaped into the name");
  assert.throws(() => verdictPagePath("c", "\u007f"), /control/, "DEL is refused too");
});

test("the module performs no IO and carries no second vocabulary", () => {
  const src = readFileSync(new URL("../lib/tide-memory-domain.js", import.meta.url), "utf8");
  // The closed set lives in lib/pack-memory.js only; a copy here would drift
  // from the keys the memory service actually indexes.
  assert.equal(
    /instrument|party|case_no|supplier|sku/.test(src),
    false,
    "no copy of the domain key vocabulary",
  );
  assert.equal(/(?:from|import)\s*\(?\s*["']node:fs["']/.test(src), false, "no filesystem access");
  assert.match(src, /from "\.\/pack-memory-policy\.js"/, "the compile step is reused, not reimplemented");

  // Pin the WHOLE import closure, not just `node:fs`: a later `node:fs/promises`
  // or `node:child_process` would slip past the single-regex check above while
  // breaking the same "零 IO" contract, and any second local module is the place
  // a private domain vocabulary would grow. Task 1.1's contract is "only the
  // compile step"; the import list is the executable form of that sentence.
  const imports = [...src.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.deepEqual(
    imports,
    ["./pack-memory-policy.js"],
    "the module's only dependency is the compile step; anything else is IO or a private vocabulary",
  );
});

// ── A declaration that exists but is malformed is INVALID, never pending ─────
//
// "Nothing declared" and "declared garbage" are different facts, and only the
// first one is pending. A gate that reported `pending` for a block its compile
// refused would tell the author "you have not declared yet" when in fact they
// declared something unusable — and the next edit would keep looking at the
// wrong state. The distinction must come from the compile step, not from a
// private shape check here, so the test pins the classification only.

test("a malformed memory block is invalid, never pending", () => {
  const cases = [
    { manifest: { memory: "change" }, code: "memory_not_object" },
    { manifest: { memory: { schema: "change" } }, code: "memory_axis_invalid" },
    { manifest: { memory: { schema: { key_by: 7 } } }, code: "schema_key_by_invalid" },
    { manifest: { memory: { schema: { key_by: ["change"] } } }, code: "schema_key_by_invalid" },
  ];
  for (const { manifest, code } of cases) {
    const s = tideMemoryPolicyState({ manifest, packId: PACK });
    assert.equal(s.state, "invalid", `${JSON.stringify(manifest)} must not read as pending`);
    assert.equal(s.ok, false);
    assert.equal(s.keyBy, null);
    assert.equal(s.errors[0]?.code, code);
  }
  // The raw read stays honest about what was written: a non-string is not
  // reported as a phantom declaration, and the compile is the one naming it.
  assert.equal(tideMemoryKeyOf({ memory: { schema: { key_by: 7 } } }).declared, null);
});

test("a declared key cannot survive a broken companion axis", () => {
  // `key_by:"change"` is present, but the same block declares `read.scope:"own"`,
  // which has no consumer. The compile refuses the block, so the state must be
  // invalid — not declared. Otherwise the gate would go green on a manifest the
  // platform refuses at materialization: an index announced but never written.
  const s = tideMemoryPolicyState({
    manifest: { memory: { schema: { key_by: "change" }, read: { scope: "own" } } },
    packId: PACK,
  });
  assert.equal(s.state, "invalid");
  assert.equal(s.ok, false);
  assert.equal(s.declared, "change", "what the author wrote is still reported");
  assert.equal(s.keyBy, null, "no effective key: the block was refused");
  assert.equal(s.doc, null);
  assert.equal(s.errors[0].code, "read_scope_unexecutable");
});

test("the public surface is pinned: the gate and both prompts import these names", async () => {
  // scripts/check-tide-memory-domain.mjs (1.2) and the two judge prompts (1.3)
  // import this module by name. A rename is not a refactor: it is a break of the
  // contract this card hands to the next two cards, and it surfaces only when
  // the gate or a prompt module fails to load. Pin the surface here so the break
  // is red in this module's own test file instead of at the far end of the chain.
  const ns = await import("../lib/tide-memory-domain.js");
  assert.deepEqual(Object.keys(ns).sort(), [
    "TIDE_MEMORY_KEY_BY",
    "TIDE_MEMORY_KEY_BY_PATH",
    "TIDE_VERDICT_PAGE_ROOT",
    "tideMemoryKeyOf",
    "tideMemoryPolicyState",
    "verdictPageMetaLine",
    "verdictPagePath",
  ]);

  // Every state is printed with JSON.stringify by the gate. A field that does
  // not survive a JSON round-trip would print as a missing key and make the
  // report lie about a state it did observe; pin all three states to
  // byte-identical serialization.
  for (const manifest of [withKeyBy("change"), ROLES_MAIN, withKeyBy("sprint")]) {
    const s = tideMemoryPolicyState({ manifest, packId: PACK });
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  }
});
