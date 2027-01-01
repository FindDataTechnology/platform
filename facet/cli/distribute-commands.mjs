// ── facet distribute — pack.distribute 的平台 CLI 入口 ──────────────────────
//
// 从本地 pack 目录 / manifest.json 生成一个可独立托管和转发的分发目录：
//   facet distribute <packDir|manifest.json> --out <dir> [--pack-id <id>]
//                    [--targets workbuddy,codex,claude-code,doubao,wechat,feishu]
//                    [--base-url <url>] [--public-url <url>] [--now <iso>]
//                    [--publish fd-pages [--slug <slug>] [--site-id <siteId>] [--ttl-hours H]]
//                    [--json] [--dry-run]
//
// `--publish fd-pages` 会调用既有 fd-pages CLI（管理 API）：preflight → publish
// （或复用站点 active share）→ 用真实 publicUrl 重建二维码/页面 → version upload。
// 只有拿到 fd-pages 返回的真实 URL 才把 fd-pages 目标标为 published。
// 凭据只从 FD_PAGES_URL / PAGES_API_TOKEN 环境变量读取，不写入输出目录、不打印。

import fs from "node:fs";
import path from "node:path";
import {
  applyFdPagesPublication,
  buildPackDistributionBundle,
  DEFAULT_BASE_URL,
  DEFAULT_DISTRIBUTION_TARGETS,
  DISTRIBUTION_TARGETS,
  parseDistributionTargets,
} from "../../lib/pack-distribute.js";
import { fdPagesPublishAndRefresh, FdPagesCliError } from "../../lib/fd-pages-publisher.js";

export const DISTRIBUTE_USAGE = `usage: facet distribute <packDir|manifest.json> [options]

  从 pack manifest 生成静态分发页、各 Harness 的安装/人工步骤、分享文案与二维码。
  不调用未公开的平台接口、不模拟点击、不保存账号凭据。

options:
  --out <dir>         输出目录（缺省 ./dist/<pack-slug>）
  --pack-id <id>      覆盖 pack id（manifest 里没有 id 时建议提供）
  --targets <a,b,c>   分发目标（缺省 ${DEFAULT_DISTRIBUTION_TARGETS.join(",")}）
                      可选：${Object.keys(DISTRIBUTION_TARGETS).join(" | ")}
  --base-url <url>    FACET 市场地址（缺省 ${DEFAULT_BASE_URL}）
  --public-url <url>  分发页已发布后的 HTTPS 链接（不自动发布时手工传入）
  --publish fd-pages  调用 fd-pages 管理 API 真实发布，回填公网 URL 与二维码
  --slug <slug>       --publish：fd-pages 分享 slug（缺省由 fd-pages 生成）
  --site-id <id>      --publish：复用已有 fd-pages 站点并上传新版本
  --ttl-hours <h>     --publish：新分享的有效期（小时）
  --fd-pages-cli <p>  覆盖 fd-pages CLI 路径（也可用 FD_PAGES_CLI）
  --now <iso>         固定生成时间（测试/可复现构建用）
  --json              输出单行 JSON 结果
  --dry-run           只生成计划、不写盘、不发布
  -h, --help          显示本帮助

  环境变量（仅 --publish fd-pages 使用）：FD_PAGES_URL、PAGES_API_TOKEN（或 FD_PAGES_TOKEN）。`;

function parseArgs(argv) {
  const opts = { _: [], json: false, dryRun: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("-")) {
      opts._.push(arg);
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      continue;
    }
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    if (arg === "--dry-run") {
      opts.dryRun = true;
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const valueFromEq = eq >= 0 ? arg.slice(eq + 1) : null;
    const nextValue = () => {
      if (valueFromEq !== null) return valueFromEq;
      i += 1;
      if (i >= argv.length) throw new Error(`missing value for ${flag}`);
      return argv[i];
    };
    if (flag === "--out") opts.out = nextValue();
    else if (flag === "--pack-id") opts.packId = nextValue();
    else if (flag === "--targets") opts.targets = nextValue();
    else if (flag === "--base-url") opts.baseUrl = nextValue();
    else if (flag === "--public-url") opts.publicUrl = nextValue();
    else if (flag === "--publish") opts.publish = nextValue();
    else if (flag === "--slug") opts.slug = nextValue();
    else if (flag === "--site-id") opts.siteId = nextValue();
    else if (flag === "--ttl-hours") {
      const value = Number(nextValue());
      if (!Number.isFinite(value) || value <= 0) throw new Error("--ttl-hours must be a positive number");
      opts.ttlHours = value;
    } else if (flag === "--fd-pages-cli") opts.fdPagesCli = nextValue();
    else if (flag === "--now") opts.now = nextValue();
    else throw new Error(`unknown option ${flag}`);
  }
  return opts;
}

async function readJsonFile(file) {
  let text;
  try {
    text = await fs.promises.readFile(file, "utf8");
  } catch (err) {
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`invalid JSON in ${file}: ${err.message}`);
  }
}

async function resolvePackInput(input) {
  if (!input) throw new Error("missing pack directory or manifest.json path");
  const resolved = path.resolve(String(input));
  let stat;
  try {
    stat = await fs.promises.stat(resolved);
  } catch {
    throw new Error(`pack path not found: ${resolved}`);
  }
  if (stat.isDirectory()) {
    const manifestFile = path.join(resolved, "manifest.json");
    const packFile = path.join(resolved, "pack.json");
    let manifest = null;
    let pack = null;
    if (fs.existsSync(manifestFile)) manifest = await readJsonFile(manifestFile);
    else if (fs.existsSync(packFile)) pack = await readJsonFile(packFile);
    else throw new Error(`no manifest.json or pack.json under ${resolved}`);
    if (!manifest && pack) manifest = pack;
    if (manifest && !manifest.id && fs.existsSync(packFile) && packFile !== manifestFile) {
      try {
        pack = pack || (await readJsonFile(packFile));
        if (pack?.id || pack?.packId) manifest = { ...manifest, id: pack.id || pack.packId };
      } catch {
        /* pack.json is optional metadata; ignore unreadable side file */
      }
    }
    return { manifest, source: manifestFile, packDir: resolved };
  }
  const manifest = await readJsonFile(resolved);
  return { manifest, source: resolved, packDir: path.dirname(resolved) };
}

function slugForOut(manifest) {
  const name = String(manifest?.name || "pack").trim().toLowerCase();
  const slug = name.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return slug || "pack";
}

async function writeBundle(outDir, bundle) {
  const fileList = Object.keys(bundle.files).sort();
  await fs.promises.mkdir(outDir, { recursive: true });
  for (const rel of fileList) {
    const target = path.join(outDir, rel);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, bundle.files[rel], "utf8");
  }
  await fs.promises.writeFile(path.join(outDir, "release.json"), bundle.releaseJson, "utf8");
}

export async function distributeMain(argv = [], deps = {}) {
  const log = deps.log || ((line) => console.log(line));
  const logError = deps.logError || ((line) => console.error(line));
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    logError(JSON.stringify({ ok: false, error: { code: "distribute_args_invalid", message: err.message } }));
    return 2;
  }
  if (opts.help) {
    log(DISTRIBUTE_USAGE);
    return 0;
  }
  try {
    if (opts._.length === 0) throw new Error("missing pack directory or manifest.json path");
    if (opts._.length > 1) throw new Error(`unexpected positional argument: ${opts._[1]}`);
    if (opts.publish && opts.publish !== "fd-pages") {
      throw new Error(`unknown --publish target '${opts.publish}' (supported: fd-pages)`);
    }
    if (opts.publish && opts.publicUrl) {
      throw new Error("--publish fd-pages cannot be combined with --public-url (the public URL comes from fd-pages)");
    }
    if (opts.publicUrl) {
      let parsed;
      try {
        parsed = new URL(opts.publicUrl);
      } catch {
        throw new Error("--public-url must be a valid URL");
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("--public-url must use http(s)");
      }
    }
    const { manifest, source } = await resolvePackInput(opts._[0]);
    const outDir = path.resolve(opts.out || path.join(process.cwd(), "dist", slugForOut(manifest)));
    const targetIds = parseDistributionTargets(opts.targets);
    if (opts.publish === "fd-pages" && !targetIds.includes("fd-pages")) targetIds.push("fd-pages");
    const buildOpts = {
      manifest,
      packId: opts.packId,
      targets: targetIds,
      baseUrl: opts.baseUrl,
      publicUrl: opts.publicUrl,
      now: opts.now,
    };

    let bundle = await buildPackDistributionBundle(buildOpts);
    if (!opts.dryRun) await writeBundle(outDir, bundle);

    let publishInfo = null;
    if (opts.publish === "fd-pages" && !opts.dryRun) {
      publishInfo = await fdPagesPublishAndRefresh({
        outDir,
        siteId: opts.siteId,
        slug: opts.slug,
        name: `${bundle.plan.pack.name} · Pack 分发页`,
        ttlHours: opts.ttlHours,
        cliPath: opts.fdPagesCli,
        env: deps.env || process.env,
        note: `pack.distribute ${bundle.plan.pack.name} v${bundle.plan.pack.version} 回填公开链接与二维码`,
        rebuild: async (publicUrl, draft) => {
          bundle = await buildPackDistributionBundle({
            ...buildOpts,
            publicUrl,
            publication: {
              siteId: draft.siteId,
              shareId: draft.shareId,
              slug: draft.slug,
              publicUrl,
              publishedAt: opts.now || new Date().toISOString(),
            },
          });
          await writeBundle(outDir, bundle);
        },
      });
      bundle = {
        ...bundle,
        plan: applyFdPagesPublication(bundle.plan, publishInfo),
      };
      bundle.releaseJson = `${JSON.stringify(bundle.plan, null, 2)}\n`;
      await fs.promises.writeFile(path.join(outDir, "release.json"), bundle.releaseJson, "utf8");
    }

    const fileList = Object.keys(bundle.files).sort();
    const allFiles = [...fileList, "release.json"];
    const summary = {
      ok: true,
      schema: bundle.plan.schema,
      ability: bundle.plan.ability,
      source,
      outDir,
      dryRun: Boolean(opts.dryRun),
      pack: {
        id: bundle.plan.pack.id,
        name: bundle.plan.pack.name,
        version: bundle.plan.pack.version,
      },
      share: bundle.plan.share,
      publish: publishInfo,
      targets: bundle.plan.targets.map((target) => ({
        id: target.id,
        label: target.label,
        mode: target.mode,
        status: target.status,
        installCommand: target.installCommand,
        artifactPath: target.artifactPath,
        ...(target.id === "fd-pages"
          ? {
              installUrl: target.publicUrl || null,
              qrUrl: target.qrUrl || null,
              siteId: target.siteId || null,
              shareId: target.shareId || null,
              version: target.version ?? null,
            }
          : {}),
      })),
      files: allFiles,
    };

    if (opts.json) {
      log(JSON.stringify(summary));
    } else {
      log(`pack.distribute · ${summary.pack.name} v${summary.pack.version}${summary.pack.id ? ` (${summary.pack.id})` : ""}`);
      log(`  输出：${outDir}${opts.dryRun ? "（dry-run，未写盘/未发布）" : ""}`);
      log(`  文件：${allFiles.length} 个${fileList.includes("qr.svg") ? "（含 qr.svg）" : "（未生成二维码：发布后用 --public-url 或 --publish fd-pages）"}`);
      log(`  分发页：${path.join(outDir, "index.html")}`);
      if (publishInfo) {
        log(`  已发布：${publishInfo.publicUrl}`);
        log(`  二维码：${publishInfo.qrUrl}`);
        log(`  fd-pages：site=${publishInfo.siteId} share=${publishInfo.shareId} version=${publishInfo.version}`);
      }
      for (const target of summary.targets) {
        log(`  - ${target.label}: ${target.mode} / ${target.status}${target.installCommand ? ` / ${target.installCommand}` : ` / ${target.artifactPath}`}`);
      }
    }
    return 0;
  } catch (err) {
    const code = err instanceof FdPagesCliError ? err.code : err?.code || "distribute_failed";
    if (opts.json) {
      log(JSON.stringify({ ok: false, error: { code, message: err.message } }));
    } else {
      logError(JSON.stringify({ ok: false, error: { code, message: err.message } }));
    }
    return 1;
  }
}
