#!/usr/bin/env node
// 执行面镜像体积闸门（execution-plane-decoupling §2 / 任务 1.2）。
//
// 存在的理由很具体：一个 harness 的 SDK 被顺手装进「通用」基础镜像，压缩体积就从
// 200MB 级跳到 GB 级，而这在外层看不出来 —— 构建是绿的，只有到线上才会以
// `ErrImagePull` + 30G 磁盘塞满的样子出现（2026-12-31 生产节点实测）。所以体积
// 和「哪些路径不该出现」都进闸门，并且闸门自己也要有回归（任务 1.4）。
//
// 口径（单位 MB = 10^6 字节）：
//   --from-skopeo  权威：registry manifest 里各层压缩后大小之和（实际要拉取的字节）
//   --from-docker  proxy：`docker save | gzip -9` 的上界（tar 头 + gzip 不跨层去重，
//                  通常比 registry 的 zstd/gzip 层总和大一点点）。用它当上界：
//                  上界没超预算，发布的压缩体积也不会超。
//   --report      纯评估：CI 或探针把测好的数字写成 JSON 再进闸门
//
// 判定三件套，任何一条红即 exit 1：
//   size   — 超过该镜像的 mb 预算（enforced: false 的项只打印，不 gate）
//   forbid — 出现了别的 harness / 浏览器的路径（拆薄被做成了「换个地方装」）
//   require— 声明的依赖缺失（拆薄被做成了「少装了」）
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BUDGETS = path.join(HERE, "..", "docker", "image-budgets.json");
const MB = 1_000_000;

function parseArgs(argv) {
  const out = { measurements: {}, checks: {}, budgets: DEFAULT_BUDGETS, report: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      i += 1;
      return v;
    };
    if (arg === "--budgets") out.budgets = path.resolve(next());
    else if (arg === "--report") out.report = path.resolve(next());
    else if (arg === "--from-skopeo") {
      const [name, ref] = splitPair(next(), arg);
      out.measurements[name] = { unit: "compressed", source: `skopeo:${ref}`, ref, via: "skopeo" };
    } else if (arg === "--from-docker") {
      const [name, ref] = splitPair(next(), arg);
      out.measurements[name] = { unit: "compressed-proxy", source: `docker-save-gzip:${ref}`, ref, via: "docker" };
    } else if (arg === "--paths") {
      const [name, ref] = splitPair(next(), arg);
      out.checks[name] = { ref, via: "docker" };
    } else if (arg === "--scope") out.scope = String(next()).split(",").map((x) => x.trim()).filter(Boolean);
    else if (arg === "--json") out.json = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

function splitPair(value, flag) {
  const i = value.indexOf("=");
  if (i <= 0) throw new Error(`${flag} expects <image-name>=<ref>, got ${JSON.stringify(value)}`);
  return [value.slice(0, i), value.slice(i + 1)];
}

function skopeoCompressedBytes(ref) {
  const raw = execFileSync("skopeo", ["inspect", "--no-tags", "--raw", `docker://${ref}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const manifest = JSON.parse(raw);
  const layers = manifest.layers ?? [];
  if (layers.length === 0) {
    throw new Error(`skopeo returned no layers for ${ref} (manifest list? pass an image digest, not a tag)`);
  }
  return layers.reduce((sum, l) => sum + Number(l.size ?? 0), 0);
}

function dockerProxyBytes(ref) {
  const saved = execFileSync("docker", ["save", ref], { maxBuffer: 8 * 1024 * 1024 * 1024 });
  // gzip -9 直接用 zlib：和 registry 一样是 deflate，只是不跨层去重。
  const gz = execFileSync("gzip", ["-9", "-c"], { input: saved, maxBuffer: 8 * 1024 * 1024 * 1024 });
  return gz.length;
}

function dockerHasPath(ref, target) {
  try {
    execFileSync("docker", ["run", "--rm", "--entrypoint", "sh", ref, "-c", `test -e ${JSON.stringify(target)}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function evaluate({ budgets, measurements, pathChecks = {} }) {
  const findings = [];
  const rows = [];
  for (const [name, spec] of Object.entries(budgets.budgets ?? {})) {
    const measured = measurements[name];
    if (!measured) {
      if (spec.enforced) findings.push({ kind: "missing", image: name, message: `no measurement for ${name} — 声明了预算就必须有数字，缺省不等于达标` });
      rows.push({ image: name, mb: null, budget: spec.mb, enforced: spec.enforced !== false, verdict: spec.enforced ? "MISSING" : "UNMEASURED" });
      continue;
    }
    const mb = measured.bytes / MB;
    const over = mb > spec.mb;
    const enforced = spec.enforced !== false;
    rows.push({ image: name, mb: Number(mb.toFixed(1)), budget: spec.mb, enforced, verdict: over ? (enforced ? "OVER" : "OVER-UNENFORCED") : "OK" });
    if (over && enforced) {
      findings.push({ kind: "size", image: name, message: `${name} is ${mb.toFixed(1)}MB > ${spec.mb}MB budget` });
    }
  }
  for (const [name, paths] of Object.entries(budgets.forbidPaths ?? {})) {
    const check = pathChecks[name];
    if (!check?.present) continue;
    for (const p of paths) {
      if (check.present.includes(p)) {
        findings.push({ kind: "forbid", image: name, message: `${name} still ships ${p} — 拆薄不是「换个地方装」` });
      }
    }
  }
  for (const [name, paths] of Object.entries(budgets.requirePaths ?? {})) {
    const check = pathChecks[name];
    if (!check?.present) continue;
    for (const p of paths) {
      if (!check.present.includes(p)) {
        findings.push({ kind: "require", image: name, message: `${name} is missing declared ${p} — 拆薄不是「少装了」` });
      }
    }
  }
  return { rows, findings, ok: findings.length === 0 };
}

function render(result) {
  const lines = [];
  lines.push("image                          measured   budget  state");
  for (const r of result.rows) {
    const mb = r.mb === null ? "   -   " : `${String(r.mb).padStart(8)}`;
    lines.push(`${r.image.padEnd(30)} ${mb}MB ${String(r.budget).padStart(6)}MB  ${r.verdict}`);
  }
  for (const f of result.findings) lines.push(`  ! ${f.kind}: ${f.message}`);
  return lines.join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("usage: node scripts/image-size-budget.mjs [--budgets docker/image-budgets.json] [--report file.json] [--from-skopeo name=ref]... [--from-docker name=ref]... [--paths name=ref]... [--scope name[,name]] [--json]");
    return 0;
  }
  if (!existsSync(args.budgets)) throw new Error(`budgets file missing: ${args.budgets}`);
  const budgets = JSON.parse(readFileSync(args.budgets, "utf8"));
  // --scope：只评点名的镜像。矩阵 CI 里一个 job 只构得到自己那个 harness 的镜像，
  // 用全量表去判会把「别的 harness 本 job 没测」误报成缺省；但 scope 内的缺省仍然红。
  if (args.scope?.length) {
    const keep = new Set(args.scope);
    for (const field of ["budgets", "forbidPaths", "requirePaths"]) {
      for (const k of Object.keys(budgets[field] ?? {})) if (!keep.has(k)) delete budgets[field][k];
    }
  }

  const measurements = {};
  let pathChecks = {};
  if (args.report) {
    const report = JSON.parse(readFileSync(args.report, "utf8"));
    for (const [name, spec] of Object.entries(report.images ?? {})) {
      const bytes = Number(spec.compressedBytes ?? spec.bytes ?? NaN);
      if (!Number.isFinite(bytes)) throw new Error(`report image ${name} has no compressedBytes`);
      measurements[name] = { bytes, unit: spec.unit ?? "compressed", source: spec.source ?? `report:${args.report}` };
    }
    pathChecks = report.paths ?? {};
  }
  for (const [name, m] of Object.entries(args.measurements)) {
    measurements[name] = { ...m, bytes: m.via === "skopeo" ? skopeoCompressedBytes(m.ref) : dockerProxyBytes(m.ref) };
  }
  for (const [name, c] of Object.entries(args.checks)) {
    const present = [...(budgets.forbidPaths?.[name] ?? []), ...(budgets.requirePaths?.[name] ?? [])]
      .filter((p) => dockerHasPath(c.ref, p));
    pathChecks[name] = { present };
  }

  const result = evaluate({ budgets, measurements, pathChecks });
  if (args.json) console.log(JSON.stringify({ ...result, measurements }, null, 2));
  else {
    console.log(render(result));
    for (const [name, m] of Object.entries(measurements)) console.log(`  ${name}: ${m.bytes} bytes (${m.source})`);
  }
  return result.ok ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error(`image-size-budget: ${err?.message || err}`);
    process.exit(2);
  });
}
