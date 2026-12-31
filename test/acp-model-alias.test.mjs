// ACP preference plane: a configured model slug must reach doubao's argv as a
// model id it accepts (it refuses the whole session otherwise), and an unknown
// id passes through untouched (the agent's own error is the honest one).
import test from "node:test";
import assert from "node:assert/strict";
import { localAcpSpawnSpec } from "../server/acp-local-harnesses.js";

const modelArg = (spec) => spec.args[spec.args.indexOf("--model") + 1];
const effortArg = (spec) => {
  const idx = spec.args.indexOf("--effort");
  return idx >= 0 ? spec.args[idx + 1] : null;
};
// localAcpSpawnSpec returns null when the harness binary is not installed
// (a CI runner has no doubao). The alias mapping needs the spec, so skip
// honestly there — a fabricated spec would assert the fixture, not the code.
const spec = localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "deepseek-v4.1-flash" });
const skipNoBinary = spec ? false : "doubao binary not installed on this host";

test("doubao: friendly slug maps to the native model id", { skip: skipNoBinary }, () => {
  assert.equal(modelArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "deepseek-v4.1-flash" })), "DeepSeek V4.1 Flash");
  assert.equal(modelArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "deepseek-flash" })), "DeepSeek V4.1 Flash");
});

test("doubao: native id and display name pass through; absent = default id", { skip: skipNoBinary }, () => {
  assert.equal(modelArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "person-deepseek-v4-1-flash-261017" })), "DeepSeek V4.1 Flash");
  assert.equal(modelArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "DeepSeek V4.1 Flash" })), "DeepSeek V4.1 Flash");
  assert.equal(modelArg(localAcpSpawnSpec("doubao", { cwd: "/tmp" })), "DeepSeek V4.1 Flash");
});

test("doubao: max effort only for models that support it; other models use their own default", { skip: skipNoBinary }, () => {
  assert.equal(effortArg(localAcpSpawnSpec("doubao", { cwd: "/tmp" })), "max", "default DeepSeek worker stays at max");
  assert.equal(effortArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "deepseek-v4.1-flash" })), "max");
  assert.equal(effortArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "豆包 2.1 Lite" })), null, "Lite does not accept max — let doubao pick its default");
  assert.equal(effortArg(localAcpSpawnSpec("doubao", { cwd: "/tmp", model: "豆包 2.1 Lite", effort: "high" })), "high");
});
