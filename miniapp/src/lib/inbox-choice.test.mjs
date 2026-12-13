// 裁决取值顺序必须与 web 一致:用户选择 > 服务端推荐 > 第一个选项。这条错了
// 用户「同意」的就不是界面上看到的那个选项。

import test from "node:test";
import assert from "node:assert/strict";
import { resolveChoice } from "./inbox-choice.ts";

const item = {
  recommendation: "transfer",
  options: [{ value: "approve", label: "批准" }, { value: "transfer", label: "转交" }],
};

test("user selection wins over recommendation", () => {
  assert.equal(resolveChoice(item, "approve"), "approve");
});

test("falls back to the server recommendation", () => {
  assert.equal(resolveChoice(item), "transfer");
});

test("falls back to the first option when no recommendation", () => {
  assert.equal(resolveChoice({ options: [{ value: "x", label: "X" }, { value: "y", label: "Y" }] }), "x");
});

test("empty when nothing is offered", () => {
  assert.equal(resolveChoice({}), "");
});
