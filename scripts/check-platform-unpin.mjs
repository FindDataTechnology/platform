#!/usr/bin/env node
// check-platform-unpin — ops story us-single-point-freedom acceptance checker.
//
// Two modes:
//   --manifest <platform.yaml> [--nodes <nodes.json>] [--pods <pods.json>] [--http-status <code>]
//       offline manifest / fixture check (A2, and A1 failover logic on fixtures)
//   --live [--manifest <platform.yaml> | --deploy-dir <checkout>] [--context cheap] [--url <config-url>]
//       read-only live cluster check: kubectl deploy/nodes/pods + public /api/config
//   --deploy-dir resolves <dir>/all-services/prod/platform.yaml; FD_INFRA_DEPLOY_DIR is also honoured.
//
// Exit: 0 = pass, 1 = fail (named problems), 2 = usage / kubectl unavailable.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  evaluatePlatformFreedom,
  evaluatePlatformManifest,
} from "../lib/platform-unpin.js";

const DEFAULT_URL = "https://platform.finddatatech.cloud/api/config";

function parseArgs(argv) {
  const out = {
    manifest: null,
    deployDir: null,
    nodes: null,
    pods: null,
    httpStatus: null,
    live: false,
    context: "cheap",
    url: DEFAULT_URL,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--live") out.live = true;
    else if (a === "--json") out.json = true;
    else if (a === "--manifest") out.manifest = argv[++i];
    else if (a === "--deploy-dir") out.deployDir = argv[++i];
    else if (a === "--nodes") out.nodes = argv[++i];
    else if (a === "--pods") out.pods = argv[++i];
    else if (a === "--http-status") out.httpStatus = Number(argv[++i]);
    else if (a === "--context") out.context = argv[++i];
    else if (a === "--url") out.url = argv[++i];
    else if (a === "--help" || a === "-h") { out.help = true; }
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function resolveManifest(args) {
  if (args.manifest) return args.manifest;
  const dir = args.deployDir || process.env.FD_INFRA_DEPLOY_DIR || null;
  if (dir) return path.join(path.resolve(dir), "all-services", "prod", "platform.yaml");
  return null;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function kubectlJson(context, args) {
  try {
    const out = execFileSync("kubectl", ["--context", context, ...args], {
      encoding: "utf8",
      timeout: 40_000,
      maxBuffer: 32 << 20,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, data: JSON.parse(out) };
  } catch (err) {
    const msg = String(err?.stderr ?? err?.message ?? err).split("\n")[0];
    return { ok: false, error: msg };
  }
}

function httpStatusOf(url) {
  try {
    const out = execFileSync("curl", ["-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "20", url], {
      encoding: "utf8",
      timeout: 25_000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return Number(out) || 0;
  } catch {
    return 0;
  }
}

export function runCli(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`check-platform-unpin: ${err.message}`);
    return 2;
  }
  if (args.help) {
    console.log("usage: check-platform-unpin.mjs --manifest <platform.yaml> [--nodes <json> --pods <json> [--http-status N]] | --live [--manifest <platform.yaml> | --deploy-dir <dir>] [--context cheap] [--url <url>]");
    return 0;
  }
  const manifestFile = resolveManifest(args);
  if (!manifestFile) {
    console.error("check-platform-unpin: missing --manifest or --deploy-dir (FD_INFRA_DEPLOY_DIR)");
    return 2;
  }
  if (!existsSync(manifestFile)) {
    const result = { ok: false, problems: [`platform 清单不在：${manifestFile}`] };
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else console.error(`check-platform-unpin: FAIL — ${result.problems[0]}`);
    return 1;
  }
  const manifestText = readFileSync(manifestFile, "utf8");

  if (!args.live) {
    if (!args.nodes && !args.pods) {
      const m = evaluatePlatformManifest(manifestText);
      const result = { ok: m.ok, mode: "manifest", manifest: manifestFile, selector: m.selector, problems: m.problems };
      if (args.json) console.log(JSON.stringify(result, null, 2));
      else if (m.ok) console.log(`check-platform-unpin: OK — nodeSelector=${JSON.stringify(m.selector)}`);
      else console.error(`check-platform-unpin: FAIL — ${m.problems.join("; ")}`);
      return m.ok ? 0 : 1;
    }
    if (!args.nodes || !args.pods) {
      console.error("check-platform-unpin: fixture mode needs both --nodes and --pods");
      return 2;
    }
    const nodes = readJson(args.nodes);
    const pods = readJson(args.pods);
    const res = evaluatePlatformFreedom({
      manifestText,
      nodes,
      pods,
      httpStatus: Number.isFinite(args.httpStatus) ? args.httpStatus : null,
    });
    const result = { mode: "fixture", manifest: manifestFile, ...res };
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else if (res.ok) console.log(`check-platform-unpin: OK — selector=${JSON.stringify(res.selector)} schedulable=${res.schedulableNodes.join(",")} podOn=${res.podNodes.join(",")} failover=${res.failoverNodes.join(",") || res.outLabelledNodes.join(",")}`);
    else console.error(`check-platform-unpin: FAIL — ${res.problems.join("; ")}`);
    return res.ok ? 0 : 1;
  }

  const deployR = kubectlJson(args.context, ["-n", "fd-prod", "get", "deploy", "platform", "-o", "json"]);
  if (!deployR.ok) {
    console.error(`check-platform-unpin: UNKNOWN — kubectl deploy 不可读：${deployR.error}`);
    return 2;
  }
  const nodesR = kubectlJson(args.context, ["get", "nodes", "-o", "json"]);
  if (!nodesR.ok) {
    console.error(`check-platform-unpin: UNKNOWN — kubectl nodes 不可读：${nodesR.error}`);
    return 2;
  }
  const podsR = kubectlJson(args.context, ["-n", "fd-prod", "get", "pods", "-l", "app.kubernetes.io/name=platform", "-o", "json"]);
  if (!podsR.ok) {
    console.error(`check-platform-unpin: UNKNOWN — kubectl pods 不可读：${podsR.error}`);
    return 2;
  }
  const liveSelector = deployR.data?.spec?.template?.spec?.nodeSelector ?? {};
  const httpStatus = httpStatusOf(args.url);
  const res = evaluatePlatformFreedom({
    manifestText,
    liveSelector,
    nodes: nodesR.data,
    pods: podsR.data,
    httpStatus,
  });
  const result = { mode: "live", manifest: manifestFile, httpStatus, ...res };
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else if (res.ok) console.log(`check-platform-unpin: OK — selector=${JSON.stringify(res.selector)} schedulable=${res.schedulableNodes.join(",")} podOn=${res.podNodes.join(",")} failover=${res.failoverNodes.join(",") || res.outLabelledNodes.join(",")} http=${httpStatus}`);
  else console.error(`check-platform-unpin: FAIL — ${res.problems.join("; ")}`);
  return res.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(runCli());
}