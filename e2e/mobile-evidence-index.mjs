#!/usr/bin/env node
// Build a machine-readable index over the mobile E2E evidence directory.
//
// The Maestro artifact bundles (`--test-output-dir`) already carry the raw
// manifest/commands/logs/screenshots/video for each flow. This index adds the
// CI run identity, sourceCommit, catalog metadata (capability / title /
// description / platform-specific blueprint story id), per-item scheme &
// language markers, and byte-level hashes so a later verification pass can map
// named checkpoints onto blueprint stories and detect when evidence changed
// between runs.
//
// It also writes the store-listing material index (`store-listing.json` +
// `store-listing.md`): the App Store review screenshots and the WeChat review
// screenshots/description sources, derived only from the CI artifact (no local
// device required). Anything a local device/store-size pass would still need
// is listed under `limitations`, not invented.
//
// The catalog `e2e/mobile-checkpoints.json` is a contract: every declared
// checkpoint must exist in the artifact, and no undeclared takeScreenshot may
// appear. A mismatch writes the index (for debugging) and exits non-zero so a
// green CI job can never silently drop a checkpoint.
//
//   node e2e/mobile-evidence-index.mjs <evidence-dir> <ios|android>

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isEntrypoint } from "../scripts/lib/entrypoint.mjs";
import { loadCatalog, reconcileEvidence, reconcileRecordings, validateCatalog } from "./mobile-checkpoints.mjs";

export const EVIDENCE_INDEX_SCHEMA = "mobile-e2e-evidence-index/1";
export const STORE_LISTING_SCHEMA = "mobile-store-listing-index/1";
const SCREENSHOT_EXTS = new Set([".png", ".jpg", ".jpeg"]);
const RECORDING_EXTS = new Set([".mp4", ".mov"]);
const GENERATED_FILES = new Set(["index.json", "store-listing.json", "store-listing.md"]);

export function fileKind(ext) {
  const normalized = String(ext ?? "").toLowerCase();
  if (SCREENSHOT_EXTS.has(normalized)) return "screenshot";
  if (RECORDING_EXTS.has(normalized)) return "recording";
  return "artifact";
}

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function gitHead(cwd = process.cwd()) {
  try {
    return (
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || null
    );
  } catch {
    return null;
  }
}

function tokenIn(text, token) {
  return new RegExp(`(?:^|[\\/._-])${token}(?:[\\/._-]|$)`, "i").test(String(text ?? ""));
}

/**
 * Resolve the scheme (light|dark) and language (zh|en) markers for an evidence
 * item. Explicit catalog metadata wins; otherwise derive from flow/id/path
 * tokens, falling back to the simulator defaults (light / zh).
 */
export function resolveEvidenceMarkers({
  flow = "",
  id = "",
  path: relPath = "",
  meta = null,
  defaultScheme = "light",
  defaultLanguage = "zh",
} = {}) {
  const haystack = [flow, id, relPath].filter(Boolean).join("/");
  const declaredScheme = meta?.scheme ?? meta?.colorScheme;
  let scheme =
    typeof declaredScheme === "string" && declaredScheme.trim() ? declaredScheme.trim().toLowerCase() : null;
  if (!scheme) {
    if (tokenIn(haystack, "dark")) scheme = "dark";
    else if (tokenIn(haystack, "light")) scheme = "light";
    else scheme = defaultScheme;
  }
  const declaredLanguage = meta?.language ?? meta?.locale;
  let language =
    typeof declaredLanguage === "string" && declaredLanguage.trim()
      ? declaredLanguage.trim().toLowerCase()
      : null;
  if (!language) {
    const found = /(?:^|[\/._-])(zh|en)(?:[\/._-]|$)/i.exec(haystack);
    language = found ? found[1].toLowerCase() : defaultLanguage;
  }
  return { scheme, language };
}

function walk(dir, root) {
  if (!fs.existsSync(dir)) return [];
  const entries = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      entries.push(...walk(full, root));
      continue;
    }
    const rel = path.relative(root, full).split(path.sep).join("/");
    if (GENERATED_FILES.has(rel)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    entries.push({
      path: rel,
      kind: fileKind(ext),
      bytes: fs.statSync(full).size,
      sha256: sha256(full),
    });
  }
  return entries;
}

function flowOf(relPath) {
  const [flow] = relPath.split("/");
  return flow || "root";
}

function basenameNoExt(relPath) {
  return path.basename(relPath, path.extname(relPath));
}

function escapePipe(value) {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/**
 * Build the store-listing material index (App Store / WeChat review) from the
 * evidence index. Pure function: no filesystem access.
 */
export function buildStoreListing(index) {
  const sourceCommit = index.sourceCommit ?? index.run?.sha ?? null;
  const screenshots = (index.checkpoints ?? []).map((cp) => ({
    id: cp.id,
    flow: cp.flow,
    path: cp.path,
    title: cp.title ?? cp.id,
    description: cp.description ?? "",
    capability: cp.capability ?? null,
    story: cp.story ?? null,
    scheme: cp.scheme ?? null,
    language: cp.language ?? null,
    sourceCommit: cp.sourceCommit ?? sourceCommit,
  }));
  const recordings = (index.recordings ?? []).map((rec) => ({
    id: rec.id,
    flow: rec.flow,
    path: rec.path,
    flowTitle: rec.flowTitle ?? null,
    capability: rec.capability ?? null,
    scheme: rec.scheme ?? null,
    language: rec.language ?? null,
    sourceCommit: rec.sourceCommit ?? sourceCommit,
  }));
  const flows = [...new Set([...screenshots.map((s) => s.flow), ...recordings.map((r) => r.flow)])];
  const descriptionSources = flows.map((flow) => {
    const items = screenshots.filter((s) => s.flow === flow);
    const recs = recordings.filter((r) => r.flow === flow);
    return {
      flow,
      capability: items[0]?.capability ?? recs[0]?.capability ?? null,
      title: items[0]?.title ?? recs[0]?.flowTitle ?? flow,
      screenshotCount: items.length,
      screenshots: items.map((s) => ({ path: s.path, title: s.title, description: s.description })),
      recordings: recs.map((r) => ({ path: r.path, id: r.id })),
    };
  });
  return {
    schema: STORE_LISTING_SCHEMA,
    generatedAt: index.generatedAt ?? null,
    platform: index.platform ?? null,
    sourceCommit,
    run: {
      repository: index.run?.repository ?? null,
      runId: index.run?.runId ?? null,
      runUrl: index.run?.runUrl ?? null,
      workflow: index.run?.workflow ?? null,
      event: index.run?.event ?? null,
      ref: index.run?.ref ?? null,
      sha: index.run?.sha ?? null,
    },
    summary: { flows: flows.length, screenshots: screenshots.length, recordings: recordings.length },
    appStore: {
      store: "apple-app-store",
      reviewScreenshots: screenshots,
      descriptionSources,
    },
    wechat: {
      store: "wechat-app-review",
      reviewScreenshots: screenshots,
      descriptionSources,
    },
    recordings,
    descriptionSources,
    limitations: [
      "本索引只引用 CI artifact 里真实存在的截图与录屏（相对 evidence 根目录的路径 + sha256），不随 git 仓提交二进制。",
      "App Store 6.7\"/6.5\" 专用尺寸拼图与商店宣传文案润色：本机/CI 不可得，未编造，需上架前人工补。",
      "微信审核材料复用同一批 CI 截图与 e2e/mobile-checkpoints.json 的 title/description 作为描述来源。",
      "本机真机状态未采集：全部截图/录屏来自 CI 模拟器运行。",
    ],
  };
}

export function renderStoreListingMarkdown(listing) {
  const lines = [];
  lines.push(`# 上架材料索引（${listing.platform ?? "unknown"}）`);
  lines.push("");
  lines.push("> 由 `e2e/mobile-evidence-index.mjs` 从 CI artifact 生成，勿手改。");
  lines.push("");
  lines.push(`- 生成时间：${listing.generatedAt ?? "—"}`);
  lines.push(`- 来源 commit：\`${listing.sourceCommit ?? "—"}\``);
  lines.push(`- CI 运行：${listing.run?.runUrl ?? "—"}`);
  lines.push(
    `- 汇总：${listing.summary.flows} 个 flow · ${listing.summary.screenshots} 张截图 · ${listing.summary.recordings} 段录屏`,
  );
  lines.push("");
  lines.push("## App Store 审核截图");
  lines.push("");
  lines.push("| flow | 截图 | 标题 | 说明 | 配色 | 语言 | 文件 |");
  lines.push("|---|---|---|---|---|---|---|");
  for (const shot of listing.appStore.reviewScreenshots) {
    lines.push(
      `| ${shot.flow} | \`${shot.id}\` | ${escapePipe(shot.title)} | ${escapePipe(shot.description)} | ${shot.scheme ?? "—"} | ${shot.language ?? "—"} | \`${shot.path}\` |`,
    );
  }
  lines.push("");
  lines.push("## 微信审核截图（复用同一批 CI 截图）");
  lines.push("");
  lines.push("| flow | capability | 标题 | 截图数 |");
  lines.push("|---|---|---|---|");
  for (const source of listing.wechat.descriptionSources) {
    lines.push(`| ${source.flow} | ${source.capability ?? "—"} | ${escapePipe(source.title)} | ${source.screenshotCount} |`);
  }
  lines.push("");
  lines.push("## 录屏");
  lines.push("");
  lines.push("| flow | 录屏 | 文件 | 配色 | 语言 |");
  lines.push("|---|---|---|---|---|");
  for (const rec of listing.recordings) {
    lines.push(
      `| ${rec.flow} | \`${rec.id}\` | \`${rec.path}\` | ${rec.scheme ?? "—"} | ${rec.language ?? "—"} |`,
    );
  }
  lines.push("");
  lines.push("## 本机不可得 / 未包含（如实标注）");
  lines.push("");
  for (const note of listing.limitations) lines.push(`- ${note}`);
  lines.push("");
  return lines.join("\n");
}

/**
 * Build the evidence index for `<root>` / `<platform>` (pure apart from reading
 * the evidence dir and catalog files).
 */
export function buildEvidenceIndex({ root, platform, env = process.env, now = new Date().toISOString() } = {}) {
  const files = walk(root, root).sort((a, b) => a.path.localeCompare(b.path));

  const catalogStatus = validateCatalog();
  const catalog = catalogStatus.catalog || loadCatalog();
  const checkpointMeta = new Map();
  const checkpointOrder = new Map();
  for (const [flow, entry] of Object.entries(catalog.flows || {})) {
    for (const [index, cp] of entry.checkpoints.entries()) {
      checkpointMeta.set(cp.id, { flow, capability: entry.capability, ...cp });
      checkpointOrder.set(`${flow}/${cp.id}`, index);
    }
  }

  const flowOrder = new Map(Object.keys(catalog.flows || {}).map((flow, index) => [flow, index]));

  const sourceCommit = env.SOURCE_COMMIT || env.GITHUB_SHA || gitHead(process.cwd()) || null;

  const checkpoints = files
    .filter((f) => f.kind === "screenshot" && f.path.includes("/takeScreenshot/"))
    .map((f) => {
      const id = basenameNoExt(f.path);
      const flow = flowOf(f.path);
      const meta = checkpointMeta.get(id);
      const markers = resolveEvidenceMarkers({ flow, id, path: f.path, meta });
      return {
        id,
        flow,
        path: f.path,
        bytes: f.bytes,
        sha256: f.sha256,
        sourceCommit,
        scheme: markers.scheme,
        language: markers.language,
        ...(meta
          ? {
              capability: meta.capability,
              title: meta.title,
              description: meta.description,
              story: meta.story ?? null,
            }
          : {}),
      };
    })
    .sort((a, b) => {
      const flowDiff =
        (flowOrder.get(a.flow) ?? Number.MAX_SAFE_INTEGER) - (flowOrder.get(b.flow) ?? Number.MAX_SAFE_INTEGER);
      if (flowDiff !== 0) return flowDiff;
      const orderDiff =
        (checkpointOrder.get(`${a.flow}/${a.id}`) ?? Number.MAX_SAFE_INTEGER) -
        (checkpointOrder.get(`${b.flow}/${b.id}`) ?? Number.MAX_SAFE_INTEGER);
      return orderDiff !== 0 ? orderDiff : a.path.localeCompare(b.path);
    });

  const recordings = files
    .filter((f) => f.kind === "recording" && f.path.includes("/startRecording/"))
    .map((f) => {
      const id = basenameNoExt(f.path);
      const flow = flowOf(f.path);
      const flowEntry = catalog.flows?.[flow] ?? null;
      const markers = resolveEvidenceMarkers({ flow, id, path: f.path, meta: flowEntry });
      return {
        id,
        flow,
        path: f.path,
        bytes: f.bytes,
        sha256: f.sha256,
        sourceCommit,
        scheme: markers.scheme,
        language: markers.language,
        ...(flowEntry
          ? {
              capability: flowEntry.capability ?? null,
              flowTitle: flowEntry.title ?? null,
            }
          : {}),
      };
    });

  const flows = [
    ...new Set(
      files
        .map((f) => f.path.split("/"))
        .filter((parts) => parts.length > 1 && parts[0] !== "root")
        .map(([flow]) => flow),
    ),
  ].sort();

  const reconcile = reconcileEvidence(catalog, { flows, checkpoints });
  const recordingReconcile = reconcileRecordings(catalog, recordings);

  const repo = env.GITHUB_REPOSITORY || "FindDataTechnology/platform";
  const runId = env.GITHUB_RUN_ID || null;
  const server = env.GITHUB_SERVER_URL || "https://github.com";

  const index = {
    schema: EVIDENCE_INDEX_SCHEMA,
    generatedAt: now,
    sourceCommit,
    platform,
    run: {
      repository: repo,
      runId,
      runAttempt: env.GITHUB_RUN_ATTEMPT || null,
      runUrl: runId ? `${server}/${repo}/actions/runs/${runId}` : null,
      workflow: env.GITHUB_WORKFLOW || null,
      event: env.GITHUB_EVENT_NAME || null,
      ref: env.GITHUB_REF || null,
      sha: env.GITHUB_SHA || null,
      job: env.GITHUB_JOB || null,
    },
    storeListing: {
      schema: STORE_LISTING_SCHEMA,
      json: "store-listing.json",
      markdown: "store-listing.md",
    },
    checkpointCatalog: {
      schema: catalog.schema || null,
      version: catalog.version || null,
      platforms: catalog.platforms || [],
      validationErrors: catalogStatus.errors,
      ...reconcile,
      recordings: recordingReconcile,
      recordingsOk: recordingReconcile.ok,
    },
    flows,
    checkpoints,
    recordings,
    files,
  };

  return { index, catalogStatus, reconcile, recordingReconcile };
}

export function runCli(argv = process.argv.slice(2), env = process.env) {
  const root = argv[0];
  const platform = argv[1];

  if (!root || !platform) {
    console.error("usage: node e2e/mobile-evidence-index.mjs <evidence-dir> <ios|android>");
    return 2;
  }

  fs.mkdirSync(root, { recursive: true });
  const { index, catalogStatus, reconcile, recordingReconcile } = buildEvidenceIndex({ root, platform, env });
  const outFile = path.join(root, "index.json");
  fs.writeFileSync(outFile, `${JSON.stringify(index, null, 2)}\n`);

  const listing = buildStoreListing(index);
  fs.writeFileSync(path.join(root, "store-listing.json"), `${JSON.stringify(listing, null, 2)}\n`);
  fs.writeFileSync(path.join(root, "store-listing.md"), renderStoreListingMarkdown(listing));

  console.log(
    `[evidence] ${outFile}: ${index.checkpoints.length} screenshot(s), ${index.recordings.length} recording(s), ${index.files.length} file(s)`,
  );
  console.log(
    `[evidence] store-listing: ${listing.summary.screenshots} screenshot(s), ${listing.summary.recordings} recording(s) → ${path.join(root, "store-listing.json")} / ${path.join(root, "store-listing.md")}`,
  );

  if (!catalogStatus.ok) {
    console.error("[evidence] checkpoint catalog invalid:");
    for (const error of catalogStatus.errors) console.error(`  - ${error}`);
  }
  if (!reconcile.ok) {
    console.error("[evidence] checkpoint catalog mismatch:");
    if (reconcile.missingFlows.length) {
      console.error(`  missing flows: ${reconcile.missingFlows.join(", ")}`);
    }
    for (const item of reconcile.missingCheckpoints) {
      console.error(`  missing checkpoint: ${item.flow}/${item.id}`);
    }
    for (const item of reconcile.unexpectedCheckpoints) {
      console.error(`  unexpected checkpoint: ${item.flow}/${item.id}`);
    }
    for (const item of reconcile.duplicateCheckpoints) {
      console.error(`  duplicate checkpoint: ${item.flow}/${item.id}`);
    }
  }
  if (!recordingReconcile.ok) {
    console.warn("[evidence] walkthrough recordings incomplete:");
    for (const item of recordingReconcile.missing) {
      console.warn(`  missing recording: ${item.flow}/${item.path}`);
    }
    for (const item of recordingReconcile.unexpected) {
      console.warn(`  unexpected recording: ${item.flow}/${item.path}`);
    }
    for (const item of recordingReconcile.duplicate) {
      console.warn(`  duplicate recordings: ${item.flow} (${item.count})`);
    }
  }
  return !catalogStatus.ok || !reconcile.ok ? 1 : 0;
}

if (isEntrypoint(import.meta.url)) {
  process.exitCode = runCli();
}
