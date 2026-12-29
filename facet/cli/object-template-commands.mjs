// facet object-template CLI: author, validate, publish and inspect versioned object templates (object-template/1).
//
// The object store is the same one the FACET HTTP face and Tide development modes
// read: --root <objectsDir>, or <--repo>/objects, or FACET_OBJECTS_ROOT, or the
// <DATA_ROOT>/objects runtime overlay, or <cwd>/objects. `--runtime` selects the
// overlay directly and seeds it from this release's bundled objects on publish.
// Template packages live at templates/<id>/<version>/ and are immutable once
// published; publish only writes registry/index.json (or copies the package when
// publishing from an outside directory).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ENVELOPE,
  TEMPLATE_SCHEMA,
  checkAll,
  diffTemplates,
  listTemplates,
  migrateInstances,
  planInstanceUpgrade,
  publishTemplate,
  replaceTemplate,
  resolveTemplate,
  upgradeInstance,
  validateTemplatePackage,
} from "../../lib/object-templates/store.js";

const BOOLEAN_FLAGS = new Set(["json", "help", "force", "all", "deep", "runtime", "fill", "write"]);
const USAGE = [
  "facet object-template init <id> [--version 1.0.0] [--kind <kind>] [--object-type document] [--title ...] [--description ...] [--repo .] [--root objects dir] [--runtime] [--force]",
  "facet object-template validate [<packageDir> | <id@version> | --all] [--repo .] [--root objects dir] [--runtime] [--deep]",
  "facet object-template publish <packageDir> [--repo .] [--root objects dir] [--runtime]",
  "facet object-template list [--repo .] [--root objects dir] [--runtime]",
  "facet object-template show <id[@version|@latest]> [--repo .] [--root objects dir] [--runtime]",
  "facet object-template diff <fromRef> <toRef> [--repo .] [--root objects dir] [--runtime]",
  "facet object-template replace <oldRef> <newRef> [--repo .] [--root objects dir] [--runtime]",
  "facet object-template upgrade <instanceDir> <toRef> --out <newDir> [--fill] [--repo .] [--root objects dir] [--runtime]",
  "facet object-template migrate [<dirs...>] --to <id@version> [--from <id[@version]>] [--fill] [--write] [--repo .] [--root objects dir] [--runtime]",
];

function parseObjectTemplateArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else if (i + 1 < argv.length) {
        value = argv[i + 1];
        i += 1;
      } else throw Object.assign(new Error(`missing value for --${name}`), { code: "USAGE" });
      flags[name] = value;
      continue;
    }
    positional.push(token);
  }
  return { flags, positional };
}

function errorOf(err) {
  return {
    code: err?.code ?? "OBJECT_TEMPLATE_ERROR",
    message: err?.message ?? String(err),
    ...(err?.details ? { details: err.details } : {}),
  };
}

function runtimeDataRootOf(env = process.env) {
  const explicit = String(env?.FACET_DATA_ROOT ?? "").trim();
  if (explicit) return path.resolve(explicit);
  const dataRoot = String(env?.DATA_ROOT ?? "").trim();
  if (dataRoot) return path.resolve(dataRoot);
  const platform = String(env?.PLATFORM_DATA_DIR ?? "").trim();
  if (platform) return path.join(path.resolve(platform), "facet");
  return path.resolve("data");
}

export function runtimeObjectsRoot(env = process.env) {
  return path.join(runtimeDataRootOf(env), "objects");
}

function bundledObjectsRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "objects");
}

function storeRootOf(flags, env = process.env) {
  if (flags.runtime) {
    if ((typeof flags.root === "string" && flags.root.trim()) || (typeof flags.repo === "string" && flags.repo.trim())) {
      throw Object.assign(new Error("--runtime cannot be combined with --root or --repo"), { code: "USAGE" });
    }
    return runtimeObjectsRoot(env);
  }
  if (typeof flags.root === "string" && flags.root.trim()) return path.resolve(flags.root);
  if (typeof flags.repo === "string" && flags.repo.trim()) return path.join(path.resolve(flags.repo), "objects");
  const envRoot = String(env?.FACET_OBJECTS_ROOT ?? "").trim();
  if (envRoot) return path.resolve(envRoot);
  const overlay = runtimeObjectsRoot(env);
  if (fs.existsSync(path.join(overlay, "registry", "index.json"))) return overlay;
  return path.join(process.cwd(), "objects");
}

function seedRuntimeOverlayIfNeeded(root, log) {
  const indexFile = path.join(root, "registry", "index.json");
  if (fs.existsSync(indexFile)) return null;
  const bundled = bundledObjectsRoot();
  const bundledIndex = path.join(bundled, "registry", "index.json");
  if (!fs.existsSync(bundledIndex) || path.resolve(bundled) === path.resolve(root)) return null;
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(bundled, root, { recursive: true, force: false, errorOnExist: false });
  log(`seeded runtime objects overlay from bundled store: ${bundled} -> ${root}`);
  return bundled;
}

function registryFileOf(root) {
  return path.join(root, "registry", "index.json");
}

function requireRegistry(root) {
  if (!fs.existsSync(registryFileOf(root))) {
    throw Object.assign(
      new Error(`object store registry not found: ${registryFileOf(root)} (run facet object-template publish <packageDir> first, or pass --root/--repo)`),
      { code: "OBJECTS_REGISTRY_MISSING" },
    );
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function scaffoldFiles({ id, version, kind, objectType, title, description }) {
  const manifest = {
    schema: TEMPLATE_SCHEMA,
    objectType,
    id,
    version,
    kind,
    title,
    description,
    envelope: ENVELOPE,
    blocksSchema: "blocks.schema.json",
    prompt: "prompt.md",
    checks: ["no-placeholder-markers", "refs-resolve"],
    views: [
      {
        id: "review",
        title: "评审页",
        renderer: "html-sections@1",
      },
    ],
  };
  const blocksSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: `${title} blocks`,
    type: "object",
    additionalProperties: false,
    required: ["summary"],
    properties: {
      summary: { title: "一句话结论", type: "string", minLength: 8 },
      details: { title: "详细说明", type: "string" },
    },
  };
  const prompt = [
    `# 生成提示：${title}（${id}）`,
    "",
    `你正在填写模板 \`${id}@${version}\` 定义的对象文档。交付物是工作树内的对象实例目录（\`instance.json\`），不是普通 Markdown。`,
    "",
    "1. `summary`：用一句话写清结论（至少 8 个字符）。",
    "2. `details`：补充事实、依据与取舍；不要把 TODO/TBD/FIXME 或占位符写进交付内容。",
    "3. 将 `instance.json` 的 `status` 从 draft 推进到 review 或 approved，并保留模板固定的 id/version/digest。",
    "4. `refs` 只引用工作树内相对路径；引用的文件必须真实存在。",
    "",
  ].join("\n");
  return { manifest, blocksSchema, prompt };
}

export async function objectTemplateMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  try {
    const { flags, positional } = parseObjectTemplateArgs(argv);
    const cmd = String(positional[0] ?? (flags.help ? "help" : "list")).trim();
    if (flags.help || cmd === "help") {
      log(JSON.stringify({ ok: true, usage: USAGE }));
      return 0;
    }
    if (cmd === "init" && positional.length > 2) throw Object.assign(new Error("unexpected positional arguments for object-template init"), { code: "USAGE" });
    if (["show", "publish"].includes(cmd) && positional.length > 2) throw Object.assign(new Error(`unexpected positional arguments for object-template ${cmd}`), { code: "USAGE" });
    if (["diff", "replace"].includes(cmd) && positional.length > 3) throw Object.assign(new Error(`unexpected positional arguments for object-template ${cmd}`), { code: "USAGE" });
    if (cmd === "upgrade" && positional.length > 3) throw Object.assign(new Error("unexpected positional arguments for object-template upgrade"), { code: "USAGE" });
    if (cmd === "list" && positional.length > 1) throw Object.assign(new Error("unexpected positional arguments for object-template list"), { code: "USAGE" });
    if (cmd === "validate" && positional.length > 2) throw Object.assign(new Error("unexpected positional arguments for object-template validate"), { code: "USAGE" });

    const root = storeRootOf(flags);

    if (cmd === "init") {
      const id = String(positional[1] ?? "").trim();
      const version = String(flags.version ?? "1.0.0").trim();
      const kind = String(flags.kind ?? id).trim();
      const objectType = String(flags["object-type"] ?? "document").trim();
      if (!/^[a-z][a-z0-9-]{1,63}$/.test(id)) {
        throw Object.assign(new Error("usage: facet object-template init <id> [--version X.Y.Z] [--kind <kind>] [--object-type document] [--title ...] [--description ...] [--repo .] [--root objects dir] [--force]"), { code: "USAGE" });
      }
      if (!/^\d+\.\d+\.\d+$/.test(version)) throw Object.assign(new Error("version must match X.Y.Z"), { code: "USAGE" });
      if (!/^[a-z][a-z0-9-]*$/.test(kind)) throw Object.assign(new Error("kind must match ^[a-z][a-z0-9-]*$"), { code: "USAGE" });
      if (!/^[a-z][a-z0-9-]*$/.test(objectType)) throw Object.assign(new Error("object-type must match ^[a-z][a-z0-9-]*$"), { code: "USAGE" });
      const title = typeof flags.title === "string" && flags.title.trim() ? flags.title.trim() : id;
      const description = typeof flags.description === "string" && flags.description.trim()
        ? flags.description.trim()
        : `公司自定义对象模板：${title}。`;
      const targetDir = path.join(root, "templates", id, version);
      const manifestFile = path.join(targetDir, "template.json");
      if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0 && !flags.force) {
        throw Object.assign(new Error(`template package already exists: ${id}@${version} (${targetDir}); pass --force to overwrite`), { code: "TEMPLATE_PACKAGE_EXISTS", details: { id, version, targetDir } });
      }
      if (flags.force && fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: true });
      fs.mkdirSync(targetDir, { recursive: true });
      const scaffold = scaffoldFiles({ id, version, kind, objectType, title, description });
      writeJson(manifestFile, scaffold.manifest);
      writeJson(path.join(targetDir, "blocks.schema.json"), scaffold.blocksSchema);
      fs.writeFileSync(path.join(targetDir, "prompt.md"), scaffold.prompt, "utf8");
      const check = validateTemplatePackage(targetDir);
      log(JSON.stringify({
        ok: check.ok,
        root,
        id,
        version,
        dir: targetDir,
        files: ["template.json", "blocks.schema.json", "prompt.md"],
        digest: check.digest,
        ...(check.ok ? {} : { errors: check.errors }),
      }));
      return check.ok ? 0 : 1;
    }

    if (cmd === "validate") {
      const target = positional[1] ?? flags.dir ?? null;
      if (flags.all || !target) {
        requireRegistry(root);
        const report = checkAll(root);
        const templateErrors = report.errors.filter((e) => e.scope === "template");
        const templateWarnings = report.warnings.filter((w) => w.scope === "template");
        const errors = flags.deep ? report.errors : templateErrors;
        const warnings = flags.deep ? report.warnings : templateWarnings;
        const ok = errors.length === 0;
        log(JSON.stringify({
          root,
          mode: "all",
          ...report,
          ok,
          errors,
          warnings,
          deep: Boolean(flags.deep),
          ...(flags.deep ? {} : { skippedNonTemplateErrors: report.errors.length - templateErrors.length }),
        }));
        return ok ? 0 : 1;
      }
      const resolvedPath = path.resolve(String(target));
      if (String(target).includes("@") && !fs.existsSync(resolvedPath)) {
        const resolved = resolveTemplate(root, String(target));
        log(JSON.stringify({
          ok: true,
          root,
          mode: "ref",
          id: resolved.id,
          version: resolved.version,
          ref: resolved.refString,
          digest: resolved.digest,
          manifest: resolved.manifest,
          files: resolved.files,
        }));
        return 0;
      }
      const check = validateTemplatePackage(resolvedPath);
      log(JSON.stringify({
        ok: check.ok,
        root,
        mode: "package",
        dir: resolvedPath,
        digest: check.digest,
        manifest: check.manifest,
        files: check.files,
        errors: check.errors,
        warnings: check.warnings,
      }));
      return check.ok ? 0 : 1;
    }

    if (cmd === "publish") {
      const pkgDir = positional[1] ?? flags.dir;
      if (!pkgDir) throw Object.assign(new Error("usage: facet object-template publish <packageDir> [--repo .] [--root objects dir] [--runtime]"), { code: "USAGE" });
      const abs = path.resolve(String(pkgDir));
      if (!fs.existsSync(abs)) throw Object.assign(new Error(`package directory not found: ${abs}`), { code: "USAGE" });
      const seededFrom = flags.runtime ? seedRuntimeOverlayIfNeeded(root, log) : null;
      const res = publishTemplate(root, abs);
      if (!res.ok) {
        log(JSON.stringify({ ok: false, root, dir: abs, ...(seededFrom ? { seededFrom } : {}), errors: res.errors }));
        return 1;
      }
      log(JSON.stringify({ ok: true, root, dir: abs, ...(seededFrom ? { seededFrom } : {}), ...res }));
      return 0;
    }

    if (cmd === "list") {
      requireRegistry(root);
      const templates = listTemplates(root);
      log(JSON.stringify({ ok: true, root, count: templates.length, templates }));
      return 0;
    }

    if (cmd === "show") {
      const rawRef = String(positional[1] ?? "").trim();
      if (!rawRef) throw Object.assign(new Error("usage: facet object-template show <id[@version|@latest]> [--repo .] [--root objects dir]"), { code: "USAGE" });
      const ref = rawRef.includes("@") ? rawRef : `${rawRef}@latest`;
      const resolved = resolveTemplate(root, ref);
      log(JSON.stringify({
        ok: true,
        root,
        id: resolved.id,
        version: resolved.version,
        ref: resolved.refString,
        digest: resolved.digest,
        deprecated: resolved.deprecated,
        replacedBy: resolved.replacedBy,
        dir: resolved.dir,
        manifest: resolved.manifest,
        files: resolved.files,
      }));
      return 0;
    }

    if (cmd === "diff") {
      const fromRef = String(positional[1] ?? "").trim();
      const toRef = String(positional[2] ?? "").trim();
      if (!fromRef || !toRef) throw Object.assign(new Error("usage: facet object-template diff <fromRef> <toRef> [--repo .] [--root objects dir]"), { code: "USAGE" });
      const diff = diffTemplates(root, fromRef, toRef);
      log(JSON.stringify({ ok: true, root, diff }));
      return 0;
    }

    if (cmd === "replace") {
      const oldRef = String(positional[1] ?? "").trim();
      const newRef = String(positional[2] ?? "").trim();
      if (!oldRef || !newRef) throw Object.assign(new Error("usage: facet object-template replace <oldRef> <newRef> [--repo .] [--root objects dir]"), { code: "USAGE" });
      const res = replaceTemplate(root, oldRef, newRef);
      log(JSON.stringify({ ok: true, root, ...res }));
      return 0;
    }

    if (cmd === "upgrade") {
      const instanceDir = String(positional[1] ?? "").trim();
      const toRef = String(positional[2] ?? flags.to ?? "").trim();
      if (!instanceDir || !toRef) throw Object.assign(new Error("usage: facet object-template upgrade <instanceDir> <toRef> --out <newDir> [--fill]"), { code: "USAGE" });
      if (!flags.out) {
        const plan = planInstanceUpgrade(root, path.resolve(instanceDir), toRef, { fill: Boolean(flags.fill) });
        log(JSON.stringify({ ok: plan.ok, root, dryRun: true, plan }));
        return plan.ok ? 0 : 1;
      }
      const res = upgradeInstance(root, path.resolve(instanceDir), toRef, path.resolve(String(flags.out)), { fill: Boolean(flags.fill) });
      log(JSON.stringify({ ok: true, root, ...res }));
      return 0;
    }

    if (cmd === "migrate") {
      const toRef = String(flags.to ?? positional[1] ?? "").trim();
      if (!toRef) throw Object.assign(new Error("usage: facet object-template migrate [<dirs...>] --to <id@version> [--from <id[@version]>] [--fill] [--write]"), { code: "USAGE" });
      const explicitDirs = flags.to !== undefined ? positional.slice(1) : positional.slice(2);
      const dirs = explicitDirs.length
        ? explicitDirs.map((dir) => path.resolve(String(dir)))
        : [typeof flags.repo === "string" && flags.repo.trim() ? path.resolve(flags.repo) : path.dirname(root)];
      const res = migrateInstances(root, {
        toRef,
        fromRef: flags.from ?? null,
        dirs,
        write: Boolean(flags.write),
        fill: Boolean(flags.fill),
      });
      log(JSON.stringify({ ...res, dryRun: !flags.write }));
      return res.ok ? 0 : 1;
    }

    throw Object.assign(new Error(`unknown object-template subcommand: ${cmd}`), { code: "USAGE" });
  } catch (err) {
    logError(JSON.stringify({ ok: false, error: errorOf(err) }));
    return err?.code === "USAGE" ? 2 : 1;
  }
}

export default { objectTemplateMain };