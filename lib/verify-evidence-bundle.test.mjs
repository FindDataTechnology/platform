// verify-evidence-bundle: structure, integrity, customer-safe projection,
// HTML rendering, and CLI wiring (schema: verify-evidence-bundle/1).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildBundleFromSpec,
  buildCustomerView,
  bundleSummaryMarkdown,
  isSafeBundlePath,
  renderCustomerViewHtml,
  sha256Hex,
  validateCustomerView,
  validateVerifyEvidenceBundle,
  verifyBundleIntegrity,
  VERIFY_EVIDENCE_BUNDLE_SCHEMA,
  VERIFY_EVIDENCE_CUSTOMER_SCHEMA,
  VERIFY_EVIDENCE_SPEC_SCHEMA,
} from "./verify-evidence-bundle.js";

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