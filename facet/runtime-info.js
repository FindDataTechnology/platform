// Build/runtime identity exposed by /api/health.
//
// A release wrapper injects FACET_BUILD_SHA / FACET_BUILD_AT / FACET_WEB_ASSET
// into the service environment when it resolves the active release. For plain
// source checkouts (no wrapper) these values are simply absent, so health keeps
// its original minimal {ok:true, service:"facet"} shape.

import fs from "node:fs";
import path from "node:path";

export const RELEASE_META_FILE = ".facet-release.json";

export function resolveWebAsset(webDist) {
  if (!webDist) return null;
  try {
    const html = fs.readFileSync(path.join(webDist, "index.html"), "utf8");
    const assets = [...html.matchAll(/(?:src|href)\s*=\s*["']\/?((?:assets\/)?[^"']+\.js)["']/g)].map(
      (m) => m[1],
    );
    const indexAsset = assets.find((asset) => /(?:^|\/)index-[^/]+\.js$/.test(asset));
    return indexAsset || assets[0] || null;
  } catch {
    return null;
  }
}

export function readReleaseMeta(releaseDir) {
  if (!releaseDir) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(releaseDir, RELEASE_META_FILE), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function resolveRuntimeInfo({ env = process.env, releaseDir = null, webDist = null } = {}) {
  const dir = releaseDir || env.FACET_RELEASE_DIR || null;
  const meta = dir ? readReleaseMeta(dir) : null;
  const dist = webDist || env.FACET_WEB_DIST || (dir ? path.join(dir, "facet", "web", "dist") : null);
  const buildSha = env.FACET_BUILD_SHA || meta?.sha || null;
  const builtAt = env.FACET_BUILD_AT || meta?.builtAt || null;
  const webAsset = env.FACET_WEB_ASSET || meta?.webAsset || resolveWebAsset(dist);
  return {
    buildSha: buildSha || null,
    builtAt: builtAt || null,
    webAsset: webAsset || null,
    releaseDir: dir || null,
  };
}

export function healthPayload(opts = {}) {
  const info = resolveRuntimeInfo(opts);
  const payload = { ok: true, service: "facet" };
  if (info.buildSha) payload.buildSha = info.buildSha;
  if (info.builtAt) payload.builtAt = info.builtAt;
  if (info.webAsset) payload.webAsset = info.webAsset;
  return payload;
}