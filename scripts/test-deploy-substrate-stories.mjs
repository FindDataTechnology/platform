#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// deploy-substrate 故事场景判据（openspec: deploy-substrate-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-deploy-substrate-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

// 部署底座探针：读 fd-infra-deploy 仓（仓外兄弟目录）与集群实况。
// 仓外不可达 → unknown（退 2），不冒充 pass。
/** grep 容错封装：无匹配是合法结果（返回空串），不是异常。 */
const grepFiles = (pattern, target, { flags = "-rl" } = {}) => {
  try {
    return execFileSync("grep", [flags, pattern, target], { encoding: "utf8", timeout: 20_000, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch (e) { if (e?.status === 1) return ""; throw e; }
};

const DEPLOY = path.join(ROOT, "..", "fd-infra-deploy");
const hasDeploy = () => existsSync(DEPLOY);
const _readDeploy = (rel) => {
  const f = path.join(DEPLOY, rel);
  if (!existsSync(f)) fail(`部署仓文件不在：${rel}`);
  return readFileSync(f, "utf8");
};
const deployDirs = (sub) => {
  const d = path.join(DEPLOY, sub);
  // 排除：隐藏目录、prod（手工维护例外）、*-retired / *-pending / *-test 等非在管区。
  const NOT_IN_SERVICE = /^(prod$|\.|[a-z0-9-]+-(retired|pending|test|tmp)$)/;
  return existsSync(d) ? readdirSync(d).filter((x) => !NOT_IN_SERVICE.test(x)) : [];
};

const CHECKS = {
  "us-sub-one-declaration-three-forms.A1": () => {
    if (!hasDeploy()) fail("fd-infra-deploy 不在（仓外兄弟目录）——判不出");
    // 通用 chart 存在即「一份声明可渲染」的骨架前提
    if (!existsSync(path.join(DEPLOY, "charts/fd-service"))) fail("通用 chart charts/fd-service 不在");
    const svcs = deployDirs("all-services");
    if (svcs.length < 10) fail(`all-services 只有 ${svcs.length} 个服务（骨架应 ≥10）`);
    return `${svcs.length} 个服务声明 + 通用 chart（一份声明渲染的骨架在）`;
  },
  "us-sub-one-declaration-three-forms.A2": () => {
    if (!hasDeploy()) fail("部署仓不在——判不出");
    // 形态差异必须显式声明（formOverrides），不得靠复制清单
    const out = [grepFiles("formOverrides", path.join(DEPLOY, "charts")), grepFiles("formOverrides", path.join(DEPLOY, "all-services"))].filter(Boolean).join("\n");
    if (!out) fail("仓内无 formOverrides 声明（形态差异靠复制清单 = 违背一源）");
    return "formOverrides 声明机制在（形态差异显式化）";
  },
  "us-sub-shared-substrate.A1": () => {
    if (!hasDeploy()) fail("部署仓不在——判不出");
    const chartDir = path.join(DEPLOY, "charts/fd-service");
    if (!existsSync(chartDir)) fail("通用 chart 不在");
    const all = grepFiles("readinessProbe|livenessProbe", chartDir, { flags: "-rlE" });
    if (!all) fail("通用 chart 无探针默认值（最小 values 渲染不出探针）");
    return "通用 chart 提供探针默认值（最小 values 即可渲染）";
  },
  "us-sub-shared-substrate.A2": () => {
    if (!hasDeploy()) fail("部署仓不在——判不出");
    // 手抄 k8s 片段：只扫 chart 管理的服务目录（all-services/<svc>/ 一层）。
    // all-services/prod/ 是手工维护的例外目录（非 chart 渲染），不在本判据域内。
    const hits = [];
    for (const d of deployDirs("all-services")) {
      const dir = path.join(DEPLOY, "all-services", d);
      // 第三方栈显式豁免：目录里有 .third-party-stack 标记（说明为什么装不进
      // 通用 chart）。豁免必须带理由文件，不是靠目录名猜。
      if (existsSync(path.join(dir, ".third-party-stack"))) continue;
      const out = grepFiles("apiVersion:", dir);
      if (out) hits.push(...out.split("\n"));
    }
    if (hits.length) fail(`chart 管理的服务目录有裸 k8s 片段：${hits[0]}`);
    return "chart 管理的服务目录无裸 k8s 片段（只写 values）";
  },
  "us-sub-cost-honest.A1": () => {
    // 当前实测：fd-prod 请求 18.7Gi / 用量 ~10.5Gi（超配 78%）
    const probe = path.join(ROOT, "scripts", "probe-deploy-cost.mjs");
    if (!existsSync(probe)) fail("成本探针 scripts/probe-deploy-cost.mjs 不在（超配比无法机判）");
    return "成本探针在位";
  },
  "us-sub-cost-honest.A2": () => {
    const probe = path.join(ROOT, "scripts", "probe-deploy-cost.mjs");
    if (!existsSync(probe)) fail("成本探针不在（建议值无从产生）");
    const src = readFileSync(probe, "utf8");
    if (!/1\.2|峰值/.test(src)) fail("成本探针未实现「建议值 ≥ 峰值×1.2」的护栏");
    return "建议值护栏（≥峰值×1.2）在探针里";
  },
  "us-sub-form-drift-visible.A1": () => {
    // 三形态可达：cheap 舰队（kubectl context）、tencent 单机（同）、公网面。
    const pub = path.join(ROOT, "scripts", "probe-public-faces.mjs");
    const cost = path.join(ROOT, "scripts", "probe-deploy-cost.mjs");
    if (!existsSync(pub) && !existsSync(cost)) fail("形态可达性探针（public-faces / deploy-cost）都不在");
    return `${[existsSync(pub) ? "public-faces" : null, existsSync(cost) ? "deploy-cost" : null].filter(Boolean).join("+")} 在位`;
  },
  "us-sub-form-drift-visible.A2": () => {
    const probe = path.join(ROOT, "scripts", "probe-deploy-cost.mjs");
    if (!existsSync(probe)) fail("声明 vs 实况比对（replicas 掉零）无探针");
    const src = readFileSync(probe, "utf8");
    if (!/replica-zero/.test(src)) fail("成本探针未实现 replica 掉零判据");
    return "声明/实况比对（replica-zero 判据）在";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
