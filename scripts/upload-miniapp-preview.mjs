#!/usr/bin/env node
// ── Mini-program trial (体验版) upload ───────────────────────────────────────
//
// Pushes the built weapp to WeChat's 体验版 lane via miniprogram-ci
// (openspec: ship-miniprogram-inside-wechat-limit 4.1/4.2). Honest about
// prerequisites: missing WX_APPID / WX_UPLOAD_PRIVATE_KEY prints a
// `::notice::SKIPPED` + job-summary "未上传" and exits 0 (a missing secret is not
// a code failure — but it is NEVER a green "preview ready"). A real upload that
// fails exits 1. The uploaded artifact is a DEV version; selecting the 体验版 is a
// backend one-click step (see docs/miniapp-release-preview.md).
//
//   WX_APPID=... WX_UPLOAD_PRIVATE_KEY=... node scripts/upload-miniapp-preview.mjs
//   node scripts/upload-miniapp-preview.mjs --dry-run   # stage only, no network
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MINIAPP = path.join(ROOT, "miniapp");
const DIST = path.join(MINIAPP, "dist");
const DRY = process.argv.includes("--dry-run");

const appid = process.env.WX_APPID;
const privateKey = process.env.WX_UPLOAD_PRIVATE_KEY;

function summary(line) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) {
    try {
      appendFileSync(file, `${line}\n`);
    } catch {
      /* summary is best-effort */
    }
  }
}

function skip(reason) {
  console.log(`::notice::SKIPPED: 体验版 upload — ${reason}`);
  summary(`## 体验版 upload — SKIPPED\n\n**未上传体验版**：${reason}。`);
  console.log(`[upload] skipped: ${reason}`);
  process.exit(0);
}

const missing = [];
if (!appid) missing.push("WX_APPID (变量)");
if (!privateKey) missing.push("WX_UPLOAD_PRIVATE_KEY (secret)");
if (missing.length) skip(`缺 ${missing.join(" / ")}（见 docs/miniapp-release-preview.md）`);

if (!existsSync(path.join(DIST, "app.json"))) {
  console.error(`[upload] no build artifact at ${DIST}/app.json — run the build first`);
  process.exit(1);
}

// Stage a self-contained project dir: miniprogram-ci needs the dist plus a
// project.config.json carrying the appid. The private key is written 0600 to a
// temp file and removed after — it never lands in the repo.
const stage = mkdtempSync(path.join(tmpdir(), "mp-preview-"));
cpSync(DIST, stage, { recursive: true });
writeFileSync(
  path.join(stage, "project.config.json"),
  `${JSON.stringify({ appid, projectname: "platform-miniapp", setting: { es6: true, minified: true } }, null, 2)}\n`,
);
const keyFile = path.join(mkdtempSync(path.join(tmpdir(), "mp-key-")), "private.key");
writeFileSync(keyFile, privateKey, { mode: 0o600 });

const version = process.env.WX_VERSION || process.env.GITHUB_SHA?.slice(0, 8) || "0.0.0";

if (DRY) {
  console.log(`[upload] --dry-run: staged project at ${stage} (appid=${appid}, version=${version}); no network`);
  process.exit(0);
}

console.log(`[upload] uploading 体验版 (appid=${appid}, version=${version}) via miniprogram-ci…`);
try {
  execFileSync(
    "npx",
    [
      "--yes",
      "miniprogram-ci",
      "upload",
      "--project",
      stage,
      "--pp",
      keyFile,
      "--appid",
      appid,
      "--version",
      version,
      "--desc",
      `CI ${version}`,
    ],
    { cwd: ROOT, stdio: "inherit" },
  );
  summary(`## 体验版 upload — done\n\nUploaded version ${version}. 体验版 is selected one-click in the WeChat backend.`);
  console.log("[upload] ✓ uploaded — 体验版 selection is a backend step");
} catch (e) {
  console.error(`[upload] ✗ upload failed: ${e?.message || e}`);
  summary(`## 体验版 upload — FAILED\n\n\`\`\`\n${(e?.message || e).slice(0, 500)}\n\`\`\``);
  process.exit(1);
}
