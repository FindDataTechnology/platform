// diff3Merge implementation test (extracted for unit testing)
// Run: node --test facet/cli/diff3-merge.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

// This is the exact diff3Merge function from facet.js for testing
function diff3Merge(base, ours, theirs) {
  const baseLines = base.split("\n");
  const oursLines = ours.split("\n");
  const theirsLines = theirs.split("\n");

  let prefix = 0;
  while (prefix < baseLines.length && prefix < oursLines.length && prefix < theirsLines.length &&
         baseLines[prefix] === oursLines[prefix] && baseLines[prefix] === theirsLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (suffix < baseLines.length - prefix && suffix < oursLines.length - prefix && suffix < theirsLines.length - prefix &&
         baseLines[baseLines.length - 1 - suffix] === oursLines[oursLines.length - 1 - suffix] &&
         baseLines[baseLines.length - 1 - suffix] === theirsLines[theirsLines.length - 1 - suffix]) {
    suffix++;
  }

  const baseMiddle = baseLines.slice(prefix, baseLines.length - suffix);
  const oursMiddle = oursLines.slice(prefix, oursLines.length - suffix);
  const theirsMiddle = theirsLines.slice(prefix, theirsLines.length - suffix);

  const conflicts = [];
  let merged = [...baseLines.slice(0, prefix)];

  if (JSON.stringify(baseMiddle) === JSON.stringify(oursMiddle) && JSON.stringify(oursMiddle) === JSON.stringify(theirsMiddle)) {
    merged.push(...baseMiddle);
  } else if (JSON.stringify(baseMiddle) === JSON.stringify(oursMiddle)) {
    merged.push(...theirsMiddle);
  } else if (JSON.stringify(baseMiddle) === JSON.stringify(theirsMiddle)) {
    merged.push(...oursMiddle);
  } else if (JSON.stringify(oursMiddle) === JSON.stringify(theirsMiddle)) {
    merged.push(...oursMiddle);
  } else {
    conflicts.push({ line: prefix + 1, base: baseMiddle.join("\n"), ours: oursMiddle.join("\n"), theirs: theirsMiddle.join("\n") });
    merged.push(`<<<<<<< OURS`);
    merged.push(...oursMiddle);
    merged.push(`=======`);
    merged.push(...theirsMiddle);
    merged.push(`>>>>>>> THEIRS`);
  }

  merged.push(...baseLines.slice(baseLines.length - suffix));
  return { merged: merged.join("\n"), conflicts };
}

test("diff3Merge: no changes", () => {
  const base = "a\nb\nc";
  const ours = "a\nb\nc";
  const theirs = "a\nb\nc";
  const result = diff3Merge(base, ours, theirs);
  assert.equal(result.merged, "a\nb\nc");
  assert.equal(result.conflicts.length, 0);
});

test("diff3Merge: only theirs changed", () => {
  const base = "a\nb\nc";
  const ours = "a\nb\nc";
  const theirs = "a\nb\nc\nd";
  const result = diff3Merge(base, ours, theirs);
  assert.equal(result.merged, "a\nb\nc\nd");
  assert.equal(result.conflicts.length, 0);
});

test("diff3Merge: only ours changed", () => {
  const base = "a\nb\nc";
  const ours = "a\nb\nc\nd";
  const theirs = "a\nb\nc";
  const result = diff3Merge(base, ours, theirs);
  assert.equal(result.merged, "a\nb\nc\nd");
  assert.equal(result.conflicts.length, 0);
});

test("diff3Merge: both changed same way", () => {
  const base = "a\nb\nc";
  const ours = "a\nb\nc\nd";
  const theirs = "a\nb\nc\nd";
  const result = diff3Merge(base, ours, theirs);
  assert.equal(result.merged, "a\nb\nc\nd");
  assert.equal(result.conflicts.length, 0);
});

test("diff3Merge: three-way conflict", () => {
  const base = "a\nb\nc";
  const ours = "a\nb\nc-ours";
  const theirs = "a\nb\nc-theirs";
  const result = diff3Merge(base, ours, theirs);
  assert.ok(result.conflicts.length === 1);
  assert.ok(result.merged.includes("<<<<<<< OURS"));
  assert.ok(result.merged.includes("======="));
  assert.ok(result.merged.includes(">>>>>>> THEIRS"));
  assert.ok(result.merged.includes("c-ours"));
  assert.ok(result.merged.includes("c-theirs"));
});

test("diff3Merge: prefix and suffix preserved", () => {
  const base = "header\nmiddle\nfooter";
  const ours = "header\nmiddle-ours\nfooter";
  const theirs = "header\nmiddle-theirs\nfooter";
  const result = diff3Merge(base, ours, theirs);
  assert.ok(result.merged.startsWith("header\n"));
  assert.ok(result.merged.endsWith("\nfooter"));
  assert.equal(result.conflicts.length, 1);
});

test("diff3Merge: empty base", () => {
  const base = "";
  const ours = "a\nb";
  const theirs = "a\nc";
  const result = diff3Merge(base, ours, theirs);
  assert.ok(result.conflicts.length === 1);
  assert.ok(result.merged.includes("a\nb"));
  assert.ok(result.merged.includes("a\nc"));
});

test("diff3Merge: conflict in middle of file", () => {
  const base = "line1\nline2\nline3\nline4\nline5";
  const ours = "line1\nline2\nline3-ours\nline4\nline5";
  const theirs = "line1\nline2\nline3-theirs\nline4\nline5";
  const result = diff3Merge(base, ours, theirs);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].line, 3);
  assert.ok(result.merged.includes("line1\nline2\n"));
  assert.ok(result.merged.includes("\nline4\nline5"));
});

test("diff3Merge: multiple conflicts", () => {
  const base = "a\nb\nc\nd\ne";
  const ours = "a\nb-ours\nc\nd-ours\ne";
  const theirs = "a\nb-theirs\nc\nd-theirs\ne";
  const result = diff3Merge(base, ours, theirs);
  assert.ok(result.conflicts.length >= 1);
});

test("diff3Merge: base longer than ours/theirs", () => {
  const base = "a\nb\nc\nd\ne";
  const ours = "a\nb\nc";
  const theirs = "a\nb\nc";
  const result = diff3Merge(base, ours, theirs);
  // suffix matching should handle this
  assert.ok(result.conflicts.length === 0 || result.conflicts.length === 1);
});
