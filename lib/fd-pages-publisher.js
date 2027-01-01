// ── fd-pages 发布适配器 ─────────────────────────────────────────────────────
//
// 只做一件事：调用既有 fd-pages CLI（管理 API），把已经生成好的静态分发包
// 真实发布为站点/分享链接，并在拿到真实 URL 后回调重建二维码，再上传最终版本。
//
// 凭据只从环境变量读取（FD_PAGES_URL / PAGES_API_TOKEN / FD_PAGES_CLI），
// 不写入文件、不打印到日志，也不把 token 放进任何返回值。

import { execFileSync } from "node:child_process";
import path from "node:path";

export class FdPagesCliError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "FdPagesCliError";
    this.code = details.code || "fd_pages_error";
    this.exitCode = details.exitCode ?? null;
    this.details = details.details || null;
  }
}

function parseJsonOutput(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function resolveFdPagesCommand(opts = {}) {
  const env = opts.env || process.env;
  const configured = opts.cliPath || env.FD_PAGES_CLI;
  if (!configured) return { cmd: "fd-pages", prefix: [] };
  const resolved = path.resolve(String(configured));
  if (/\.(?:m?js)$/.test(resolved)) return { cmd: process.execPath, prefix: [resolved] };
  return { cmd: resolved, prefix: [] };
}

export function runFdPages(args, opts = {}) {
  const env = opts.env || process.env;
  const { cmd, prefix } = resolveFdPagesCommand(opts);
  try {
    const stdout = execFileSync(cmd, [...prefix, ...args], {
      cwd: opts.cwd,
      env,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const parsed = parseJsonOutput(stdout);
    if (parsed === null) {
      throw new FdPagesCliError(`fd-pages ${args[0]} returned non-JSON output`, { code: "fd_pages_bad_output" });
    }
    return parsed;
  } catch (err) {
    if (err instanceof FdPagesCliError) throw err;
    const stdout = err?.stdout ? String(err.stdout) : "";
    const stderr = err?.stderr ? String(err.stderr) : "";
    const detail = parseJsonOutput(stdout) || parseJsonOutput(stderr) || null;
    const fallbackLine = stderr.trim().split("\n").filter(Boolean).slice(-1)[0] || "";
    const message = detail?.error?.message || fallbackLine || err?.message || "unknown error";
    const textCode = /\berror:\s*([a-z][a-z0-9_]*)/i.exec(message)?.[1] || null;
    throw new FdPagesCliError(`fd-pages ${args[0]} failed: ${message}`, {
      code: detail?.error?.code || textCode || "fd_pages_error",
      exitCode: typeof err?.status === "number" ? err.status : null,
      details: detail,
    });
  }
}

export function fdPagesPreflight(outDir, opts = {}) {
  const report = runFdPages(["preflight", outDir, "--strict", "--json"], opts);
  if (!report?.ok) {
    const first = Array.isArray(report?.errors) && report.errors[0] ? report.errors[0] : null;
    const message = first ? `${first.code}: ${first.message}` : "preflight not ok";
    throw new FdPagesCliError(`fd-pages preflight failed: ${message}`, { code: "fd_pages_preflight_failed", details: report });
  }
  return report;
}

export function fdPagesPublish(outDir, opts = {}) {
  const args = ["publish", outDir];
  if (opts.name) args.push("--name", String(opts.name));
  if (opts.slug) args.push("--slug", String(opts.slug));
  if (Number.isFinite(opts.ttlHours)) args.push("--ttl-hours", String(opts.ttlHours));
  if (opts.label) args.push("--label", String(opts.label));
  if (opts.title) args.push("--title", String(opts.title));
  if (opts.description) args.push("--description", String(opts.description));
  args.push("--json");
  const result = runFdPages(args, opts);
  const siteId = result?.site?.id;
  const shareUrl = result?.share?.url;
  if (!siteId || !shareUrl) {
    throw new FdPagesCliError("fd-pages publish returned no site id or share url", { code: "fd_pages_bad_output", details: result });
  }
  return result;
}

export function fdPagesFindActiveShare(siteId, opts = {}) {
  const data = runFdPages(["shares", "--site", siteId, "--status", "active", "--json"], opts);
  const share = Array.isArray(data?.shares) ? data.shares.find((item) => item && item.url) : null;
  if (!share) {
    throw new FdPagesCliError(`fd-pages site ${siteId} has no active share link`, { code: "fd_pages_no_active_share" });
  }
  return share;
}

export function fdPagesUploadVersion(siteId, outDir, opts = {}) {
  const args = ["version", "upload", siteId, outDir, "--note", String(opts.note || "pack.distribute 更新"), "--json"];
  return runFdPages(args, opts);
}

function normalizeUrl(raw) {
  const url = String(raw || "").trim();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new FdPagesCliError("fd-pages returned an invalid public url", { code: "fd_pages_bad_url" });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new FdPagesCliError("fd-pages public url must use http(s)", { code: "fd_pages_bad_url" });
  }
  return url;
}

/**
 * 直接走 fd-pages 管理 API 撤回分享（HTTP，不依赖本机 fd-pages CLI）。
 * 生产 facet 容器没有 fd-pages CLI，HTTP 台账接口的 platform:true 走这里。
 * 只从环境变量读取 FD_PAGES_URL / PAGES_API_TOKEN（或 FD_PAGES_TOKEN），不打印凭据。
 */
export async function fdPagesRevokeShareHttp(siteId, shareId, opts = {}) {
  const s = String(siteId || "").trim();
  const h = String(shareId || "").trim();
  if (!s || !h) {
    throw new FdPagesCliError("fd-pages revoke requires siteId and shareId", { code: "fd_pages_bad_args" });
  }
  const env = opts.env || process.env;
  const baseUrl = String(opts.baseUrl || env.FD_PAGES_URL || "http://fd-pages.fd-prod.svc.cluster.local").replace(/\/+$/, "");
  const token = opts.token || env.PAGES_API_TOKEN || env.FD_PAGES_TOKEN;
  if (!token) {
    throw new FdPagesCliError("fd-pages HTTP 凭据未配置（需 FD_PAGES_URL + PAGES_API_TOKEN）", {
      code: "fd_pages_http_unconfigured",
    });
  }
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new FdPagesCliError("fd-pages HTTP 撤回不可用：缺少 fetch", { code: "fd_pages_http_unavailable" });
  }
  const headers = { Authorization: `Bearer ${token}` };
  const revokedAt = opts.now || new Date().toISOString();
  const shareUrl = `${baseUrl}/v1/sites/${encodeURIComponent(s)}/shares/${encodeURIComponent(h)}`;
  let res;
  try {
    res = await fetchImpl(shareUrl, { method: "DELETE", headers });
  } catch (err) {
    throw new FdPagesCliError(`fd-pages HTTP revoke failed: ${err?.message || err}`, { code: "fd_pages_http_error" });
  }
  const text = await res.text().catch(() => "");
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (res.ok) {
    return { target: "fd-pages", siteId: s, shareId: h, revoked: true, alreadyRevoked: false, revokedAt, response: data };
  }
  const code = data?.error?.code || `http_${res.status}`;
  if (res.status === 404 && code === "share_not_found") {
    const listUrl = `${baseUrl}/v1/shares?status=revoked&site_id=${encodeURIComponent(s)}`;
    let listRes;
    try {
      listRes = await fetchImpl(listUrl, { headers });
    } catch (err) {
      throw new FdPagesCliError(`fd-pages HTTP revoke verify failed: ${err?.message || err}`, { code: "fd_pages_http_error" });
    }
    const listText = await listRes.text().catch(() => "");
    let listData = null;
    try {
      listData = listText ? JSON.parse(listText) : null;
    } catch {
      listData = null;
    }
    const hit = listRes.ok && Array.isArray(listData?.shares) && listData.shares.some((item) => item && item.id === h);
    if (hit) {
      return { target: "fd-pages", siteId: s, shareId: h, revoked: true, alreadyRevoked: true, revokedAt, response: null };
    }
    throw new FdPagesCliError("fd-pages revoke failed: active share not found", { code: "share_not_found", details: data });
  }
  const message = data?.error?.message || text || res.statusText || `HTTP ${res.status}`;
  throw new FdPagesCliError(`fd-pages revoke failed: ${message}`, { code, details: data });
}

/**
 * 真实撤回一个 fd-pages 分享（share 级别，站点与其他分享不受影响）。
 * opts.http=true（或传 fetchImpl）时直接走管理 API，不依赖本机 CLI；
 * 否则调用 fd-pages CLI。若平台返回 share_not_found，会再查 revoked 列表：
 * 确认是该 share 已撤回时按幂等成功返回。
 */
export function fdPagesRevokeShare(siteId, shareId, opts = {}) {
  if (opts.http === true || typeof opts.fetchImpl === "function") {
    return fdPagesRevokeShareHttp(siteId, shareId, opts);
  }
  const s = String(siteId || "").trim();
  const h = String(shareId || "").trim();
  if (!s || !h) {
    throw new FdPagesCliError("fd-pages revoke requires siteId and shareId", { code: "fd_pages_bad_args" });
  }
  const base = { env: opts.env, cliPath: opts.cliPath, cwd: opts.cwd };
  const revokedAt = opts.now || new Date().toISOString();
  try {
    const data = runFdPages(["revoke", s, h, "--json"], base);
    return { target: "fd-pages", siteId: s, shareId: h, revoked: true, alreadyRevoked: false, revokedAt, response: data };
  } catch (err) {
    if (err instanceof FdPagesCliError && err.code === "share_not_found") {
      const revoked = runFdPages(["shares", "--site", s, "--status", "revoked", "--json"], base);
      const hit = Array.isArray(revoked?.shares) && revoked.shares.some((item) => item && item.id === h);
      if (hit) {
        return { target: "fd-pages", siteId: s, shareId: h, revoked: true, alreadyRevoked: true, revokedAt, response: null };
      }
    }
    throw err;
  }
}

/**
 * 预检 → 发布/复用站点分享 → 回调重建（把真实 URL 写进二维码与页面）→ 上传最终版本。
 * 只有这里返回的 publicUrl 才可作为 status=published 的依据。
 */
export async function fdPagesPublishAndRefresh(opts = {}) {
  const outDir = opts.outDir;
  if (!outDir) throw new FdPagesCliError("outDir is required", { code: "fd_pages_bad_args" });
  const base = { env: opts.env, cliPath: opts.cliPath, cwd: opts.cwd };
  const preflight = fdPagesPreflight(outDir, base);

  let siteId = opts.siteId || null;
  let share = null;
  if (siteId) {
    share = fdPagesFindActiveShare(siteId, base);
  } else {
    const published = fdPagesPublish(outDir, {
      ...base,
      name: opts.name,
      slug: opts.slug,
      ttlHours: opts.ttlHours,
      label: opts.label,
      title: opts.title,
      description: opts.description,
    });
    siteId = published.site.id;
    share = published.share;
  }

  const publicUrl = normalizeUrl(share.url);
  const expiresAt = share.expiresAt ? String(share.expiresAt) : null;
  if (typeof opts.rebuild === "function") {
    await opts.rebuild(publicUrl, { siteId, shareId: share.id || null, slug: share.slug || opts.slug || null, expiresAt });
  }
  const uploaded = fdPagesUploadVersion(siteId, outDir, {
    ...base,
    note: opts.note || "pack.distribute 回填公开链接与二维码",
  });
  const version =
    (Number.isFinite(uploaded?.version?.version) && uploaded.version.version) ||
    (Number.isFinite(uploaded?.version?.currentVersion) && uploaded.version.currentVersion) ||
    (Number.isFinite(uploaded?.currentVersion) && uploaded.currentVersion) ||
    null;

  return {
    target: "fd-pages",
    siteId,
    shareId: share.id || null,
    slug: share.slug || opts.slug || null,
    publicUrl,
    qrUrl: `${publicUrl.replace(/\/+$/, "")}/qr.svg`,
    version,
    publishedAt: opts.now || new Date().toISOString(),
    expiresAt,
    preflight: {
      ok: Boolean(preflight.ok),
      fileCount: preflight.summary?.fileCount ?? null,
      securityScan: preflight.securityScan?.status || null,
    },
    uploaded: { activated: uploaded?.activated !== false },
  };
}
