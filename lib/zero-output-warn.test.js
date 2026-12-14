// Run: node --test lib/zero-output-warn.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { warnIfZero } from "./zero-output-warn.js";

const capture = () => {
  const lines = [];
  return { lines, log: (m) => lines.push(m) };
};

test("zero-output: 0 in / 0 out stays silent (legitimate empty)", () => {
  const { lines, log } = capture();
  warnIfZero({ inCount: 0, outCount: 0, label: "fresh cell", log });
  assert.deepEqual(lines, []);
});

test("zero-output: N in / N out stays silent", () => {
  const { lines, log } = capture();
  warnIfZero({ inCount: 3, outCount: 3, label: "healthy extraction", log });
  assert.deepEqual(lines, []);
});

test("zero-output: N in / 0 out warns with label and counts", () => {
  const { lines, log } = capture();
  warnIfZero({ inCount: 98, outCount: 0, label: "tide triage clusters", log });
  assert.deepEqual(lines, ["[zero-output] tide triage clusters: 98 in → 0 out"]);
});

test("zero-output: expectedEmpty suppresses the warn", () => {
  const { lines, log } = capture();
  warnIfZero({ inCount: 98, outCount: 0, label: "no matches", expectedEmpty: true, log });
  assert.deepEqual(lines, []);
});
