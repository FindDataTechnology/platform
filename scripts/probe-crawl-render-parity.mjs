#!/usr/bin/env node
// Render parity probe: 同一份 manifest 在集群形态（AppSet → helm → CronJob）与
// 本地形态（deploy/local/scheduler.py 的真实渲染计划）逐字段比较。
//
// 设计判据（对应 crawl-capability-portable review-verify-round3 must-fix 4）：
// - 集群侧不再是探针内重写的 params()：它读取真实 ApplicationSet 的
//   helm.parameters（Go 模板求值），把参数交给真实 `helm template` 渲染真实
//   chart，再从渲染出的 CronJob 里抽取字段。
// - chart 对非 tencent 站点 / 无 schedule 且未 park 的源渲染 0 资源；若本地
//   计划是 enabled，集群侧缺失会被判红（`cronjob: cluster=<missing> ...`）。
// - AppSet 丢参数时（例如 limit 未透传），helm 落到 chart 默认 100，而本地计划
//   按 manifest 得 500，探针点名 `limit` 漂移。
// - 水位字段 data_period_field 在 chart 模板里零引用；探针不把它伪装成 chart
//   字段自比自：它校验本地渲染计划保留了 manifest 的真实水位字段，并在输出
//   中把该字段标为 manifest-only（集群运行时 runner 同样直接读 manifest）。
// - 缺兄弟仓 / 缺 helm / scheduler 不可用 → exit 2 UNKNOWN，绝不假绿。
//
// Usage:
//   node scripts/probe-crawl-render-parity.mjs [--root <workspace>]
//        [--sources a,b,c] [--json] [--helm-bin <path>]
// Exit codes: 0 parity; 1 drift; 2 unknown/unavailable.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(__filename), "..");
const DEFAULT_SOURCES = ["abs-sdmx", "afdc", "chinabond-yield-curve"];
const DEFAULT_PYTHON = process.env.TIDE_PYTHON_BIN || "python3";
const DEFAULT_HELM = process.env.TIDE_HELM_BIN || "helm";

class UnknownError extends Error {}

function parseArgs(argv) {
  const opts = {
    root: null,
    sources: null,
    json: false,
    helmBin: DEFAULT_HELM,
    pythonBin: DEFAULT_PYTHON,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root") opts.root = argv[++i];
    else if (a === "--sources") opts.sources = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--json") opts.json = true;
    else if (a === "--helm-bin") opts.helmBin = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.log("usage: probe-crawl-render-parity.mjs [--root DIR] [--sources a,b,c] [--json] [--helm-bin PATH]");
      process.exit(0);
    } else {
      throw new UnknownError(`未知参数: ${a}`);
    }
  }
  return opts;
}

function isWorkspaceRoot(dir) {
  return (
    fs.existsSync(path.join(dir, "fd-industry-data", "spiders")) &&
    fs.existsSync(path.join(dir, "fd-infra-deploy", "charts", "fd-industry-cronjob"))
  );
}

function discoverRoot(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.CRAWL_PARITY_ROOT) return path.resolve(process.env.CRAWL_PARITY_ROOT);
  const candidates = [process.cwd()];
  let cur = process.cwd();
  for (let i = 0; i < 4; i++) {
    cur = path.dirname(cur);
    candidates.push(cur);
  }
  // worktree: .git 文件指向主仓 common dir（<workspace>/paas/.git），其祖父即工作区
  try {
    const dotgit = path.join(REPO_ROOT, ".git");
    if (fs.statSync(dotgit).isFile()) {
      const m = fs.readFileSync(dotgit, "utf8").match(/gitdir:\s*(.+)/);
      if (m) {
        const gitdir = path.resolve(REPO_ROOT, m[1].trim());
        candidates.push(path.dirname(gitdir), path.dirname(path.dirname(gitdir)));
      }
    }
  } catch {
    // ignore
  }
  for (const c of candidates) {
    if (isWorkspaceRoot(c)) return c;
  }
  throw new UnknownError(
    `UNKNOWN 找不到兄弟仓（fd-industry-data + fd-infra-deploy）；用 --root 或 CRAWL_PARITY_ROOT 指定工作区。候选=${candidates.join(",")}`,
  );
}

function loadYamlFile(file) {
  try {
    return yaml.load(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new UnknownError(`UNKNOWN 读取 YAML 失败 ${file}: ${e.message}`);
  }
}

function lookupContext(ctx, expr) {
  // supports `.name`, `.path.path`, `.schedule_tz` (flat manifest keys)
  const dot = expr.trim();
  if (!dot.startsWith(".")) throw new UnknownError(`UNKNOWN 不支持的 AppSet 模板表达式: {{${expr}}}`);
  const parts = dot.slice(1).split(".");
  let cur = ctx;
  for (const p of parts) {
    if (cur == null) return "";
    cur = cur[p];
  }
  return cur == null ? "" : cur;
}

function evaluateTemplate(template, ctx) {
  if (typeof template !== "string") return String(template ?? "");
  const only = template.trim();
  if (!only.includes("{{")) return only;
  // 整个值是一个 {{ ... }} 表达式（AppSet 里的常见形态）
  const full = only.match(/^\{\{(-?)\s*(.*?)\s*(-?)\}\}$/);
  const evalExpr = (expr) => {
    let e = expr.trim();
    // 管道：base .path.path | replace "_" "-"
    const pipeParts = e.split("|").map((s) => s.trim());
    let value;
    for (let i = 0; i < pipeParts.length; i++) {
      const part = pipeParts[i];
      if (i === 0) {
        const def = part.match(/^default\s+"([^"]*)"\s+(\.[A-Za-z0-9_.]+)$/);
        if (def) {
          const v = lookupContext(ctx, def[2]);
          value = v === "" || v == null ? def[1] : v;
        } else if (part.startsWith("base ")) {
          value = path.basename(String(lookupContext(ctx, part.slice(5))));
        } else {
          value = lookupContext(ctx, part);
        }
        continue;
      }
      const rep = part.match(/^replace\s+"([^"]*)"\s+"([^"]*)"$/);
      if (rep) {
        value = String(value).split(rep[1]).join(rep[2]);
        continue;
      }
      throw new UnknownError(`UNKNOWN 不支持的 AppSet 管道: ${part}`);
    }
    return value == null ? "" : value;
  };
  if (full) {
    const val = evalExpr(full[2]);
    return typeof val === "string" ? val : String(val);
  }
  // 混合模板（例如前缀 + 表达式）
  return only.replace(/\{\{(-?)\s*(.*?)\s*(-?)\}\}/g, (_m, _l, expr) => String(evalExpr(expr) ?? ""));
}

function loadAppSet(infraDir) {
  const appsetPath = path.join(infraDir, "argocd", "industry-appset", "applicationset.yaml");
  if (!fs.existsSync(appsetPath)) throw new UnknownError(`UNKNOWN 缺少 AppSet: ${appsetPath}`);
  const doc = loadYamlFile(appsetPath);
  const params = doc?.spec?.template?.spec?.source?.helm?.parameters;
  if (!Array.isArray(params) || params.length === 0) {
    throw new UnknownError(`UNKNOWN AppSet 未声明 helm.parameters: ${appsetPath}`);
  }
  const chartPath = path.join(infraDir, "charts", "fd-industry-cronjob");
  if (!fs.existsSync(chartPath)) throw new UnknownError(`UNKNOWN 缺少 chart: ${chartPath}`);
  return { params, chartPath, appsetPath };
}

function renderCluster(manifest, source, appset, opts) {
  const ctx = {
    ...manifest,
    name: manifest.name ?? source,
    path: { path: `spiders/${source}/manifest.yaml` },
  };
  const setArgs = [];
  for (const p of appset.params) {
    if (!p || typeof p.name !== "string") continue;
    const val = evaluateTemplate(p.value, ctx);
    setArgs.push("--set-string", `${p.name}=${val}`);
  }
  const release = `fd-industry-${String(source).replace(/_/g, "-")}`;
  let out;
  try {
    out = execFileSync(
      opts.helmBin,
      ["template", release, appset.chartPath, ...setArgs],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 },
    );
  } catch (e) {
    if (e.code === "ENOENT") {
      throw new UnknownError(`UNKNOWN helm 不可用（${opts.helmBin}）；无法做真实 chart 渲染`);
    }
    throw new UnknownError(`UNKNOWN helm template 失败 (${source}): ${(e.stderr || e.message || "").toString().trim()}`);
  }
  const docs = [];
  try {
    yaml.loadAll(out, (d) => {
      if (d && typeof d === "object") docs.push(d);
    });
  } catch (e) {
    throw new UnknownError(`UNKNOWN 解析 helm 输出失败 (${source}): ${e.message}`);
  }
  const cron = docs.find((d) => d?.kind === "CronJob");
  if (!cron) return { rendered: false };
  const runner = cron?.spec?.jobTemplate?.spec?.template?.spec?.containers?.find(
    (c) => c?.name === "runner",
  ) || cron?.spec?.jobTemplate?.spec?.template?.spec?.containers?.[0];
  const args = Array.isArray(runner?.args) ? runner.args.map(String) : [];
  const limitIdx = args.indexOf("--limit");
  const envList = Array.isArray(runner?.env) ? runner.env : [];
  const writerEnv = envList.find((e) => e?.name === "FD_WRITER_MAX_ITEMS");
  const writerMax = writerEnv ? Number(String(writerEnv.value)) : null;
  return {
    rendered: true,
    source: cron?.metadata?.labels?.["fd-industry/source"] ?? args[0] ?? "",
    schedule: cron?.spec?.schedule ?? "",
    timeZone: cron?.spec?.timeZone ?? "",
    suspend: Boolean(cron?.spec?.suspend),
    backoffLimit: Number(cron?.spec?.jobTemplate?.spec?.backoffLimit ?? 1),
    limit: limitIdx >= 0 ? Number(args[limitIdx + 1]) : 100,
    writerMaxItems: writerMax,
    windowAuto: args.includes("--window-auto"),
  };
}

function loadLocalPlans(contentDir, opts) {
  const scheduler = path.join(REPO_ROOT, "deploy", "local", "scheduler.py");
  if (!fs.existsSync(scheduler)) throw new UnknownError(`UNKNOWN 缺少本地调度器: ${scheduler}`);
  const sourcesDir = path.join(contentDir, "spiders");
  let out;
  try {
    out = execFileSync(
      opts.pythonBin,
      [scheduler, "--list", "--sources-dir", sourcesDir],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024 },
    );
  } catch (e) {
    if (e.code === "ENOENT") {
      throw new UnknownError(`UNKNOWN python 不可用（${opts.pythonBin}）；无法运行本地渲染器`);
    }
    throw new UnknownError(`UNKNOWN 本地调度器渲染失败: ${(e.stderr || e.message || "").toString().trim()}`);
  }
  let plans;
  try {
    plans = JSON.parse(out);
  } catch (e) {
    throw new UnknownError(`UNKNOWN 解析本地计划失败: ${e.message}`);
  }
  return new Map(plans.map((p) => [p.source, p]));
}

function manifestRawWatermark(contentDir, source) {
  const f = path.join(contentDir, "spiders", source, "manifest.yaml");
  const doc = loadYamlFile(f) || {};
  return doc.data_period_field == null ? null : String(doc.data_period_field);
}

function compareSource(source, cluster, local, rawWatermark) {
  const drift = [];
  const add = (field, c, l) => drift.push({ source, field, cluster: c, local: l });
  if (!local) {
    add("source", cluster.rendered ? cluster.source : null, "<missing local plan>");
    return drift;
  }
  // 集群是否渲染 & 启停状态
  if (local.enabled) {
    if (!cluster.rendered) {
      add("cronjob", "<missing>", "rendered");
      return drift;
    }
    if (cluster.suspend !== false) add("suspend", cluster.suspend, false);
    if (cluster.schedule !== local.schedule) add("schedule", cluster.schedule, local.schedule);
    if (cluster.source !== local.source) add("source", cluster.source, local.source);
  } else if (cluster.rendered) {
    // 本地停用（parked/enabled=false）时 chart 应渲染 suspend=true；无 schedule 且未 park 则两边都空
    if (local.suspend && cluster.suspend !== true) add("suspend", cluster.suspend, true);
  } else if (local.suspend) {
    add("cronjob", "<missing>", "suspend-rendered");
  }
  if (cluster.rendered) {
    if (cluster.timeZone !== local.timeZone) add("timeZone", cluster.timeZone, local.timeZone);
    if (cluster.backoffLimit !== local.backoffLimit) {
      add("backoffLimit", cluster.backoffLimit, local.backoffLimit);
    }
    if (cluster.limit !== local.limit) add("limit", cluster.limit, local.limit);
    if ((cluster.writerMaxItems ?? null) !== (local.writerMaxItems ?? null)) {
      add("writerMaxItems", cluster.writerMaxItems, local.writerMaxItems);
    }
    if (!cluster.windowAuto) add("windowAuto", false, true);
  }
  // 水位字段：chart 模板零引用，不能伪装成 chart 字段；校验本地计划是否保留了
  // manifest 声明的真实水位字段（集群运行时 runner 也直接读 manifest）。
  if ((local.watermarkField ?? null) !== (rawWatermark ?? null)) {
    add("watermarkField(manifest)", rawWatermark, local.watermarkField ?? null);
  }
  return drift;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = discoverRoot(opts.root);
  const contentDir = path.join(root, "fd-industry-data");
  const infraDir = path.join(root, "fd-infra-deploy");
  const appset = loadAppSet(infraDir);
  const sources = opts.sources || DEFAULT_SOURCES;
  const localPlans = loadLocalPlans(contentDir, opts);
  const results = [];
  const drifts = [];
  for (const source of sources) {
    const manifestPath = path.join(contentDir, "spiders", source, "manifest.yaml");
    if (!fs.existsSync(manifestPath)) throw new UnknownError(`UNKNOWN 真实源不存在: ${manifestPath}`);
    const manifest = loadYamlFile(manifestPath) || {};
    const local = localPlans.get(source);
    const cluster = renderCluster(manifest, source, appset, opts);
    const d = compareSource(source, cluster, local, manifestRawWatermark(contentDir, source));
    results.push({ source, cluster, local: local || null, drift: d });
    drifts.push(...d);
  }
  if (opts.json) {
    console.log(JSON.stringify({ root, sources, results, drifts, chartWatermarkField: false }, null, 2));
  } else {
    if (drifts.length === 0) {
      console.log(`render parity: ${sources.length} 个真实源，0 处字段漂移`);
      console.log(
        "compared: source/schedule/timeZone/suspend/backoffLimit/limit/writerMaxItems/windowAuto；watermarkField=manifest-only（chart 零引用，walk 本地计划保留 manifest 值）",
      );
    } else {
      for (const d of drifts) {
        console.log(`DRIFT ${d.source}.${d.field}: cluster=${JSON.stringify(d.cluster)} local=${JSON.stringify(d.local)}`);
      }
    }
  }
  return drifts.length === 0 ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (e) {
  if (e instanceof UnknownError) {
    console.error(e.message);
    process.exitCode = 2;
  } else {
    console.error(`UNKNOWN probe 异常: ${e?.stack || e}`);
    process.exitCode = 2;
  }
}