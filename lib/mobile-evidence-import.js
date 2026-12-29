// Mobile CI evidence → Tide verify-evidence-bundle importer.
//
// GitHub Actions `app-e2e.yml` publishes two structured artifacts:
//   android-e2e-evidence / ios-e2e-evidence
// Each contains `evidence/index.json` (schema mobile-e2e-evidence-index/1) plus
// the Maestro screenshots (`*/takeScreenshot/*.png`) and walkthrough recordings
// (`*/startRecording/*.mp4`).
//
// This module validates the index + artifact bytes + GitHub run provenance, and
// maps the checkpoints/recordings deterministically into Tide's existing
// `verify-evidence-bundle/1` contract (one scenario per flow, every checkpoint
// screenshot and walkthrough recording attached). It never calls a model and
// never invents a pass: a non-success run, missing checkpoints, hash mismatch,
// missing recordings, or mismatched commit produces a refused import (or a
// blocked bundle when built locally for inspection).

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  EvidenceImportError,
  GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA,
  downloadGithubArtifactZip,
  fetchGithubRun,
  listRunArtifacts,
  parseGithubRepo,
  safeExtractArtifactZip,
} from "./github-evidence-import.js";
import { mapRawEvidenceToBundle } from "./verify-evidence-map.js";
import { canonicalEvidenceMappingPath } from "./verify-evidence-mapping.js";
import { VERIFY_EVIDENCE_MAPPING_SCHEMA } from "./verify-evidence-bundle.js";
import {
  expectedRecordingPath,
  reconcileRecordings,
  resolveAcceptanceForStory,
  resolveStoryForPlatform,
} from "../e2e/mobile-checkpoints.mjs";

export const MOBILE_EVIDENCE_INDEX_SCHEMA = "mobile-e2e-evidence-index/1";
export const MOBILE_EVIDENCE_IMPORT_RECEIPT_SCHEMA = "tide-mobile-evidence-import/1";
export const MOBILE_EVIDENCE_SPEC_SCHEMA = "verify-evidence-bundle-spec/1";
export const MOBILE_PLATFORMS = Object.freeze(["android", "ios"]);
export const MOBILE_ARTIFACT_NAMES = Object.freeze({
  android: "android-e2e-evidence",
  ios: "ios-e2e-evidence",
});

const PLATFORM_LABEL = {
  android: { name: "Android 模拟器", env: "GitHub Actions app-e2e / Android emulator (KVM)" },
  ios: { name: "iOS 模拟器", env: "GitHub Actions app-e2e / iOS simulator (macos-latest)" },
};

const FLOW_NOTES = {
  pairing: "App 模拟器真实运行；配对目标为本机 mock 服务（非生产环境）。",
  tabs: "App 模拟器真实运行；工作台数据来自本地 mock 服务（非生产环境）。",
  "language-switch": "App 模拟器真实运行；语言切换为真实本地 UI 状态，无后端依赖。",
  "chat-stream": "App 模拟器真实运行；LLM 上游为 dead-LLM mock，用于验证错误展示与 composer 可用性。",
  charts: "App 模拟器真实运行与原生 ChartView 渲染；助手响应由 chaos mock 网关提供（chart 模式），非真实模型。",
  zhiyu: "App 模拟器真实运行；壹座 mock 服务在本地模拟器/本机运行，非生产环境。",
  "zhiyu-attachment": "App 模拟器真实运行；附件经 E2E fixture 注入并由本地服务接收，非生产环境。",
  capture: "真实 server.js local-zhiyu + 真实 PG schema + App 模拟器运行；ASR/AI 纪要上游使用 e2e/capture-upstream-mock.mjs stub，录音适配器由 E2E fixture 提供。",
};

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

function fail(code, message, details = []) {
  throw new EvidenceImportError(code, message, details);
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function normSha(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(s) ? s : null;
}

export function mobileCommitMatches(expected, actual) {
  const a = normSha(expected);
  const b = normSha(actual);
  if (!a || !b) return false;
  const len = Math.min(a.length, b.length);
  return a.slice(0, len) === b.slice(0, len);
}

function isSafeRel(p) {
  if (!nonEmpty(p) || p.includes("\\") || p.startsWith("/") || /^[A-Za-z]:/.test(p)) return false;
  const parts = p.split("/");
  return parts.every((part) => part && part !== "." && part !== "..");
}

/** Recursively find the unique mobile evidence index.json for a platform. */
export function findMobileEvidenceIndex(rootDir, platform) {
  const rootAbs = path.resolve(rootDir);
  if (!existsSync(rootAbs) || !statSync(rootAbs).isDirectory()) {
    fail("EVIDENCE_DIR_MISSING", `mobile evidence directory does not exist: ${rootAbs}`);
  }
  const matches = [];
  const walk = (dir, depth) => {
    if (depth > 8) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, depth + 1);
      } else if (entry.name === "index.json") {
        try {
          const parsed = JSON.parse(readFileSync(abs, "utf8"));
          if (parsed?.schema === MOBILE_EVIDENCE_INDEX_SCHEMA) matches.push({ file: abs, dir: path.dirname(abs), index: parsed });
        } catch {
          /* ignore unrelated/invalid index.json candidates */
        }
      }
    }
  };
  walk(rootAbs, 0);
  const matching = platform ? matches.filter((m) => m.index?.platform === platform) : matches;
  if (matching.length === 0) {
    fail(
      "MOBILE_INDEX_NOT_FOUND",
      `no ${MOBILE_EVIDENCE_INDEX_SCHEMA} index${platform ? ` for platform ${platform}` : ""} found under ${rootAbs}`,
      matches.map((m) => `${m.index?.platform ?? "unknown"}: ${m.file}`),
    );
  }
  if (matching.length > 1) {
    fail(
      "MOBILE_INDEX_AMBIGUOUS",
      `multiple mobile evidence indexes found under ${rootAbs}`,
      matching.map((m) => m.file),
    );
  }
  return matching[0];
}

/**
 * Validate index structure and every referenced artifact's bytes/hash against
 * the extracted evidence directory. Pure read; throws on any mismatch.
 */
export function validateMobileEvidenceDirectory({ dir, platform, runId = null, expectedCommit = null, commit = null } = {}) {
  const found = findMobileEvidenceIndex(dir, platform);
  const { index, file: indexPath, dir: indexDir } = found;
  if (!MOBILE_PLATFORMS.includes(platform)) fail("PLATFORM_INVALID", `unsupported platform ${JSON.stringify(platform)}`);
  if (index.platform !== platform) {
    fail("PLATFORM_MISMATCH", `index platform ${JSON.stringify(index.platform)} does not match requested ${platform}`);
  }
  const catalog = index.checkpointCatalog;
  if (!isObject(catalog) || catalog.ok !== true) {
    fail("CATALOG_MISMATCH", `mobile evidence index checkpointCatalog.ok is not true`, [
      ...(Array.isArray(catalog?.validationErrors) ? catalog.validationErrors : []),
      ...(Array.isArray(catalog?.missingCheckpoints) ? catalog.missingCheckpoints.map((m) => `missing ${m.flow}/${m.id}`) : []),
      ...(Array.isArray(catalog?.unexpectedCheckpoints) ? catalog.unexpectedCheckpoints.map((m) => `unexpected ${m.flow}/${m.id}`) : []),
    ]);
  }
  if (!Array.isArray(index.checkpoints) || index.checkpoints.length === 0) {
    fail("CHECKPOINTS_EMPTY", "mobile evidence index has no checkpoints");
  }
  if (!Array.isArray(index.recordings)) {
    fail("RECORDINGS_INVALID", "mobile evidence index recordings must be an array");
  }
  const byPath = new Map((Array.isArray(index.files) ? index.files : []).map((f) => [f.path, f]));
  const verified = [];
  const verifyArtifact = (item, kind) => {
    if (!isObject(item) || !isSafeRel(item.path)) {
      fail("ARTIFACT_PATH_UNSAFE", `${kind} has unsafe path ${JSON.stringify(item?.path)}`);
    }
    const abs = path.resolve(indexDir, item.path);
    if (abs !== indexDir && !abs.startsWith(indexDir + path.sep)) {
      fail("ARTIFACT_PATH_UNSAFE", `${kind} path escapes evidence dir: ${item.path}`);
    }
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      fail("ARTIFACT_MISSING", `${kind} file missing: ${item.path}`);
    }
    const buf = readFileSync(abs);
    const sha = sha256Hex(buf);
    if (item.bytes !== undefined && Number(item.bytes) !== buf.length) {
      fail("ARTIFACT_BYTES_MISMATCH", `${kind} ${item.path}: bytes ${buf.length} != index ${item.bytes}`);
    }
    if (item.sha256 && String(item.sha256).toLowerCase() !== sha) {
      fail("ARTIFACT_SHA_MISMATCH", `${kind} ${item.path}: sha256 mismatch`);
    }
    const listed = byPath.get(item.path);
    if (listed && (listed.bytes !== buf.length || String(listed.sha256).toLowerCase() !== sha)) {
      fail("ARTIFACT_INDEX_MISMATCH", `${kind} ${item.path}: does not match files[] inventory`);
    }
    verified.push({ path: item.path, bytes: buf.length, sha256: sha });
    return { abs, buf, sha, bytes: buf.length };
  };
  const checkpoints = index.checkpoints.map((cp) => ({
    ...cp,
    ...verifyArtifact(cp, "screenshot"),
  }));
  const recordings = index.recordings.map((rec) => ({
    ...rec,
    ...verifyArtifact(rec, "recording"),
  }));

  if (runId && index.run?.runId && String(index.run.runId) !== String(runId)) {
    fail("RUN_ID_MISMATCH", `index runId ${index.run.runId} != expected run ${runId}`);
  }
  const expected = normSha(expectedCommit);
  const indexSha = normSha(index.run?.sha);
  if (expected && indexSha && !mobileCommitMatches(expected, indexSha)) {
    fail("INDEX_COMMIT_MISMATCH", `index run sha ${indexSha} does not match workspace commit ${expected}`);
  }
  const resolvedCommit = normSha(commit) || expected || indexSha;
  if (!resolvedCommit) fail("COMMIT_REQUIRED", "cannot determine tested commit (pass --expected-commit or include run.sha in index)");
  if (indexSha && resolvedCommit && !mobileCommitMatches(indexSha, resolvedCommit)) {
    fail("COMMIT_MISMATCH", `resolved commit ${resolvedCommit} does not match index run sha ${indexSha}`);
  }
  return {
    index,
    indexPath,
    indexDir,
    checkpoints,
    recordings,
    verifiedFiles: verified,
    commit: resolvedCommit,
    storyByPlatform: resolveFlowStories(index, platform),
  };
}

function resolveFlowStories(index, platform) {
  const stories = new Map();
  for (const cp of index.checkpoints || []) {
    if (!stories.has(cp.flow)) {
      const story = resolveStoryForPlatform(cp.story, platform);
      if (story) stories.set(cp.flow, story);
    }
  }
  return stories;
}

/** Build a managed mapping document (verify-evidence-map/1) from validated platforms. */
export function buildMobileEvidenceMapping({
  platforms = [], // [{ platform, index, indexDir, checkpoints, recordings, verifiedFiles, commit, storyByPlatform }]
  changeId,
  catalog = null,
  bundleId = null,
  taskId = null,
  title = null,
  storyId = null,
  repository = null,
  run = null,
  now = () => new Date(),
} = {}) {
  if (!nonEmpty(changeId) || changeId.includes("/") || changeId.includes("\\")) {
    fail("CHANGE_INVALID", `invalid changeId ${JSON.stringify(changeId)}`);
  }
  if (!Array.isArray(platforms) || platforms.length === 0) fail("PLATFORMS_REQUIRED", "at least one platform evidence set is required");
  const commits = [...new Set(platforms.map((p) => p.commit))];
  if (commits.length !== 1) fail("COMMIT_MISMATCH", "platform evidences were produced from different commits", commits);
  const commit = commits[0];
  const runIds = [...new Set(platforms.map((p) => p.index?.run?.runId).filter(Boolean).map(String))];
  if (runIds.length > 1) fail("RUN_MISMATCH", "platform evidences come from different CI runs", runIds);
  const runMeta = run || {};
  const ciRunId = runMeta.id ? String(runMeta.id) : runIds[0] || null;
  const flowOrder = catalog ? Object.keys(catalog.flows || {}) : null;
  const scenarios = [];
  const rawFiles = [];
  let screenshotCount = 0;
  let recordingCount = 0;
  const recordingMissing = [];
  const storyMapping = {};
  const checks = [];

  for (const item of platforms) {
    const { platform, checkpoints, recordings } = item;
    if (!MOBILE_PLATFORMS.includes(platform)) fail("PLATFORM_INVALID", `unsupported platform ${JSON.stringify(platform)}`);
    const label = PLATFORM_LABEL[platform];
    const flows = [...new Set([...(flowOrder || []), ...checkpoints.map((c) => c.flow), ...recordings.map((r) => r.flow)])]
      .filter((flow) => flow && (checkpoints.some((c) => c.flow === flow) || recordings.some((r) => r.flow === flow) || (catalog && catalog.flows?.[flow])));
    const recReconcile = catalog ? reconcileRecordings(catalog, recordings) : { ok: recordings.length > 0, missing: [] };
    if (catalog) {
      for (const miss of recReconcile.missing) recordingMissing.push(`${platform}/${miss.flow}`);
    }
    const flowStories = item.storyByPlatform || new Map();
    const platformStory = [...new Set([...flowStories.values()])];
    if (platformStory.length === 1) storyMapping[platform] = platformStory[0];
    else if (storyId && platforms.length === 1) storyMapping[platform] = storyId;

    for (const flow of flows) {
      const cps = checkpoints.filter((c) => c.flow === flow);
      const recs = recordings.filter((r) => r.flow === flow);
      if (cps.length === 0 && recs.length === 0) continue;
      const catalogFlow = catalog?.flows?.[flow];
      const capability = catalogFlow?.capability || cps[0]?.capability || flow;
      const flowTitle = catalogFlow?.title || capability;
      const artifacts = [];
      for (const cp of cps) {
        const rawPath = `mobile/${platform}/${cp.path}`;
        rawFiles.push({ platform, rawPath, abs: cp.abs, sha256: cp.sha256, bytes: cp.bytes });
        artifacts.push({
          id: `shot-${cp.id}`,
          match: rawPath,
          kind: "screenshot",
          file: `shots/${platform}/${flow}/${cp.id}${path.extname(cp.path) || ".png"}`,
          caption: `${cp.title || cp.id} — ${cp.description || "checkpoint screenshot"}`,
          visibility: "internal",
        });
        screenshotCount += 1;
      }
      for (const rec of recs) {
        const rawPath = `mobile/${platform}/${rec.path}`;
        rawFiles.push({ platform, rawPath, abs: rec.abs, sha256: rec.sha256, bytes: rec.bytes });
        const recStem = rec.id || path.basename(rec.path, path.extname(rec.path));
        artifacts.push({
          id: `video-${recStem}-walkthrough`,
          match: rawPath,
          kind: "video",
          file: `clips/${platform}/${flow}/${recStem}${path.extname(rec.path) || ".mp4"}`,
          caption: `${flow} walkthrough 录屏（${label.name}）`,
          visibility: "internal",
        });
        recordingCount += 1;
      }
      if (cps.length === 0) {
        recordingMissing.push(`${platform}/${flow}`);
        continue;
      }
      const recNames = recs.map((r) => r.id || path.basename(r.path, path.extname(r.path)));
      const expectedRecName = expectedRecordingPath(flow);
      const hasExpectedRecording = !catalog || recReconcile.ok || recNames.includes(expectedRecName);
      const steps = [`执行 app/.maestro/${flow}.yaml（${label.name}）`, ...cps.map((cp) => `截图 ${cp.id}: ${cp.title || cp.description || cp.id}`)];
      if (recs.length) steps.push(`walkthrough 录屏: ${recNames.join(", ")}`);
      const note = FLOW_NOTES[flow] || "App 模拟器真实运行；外部依赖使用本地 mock/测试服务（非生产环境）。";
      const flowStory = flowStories.get(flow) || (platforms.length === 1 ? storyId : null);
      const acceptance = resolveAcceptanceForStory(catalog?.acceptanceByStory, flowStory);
      scenarios.push({
        id: `${platform}-${flow}`,
        title: `${label.name} · ${flowTitle}（${flow}）`,
        ...(acceptance.length > 0 ? { acceptance } : {}),
        result: hasExpectedRecording ? "pass" : "blocked",
        evidenceMode: "mixed",
        note,
        steps,
        expected: `${catalogFlow?.title || flow} 流程在${label.name}上完整跑通并留下 checkpoints 截图与 walkthrough 录屏`,
        actual: `${cps.length} 张 checkpoint 截图${recs.length ? ` + ${recs.length} 段 walkthrough 录屏` : "，缺 walkthrough 录屏"}${hasExpectedRecording ? "" : "（录屏不完整）"}`,
        artifacts,
      });
    }
    checks.push({
      name: `${platform} checkpoint catalog`,
      status: item.index?.checkpointCatalog?.ok === true ? "pass" : "fail",
      detail: `${checkpoints.length} checkpoint screenshots reconciled (${flowStories.size ? [...flowStories.values()].join(", ") : "no story mapping"})`,
    });
    checks.push({
      name: `${platform} walkthrough recordings`,
      status: recReconcile.ok ? "pass" : "fail",
      detail: recReconcile.ok
        ? `${recordings.length} recording(s) for ${flows.length} flow(s)`
        : `missing recording for: ${recReconcile.missing.map((m) => m.flow).join(", ") || "unknown"}`,
    });
  }

  if (scenarios.length === 0) fail("NO_SCENARIOS", "no checkpoint/recording scenarios were built from mobile evidence");
  const allRecordingsComplete = recordingMissing.length === 0;
  const verdict = allRecordingsComplete ? "pass" : "blocked";
  const platformNames = platforms.map((p) => PLATFORM_LABEL[p.platform].name).join(" + ");
  const resolvedStory = storyId || (platforms.length === 1 ? storyMapping[platforms[0].platform] || null : null);
  const platformKey = platforms.map((p) => p.platform).sort().join("-");
  const resolvedBundleId = bundleId || `mobile-${platformKey}-${ciRunId || commit.slice(0, 8)}-${changeId}`;
  const titleResolved = title || `移动端 E2E 视觉证据（${platformNames}）· ${changeId}`;
  const repoName = repository || runMeta.repository || platforms[0].index?.run?.repository || "FindDataTechnology/platform";
  const runUrl = runMeta.url || platforms[0].index?.run?.runUrl || (ciRunId ? `https://github.com/${repoName}/actions/runs/${ciRunId}` : null);
  const generatedAt = platforms
    .map((p) => p.index?.generatedAt)
    .filter((v) => nonEmpty(v) && !Number.isNaN(Date.parse(v)))
    .sort()
    .at(-1) || now().toISOString();
  const reproCommands = [];
  for (const p of platforms) {
    const name = MOBILE_ARTIFACT_NAMES[p.platform];
    if (ciRunId) reproCommands.push(`gh run download ${ciRunId} -R ${repoName} -n ${name} -D /tmp/mobile-${p.platform}-evidence`);
  }
  reproCommands.push(
    `node scripts/tide-import-mobile-evidence.mjs --repo ${repoName}${ciRunId ? ` --run-id ${ciRunId}` : ""} --change ${changeId} --platform ${platforms.length > 1 ? "both" : platforms[0].platform} --workspace <worktree>`,
  );
  const mapping = {
    schema: VERIFY_EVIDENCE_MAPPING_SCHEMA,
    mappingId: `${changeId}-mobile-evidence`,
    changeId,
    title: titleResolved,
    summary: allRecordingsComplete
      ? `${platformNames} 的 app-e2e 证据：${scenarios.length} 个 flow 场景、${screenshotCount} 张 checkpoint 截图、${recordingCount} 段 walkthrough 录屏；索引与字节哈希已核验，由 GitHub Actions app-e2e 产物确定性映射。`
      : `${platformNames} 的 app-e2e 证据 ${scenarios.length} 个 flow 场景、${screenshotCount} 张截图，但缺失录屏：${recordingMissing.join(", ")}（verdict=blocked）。`,
    verifier: "tide-import-mobile-evidence",
    verdict,
    bundleId: resolvedBundleId,
    ...(taskId ? { taskId } : {}),
    ...(resolvedStory ? { storyId: resolvedStory } : {}),
    environment: {
      name: platforms.map((p) => PLATFORM_LABEL[p.platform].env).join(" + "),
      platform: platformKey,
    },
    executedAt: generatedAt,
    checks: [
      {
        name: "app-e2e run",
        status: runMeta.conclusion ? (runMeta.conclusion === "success" ? "pass" : "fail") : "pass",
        detail: ciRunId ? `GitHub Actions run ${ciRunId}${runUrl ? ` (${runUrl})` : ""}` : "local evidence directory (no CI run id)",
      },
      ...checks,
    ],
    scenarios,
    storyMapping,
    customerView: { visible: false },
    repro: {
      commands: reproCommands,
      notes: "Screenshots/recordings are copied into raw evidence and mapped to the bundle; evidenceMode=mixed note explains real vs mocked layers per flow.",
    },
  };
  return { mapping, rawFiles, storyMapping, recordingMissing, commit, ciRunId, repository: repoName, runUrl };
}

function copyRawFile(src, dest) {
  const destAbs = path.resolve(dest);
  mkdirSync(path.dirname(destAbs), { recursive: true });
  copyFileSync(src, destAbs);
  return destAbs;
}

function writeRawEvidenceStage({ stageDir, rawFiles, changeId, commit, ciRunId, repository, runUrl, runMeta, artifactMeta, importedAt }) {
  const filesRoot = path.join(stageDir, "files");
  mkdirSync(filesRoot, { recursive: true });
  const inventory = [];
  for (const item of [...rawFiles].sort((a, b) => a.rawPath.localeCompare(b.rawPath))) {
    const rel = item.rawPath;
    if (!isSafeRel(rel)) fail("RAW_PATH_UNSAFE", `unsafe raw path ${JSON.stringify(rel)}`);
    const destAbs = path.resolve(filesRoot, rel);
    if (!destAbs.startsWith(filesRoot + path.sep)) fail("RAW_PATH_UNSAFE", `raw path escapes root: ${rel}`);
    copyRawFile(item.abs, destAbs);
    const buf = readFileSync(destAbs);
    const sha = sha256Hex(buf);
    if (sha !== item.sha256) fail("RAW_COPY_MISMATCH", `copied raw file hash changed: ${rel}`);
    inventory.push({ path: rel, sha256: sha, bytes: buf.length, kind: item.kind });
  }
  const receipt = {
    schema: GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA,
    schemaVersion: 1,
    kind: "raw",
    importedAt,
    changeId,
    commit,
    rawRoot: "files",
    source: {
      provider: "github-actions",
      repository,
      runId: ciRunId || "0",
      runUrl: runUrl || null,
      workflowName: runMeta.workflowName || "app-e2e",
      workflowPath: runMeta.workflowPath || ".github/workflows/app-e2e.yml",
      event: runMeta.event || null,
      headSha: runMeta.headSha || commit,
      headBranch: runMeta.headBranch || null,
      testedCommits: [commit, ...(runMeta.headSha && !mobileCommitMatches(commit, runMeta.headSha) ? [runMeta.headSha] : [])],
      runStartedAt: runMeta.runStartedAt || null,
      runUpdatedAt: runMeta.updatedAt || null,
      artifact: artifactMeta || { name: `mobile-e2e-evidence(${rawFiles.map((f) => f.platform).filter((v, i, a) => a.indexOf(v) === i).sort().join("+")})` },
      artifacts: artifactMeta?.artifacts || undefined,
    },
    files: inventory,
  };
  writeFileSync(path.join(stageDir, "import-receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}

/**
 * Import mobile evidence from already-extracted evidence directories: validate
 * index + bytes, stage raw evidence, write the canonical managed mapping, and
 * run the Tide mapper so the bundle carries full mapped provenance.
 */
export function importMobileEvidenceFromDirectories({
  directories = [], // [{ platform, dir }]
  changeId,
  workspace = process.cwd(),
  expectedCommit = null,
  catalog = null,
  bundleId = null,
  title = null,
  taskId = null,
  storyId = null,
  repository = null,
  run = null,
  runId = null,
  replace = false,
  evidenceRoot = null,
  now = () => new Date(),
} = {}) {
  const workspaceAbs = path.resolve(workspace);
  if (!existsSync(workspaceAbs) || !statSync(workspaceAbs).isDirectory()) {
    fail("WORKSPACE_MISSING", `workspace does not exist or is not a directory: ${workspaceAbs}`);
  }
  if (!nonEmpty(changeId) || changeId.includes("/") || changeId.includes("\\")) {
    fail("CHANGE_INVALID", `invalid changeId ${JSON.stringify(changeId)}`);
  }
  const ordered = [...directories].sort((a, b) => MOBILE_PLATFORMS.indexOf(a.platform) - MOBILE_PLATFORMS.indexOf(b.platform));
  if (ordered.length === 0) fail("DIRECTORIES_REQUIRED", "at least one --dir/--platform evidence directory is required");
  const validated = ordered.map(({ platform, dir }) =>
    validateMobileEvidenceDirectory({ dir, platform, runId: runId ?? run?.id ?? null, expectedCommit, commit: expectedCommit }),
  );
  const effectiveRunId = String(run?.id ?? runId ?? validated[0].index?.run?.runId ?? "0");
  if (!/^\d+$/.test(effectiveRunId)) {
    fail("RUN_ID_INVALID", `mobile evidence import requires a numeric CI run id (got ${JSON.stringify(effectiveRunId)})`);
  }
  const repoName = repository || run?.repository || validated[0].index?.run?.repository || "FindDataTechnology/platform";
  const { mapping, rawFiles, storyMapping, recordingMissing, commit, runUrl } = buildMobileEvidenceMapping({
    platforms: ordered.map((item, i) => ({ platform: item.platform, ...validated[i] })),
    changeId,
    catalog,
    bundleId,
    taskId,
    title,
    storyId,
    repository: repoName,
    run: run || { id: effectiveRunId },
    now,
  });
  const effectiveMapping = mapping;
  const mapPath = canonicalEvidenceMappingPath(workspaceAbs, changeId);
  if (existsSync(mapPath) && !replace) {
    fail("MAP_EXISTS", `canonical evidence mapping already exists: ${mapPath} (pass --replace to overwrite)`);
  }
  const gateDir = path.join(workspaceAbs, "openspec", "changes", changeId, "notes", "verify-evidence");
  if (existsSync(gateDir) && !replace) {
    fail("BUNDLE_EXISTS", `evidence destination already exists: ${gateDir} (pass --replace to overwrite)`);
  }
  const platformsKey = ordered.map((d) => d.platform).sort().join("-");
  const rawParent = path.join(workspaceAbs, ".tide", "evidence-raw", changeId);
  const rawDir = path.join(rawParent, `github-${effectiveRunId}-mobile-${platformsKey}`);
  if (existsSync(rawDir) && !replace) {
    fail("RAW_EXISTS", `raw evidence directory already exists: ${rawDir} (pass --replace to overwrite)`);
  }
  mkdirSync(rawParent, { recursive: true });
  const stageDir = mkdtempSync(path.join(rawParent, ".mobile-stage-"));
  try {
    const importedAt = now().toISOString();
    writeRawEvidenceStage({
      stageDir,
      rawFiles,
      changeId,
      commit,
      ciRunId: effectiveRunId,
      repository: repoName,
      runUrl: run?.url || runUrl || `https://github.com/${repoName}/actions/runs/${effectiveRunId}`,
      runMeta: run || {},
      artifactMeta: run?.artifactMeta || null,
      importedAt,
    });
    if (existsSync(rawDir)) rmSync(rawDir, { recursive: true, force: true });
    renameSync(stageDir, rawDir);
  } catch (err) {
    if (existsSync(stageDir)) rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
  // Write canonical managed mapping.
  mkdirSync(path.dirname(mapPath), { recursive: true });
  writeFileSync(mapPath, `${JSON.stringify(effectiveMapping, null, 2)}\n`);
  const mapped = mapRawEvidenceToBundle({
    raw: rawDir,
    mapPath,
    workspace: workspaceAbs,
    evidenceRoot: evidenceRoot || null,
    changeId,
    bundleId: mapping.bundleId,
    taskId: taskId || null,
    expectedCommit: commit,
    replace,
    now,
  });
  return {
    ok: true,
    bundleId: mapped.bundleId ?? mapping.bundleId,
    changeId,
    title: mapped.title ?? mapping.title,
    commit,
    ciRunId: mapped.ciRunId ?? effectiveRunId,
    verdict: mapped.verdict ?? mapping.verdict,
    platforms: ordered.map((d) => d.platform),
    storyMapping,
    recordingMissing,
    mappingPath: mapPath,
    rawDir,
    gatePath: mapped.gatePath ?? gateDir,
    evidencePath: mapped.evidencePath ?? null,
    scenarios: mapping.scenarios.length,
    artifacts: mapped.artifacts?.total ?? 0,
    artifactCounts: mapped.artifacts ?? null,
    mapped,
  };
}

/** Download both/one mobile evidence artifacts from a successful GitHub app-e2e run and import them. */
export async function importGithubMobileEvidence({
  repo,
  runId,
  changeId,
  workspace = process.cwd(),
  platforms = ["android", "ios"],
  expectedCommit = null,
  catalog = null,
  bundleId = null,
  title = null,
  taskId = null,
  token,
  replace = false,
  evidenceRoot = null,
  fetchImpl = globalThis.fetch,
  apiBase = process.env.GITHUB_API_URL,
  now = () => new Date(),
} = {}) {
  if (!nonEmpty(token)) fail("GITHUB_TOKEN_REQUIRED", "GitHub token required (set GITHUB_TOKEN or GH_TOKEN with actions:read)");
  const rp = parseGithubRepo(repo);
  const id = String(runId ?? "").trim();
  if (!/^\d+$/.test(id)) fail("RUN_ID_INVALID", `invalid GitHub run id ${JSON.stringify(runId)}`);
  const wanted = [...new Set(platforms)].sort((a, b) => MOBILE_PLATFORMS.indexOf(a) - MOBILE_PLATFORMS.indexOf(b));
  for (const p of wanted) {
    if (!MOBILE_PLATFORMS.includes(p)) fail("PLATFORM_INVALID", `unsupported platform ${JSON.stringify(p)}`);
  }
  const run = await fetchGithubRun({ repo: rp.fullName, runId: id, token, fetchImpl, apiBase });
  if (run.status !== "completed" || run.conclusion !== "success") {
    fail(
      "RUN_NOT_SUCCESS",
      `GitHub run ${id} is not a completed successful run (status=${run.status ?? "null"}, conclusion=${run.conclusion ?? "null"})`,
    );
  }
  const wf = String(run.workflowName ?? run.workflowPath ?? "");
  if (!(wf === "app-e2e" || wf.endsWith("/app-e2e.yml") || wf === "app-e2e.yml")) {
    fail("WORKFLOW_NOT_ALLOWED", `run workflow ${JSON.stringify(run.workflowName ?? run.workflowPath)} is not app-e2e`);
  }
  const expected = normSha(expectedCommit) || run.headSha;
  if (!expected) fail("EXPECTED_COMMIT_REQUIRED", "cannot determine expected commit");
  if (run.headSha && !mobileCommitMatches(expected, run.headSha)) {
    fail("COMMIT_MISMATCH", `GitHub run ${id} head ${run.headSha} does not match expected commit ${expected}`, [
      "pass --expected-commit <sha> matching the worktree commit being verified",
    ]);
  }
  const artifacts = await listRunArtifacts({ repo: rp.fullName, runId: id, token, fetchImpl, apiBase });
  const selected = [];
  for (const platform of wanted) {
    const name = MOBILE_ARTIFACT_NAMES[platform];
    const matches = artifacts.filter((a) => a.name === name);
    if (matches.length === 0) fail("ARTIFACT_NOT_FOUND", `artifact ${name} not found on run ${id}`, artifacts.map((a) => a.name));
    if (matches.length > 1) fail("ARTIFACT_AMBIGUOUS", `multiple artifacts named ${name} on run ${id}`);
    const artifact = matches[0];
    if (artifact.expired) fail("ARTIFACT_EXPIRED", `artifact ${name} (id=${artifact.id}) has expired on GitHub`);
    selected.push({ platform, artifact });
  }
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "tide-mobile-github-"));
  try {
    const directories = [];
    const artifactReceipts = [];
    for (const { platform, artifact } of selected) {
      const zip = await downloadGithubArtifactZip({ repo: rp.fullName, artifact, token, fetchImpl, apiBase });
      const extractDir = path.join(tempRoot, platform);
      await safeExtractArtifactZip(zip, extractDir);
      directories.push({ platform, dir: extractDir });
      artifactReceipts.push({
        platform,
        id: artifact.id,
        name: artifact.name,
        sizeBytes: artifact.sizeBytes,
        expiresAt: artifact.expiresAt,
        archiveSha256: sha256Hex(zip),
      });
    }
    const imported = importMobileEvidenceFromDirectories({
      directories,
      changeId,
      workspace,
      expectedCommit: expected,
      catalog,
      bundleId,
      title,
      taskId,
      repository: rp.fullName,
      run: { ...run, repository: rp.fullName, artifactMeta: { name: artifactReceipts.map((a) => a.name).join("+"), artifacts: artifactReceipts } },
      runId: id,
      replace,
      evidenceRoot,
      now,
    });
    return { ...imported, artifactsSource: artifactReceipts, run };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
