#!/usr/bin/env node
// 为 FACET Windows 安装包准备万星词元本地直装依赖：
//   resources/ciyuan/win32-x64/sub2api.exe
//   resources/ciyuan/win32-x64/redis/redis-server.exe（及同目录 DLL）
//
// 只在打包/开发机执行；产物目录 resources/ciyuan 已被 .gitignore 忽略，
// 不进仓库。Windows 用户安装 FACET 后直接复用这里面的二进制。
//
// 用法：
//   node scripts/prepare-ciyuan-win32.mjs [--sub2api-repo ../sub2api] [--out resources/ciyuan/win32-x64]
//   node scripts/prepare-ciyuan-win32.mjs --skip-sub2api   # 只准备 Redis
//   node scripts/prepare-ciyuan-win32.mjs --skip-redis     # 只准备 sub2api.exe

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REDIS_WIN_VERSION = "8.12.2";
export const REDIS_WIN_URL =
  `https://github.com/redis-windows/redis-windows/releases/download/${REDIS_WIN_VERSION}/Redis-${REDIS_WIN_VERSION}-Windows-x64-msys2.zip`;
export const REDIS_WIN_SHA256 = "885bbe7c561448d65b7330a74b173a215a9003ef6299eaf765d6e0f9f775c16a";

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", ...opts });
}

function parseArgs(argv) {
  const out = {
    repo: path.resolve(ROOT, "..", "sub2api"),
    outDir: path.join(ROOT, "resources", "ciyuan", "win32-x64"),
    skipSub2api: false,
    skipRedis: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--sub2api-repo") out.repo = path.resolve(argv[++i]);
    else if (a === "--out") out.outDir = path.resolve(argv[++i]);
    else if (a === "--skip-sub2api") out.skipSub2api = true;
    else if (a === "--skip-redis") out.skipRedis = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

export function buildWindowsSub2api({ repoDir, outDir, runFn = run, env = process.env } = {}) {
  const backend = path.join(repoDir, "backend");
  if (!fs.existsSync(path.join(backend, "go.mod"))) throw new Error(`sub2api 仓库无效：${repoDir}`);
  const dist = path.join(backend, "internal", "web", "dist", "index.html");
  if (!fs.existsSync(dist)) {
    throw new Error(`缺少前端构建产物 ${dist}；先执行 pnpm --dir frontend install && pnpm --dir frontend run build`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const exe = path.join(outDir, "sub2api.exe");
  const res = runFn("go", ["build", "-tags", "embed", "-trimpath", "-ldflags", "-s -w", "-o", exe, "./cmd/server"], {
    cwd: backend,
    env: { ...env, GOOS: "windows", GOARCH: "amd64", CGO_ENABLED: "0" },
    timeout: 900000,
  });
  if (res.status !== 0) throw new Error(`go build sub2api.exe 失败：${(res.stderr || res.stdout || res.error || "").slice(-800)}`);
  if (!fs.existsSync(exe)) throw new Error(`go build 未产出 ${exe}`);
  return { exe, bytes: fs.statSync(exe).size };
}

export function copyWindowsPricingFallback({ repoDir, outDir } = {}) {
  const src = path.join(repoDir, "backend", "resources", "model-pricing", "model_prices_and_context_window.json");
  if (!fs.existsSync(src)) throw new Error(`缺少 sub2api 内置回退定价文件 ${src}`);
  fs.mkdirSync(outDir, { recursive: true });
  const dest = path.join(outDir, "model_pricing.json");
  fs.copyFileSync(src, dest);
  return { file: dest, bytes: fs.statSync(dest).size };
}

export function prepareRedisWindows({ outDir, runFn = run, env = process.env } = {}) {
  const redisDir = path.join(outDir, "redis");
  const exe = path.join(redisDir, "redis-server.exe");
  if (fs.existsSync(exe)) return { dir: redisDir, exe, cached: true };
  const cacheDir = path.join(outDir, ".cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const zip = path.join(cacheDir, `Redis-${REDIS_WIN_VERSION}-Windows-x64-msys2.zip`);
  if (!fs.existsSync(zip)) {
    const dl = runFn("curl", ["-fsSL", "-o", zip, REDIS_WIN_URL], { env, timeout: 300000 });
    if (dl.status !== 0) throw new Error(`下载 Redis Windows 包失败：${(dl.stderr || dl.stdout || dl.error || "").slice(-400)}`);
  }
  const buf = fs.readFileSync(zip);
  const sha = crypto.createHash("sha256").update(buf).digest("hex");
  if (sha !== REDIS_WIN_SHA256) {
    throw new Error(`Redis Windows 包 sha256 不匹配：期望 ${REDIS_WIN_SHA256}，实际 ${sha}`);
  }
  const extractDir = path.join(cacheDir, "extract");
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  let un = runFn("unzip", ["-q", zip, "-d", extractDir], { env, timeout: 120000 });
  if (un.error || un.status !== 0) {
    // Windows runner 若没有 unzip，用系统自带 PowerShell Expand-Archive 兜底。
    const ps = runFn("powershell", [
      "-NoProfile",
      "-Command",
      `Expand-Archive -Force -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}'`,
    ], { env, timeout: 180000 });
    if (ps.status === 0) un = ps;
  }
  if (un.status !== 0) throw new Error(`解压 Redis Windows 包失败：${(un.stderr || un.stdout || un.error || "").slice(-400)}`);
  const top = fs.readdirSync(extractDir, { withFileTypes: true }).find((entry) => entry.isDirectory());
  if (!top) throw new Error("Redis Windows 包为空");
  const src = path.join(extractDir, top.name);
  fs.rmSync(redisDir, { recursive: true, force: true });
  fs.mkdirSync(redisDir, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    fs.cpSync(path.join(src, name), path.join(redisDir, name), { recursive: true });
  }
  fs.writeFileSync(
    path.join(redisDir, "NOTICE-ciyuan.txt"),
    [
      `Redis for Windows ${REDIS_WIN_VERSION} (msys2 build)`,
      `Source: https://github.com/redis-windows/redis-windows/releases/tag/${REDIS_WIN_VERSION}`,
      `Archive: ${REDIS_WIN_URL}`,
      `Sha256: ${REDIS_WIN_SHA256}`,
      "Bundled unmodified for FACET local deployment; see repository/license notices inside this directory.",
      "",
    ].join("\n"),
  );
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.rmSync(zip, { force: true });
  if (!fs.existsSync(exe)) throw new Error(`解压后未找到 ${exe}`);
  return { dir: redisDir, exe, cached: false, sha256: REDIS_WIN_SHA256 };
}

export function prepareCiyuanWin32Deps(opts) {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const result = { outDir: opts.outDir, sub2api: null, pricing: null, redis: null };
  if (!opts.skipSub2api) {
    result.sub2api = buildWindowsSub2api({ repoDir: opts.repo, outDir: opts.outDir });
    result.pricing = copyWindowsPricingFallback({ repoDir: opts.repo, outDir: opts.outDir });
  }
  if (!opts.skipRedis) result.redis = prepareRedisWindows({ outDir: opts.outDir });
  return result;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (opts.help) {
    console.log("用法：node scripts/prepare-ciyuan-win32.mjs [--sub2api-repo <dir>] [--out <dir>] [--skip-sub2api] [--skip-redis]");
    return;
  }
  const res = prepareCiyuanWin32Deps(opts);
  console.log(JSON.stringify(res, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}