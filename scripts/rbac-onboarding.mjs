#!/usr/bin/env node
// ── RBAC 服务接入与合规 CLI（内部系统建设/维护 + 外部系统接入的统一入口）──────
//
// 用法：
//   node scripts/rbac-onboarding.mjs list
//   node scripts/rbac-onboarding.mjs check [--service erp] [--json] [--repos-root /path/to/repos]
//   node scripts/rbac-onboarding.mjs plan --service erp [--json]
//   node scripts/rbac-onboarding.mjs scaffold --service foo --domain foo --kind external --owner team-x
//
// 规则：
//   · check 校验 rbac/services/*.json + 扫仓内真实写路由，任何未声明写路由 → exit 1；
//   · plan 输出由清单角色模板生成的可写入策略骨架与 shadow→enforce 切换清单；
//   · 所有命令只读；不自动改库、不自动改清单 mode。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SERVICE_MANIFEST_SCHEMA,
  manifestPolicyTemplates,
  normalizeServiceManifest,
  validateServiceManifest,
} from "../lib/rbac-service-manifest.js";
import { checkManifestCoverage, scanRepoRoutes } from "../lib/rbac-route-scan.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out.flags[key] = true;
      else {
        out.flags[key] = next;
        i++;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function resolveServicesDir(flags) {
  return path.resolve(process.cwd(), flags["services-dir"] || path.join(ROOT, "rbac/services"));
}

function loadManifests(dir) {
  if (!fs.existsSync(dir)) return { manifests: [], errors: [`服务清单目录不存在：${dir}`] };
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  const manifests = [];
  const errors = [];
  for (const f of files) {
    const file = path.join(dir, f);
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      manifests.push({ file: f, raw });
    } catch (e) {
      errors.push(`${f}: JSON 解析失败：${e.message}`);
    }
  }
  return { manifests, errors };
}

function resolveReposRoot(flags) {
  return path.resolve(flags["repos-root"] || process.env.RBAC_REPOS_ROOT || path.resolve(ROOT, ".."));
}

function cmdCheck(flags) {
  const dir = resolveServicesDir(flags);
  const { manifests, errors: loadErrors } = loadManifests(dir);
  const allErrors = [...loadErrors];
  const allWarnings = [];
  const rows = [];
  const reposRoot = resolveReposRoot(flags);
  const only = flags.service;

  for (const { file, raw } of manifests) {
    if (only && raw.service !== only) continue;
    const row = { file, service: raw.service ?? null, kind: raw.kind ?? null, mode: raw.mode ?? null, actions: 0, roles: 0, scan: null, ok: true, errors: [], warnings: [] };
    const v = validateServiceManifest(raw);
    row.errors.push(...v.errors);
    row.warnings.push(...v.warnings);
    if (!v.ok) {
      row.ok = false;
      allErrors.push(...v.errors.map((e) => `${file}: ${e}`));
      allWarnings.push(...v.warnings.map((w) => `${file}: ${w}`));
      rows.push(row);
      continue;
    }
    const normalized = normalizeServiceManifest(raw);
    row.actions = normalized.actions.length;
    row.roles = normalized.roles.length;
    if (normalized.scan) {
      // scan.repo="self"：扫描当前仓库自身（内部系统与本仓同仓时）；其余按 reposRoot/<repo> 解析。
      const repoPath = normalized.scan.repo === "self" ? ROOT : path.resolve(reposRoot, normalized.scan.repo);
      if (!fs.existsSync(repoPath)) {
        const msg = `扫描仓库不存在，跳过扫描：${repoPath}`;
        row.warnings.push(msg);
        allWarnings.push(`${file}: ${msg}`);
      } else {
        const scanned = scanRepoRoutes(repoPath, normalized.scan);
        const coverage = checkManifestCoverage(normalized, scanned.routes);
        row.scan = {
          repo: normalized.scan.repo,
          repoPath,
          routes: scanned.routes.length,
          covered: coverage.covered,
          uncoveredWrites: coverage.uncoveredWrites,
          staleActions: coverage.staleActions,
        };
        if (scanned.missingFiles.length > 0) {
          const msg = `scan.files 找不到：${scanned.missingFiles.join("、")}`;
          row.errors.push(msg);
          allErrors.push(`${file}: ${msg}`);
        }
        for (const e of coverage.errors) {
          row.errors.push(e);
          allErrors.push(`${file}: ${e}`);
        }
        for (const w of coverage.warnings) {
          row.warnings.push(w);
          allWarnings.push(`${file}: ${w}`);
        }
      }
    }
    row.ok = row.errors.length === 0;
    rows.push(row);
  }

  if (only && rows.length === 0) {
    allErrors.push(`未找到服务清单：${only}`);
  }

  const summary = {
    ok: allErrors.length === 0,
    services: rows.length,
    totalActions: rows.reduce((n, r) => n + r.actions, 0),
    errors: allErrors,
    warnings: allWarnings,
    rows,
  };

  if (flags.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`RBAC_ONBOARDING_CHECK ${summary.ok ? "OK" : "FAILED"} services=${summary.services} actions=${summary.totalActions} errors=${allErrors.length} warnings=${allWarnings.length}`);
    for (const r of rows) {
      const scanPart = r.scan ? ` scan=${r.scan.covered}/${r.scan.routes} routes` : " scan=off";
      console.log(`  ${r.ok ? "✓" : "✗"} ${r.service} [${r.kind}/${r.mode}] actions=${r.actions} roles=${r.roles}${scanPart}`);
      for (const e of r.errors) console.log(`    ERROR ${e}`);
      for (const w of r.warnings) console.log(`    warn  ${w}`);
    }
    if (allErrors.length > 0) {
      console.log("  errors:");
      for (const e of allErrors) console.log(`    - ${e}`);
    }
  }
  process.exitCode = summary.ok ? 0 : 1;
}

function cmdList(flags) {
  const dir = resolveServicesDir(flags);
  const { manifests, errors } = loadManifests(dir);
  if (flags.json) {
    console.log(JSON.stringify({ services: manifests.map((m) => ({ file: m.file, ...m.raw })), errors }, null, 2));
    return;
  }
  console.log(`RBAC 服务清单（${dir}）：`);
  for (const { raw } of manifests) {
    console.log(`  - ${raw.service} [${raw.kind}/${raw.mode}] ${raw.title ?? ""} actions=${raw.actions?.length ?? 0} domain=${raw.domain}`);
  }
  for (const e of errors) console.log(`  ERROR ${e}`);
}

function cmdPlan(flags) {
  const dir = resolveServicesDir(flags);
  const { manifests, errors } = loadManifests(dir);
  for (const e of errors) console.error(e);
  if (errors.length > 0) {
    process.exitCode = 1;
    return;
  }
  const target = manifests.find((m) => m.raw.service === flags.service);
  if (!target) {
    console.error(`未找到服务清单：${flags.service}`);
    process.exitCode = 1;
    return;
  }
  const v = validateServiceManifest(target.raw);
  if (!v.ok) {
    console.error(v.errors.join("\n"));
    process.exitCode = 1;
    return;
  }
  const manifest = normalizeServiceManifest(target.raw);
  const templates = manifestPolicyTemplates(manifest, { mode: "enforce" });
  const plan = {
    service: manifest.service,
    kind: manifest.kind,
    currentMode: manifest.mode,
    identity: manifest.identity ?? null,
    actions: manifest.actions.map((a) => ({ name: a.name, kind: a.kind, method: a.method, path: a.path, resource: a.resource, rbacAction: a.rbacAction })),
    policyTemplates: templates,
    rollout: [
      `1. 角色模板落策略：POST /api/rbac/policies（逐条按 policyTemplates.grants 展开；当前只是骨架，未自动落库）`,
      `2. 入口签发短期凭证：RBAC_IDENTITY_SECRET 与 rbac-identity sign；外部系统走 rbac-proxy，内部系统挂 createManifestBusinessGate`,
      `3. 清单保持 mode=shadow 跑一轮：看 /api/rbac/decisions 中 channel=business-api:${manifest.service} 的 deny 是否只命中该拒的调用`,
      `4. 把 manifest.mode 改 enforce（rollout.stage 同步）并重启代理/服务；再验证未授权写被 403 且业务数据不变`,
      `5. 跑 node scripts/rbac-onboarding.mjs check --service ${manifest.service}，全绿后再进入下一领域`,
    ],
  };
  if (flags.json) {
    console.log(JSON.stringify(plan, null, 2));
  } else {
    console.log(`RBAC 接入计划：${plan.service} [${plan.kind}/${plan.currentMode}]`);
    console.log(`动作 ${plan.actions.length} 个，角色模板 ${templates.length} 个：`);
    for (const t of templates) console.log(`  - ${t.id} (${t.principal.kind}:${t.principal.id}) ${t.grants.length} 条资源授权`);
    console.log("切换步骤：");
    for (const s of plan.rollout) console.log(`  ${s}`);
  }
}

function cmdScaffold(flags) {
  const service = flags.service;
  const domain = flags.domain || service;
  const kind = flags.kind || "internal";
  const owner = flags.owner || domain;
  if (!service) {
    console.error("scaffold 需要 --service <name> [--domain d] [--kind internal|external] [--owner o]");
    process.exitCode = 1;
    return;
  }
  const outDir = resolveServicesDir(flags);
  const outFile = path.join(outDir, `${service}.json`);
  if (fs.existsSync(outFile)) {
    console.error(`清单已存在，不覆盖：${outFile}`);
    process.exitCode = 1;
    return;
  }
  const skeleton = {
    schema: SERVICE_MANIFEST_SCHEMA,
    service,
    title: `${service} 业务 API`,
    description: "TODO：一句话说明这个系统提供什么能力",
    domain,
    kind,
    owner,
    mode: "shadow",
    rollout: { stage: "shadow", since: new Date().toISOString().slice(0, 10) },
    identity: { require: true },
    guard: { unmatched: "deny" },
    actions: [
      { name: "resource-read", title: "读资源", kind: "read", method: "GET", path: "/todo/read" },
      { name: "resource-create", title: "创建资源", kind: "create", method: "POST", path: "/todo/create" },
    ],
    roles: [
      { id: "viewer", title: "只读", actions: ["resource-read"] },
      { id: "operator", title: "操作员", actions: ["resource-read", "resource-create"] },
    ],
  };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(skeleton, null, 2)}\n`);
  console.log(`已创建清单骨架：${outFile}（mode=shadow；先补全 actions/roles 再跑 check）`);
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0] ?? "check";
if (cmd === "check") cmdCheck(args.flags);
else if (cmd === "list") cmdList(args.flags);
else if (cmd === "plan") cmdPlan(args.flags);
else if (cmd === "scaffold") cmdScaffold(args.flags);
else {
  console.error("usage: rbac-onboarding.mjs <list|check|plan|scaffold> [options]");
  process.exitCode = 2;
}
