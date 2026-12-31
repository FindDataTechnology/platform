// ── GitHub Actions → Tide Verify Evidence Bundle importer ───────────────────
//
// GitHub Actions is the production line for E2E evidence (screenshots/videos +
// machine outputs). This module is the ONLY bridge from a GitHub run artifact
// into Tide's existing evidence contracts:
//   1. read the run + artifact list from GitHub REST, refuse non-success runs
//      and expired artifacts;
//   2. download the artifact zip, extract it with zip-slip/size guards;
//   3. validate the bundle with lib/verify-evidence-bundle.js (structure,
//      sha256/bytes integrity, customer-view safety) AND pin provenance:
//      bundle.ciRunId === run id, bundle.environment.kind === "ci",
//      bundle.commit is one of the commits the run actually tested;
//   4. install atomically into
//        <workspace>/openspec/changes/<change>/notes/verify-evidence  (gate read)
//        <evidenceRoot>/<bundleId>                                    (FACET dashboard read)
//      with an internal import-receipt.json and default-on conflict refusal.
//
// Gate rules stay untouched: tide-regate still reads the bundle from the
// worktree and validates hashes/commit. GitHub provenance is checked here,
// before bytes are allowed into the evidence root.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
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
import JSZip from "jszip";
import {
  buildCustomerView,
  isSafeBundlePath,
  sha256Hex,
  validateCustomerView,
  validateVerifyEvidenceBundle,
  verifyBundleIntegrity,
} from "./verify-evidence-bundle.js";

export const GITHUB_EVIDENCE_IMPORT_RECEIPT_SCHEMA = "tide-evidence-import-receipt/1";
export const GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA = "ci-evidence-raw-import/1";
export const DEFAULT_RAW_ARTIFACT_NAME = "ci-evidence-raw";
export const DEFAULT_GITHUB_API_BASE = "https://api.github.com";
export const ZIP_IMPORT_LIMITS = Object.freeze({
  maxEntries: 500,
  maxFileBytes: 256 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
});

export class EvidenceImportError extends Error {
  constructor(code, message, details = []) {
    super(message);
    this.name = "EvidenceImportError";
    this.code = code;
    this.details = (Array.isArray(details) ? details : [String(details)]).filter(Boolean).map(String);
  }
}

function fail(code, message, details = []) {
  throw new EvidenceImportError(code, message, details);
}

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
const asArray = (v) => (Array.isArray(v) ? v : []);
const trimBase = (s) => String(s || DEFAULT_GITHUB_API_BASE).replace(/\/+$/, "");

function normSha(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(s) ? s : null;
}

/** Parse `owner/repo` or a github.com URL into `{ owner, repo, fullName }`. */
export function parseGithubRepo(spec) {
  const raw = String(spec ?? "")
    .trim()
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  const m = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(raw);
  if (!m || m[1] === "." || m[1] === ".." || m[2] === "." || m[2] === "..") {
    fail("INVALID_REPO", `invalid GitHub repository ${JSON.stringify(spec)} (expected owner/repo)`);
  }
  return { owner: m[1], repo: m[2], fullName: `${m[1]}/${m[2]}` };
}

function validateRunId(runId) {
  const id = String(runId ?? "").trim();
  if (!/^\d+$/.test(id)) fail("INVALID_RUN_ID", `invalid GitHub Actions run id ${JSON.stringify(runId)}`);
  return id;
}

function apiBaseOf(apiBase) {
  return trimBase(apiBase || process.env.GITHUB_API_URL || DEFAULT_GITHUB_API_BASE);
}

function headers(token, extra = {}) {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "tide-evidence-import/1",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

async function responseText(res) {
  try {
    const text = await res.text();
    return String(text ?? "").slice(0, 500);
  } catch {
    return "";
  }
}

async function githubFetch(fetchImpl, url, options) {
  try {
    return await fetchImpl(url, options);
  } catch (err) {
    fail("GITHUB_API_UNREACHABLE", `GitHub request failed: ${err?.message ?? err}`);
  }
}

function requireToken(token) {
  if (!nonEmpty(token)) {
    fail("GITHUB_TOKEN_REQUIRED", "GitHub token required (set GITHUB_TOKEN or GH_TOKEN with actions:read)");
  }
}

/** Normalize the GitHub Actions run payload (REST or `gh run view --json` shapes). */
export function normalizeGithubRun(raw, { runId = null } = {}) {
  if (!isObject(raw)) fail("GITHUB_RUN_INVALID", "GitHub run metadata is not an object");
  const id = raw.id ?? raw.databaseId ?? raw.run_id ?? raw.runId ?? runId;
  if (!nonEmpty(String(id ?? ""))) fail("GITHUB_RUN_INVALID", "GitHub run metadata has no id");
  return {
    id: String(id),
    status: raw.status ?? null,
    conclusion: raw.conclusion ?? null,
    headSha: normSha(raw.head_sha ?? raw.headSha),
    headBranch: raw.head_branch ?? raw.headBranch ?? raw.workflowBranch ?? null,
    url: raw.html_url ?? raw.url ?? null,
    workflowName: raw.name ?? raw.workflowName ?? null,
    workflowPath: raw.path ?? raw.workflowPath ?? null,
    event: raw.event ?? null,
    displayTitle: raw.display_title ?? raw.displayTitle ?? null,
    createdAt: raw.created_at ?? raw.createdAt ?? null,
    runStartedAt: raw.run_started_at ?? raw.runStartedAt ?? null,
    updatedAt: raw.updated_at ?? raw.updatedAt ?? null,
    pullRequests: asArray(raw.pull_requests ?? raw.pullRequests).map((pr) => ({
      number: pr?.number ?? null,
      headSha: normSha(pr?.head?.sha ?? pr?.headSha),
      headRef: pr?.head?.ref ?? pr?.headRef ?? null,
      baseRef: pr?.base?.ref ?? pr?.baseRef ?? null,
    })),
  };
}

/** Fetch one workflow run via REST: GET /repos/{owner}/{repo}/actions/runs/{run_id}. */
export async function fetchGithubRun({
  repo,
  runId,
  token,
  fetchImpl = globalThis.fetch,
  apiBase = process.env.GITHUB_API_URL,
} = {}) {
  requireToken(token);
  const rp = parseGithubRepo(repo);
  const id = validateRunId(runId);
  const url = `${apiBaseOf(apiBase)}/repos/${rp.owner}/${rp.repo}/actions/runs/${id}`;
  const res = await githubFetch(fetchImpl, url, { headers: headers(token), redirect: "follow" });
  if (!res.ok) {
    fail("GITHUB_API_ERROR", `GitHub API ${res.status} fetching run ${id}`, [await responseText(res)]);
  }
  return normalizeGithubRun(await res.json(), { runId: id });
}

export function normalizeGithubArtifact(raw) {
  if (!isObject(raw)) fail("GITHUB_ARTIFACT_INVALID", "GitHub artifact metadata is not an object");
  if (!nonEmpty(String(raw.id ?? ""))) fail("GITHUB_ARTIFACT_INVALID", "GitHub artifact has no id");
  return {
    id: String(raw.id),
    name: String(raw.name ?? ""),
    sizeBytes: Number.isFinite(raw.size_in_bytes ?? raw.sizeBytes) ? Number(raw.size_in_bytes ?? raw.sizeBytes) : null,
    expired: raw.expired === true,
    archiveDownloadUrl: raw.archive_download_url ?? raw.archiveDownloadUrl ?? null,
    expiresAt: raw.expires_at ?? raw.expiresAt ?? null,
    createdAt: raw.created_at ?? raw.createdAt ?? null,
    updatedAt: raw.updated_at ?? raw.updatedAt ?? null,
  };
}

/** List all artifacts of one run (paginated, 100/page, bounded). */
export async function listRunArtifacts({
  repo,
  runId,
  token,
  fetchImpl = globalThis.fetch,
  apiBase = process.env.GITHUB_API_URL,
} = {}) {
  requireToken(token);
  const rp = parseGithubRepo(repo);
  const id = validateRunId(runId);
  const base = apiBaseOf(apiBase);
  const all = [];
  for (let page = 1; page <= 20; page += 1) {
    const url = `${base}/repos/${rp.owner}/${rp.repo}/actions/runs/${id}/artifacts?per_page=100&page=${page}`;
    const res = await githubFetch(fetchImpl, url, { headers: headers(token), redirect: "follow" });
    if (!res.ok) {
      fail("GITHUB_API_ERROR", `GitHub API ${res.status} listing artifacts of run ${id}`, [await responseText(res)]);
    }
    const payload = await res.json();
    const batch = Array.isArray(payload) ? payload : asArray(payload?.artifacts);
    all.push(...batch.map(normalizeGithubArtifact));
    const total = Number(payload?.total_count);
    if (batch.length < 100) break;
    if (Number.isFinite(total) && all.length >= total) break;
  }
  return all;
}

/**
 * Pick the artifact to import.
 * Explicit name must match exactly; otherwise when changeId is given prefer
 * `verify-evidence-bundle-<changeId>`, then `verify-evidence-bundle`; if several
 * `verify-evidence-bundle*` exist without an explicit name we refuse ambiguity.
 */
export function selectGithubArtifact(artifacts, { artifactName = null, changeId = null } = {}) {
  const list = asArray(artifacts);
  let chosen = null;
  if (nonEmpty(artifactName)) {
    chosen = list.find((a) => a.name === artifactName) ?? null;
    if (!chosen) fail("ARTIFACT_NOT_FOUND", `artifact ${JSON.stringify(artifactName)} not found on run`);
  } else {
    const names = changeId
      ? [`verify-evidence-bundle-${changeId}`, "verify-evidence-bundle"]
      : ["verify-evidence-bundle"];
    for (const name of names) {
      const matches = list.filter((a) => a.name === name);
      if (matches.length === 1) {
        chosen = matches[0];
        break;
      }
      if (matches.length > 1) {
        fail("ARTIFACT_AMBIGUOUS", `multiple artifacts named ${JSON.stringify(name)}; pass --artifact explicitly`);
      }
    }
    if (!chosen) {
      const fallback = list.filter((a) => a.name.startsWith("verify-evidence-bundle"));
      if (fallback.length === 1) chosen = fallback[0];
      else if (fallback.length > 1) {
        fail(
          "ARTIFACT_AMBIGUOUS",
          `several verify-evidence-bundle artifacts found; pass --artifact explicitly`,
          fallback.map((a) => `${a.name} (id=${a.id})`),
        );
      }
    }
    if (!chosen) {
      fail(
        "ARTIFACT_NOT_FOUND",
        "no verify-evidence-bundle artifact on this run; pass --artifact or upload one from CI",
        list.map((a) => a.name).filter(Boolean),
      );
    }
  }
  if (chosen.expired) fail("ARTIFACT_EXPIRED", `artifact ${chosen.name} (id=${chosen.id}) has expired on GitHub`);
  return chosen;
}

/** Download an artifact zip. Follows the API redirect to the signed blob URL without leaking the token. */
export async function downloadGithubArtifactZip({
  repo,
  artifact,
  token,
  fetchImpl = globalThis.fetch,
  apiBase = process.env.GITHUB_API_URL,
} = {}) {
  requireToken(token);
  const rp = parseGithubRepo(repo);
  if (!artifact || !nonEmpty(String(artifact.id ?? ""))) fail("ARTIFACT_NOT_FOUND", "artifact with id is required");
  const base = apiBaseOf(apiBase);
  let url =
    artifact.archiveDownloadUrl ||
    `${base}/repos/${rp.owner}/${rp.repo}/actions/artifacts/${artifact.id}/zip`;
  let res = await githubFetch(fetchImpl, url, { headers: headers(token), redirect: "manual" });
  for (let hop = 0; hop < 4 && [301, 302, 303, 307, 308].includes(res.status); hop += 1) {
    const location = res.headers?.get?.("location");
    if (!location) break;
    const nextUrl = new URL(location, url).toString();
    const sameOrigin = new URL(nextUrl).origin === new URL(base).origin;
    res = await githubFetch(fetchImpl, nextUrl, {
      headers: sameOrigin ? headers(token) : { "User-Agent": "tide-evidence-import/1" },
      redirect: "manual",
    });
    url = nextUrl;
  }
  if (!res.ok) {
    if (res.status === 410) {
      fail("ARTIFACT_EXPIRED", `artifact ${artifact.name ?? artifact.id} archive has expired (HTTP 410)`);
    }
    fail("GITHUB_API_ERROR", `GitHub API ${res.status} downloading artifact ${artifact.id}`, [await responseText(res)]);
  }
  let buf;
  try {
    buf = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    fail("ARTIFACT_DOWNLOAD_FAILED", `artifact download failed: ${err?.message ?? err}`);
  }
  if (!buf.length) fail("ARTIFACT_EMPTY", `artifact ${artifact.id} downloaded 0 bytes`);
  return buf;
}

function safeZipEntryPath(rawName) {
  let name = String(rawName ?? "");
  if (!name) fail("ZIP_UNSAFE_PATH", "zip entry has an empty path");
  while (name.startsWith("./")) name = name.slice(2);
  if (name.includes("\\") || name.includes("\0") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
    fail("ZIP_UNSAFE_PATH", `unsafe zip entry path ${JSON.stringify(rawName)}`);
  }
  if (!isSafeBundlePath(name)) {
    fail("ZIP_UNSAFE_PATH", `unsafe zip entry path ${JSON.stringify(rawName)}`);
  }
  return name;
}

/**
 * Extract an artifact zip into an empty directory with zip-slip / symlink /
 * size guards. Returns `{ files, bytes }`.
 */
export async function safeExtractArtifactZip(zipBuffer, destDir, { limits = ZIP_IMPORT_LIMITS } = {}) {
  if (!Buffer.isBuffer(zipBuffer) && !(zipBuffer instanceof Uint8Array)) {
    fail("ZIP_INVALID", "artifact payload is not a buffer");
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(zipBuffer, { checkCRC32: false });
  } catch (err) {
    fail("ZIP_INVALID", `artifact is not a valid zip: ${err?.message ?? err}`);
  }
  const entries = Object.values(zip.files ?? {});
  if (entries.length === 0) fail("ZIP_EMPTY", "artifact zip contains no entries");
  if (entries.length > limits.maxEntries) {
    fail("ZIP_TOO_MANY_ENTRIES", `artifact zip has ${entries.length} entries (max ${limits.maxEntries})`);
  }
  const rootAbs = path.resolve(destDir);
  mkdirSync(rootAbs, { recursive: true });
  let files = 0;
  let bytes = 0;
  for (const entry of entries) {
    if (entry.dir) continue;
    if (entry.unixPermissions !== undefined && entry.unixPermissions !== null) {
      const mode = Number(entry.unixPermissions);
      if ((mode & 0o170000) === 0o120000) {
        fail("ZIP_SYMLINK", `artifact zip contains symlink entry ${JSON.stringify(entry.name)}`);
      }
    }
    const rel = safeZipEntryPath(entry.name);
    let data;
    try {
      data = await entry.async("nodebuffer");
    } catch (err) {
      fail("ZIP_INVALID", `failed to read ${rel}: ${err?.message ?? err}`);
    }
    if (!Buffer.isBuffer(data)) fail("ZIP_INVALID", `failed to decode ${rel}`);
    if (data.length > limits.maxFileBytes) {
      fail("ZIP_FILE_TOO_LARGE", `zip entry ${rel} is ${data.length} bytes (max ${limits.maxFileBytes})`);
    }
    bytes += data.length;
    if (bytes > limits.maxTotalBytes) {
      fail("ZIP_TOO_LARGE", `artifact zip exceeds max uncompressed size ${limits.maxTotalBytes} bytes`);
    }
    const outAbs = path.resolve(rootAbs, rel);
    if (outAbs !== rootAbs && !outAbs.startsWith(rootAbs + path.sep)) {
      fail("ZIP_UNSAFE_PATH", `zip entry escapes extract root: ${rel}`);
    }
    mkdirSync(path.dirname(outAbs), { recursive: true });
    writeFileSync(outAbs, data);
    files += 1;
  }
  if (files === 0) fail("ZIP_EMPTY", "artifact zip contains no files");
  return { files, bytes };
}

function walkFiles(dir, { maxDepth = 6, skipDirs = new Set(["node_modules", ".git"]) } = {}) {
  const out = [];
  const rootAbs = path.resolve(dir);
  const walk = (cur, depth) => {
    if (depth > maxDepth) return;
    let names;
    try {
      names = readdirSync(cur);
    } catch {
      return;
    }
    names.sort();
    for (const name of names) {
      const abs = path.join(cur, name);
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (skipDirs.has(name)) continue;
        walk(abs, depth + 1);
      } else if (st.isFile()) {
        out.push({ abs, rel: path.relative(rootAbs, abs).split(path.sep).join("/") });
      }
    }
  };
  walk(rootAbs, 0);
  return out;
}

/** Locate the unique bundle.json inside an extracted artifact (or explicit relative path). */
export function findBundleJson(rootDir, { bundlePath = null, changeId = null } = {}) {
  const rootAbs = path.resolve(rootDir);
  if (nonEmpty(bundlePath)) {
    if (!isSafeBundlePath(bundlePath)) fail("BUNDLE_PATH_UNSAFE", `bundle path is unsafe: ${bundlePath}`);
    const abs = path.resolve(rootAbs, bundlePath);
    if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) {
      fail("BUNDLE_PATH_UNSAFE", `bundle path escapes artifact: ${bundlePath}`);
    }
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      fail("BUNDLE_NOT_FOUND", `bundle manifest not found at ${bundlePath} inside artifact`);
    }
    return abs;
  }
  const found = walkFiles(rootAbs, { maxDepth: 8 })
    .filter((f) => path.posix.basename(f.rel) === "bundle.json")
    .map((f) => f.abs);
  if (found.length === 0) fail("BUNDLE_NOT_FOUND", "artifact contains no bundle.json");
  if (found.length === 1) return found[0];
  const parsed = [];
  for (const abs of found) {
    try {
      const doc = JSON.parse(readFileSync(abs, "utf8"));
      if (changeId && doc?.changeId !== changeId) continue;
      parsed.push({ abs, doc });
    } catch {
      /* ignore unreadable candidate, the unique-match rule still protects us */
    }
  }
  if (parsed.length === 1) return parsed[0].abs;
  fail(
    "BUNDLE_AMBIGUOUS",
    "artifact contains more than one bundle.json; pass --bundle-path to choose one",
    found.map((f) => path.relative(rootAbs, f).split(path.sep).join("/")),
  );
}

function readBundleFile(bundleJsonAbs) {
  let bundle;
  try {
    bundle = JSON.parse(readFileSync(bundleJsonAbs, "utf8"));
  } catch (err) {
    fail("BUNDLE_INVALID", `bundle.json is not valid JSON: ${err?.message ?? err}`);
  }
  const structure = validateVerifyEvidenceBundle(bundle);
  if (!structure.ok) {
    fail("BUNDLE_INVALID", "verify-evidence-bundle validation failed", structure.errors);
  }
  return bundle;
}

function runTestedCommits(run) {
  const commits = new Set();
  if (run.headSha) commits.add(run.headSha);
  for (const pr of run.pullRequests ?? []) {
    if (pr?.headSha) commits.add(pr.headSha);
  }
  return [...commits];
}

function commitMatches(pinned, candidate) {
  const p = String(pinned ?? "").trim().toLowerCase();
  const c = String(candidate ?? "").trim().toLowerCase();
  if (!p || !c) return false;
  return c === p || c.startsWith(p) || p.startsWith(c);
}

function gitHeadOf(workspace) {
  try {
    const out = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim().toLowerCase();
    return /^[0-9a-f]{40}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

function treeDigest(dir) {
  const rootAbs = path.resolve(dir);
  const files = walkFiles(rootAbs, { maxDepth: 16, skipDirs: new Set() })
    .filter((f) => f.rel !== "import-receipt.json")
    .sort((a, b) => a.rel.localeCompare(b.rel));
  const h = createHash("sha256");
  for (const f of files) {
    const buf = readFileSync(f.abs);
    h.update(f.rel);
    h.update("\0");
    h.update(sha256Hex(buf));
    h.update("\n");
  }
  return h.digest("hex");
}

function copyBundleTree(srcDir, dstDir) {
  const rootAbs = path.resolve(srcDir);
  const files = walkFiles(rootAbs, { maxDepth: 16, skipDirs: new Set() });
  mkdirSync(dstDir, { recursive: true });
  for (const f of files) {
    if (f.rel === "import-receipt.json") continue;
    const outAbs = path.resolve(dstDir, f.rel);
    if (outAbs !== path.resolve(dstDir) && !outAbs.startsWith(path.resolve(dstDir) + path.sep)) {
      fail("BUNDLE_PATH_UNSAFE", `refusing to copy unsafe path ${f.rel}`);
    }
    mkdirSync(path.dirname(outAbs), { recursive: true });
    copyFileSync(f.abs, outAbs);
  }
}

function destinationStatus(destDir, sourceDigest) {
  if (!existsSync(destDir)) return "absent";
  if (!statSync(destDir).isDirectory()) {
    fail("DEST_NOT_DIRECTORY", `import destination exists but is not a directory: ${destDir}`);
  }
  return treeDigest(destDir) === sourceDigest ? "same" : "conflict";
}

function safeBundleDirName(bundleId) {
  const raw = String(bundleId ?? "").trim();
  const cleaned = raw.replace(/[\/\\\0]/g, "_");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    fail("BUNDLE_ID_UNSAFE", `bundleId cannot be used as a directory name: ${JSON.stringify(bundleId)}`);
  }
  return cleaned;
}

/** Shared installer for Tide evidence destinations (used by legacy + mapped flows). */
export function installEvidenceTree(options) {
  return installPlans(options);
}

/** Safe directory name for bundle/raw destinations. */
export function safeEvidenceDirName(value) {
  return safeBundleDirName(value);
}

function validateRawChangeId(changeId) {
  const value = String(changeId ?? "").trim();
  if (!value || value.includes("/") || !isSafeBundlePath(value)) {
    fail("INVALID_CHANGE_ID", `invalid Tide change id ${JSON.stringify(changeId)}`);
  }
  return value;
}

function summarizeArtifacts(bundle) {
  const counts = { screenshot: 0, video: 0, trace: 0, log: 0, doc: 0, other: 0, total: 0 };
  for (const scenario of asArray(bundle.scenarios)) {
    for (const artifact of asArray(scenario?.artifacts)) {
      if (Object.hasOwn(counts, artifact?.kind)) counts[artifact.kind] += 1;
      else counts.other += 1;
      counts.total += 1;
    }
  }
  return counts;
}

function validateImportedBundle(bundle, { run, changeId, expectedCommit, workspace, bundleDir }) {
  if (nonEmpty(changeId) && bundle.changeId !== changeId) {
    fail("CHANGE_MISMATCH", `bundle.changeId=${bundle.changeId} does not match requested change ${changeId}`);
  }
  if (bundle.environment?.kind !== "ci") {
    fail(
      "ENVIRONMENT_NOT_CI",
      `bundle.environment.kind must be "ci" for a GitHub Actions import (got ${JSON.stringify(bundle.environment?.kind ?? null)})`,
    );
  }
  if (!nonEmpty(String(bundle.ciRunId ?? ""))) {
    fail("CI_RUN_MISSING", "bundle.ciRunId is required for GitHub Actions evidence; set GITHUB_RUN_ID when building the bundle");
  }
  if (String(bundle.ciRunId) !== run.id) {
    fail("CI_RUN_MISMATCH", `bundle.ciRunId=${bundle.ciRunId} does not match GitHub run ${run.id}`);
  }
  const tested = runTestedCommits(run);
  if (tested.length === 0 || !tested.some((c) => commitMatches(bundle.commit, c))) {
    fail(
      "COMMIT_MISMATCH",
      `bundle.commit=${bundle.commit} is not a commit tested by run ${run.id}`,
      [`run commits: ${tested.join(", ") || "(none)"}`],
    );
  }
  const expected = normSha(expectedCommit) || gitHeadOf(workspace);
  if (!expected) {
    fail("EXPECTED_COMMIT_REQUIRED", "cannot determine workspace HEAD; pass --expected-commit or use a git worktree");
  }
  if (!commitMatches(bundle.commit, expected)) {
    fail(
      "WORKSPACE_COMMIT_MISMATCH",
      `bundle.commit=${bundle.commit} does not match expected workspace commit ${expected}`,
      ["checkout the tested commit in the Tide worktree or pass --expected-commit explicitly"],
    );
  }
  const integrity = verifyBundleIntegrity({ bundle, rootDir: bundleDir });
  if (!integrity.ok) {
    fail("INTEGRITY_FAILED", "artifact integrity check failed after extraction", integrity.errors);
  }
  if (bundle.customerView?.visible === true) {
    const view = buildCustomerView(bundle);
    const safe = validateCustomerView(view);
    if (!safe.ok) {
      fail("CUSTOMER_VIEW_UNSAFE", "customer view contains unsafe content", safe.errors);
    }
  }
  return integrity;
}

function installPlans({
  sourceDir,
  dests,
  replace,
  makeReceipt,
}) {
  const sourceDigest = treeDigest(sourceDir);
  const plans = [];
  for (const dest of dests) {
    const status = destinationStatus(dest.dir, sourceDigest);
    if (status === "conflict" && !replace) {
      fail(
        "EVIDENCE_DEST_CONFLICT",
        `${dest.label} destination already holds a different evidence bundle: ${dest.dir}`,
        ["pass --replace to overwrite, or import into a clean Tide worktree"],
      );
    }
    plans.push({ ...dest, status, sourceDigest, reused: status === "same" });
  }
  const receipt = makeReceipt(dests.map((d) => ({ label: d.label, dir: d.dir, reused: null })));
  const results = [];
  for (const plan of plans) {
    mkdirSync(path.dirname(plan.dir), { recursive: true });
    if (plan.reused) {
      writeFileSync(path.join(plan.dir, "import-receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
      results.push({ label: plan.label, dir: plan.dir, reused: true });
      continue;
    }
    const suffix = `${process.pid}-${Math.random().toString(16).slice(2, 10)}`;
    const stage = `${plan.dir}.tmp-${suffix}`;
    const backup = `${plan.dir}.bak-${suffix}`;
    rmSync(stage, { recursive: true, force: true });
    try {
      copyBundleTree(sourceDir, stage);
      writeFileSync(path.join(stage, "import-receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
      if (existsSync(plan.dir)) {
        renameSync(plan.dir, backup);
        try {
          renameSync(stage, plan.dir);
        } catch (err) {
          try {
            renameSync(backup, plan.dir);
          } catch {
            /* best-effort restore */
          }
          throw err;
        }
        rmSync(backup, { recursive: true, force: true });
      } else {
        renameSync(stage, plan.dir);
      }
      results.push({ label: plan.label, dir: plan.dir, reused: false });
    } catch (err) {
      rmSync(stage, { recursive: true, force: true });
      throw err;
    }
  }
  return results;
}

/**
 * Select a raw CI evidence artifact. Raw artifacts come from the provider-neutral
 * E2E uploader (`ci-evidence-raw` / `ci-evidence-raw-<change>`); they carry no
 * Tide verify schema. Explicit names must match exactly.
 */
export function selectGithubRawArtifact(artifacts, { artifactName = null, changeId = null } = {}) {
  const list = asArray(artifacts);
  let chosen = null;
  if (nonEmpty(artifactName)) {
    chosen = list.find((a) => a.name === artifactName) ?? null;
    if (!chosen) fail("ARTIFACT_NOT_FOUND", `artifact ${JSON.stringify(artifactName)} not found on run`);
  } else {
    const names = changeId
      ? [`${DEFAULT_RAW_ARTIFACT_NAME}-${changeId}`, DEFAULT_RAW_ARTIFACT_NAME]
      : [DEFAULT_RAW_ARTIFACT_NAME];
    for (const name of names) {
      const matches = list.filter((a) => a.name === name);
      if (matches.length === 1) {
        chosen = matches[0];
        break;
      }
      if (matches.length > 1) {
        fail("ARTIFACT_AMBIGUOUS", `multiple artifacts named ${JSON.stringify(name)}; pass --artifact explicitly`);
      }
    }
    if (!chosen) {
      const fallback = list.filter((a) => a.name.startsWith(DEFAULT_RAW_ARTIFACT_NAME));
      if (fallback.length === 1) chosen = fallback[0];
      else if (fallback.length > 1) {
        fail(
          "ARTIFACT_AMBIGUOUS",
          "several raw CI evidence artifacts found; pass --artifact explicitly",
          fallback.map((a) => `${a.name} (id=${a.id})`),
        );
      }
    }
    if (!chosen) {
      fail(
        "ARTIFACT_NOT_FOUND",
        "no raw CI evidence artifact on this run; upload one from CI (for example ci-evidence-raw) or pass --artifact",
        list.map((a) => a.name).filter(Boolean),
      );
    }
  }
  if (chosen.expired) fail("ARTIFACT_EXPIRED", `artifact ${chosen.name} (id=${chosen.id}) has expired on GitHub`);
  return chosen;
}

function copyTreeAll(srcDir, dstDir) {
  const files = walkFiles(path.resolve(srcDir), { maxDepth: 16, skipDirs: new Set() });
  mkdirSync(dstDir, { recursive: true });
  for (const f of files) {
    const outAbs = path.resolve(dstDir, f.rel);
    if (outAbs !== path.resolve(dstDir) && !outAbs.startsWith(path.resolve(dstDir) + path.sep)) {
      fail("ZIP_UNSAFE_PATH", `refusing to copy unsafe path ${f.rel}`);
    }
    mkdirSync(path.dirname(outAbs), { recursive: true });
    copyFileSync(f.abs, outAbs);
  }
  return files.length;
}

/**
 * Import raw GitHub Actions E2E materials (no Tide verify schema required).
 * This is the decoupled producer boundary: it validates GitHub provenance and
 * commit pinning, extracts raw files under `.tide/evidence-raw/<change>/...`,
 * and records an inventory receipt. A Tide-side mapper turns raw files into a
 * verify-evidence-bundle later.
 */
export async function importGithubRawEvidence({
  repo,
  runId,
  artifactName = null,
  changeId,
  workspace,
  expectedCommit = null,
  replace = false,
  token,
  fetchImpl = globalThis.fetch,
  apiBase = process.env.GITHUB_API_URL,
  limits = ZIP_IMPORT_LIMITS,
  workflowAllowlist = null,
  now = () => new Date(),
} = {}) {
  requireToken(token);
  const change = validateRawChangeId(changeId);
  if (!nonEmpty(workspace)) fail("WORKSPACE_REQUIRED", "--workspace <dir> is required");
  const workspaceAbs = path.resolve(workspace);
  if (!existsSync(workspaceAbs) || !statSync(workspaceAbs).isDirectory()) {
    fail("WORKSPACE_MISSING", `workspace does not exist or is not a directory: ${workspaceAbs}`);
  }
  const rp = parseGithubRepo(repo);
  const id = validateRunId(runId);
  const run = await fetchGithubRun({ repo: rp.fullName, runId: id, token, fetchImpl, apiBase });
  if (run.status !== "completed" || run.conclusion !== "success") {
    fail(
      "RUN_NOT_SUCCESS",
      `GitHub run ${id} is not a completed successful run (status=${run.status ?? "null"}, conclusion=${run.conclusion ?? "null"})`,
    );
  }
  if (Array.isArray(workflowAllowlist) && workflowAllowlist.length > 0) {
    const allowed = workflowAllowlist.map((s) => String(s).trim()).filter(Boolean);
    const hit =
      allowed.some((w) => w === run.workflowName || w === run.workflowPath) ||
      allowed.some((w) => nonEmpty(run.workflowPath) && run.workflowPath.endsWith(`/${w.replace(/^\/+/, "")}`));
    if (!hit) {
      fail(
        "WORKFLOW_NOT_ALLOWED",
        `run workflow ${JSON.stringify(run.workflowName ?? run.workflowPath)} is not in the allowed evidence workflows`,
        allowed,
      );
    }
  }
  const tested = runTestedCommits(run);
  const expected = normSha(expectedCommit) || gitHeadOf(workspaceAbs);
  if (!expected) {
    fail("EXPECTED_COMMIT_REQUIRED", "cannot determine workspace HEAD; pass --expected-commit or use a git worktree");
  }
  if (tested.length === 0 || !tested.some((c) => commitMatches(expected, c))) {
    fail(
      "COMMIT_MISMATCH",
      `GitHub run ${id} did not test workspace commit ${expected}`,
      [`run commits: ${tested.join(", ") || "(none)"}`],
    );
  }
  const matched = tested.find((c) => commitMatches(expected, c));
  const commit = matched && matched.length === 40 ? matched : expected;

  const artifacts = await listRunArtifacts({ repo: rp.fullName, runId: id, token, fetchImpl, apiBase });
  const selected = selectGithubRawArtifact(artifacts, { artifactName, changeId: change });
  const zipBuffer = await downloadGithubArtifactZip({
    repo: rp.fullName,
    artifact: selected,
    token,
    fetchImpl,
    apiBase,
  });
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "tide-raw-evidence-import-"));
  const stageRoot = mkdtempSync(path.join(os.tmpdir(), "tide-raw-evidence-stage-"));
  try {
    const extractDir = path.join(tempRoot, "artifact");
    const extraction = await safeExtractArtifactZip(zipBuffer, extractDir, { limits });
    const inventory = walkFiles(extractDir, { maxDepth: 16, skipDirs: new Set() }).map((f) => {
      const buf = readFileSync(f.abs);
      return { path: f.rel, bytes: buf.length, sha256: sha256Hex(buf) };
    });
    if (inventory.length === 0) fail("ZIP_EMPTY", "raw artifact contains no files");
    const totalBytes = inventory.reduce((sum, f) => sum + f.bytes, 0);
    const archiveSha = sha256Hex(zipBuffer);
    const importedAt = now().toISOString();
    const sourceKey = `github-${run.id}-${safeBundleDirName(selected.name).slice(0, 80)}`;
    const rawDir = path.join(workspaceAbs, ".tide", "evidence-raw", change, sourceKey);
    const stageDir = path.join(stageRoot, "raw");
    copyTreeAll(extractDir, path.join(stageDir, "files"));
    const receiptBase = {
      schema: GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA,
      schemaVersion: 1,
      kind: "raw",
      importedAt,
      changeId: change,
      commit,
      rawRoot: "files",
      source: {
        provider: "github-actions",
        repository: rp.fullName,
        runId: run.id,
        runUrl: run.url,
        workflowName: run.workflowName,
        workflowPath: run.workflowPath,
        event: run.event,
        headSha: run.headSha,
        headBranch: run.headBranch,
        testedCommits: tested,
        runStartedAt: run.runStartedAt,
        runUpdatedAt: run.updatedAt,
        artifact: {
          id: selected.id,
          name: selected.name,
          sizeBytes: selected.sizeBytes,
          expiresAt: selected.expiresAt,
          archiveSha256: archiveSha,
        },
      },
      files: inventory,
      fileCount: inventory.length,
      totalBytes,
      tool: "tide-import-raw-evidence",
    };
    const installed = installPlans({
      sourceDir: stageDir,
      dests: [{ label: "raw", dir: rawDir }],
      replace: replace === true,
      makeReceipt: (items) => ({
        ...receiptBase,
        destinations: items.map((item) => ({ label: item.label, path: item.dir })),
      }),
    });
    const plan = installed[0];
    return {
      ok: true,
      mode: "raw",
      sourceId: `${rp.fullName}#${run.id}/${selected.name}`,
      changeId: change,
      commit,
      ciRunId: run.id,
      rawDir: plan.dir,
      rawRoot: path.join(plan.dir, "files"),
      receiptPath: path.join(plan.dir, "import-receipt.json"),
      run: {
        repository: rp.fullName,
        runId: run.id,
        url: run.url,
        workflowName: run.workflowName,
        workflowPath: run.workflowPath,
        headSha: run.headSha,
        headBranch: run.headBranch,
        event: run.event,
        status: run.status,
        conclusion: run.conclusion,
      },
      artifact: {
        id: selected.id,
        name: selected.name,
        sizeBytes: selected.sizeBytes,
        expiresAt: selected.expiresAt,
        archiveSha256: archiveSha,
      },
      files: inventory,
      fileCount: inventory.length,
      totalBytes,
      extraction,
      reused: plan.reused === true,
      importedAt,
    };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
    rmSync(stageRoot, { recursive: true, force: true });
  }
}

/**
 * End-to-end import of one GitHub Actions artifact into Tide evidence paths.
 * Pure IO orchestrator with injectable fetch/clock for deterministic tests.
 */
export async function importGithubEvidence({
  repo,
  runId,
  artifactName = null,
  changeId = null,
  workspace,
  evidenceRoot = null,
  expectedCommit = null,
  bundlePath = null,
  replace = false,
  token,
  fetchImpl = globalThis.fetch,
  apiBase = process.env.GITHUB_API_URL,
  limits = ZIP_IMPORT_LIMITS,
  workflowAllowlist = null,
  now = () => new Date(),
} = {}) {
  requireToken(token);
  if (!nonEmpty(workspace)) fail("WORKSPACE_REQUIRED", "--workspace <dir> is required");
  const workspaceAbs = path.resolve(workspace);
  if (!existsSync(workspaceAbs) || !statSync(workspaceAbs).isDirectory()) {
    fail("WORKSPACE_MISSING", `workspace does not exist or is not a directory: ${workspaceAbs}`);
  }
  const rp = parseGithubRepo(repo);
  const id = validateRunId(runId);

  const run = await fetchGithubRun({ repo: rp.fullName, runId: id, token, fetchImpl, apiBase });
  if (run.status !== "completed" || run.conclusion !== "success") {
    fail(
      "RUN_NOT_SUCCESS",
      `GitHub run ${id} is not a completed successful run (status=${run.status ?? "null"}, conclusion=${run.conclusion ?? "null"})`,
    );
  }
  if (Array.isArray(workflowAllowlist) && workflowAllowlist.length > 0) {
    const allowed = workflowAllowlist.map((s) => String(s).trim()).filter(Boolean);
    const hit =
      allowed.some((w) => w === run.workflowName || w === run.workflowPath) ||
      allowed.some((w) => nonEmpty(run.workflowPath) && run.workflowPath.endsWith(`/${w.replace(/^\/+/, "")}`));
    if (!hit) {
      fail(
        "WORKFLOW_NOT_ALLOWED",
        `run workflow ${JSON.stringify(run.workflowName ?? run.workflowPath)} is not in the allowed evidence workflows`,
        allowed,
      );
    }
  }

  const artifacts = await listRunArtifacts({ repo: rp.fullName, runId: id, token, fetchImpl, apiBase });
  const selected = selectGithubArtifact(artifacts, { artifactName, changeId });
  const zipBuffer = await downloadGithubArtifactZip({
    repo: rp.fullName,
    artifact: selected,
    token,
    fetchImpl,
    apiBase,
  });

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "tide-evidence-import-"));
  try {
    const extractDir = path.join(tempRoot, "artifact");
    const extraction = await safeExtractArtifactZip(zipBuffer, extractDir, { limits });
    const bundleJsonAbs = findBundleJson(extractDir, { bundlePath, changeId });
    const bundleDir = path.dirname(bundleJsonAbs);
    const bundleJsonSha256 = sha256Hex(readFileSync(bundleJsonAbs));
    const bundle = readBundleFile(bundleJsonAbs);
    validateImportedBundle(bundle, { run, changeId, expectedCommit, workspace: workspaceAbs, bundleDir });

    const change = bundle.changeId;
    const gateDir = path.join(workspaceAbs, "openspec", "changes", change, "notes", "verify-evidence");
    const dests = [{ label: "gate", dir: gateDir }];
    let evidenceDir = null;
    if (nonEmpty(evidenceRoot)) {
      const rootAbs = path.resolve(evidenceRoot);
      evidenceDir = path.join(rootAbs, safeBundleDirName(bundle.bundleId));
      if (path.resolve(evidenceDir) !== path.resolve(gateDir)) {
        dests.push({ label: "evidence", dir: evidenceDir });
      }
    }
    const importedAt = now().toISOString();
    const receipt = {
      schema: GITHUB_EVIDENCE_IMPORT_RECEIPT_SCHEMA,
      importedAt,
      source: {
        provider: "github-actions",
        repository: rp.fullName,
        runId: run.id,
        runUrl: run.url,
        workflowName: run.workflowName,
        workflowPath: run.workflowPath,
        event: run.event,
        headSha: run.headSha,
        headBranch: run.headBranch,
        testedCommits: runTestedCommits(run),
        artifact: {
          id: selected.id,
          name: selected.name,
          sizeBytes: selected.sizeBytes,
          expiresAt: selected.expiresAt,
          archiveSha256: sha256Hex(zipBuffer),
        },
      },
      bundle: {
        bundleId: bundle.bundleId,
        changeId: bundle.changeId,
        title: bundle.title,
        commit: bundle.commit,
        ciRunId: bundle.ciRunId,
        verdict: bundle.verdict,
        sha256: bundleJsonSha256,
      },
      extraction,
      destinations: dests,
      tool: "tide-import-evidence",
    };
    const installed = installPlans({
      sourceDir: bundleDir,
      dests,
      replace: replace === true,
      makeReceipt: (items) => ({
        ...receipt,
        destinations: items.map((item) => ({
          label: item.label,
          path: item.dir,
        })),
      }),
    });
    const gatePlan = installed.find((p) => p.label === "gate");
    const evidencePlan = installed.find((p) => p.label === "evidence");
    return {
      ok: true,
      bundleId: bundle.bundleId,
      changeId: bundle.changeId,
      title: bundle.title,
      commit: bundle.commit,
      ciRunId: bundle.ciRunId,
      verdict: bundle.verdict,
      run: {
        repository: rp.fullName,
        runId: run.id,
        url: run.url,
        workflowName: run.workflowName,
        workflowPath: run.workflowPath,
        headSha: run.headSha,
        headBranch: run.headBranch,
        event: run.event,
        status: run.status,
        conclusion: run.conclusion,
      },
      artifact: {
        id: selected.id,
        name: selected.name,
        sizeBytes: selected.sizeBytes,
        expiresAt: selected.expiresAt,
        archiveSha256: sha256Hex(zipBuffer),
      },
      gatePath: gatePlan?.dir ?? gateDir,
      evidencePath: evidenceDir,
      reused: {
        gate: gatePlan?.reused === true,
        evidence: evidencePlan ? evidencePlan.reused === true : Boolean(evidenceDir && gatePlan?.reused === true),
      },
      artifacts: summarizeArtifacts(bundle),
      extraction,
      importedAt,
    };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}