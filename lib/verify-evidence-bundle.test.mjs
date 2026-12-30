// verify-evidence-bundle: structure, integrity, customer-safe projection,
// HTML rendering, and CLI wiring (schema: verify-evidence-bundle/1).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  applyVerifyEvidenceGateCheck,
  buildBundleFromSpec,
  buildCustomerView,
  bundleSummaryMarkdown,
  evaluateVerifyEvidenceGate,
  isSafeBundlePath,
  renderCustomerViewHtml,
  sha256Hex,
  validateCustomerView,
  validateVerifyEvidenceBundle,
  verifyBundleIntegrity,
  verifyEvidenceBundleDirRel,
  verifyEvidenceBundleInstructions,
  verifyEvidenceBundleRelPath,
  VERIFY_EVIDENCE_BUNDLE_SCHEMA,
  VERIFY_EVIDENCE_CUSTOMER_SCHEMA,
  VERIFY_EVIDENCE_GATE_CHECK_ID,
  VERIFY_EVIDENCE_SPEC_SCHEMA,
} from "./verify-evidence-bundle.js";
import { combinedJudgePromptOf } from "../server/tide-task-plan.js";
import { bundleCommitCandidates } from "../scripts/tide-regate.mjs";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020.js");
const addFormats = require("ajv-formats");
const ROOT = path.resolve(import.meta.dirname, "..");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function specOf(overrides = {}) {
  return {
    schema: VERIFY_EVIDENCE_SPEC_SCHEMA,
    bundleId: "bundle-test-1",
    changeId: "change-test",
    taskId: "task-1",
    title: "录音纪要验收",
    commit: "b54cdb4d4d",
    branch: "main",
    ciRunId: null,
    environment: { name: "本地 macOS + 隔离 PG + mock lane", kind: "local", platform: "390x844" },
    executedAt: "2026-12-26T03:00:00.000Z",
    verifier: "tide-verifier",
    verdict: "pass",
    summary: "界面交互与后端 HTTP 全链路分别验证通过。",
    checks: [
      { name: "unit", status: "pass", command: "node --test x", detail: "11/11" },
      { name: "http-e2e", status: "pass", command: "node --test y", detail: "3/3" },
    ],
    scenarios: [
      {
        id: "ui-flow",
        title: "手机界面录音到送入话题",
        customerTitle: "手机长录音、实时字幕与 AI 纪要",
        result: "pass",
        evidenceMode: "mixed",
        note: "界面来自真实导出包与浏览器交互；接口为本地 mock，后端路由由 HTTP E2E 单独覆盖。",
        steps: ["点击长录音", "暂停看到实时字幕", "停止生成 AI 纪要", "选择话题发送"],
        expected: "每个阶段在界面上可见并能完成话题送入",
        actual: "截图可见四阶段，发送请求携带编辑后的 minutesMarkdown",
        artifacts: [
          { id: "shot-1", kind: "screenshot", src: "src-1.png", file: "shots/01.png", caption: "暂停并显示实时转写", visibility: "customer" },
          { id: "trace-1", kind: "trace", src: "trace.txt", file: "traces/ui.txt", caption: "内部浏览器调用记录", visibility: "internal" },
        ],
      },
    ],
    customerView: {
      visible: true,
      title: "手机录音：从实时字幕到 AI 纪要进话题",
      summary: "用户可在手机上完成录音、查看实时字幕与 AI 纪要，并送入话题。",
      highlights: ["四张连续界面截图", "修正后的纪要随消息一起送入话题"],
      scenarioIds: ["ui-flow"],
    },
    redactions: ["截图不含账号、邮箱、令牌与内部路径"],
    repro: { commands: ["node --test scripts/verify-evidence-bundle.test.mjs"], notes: "fixture 只在本机密文目录内生成。" },
    ...overrides,
  };
}

function setupFixture(spec = specOf()) {
  const dir = mkdtempSync(path.join(tmpdir(), "verify-bundle-"));
  writeFileSync(path.join(dir, "src-1.png"), PNG);
  writeFileSync(path.join(dir, "trace.txt"), "GET /api/x -> 200\n");
  writeFileSync(path.join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  return dir;
}

function ajvFor(schemaFile) {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  const schema = JSON.parse(readFileSync(path.join(ROOT, "schemas", schemaFile), "utf8"));
  return ajv.compile(schema);
}

test("buildBundleFromSpec writes bundle/summary/customer view with pinned hashes", () => {
  const dir = setupFixture();
  const out = path.join(dir, "out");
  try {
    const built = buildBundleFromSpec({ specPath: path.join(dir, "spec.json"), outDir: out });
    assert.equal(built.validation.ok, true);
    assert.equal(built.integrity.ok, true);
    assert.equal(built.integrity.checked, 2);
    assert.equal(built.bundle.schema, VERIFY_EVIDENCE_BUNDLE_SCHEMA);
    assert.equal(built.bundle.scenarios[0].artifacts[0].sha256, sha256Hex(PNG));
    assert.equal(built.bundle.scenarios[0].artifacts[0].bytes, PNG.length);
    for (const f of ["bundle.json", "summary.md", "customer-view.json", "customer-view.html"]) {
      assert.ok(existsSync(path.join(out, f)), `${f} written`);
    }
    const bundle = JSON.parse(readFileSync(path.join(out, "bundle.json"), "utf8"));
    const customer = JSON.parse(readFileSync(path.join(out, "customer-view.json"), "utf8"));
    assert.equal(customer.schema, VERIFY_EVIDENCE_CUSTOMER_SCHEMA);
    assert.equal(customer.scenarios.length, 1);
    assert.deepEqual(customer.scenarios[0].artifacts.map((a) => a.id), ["shot-1"], "internal trace never enters customer view");
    assert.equal(customer.scenarios[0].artifacts[0].url, "shots/01.png");
    assert.match(readFileSync(path.join(out, "summary.md"), "utf8"), /## Scenarios[\s\S]*ui-flow/);

    // JSON Schema files agree with the TS-free validator on the built bundle/view.
    const validateBundle = ajvFor("verify-evidence-bundle-1.schema.json");
    assert.equal(validateBundle(bundle), true, JSON.stringify(validateBundle.errors));
    const validateCustomer = ajvFor("verify-evidence-customer-1.schema.json");
    assert.equal(validateCustomer(customer), true, JSON.stringify(validateCustomer.errors));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("integrity fails closed on altered bytes, missing file, and path escape", () => {
  const dir = setupFixture();
  const out = path.join(dir, "out");
  try {
    const { bundle } = buildBundleFromSpec({ specPath: path.join(dir, "spec.json"), outDir: out });
    assert.equal(verifyBundleIntegrity({ bundle, rootDir: out }).ok, true);

    writeFileSync(path.join(out, "shots/01.png"), Buffer.concat([PNG, Buffer.from("x")]));
    const tampered = verifyBundleIntegrity({ bundle, rootDir: out });
    assert.equal(tampered.ok, false);
    assert.ok(tampered.errors.some((e) => e.includes("sha256_mismatch")));

    const missing = structuredClone(bundle);
    missing.scenarios[0].artifacts[0].path = "shots/nope.png";
    assert.ok(verifyBundleIntegrity({ bundle: missing, rootDir: out }).errors.some((e) => e.includes("missing")));

    const escaped = structuredClone(bundle);
    escaped.scenarios[0].artifacts[0].path = "../outside.png";
    const esc = verifyBundleIntegrity({ bundle: escaped, rootDir: out });
    assert.equal(esc.ok, false);
    assert.ok(esc.errors.some((e) => e.includes("path_escapes_bundle")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validation enforces honest evidence modes and pass-only customer scenarios", () => {
  const dir = setupFixture();
  const out = path.join(dir, "out");
  try {
    const { bundle } = buildBundleFromSpec({ specPath: path.join(dir, "spec.json"), outDir: out });
    assert.equal(validateVerifyEvidenceBundle(bundle).ok, true);

    const missingNote = structuredClone(bundle);
    delete missingNote.scenarios[0].note;
    assert.ok(validateVerifyEvidenceBundle(missingNote).errors.some((e) => e.includes("note: required")));

    const badCustomer = structuredClone(bundle);
    badCustomer.scenarios[0].result = "fail";
    assert.ok(validateVerifyEvidenceBundle(badCustomer).errors.some((e) => e.includes("only shows pass scenarios")));

    const unknownCustomer = structuredClone(bundle);
    unknownCustomer.customerView.scenarioIds = ["ghost"];
    assert.ok(validateVerifyEvidenceBundle(unknownCustomer).errors.some((e) => e.includes("unknown scenario ghost")));

    const malformedCommit = structuredClone(bundle);
    malformedCommit.commit = "not-a-sha";
    assert.ok(validateVerifyEvidenceBundle(malformedCommit).errors.some((e) => e.includes("commit:")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("customer projection drops internal artifacts and refuses leaked emails/tokens", () => {
  const dir = setupFixture();
  const out = path.join(dir, "out");
  try {
    const { bundle } = buildBundleFromSpec({ specPath: path.join(dir, "spec.json"), outDir: out });
    const view = buildCustomerView(bundle, { artifactUrl: (p) => `/api/tide/evidence?path=${encodeURIComponent(`bundle/${p}`)}` });
    assert.equal(view.scenarios[0].artifacts.length, 1);
    assert.match(view.scenarios[0].artifacts[0].url, /^\/api\/tide\/evidence\?path=/);
    assert.equal("steps" in view.scenarios[0], false, "technical steps stay internal");
    assert.equal("commit" in view, false, "commit stays internal");
    assert.equal(validateCustomerView(view).ok, true);

    const leaked = structuredClone(view);
    leaked.summary = "联系 owner@corp.test 获取 token sk-1234567890abcdef";
    const checked = validateCustomerView(leaked);
    assert.equal(checked.ok, false);
    assert.ok(checked.errors.some((e) => e.includes("email")));
    assert.ok(checked.errors.some((e) => e.includes("openai_key")));

    // A customer-visible caption containing an email makes build fail before publish.
    const unsafeSpec = specOf();
    unsafeSpec.scenarios[0].artifacts[0].caption = "owner@corp.test 的截图";
    const dir2 = setupFixture(unsafeSpec);
    try {
      assert.throws(
        () => buildBundleFromSpec({ specPath: path.join(dir2, "spec.json"), outDir: path.join(dir2, "out") }),
        /not safe to publish/,
      );
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HTML rendering escapes text and includes screenshots/videos/traces", () => {
  const view = {
    schema: VERIFY_EVIDENCE_CUSTOMER_SCHEMA,
    bundleId: "b<1>",
    title: "标题 <script>",
    outcome: "pass",
    outcomeLabel: "已通过验收",
    summary: "摘要 & 说明",
    highlights: ["要点 <b>"],
    verifiedAt: "2026-12-26T03:00:00.000Z",
    environment: "本地",
    scenarios: [
      {
        id: "s1",
        title: "场景",
        result: "pass",
        evidenceMode: "real",
        note: null,
        expected: "e",
        actual: "a",
        artifacts: [
          { id: "a1", kind: "screenshot", caption: "图", url: "shots/a.png", sha256: "a".repeat(64), bytes: 1 },
          { id: "a2", kind: "video", caption: "视频", url: "clips/b.mp4", sha256: "b".repeat(64), bytes: 2 },
          { id: "a3", kind: "trace", caption: "日志", url: "traces/c.txt", sha256: "c".repeat(64), bytes: 3 },
        ],
      },
    ],
    redactions: [],
  };
  const html = renderCustomerViewHtml(view);
  assert.match(html, /<!doctype html>/);
  assert.match(html, /<img src="shots\/a\.png"/);
  assert.match(html, /<video src="clips\/b\.mp4"/);
  assert.match(html, /traces\/c\.txt/);
  assert.equal(html.includes("<script>"), false);
  assert.match(html, /标题 &lt;script&gt;/);
});

test("summary markdown includes checks, scenarios, artifacts, and reproduce commands", () => {
  const dir = setupFixture();
  const out = path.join(dir, "out");
  try {
    const { bundle } = buildBundleFromSpec({ specPath: path.join(dir, "spec.json"), outDir: out });
    const md = bundleSummaryMarkdown(bundle);
    assert.match(md, /\| unit \| pass \|/);
    assert.match(md, /evidenceMode: \*\*mixed\*\*/);
    assert.match(md, /shots\/01\.png/);
    assert.match(md, /node --test scripts\/verify-evidence-bundle\.test\.mjs/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI build / validate / customer round-trips and rejects a tampered bundle", () => {
  const dir = setupFixture();
  const out = path.join(dir, "out");
  const cli = path.join(ROOT, "scripts/verify-evidence-bundle.mjs");
  try {
    const built = JSON.parse(execFileSync(process.execPath, [cli, "build", "--spec", path.join(dir, "spec.json"), "--out", out], { encoding: "utf8" }));
    assert.equal(built.ok, true);
    assert.equal(built.bundleId, "bundle-test-1");

    const validated = execFileSync(process.execPath, [cli, "validate", path.join(out, "bundle.json")], { encoding: "utf8" });
    assert.match(validated, /^OK verify-evidence-bundle\/1 bundle-test-1/);

    const customer = JSON.parse(execFileSync(process.execPath, [cli, "customer", path.join(out, "bundle.json")], { encoding: "utf8" }));
    assert.equal(customer.ok, true);
    assert.equal(customer.scenarios, 1);

    writeFileSync(path.join(out, "shots/01.png"), Buffer.from("tampered"));
    assert.throws(() => execFileSync(process.execPath, [cli, "validate", path.join(out, "bundle.json")], { encoding: "utf8", stdio: "pipe" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isSafeBundlePath accepts nested relative paths and rejects traversal/absolute", () => {
  assert.equal(isSafeBundlePath("shots/01-paused.png"), true);
  assert.equal(isSafeBundlePath("traces/http-e2e.txt"), true);
  assert.equal(isSafeBundlePath("../escape.png"), false);
  assert.equal(isSafeBundlePath("/etc/passwd"), false);
  assert.equal(isSafeBundlePath("shots/../x.png"), false);
  assert.equal(isSafeBundlePath("shots\\x.png"), false);
  assert.equal(isSafeBundlePath("C:/x.png"), false);
});

// ── Gate integration: evaluate / fold / prompt (tide-regate contract) ────────

function bundleInWorktree({ changeId = "change-test", commit = "b54cdb4d4d", customer = true } = {}) {
  const worktree = mkdtempSync(path.join(tmpdir(), "verify-gate-wt-"));
  const dir = path.join(worktree, verifyEvidenceBundleDirRel(changeId));
  mkdirSync(path.dirname(dir), { recursive: true });
  const srcDir = path.join(worktree, "src");
  mkdirSync(srcDir, { recursive: true });
  writeFileSync(path.join(srcDir, "shot.png"), PNG);
  writeFileSync(path.join(srcDir, "trace.txt"), "GET /api/x -> 200\n");
  const spec = specOf({
    changeId,
    commit,
    scenarios: [{
      id: "ui-flow",
      title: "界面交互",
      result: "pass",
      evidenceMode: "real",
      steps: ["打开页面", "点击按钮"],
      expected: "按钮可用",
      actual: "点击后界面更新并返回 200",
      artifacts: [
        { id: "shot-1", kind: "screenshot", src: "../src/shot.png", file: "shots/01.png", caption: "界面截图", visibility: customer ? "customer" : "internal" },
        { id: "trace-1", kind: "trace", src: "../src/trace.txt", file: "traces/ui.txt", caption: "内部记录", visibility: "internal" },
      ],
    }],
    customerView: customer ? {
      visible: true,
      title: "界面验收",
      summary: "关键界面已实测通过",
      highlights: ["界面截图"],
      scenarioIds: ["ui-flow"],
    } : { visible: false },
  });
  writeFileSync(path.join(srcDir, "spec.json"), JSON.stringify(spec, null, 2));
  buildBundleFromSpec({ specPath: path.join(srcDir, "spec.json"), outDir: dir });
  return { worktree, dir };
}

test("evaluateVerifyEvidenceGate passes a real UI bundle with customer view and pins HEAD", () => {
  const { worktree } = bundleInWorktree();
  try {
    const r = evaluateVerifyEvidenceGate({
      workspace: worktree,
      changeId: "change-test",
      headSha: "b54cdb4d4d0241897ddd105b5eeb52227400a8c9",
      changedFiles: ["facet/web/src/HumanBoardView.tsx", "lib/x.js"],
    });
    assert.equal(r.ok, true, r.detail);
    assert.equal(r.status, "pass");
    assert.equal(r.customerVisible, true);
    assert.match(r.detail, /scenarios=1 artifacts=2 customerView=visible/);
  } finally { rmSync(worktree, { recursive: true, force: true }); }
});

test("evaluateVerifyEvidenceGate blocks missing, invalid, tampered, wrong-change and wrong-commit bundles", () => {
  // missing
  {
    const worktree = mkdtempSync(path.join(tmpdir(), "verify-gate-missing-"));
    try {
      const r = evaluateVerifyEvidenceGate({ workspace: worktree, changeId: "change-test", headSha: "b54cdb4d4d000000000000000000000000000000" });
      assert.equal(r.ok, false);
      assert.match(r.detail, /missing openspec\/changes\/change-test\/notes\/verify-evidence\/bundle\.json/);
    } finally { rmSync(worktree, { recursive: true, force: true }); }
  }
  // tampered
  {
    const { worktree, dir } = bundleInWorktree();
    try {
      writeFileSync(path.join(dir, "shots/01.png"), Buffer.from("tampered"));
      const r = evaluateVerifyEvidenceGate({ workspace: worktree, changeId: "change-test", headSha: "b54cdb4d4d0241897ddd105b5eeb52227400a8c9" });
      assert.equal(r.ok, false);
      assert.match(r.detail, /integrity failed/);
    } finally { rmSync(worktree, { recursive: true, force: true }); }
  }
  // wrong changeId
  {
    const { worktree } = bundleInWorktree({ changeId: "change-test" });
    try {
      const r = evaluateVerifyEvidenceGate({ workspace: worktree, changeId: "other-change", headSha: "b54cdb4d4d0241897ddd105b5eeb52227400a8c9" });
      assert.equal(r.ok, false);
      // default path for other-change does not exist -> missing first
      assert.match(r.detail, /missing openspec\/changes\/other-change/);
      // explicit path to the existing bundle -> changeId mismatch
      const r2 = evaluateVerifyEvidenceGate({ workspace: worktree, changeId: "other-change", bundlePath: verifyEvidenceBundleRelPath("change-test"), headSha: "b54cdb4d4d0241897ddd105b5eeb52227400a8c9" });
      assert.equal(r2.ok, false);
      assert.match(r2.detail, /changeId mismatch/);
    } finally { rmSync(worktree, { recursive: true, force: true }); }
  }
  // wrong commit
  {
    const { worktree } = bundleInWorktree({ commit: "1111111" });
    try {
      const r = evaluateVerifyEvidenceGate({ workspace: worktree, changeId: "change-test", headSha: "b54cdb4d4d0241897ddd105b5eeb52227400a8c9" });
      assert.equal(r.ok, false);
      assert.match(r.detail, /commit mismatch/);
    } finally { rmSync(worktree, { recursive: true, force: true }); }
  }
  // invalid structure (truncate bundle)
  {
    const { worktree, dir } = bundleInWorktree();
    try {
      writeFileSync(path.join(dir, "bundle.json"), JSON.stringify({ schema: "wrong" }));
      const r = evaluateVerifyEvidenceGate({ workspace: worktree, changeId: "change-test" });
      assert.equal(r.ok, false);
      assert.match(r.detail, /invalid bundle/);
    } finally { rmSync(worktree, { recursive: true, force: true }); }
  }
});

test("evaluateVerifyEvidenceGate requires customer visual evidence for UI changes, not for non-UI", () => {
  const { worktree } = bundleInWorktree({ customer: false });
  try {
    const ui = evaluateVerifyEvidenceGate({
      workspace: worktree,
      changeId: "change-test",
      headSha: "b54cdb4d4d0241897ddd105b5eeb52227400a8c9",
      changedFiles: ["web/src/pages/TideBoardPage.tsx"],
    });
    assert.equal(ui.ok, false);
    assert.match(ui.detail, /UI change .* requires customerView\.visible=true/);
    const nonUi = evaluateVerifyEvidenceGate({
      workspace: worktree,
      changeId: "change-test",
      headSha: "b54cdb4d4d0241897ddd105b5eeb52227400a8c9",
      changedFiles: ["lib/verify-evidence-bundle.js", "docs/x.md"],
    });
    assert.equal(nonUi.ok, true, nonUi.detail);
    assert.equal(nonUi.customerVisible, false);
  } finally { rmSync(worktree, { recursive: true, force: true }); }
});

test("real sample bundle passes the gate (UI change, customer screenshots, pinned commit)", () => {
  const sampleDir = path.join(ROOT, "docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226");
  const r = evaluateVerifyEvidenceGate({
    workspace: ROOT,
    changeId: "zhiyu-mobile-recording-minutes",
    headSha: "b54cdb4d4d0241897ddd105b5eeb52227400a8c9",
    changedFiles: ["app/src/components/RecordingPanel.tsx", "lib/x.js"],
    bundlePath: path.join(sampleDir, "bundle.json"),
  });
  assert.equal(r.ok, true, r.detail);
  assert.equal(r.customerVisible, true);
  assert.match(r.detail, /scenarios=3 artifacts=9/);
});

test("applyVerifyEvidenceGateCheck folds a failed bundle into block without touching the four required ids", () => {
  const base = { ok: true, verdict: "pass", checks: [{ id: "file-whitelist", status: "pass" }, { id: "ci", status: "pass" }, { id: "acceptance", status: "pass" }, { id: "openspec", status: "pass" }], missing: [] };
  const pass = applyVerifyEvidenceGateCheck(base, { ok: true, bundleRel: "openspec/changes/x/notes/verify-evidence/bundle.json", customerVisible: true });
  assert.equal(pass.verdict, "pass");
  assert.equal(pass.ok, true);
  assert.equal(pass.checks.length, 5);
  assert.equal(pass.checks.find((c) => c.id === VERIFY_EVIDENCE_GATE_CHECK_ID).status, "pass");

  const fail = applyVerifyEvidenceGateCheck(base, { ok: false, details: "x", detail: "missing bundle", errors: ["missing bundle"] });
  assert.equal(fail.verdict, "block");
  assert.equal(fail.ok, false);
  assert.ok(fail.missing.includes(VERIFY_EVIDENCE_GATE_CHECK_ID));
  const c = fail.checks.find((x) => x.id === VERIFY_EVIDENCE_GATE_CHECK_ID);
  assert.equal(c.status, "fail");
  assert.equal(c.reason, "missing bundle");
  assert.deepEqual(c.evidence.errors, ["missing bundle"]);

  const envBase = { ok: false, verdict: "env_gated_pending", checks: [...base.checks, { id: "acceptance", status: "unknown" }], missing: ["acceptance"] };
  const envPass = applyVerifyEvidenceGateCheck(envBase, { ok: true, bundleRel: "bundle.json", customerVisible: false });
  assert.equal(envPass.verdict, "env_gated_pending");
  const envFail = applyVerifyEvidenceGateCheck(envBase, { ok: false, detail: "missing" });
  assert.equal(envFail.verdict, "block");
});

test("verifier prompt and combined judge prompt name the same bundle path and gate rules", () => {
  const change = "change-test";
  const combinedTaskId = "bl-change-test--review-verify";
  const fromHelper = verifyEvidenceBundleInstructions(change, "openspec", { taskId: combinedTaskId });
  // The combined judge prompt can be called for real (module-scope export).
  const combined = combinedJudgePromptOf(change, "openspec", { row: { taskId: combinedTaskId } });
  for (const line of fromHelper) assert.ok(combined.includes(line), "combined prompt carries the shared bundle instruction");
  assert.ok(combined.includes("openspec/changes/change-test/notes/verify-evidence/bundle.json"));
  assert.ok(combined.includes("node scripts/verify-evidence-bundle.mjs build"));
  assert.ok(combined.includes("verify-evidence-bundle"));
  assert.ok(combined.includes("customerView.visible=true"));
  assert.ok(combined.includes("FINAL STEP 2"));

  // verifierPromptFor is defined inside main() (not importable); pin its wiring
  // to the SAME helper so the two worker prompts cannot drift apart.
  const backlog = readFileSync(path.join(ROOT, "scripts/tide-run-backlog.mjs"), "utf8");
  const start = backlog.indexOf("function verifierPromptFor(");
  assert.ok(start > 0, "verifierPromptFor exists");
  const nextAt = backlog.slice(start + 1).search(/\n(?:export )?function /);
  const end = nextAt === -1 ? backlog.length : start + 1 + nextAt;
  assert.ok(end > start, "verifierPromptFor body has a boundary");
  const body = backlog.slice(start, end);
  assert.ok(body.includes("...verifyEvidenceBundleInstructions(change, openspecRoot, { taskId: row?.taskId ?? taskId ?? null })"), "verifier prompt spreads the shared helper");
  const helperAt = body.indexOf("...verifyEvidenceBundleInstructions(");
  const finalAt = body.indexOf("FINAL STEP（不落台账");
  assert.ok(helperAt > 0 && finalAt > helperAt, "bundle instructions precede the FINAL STEP ledger verb");
  assert.ok(body.includes("verify-evidence-bundle"), "verifier prompt names the gate check");
});

test("tide-regate wires the bundle evaluation into verify/combined cards only", () => {
  const src = readFileSync(path.join(ROOT, "scripts/tide-regate.mjs"), "utf8");
  assert.match(src, /evaluateVerifyEvidenceGate/);
  assert.match(src, /applyVerifyEvidenceGateCheck/);
  assert.match(src, /if \(!mergedSha && isVerifyEvidenceCard\(task\)\)/);
  assert.match(src, /endsWith\("--review-verify"\)/);
  assert.match(src, /requiredValue\(flags, "evidence-bundle"\)/);
});


test("bundle commit candidates include notes-only delivery commits but stop at a code commit", () => {
  const wt = mkdtempSync(path.join(tmpdir(), "verify-gate-git-"));
  const git = (args) => execFileSync("git", ["-C", wt, ...args], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } }).trim();
  try {
    git(["init", "-q"]);
    mkdirSync(path.join(wt, "lib"), { recursive: true });
    writeFileSync(path.join(wt, "lib/x.js"), "export const x = 1;\n");
    git(["add", "lib/x.js"]);
    git(["commit", "-q", "-m", "feature"]);
    const codeSha = git(["rev-parse", "HEAD"]);
    const notesDir = path.join(wt, "openspec/changes/change-test/notes/verify-evidence");
    mkdirSync(notesDir, { recursive: true });
    writeFileSync(path.join(notesDir, "bundle.json"), "{}\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "verify notes"]);
    const notesSha = git(["rev-parse", "HEAD"]);
    writeFileSync(path.join(notesDir, "summary.md"), "# summary\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "verify notes 2"]);
    const notesSha2 = git(["rev-parse", "HEAD"]);

    const cands = bundleCommitCandidates(wt, "change-test");
    assert.deepEqual(cands, [notesSha2, notesSha, codeSha], "walks only the notes-only tail");
    assert.equal(bundleCommitCandidates(wt, "other-change").length, 1, "a commit touching another change is not notes-only for this change");

    // A bundle pinned at codeSha stays valid after tide commits the notes on top.
    writeFileSync(path.join(wt, "lib/y.js"), "export const y = 2;\n");
    git(["add", "lib/y.js"]);
    git(["commit", "-q", "-m", "feature 2"]);
    const head2 = git(["rev-parse", "HEAD"]);
    const cands2 = bundleCommitCandidates(wt, "change-test");
    assert.deepEqual(cands2, [head2], "a new code commit ends the notes-only tail");
  } finally {
    rmSync(wt, { recursive: true, force: true });
  }
});

test("evaluateVerifyEvidenceGate accepts a notes-only head above the pinned bundle commit", () => {
  const { worktree } = bundleInWorktree({ commit: "b54cdb4d4d" });
  try {
    // Simulates: bundle pinned code commit b54c..., then tide committed notes -> HEAD is newer.
    const r = evaluateVerifyEvidenceGate({
      workspace: worktree,
      changeId: "change-test",
      headSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      acceptableCommits: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "b54cdb4d4d0241897ddd105b5eeb52227400a8c9"],
      changedFiles: ["facet/web/src/HumanBoardView.tsx"],
    });
    assert.equal(r.ok, true, r.detail);
    const rBad = evaluateVerifyEvidenceGate({
      workspace: worktree,
      changeId: "change-test",
      headSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      acceptableCommits: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      changedFiles: ["facet/web/src/HumanBoardView.tsx"],
    });
    assert.equal(rBad.ok, false);
    assert.match(rBad.detail, /commit mismatch/);
  } finally { rmSync(worktree, { recursive: true, force: true }); }
});
