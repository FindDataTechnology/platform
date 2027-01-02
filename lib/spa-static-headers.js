// lib/spa-static-headers.js — the SPA shell's cache posture (openspec:
// harden-spa-shell-resilience, web-shell-resilience「SPA 壳保持新鲜」).
//
// One zero-dependency leaf module owns the rule both servers (gateway/index.js
// and the single-process server/routes/misc.js) apply, so the two surfaces
// cannot drift: the shell (index.html and every non-hashed file) is always
// revalidated (`no-cache`), and Vite's content-hashed build output under
// `assets/` is cached forever (`immutable`). Without this, browsers apply
// heuristic caching to the shell: after a rollout an old tab keeps an old
// index.html that names chunks the new dist no longer has — the lazy import
// 404s and, with no error boundary at the time, the whole app blanked
// (observed 2026-11-02: 智语 intermittent white screen after a rollout).
//
// Vite emits hashed files as `<name>-<hash>.<ext>` (hash: 8+ chars of the
// URL-safe base64 alphabet). Anything under `assets/` without that shape —
// and everything outside `assets/` — is treated as shell-adjacent and gets
// `no-cache`.

/** Cache-Control for content-hashed build output. */
export const HASHED_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** Cache-Control for the SPA shell and every non-hashed file. */
export const SHELL_CACHE_CONTROL = "no-cache";

// `<name>-<8+ chars of [A-Za-z0-9_-]>.<ext>` — Vite's default chunk naming.
const HASHED_RE = /-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;

/** True when `filePath` is a content-hashed file under `assets/`. */
export function isHashedAsset(filePath) {
  const norm = String(filePath).split("\\").join("/");
  return norm.includes("/assets/") && HASHED_RE.test(norm);
}

/** The Cache-Control value the platform serves `filePath` with. */
export function spaCacheControlFor(filePath) {
  return isHashedAsset(filePath) ? HASHED_ASSET_CACHE_CONTROL : SHELL_CACHE_CONTROL;
}

/**
 * Set the Cache-Control header on an express `res` for `filePath`. Safe to
 * pass straight to `express.static({ setHeaders })` and to call before
 * `res.sendFile(index.html, { headers })`-style responses.
 */
export function applySpaHeaders(res, filePath) {
  res.setHeader("Cache-Control", spaCacheControlFor(filePath));
}

// 万星跨线副驾 loader：web/index.html 末尾的一行 defer script。登录页（匿名访客的
// 第一屏，移动端首屏）不下发它 —— wanxing 的两个脚本 ≈119KB 且登录页没有产品线
// 界面可挂副驾（同 gateway/zhiyu 访客车道的裁剪口径）。
const COPILOT_LOADER_RE = /\s*<script[^>]*wanxing\.finddatatech\.cloud\/copilot\.js[^>]*>\s*<\/script>/g;

/** Drop the 万星 cross-line copilot loader from an SPA shell (pure; both servers share it). */
export function stripCopilotLoader(html) {
  return String(html).replace(COPILOT_LOADER_RE, "");
}

// 浏览器会话 cookie（server/logto-auth.js 的 SESSION_COOKIE）。壳层只需要判断「有没有
// 登录态」，不在这里验签：验签归 logto-auth，壳层多做一次会拖慢首屏。
export const SESSION_COOKIE_NAME = "paas_session";

/** True when the request carries a browser session cookie. */
export function hasBrowserSession(cookieHeader) {
  const header = String(cookieHeader ?? "");
  if (!header) return false;
  return header.split(";").some((part) => {
    const eq = part.indexOf("=");
    if (eq < 0) return false;
    return part.slice(0, eq).trim() === SESSION_COOKIE_NAME && part.slice(eq + 1).trim().length > 0;
  });
}

/**
 * The SPA shell a request should receive (pure; both servers share it).
 *
 * 匿名访客不挂万星副驾：副驾要有产品线界面才有意义，而且它每次首屏都会打
 * wanxing `/api/wanxing/v1/chat/packs-*`（匿名必然是 401/409/429），既白拉
 * ≈119KB 又在控制台留错。登录态请求原样下发，产品页的副驾保持不变。
 */
export function shellHtmlForVisitor(html, { cookieHeader = "" } = {}) {
  return hasBrowserSession(cookieHeader) ? String(html) : stripCopilotLoader(html);
}
