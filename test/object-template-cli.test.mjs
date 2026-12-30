import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  initInstance,
  validateInstanceData,
} from "../lib/object-templates/store.js";
import { loadDevModeSnapshot } from "../lib/development-modes.js";
import { objectTemplateMain } from "../facet/cli/object-template-commands.mjs";
import { modeMain } from "../facet/cli/mode-commands.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function runOtCli(argv) {
  const out = [];
  const errs = [];
  const code = await objectTemplateMain(argv, { log: (line) => out.push(line), logError: (line) => errs.push(line) });
  return {
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  };
}

async function runModeCli(argv) {
  const out = [];
  const errs = [];
  const code = await modeMain(argv, { log: (line) => out.push(line), logError: (line) => errs.push(line) });
  return {
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

test("facet object-template CLI scaffolds, validates, publishes, lists and protects immutable versions", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-object-template-cli-"));
  try {
    const init = await runOtCli(["init", "doc-company-adr", "--title", "公司架构决策记录", "--description", "记录公司级架构决策与取舍", "--repo", tmp]);
    assert.equal(init.code, 0, JSON.stringify(init));
    assert.equal(init.out.ok, true);
    assert.equal(init.out.id, "doc-company-adr");
    assert.equal(init.out.version, "1.0.0");
    assert.match(init.out.digest, /^sha256:[0-9a-f]{64}$/);
    const pkgDir = path.join(tmp, "objects", "templates", "doc-company-adr", "1.0.0");
    assert.equal(init.out.dir, pkgDir);
    for (const file of ["template.json", "blocks.schema.json", "prompt.md"]) {
      assert.equal(fs.existsSync(path.join(pkgDir, file)), true, file);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, "template.json"), "utf8"));
    assert.equal(manifest.schema, "object-template/1");
    assert.equal(manifest.objectType, "document");
    assert.equal(manifest.kind, "doc-company-adr");
    assert.equal(manifest.title, "公司架构决策记录");
    assert.deepEqual(manifest.checks, ["no-placeholder-markers", "refs-resolve"]);

    const dup = await runOtCli(["init", "doc-company-adr", "--repo", tmp]);
    assert.equal(dup.code, 1);
    assert.equal(dup.err.error.code, "TEMPLATE_PACKAGE_EXISTS");
    const forced = await runOtCli(["init", "doc-company-adr", "--title", "公司架构决策记录（修订）", "--repo", tmp, "--force"]);
    assert.equal(forced.code, 0, JSON.stringify(forced));
    assert.equal(JSON.parse(fs.readFileSync(path.join(pkgDir, "template.json"), "utf8")).title, "公司架构决策记录（修订）");

    const validate = await runOtCli(["validate", pkgDir, "--repo", tmp]);
    assert.equal(validate.code, 0, JSON.stringify(validate));
    assert.equal(validate.out.ok, true);
    assert.equal(validate.out.mode, "package");
    assert.equal(validate.out.digest, forced.out.digest);
    assert.deepEqual(validate.out.errors, []);

    const listBefore = await runOtCli(["list", "--repo", tmp]);
    assert.equal(listBefore.code, 1);
    assert.equal(listBefore.err.error.code, "OBJECTS_REGISTRY_MISSING");

    const publish = await runOtCli(["publish", pkgDir, "--repo", tmp]);
    assert.equal(publish.code, 0, JSON.stringify(publish));
    assert.equal(publish.out.ok, true);
    assert.equal(publish.out.status, "published");
    assert.equal(publish.out.digest, forced.out.digest);

    const republish = await runOtCli(["publish", pkgDir, "--repo", tmp]);
    assert.equal(republish.code, 0, JSON.stringify(republish));
    assert.equal(republish.out.status, "already-published");

    const list = await runOtCli(["list", "--repo", tmp]);
    assert.equal(list.code, 0, JSON.stringify(list));
    assert.equal(list.out.count, 1);
    assert.equal(list.out.templates[0].id, "doc-company-adr");
    assert.equal(list.out.templates[0].version, "1.0.0");
    assert.equal(list.out.templates[0].status, "active");
    assert.equal(list.out.templates[0].latest, true);

    const show = await runOtCli(["show", "doc-company-adr", "--repo", tmp]);
    assert.equal(show.code, 0, JSON.stringify(show));
    assert.equal(show.out.ref, "doc-company-adr@1.0.0");
    assert.equal(show.out.digest, forced.out.digest);
    assert.equal(show.out.deprecated, false);

    const byRef = await runOtCli(["validate", "doc-company-adr@1.0.0", "--repo", tmp]);
    assert.equal(byRef.code, 0, JSON.stringify(byRef));
    assert.equal(byRef.out.mode, "ref");
    assert.equal(byRef.out.digest, forced.out.digest);

    const all = await runOtCli(["validate", "--all", "--repo", tmp]);
    assert.equal(all.code, 0, JSON.stringify(all));
    assert.equal(all.out.ok, true);
    assert.equal(all.out.templates.count, 1);
    assert.equal(all.out.skippedNonTemplateErrors, 0);

    // Template checks stay focused on templates; --deep adds instances/modes integrity.
    fs.mkdirSync(path.join(tmp, "objects", "modes"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "objects", "modes", "broken.json"), JSON.stringify({ schema: "wrong" }), "utf8");
    const allTemplateOnly = await runOtCli(["validate", "--all", "--repo", tmp]);
    assert.equal(allTemplateOnly.code, 0, JSON.stringify(allTemplateOnly));
    assert.equal(allTemplateOnly.out.ok, true);
    assert.equal(allTemplateOnly.out.errors.length, 0);
    assert.equal(allTemplateOnly.out.skippedNonTemplateErrors, 1);
    const allDeep = await runOtCli(["validate", "--all", "--deep", "--repo", tmp]);
    assert.equal(allDeep.code, 1, JSON.stringify(allDeep));
    assert.equal(allDeep.out.ok, false);
    assert.equal(allDeep.out.errors.some((e) => e.scope === "mode"), true);

    // Published versions are immutable: editing in place and republishing is rejected.
    fs.appendFileSync(path.join(pkgDir, "prompt.md"), "\n补充：记录决策的替代方案与影响。\n", "utf8");
    const tampered = await runOtCli(["publish", pkgDir, "--repo", tmp]);
    assert.equal(tampered.code, 1);
    assert.equal(tampered.out.ok, false);
    assert.equal(tampered.out.errors[0].code, "TEMPLATE_VERSION_IMMUTABLE");

    const badId = await runOtCli(["init", "Bad_ID", "--repo", tmp]);
    assert.equal(badId.code, 2);
    assert.equal(badId.err.error.code, "USAGE");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("facet object-template CLI rejects invalid packages and supports diff/replace deprecation", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-object-template-evo-"));
  try {
    const v1 = await runOtCli(["init", "doc-company-adr", "--title", "公司架构决策记录", "--repo", tmp]);
    assert.equal(v1.code, 0, JSON.stringify(v1));
    const v1Dir = v1.out.dir;
    const p1 = await runOtCli(["publish", v1Dir, "--repo", tmp]);
    assert.equal(p1.code, 0, JSON.stringify(p1));

    const v2 = await runOtCli(["init", "doc-company-adr", "--version", "1.1.0", "--title", "公司架构决策记录 v1.1", "--repo", tmp]);
    assert.equal(v2.code, 0, JSON.stringify(v2));
    const v2Dir = v2.out.dir;
    const schemaFile = path.join(v2Dir, "blocks.schema.json");
    const schema = JSON.parse(fs.readFileSync(schemaFile, "utf8"));
    schema.required = ["summary", "decision"];
    schema.properties.decision = { title: "最终决策", type: "string", minLength: 4 };
    writeJson(schemaFile, schema);
    fs.appendFileSync(path.join(v2Dir, "prompt.md"), "\n5. `decision`：写清最终拍板的决定。\n", "utf8");
    const validateV2 = await runOtCli(["validate", v2Dir, "--repo", tmp]);
    assert.equal(validateV2.code, 0, JSON.stringify(validateV2));
    const p2 = await runOtCli(["publish", v2Dir, "--repo", tmp]);
    assert.equal(p2.code, 0, JSON.stringify(p2));
    assert.equal(p2.out.status, "published");
    assert.notEqual(p2.out.digest, p1.out.digest);

    const diff = await runOtCli(["diff", "doc-company-adr@1.0.0", "doc-company-adr@1.1.0", "--repo", tmp]);
    assert.equal(diff.code, 0, JSON.stringify(diff));
    assert.equal(diff.out.diff.files.changed.includes("blocks.schema.json"), true);
    assert.equal(diff.out.diff.files.changed.includes("prompt.md"), true);
    assert.deepEqual(diff.out.diff.blocks.required.added, ["decision"]);

    const replace = await runOtCli(["replace", "doc-company-adr@1.0.0", "doc-company-adr@1.1.0", "--repo", tmp]);
    assert.equal(replace.code, 0, JSON.stringify(replace));
    assert.equal(replace.out.replacedBy.version, "1.1.0");
    const oldShow = await runOtCli(["show", "doc-company-adr@1.0.0", "--repo", tmp]);
    assert.equal(oldShow.code, 0, JSON.stringify(oldShow));
    assert.equal(oldShow.out.deprecated, true);
    assert.equal(oldShow.out.replacedBy.version, "1.1.0");
    const list = await runOtCli(["list", "--repo", tmp]);
    const oldEntry = list.out.templates.find((t) => t.version === "1.0.0");
    const newEntry = list.out.templates.find((t) => t.version === "1.1.0");
    assert.equal(oldEntry.status, "deprecated");
    assert.equal(oldEntry.latest, false);
    assert.equal(newEntry.latest, true);

    const badDir = path.join(tmp, "bad-template");
    writeJson(path.join(badDir, "template.json"), {
      schema: "object-template/1",
      objectType: "document",
      id: "doc-bad",
      version: "1.0",
      kind: "bad-kind",
      title: "坏模板",
      description: "缺少 prompt 文件与合法版本号",
      envelope: "spec-envelope/1",
      blocksSchema: "blocks.schema.json",
      prompt: "prompt.md",
      checks: ["no-placeholder-markers"],
      views: [{ id: "review", renderer: "html-sections@1" }],
    });
    writeJson(path.join(badDir, "blocks.schema.json"), { type: "object", properties: { summary: { type: "string" } } });
    const bad = await runOtCli(["validate", badDir, "--repo", tmp]);
    assert.equal(bad.code, 1);
    assert.equal(bad.out.ok, false);
    const codes = bad.out.errors.map((e) => e.code);
    assert.equal(codes.includes("TEMPLATE_FIELD_INVALID"), true);
    assert.equal(codes.includes("PROMPT_MISSING"), true);

    const missing = await runOtCli(["show", "doc-unknown@1.0.0", "--repo", tmp]);
    assert.equal(missing.code, 1);
    assert.equal(missing.err.error.code, "UNKNOWN_TEMPLATE");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("custom object template can be pinned by an inheriting development mode and validates as an instance", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-custom-template-mode-"));
  try {
    fs.cpSync(path.join(REPO_ROOT, "objects"), path.join(tmp, "objects"), { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, "modes", "fast-sprint"), path.join(tmp, "modes", "fast-sprint"), { recursive: true });

    const init = await runOtCli(["init", "doc-company-adr", "--title", "公司架构决策记录", "--repo", tmp]);
    assert.equal(init.code, 0, JSON.stringify(init));
    const pkgDir = init.out.dir;
    // Keep the default blocks schema but make the instance easy to complete.
    const published = await runOtCli(["publish", pkgDir, "--repo", tmp]);
    assert.equal(published.code, 0, JSON.stringify(published));
    const digest = published.out.digest;

    const modeDir = path.join(tmp, "modes", "acme-company");
    writeJson(path.join(modeDir, "mode.json"), {
      schema: "tide-development-mode/1",
      id: "acme-company",
      extends: "fast-sprint",
      name: "Acme 公司开发模式",
      version: "0.1.0",
      description: "在 Scrum 基础上增加公司架构决策记录。",
      documents: [
        {
          id: "company-adr",
          title: "公司架构决策记录",
          stage: "land",
          required: true,
          path: "docs/company/adr",
          format: "object",
          template: { id: "doc-company-adr", version: "1.0.0", digest },
        },
      ],
    });

    const snapshot = loadDevModeSnapshot("acme-company", { repoRoot: tmp, dir: path.join(tmp, "modes") });
    const adrDoc = snapshot.documents.find((d) => d.id === "company-adr");
    assert.ok(adrDoc);
    assert.equal(adrDoc.format, "object");
    assert.equal(adrDoc.template.id, "doc-company-adr");
    assert.equal(adrDoc.template.version, "1.0.0");
    assert.equal(adrDoc.template.digest, digest);

    const validateMode = await runModeCli(["validate", "--id", "acme-company", "--repo", tmp, "--dir", path.join(tmp, "modes")]);
    assert.equal(validateMode.code, 0, JSON.stringify(validateMode));
    assert.equal(validateMode.out.ok, true);
    assert.equal(validateMode.out.results[0].ok, true);

    const badModeDir = path.join(tmp, "modes", "acme-company-bad-pin");
    writeJson(path.join(badModeDir, "mode.json"), {
      schema: "tide-development-mode/1",
      id: "acme-company-bad-pin",
      extends: "fast-sprint",
      name: "Acme 坏 pin 模式",
      documents: [
        {
          id: "company-adr",
          title: "公司架构决策记录",
          stage: "land",
          required: true,
          path: "docs/company/adr",
          format: "object",
          template: { id: "doc-company-adr", version: "1.0.0", digest: "sha256:0000000000000000000000000000000000000000000000000000000000000000" },
        },
      ],
    });
    const badMode = await runModeCli(["validate", "--id", "acme-company-bad-pin", "--repo", tmp, "--dir", path.join(tmp, "modes")]);
    assert.equal(badMode.code, 1);
    assert.equal(badMode.out.results[0].ok, false);
    assert.match(JSON.stringify(badMode.out.results[0].error), /digest mismatch/);

    // The custom template is usable as an object instance in the same store.
    const outDir = path.join(tmp, "instances", "adr-001");
    const created = initInstance(path.join(tmp, "objects"), {
      templateRef: "doc-company-adr@1.0.0",
      outDir,
      id: "adr-001",
      title: "采用模块化单体",
      owner: "tide",
    });
    assert.equal(created.ok, true);
    const instanceFile = path.join(outDir, "instance.json");
    const instance = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
    instance.status = "approved";
    instance.blocks.summary = "公司核心系统采用模块化单体架构，保持清晰边界。";
    instance.blocks.details = "按领域拆分模块，单一部署单元，降低跨服务事务与运维成本。";
    instance.refs = [{ path: "adr-001.md", note: "架构决策说明" }];
    writeJson(instanceFile, instance);
    fs.writeFileSync(path.join(outDir, "adr-001.md"), "# ADR-001\n", "utf8");
    const report = validateInstanceData(path.join(tmp, "objects"), instance, outDir, { checkRefs: true });
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.equal(report.template.id, "doc-company-adr");
    assert.equal(report.template.digest, digest);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("object-template --runtime seeds and publishes into the user runtime overlay", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-object-runtime-overlay-"));
  const dataRoot = path.join(tmp, "facet-data");
  const env = { ...process.env, FACET_DATA_ROOT: dataRoot, FACET_OBJECTS_ROOT: "", OBJECTS_ROOT: "" };
  const cli = path.join(REPO_ROOT, "facet", "cli", "facet.js");
  const run = (args) => {
    const stdout = execFileSync(process.execPath, [cli, "object-template", ...args], {
      cwd: tmp,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(stdout.trim().split("\n").at(-1));
  };
  try {
    const init = run(["init", "doc-acme-runtime", "--title", "公司运行态模板", "--runtime"]);
    assert.equal(init.ok, true);
    assert.equal(init.root, path.join(dataRoot, "objects"));
    const pkgDir = path.join(dataRoot, "objects", "templates", "doc-acme-runtime", "1.0.0");
    assert.equal(init.dir, pkgDir);
    assert.equal(fs.existsSync(path.join(pkgDir, "prompt.md")), true);

    const published = run(["publish", pkgDir, "--runtime"]);
    assert.equal(published.ok, true);
    assert.equal(published.status, "published");
    assert.match(published.seededFrom, /\/objects$/);
    assert.equal(fs.existsSync(path.join(dataRoot, "objects", "registry", "index.json")), true);

    const list = run(["list", "--runtime"]);
    assert.equal(list.ok, true);
    assert.equal(list.root, path.join(dataRoot, "objects"));
    assert.equal(list.count, 13, "builtin 12 templates seeded plus the custom one");
    const ids = list.templates.map((t) => t.id);
    assert.equal(ids.includes("doc-change-summary"), true);
    assert.equal(ids.includes("doc-acme-runtime"), true);

    // Without --runtime the existing runtime overlay wins over <cwd>/objects.
    const implicit = run(["list"]);
    assert.equal(implicit.root, path.join(dataRoot, "objects"));
    assert.equal(implicit.count, 13);

    assert.throws(
      () => run(["list", "--runtime", "--repo", tmp]),
      (err) => String(err.stderr || err.message).includes("--runtime cannot be combined with --root or --repo"),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("facet CLI registers object-template as an early command", () => {
  const stdout = execFileSync(process.execPath, [path.join(REPO_ROOT, "facet", "cli", "facet.js"), "object-template", "--help"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const help = JSON.parse(stdout.trim().split("\n").at(-1));
  assert.equal(help.ok, true);
  assert.equal(help.usage.some((line) => line.includes("facet object-template init")), true);
});
test("object-template upgrade/migrate plans schema diffs, fills new required fields and upgrades instances in place", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-object-template-migrate-"));
  try {
    let res = await runOtCli(["init", "doc-migrate", "--title", "迁移模板", "--repo", tmp]);
    assert.equal(res.code, 0, JSON.stringify(res));
    res = await runOtCli(["publish", path.join(tmp, "objects", "templates", "doc-migrate", "1.0.0"), "--repo", tmp]);
    assert.equal(res.code, 0, JSON.stringify(res));
    res = await runOtCli(["init", "doc-migrate", "--version", "1.1.0", "--title", "迁移模板", "--repo", tmp]);
    assert.equal(res.code, 0, JSON.stringify(res));
    const v11SchemaFile = path.join(tmp, "objects", "templates", "doc-migrate", "1.1.0", "blocks.schema.json");
    const v11Schema = JSON.parse(fs.readFileSync(v11SchemaFile, "utf8"));
    v11Schema.required.push("rationale");
    v11Schema.properties.rationale = { title: "决策依据", type: "string" };
    writeJson(v11SchemaFile, v11Schema);
    res = await runOtCli(["publish", path.join(tmp, "objects", "templates", "doc-migrate", "1.1.0"), "--repo", tmp]);
    assert.equal(res.code, 0, JSON.stringify(res));

    const root = path.join(tmp, "objects");
    const instanceDir = path.join(tmp, "docs", "adr-1");
    const created = initInstance(root, { templateRef: "doc-migrate@1.0.0", outDir: instanceDir, id: "adr-1", title: "ADR 1" });
    created.instance.blocks.summary = "采用版本化对象模板并保持实例可迁移";
    created.instance.status = "review";
    writeJson(path.join(instanceDir, "instance.json"), created.instance);

    // Dry-run reports the added required field and blocks the incompatible upgrade.
    res = await runOtCli(["migrate", "--to", "doc-migrate@1.1.0", "--repo", tmp]);
    assert.equal(res.code, 1, JSON.stringify(res));
    assert.equal(res.out.dryRun, true);
    assert.equal(res.out.matched, 1);
    assert.equal(res.out.failed, 1);
    assert.ok(res.out.results[0].schemaDiff.requiredAdded.includes("$.blocks.rationale"));
    assert.equal(JSON.parse(fs.readFileSync(path.join(instanceDir, "instance.json"), "utf8")).template.version, "1.0.0");

    // --fill --write fills the new required field and upgrades the instance atomically.
    res = await runOtCli(["migrate", "--to", "doc-migrate@1.1.0", "--repo", tmp, "--fill", "--write"]);
    assert.equal(res.code, 0, JSON.stringify(res));
    assert.equal(res.out.upgraded, 1);
    assert.equal(res.out.failed, 0);
    const migrated = JSON.parse(fs.readFileSync(path.join(instanceDir, "instance.json"), "utf8"));
    assert.equal(migrated.template.version, "1.1.0");
    assert.equal(migrated.version, "0.1.1");
    assert.equal(migrated.blocks.rationale, "");
    assert.equal(migrated.migrations.length, 1);
    assert.equal(migrated.migrations[0].fromTemplate, "doc-migrate@1.0.0");
    assert.equal(migrated.migrations[0].toTemplate, "doc-migrate@1.1.0");
    assert.deepEqual(migrated.migrations[0].filledFields, ["$.blocks.rationale"]);

    // Re-running is a no-op skipped instance; upgrade to new dir keeps the source untouched.
    res = await runOtCli(["migrate", "--to", "doc-migrate@1.1.0", "--repo", tmp, "--write"]);
    assert.equal(res.code, 0, JSON.stringify(res));
    assert.equal(res.out.skipped, 1);
    assert.equal(res.out.upgraded, 0);

    const v10Dir = path.join(tmp, "docs", "adr-legacy");
    const legacy = initInstance(root, { templateRef: "doc-migrate@1.0.0", outDir: v10Dir, id: "adr-legacy", title: "Legacy ADR" });
    legacy.instance.blocks.summary = "旧实例在升级前保持原有模板版本";
    writeJson(path.join(v10Dir, "instance.json"), legacy.instance);
    const outDir = path.join(tmp, "docs", "adr-legacy-upgraded");
    res = await runOtCli(["upgrade", v10Dir, "doc-migrate@1.1.0", "--out", outDir, "--fill", "--repo", tmp]);
    assert.equal(res.code, 0, JSON.stringify(res));
    assert.equal(res.out.ok, true);
    assert.equal(res.out.outDir, outDir);
    assert.equal(JSON.parse(fs.readFileSync(path.join(v10Dir, "instance.json"), "utf8")).template.version, "1.0.0");
    const copied = JSON.parse(fs.readFileSync(path.join(outDir, "instance.json"), "utf8"));
    assert.equal(copied.template.version, "1.1.0");
    assert.equal(copied.blocks.rationale, "");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
