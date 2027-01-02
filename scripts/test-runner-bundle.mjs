// 1.6 runner bundle（P0.5 platform-api ≤350MB 的离线可验证部分）回归：
//   - agent-runner/index.js 的静态 import 闭包 → 裸包清单 == agent-runner/package.json dependencies（精确版本）；
//   - agent-runner/package-lock.json 是从根 lock 裁剪的传递闭包：lockfileVersion 3、每条 resolved+integrity、
//     无 dev 标记、无 electron/playwright/react/typescript/exceljs/officeparser/@llamaindex/各 harness SDK；
//   - 恶意改动（删包 / 加无关包 / 标 dev / 改版本 / package.json 漏声明）都能被抓到；
//   - docker/platform-api.Dockerfile 确实只按独立锁安装，且 COPY 了闭包所在全部顶层目录；
//   - docker/image-budgets.json 的 platform-api 已随 ability-cloud-split 2.2 收为 enforced:true（CI 接体积闸），并带 forbid/require 路径。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FORBIDDEN_IN_RUNNER_BUNDLE,
  RUNNER_LOCK_PATH,
  RUNNER_PKG_PATH,
  checkRunnerLockShape,
  checkRunnerPackageJson,
  expectedRunnerDeps,
  generateRunnerLock,
  resolveInLock,
  runBundleCheck,
  scanRunnerClosure,
  summarizeBundle,
} from "./build-runner-bundle.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "facet-runner-bundle-test-"));
const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

function makeClosureRoot(name) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(dir, { recursive: true });
  const closure = scanRunnerClosure(ROOT);
  for (const rel of closure.files) {
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dst);
  }
  fs.copyFileSync(path.join(ROOT, "agent-runner", "package.json"), path.join(dir, "agent-runner", "package.json"));
  fs.copyFileSync(path.join(ROOT, "agent-runner", "package-lock.json"), path.join(dir, "agent-runner", "package-lock.json"));
  fs.copyFileSync(path.join(ROOT, "package-lock.json"), path.join(dir, "package-lock.json"));
  return dir;
}

check("1.6 闭包与 package.json：agent-runner/index.js 静态闭包 166 文件 → 10 个裸包，dependencies 逐项精确匹配根 lock 版本", () => {
  const closure = scanRunnerClosure(ROOT);
  assert.equal(closure.missingRelative.length, 0, "闭包里不能有解析不到文件的相对 import");
  assert.ok(closure.files.length >= 140, `闭包文件数异常：${closure.files.length}`);
  const pkg = readJson(path.join(ROOT, RUNNER_PKG_PATH));
  assert.equal(pkg.name, "facet-agent-runner");
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  const deps = Object.keys(pkg.dependencies).sort();
  assert.deepEqual(deps, Object.keys(closure.bare).sort(), "package.json 声明的依赖必须恰好等于闭包 import 的裸包");
  for (const [name, ver] of Object.entries(pkg.dependencies)) {
    assert.match(ver, /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/, `${name} 必须精确锁版本，不能写范围（实际 ${ver}）`);
  }
  const exp = expectedRunnerDeps(ROOT);
  assert.deepEqual(exp.missing, []);
  assert.deepEqual(exp.deps, Object.fromEntries(Object.entries(pkg.dependencies).sort(([a], [b]) => (a < b ? -1 : 1))), "版本必须等于根 lock 已安装版本");
  const { findings } = checkRunnerPackageJson(ROOT);
  assert.deepEqual(findings, []);
  // 闭包里确实包含 session-plane（6.1/6.2 新代码）并走同一套依赖检查
  assert.ok(closure.files.some((f) => f === "agent-runner/session-plane/session-log-pg.js"));
  assert.ok(closure.files.some((f) => f === "agent-runner/session-plane/object-store.js"));
  assert.ok(closure.files.some((f) => f === "agent-runner/session-plane/workspace-cow.js"));
  assert.ok(closure.files.some((f) => f === "agent-runner/session-plane/turn-suspend.js"));
  assert.ok(closure.files.some((f) => f === "lib/s3.js"), "session-plane/object-store.js 的 S3 后端在闭包内");
});

check("1.6 独立锁结构：lockfileVersion 3 / 868 包（根锁 1561 的子集）/ 全部 resolved+integrity / 无 dev / 无服务端重依赖 / 依赖全部可解析", () => {
  const lock = readJson(path.join(ROOT, RUNNER_LOCK_PATH));
  const rootLock = readJson(path.join(ROOT, "package-lock.json"));
  const pkg = readJson(path.join(ROOT, RUNNER_PKG_PATH));
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.version, pkg.version);
  assert.deepEqual(lock.packages[""].dependencies, pkg.dependencies);
  const keys = Object.keys(lock.packages).filter((k) => k !== "");
  const rootKeys = Object.keys(rootLock.packages).filter((k) => k !== "");
  assert.ok(keys.length > 100, `锁太小：${keys.length}`);
  assert.ok(keys.length < rootKeys.length * 0.6, `runner lock 应该显著小于根锁（${keys.length} vs ${rootKeys.length}）`);
  for (const key of keys) {
    const e = lock.packages[key];
    assert.ok(e.version, `${key} 缺 version`);
    assert.ok(/^https:\/\/registry\.npmjs\.org\//.test(e.resolved ?? ""), `${key} resolved 不是 npm registry 地址：${e.resolved}`);
    assert.match(e.integrity ?? "", /^sha(512|1)-[A-Za-z0-9+/=]+$/, `${key} integrity 格式不对`);
    assert.equal(e.dev, undefined, `${key} 带 dev 标记`);
    // 版本/integrity 必须与根 lock 对应条目逐字节一致（裁剪不改版本）
    if (rootLock.packages[key]) {
      assert.equal(e.version, rootLock.packages[key].version, `${key} 版本与根 lock 不一致`);
      assert.equal(e.integrity, rootLock.packages[key].integrity, `${key} integrity 与根 lock 不一致`);
    }
  }
  // 服务端专用重依赖：根锁里有，runner 锁里一条都不能有
  const forbiddenHits = [];
  for (const key of keys) {
    const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    const pkgName = name.startsWith("@") ? name.split("/").slice(0, 2).join("/") : name.split("/")[0];
    if (FORBIDDEN_IN_RUNNER_BUNDLE.includes(pkgName)) forbiddenHits.push(key);
  }
  assert.deepEqual(forbiddenHits, [], "runner bundle 不许含服务端/重依赖");
  for (const name of ["electron", "playwright", "typescript", "react", "exceljs", "officeparser", "pdf-parse", "@llamaindex/readers", "@google/gemini-cli", "@qwen-code/qwen-code", "opencode-ai", "@zed-industries/claude-code-acp"]) {
    const presentInRoot = rootKeys.some((k) => k === `node_modules/${name}`);
    const presentInRunner = keys.some((k) => k === `node_modules/${name}` || k.endsWith(`/node_modules/${name}`));
    assert.equal(presentInRunner, false, `${name} 不该进 runner 锁`);
    if (!presentInRoot) assert.ok(true);
  }
  assert.ok(rootKeys.includes("node_modules/electron") || rootKeys.includes("node_modules/playwright") || rootKeys.includes("node_modules/typescript"), "根锁里应当有这些重依赖（对比才有意义）");
  assert.deepEqual(checkRunnerLockShape(ROOT), [], "lock 结构校验必须零发现");
  // 每个直接依赖都锁在顶层 node_modules/<name>（Node 从 /app 根解析能找到）
  for (const name of Object.keys(pkg.dependencies)) {
    assert.equal(resolveInLock(lock.packages, "", name), `node_modules/${name}`, `${name} 必须在锁顶层`);
  }
});

check("1.6 build-runner-bundle.mjs --check：当前状态零发现；任一篡改（删包 / 加无关包 / 标 dev / 改版本 / package.json 漏声明）都报红", () => {
  const { ok, findings } = runBundleCheck(ROOT);
  assert.equal(ok, true, JSON.stringify(findings));
  assert.deepEqual(findings, []);
  const cli = spawnSync(process.execPath, [path.join(ROOT, "scripts", "build-runner-bundle.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /runner bundle OK/);

  const cases = [
    ["删包", (dir) => {
      const lock = readJson(path.join(dir, RUNNER_LOCK_PATH));
      const victim = Object.keys(lock.packages).find((k) => k !== "" && k.includes("node_modules/body-parser"));
      assert.ok(victim, "fixture: body-parser 应在锁里");
      delete lock.packages[victim];
      fs.writeFileSync(path.join(dir, RUNNER_LOCK_PATH), JSON.stringify(lock, null, 2) + "\n");
    }],
    ["加无关包", (dir) => {
      const lock = readJson(path.join(dir, RUNNER_LOCK_PATH));
      lock.packages["node_modules/left-pad"] = { version: "1.3.0", resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz", integrity: "sha512-AAAA" };
      fs.writeFileSync(path.join(dir, RUNNER_LOCK_PATH), JSON.stringify(lock, null, 2) + "\n");
    }],
    ["标 dev", (dir) => {
      const lock = readJson(path.join(dir, RUNNER_LOCK_PATH));
      lock.packages["node_modules/express"].dev = true;
      fs.writeFileSync(path.join(dir, RUNNER_LOCK_PATH), JSON.stringify(lock, null, 2) + "\n");
    }],
    ["改版本", (dir) => {
      const lock = readJson(path.join(dir, RUNNER_LOCK_PATH));
      lock.packages["node_modules/express"].version = "4.0.0";
      fs.writeFileSync(path.join(dir, RUNNER_LOCK_PATH), JSON.stringify(lock, null, 2) + "\n");
    }],
    ["package.json 漏声明", (dir) => {
      const pj = readJson(path.join(dir, RUNNER_PKG_PATH));
      delete pj.dependencies["pg"];
      fs.writeFileSync(path.join(dir, RUNNER_PKG_PATH), JSON.stringify(pj, null, 2) + "\n");
    }],
  ];
  for (const [label, tamper] of cases) {
    const dir = makeClosureRoot(`tamper-${label.replace(/[^a-zA-Z0-9]/g, "-")}`);
    assert.equal(runBundleCheck(dir).ok, true, `fixture ${label} 初始应通过`);
    tamper(dir);
    const r = runBundleCheck(dir);
    assert.equal(r.ok, false, `篡改「${label}」必须被抓到`);
    assert.ok(r.findings.length > 0);
  }
});

check("1.6 Dockerfile / 预算接线：只按独立锁 npm ci、COPY 闭包全部顶层目录、无 harness/playwright 安装；platform-api enforced:true 且已加 forbid/require", () => {
  const df = fs.readFileSync(path.join(ROOT, "docker", "platform-api.Dockerfile"), "utf8");
  assert.match(df, /^COPY agent-runner\/package\.json \.\/package\.json$/m);
  assert.match(df, /^COPY agent-runner\/package-lock\.json \.\/package-lock\.json$/m);
  assert.match(df, /^RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund$/m);
  assert.ok(!/npm ci\b(?!--omit=dev)/.test(df.replace(/^RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund$/m, "")), "只能有那一处 npm ci");
  assert.ok(!/npm install|npm --prefix|--build-arg HARNESS/.test(df), "不许再装任何 harness/额外 npm install");
  const dfCode = df.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  for (const bad of ["@zed-industries", "@google/gemini-cli", "@qwen-code", "opencode-ai", "playwright", "/opt/dsh", "/opt/harness", "dsh-matrix"]) {
    assert.ok(!dfCode.includes(bad), `Dockerfile 指令里不该出现 ${bad}`);
  }
  const summary = summarizeBundle(ROOT);
  for (const top of summary.topLevelOutside) {
    if (top.endsWith("/")) {
      assert.match(df, new RegExp(`^COPY ${top.replace(/[/]/g, "\\/")} \\.\\/${top.replace(/[/]/g, "\\/")}$`, "m"), `Dockerfile 缺 COPY ${top}`);
    }
  }
  assert.match(df, /^COPY \*\.js \.\/$/m, "根目录 .js 闭包文件要 COPY");
  assert.match(df, /^USER node$/m);
  assert.match(df, /^CMD \["node", "agent-runner\/index\.js"\]$/m);

  const budgets = readJson(path.join(ROOT, "docker", "image-budgets.json"));
  const b = budgets.budgets["platform-api"];
  assert.equal(b.mb, 350);
  // ability-cloud-split 2.2：platform-api 的 350MB 预算已随拆薄 + 控制面闭包裁剪收为 enforced:true，
  // CI 两条流水线都接了 --scope platform-api 的体积闸（红绿判据见
  // scripts/test-image-split.mjs 的 A3/A4/A5）。
  assert.equal(b.enforced, true, "拆薄落地后 platform-api 必须 enforced:true（CI 已接体积闸）");
  assert.ok(Array.isArray(budgets.forbidPaths["platform-api"]) && budgets.forbidPaths["platform-api"].includes("/opt/browser-mcp"));
  assert.ok(budgets.forbidPaths["platform-api"].includes("/app/node_modules/electron"));
  assert.ok(Array.isArray(budgets.requirePaths["platform-api"]) && budgets.requirePaths["platform-api"].includes("/app/agent-runner/index.js"));
  // 生成函数与磁盘内容逐字节一致（幂等）
  assert.equal(generateRunnerLock(ROOT).lockText, fs.readFileSync(path.join(ROOT, RUNNER_LOCK_PATH), "utf8"));
});

let pass = 0;
let fail = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail += 1;
    console.error(`  NOT OK  ${name}\n        ${e?.stack ?? e}`);
  }
}
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {}
console.log(`\n${pass}/${checks.length} checks passed${fail ? `, ${fail} failed` : ""}`);
process.exit(fail ? 1 : 0);
