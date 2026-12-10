// ACP preference plane: a configured model slug must reach doubao's argv as a
// model id it accepts (it refuses the whole session otherwise), and an unknown
// id passes through untouched (the agent's own error is the honest one).
import test from "node:test";
import assert from "node:assert/strict";
import { localAcpSpawnSpec } from "../server/acp-local-harnesses.js";

const modelArg = (spec) => spec.args[spec.args.indexOf("--model") + 1];

test("doubao: friendly slug maps to the native model id", () => {
  assert.equal(modelArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "deepseek-v4.1-flash" })), "person-deepseek-v4-1-flash-261017");
  assert.equal(modelArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "deepseek-flash" })), "person-deepseek-v4-1-flash-261017");
});

test("doubao: native id and display name pass through; absent = default id", () => {
  assert.equal(modelArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "person-deepseek-v4-1-flash-261017" })), "person-deepseek-v4-1-flash-261017");
  assert.equal(modelArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "DeepSeek V4.1 Flash" })), "DeepSeek V4.1 Flash");
  assert.equal(modelArg(localAcpSpawnSpec("doubao", { cwd: "/tmp" })), "person-deepseek-v4-1-flash-261017");
});
