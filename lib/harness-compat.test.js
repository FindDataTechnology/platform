// tide-facet-harness-compat-matrix: the matrix data + everything that reads it.
// Run: node --test lib/harness-compat.test.js
//
// These are pure tests on purpose: the matrix IS data, and every consumer
// (render, mitigations, doctor verdicts, pack cross-check, doc gate) takes its
// inputs as arguments. A test that needed a real qwen install to say "qwen needs
// approvalMode=auto" would be testing the machine, not the claim.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  HARNESS_COMPAT,
  HARNESS_COMPAT_TARGETS,
  MODEL_KEY_TARGETS,
  harnessCompat,
  matrixRows,
  renderMatrixText,
  renderMatrixMarkdown,
  applyJsonMitigations,
  applyInstallMitigations,
  ensureCodexTopLevel,
  codexProviderOf,
  modelKeyInTarget,
  configuredMcpServers,
  evaluateHarnessConfig,
  mitigationNotes,
  harnessCompatErrors,
  checkPackCompat,
  compatTargetsOf,
} from "./harness-compat.mjs";
import { installHarnessIds } from "./harness-catalog.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

test("matrix covers exactly the 13 install targets the harness catalog ships", () => {
  assert.equal(HARNESS_COMPAT_TARGETS.length, 13);
  assert.deepEqual([...HARNESS_COMPAT_TARGETS].sort(), installHarnessIds().sort());
  assert.deepEqual(Object.keys(HARNESS_COMPAT).sort(), [...HARNESS_COMPAT_TARGETS].sort());
});

test("exactly 9 targets get a model key written; skills-only targets say so", () => {
  assert.equal(MODEL_KEY_TARGETS.length, 9);
  for (const id of HARNESS_COMPAT_TARGETS) {
    const row = HARNESS_COMPAT[id];
    assert.equal(typeof row.writeModelKey, "boolean", `${id}: writeModelKey`);
    if (row.writeModelKey) {
      assert.ok(row.configFile && row.configPath && row.configKind, `${id}: model-key targets must name a config file`);
      assert.match(row.configFile, /^~\/./, `${id}: display path is tilde-rooted`);
    } else {
      assert.equal(row.configFile, null, `${id}: skills-only target must not claim a config file`);
      assert.match(row.keyWrite, /不写模型键/, `${id}: keyWrite must admit it writes no key`);
    }
  }
  // The four the proposal names explicitly: Cursor/WorkBuddy/ZCode/Trae.
  assert.deepEqual(
    HARNESS_COMPAT_TARGETS.filter((t) => !HARNESS_COMPAT[t].writeModelKey).sort(),
    ["cursor", "trae", "workbuddy", "zcode"],
  );
});

test("every row carries a parseable config location, an MCP story, pitfalls and a self-check", () => {
  for (const id of HARNESS_COMPAT_TARGETS) {
    const row = HARNESS_COMPAT[id];
    assert.equal(row.target, id, `${id}: target key matches`);
    if (row.configKind) assert.ok(["json", "toml", "yaml"].includes(row.configKind), `${id}: configKind`);
    assert.ok(row.mcp.file && row.mcp.key && row.mcp.shape, `${id}: MCP file/key/shape`);
    assert.ok(row.mcp.mcpPath && !row.mcp.mcpPath.startsWith("~"), `${id}: mcpPath must be HOME-relative`);
    assert.ok(["json", "toml", "yaml"].includes(row.mcp.mcpKind), `${id}: mcpKind`);
    assert.ok(row.pitfalls.length >= 1, `${id}: at least one known pitfall`);
    assert.ok(row.selfCheck.length >= 2, `${id}: facet-side self-check commands`);
    assert.ok(row.selfCheck.every((c) => typeof c === "string" && c.length > 0), `${id}: selfCheck entries`);
  }
});

test("matrix keys stay in sync with the CLI's own target tables (MCP_TARGETS / SKILLS_SUBDIR)", async (t) => {
  // Importing the CLI pulls its npm deps (@finddatatechnology/run-card, …). On a
  // dependency-less checkout the import cannot resolve — that is an environment
  // fact, not a matrix defect, so say so loudly and skip instead of faking a
  // pass. CI installs deps and runs this for real.
  let cli;
  try {
    cli = await import("../facet/cli/facet.js");
  } catch (e) {
    if (e?.code === "ERR_MODULE_NOT_FOUND") {
      t.diagnostic(`skipped: facet/cli deps not installed here (${e.message.split("\n")[0]})`);
      return t.skip("facet/cli deps missing on this machine");
    }
    throw e;
  }
  assert.deepEqual(Object.keys(cli.SKILLS_SUBDIR).sort(), [...HARNESS_COMPAT_TARGETS].sort());
  assert.deepEqual(Object.keys(cli.MCP_TARGETS).sort(), [...HARNESS_COMPAT_TARGETS].sort());
});

test("harnessCompat rejects a typo with the valid set, never undefined", () => {
  assert.throws(() => harnessCompat("curser"), /不支持的目标「curser」.*claude-code/);
  assert.equal(harnessCompat("QWEN").target, "qwen"); // case-insensitive, like --target
});

// ── CLI viewing face (task 1.3) ─────────────────────────────────────────────

test("facet harness matrix --target qwen shows the qwen-only row", () => {
  const text = renderMatrixText({ target: "qwen" });
  assert.match(text, /^qwen · 模型键写入 ✓/m);
  assert.match(text, /~\/\.qwen\/settings\.json/);
  assert.match(text, /modelProviders\.openai/, "key write shape is named");
  assert.match(text, /mcpServers/, "MCP container is named");
  assert.match(text, /httpUrl/, "qwen/gemini's httpUrl quirk is named");
  assert.match(text, /Pending approval/, "approval gate pitfall");
  assert.match(text, /qwen mcp approve/, "approval command is named");
  assert.match(text, /tools\.approvalMode = "auto"/, "auto mitigation is named");
  assert.match(text, /facet doctor --target qwen/, "self-check command");
  // A single-target view must not leak the other 12 rows.
  assert.doesNotMatch(text, /claude-code · 模型键写入/);
});

test("facet harness matrix with no target prints the full 13-target table", () => {
  const text = renderMatrixText();
  assert.match(text, /13 个安装目标 \/ 9 个写模型键/);
  for (const id of HARNESS_COMPAT_TARGETS) assert.ok(text.includes(id), `row missing: ${id}`);
  // Column set required by the task: target / model key / config+write / MCP / pitfall / self-check.
  for (const col of ["安装目标", "模型键", "模型键配置 / 键写入", "MCP 配置", "已知坑（首条）", "自检"]) {
    assert.ok(text.includes(col), `column missing: ${col}`);
  }
  assert.match(text, /facet harness matrix --target <t>/, "points at the detail view");
});

test("facet harness matrix CLI is wired: full table, single target, and --json", () => {
  const cli = path.join(REPO, "facet", "cli", "facet.js");
  const full = spawnSync(process.execPath, [cli, "harness", "matrix"], { encoding: "utf8" });
  assert.equal(full.status, 0, full.stderr);
  assert.match(full.stdout, /13 个安装目标 \/ 9 个写模型键/);

  const one = spawnSync(process.execPath, [cli, "harness", "matrix", "--target", "qwen"], { encoding: "utf8" });
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /^qwen · 模型键写入 ✓/m);
  assert.doesNotMatch(one.stdout, /claude-code · 模型键写入/);

  const json = spawnSync(process.execPath, [cli, "harness", "matrix", "--target", "qwen", "--json"], { encoding: "utf8" });
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.count, 1);
  assert.equal(parsed.rows[0].target, "qwen");
});

test("--json rows carry the same fields as the text view", () => {
  const rows = matrixRows({ target: "opencode" });
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.target, "opencode");
  assert.equal(r.writeModelKey, true);
  assert.equal(r.configFile, "~/.config/opencode/opencode.json");
  assert.ok(r.pitfalls.some((p) => p.includes("EUNKNOWN: read")));
  assert.ok(r.automation.some((a) => a.surface === "provision"));
  assert.ok(Array.isArray(r.selfCheck));
});

// ── mitigation defaults (tasks 3.1 / 3.3 / 3.4) ─────────────────────────────

test("qwen: tools.approvalMode defaults to auto but never overwrites a user value", () => {
  const fresh = applyJsonMitigations("qwen", {});
  assert.equal(fresh.doc.tools.approvalMode, "auto");
  assert.deepEqual(fresh.applied.map((a) => a.path), ["tools.approvalMode"]);

  const chosen = applyJsonMitigations("qwen", { tools: { approvalMode: "ask" } });
  assert.equal(chosen.doc.tools.approvalMode, "ask", "explicit user value wins (risk note: 只设默认值)");
  assert.deepEqual(chosen.applied, []);
});

test("gemini-cli: security.auth.selectedType defaults to gemini-api-key", () => {
  const { doc, applied } = applyJsonMitigations("gemini-cli", { apiKey: "sk-x" });
  assert.equal(doc.security.auth.selectedType, "gemini-api-key");
  assert.equal(doc.apiKey, "sk-x", "existing fields survive");
  assert.deepEqual(applied.map((a) => a.path), ["security.auth.selectedType"]);
  const kept = applyJsonMitigations("gemini-cli", { security: { auth: { selectedType: "oauth-personal" } } });
  assert.equal(kept.doc.security.auth.selectedType, "oauth-personal");
});

test("install surface applies only install rows (qwen approvalMode, not write rows twice)", () => {
  assert.deepEqual(applyInstallMitigations("gemini-cli", {}).applied, []);
  const q = applyInstallMitigations("qwen", {});
  assert.equal(q.doc.tools.approvalMode, "auto");
});

test("codex: top-level model_provider/model precede the first table; block appended once", () => {
  const first = ensureCodexTopLevel("# comment\n", { model: "deepseek-v4-pro", router: "https://router.example" });
  // Both top-level keys exist and sit before any table; order between the two is
  // immaterial to TOML (both are above the first [table]).
  assert.match(first.text, /^model = "deepseek-v4-pro"\nmodel_provider = "facet"\n# comment/m);
  assert.match(first.text, /\[model_providers\.facet\][\s\S]*base_url = "https:\/\/router\.example\/v1"/);
  assert.deepEqual(first.applied.map((a) => a.path), ["model_provider", "model", "[model_providers.facet]"]);
  assert.equal(codexProviderOf(first.text), "facet");

  // Idempotent: a second pass changes nothing (no duplicate block, no reordering).
  const second = ensureCodexTopLevel(first.text, { model: "deepseek-v4-pro", router: "https://router.example" });
  assert.equal(second.text, first.text);
  assert.deepEqual(second.applied, []);

  // A user's own provider choice is respected, and the provider block is not
  // injected again when it already exists.
  const userPicked = ensureCodexTopLevel('model_provider = "openrouter"\nmodel = "x"\n', { router: "https://r" });
  assert.match(userPicked.text, /^model_provider = "openrouter"/);
  assert.deepEqual(userPicked.applied.map((a) => a.path), ["[model_providers.facet]"]);
});

test("codex top-level keys land before an existing [table] (the TOML trap)", () => {
  const existing = '[mcp_servers.registry]\nurl = "https://mcp.example/x"\n';
  const { text } = ensureCodexTopLevel(existing, { model: "deepseek-v4-pro" });
  const providerAt = text.indexOf('model_provider = "facet"');
  const tableAt = text.indexOf("[mcp_servers.registry]");
  assert.ok(providerAt >= 0 && providerAt < tableAt, "top-level keys must precede the first table");
  assert.equal(codexProviderOf(text), "facet");
});

// ── doctor per-target verdicts (tasks 2.1–2.5) ──────────────────────────────

const labelOf = (rows, needle) => rows.find((r) => r.label.includes(needle));
const okOf = (rows, needle) => labelOf(rows, needle)?.ok ?? null;

test("qwen doctor: flags missing approvalMode, names qwen mcp approve with the servers", () => {
  const { rows } = evaluateHarnessConfig({
    target: "qwen",
    platform: "darwin",
    config: { exists: true, doc: { tools: { approvalMode: "ask" }, mcpServers: { registry: { httpUrl: "https://m" } }, env: { QWEN_FACET_API_KEY: "sk-live" } } },
    mcp: null,
  });
  assert.equal(okOf(rows, "tools.approvalMode"), false);
  assert.match(labelOf(rows, "tools.approvalMode").label, /静默丢工具/);
  const approve = labelOf(rows, "审批门");
  assert.ok(approve, "approval gate row exists");
  assert.equal(approve.info, true, "vendor-side approval state is a note, not a verdict");
  assert.equal(approve.next, "qwen mcp approve registry", "the exact command, with the real server name");
  assert.equal(okOf(rows, "MCP：1 个 server"), true);
  assert.equal(okOf(rows, "模型键 sk- 已写入"), true);
  assert.equal(okOf(rows, "配置文件 ~/.qwen/settings.json"), true);
});

test("qwen doctor: fresh machine fails the file checks and points at key provision", () => {
  const { rows } = evaluateHarnessConfig({ target: "qwen", config: { exists: false, doc: null, text: null } });
  const cfg = labelOf(rows, "配置文件 ~/.qwen/settings.json");
  assert.equal(cfg.ok, false);
  assert.equal(cfg.next, "facet key provision --target qwen");
  assert.equal(okOf(rows, "没有 sk- 模型键"), false);
  assert.equal(okOf(rows, "MCP 配置 ~/.qwen/settings.json 不存在"), false);
});

test("opencode doctor: Windows gets the run-crash warning and the serve fix; macOS does not", () => {
  const cfg = { exists: true, doc: { provider: { facet: { options: { apiKey: "sk-1" } } }, mcp: { registry: {} } }, text: null };
  const win = evaluateHarnessConfig({ target: "opencode", platform: "win32", config: cfg, mcp: null }).rows;
  const row = labelOf(win, "EUNKNOWN: read");
  assert.ok(row, "Windows warning present");
  assert.equal(row.ok, false);
  assert.match(row.next, /opencode serve --port 4096/);

  const mac = evaluateHarnessConfig({ target: "opencode", platform: "darwin", config: cfg, mcp: null }).rows;
  // The pitfall still prints as a note (·), but no failure row and no next-step.
  assert.equal(mac.find((r) => !r.info && r.label.includes("EUNKNOWN: read")), undefined, "no Windows warning off Windows");
  assert.equal(okOf(mac, "模型键 sk- 已写入"), true);
});

test("codex doctor: missing model_provider is a verified failure, facet is a pass", () => {
  const bad = evaluateHarnessConfig({
    target: "codex",
    config: { exists: true, doc: null, text: '[mcp_servers.x]\nurl = "https://m"\nenv_key = "OPENAI_API_KEY"\n' },
    mcp: null,
  }).rows;
  const row = labelOf(bad, "model_provider");
  assert.equal(row.ok, false);
  assert.match(row.label, /回退内置 openai provider/);
  assert.equal(row.next, "facet key provision --target codex");

  const good = evaluateHarnessConfig({
    target: "codex",
    config: { exists: true, doc: null, text: 'model_provider = "facet"\nmodel = "deepseek-v4-pro"\nenv_key = "OPENAI_API_KEY"\n[mcp_servers.x]\nurl = "https://m"\n' },
    mcp: null,
  }).rows;
  assert.equal(okOf(good, 'model_provider = "facet"'), true);
  assert.equal(okOf(good, "MCP：1 个 server（x）"), true);
});

test("gemini-cli doctor: selectedType is checked, not assumed", () => {
  const missing = evaluateHarnessConfig({
    target: "gemini-cli",
    config: { exists: true, doc: { apiKey: "sk-1", mcpServers: { registry: {} } }, text: null },
    mcp: null,
  }).rows;
  const row = labelOf(missing, "security.auth.selectedType");
  assert.equal(row.ok, false);
  assert.match(row.label, /登录提示/);
  assert.equal(row.next, "facet key provision --target gemini-cli");

  const set = evaluateHarnessConfig({
    target: "gemini-cli",
    config: { exists: true, doc: { apiKey: "sk-1", security: { auth: { selectedType: "gemini-api-key" } }, mcpServers: { registry: {} } }, text: null },
    mcp: null,
  }).rows;
  assert.equal(okOf(set, "security.auth.selectedType = gemini-api-key"), true);
});

test("doctor on a skills-only target checks MCP but never demands a model key", () => {
  const { rows } = evaluateHarnessConfig({
    target: "cursor",
    config: { exists: true, doc: { mcpServers: { registry: { url: "https://m" } } }, text: null },
  });
  assert.equal(okOf(rows, "MCP：1 个 server"), true);
  assert.equal(labelOf(rows, "模型键"), undefined);
  assert.equal(labelOf(rows, "没有 sk- 模型键"), undefined);
});

test("yaml targets read their key/MCP out of the parsed document (hermes)", () => {
  const doc = { model: { default: "deepseek-v4-pro", provider: "custom", api_key: "sk-hermes" }, mcp_servers: { registry: { url: "https://m" } } };
  assert.equal(modelKeyInTarget("hermes", { doc }), "sk-hermes");
  assert.deepEqual(configuredMcpServers("hermes", { doc }), ["registry"]);
  const rows = evaluateHarnessConfig({ target: "hermes", config: { exists: true, doc, text: null }, mcp: null }).rows;
  assert.equal(okOf(rows, "模型键 sk- 已写入"), true);
  assert.equal(okOf(rows, "MCP：1 个 server（registry）"), true);
});

test("mitigationNotes: qwen names the servers, opencode warns only on Windows", () => {
  assert.deepEqual(mitigationNotes("qwen", { platform: "darwin", servers: ["a", "b"] }), [
    "装完提示 qwen mcp approve a b——审批门是 qwen 自己的存储，文件侧改不了",
  ]);
  assert.deepEqual(mitigationNotes("opencode", { platform: "darwin" }), []);
  assert.deepEqual(mitigationNotes("opencode", { platform: "win32" }), [
    "Windows：opencode run 可能崩溃，打印 opencode serve --port 4096 的建议",
  ]);
  assert.deepEqual(mitigationNotes("qwen", { platform: "darwin", servers: [], surfaces: ["provision"] }), []);
});

// ── pack compat declaration + cross-check (tasks 4.1 / 4.2) ─────────────────

test("no declaration = full support (old packs unaffected)", () => {
  for (const t of HARNESS_COMPAT_TARGETS) {
    const v = checkPackCompat({}, t);
    assert.equal(v.action, "allow", t);
  }
  assert.deepEqual(harnessCompatErrors({}), []);
  assert.deepEqual(harnessCompatErrors({ harnessCompat: null }), []);
});

test("supported/unsupported shape is validated, typos reject instead of silently allowing", () => {
  assert.deepEqual(harnessCompatErrors({ harnessCompat: { supported: ["qwen"], unsupported: ["cursor"] } }), []);
  const typos = harnessCompatErrors({ harnessCompat: { unsupported: ["curser"] } });
  assert.equal(typos.length, 1);
  assert.match(typos[0], /未知 target「curser」/);

  const both = harnessCompatErrors({ harnessCompat: { supported: ["qwen"], unsupported: ["qwen"] } });
  assert.match(both[0], /同时出现在 supported 与 unsupported/);

  assert.match(harnessCompatErrors({ harnessCompat: { blocked: [] } })[0], /不是已知字段/);
  assert.match(harnessCompatErrors({ harnessCompat: ["qwen"] })[0], /必须是对象/);

  const rejected = checkPackCompat({ harnessCompat: { unsupported: ["curser"] } }, "qwen");
  assert.equal(rejected.action, "reject");
  assert.match(rejected.message, /harnessCompat 不合法/);
});

test("target in unsupported → reject and print the compatible list", () => {
  const manifest = { harnessCompat: { supported: ["claude-code", "gemini-cli"], unsupported: ["cursor", "workbuddy"] } };
  const v = checkPackCompat(manifest, "cursor");
  assert.equal(v.action, "reject");
  assert.equal(v.ok, false);
  assert.match(v.message, /该 pack 声明不支持 cursor，兼容目标：claude-code、gemini-cli/);
  assert.deepEqual(v.compatTargets, ["claude-code", "gemini-cli"]);

  const allowed = checkPackCompat(manifest, "claude-code");
  assert.equal(allowed.action, "allow");
});

test("not in supported with empty unsupported → warn but allow", () => {
  const v = checkPackCompat({ harnessCompat: { supported: ["claude-code"] } }, "qwen");
  assert.equal(v.action, "warn");
  assert.equal(v.ok, true);
  assert.match(v.message, /未声明支持 qwen/);
});

test("unsupported-only declaration still allows every other target", () => {
  const manifest = { harnessCompat: { unsupported: ["cursor"] } };
  assert.equal(checkPackCompat(manifest, "qwen").action, "allow");
  assert.deepEqual(compatTargetsOf(manifest).length, 12);
  assert.equal(checkPackCompat(manifest, "nope").action, "reject");
});

// ── generated doc == data source (task 5.2's checkable half) ────────────────

test("generated markdown carries all 13 rows and the automation table", () => {
  const md = renderMatrixMarkdown();
  assert.match(md, /^# Harness 兼容矩阵（13 安装目标 \/ 9 模型键写入）/);
  for (const id of HARNESS_COMPAT_TARGETS) assert.ok(md.includes(`| \`${id}\` |`), `doc row missing: ${id}`);
  assert.match(md, /tools\.approvalMode/);
  assert.match(md, /model_provider/);
  assert.match(md, /harnessCompat/);
  assert.match(md, /--check/);
  // 13 data rows + a header row + separator, plus the automation table rows.
  const dataRows = md.split("\n").filter((l) => l.startsWith("| `")).length;
  assert.ok(dataRows >= 13, `expected >= 13 table rows, got ${dataRows}`);
});

test("--check reports missing, then match, then drift (the CI gate's three states)", async () => {
  const { checkDoc, renderDoc, DOC_PATH } = await import("../scripts/generate-harness-matrix-doc.mjs");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "harness-doc-"));
  const file = path.join(tmp, "harness-compat-matrix.md");
  try {
    assert.equal(checkDoc(file).reason, "missing");
    fs.writeFileSync(file, renderDoc(), "utf8");
    assert.deepEqual({ ok: checkDoc(file).ok, reason: checkDoc(file).reason }, { ok: true, reason: "match" });
    fs.writeFileSync(file, renderDoc().replace("qwen", "qwne"), "utf8");
    const drift = checkDoc(file);
    assert.equal(drift.ok, false);
    assert.equal(drift.reason, "drift");
    assert.match(drift.detail, /first difference at line \d+/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  // The shipped document must be current — this is the in-repo drift gate.
  const shipped = checkDoc(DOC_PATH);
  assert.equal(shipped.ok, true, `docs/ecosystem/harness-compat-matrix.md is stale: ${shipped.detail ?? shipped.reason}`);
  assert.ok(REPO.length > 0);
});
