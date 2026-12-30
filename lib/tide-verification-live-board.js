// ── Tide verification live board: publish + verify iteration evidence ────────
//
// Bridges the repository's verification/iterations/<id> directory and the
// running Facet evidence APIs. Publishing is staged into a sibling temp dir and
// swapped into place so a partial copy never becomes visible; verification
// exercises the real HTTP read path used by the customer board.

import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { verifyIterationDir } from "./tide-verification.js";
import {
  buildCustomerView,
  validateCustomerView,
  validateVerifyEvidenceBundle,
  verifyBundleIntegrity,
  verifyEvidenceProvenance,
} from "./verify-evidence-bundle.js";

const MOBILE_MEDIA_KINDS = new Set(["screenshot", "video"]);

export class LiveBoardError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "LiveBoardError";
    this.code = code;
    this.details = details;
  }
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function isSafeIterationId(id) {
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{1,120}$/.test(id);
}

function resolveIterationDir({ iteration, iterationDir, workspace }) {
  const ws = path.resolve(workspace || process.cwd());
  if (iterationDir) return path.resolve(ws, iterationDir);
  if (!iteration) throw new LiveBoardError("ITERATION_REQUIRED", "需要指定 --iteration 或 --iteration-dir");
  const direct = path.resolve(ws, iteration);
  if (existsSync(direct) && statSync(direct).isDirectory()) return direct;
  const inWorkspace = path.resolve(ws, "verification", "iterations", iteration);
  if (existsSync(inWorkspace) && statSync(inWorkspace).isDirectory()) return inWorkspace;
  throw new LiveBoardError("ITERATION_NOT_FOUND", `找不到迭代目录：${iteration}`, { workspace: ws, iteration });
}

function listFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(dir, ent.name);
      const nextRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(abs, nextRel);
      else if (ent.isFile()) {
        const buf = readFileSync(abs);
        out.push({ rel: nextRel, abs, bytes: buf.length, sha256: sha256Hex(buf) });
      }
    }
  };
  walk(root, "");
  return out;
}

function inventoryDigest(files) {
  return sha256Hex(files.map((f) => `${f.rel}:${f.bytes}:${f.sha256}`).join("\n"));
}

function inventoryMap(files) {
  return new Map(files.map((f) => [f.rel, f]));
}

function sameInventory(a, b) {
  if (a.length !== b.length) return { same: false, reason: `文件数不同：${a.length} vs ${b.length}` };
  const bm = inventoryMap(b);
  for (const f of a) {
    const other = bm.get(f.rel);
    if (!other) return { same: false, reason: `缺少文件：${f.rel}` };
    if (other.sha256 !== f.sha256 || other.bytes !== f.bytes) {
      return { same: false, reason: `文件内容不同：${f.rel}` };
    }
  }
  return { same: true };
}

function loadIteration(iterationDir, { requireCompleteCustomerView = true } = {}) {
  const dir = path.resolve(iterationDir);
  const recPath = path.join(dir, "iteration.json");
  if (!existsSync(recPath)) {
    throw new LiveBoardError("ITERATION_INVALID", `iteration.json 不存在：${recPath}`);
  }
  let iteration;
  try {
    iteration = JSON.parse(readFileSync(recPath, "utf8"));
  } catch (err) {
    throw new LiveBoardError("ITERATION_INVALID", `iteration.json 无法解析：${err?.message ?? err}`);
  }
  const verification = verifyIterationDir({ iterationDir: dir });
  if (!verification.ok) {
    throw new LiveBoardError("ITERATION_VERIFY_FAILED", "迭代目录未通过 verify", { errors: verification.errors });
  }
  if (iteration.verdict !== "pass") {
    throw new LiveBoardError("ITERATION_NOT_PASS", `迭代 verdict=${iteration.verdict}，不能作为通过证据发布`);
  }
  const bundleRel = iteration.bundle?.path ?? "bundle.json";
  const bundleAbs = path.resolve(dir, bundleRel);
  if (!existsSync(bundleAbs)) throw new LiveBoardError("BUNDLE_MISSING", `bundle 不存在：${bundleRel}`);
  let bundle;
  try {
    bundle = JSON.parse(readFileSync(bundleAbs, "utf8"));
  } catch (err) {
    throw new LiveBoardError("BUNDLE_INVALID", `bundle.json 无法解析：${err?.message ?? err}`);
  }
  const structural = validateVerifyEvidenceBundle(bundle);
  if (!structural.ok) {
    throw new LiveBoardError("BUNDLE_INVALID", "bundle 结构校验失败", { errors: structural.errors });
  }
  const integrity = verifyBundleIntegrity({ bundle, rootDir: dir });
  if (!integrity.ok) {
    throw new LiveBoardError("BUNDLE_INTEGRITY_FAILED", "bundle 附件哈希校验失败", { errors: integrity.errors });
  }
  const provenance = verifyEvidenceProvenance({ bundle, bundleAbs });
  if (!provenance.ok) {
    throw new LiveBoardError("BUNDLE_PROVENANCE_FAILED", "bundle 来源收据校验失败", { errors: provenance.errors });
  }
  if (bundle.customerView?.visible !== true) {
    throw new LiveBoardError("CUSTOMER_VIEW_NOT_VISIBLE", "bundle 客户视图不可见（customerView.visible !== true）");
  }
  const customerView = buildCustomerView(bundle, { artifactUrl: (p) => p });
  const safe = validateCustomerView(customerView);
  if (!safe.ok) {
    throw new LiveBoardError("CUSTOMER_VIEW_UNSAFE", "客户视图未通过安全校验", { errors: safe.errors });
  }
  const expectedIds = (Array.isArray(iteration.bindings) ? iteration.bindings : [])
    .filter((b) => b.status === "pass" && b.customerVisible !== false)
    .map((b) => b.id);
  if (requireCompleteCustomerView) {
    const present = new Set(bundle.customerView.scenarioIds ?? []);
    const missing = expectedIds.filter((id) => !present.has(id));
    if (missing.length > 0) {
      throw new LiveBoardError(
        "CUSTOMER_VIEW_INCOMPLETE",
        `客户视图缺少全部绑定场景：${missing.join(", ")}`,
        { expectedIds, presentIds: [...present], missing },
      );
    }
    const extras = [...present].filter((id) => !expectedIds.includes(id));
    if (extras.length > 0) {
      throw new LiveBoardError(
        "CUSTOMER_VIEW_INCOMPLETE",
        `客户视图包含非预期场景：${extras.join(", ")}`,
        { expectedIds, presentIds: [...present], extras },
      );
    }
    const viewIds = customerView.scenarios.map((s) => s.id);
    if (new Set(viewIds).size !== expectedIds.length || expectedIds.some((id) => !viewIds.includes(id))) {
      throw new LiveBoardError("CUSTOMER_VIEW_INCOMPLETE", "客户视图投影场景数与全部绑定场景不一致", {
        expectedIds,
        viewIds,
      });
    }
    for (const s of customerView.scenarios) {
      if (s.result !== "pass") {
        throw new LiveBoardError("CUSTOMER_VIEW_INVALID", `客户视图场景 ${s.id} 不是 pass`);
      }
      for (const a of s.artifacts) {
        if (!MOBILE_MEDIA_KINDS.has(a.kind)) {
          throw new LiveBoardError("CUSTOMER_ARTIFACT_INVALID", `客户视图场景 ${s.id} 含非截图/录屏附件：${a.kind}`);
        }
      }
    }
  }
  const customerArtifacts = customerView.scenarios.reduce((n, s) => n + s.artifacts.length, 0);
  return {
    dir,
    iteration,
    bundle,
    bundleAbs,
    customerView,
    expectedIds,
    customerArtifacts,
    iterationId: String(iteration.iterationId),
  };
}

function fetchWithTimeout(fetchImpl, url, { timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return Promise.resolve()
    .then(() => fetchImpl(url, { signal: controller.signal }))
    .finally(() => clearTimeout(timer));
}

async function readJsonResponse(fetchImpl, url, { timeoutMs, label }) {
  let res;
  try {
    res = await fetchWithTimeout(fetchImpl, url, { timeoutMs });
  } catch (err) {
    throw new LiveBoardError(
      "HTTP_UNREACHABLE",
      `${label} 请求失败：${err?.message ?? err}`,
      { url },
    );
  }
  let body = null;
  let text = "";
  try {
    text = await res.text();
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { res, body, text };
}

function buildBaseUrl(baseUrl) {
  const raw = String(baseUrl || "").trim();
  if (!raw) throw new LiveBoardError("BASE_URL_REQUIRED", "需要指定 --base-url 或 FACET_BASE_URL");
  try {
    return new URL(raw).toString().replace(/\/$/, "");
  } catch {
    throw new LiveBoardError("BASE_URL_INVALID", `无效的 base URL：${raw}`);
  }
}

function buildEvidenceRoot(evidenceRoot) {
  const raw = String(evidenceRoot || "").trim();
  if (!raw) throw new LiveBoardError("EVIDENCE_ROOT_REQUIRED", "需要指定 --evidence-root 或 FACET_EVIDENCE_DIR");
  return path.resolve(raw);
}

/**
 * Copy an iteration directory into the evidence root atomically and
 * idempotently. The source directory is only read; its file hashes are
 * verified before and after the copy.
 */
export async function publishIterationToEvidenceRoot({
  iteration = null,
  iterationDir = null,
  workspace = process.cwd(),
  evidenceRoot = null,
  baseUrl = null,
  verify = true,
  timeoutMs = 15000,
  fetchImpl = typeof fetch === "function" ? fetch : null,
} = {}) {
  const srcAbs = resolveIterationDir({ iteration, iterationDir, workspace });
  const loaded = loadIteration(srcAbs);
  const iterationId = loaded.iterationId;
  if (!isSafeIterationId(iterationId)) {
    throw new LiveBoardError("ITERATION_ID_UNSAFE", `iterationId 含有不安全字符：${iterationId}`);
  }
  const rootAbs = buildEvidenceRoot(evidenceRoot || process.env.FACET_EVIDENCE_DIR || path.join(os.homedir(), ".facet", "evidence"));
  mkdirSync(rootAbs, { recursive: true });
  const destName = `tide-verification-${iterationId}`;
  const destAbs = path.join(rootAbs, destName);
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tmpAbs = path.join(rootAbs, `.${destName}.tmp-${stamp}`);
  const backupAbs = path.join(rootAbs, `.${destName}.bak-${stamp}`);

  const before = listFiles(srcAbs);
  const beforeDigest = inventoryDigest(before);
  let priorDigest = null;
  let replaced = false;
  try {
    cpSync(srcAbs, tmpAbs, { recursive: true, dereference: false });
    const staged = listFiles(tmpAbs);
    const stagedCheck = sameInventory(before, staged);
    if (!stagedCheck.same) {
      throw new LiveBoardError("PUBLISH_COPY_MISMATCH", `暂存副本与源迭代不一致：${stagedCheck.reason}`);
    }
    if (existsSync(destAbs)) {
      priorDigest = inventoryDigest(listFiles(destAbs));
      renameSync(destAbs, backupAbs);
    }
    try {
      renameSync(tmpAbs, destAbs);
    } catch (err) {
      if (existsSync(backupAbs) && !existsSync(destAbs)) {
        try { renameSync(backupAbs, destAbs); } catch { /* best-effort rollback */ }
      }
      throw new LiveBoardError("PUBLISH_SWAP_FAILED", `发布替换失败：${err?.message ?? err}`);
    }
    if (existsSync(backupAbs)) rmSync(backupAbs, { recursive: true, force: true });
    replaced = priorDigest !== null;
  } catch (err) {
    if (existsSync(tmpAbs)) rmSync(tmpAbs, { recursive: true, force: true });
    if (existsSync(backupAbs) && !existsSync(destAbs)) {
      try { renameSync(backupAbs, destAbs); } catch { /* best-effort rollback */ }
    }
    throw err;
  }

  const afterSource = listFiles(srcAbs);
  if (inventoryDigest(afterSource) !== beforeDigest) {
    throw new LiveBoardError("PUBLISH_SOURCE_MUTATED", "发布过程中源迭代目录内容发生变化");
  }
  const published = listFiles(destAbs);
  const publishedCheck = sameInventory(before, published);
  if (!publishedCheck.same) {
    throw new LiveBoardError("PUBLISH_COPY_MISMATCH", `发布副本与源迭代不一致：${publishedCheck.reason}`);
  }
  const publishedDigest = inventoryDigest(published);
  const idempotent = priorDigest !== null && priorDigest === publishedDigest;
  const result = {
    ok: true,
    action: "publish",
    iterationId,
    bundleId: loaded.bundle.bundleId,
    sourceDir: srcAbs,
    evidenceRoot: rootAbs,
    destDir: destAbs,
    relativePath: `${destName}/bundle.json`,
    files: published.length,
    bytes: published.reduce((n, f) => n + f.bytes, 0),
    digest: publishedDigest,
    sourceUnchanged: true,
    replaced,
    idempotent,
    publishedAt: new Date().toISOString(),
    expected: {
      scenarioCount: loaded.expectedIds.length,
      artifactCount: loaded.customerArtifacts,
    },
  };
  if (verify) {
    if (!baseUrl) throw new LiveBoardError("BASE_URL_REQUIRED", "publish 校验需要 --base-url");
    result.verification = await verifyLiveBoard({
      iterationId,
      workspace,
      evidenceRoot: rootAbs,
      baseUrl,
      timeoutMs,
      fetchImpl,
    });
  }
  return result;
}

/**
 * Verify a published iteration through the running board API.
 */
export async function verifyLiveBoard({
  iteration = null,
  iterationId = null,
  iterationDir = null,
  workspace = process.cwd(),
  evidenceRoot = null,
  baseUrl = null,
  timeoutMs = 15000,
  fetchImpl = typeof fetch === "function" ? fetch : null,
} = {}) {
  if (!fetchImpl) throw new LiveBoardError("FETCH_UNAVAILABLE", "当前 Node 环境没有 fetch");
  const base = buildBaseUrl(baseUrl || process.env.FACET_BASE_URL || "http://127.0.0.1:3155");
  const rootAbs = buildEvidenceRoot(evidenceRoot || process.env.FACET_EVIDENCE_DIR || path.join(os.homedir(), ".facet", "evidence"));
  const srcAbs = resolveIterationDir({ iteration: iteration || iterationId, iterationDir, workspace });
  const loaded = loadIteration(srcAbs);
  const resolvedIterationId = loaded.iterationId;
  const destName = `tide-verification-${resolvedIterationId}`;
  const destAbs = path.join(rootAbs, destName);
  if (!existsSync(destAbs) || !statSync(destAbs).isDirectory()) {
    throw new LiveBoardError("PUBLISHED_DIR_MISSING", `证据根中不存在已发布目录：${destAbs}`, { evidenceRoot: rootAbs });
  }
  const srcFiles = listFiles(srcAbs);
  const destFiles = listFiles(destAbs);
  const copyCheck = sameInventory(srcFiles, destFiles);
  if (!copyCheck.same) {
    throw new LiveBoardError("PUBLISHED_COPY_MISMATCH", `已发布副本与源迭代不一致：${copyCheck.reason}`);
  }

  const listUrl = `${base}/api/tide/evidence-bundles`;
  const listResp = await readJsonResponse(fetchImpl, listUrl, { timeoutMs, label: "evidence-bundles" });
  if (listResp.res.status !== 200) {
    throw new LiveBoardError("LIST_HTTP_FAILED", `evidence-bundles 返回 HTTP ${listResp.res.status}`, {
      url: listUrl,
      body: listResp.body ?? listResp.text.slice(0, 300),
    });
  }
  const listBody = listResp.body;
  if (!listBody || listBody.ok !== true || !Array.isArray(listBody.bundles)) {
    throw new LiveBoardError("LIST_INVALID", "evidence-bundles 响应结构无效", { url: listUrl });
  }
  if (Number(listBody.skipped ?? 0) !== 0) {
    throw new LiveBoardError("LIST_SKIPPED_NONZERO", `evidence-bundles skipped=${listBody.skipped}`, {
      skipped: listBody.skipped,
      count: listBody.count,
    });
  }
  const relPath = `${destName}/bundle.json`;
  const listed = listBody.bundles.find((b) => b?.bundleId === loaded.bundle.bundleId || b?.path === relPath);
  if (!listed) {
    throw new LiveBoardError("BUNDLE_NOT_LISTED", `看板列表未返回 bundle ${loaded.bundle.bundleId}`, {
      expectedPath: relPath,
      listed: listBody.bundles.map((b) => ({ bundleId: b?.bundleId, path: b?.path })),
    });
  }
  if (listed.verdict !== "pass") {
    throw new LiveBoardError("LIST_VERDICT_NOT_PASS", `列表 bundle verdict=${listed.verdict}`);
  }
  if (listed.customerVisible !== true) {
    throw new LiveBoardError("LIST_CUSTOMER_NOT_VISIBLE", "列表条目缺少 customerVisible=true");
  }
  if (listed.scenarioCount !== loaded.expectedIds.length) {
    throw new LiveBoardError(
      "LIST_SCENARIO_COUNT_MISMATCH",
      `列表 scenarioCount=${listed.scenarioCount}，期望 ${loaded.expectedIds.length}`,
      { actual: listed.scenarioCount, expected: loaded.expectedIds.length },
    );
  }
  if (listed.artifactCount !== loaded.customerArtifacts) {
    throw new LiveBoardError(
      "LIST_ARTIFACT_COUNT_MISMATCH",
      `列表 artifactCount=${listed.artifactCount}，期望 ${loaded.customerArtifacts}`,
      { actual: listed.artifactCount, expected: loaded.customerArtifacts },
    );
  }

  const detailPath = listed.path || relPath;
  const detailUrl = `${base}/api/tide/evidence-bundle?path=${encodeURIComponent(detailPath)}`;
  const detailResp = await readJsonResponse(fetchImpl, detailUrl, { timeoutMs, label: "evidence-bundle" });
  if (detailResp.res.status !== 200) {
    throw new LiveBoardError("DETAIL_HTTP_FAILED", `evidence-bundle 返回 HTTP ${detailResp.res.status}`, {
      url: detailUrl,
      body: detailResp.body ?? detailResp.text.slice(0, 300),
    });
  }
  const detailBody = detailResp.body;
  if (!detailBody || detailBody.ok !== true || !detailBody.customerView || !Array.isArray(detailBody.customerView.scenarios)) {
    throw new LiveBoardError("DETAIL_INVALID", "evidence-bundle 响应结构无效", { url: detailUrl });
  }
  const view = detailBody.customerView;
  const viewIds = view.scenarios.map((s) => s.id);
  const missing = loaded.expectedIds.filter((id) => !viewIds.includes(id));
  const extras = viewIds.filter((id) => !loaded.expectedIds.includes(id));
  if (missing.length > 0 || extras.length > 0 || viewIds.length !== loaded.expectedIds.length) {
    throw new LiveBoardError("DETAIL_SCENARIOS_MISMATCH", "详情客户视图未覆盖全部绑定场景", {
      expected: loaded.expectedIds,
      actual: viewIds,
      missing,
      extras,
    });
  }
  if (detailBody.bundle && (detailBody.bundle.scenarios !== loaded.expectedIds.length || detailBody.bundle.artifacts !== loaded.customerArtifacts)) {
    throw new LiveBoardError("DETAIL_COUNTS_MISMATCH", "详情计数与客户视图不一致", {
      bundle: detailBody.bundle,
      expected: { scenarioCount: loaded.expectedIds.length, artifactCount: loaded.customerArtifacts },
    });
  }
  for (const s of view.scenarios) {
    if (s.result !== "pass") {
      throw new LiveBoardError("DETAIL_SCENARIO_NOT_PASS", `客户视图场景 ${s.id} result=${s.result}`);
    }
    for (const a of Array.isArray(s.artifacts) ? s.artifacts : []) {
      if (!MOBILE_MEDIA_KINDS.has(a.kind)) {
        throw new LiveBoardError("DETAIL_ARTIFACT_KIND_INVALID", `客户视图场景 ${s.id} 含非截图/录屏附件：${a.kind}`);
      }
    }
  }
  const mediaCandidates = [];
  for (const s of view.scenarios) {
    for (const a of Array.isArray(s.artifacts) ? s.artifacts : []) {
      if (MOBILE_MEDIA_KINDS.has(a.kind) && a.url) mediaCandidates.push({ scenarioId: s.id, ...a });
    }
  }
  if (mediaCandidates.length === 0) {
    throw new LiveBoardError("NO_CUSTOMER_MEDIA", "客户视图没有任何可读的截图/录屏附件");
  }
  const media = mediaCandidates[0];
  let mediaUrl;
  try {
    mediaUrl = new URL(media.url, base).toString();
  } catch {
    throw new LiveBoardError("MEDIA_URL_INVALID", `附件 URL 无效：${media.url}`);
  }
  let mediaRes;
  try {
    mediaRes = await fetchWithTimeout(fetchImpl, mediaUrl, { timeoutMs });
  } catch (err) {
    throw new LiveBoardError("MEDIA_UNREACHABLE", `附件请求失败：${err?.message ?? err}`, { url: mediaUrl });
  }
  if (mediaRes.status !== 200) {
    throw new LiveBoardError("MEDIA_HTTP_FAILED", `附件 ${media.id} 返回 HTTP ${mediaRes.status}`, {
      url: mediaUrl,
      status: mediaRes.status,
    });
  }
  const contentType = String(mediaRes.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const expectedPrefix = media.kind === "screenshot" ? "image/" : "video/";
  if (!contentType.startsWith(expectedPrefix)) {
    throw new LiveBoardError("MEDIA_CONTENT_TYPE_INVALID", `附件 ${media.id} content-type=${contentType || "(none)"}，期望 ${expectedPrefix}*`, {
      url: mediaUrl,
      contentType,
      kind: media.kind,
    });
  }
  let mediaBytes = 0;
  try {
    const buf = Buffer.from(await mediaRes.arrayBuffer());
    mediaBytes = buf.length;
  } catch (err) {
    throw new LiveBoardError("MEDIA_READ_FAILED", `附件读取失败：${err?.message ?? err}`, { url: mediaUrl });
  }
  if (mediaBytes <= 0) {
    throw new LiveBoardError("MEDIA_EMPTY", `附件 ${media.id} 内容为空`, { url: mediaUrl });
  }
  if (Number.isFinite(Number(media.bytes)) && Number(media.bytes) !== mediaBytes) {
    throw new LiveBoardError("MEDIA_BYTES_MISMATCH", `附件 ${media.id} 字节数 ${mediaBytes} 与清单 ${media.bytes} 不一致`, {
      url: mediaUrl,
      expected: media.bytes,
      actual: mediaBytes,
    });
  }
  return {
    ok: true,
    action: "verify",
    iterationId: resolvedIterationId,
    bundleId: loaded.bundle.bundleId,
    baseUrl: base,
    evidenceRoot: rootAbs,
    publishedPath: relPath,
    list: {
      httpStatus: listResp.res.status,
      count: listBody.count,
      skipped: listBody.skipped,
      sampledAt: listBody.sampledAt ?? null,
    },
    bundle: {
      path: detailPath,
      verdict: listed.verdict,
      customerVisible: listed.customerVisible,
      scenarioCount: listed.scenarioCount,
      artifactCount: listed.artifactCount,
    },
    detail: {
      httpStatus: detailResp.res.status,
      scenarioCount: view.scenarios.length,
      scenarioIds: viewIds,
    },
    media: {
      scenarioId: media.scenarioId,
      artifactId: media.id,
      kind: media.kind,
      url: mediaUrl,
      httpStatus: mediaRes.status,
      contentType,
      bytes: mediaBytes,
    },
    verifiedAt: new Date().toISOString(),
  };
}