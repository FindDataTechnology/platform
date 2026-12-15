// verify-evidence 纯函数判据（verify-evidence-required 1.1）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { touchesUiFace, hasVisualEvidence, requiresVisualEvidence, PLATFORMS } from "./verify-evidence.js";

test("touchesUiFace：web/ 的 tsx/css 命中；纯后端不命中", () => {
  assert.equal(touchesUiFace(["web/src/App.tsx"]), true);
  assert.equal(touchesUiFace(["facet/web/src/a.css"]), true);
  assert.equal(touchesUiFace(["server/tide-gate.js"]), false);
  assert.equal(touchesUiFace(["scripts/tide.mjs", "lib/x.js"]), false);
  assert.equal(touchesUiFace([]), false);
});

test("hasVisualEvidence：browser-steps + screenshot/record 才算", () => {
  assert.equal(hasVisualEvidence({ kind: "browser-steps", steps: [{ screenshot: true }] }), true);
  assert.equal(hasVisualEvidence({ kind: "browser-steps", steps: [{ record: true }] }), true);
  assert.equal(hasVisualEvidence({ kind: "browser-steps", steps: ["- screenshot: true"] }), true);
  // 负例：browser-steps 但只有 goto/assertText
  assert.equal(hasVisualEvidence({ kind: "browser-steps", steps: [{ goto: "https://x" }, { assertText: "hi" }] }), false);
  // 负例：非 browser-steps 的判据
  assert.equal(hasVisualEvidence({ kind: "command-succeeds", steps: [{ screenshot: true }] }), false);
  assert.equal(hasVisualEvidence({ kind: "browser-steps", steps: [] }), false);
});

test("requiresVisualEvidence：UI change 无截图判据 → 红且点名", () => {
  const r = requiresVisualEvidence({
    files: ["web/src/App.tsx", "scripts/x.mjs"],
    acceptance: [{ id: "a", kind: "command-succeeds", command: "node --test x" }],
  });
  assert.equal(r.required, true);
  assert.equal(r.ok, false);
  assert.match(r.reason, /browser-steps/);
  assert.match(r.reason, /web\/src\/App\.tsx/);
});

test("负例：UI change 有截图判据 → 绿", () => {
  const r = requiresVisualEvidence({
    files: ["web/src/App.tsx"],
    acceptance: [{ id: "v", kind: "browser-steps", steps: [{ goto: "https://p/login" }, { screenshot: true }] }],
  });
  assert.equal(r.required, true);
  assert.equal(r.ok, true);
});

test("负例：非 UI change 不强制（避免表演性截图）", () => {
  const r = requiresVisualEvidence({
    files: ["server/tide-gate.js"],
    acceptance: [{ id: "a", kind: "command-succeeds", command: "node --test x" }],
  });
  assert.equal(r.required, false);
  assert.equal(r.ok, true);
});

test("分卡形态：{taskId: [...]} 摊平后判", () => {
  const r = requiresVisualEvidence({
    files: ["web/src/App.tsx"],
    acceptance: { "t--1.1": [{ kind: "command-succeeds" }], "t--2.1": [{ kind: "browser-steps", steps: [{ screenshot: true }] }] },
  });
  assert.equal(r.ok, true, "任一分卡有截图证据即满足");
});

test("平台维度预留给独立 change", () => {
  assert.deepEqual([...PLATFORMS], ["web", "android", "ios", "miniprogram", "desktop"]);
});
