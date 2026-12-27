#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --check-decl (bare run exits 2, never green)
// yongyi-memory 故事场景判据（openspec: yongyi-memory-story-evidence-batch1）。
// --check-decl 判「声明↔探针」对称：acceptance.yaml 声明的场景集合必须与下方 CHECKS 的键集合逐一相等，
// 否则场景改名/漏登记时声明仍 valid、探针却再也跑不到（判据链断在声明与实现之间）。
// 集合对称还不够：每条声明的 target/kind/expect 必须等于本探针的规范判据——否则把 target 改成
// `true`/别的命令时集合照样对称，gate 会去跑一条不判事的命令（声明绿、判据空）。
//
// 判据不是「源码含某串」：每个场景真跑 fd-memory 编译产物上的 node --test（真 PG，
// 失败即 rc=1）与本仓可执行函数/测试；本仓锚只做最小代码面印证（忽略注释行）。
// fd-memory 钉版 sha（FD_PINNED_SHA）——同级检出不是钉版时，按钉版从该检出 `git archive`
// 出干净快照（复用其 node_modules 并重 build），不拿脏工作树或旧编译产物充 pass。
// 缺检出 / 钉版不在检出历史里 / dist 落后于 src / 无内置 node:sqlite（需 ≥22.5）/
// 找不到可写本地 PG → rc=2 unknown，不记绿。
// 退出码：0=pass｜1=fail（具名）｜2=unknown（前置缺失，判不出）
//
// 负例对照（判据能红的实证，2026-12-22 本机实测，不在 CI 里跑）：
//   --story us-ym-cross-session --scenario Z9        → rc=2 `unknown scenario`（不存在的场景不会静默绿）
//   --check-decl --decl <删掉 handoff-closure.A2 的副本> → rc=1 `探针有实现但未声明（gate 永不执行）`
//   声明侧 validateAcceptanceDecl：scenario→A9 → ACCEPTANCE_SCENARIO_UNKNOWN；story→us-ym-ghost → ACCEPTANCE_STORY_UNKNOWN
// 负例对照（文本↔真面，2026-12-23 本机实测）：YM_BLUEPRINT=<把 handoff-closure.A1 的 claimed 改成 accepted 的副本>
//   → rc=1 `蓝图点名 [accepted,...]，memory_overview 实报 [cancelled,claimed,...]`；A2 同理点名 accepted 即红。
// 复跑：见 openspec/changes/archive/2026-12-24-yongyi-memory-story-evidence-batch1/tasks.md 1.1 验证行
//   （batch1 已归档：--check-decl 不带 --decl 时，活跃目录找不到会到 archive/*-yongyi-memory-story-evidence-batch1/ 找）。
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load as loadYaml } from "js-yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD_ROOT = path.resolve(process.env.FD_MEMORY_DIR || path.join(ROOT, "..", "fd-memory"));
const FD_PINNED_SHA = "8b85d857f102445f349e42eb11e386f8f8410d63";
let FD = FD_ROOT;
let FD_PG_URL = process.env.FD_MEMORY_PG_URL || null;
let fdResolved = null;
const SPAWN_ENV = {
  ...process.env,
  PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:${process.env.PATH ?? ""}`,
};
if (FD_PG_URL) SPAWN_ENV.FD_MEMORY_PG_URL = FD_PG_URL;

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
const wantDeclCheck = process.argv.includes("--check-decl");
if ((!story || !scenario) && !wantDeclCheck) {
  console.error("usage: node scripts/test-yongyi-memory-stories.mjs --story <id> --scenario <id>\n       node scripts/test-yongyi-memory-stories.mjs --check-decl [--decl <acceptance.yaml>]");
  process.exit(2);
}
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const unknown = (msg) => { console.error(`unknown ${story}.${scenario}: ${msg}`); process.exit(2); };

const repo = (p) => {
  try { return readFileSync(path.join(ROOT, p), "utf8"); }
  catch (e) { fail(`本仓锚不可读 ${p}: ${e?.code ?? e}`); }
};
/** 代码锚：按行匹配且忽略整行注释（注释里的串不能把探针判绿）。 */
const codeHas = (text, needle, label) => {
  const hit = text.split("\n").some((l) => {
    const t = l.trim();
    return t && !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*") && l.includes(needle);
  });
  if (!hit) fail(`${label} 缺代码锚「${needle}」——能力声明/实现已不在`);
};

/**
 * 蓝图某故事某场景的 then 原文。文本↔真面判据的「文本侧」：
 * 故事宣称总览报哪几个字段，就只认那几个名字——真面改名（claimed→accepted）
 * 而文本不跟着改时，集合对不上即红；反过来文本写了真面没有的名字也红。
 * YM_BLUEPRINT 可指向临时副本，用于负例对照，不碰被跟踪的蓝图。
 */
function blueprintThen(storyId, scenarioId) {
  const p = process.env.YM_BLUEPRINT
    ? path.resolve(process.env.YM_BLUEPRINT)
    : path.join(ROOT, "product-blueprints/yongyi-memory.yaml");
  let doc;
  try { doc = loadYaml(readFileSync(p, "utf8")); }
  catch (e) { fail(`蓝图不可读/不可解析 ${p}: ${e?.code ?? e?.message ?? e}`); }
  const story = (doc?.user_stories ?? []).find((s) => s?.id === storyId);
  if (!story) fail(`蓝图缺故事 ${storyId}（${p}）`);
  const scene = (story.acceptance ?? []).find((a) => a?.id === scenarioId);
  if (!scene) fail(`蓝图故事 ${storyId} 缺场景 ${scenarioId}（${p}）`);
  const then = String(scene.then ?? "");
  if (!then.trim()) fail(`蓝图 ${storyId}.${scenarioId} 的 then 为空（${p}）`);
  return then;
}

/** then 文本里点名的字段（只认给定命名集，不把散文当字段）。 */
function fieldsNamedIn(text, universe) {
  return universe.filter((f) => new RegExp(`(^|[^A-Za-z0-9_])${f}([^A-Za-z0-9_]|$)`).test(text)).sort();
}

/**
 * PG 前置：显式 FD_MEMORY_PG_URL 必须真连得上（连不上 → unknown，不换库）；
 * 未显式给时按候选表发现一个可写的真 PG（建/删一次临时 schema 验证）。
 * 候选：本机 Homebrew 的 5432 + `whoami`（macOS 多半 peer/trust），再用
 * FD_MEMORY_PG_DATABASE / PG* 环境变量拼 URL。探不到 → unknown。
 */
function probePg(url) {
  try {
    const { Client } = createRequire(path.join(FD_ROOT, "package.json"))("pg");
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 2500 });
    const name = `ym_probe_${process.pid}_${Date.now().toString(36)}`;
    return (async () => {
      try {
        await client.connect();
        await client.query(`CREATE SCHEMA "${name}"`);
        await client.query(`DROP SCHEMA "${name}" CASCADE`);
        return true;
      } catch { return false; }
      finally { try { await client.end(); } catch { /* ignore */ } }
    })();
  } catch { return Promise.resolve(false); }
}

async function resolvePgUrl() {
  if (FD_PG_URL) {
    if (await probePg(FD_PG_URL)) return FD_PG_URL;
    unknown(`FD_MEMORY_PG_URL 指向的 PG 连不上（${FD_PG_URL}）：不拿别的库充数，不记绿`);
  }
  const user = process.env.PGUSER || safeUser();
  const db = process.env.FD_MEMORY_PG_DATABASE || process.env.PGDATABASE || "fd_memory";
  const host = process.env.PGHOST || "127.0.0.1";
  const port = process.env.PGPORT || "5432";
  const candidates = [
    `postgresql://${encodeURIComponent(user)}@${host}:${port}/${db}`,
    `postgresql://${encodeURIComponent(user)}@${host}:${port}/postgres`,
  ];
  for (const url of candidates) {
    if (await probePg(url)) {
      FD_PG_URL = url;
      SPAWN_ENV.FD_MEMORY_PG_URL = url;
      return FD_PG_URL;
    }
  }
  unknown(`找不到可写本地 PG（试过 ${candidates.join(" / ")}）：起一个真 Postgres 或设 FD_MEMORY_PG_URL，不记绿`);
}

function safeUser() {
  try { return userInfo().username; } catch { return "postgres"; }
}

/** 在 dir 里跑 git（钉版快照与祖先判定都用它）。 */
function gitIn(dir, args, opts = {}) {
  return spawnSync("git", ["-C", dir, ...args], { env: SPAWN_ENV, encoding: "utf8", timeout: opts.timeout ?? 120000, ...opts });
}

/**
 * 同级检出不是钉版时，把钉版 commit 从该检出 `git archive` 成干净快照：
 * archive 只含提交内容（工作树未提交改动不会混入），node_modules 从检出复用
 * （deps 必须与钉版 package.json 一致），再在快照里重 build —— 判据跑的仍是钉版源码，
 * 不是别人正在改的工作树，也不是旧 dist。
 */
function materializePinnedFd() {
  if (fdResolved) return fdResolved;
  // 同级检出恰好就是钉版且干净、dist 已构建：直接用，不复制。
  if (
    readGitHeadSha(FD_ROOT) === FD_PINNED_SHA &&
    fdWorktreeDirty() === false &&
    existsSync(path.join(FD_ROOT, "dist", "test", "core.test.js")) &&
    newestMtime(path.join(FD_ROOT, "src"), ".ts") <= newestMtime(path.join(FD_ROOT, "dist"), ".js")
  ) {
    FD = FD_ROOT;
    fdResolved = FD_ROOT;
    return fdResolved;
  }
  if (!existsSync(FD_ROOT)) unknown(`fd-memory 未检出（${FD_ROOT}）：钉版 ${FD_PINNED_SHA} 无从取证；请同级检出 fd-memory`);
  if (!readGitHeadSha(FD_ROOT)) unknown(`fd-memory 不是 git 检出（${FD_ROOT}）：无法核对钉版 ${FD_PINNED_SHA}`);
  const hasPin = gitIn(FD_ROOT, ["cat-file", "-e", `${FD_PINNED_SHA}^{commit}`]);
  if (hasPin.status !== 0) unknown(`fd-memory 检出（${FD_ROOT}）历史里没有钉版 ${FD_PINNED_SHA}：先 fetch 该提交`);
  const parent = process.env.FD_MEMORY_PINNED_CACHE || path.join(tmpdir(), "fd-memory-pinned");
  const finalDir = path.join(parent, `fd-memory-${FD_PINNED_SHA.slice(0, 12)}`);
  const readyMarker = path.join(finalDir, ".probe-ready");
  if (existsSync(readyMarker)) { FD = finalDir; fdResolved = finalDir; return fdResolved; }
  try { mkdirSync(parent, { recursive: true }); } catch (e) { unknown(`钉版快照目录不可建（${parent}）：${e?.code ?? e}`); }
  const stage = mkdtempSync(path.join(parent, ".stage-"));
  try {
    // 二进制 tar：encoding 必须是 buffer，否则 UTF-8 解码会把归档截断（实测缺 src/、tsconfig）。
    const arch = gitIn(FD_ROOT, ["archive", "--format=tar", FD_PINNED_SHA], { encoding: "buffer", timeout: 180000, maxBuffer: 256 * 1024 * 1024 });
    if (arch.status !== 0) unknown(`git archive 钉版 ${FD_PINNED_SHA} 失败：${String(arch.stderr ?? "").slice(0, 200)}`);
    const untar = spawnSync("tar", ["-x", "-C", stage], { input: arch.stdout, env: SPAWN_ENV, timeout: 180000, maxBuffer: 256 * 1024 * 1024 });
    if (untar.status !== 0) unknown(`解包钉版快照失败：${String(untar.stderr ?? "").slice(0, 200)}`);
    const deps = spawnSync("node", ["-e", [
      "const fs=require('node:fs');",
      "const a=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));",
      "const b=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));",
      "const same=(x,y)=>JSON.stringify(x??{}).replace(/\\s+/g,'')===JSON.stringify(y??{}).replace(/\\s+/g,'');",
      "process.exit(same(a.dependencies,b.dependencies)&&same(a.devDependencies,b.devDependencies)?0:1);",
    ].join(""), path.join(FD_ROOT, "package.json"), path.join(stage, "package.json")], { env: SPAWN_ENV, encoding: "utf8", timeout: 20000 });
    if (deps.status !== 0) unknown(`钉版 ${FD_PINNED_SHA.slice(0, 9)} 的依赖声明与检出（${FD_ROOT}）不同：不能复用 node_modules，先单独检出钉版并 npm ci`);
    const nm = path.join(FD_ROOT, "node_modules");
    if (!existsSync(nm)) unknown(`fd-memory 检出（${FD_ROOT}）没有 node_modules：先在钉版检出上 npm ci + npm run build`);
    symlinkSync(nm, path.join(stage, "node_modules"), "dir");
    const build = spawnSync("npm", ["run", "build"], { cwd: stage, env: SPAWN_ENV, encoding: "utf8", timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
    if (build.status !== 0) unknown(`钉版快照 npm run build 失败：${String(build.stderr ?? build.stdout ?? "").slice(-400)}`);
    if (!existsSync(path.join(stage, "dist", "test", "core.test.js"))) unknown(`钉版快照 build 后缺 dist/test/core.test.js`);
    writeFileSync(path.join(stage, ".probe-ready"), `${FD_PINNED_SHA}\n`);
    try { renameSync(stage, finalDir); }
    catch (e) {
      if (!existsSync(readyMarker)) unknown(`钉版快照落位失败（${finalDir}）：${e?.code ?? e}`);
      try { rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* ignore */ }
    }
  } catch (e) {
    try { rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* ignore */ }
    unknown(`钉版快照准备失败：${e?.message ?? e}`);
  }
  FD = finalDir;
  fdResolved = finalDir;
  return fdResolved;
}

/** 钉版快照的内容判定：有 ready 标记且 dist/test 齐即视为已构建。 */
function fdDistReady(dir) {
  return existsSync(path.join(dir, ".probe-ready")) && existsSync(path.join(dir, "dist", "test", "core.test.js"));
}

function readPinMarker(dir) {
  try {
    const p = path.join(dir, ".probe-ready");
    if (!existsSync(p)) return null;
    const sha = readFileSync(p, "utf8").trim();
    return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  } catch { return null; }
}

/** 读某个 git 检出的 HEAD sha（直接读 .git，不依赖 PATH 里有 git）。 */
function readGitHeadSha(dir) {
  try {
    let gitDir = path.join(dir, ".git");
    if (!existsSync(gitDir)) return null;
    if (statSync(gitDir).isFile()) {
      const line = readFileSync(gitDir, "utf8").trim();
      if (!line.startsWith("gitdir:")) return null;
      gitDir = path.resolve(dir, line.slice("gitdir:".length).trim());
    }
    const head = readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    if (!head.startsWith("ref:")) return head || null;
    const ref = head.slice("ref:".length).trim();
    const refFile = path.join(gitDir, ref);
    if (existsSync(refFile)) return readFileSync(refFile, "utf8").trim();
    const packed = path.join(gitDir, "packed-refs");
    if (existsSync(packed)) {
      for (const line of readFileSync(packed, "utf8").split("\n")) {
        const m = /^([0-9a-f]{40})\s+(.+)$/.exec(line.trim());
        if (m && m[2] === ref) return m[1];
      }
    }
    return null;
  } catch { return null; }
}

function newestMtime(dir, ext) {
  if (!existsSync(dir)) return 0;
  let newest = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const p = path.join(cur, entry.name);
      if (entry.isDirectory()) stack.push(p);
      else if (entry.name.endsWith(ext)) newest = Math.max(newest, statSync(p).mtimeMs);
    }
  }
  return newest;
}

/** fd-memory 依赖内置 node:sqlite（Node ≥22.5）；低版本下 dist 加载即崩，属前置缺失记 unknown 不记红。 */
function nodeHasSqlite() {
  const [major, minor] = String(process.versions.node).split(".").map(Number);
  return major > 22 || (major === 22 && minor >= 5);
}

async function fdReady(why) {
  if (!nodeHasSqlite()) unknown(`当前 Node ${process.version}（${process.execPath}）无内置 node:sqlite（需 ≥22.5），fd-memory 编译产物无法加载：换 Node ≥22.5 再跑，不记绿`);
  materializePinnedFd();
  // 钉版快照不是 git 检出，它的身份来自 build 时写入的 .probe-ready（记录钉版 sha）。
  const sha = readGitHeadSha(FD) ?? readPinMarker(FD);
  if (!sha) unknown(`fd-memory 不是 git 检出（${FD}）：无法核对钉版 ${FD_PINNED_SHA}`);
  if (sha !== FD_PINNED_SHA) unknown(`fd-memory HEAD ${sha} ≠ 探针钉版 ${FD_PINNED_SHA}（${why}）：先复核实现再更新钉版`);
  if (!fdDistReady(FD)) {
    if (fdWorktreeDirty()) unknown(`fd-memory 工作树有未提交改动（${why}）：钉版执行拒绝脏构建，先清理或提交后重 build`);
    if (!existsSync(path.join(FD, "dist"))) unknown(`fd-memory dist 未构建（${why}）：先 npm run build`);
  }
  const srcM = newestMtime(path.join(FD, "src"), ".ts");
  const distM = newestMtime(path.join(FD, "dist"), ".js");
  if (srcM && distM && srcM > distM) unknown(`fd-memory dist 落后于 src（${why}）：先 npm run build，不拿旧编译产物充数`);
  await resolvePgUrl();
}

const fdFile = async (rel, why) => {
  await fdReady(why);
  const p = path.join(FD, rel);
  if (!existsSync(p)) fail(`fd-memory 锚文件缺 ${rel}（${why}）`);
  return readFileSync(p, "utf8");
};

function statOf(combined, key) {
  const m = new RegExp(`(?:ℹ|#)\\s*${key}\\s+(\\d+)`).exec(combined);
  return m ? Number(m[1]) : null;
}

function judgeTestRun(res, { label, expectName, expectNames, minPass = 1 }) {
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  if (res.error) unknown(`${label} 无法执行：${res.error.code ?? ""} ${res.error.message ?? res.error}`);
  const pass = statOf(combined, "pass");
  const failN = statOf(combined, "fail");
  const skipped = statOf(combined, "skipped");
  if (res.status !== 0) {
    if (/FD_MEMORY_PG_URL 未设置|ECONNREFUSED|connect ECONNREFUSED|Could not connect|password authentication failed|database .* does not exist/i.test(combined)) {
      unknown(`${label} 前置 PG 不可用（${FD_PG_URL}）：不记绿`);
    }
    const failedNames = combined.split("\n").filter((l) => /^\s*✖/.test(l)).slice(0, 4).map((s) => s.trim()).join("; ");
    fail(`${label} 红（rc=${res.status}）：${failedNames || "见 stderr"}`);
  }
  for (const name of [expectName, ...(expectNames ?? [])].filter(Boolean)) {
    if (!combined.includes(name)) {
      fail(`${label} 未跑到用例「${name}」——pattern 匹配 0 条不算绿`);
    }
  }
  if ((failN ?? 0) > 0) fail(`${label} 有 ${failN} 条用例失败`);
  if ((skipped ?? 0) > 0) unknown(`${label} 有 ${skipped} 条用例被 skip——判不出，不记绿`);
  if (!pass || pass < minPass) fail(`${label} 通过用例不足（pass=${pass ?? 0}，要求 ≥${minPass}）`);
  return { pass, fail: failN ?? 0 };
}

function spawnNodeTest(cwd, files, { pattern, timeout } = {}) {
  const args = ["--test"];
  if (pattern) args.push(`--test-name-pattern=${pattern}`);
  args.push(...files);
  return spawnSync(process.execPath, args, {
    cwd,
    env: SPAWN_ENV,
    encoding: "utf8",
    timeout: timeout ?? 180000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** 真跑 fd-memory 编译产物里的指定单测（真 PG；钉版校验后执行）。 */
async function fdTest(file, { pattern, expectName, expectNames, minPass, why, timeout } = {}) {
  await fdReady(why);
  const rel = path.posix.join("dist", "test", file);
  if (!existsSync(path.join(FD, rel))) unknown(`fd-memory 测试产物缺 ${rel}（${why}）：先 npm run build`);
  const res = spawnNodeTest(FD, [rel], { pattern, timeout });
  const out = judgeTestRun(res, { label: `fd-memory ${file}（${why}）`, expectName, expectNames, minPass });
  return `${file}÷${out.pass} pass`;
}

/** 真跑本仓 node --test。 */
function repoTest(file, { pattern, expectName, expectNames, minPass, why, timeout } = {}) {
  if (!existsSync(path.join(ROOT, file))) fail(`本仓测试缺位 ${file}（${why}）`);
  const res = spawnNodeTest(ROOT, [file], { pattern, timeout });
  const out = judgeTestRun(res, { label: `本仓 ${file}（${why}）`, expectName, expectNames, minPass });
  return `${file}÷${out.pass} pass`;
}

async function importFd(rel, why) {
  await fdReady(why);
  const p = path.join(FD, rel);
  if (!existsSync(p)) unknown(`fd-memory 模块缺 ${rel}（${why}）：先 npm run build`);
  try { return await import(pathToFileURL(p).href); }
  catch (e) { unknown(`fd-memory 模块加载失败 ${rel}（${why}）：${e?.message ?? e}`); }
}

async function importRepo(rel, why) {
  const p = path.join(ROOT, rel);
  if (!existsSync(p)) fail(`本仓模块缺 ${rel}（${why}）`);
  try { return await import(pathToFileURL(p).href); }
  catch (e) { fail(`本仓模块加载失败 ${rel}（${why}）：${e?.message ?? e}`); }
}

const expect = (cond, msg) => { if (!cond) fail(msg); };

/** fd-memory 工作树有未提交改动时即使 HEAD sha 相同也不是钉版内容；无 git 可判时返回 null（不误伤）。 */
function fdWorktreeDirty() {
  const res = spawnSync("git", ["-C", FD, "status", "--porcelain"], { env: SPAWN_ENV, encoding: "utf8", timeout: 15000 });
  if (res.error || res.status !== 0) return null;
  return String(res.stdout ?? "").split("\n").some((l) => l.trim() !== "");
}

/** 回收本次探针在 PG 里建的 schema（每个 mkdtemp dataDir 一个 schema，不回收会无限累积）。 */
async function dropPgSchema(schema) {
  if (!schema) return;
  try {
    const { createRequire } = await import("node:module");
    const reqFd = createRequire(path.join(FD, "package.json"));
    const { Client } = reqFd("pg");
    const client = new Client({ connectionString: FD_PG_URL });
    await client.connect();
    try {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await client.end();
    }
  } catch { /* 清理解耦：回收失败不改判据结论 */ }
}

/**
 * 真令牌 + 真 StoreRoot(PG) + 真 MCP 工具面（fd-memory 编译产物，grant 表逐调用判权）。
 * 场景判据走运行时的 TokenStore.mint/revokeGrant + buildTools handler，而不是本仓里
 * 没人调用的纯函数——写闸是否生效由真实 tool handler 的 isError/error 码判。
 */
async function withRuntimePack(pack, why, fn) {
  const { TokenStore, namespaceParts } = await importFd("dist/auth.js", why);
  const { StoreRoot, rootSchemaName } = await importFd("dist/store.js", why);
  const { buildTools } = await importFd("dist/mcp.js", why);
  if (!process.env.FD_MEMORY_PG_URL) process.env.FD_MEMORY_PG_URL = FD_PG_URL;
  const data = mkdtempSync(path.join(tmpdir(), "ym-rt-"));
  let root;
  let schema = null;
  try {
    const store = new TokenStore(path.join(data, "tokens.db"), "probe-pepper");
    const rootKey = namespaceParts(`d/${pack}/probe`).rootKey;
    schema = rootSchemaName(data, rootKey);
    root = new StoreRoot(data, rootKey);
    const member = (agent) => {
      const minted = store.mint("deployment", `d/${pack}/${agent}`);
      const scope = store.verify(minted.token);
      const tools = buildTools(scope, root, { allows: (n, m) => store.allows(scope.tokenId, n, m) });
      const call = (name, args = {}) => {
        const tool = tools.find((t) => t.name === name);
        if (!tool) fail(`${why}: fd-memory 工具面缺 ${name}`);
        const out = tool.handler(args);
        const raw = out?.content?.[0]?.text ?? "";
        let body = raw;
        try { body = JSON.parse(raw); } catch { /* 非 JSON 文本 */ }
        return { isError: out?.isError === true, body };
      };
      return { agent, tokenId: scope.tokenId, call };
    };
    return await fn({ store, root, member });
  } catch (err) {
    const msg = String(err?.message ?? err);
    if (/FD_MEMORY_PG_URL|ECONNREFUSED|Could not connect|password authentication failed|database .* does not exist|ENOTFOUND/i.test(msg)) {
      unknown(`${why}: 前置 PG 不可用（${FD_PG_URL}）：${msg}`);
    }
    throw err;
  } finally {
    try { root?.db?.close?.(); } catch { /* ignore */ }
    await dropPgSchema(schema);
    try { rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* ignore */ }
  }
}

const CHECKS = {
  // 1. 跨会话召回：目录声明召回工具 + fd-memory 真测 member 读面 + memory_query 逐条 source+路径真跑。
  "us-ym-cross-session.A1": async () => {
    const catalog = JSON.parse(repo("market-catalog.json"));
    const mem = (catalog.mcpServers ?? []).find((s) => s?.name === "fd-memory");
    if (!mem) fail("market-catalog 缺 fd-memory 条目（永忆故事对象不在册）");
    const blob = JSON.stringify(mem);
    for (const tool of ["query/recent/read_page/overview/handoff_list/write_page/handoff_begin"]) {
      if (!blob.includes(tool)) fail(`market-catalog fd-memory 描述缺工具面「${tool}」`);
    }
    if (!blob.includes("yongyi token mint")) fail("market-catalog fd-memory 缺令牌签发入口「yongyi token mint」");
    const mcp = await fdFile("src/mcp.ts", "memory_query 来源标注");
    codeHas(mcp, "source: sourceOf(row.project)", "memory_query 返回体来源字段");
    const t = await fdTest("core.test.js", {
      pattern: "mcp v2: member reads own\\+shared union with source",
      expectName: "mcp v2: member reads own+shared union with source",
      why: "跨会话召回逐条 source 真测",
    });
    const rt = await withRuntimePack("tide-coding-roles", "memory_query 逐条 source+页路径", async ({ member }) => {
      const a = member("agentA");
      const b = member("agentB");
      const own = a.call("memory_write_page", { title: "结论", body: "跨会话结论 unique-alpha-note" });
      expect(own.isError === false && own.body.source === "own", `own 写入应成功且 source=own，实测 ${JSON.stringify(own.body)}`);
      const shared = a.call("memory_write_page", { title: "共享结论", body: "跨会话共享 unique-beta-note", target: "shared" });
      expect(shared.isError === false && shared.body.source === "shared", `shared 写入应成功且 source=shared，实测 ${JSON.stringify(shared.body)}`);
      const qOwn = a.call("memory_query", { q: "unique-alpha-note" });
      expect(qOwn.isError === false && qOwn.body.results.length === 1, `memory_query 应召回 own 结论，实测 ${JSON.stringify(qOwn.body.results)}`);
      expect(qOwn.body.results[0].source === "own" && String(qOwn.body.results[0].path).startsWith("agentA/"), `memory_query 结果应带 source=own 与页路径，实测 ${JSON.stringify(qOwn.body.results[0])}`);
      const qShared = a.call("memory_query", { q: "unique-beta-note" });
      expect(qShared.body.results.some((r) => r.source === "shared" && String(r.path).startsWith("shared/")), `memory_query 共享结论应带 source=shared 与页路径，实测 ${JSON.stringify(qShared.body.results)}`);
      const qSibling = b.call("memory_query", { q: "unique-alpha-note" });
      expect(qSibling.isError === false && qSibling.body.results.length === 0, `兄弟令牌不应召回别人私有页，实测 ${JSON.stringify(qSibling.body.results)}`);
      return "memory_query 逐条带 source+路径（own/shared），兄弟不可见";
    });
    return `market-catalog 在册 + memory_query 来源字段 + fd-memory 真跑（${t}；runtime: ${rt}）`;
  },
  // 2. 更正后的版本：退役页不进现行读面（真测）+ as_of 旧版标注（真测）。
  "us-ym-cross-session.A2": async () => {
    const a = await fdTest("core.test.js", {
      pattern: "a retired page is out of every read face",
      expectName: "mcp read faces: a retired page is out of every read face",
      why: "退役页排除 + 历史 opt-in 真测",
    });
    const b = await fdTest("bitemporal.test.js", {
      pattern: "as_of: A@t1 superseded by B@t2",
      expectName: "as_of: A@t1 superseded by B@t2",
      why: "supersede 更正后版本 + as_of 旧版标记真测",
    });
    return `退役页不冒充现行 + 更正后版本/旧版标注（${a}；${b}）`;
  },
  // 3. 交接四字段：handoff_begin schema 四字段代码锚 + fd-memory 真测 + 真写真认领四字段往返。
  "us-ym-handoff.A1": async () => {
    const mcp = await fdFile("src/mcp.ts", "handoff_begin 工具 schema");
    codeHas(mcp, "summary, open questions, next steps, files touched", "handoff_begin 描述四字段");
    for (const key of ["open_questions", "next_steps", "files_touched"]) {
      codeHas(mcp, `${key}: { type: "array"`, `handoff_begin.${key}`);
    }
    const store = await fdFile("src/store.ts", "beginHandoff 落库");
    codeHas(store, "JSON.stringify(input.open_questions ?? [])", "beginHandoff 落库 open_questions");
    const t = await fdTest("core.test.js", {
      pattern: "mcp v2: member reads own\\+shared union with source",
      expectName: "mcp v2: member reads own+shared union with source",
      why: "handoff_begin/accept 真实调用",
    });
    const rt = await withRuntimePack("tide-coding-roles", "四字段交接真往返", async ({ member }) => {
      const a = member("implementer");
      const begin = a.call("memory_handoff_begin", {
        summary: "阶段一完成",
        open_questions: ["未决一"],
        next_steps: ["下一步一"],
        files_touched: ["scripts/test-yongyi-memory-stories.mjs"],
      });
      expect(begin.isError === false, `handoff_begin 应成功，实测 ${JSON.stringify(begin.body)}`);
      const acc = a.call("memory_handoff_accept", { handoff_id: begin.body.handoff_id, agent: "successor" });
      expect(acc.body?.status === "claimed", `handoff_accept 应认领，实测 ${JSON.stringify(acc.body)}`);
      const h = acc.body.handoff ?? {};
      expect(h.summary === "阶段一完成", `summary 往返不丢，实测 ${JSON.stringify(h.summary)}`);
      expect(JSON.stringify(JSON.parse(h.open_questions ?? "[]")) === JSON.stringify(["未决一"]), `open_questions 往返不丢，实测 ${JSON.stringify(h.open_questions)}`);
      expect(JSON.stringify(JSON.parse(h.next_steps ?? "[]")) === JSON.stringify(["下一步一"]), `next_steps 往返不丢，实测 ${JSON.stringify(h.next_steps)}`);
      expect(JSON.stringify(JSON.parse(h.files_touched ?? "[]")) === JSON.stringify(["scripts/test-yongyi-memory-stories.mjs"]), `files_touched 往返不丢，实测 ${JSON.stringify(h.files_touched)}`);
      return "summary/open_questions/next_steps/files_touched 真写真认领往返完整";
    });
    return `四字段 schema + 落库锚 + 真往返（${t}；runtime: ${rt}）`;
  },
  // 4. 交接认领：handoff_accept 单次认领（真测）+ 状态迁移落库代码锚 + to_agent 列表/认领真跑。
  "us-ym-handoff.A2": async () => {
    const mcp = await fdFile("src/mcp.ts", "handoff_accept 认领工具");
    codeHas(mcp, 'name: "memory_handoff_accept"', "handoff_accept 工具名");
    codeHas(mcp, "Claim an open handoff exactly once by its id", "handoff_accept 描述");
    const store = await fdFile("src/store.ts", "acceptHandoff 状态迁移");
    codeHas(store, "UPDATE handoffs SET state='claimed'", "acceptHandoff 状态迁移");
    const t = await fdTest("core.test.js", {
      pattern: "handoff claim-once across agents; scope has no namespace param",
      expectName: "mcp tools: handoff claim-once across agents",
      why: "单次认领真实测试",
    });
    const rt = await withRuntimePack("tide-coding-roles", "指名交接进接手者列表并可认领", async ({ member }) => {
      const a = member("agentA");
      const b = member("agentB");
      const begin = a.call("memory_handoff_begin", { summary: "给 B 的交接", next_steps: ["接手第一步"], target: "shared", to_agent: "agentB" });
      expect(begin.isError === false && begin.body.source === "shared", `点名交接应写共享区，实测 ${JSON.stringify(begin.body)}`);
      const list = b.call("memory_handoff_list", {});
      const row = (list.body?.handoffs ?? []).find((h) => h.id === begin.body.handoff_id);
      expect(row && row.to_agent === "agentB" && row.summary === "给 B 的交接", `交接应出现在接手者列表并带 to_agent=agentB，实测 ${JSON.stringify(list.body)}`);
      const acc = b.call("memory_handoff_accept", { handoff_id: begin.body.handoff_id, agent: "agentB" });
      expect(acc.body?.status === "claimed" && acc.body.handoff?.to_agent === "agentB", `指名交接应可被认领，实测 ${JSON.stringify(acc.body)}`);
      return "to_agent 交接出现在接手者列表并被认领（真令牌真工具面）";
    });
    return `handoff_accept 工具 + open→claimed 状态迁移 + 真跑（${t}；runtime: ${rt}）`;
  },
  // 5. 岗位私有区：本仓 scope 真测 + fd-memory 兄弟成员隔离真测（B 查 A 私有 0 命中）。
  "us-ym-agent-private.A1": async () => {
    const a = await repoTest("lib/memory-scope.test.mjs", { why: "岗位→member project 映射真测" });
    const b = await fdTest("core.test.js", {
      pattern: "mcp v2: member reads own\\+shared union with source",
      expectName: "mcp v2: member reads own+shared union with source",
      why: "兄弟令牌隔离真测（B 查 A 私有 0 命中 + forbidden_project）",
    });
    return `scope 映射真测 + 兄弟令牌隔离真跑（${a}；${b}）`;
  },
  // 6. 共享身份明示：真调 appendRoleIdentity 拼接 prompt + 两处接线代码锚（删接线即红）。
  "us-ym-agent-private.A2": async () => {
    const runSrc = repo("scripts/tide-run-backlog.mjs");
    // 两处接线按当前真实代码形状锚（2026-12-21 复核：plan 卡把上一轮结论拼进 primed prompt 后才进
    // appendRoleIdentity；legacy 卡拼的是 withPrior）。只锚一处等于半条接线——删掉另一处仍绿。
    codeHas(runSrc, "appendRoleIdentity(buildPrimedPrompt(primed, appendPreviousRoundConclusion(prompt, readPrevious(spec.taskId))), roleIdentity)", "plan 卡 prompt 接共享身份明示");
    codeHas(runSrc, "appendRoleIdentity(buildPrimedPrompt(primed, withPrior), resolveRoleToken(ROLE_AGENTS[ROLE]))", "legacy 卡 prompt 接共享身份明示");
    const wiringCount = runSrc.split("\n").filter((l) => { const t = l.trim(); return t && !t.startsWith("//") && l.includes("appendRoleIdentity(buildPrimedPrompt("); }).length;
    expect(wiringCount >= 2, `prompt 接共享身份明示的接线少于 2 处（实测 ${wiringCount}）——删一处接线即红`);
    const mod = await importRepo("scripts/tide-run-backlog.mjs", "共享身份明示");
    expect(mod.SHARED_IDENTITY_NOTICE === "共享身份：本岗位未配置独立记忆令牌，写入对其他岗位可见", "SHARED_IDENTITY_NOTICE 文案不对");
    const shared = mod.resolveRoleToken("implementer", { env: { [mod.SHARED_MEMORY_TOKEN_ENV]: "shared-tok" }, tokens: null });
    expect(shared?.source === "shared", `回落共享令牌应标 source=shared，实测 ${shared?.source}`);
    const notice = mod.roleIdentityNotice(shared);
    expect(typeof notice === "string" && notice.includes("共享身份：本岗位未配置独立记忆令牌，写入对其他岗位可见"), "共享身份明示文案缺位");
    const appended = mod.appendRoleIdentity("BASE PROMPT", shared);
    expect(appended.startsWith("BASE PROMPT") && appended.includes("共享身份：本岗位未配置独立记忆令牌，写入对其他岗位可见"), `appendRoleIdentity 应把明示拼进 prompt，实测 ${JSON.stringify(appended)}`);
    const own = mod.resolveRoleToken("implementer", { env: { TIDE_ROLE_TOKEN_IMPLEMENTER: "own-tok" }, tokens: null });
    expect(own?.source === "role-env", `岗位独立令牌应标 source=role-env，实测 ${own?.source}`);
    expect(mod.roleIdentityNotice(own) === null, "独立令牌时不应注入共享身份明示");
    expect(mod.appendRoleIdentity("BASE PROMPT", own) === "BASE PROMPT", "独立令牌时 appendRoleIdentity 应字节等价返回原 prompt");
    const none = mod.resolveRoleToken("implementer", { env: {}, tokens: null });
    expect(none?.source === "none" && mod.appendRoleIdentity("BASE PROMPT", none) === "BASE PROMPT", "无令牌时不应注入共享身份明示");
    const fromFile = mod.resolveRoleToken("tide-implementer", { env: {}, tokens: { roles: { "tide-implementer": { token: "file-tok" } } } });
    expect(fromFile?.source === "role-file" && mod.roleIdentityNotice(fromFile) === null, "令牌文件应命中 role-file 且不注入共享明示");
    expect(mod.resolveRoleToken("implementer", { env: { TIDE_MEMORY_SCOPE: "0" } }) === null, "TIDE_MEMORY_SCOPE=0 回滚应返回 null");
    expect(mod.appendRoleIdentity("BASE PROMPT", null) === "BASE PROMPT", "回滚开关下 appendRoleIdentity 应字节等价");
    return "共享身份明示真拼接（appendRoleIdentity）+ prompt 两处接线代码锚";
  },
  // 7. pack 共享按授权读：scopeForRole 真解析 r/rw + 真令牌撤销 pack grant 后共享读面立即收窄。
  "us-ym-pack-shared.A1": async () => {
    const a = await repoTest("lib/memory-scope.test.mjs", { why: "memory-scopes 解析真测" });
    const scopeMod = await importRepo("lib/memory-scope.js", "scopeForRole");
    const map = scopeMod.loadScopeMap({ root: ROOT });
    const proposer = scopeMod.scopeForRole("tide-proposer", { map, env: {} });
    expect(JSON.stringify(proposer.sharedGrants) === JSON.stringify([{ kind: "pack", mode: "r" }]), `tide-proposer.sharedGrants 应为 pack:r，实测 ${JSON.stringify(proposer.sharedGrants)}`);
    const dispatcher = scopeMod.scopeForRole("tide-dispatch", { map, env: {} });
    expect(dispatcher.sharedGrants.some((g) => g?.kind === "pack" && g?.mode === "rw"), "tide-dispatch 应声明 pack:rw（区分 r 与 rw）");
    const b = await fdTest("core.test.js", {
      pattern: "revoking the pack grant narrows the shared face immediately",
      expectName: "mcp: revoking the pack grant narrows the shared face immediately (per-call grants)",
      why: "真令牌 grant 表：撤销 pack grant 后共享读面立即收窄",
    });
    return `pack r/rw 声明解析 + 真令牌撤销 pack grant 后共享读面收窄（${a}；${b}）`;
  },
  // 8. 空授权只写 own：scopeForRole 空授权解析 + 真令牌真写路径（无 pack rw 写共享区 forbidden_partition，own 放行）。
  "us-ym-pack-shared.A2": async () => {
    const scopeMod = await importRepo("lib/memory-scope.js", "scopeForRole 空授权");
    const map = scopeMod.loadScopeMap({ root: ROOT });
    const unknownRole = scopeMod.scopeForRole("tide-astronaut", { map, env: {} });
    expect(unknownRole.known === false && unknownRole.sharedGrants.length === 0, "未知岗位应回落 sharedGrants=[]");
    const emptyMap = {
      ...map,
      roles: { ...map.roles, "tide-empty": { ...(map.roles["tide-implementer"] ?? {}), sharedGrants: [] } },
    };
    const empty = scopeMod.scopeForRole("tide-empty", { map: emptyMap, env: {} });
    expect(empty.known === true && empty.sharedGrants.length === 0, "空 sharedGrants 应解析为 []");
    const rt = await withRuntimePack("tide-coding-roles", "无 pack rw 写共享区被拒（真令牌真写路径）", async ({ store, member }) => {
      const m = member("tide-proposer");
      const ok = m.call("memory_write_page", { title: "共享正例", body: "有 pack rw 可写共享区", target: "shared" });
      expect(ok.isError === false && ok.body.source === "shared", `有 pack rw 时应可写共享区（正例），实测 ${JSON.stringify(ok.body)}`);
      store.revokeGrant(m.tokenId, "pack", "d/tide-coding-roles");
      const denied = m.call("memory_write_page", { title: "共享拒绝", body: "无 pack rw 不可写共享区", target: "shared" });
      expect(denied.isError === true && denied.body.error === "forbidden_partition", `无 pack rw 写共享区应被拒 forbidden_partition，实测 ${JSON.stringify(denied.body)}`);
      const own = m.call("memory_write_page", { title: "私有", body: "写 own 区应放行" });
      expect(own.isError === false && own.body.source === "own", `写 own 区应放行，实测 ${JSON.stringify(own.body)}`);
      return "无 pack rw → shared 写 forbidden_partition；own 写放行";
    });
    return `空 sharedGrants 解析为 [] + 真令牌真写路径（${rt}）`;
  },
  // 9. feed 只读切片：管理技能命令锚 + fd-memory feed MCP 真测（read tools only + slice 可见集）。
  "us-ym-temp-share.A1": async () => {
    const skill = repo("packs/memory/skills/memory-admin/SKILL.md");
    for (const needle of ["yongyi feed create", "--mode ro", "--slice"]) {
      if (!skill.includes(needle)) fail(`管理技能缺「${needle}」`);
    }
    const t = await fdTest("feed-mcp.test.js", {
      expectName: "MCP feed face: read tools only, and the visible set is the slice",
      why: "feed 只读工具面 + 切片可见集真测",
    });
    return `管理技能 feed 命令 + fd-memory feed 只读切片真跑（${t}）`;
  },
  // 10. feed 过期失效：真建过期 feed 判拒绝（getFeedByTokenId=null）+ 未过期放行 + HTTP 403 真测。
  "us-ym-temp-share.A2": async () => {
    const skill = repo("packs/memory/skills/memory-admin/SKILL.md");
    if (!skill.includes("--expires-at")) fail("管理技能缺「--expires-at」");
    const http = await fdFile("src/http.ts", "feed 过期 HTTP 拒绝");
    codeHas(http, "feed_not_found_or_disabled", "feed 过期/禁用 403 响应");
    const { TokenStore } = await importFd("dist/auth.js", "feed 过期判定");
    const { normalizeSlice } = await importFd("dist/feed.js", "slice 归一化");
    const dir = mkdtempSync(path.join(tmpdir(), "ym-feed-expiry-"));
    try {
      const store = new TokenStore(path.join(dir, "tokens.db"), "probe-pepper");
      const slice = normalizeSlice({});
      const expired = store.createFeed("u/probe", "u/probe", "expired", slice, "ro", "2020-01-01T00:00:00.000Z");
      expect(store.getFeedByTokenId(expired.tokenId) === null, "过期 feed 仍被放行（应拒绝且不返回切片）");
      const live = store.createFeed("u/probe", "u/probe", "live", slice, "ro", "2099-01-01T00:00:00.000Z");
      expect(store.getFeedByTokenId(live.tokenId) !== null, "未过期 feed 被拒（判定不能恒拒绝）");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const t = await fdTest("feed-routes.test.js", {
      pattern: "禁用后 403",
      expectName: "feed scope: 禁用后 403",
      why: "feed 门 403 真实 HTTP 面",
    });
    return `--expires-at + 过期拒绝（真调用 auth）+ 403 面真跑（${t}）`;
  },
  // 11. 管理技能给可执行命令：manifest 与 SKILL.md 一致 + 给 mint/feed create 可执行命令。
  "us-ym-admin-surface.A1": async () => {
    const manifest = JSON.parse(repo("packs/memory/manifest.json"));
    const entry = (manifest?.skills ?? []).find((s) => s?.name === "memory-admin");
    if (!entry) fail("packs/memory/manifest.json 缺 memory-admin 技能登记");
    const skill = repo("packs/memory/skills/memory-admin/SKILL.md");
    expect(entry.content === skill, "manifest 内 memory-admin 技能内容与 SKILL.md 不一致（登记的不是当前技能）");
    if (!skill.includes("allowed-tools: Bash(yongyi:*), Bash(curl:*)")) fail("技能缺 allowed-tools 命令面");
    if (!skill.includes("yongyi token mint")) fail("技能缺 token mint 可执行命令");
    if (!skill.includes("yongyi feed create")) fail("技能缺 feed create 可执行命令");
    const cmdLines = skill.split("\n").filter((l) => l.includes("yongyi "));
    if (cmdLines.some((l) => /\/src\/|源码/.test(l))) fail("管理技能把命令指向源码而非可执行命令");
    return "manifest 与 SKILL.md 一致 + token mint/feed create 可执行命令（无源码指向）";
  },
  // 12. 三态探针：真跑探针（正常面 + 强制断服务面）核 rc 与 JSON 一致、断面点名、broken 优先。
  "us-ym-admin-surface.A2": async () => {
    const probeFile = "scripts/probe-memory-knowledge-admin.mjs";
    const probeSrc = repo(probeFile);
    codeHas(probeSrc, "const rc = broken.length ? 1 : unknown.length ? 2 : 0;", "三态判定（broken 优先）");
    codeHas(probeSrc, "process.exit(rc)", "三态如实退出");
    const runProbe = (env) => spawnSync(process.execPath, [probeFile, "--json"], { cwd: ROOT, env: { ...SPAWN_ENV, ...env }, encoding: "utf8", timeout: 30000 });
    const live = runProbe({});
    let liveJson;
    try { liveJson = JSON.parse(live.stdout); } catch { fail(`探针 --json 不可解析：${String(live.stdout).slice(0, 200)}`); }
    expect(liveJson.rc === live.status, `探针 rc 与 JSON 不一致：exit=${live.status} json.rc=${liveJson.rc}`);
    expect([0, 1, 2].includes(liveJson.rc), `探针 rc 应在三态内，实测 ${liveJson.rc}`);
    if (liveJson.rc === 0) expect(liveJson.broken.length === 0 && liveJson.unknown.length === 0, "rc=0 但 broken/unknown 非空");
    if (liveJson.rc === 1) expect(liveJson.broken.length > 0, "rc=1 未点名 broken");
    if (liveJson.rc === 2) expect(liveJson.broken.length === 0 && liveJson.unknown.length > 0, "rc=2 应为无 broken 且 unknown 非空");
    const broken = runProbe({ FD_MEMORY_BASE: "http://127.0.0.1:1" });
    let brokenJson;
    try { brokenJson = JSON.parse(broken.stdout); } catch { fail(`断服务探针 --json 不可解析：${String(broken.stdout).slice(0, 200)}`); }
    expect(broken.status === 1 && brokenJson.rc === 1, `强制断服务应 rc=1，实测 exit=${broken.status} json.rc=${brokenJson.rc}`);
    expect(brokenJson.broken.some((b) => String(b).includes("永忆/healthz")), "rc=1 未点名 永忆/healthz");
    return `三态探针真跑：live rc=${liveJson.rc}；强制断服务 rc=1 具名 永忆/healthz`;
  },
  // 13. 双时态 as-of：fd-memory bitemporal 真测（as_of=T1 返回旧版 + superseded_by/at 标注）。
  "us-ym-temporal-truth.A1": async () => {
    const mcp = await fdFile("src/mcp.ts", "as_of 工具契约");
    codeHas(mcp, 'as_of: { type: "string"', "memory_query.as_of 参数");
    const t = await fdTest("bitemporal.test.js", {
      pattern: "as_of",
      expectName: "as_of: A@t1 superseded by B@t2",
      why: "as_of 双时态真测（旧版带 superseded_by/at）",
    });
    return `as_of 参数 + 旧版 superseded_by/at 标注 + fd-memory 真跑（${t}）`;
  },
  // 14. 无 as-of 只回现行：fd-memory core 真测（退役页从 search/recent 排除，显式 opt-in 才可见）。
  "us-ym-temporal-truth.A2": async () => {
    const db = await fdFile("src/db.ts", "aliveSql 退役页排除");
    codeHas(db, "includeSuperseded ?", "aliveSql 退役页排除实现");
    const t = await fdTest("core.test.js", {
      pattern: "a retired page is out of every read face",
      expectName: "mcp read faces: a retired page is out of every read face",
      why: "search/recent 排除退役页 + 历史 opt-in 真测",
    });
    return `aliveSql 默认排除 + search/recent 真跑（${t}）`;
  },
  // 15. 链接网络：fd-memory page-links 真测（双向 page_links + relation/evidence）+ 工具面沿链召回。
  "us-ym-links-network.A1": async () => {
    const db = await fdFile("src/db.ts", "page_links 落库");
    codeHas(db, "INSERT INTO page_links", "page_links 关系与依据落库语句");
    const t = await fdTest("page-links.test.js", {
      pattern: "bidirectional page_links pair with evidence=key",
      expectName: "two pages sharing a change name get a bidirectional page_links pair with evidence=key",
      why: "写路径自动落双向 page_links 真测",
    });
    const w = await fdTest("page-links.test.js", {
      pattern: "memory_read_page with_links: one-hop neighbour",
      expectName: "memory_read_page with_links: one-hop neighbour; a superseded neighbour resolves to the live page with via",
      why: "召回页沿链取到另一页（工具面）真测",
    });
    return `page_links 落库锚 + 双向 relation/evidence + 沿链召回真跑（${t}；${w}）`;
  },
  // 16. 断链防护：fd-memory 真测（被 supersede 的邻页解析到 live 页，via 记录旧跳）。
  "us-ym-links-network.A2": async () => {
    const db = await fdFile("src/db.ts", "readPageNeighbors 沿链解析");
    codeHas(db, "readPageNeighbors(relPath", "readPageNeighbors 实现");
    const a = await fdTest("page-links.test.js", {
      pattern: "superseded neighbour resolves to the live page with via",
      expectName: "memory_read_page with_links: one-hop neighbour; a superseded neighbour resolves to the live page with via",
      why: "旧邻页解析到 live 页 + via 真测",
    });
    const b = await fdTest("bitemporal.test.js", {
      pattern: "readPageNeighbors: a longer supersede chain",
      expectName: "readPageNeighbors: a longer supersede chain resolves to the newest live page",
      why: "多跳 supersede 链解析真测",
    });
    return `readPageNeighbors 沿链解析 + via 真跑（${a}；${b}）`;
  },
  // 17. 召回质量基准：fd-memory memory-bench 真测（三分数 + 基线对比，锁两条用例名）。
  "us-ym-recall-quality.A1": async () => {
    const cli = await fdFile("scripts/memory-bench.mjs", "基准 CLI 基线对比");
    codeHas(cli, "compareWithBaseline", "基准 CLI 与上次基线对比");
    const t = await fdTest("memory-bench.test.js", {
      pattern: "clean run: three scores present|baseline comparison: clean run matches baseline",
      expectNames: [
        "clean run: three scores present and inside",
        "baseline comparison: clean run matches baseline",
      ],
      minPass: 2,
      why: "三分数 + 基线对比真测",
    });
    return `三项分数 + 基线对比真跑（${t}）`;
  },
  // 18. 负例：fd-memory memory-bench 真测（poison 注入使 temporal_accuracy 严格下降并点名劣化）。
  "us-ym-recall-quality.A2": async () => {
    const t = await fdTest("memory-bench.test.js", {
      pattern: "poison injects retired pages|baseline comparison: clean run with --poison degrades",
      expectNames: [
        "poison injects retired pages",
        "baseline comparison: clean run with --poison degrades",
      ],
      minPass: 2,
      why: "poison 负例真测（时效正确率严格下降 + 点名劣化）",
    });
    return `poison 注入使时效正确率严格下降并点名 + fd-memory 真跑（${t}）`;
  },
  // 19. 交接滞留：fd-memory handoff-lifecycle 真测（TTL 72h + stale/age_hours + overview 按状态计数）
  //     + 蓝图 then 点名的字段集 == memory_overview 真面键集（文本↔真面，改名即红）。
  "us-ym-handoff-closure.A1": async () => {
    const t = await fdTest("handoff-lifecycle.test.js", {
      pattern: "handoff_list: old open row|overview handoffs: counts follow state transitions",
      expectNames: [
        "handoff_list: old open row carries stale + age_hours",
        "overview handoffs: counts follow state transitions",
      ],
      minPass: 2,
      why: "超 TTL 标 stale + age_hours + overview 按状态计数真测",
    });
    const then = blueprintThen("us-ym-handoff-closure", "A1");
    const named = fieldsNamedIn(then, ["accepted", "cancelled", "claimed", "open", "stale"]);
    expect(named.length > 0, `蓝图 us-ym-handoff-closure.A1 then 未点名任何状态字段，文本判不出：${then}`);
    const rt = await withRuntimePack("tide-coding-roles", "蓝图 then 字段集 ↔ memory_overview 真面", async ({ member }) => {
      const a = member("agentA");
      a.call("memory_handoff_begin", { summary: "一份待查交接" });
      const o = a.call("memory_overview", {});
      expect(o.isError === false && o.body.handoffs, `memory_overview 应返回 handoffs 计数，实测 ${JSON.stringify(o.body)}`);
      const live = Object.keys(o.body.handoffs).sort();
      expect(JSON.stringify(live) === JSON.stringify(named), `蓝图 us-ym-handoff-closure.A1 then 点名 [${named.join(",")}]，memory_overview 实报 [${live.join(",")}]——文本与真面已漂移`);
      return `蓝图点名 [${named.join(",")}] == 真面键集`;
    });
    return `TTL 72h + stale/age_hours + overview 四数 + 文本↔真面真跑（${t}；${rt}）`;
  },
  // 20. 计数随状态迁移：fd-memory handoff-lifecycle 真测（accept 后 open-1/claimed+1/stale 归零）+ 落库状态迁移
  //     + 蓝图 A2 then 点名的字段逐个随 accept 迁移（不是静态快照）。
  "us-ym-handoff-closure.A2": async () => {
    const store = await fdFile("src/store.ts", "accept 状态迁移");
    codeHas(store, "UPDATE handoffs SET state='claimed'", "accept 落库状态迁移");
    const t = await fdTest("handoff-lifecycle.test.js", {
      pattern: "overview handoffs: counts follow state transitions",
      expectName: "overview handoffs: counts follow state transitions, not a snapshot",
      why: "计数随 accept 迁移真测",
    });
    const then = blueprintThen("us-ym-handoff-closure", "A2");
    const named = fieldsNamedIn(then, ["accepted", "cancelled", "claimed", "open", "stale"]);
    expect(named.includes("open") && named.some((f) => f === "claimed" || f === "cancelled"), `蓝图 us-ym-handoff-closure.A2 then 应点名 open 与 claimed/cancelled，实测 [${named.join(",")}]`);
    const rt = await withRuntimePack("tide-coding-roles", "蓝图 A2 点名字段随 accept 迁移", async ({ member }) => {
      const a = member("agentA");
      const begin = a.call("memory_handoff_begin", { summary: "待认领交接" });
      expect(begin.isError === false, `handoff_begin 应成功，实测 ${JSON.stringify(begin.body)}`);
      const before = a.call("memory_overview", {}).body.handoffs;
      const acc = a.call("memory_handoff_accept", { handoff_id: begin.body.handoff_id, agent: "successor" });
      expect(acc.body?.status === "claimed", `handoff_accept 应认领，实测 ${JSON.stringify(acc.body)}`);
      const after = a.call("memory_overview", {}).body.handoffs;
      for (const field of named) {
        expect(Object.prototype.hasOwnProperty.call(after, field), `蓝图 A2 点名「${field}」但 memory_overview 真面没有该键（实报 ${JSON.stringify(after)}）`);
      }
      expect(after.open === before.open - 1, `蓝图 A2 说 open 下降，实测 ${before.open}→${after.open}`);
      const rose = named.filter((f) => f === "claimed" || f === "cancelled").some((f) => after[f] > before[f]);
      expect(rose, `蓝图 A2 说 claimed/cancelled 上升，实测 ${JSON.stringify(before)}→${JSON.stringify(after)}`);
      return `点名字段 [${named.join(",")}] 随 accept 迁移（${JSON.stringify(before)}→${JSON.stringify(after)}）`;
    });
    return `accept 前后计数迁移 + 落库状态迁移 + 文本↔真面真跑（${t}；${rt}）`;
  },
};

/** 从 acceptance.yaml 抽场景条目（story/scenario/target/kind/expect）；只认 `- story:` 起头的条目。 */
function declaredScenarios(yamlText) {
  const items = [];
  let cur = null;
  const field = (line, name) => new RegExp(`^\\s*${name}:\\s*(.*?)\\s*$`).exec(line);
  for (const line of yamlText.split("\n")) {
    const s = /^\s*-\s*story:\s*(\S+)\s*$/.exec(line);
    if (s) { cur = { story: s[1] }; items.push(cur); continue; }
    if (!cur) continue;
    const sc = field(line, "scenario");
    if (sc) { cur.scenario = sc[1]; continue; }
    const tg = field(line, "target");
    if (tg) { cur.target = tg[1].replace(/^["']|["']$/g, ""); continue; }
    const kd = field(line, "kind");
    if (kd) { cur.kind = kd[1]; continue; }
    const ex = field(line, "expect");
    if (ex) { cur.expect = ex[1].replace(/^["']|["']$/g, ""); continue; }
  }
  return items.filter((x) => x.story && x.scenario);
}

/** 该场景的规范判据命令——gate 真正执行的串。 */
const canonicalTarget = (storyId, scenarioId) =>
  `node scripts/test-yongyi-memory-stories.mjs --story ${storyId} --scenario ${scenarioId}`;

/**
 * 声明的 target/kind/expect 必须等于该场景的规范判据。
 * 键集合对称只保证「这个场景存在」，保证不了「gate 跑的是判它的那条命令」——
 * target 被改写成 `true`、kind 写成串、expect 写成 pass 以外的值时集合照样对称。
 */
function declEntryDrift(items) {
  const errors = [];
  for (const it of items) {
    const key = `${it.story}.${it.scenario}`;
    const want = canonicalTarget(it.story, it.scenario);
    if (!it.target) errors.push(`${key}: 缺 target（声明不指向任何判据）`);
    else if (it.target !== want) errors.push(`${key}: target「${it.target}」≠ 规范判据「${want}」`);
    if (it.kind !== "command-succeeds") errors.push(`${key}: kind「${it.kind ?? ""}」≠ command-succeeds（gate 判法不同）`);
    if (it.expect !== "pass") errors.push(`${key}: expect「${it.expect ?? ""}」≠ pass（判据极性被改写）`);
  }
  return errors;
}

/**
 * 声明↔探针 对称差：missing = 声明了却没实现（跑起来只会 rc=2 unknown）；
 * extra = 实现了却没声明（gate 永不执行它，等于白写、且没人知道）。
 */
function declSymmetry(declared, implemented) {
  const d = new Set(declared);
  const i = new Set(implemented);
  return {
    missing: [...d].filter((k) => !i.has(k)).sort(),
    extra: [...i].filter((k) => !d.has(k)).sort(),
    declared: d.size,
    implemented: i.size,
  };
}

/**
 * --check-decl 默认声明文件：先找活跃 change；归档后（2026-12-24 batch1 进了 archive/）
 * 原来的活跃路径失效，退到 archive/<YYYY-MM-DD>-<id>/acceptance.yaml 找最近一份。
 * 不带 --decl 的 --check-decl 曾因此 rc=2 unknown：声明↔探针对称检查静默跑不起来。
 */
function defaultDeclPath() {
  const active = path.join(ROOT, "openspec/changes/yongyi-memory-story-evidence-batch1/acceptance.yaml");
  if (existsSync(active)) return active;
  let names = [];
  try { names = readdirSync(path.join(ROOT, "openspec/changes/archive")); } catch { return active; }
  const hit = names
    .filter((n) => n.endsWith("-yongyi-memory-story-evidence-batch1"))
    .map((n) => path.join(ROOT, "openspec/changes/archive", n, "acceptance.yaml"))
    .filter((p) => existsSync(p))
    .sort()
    .pop();
  return hit ?? active;
}

if (wantDeclCheck) {
  const declPath = arg("decl") || defaultDeclPath();
  if (!existsSync(declPath)) { console.error(`unknown decl: 声明文件不可读 ${declPath}`); process.exit(2); }
  const declaredItems = declaredScenarios(readFileSync(declPath, "utf8"));
  const declared = declaredItems.map((x) => `${x.story}.${x.scenario}`);
  if (declared.length === 0) { console.error(`unknown decl: ${declPath} 未解析出任何 story/scenario 声明`); process.exit(2); }
  const drift = declEntryDrift(declaredItems);
  if (drift.length) {
    for (const e of drift) console.error(`fail decl: ${e}`);
    process.exit(1);
  }
  const diff = declSymmetry(declared, Object.keys(CHECKS));
  if (diff.missing.length || diff.extra.length) {
    if (diff.missing.length) console.error(`fail decl: 声明了但探针缺实现（只会 rc=2 unknown）：${diff.missing.join(", ")}`);
    if (diff.extra.length) console.error(`fail decl: 探针有实现但未声明（gate 永不执行）：${diff.extra.join(", ")}`);
    process.exit(1);
  }
  console.log(`pass decl: ${diff.declared} declared = ${diff.implemented} implemented（对称，无漂移；target/kind/expect 逐条对齐规范判据）`);
  process.exit(0);
}

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
try {
  const detail = await check();
  console.log(`pass ${story}.${scenario}: ${detail}`);
} catch (err) {
  fail(`未预期异常：${err?.stack ?? err?.message ?? err}`);
}
