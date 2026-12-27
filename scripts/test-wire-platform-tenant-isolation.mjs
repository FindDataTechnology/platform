#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// us-wp-tenant-isolation A1/A2 场景判据（change: wire-platform-tenant-isolation-evidence）。
// 真跑兄弟仓实现（不触网、不猜）：
//   fd-wire cell-manager：pytest 隔离/授权束 7 例；真实 provision A/B 两个 cell 并经真实
//     HttpRegistryClient 构造授权束 payload（per-customer scope + group-restricted 条目）
//   fd-mcp-registry：wire-tenant-isolation-probe.py 真实跑 scope 解析 + registry
//     FastAPI GET /api/servers 目录过滤（A1）；真实 auth_server /validate patch-key
//     鉴权链（A2：A 的 key 调 B 的 cell → 403 不带 B 数据；自己 cell/共享业务面 → 200）
// 兄弟仓或运行依赖缺失 → fail（退出 1），不放绿。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORY = "us-wp-tenant-isolation";
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.log("usage: --story <id> --scenario <A1|A2>（acceptance 探针，无参即空跑）");
  process.exit(0);
}
const fail = (m) => {
  console.error(`FAIL ${story}.${scenario}: ${m}`);
  process.exit(1);
};
const assert = (cond, msg) => {
  if (!cond) fail(msg);
};
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const stripAnsi = (s) => String(s ?? "").replace(ANSI_ESCAPE, "");
const tail = (s, n = 700) => stripAnsi(s).trim().slice(-n);

if (story !== STORY || !["A1", "A2"].includes(scenario)) {
  fail(`unknown story/scenario pair（支持 ${STORY}.A1 / .A2）`);
}

const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
const BASE_PATH = [
  process.env.PATH,
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
]
  .filter(Boolean)
  .join(":");

function findRepo(name, envVar, relChecks) {
  const candidates = [
    process.env[envVar],
    path.join(reposRoot, name),
    path.join(ROOT, "..", name),
    path.join(ROOT, "..", "..", name),
  ].filter(Boolean);
  for (const c of candidates) {
    if (relChecks.every((rel) => existsSync(path.join(c, rel)))) return path.resolve(c);
  }
  fail(`未找到兄弟仓 ${name}（可设 ${envVar}；尝试过：${candidates.join(", ")}）`);
}

function run(cmd, args, { cwd, env, timeout = 120_000 } = {}) {
  return spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    env: {
      PATH: BASE_PATH,
      PYTHONDONTWRITEBYTECODE: "1",
      ...process.env,
      ...(env ?? {}),
    },
  });
}

const WIRE_CHECKS = [
  "cell-manager/cell_manager/grant.py",
  "cell-manager/cell_manager/registry/http.py",
  "docs/customer-onboarding-integration.md",
];
const REGISTRY_CHECKS = [
  "registry/auth/access_resolver.py",
  "registry/auth/dependencies.py",
  "auth_server/server.py",
  "registry/api/server_routes.py",
];
const wireRepo = findRepo("fd-wire", "FD_WIRE_ROOT", WIRE_CHECKS);
const registryRepo = findRepo("fd-mcp-registry", "FD_REGISTRY_ROOT", REGISTRY_CHECKS);

function pickCellPython() {
  const candidates = [
    process.env.FD_WIRE_PYTHON,
    path.join(wireRepo, "cell-manager", ".venv", "bin", "python"),
    "python3",
  ].filter(Boolean);
  const tried = [];
  for (const py of candidates) {
    if (py.includes(path.sep) && !existsSync(py)) continue;
    const probe = run(py, ["-c", "import pytest; print('ok')"], {
      cwd: path.join(wireRepo, "cell-manager"),
      timeout: 30_000,
    });
    if (probe.status === 0) return py;
    tried.push(
      `${py}: ${tail(`${probe.stderr ?? ""}${probe.stdout ?? ""}${probe.error?.message ?? ""}`, 120)}`,
    );
  }
  fail(`找不到能跑 fd-wire cell-manager 测试的 Python（可设 FD_WIRE_PYTHON；${tried.join(" | ") || "无候选"}）`);
}

const REGISTRY_IMPORT_CHECK =
  "import fastapi, jwt, boto3, itsdangerous, yaml, motor, pydantic_settings, prometheus_client, cryptography, httpx; print('ok')";
const REGISTRY_PIP_DEPS = [
  "fastapi",
  "pydantic",
  "pydantic-settings",
  "pyjwt",
  "pyyaml",
  "httpx",
  "requests",
  "boto3",
  "itsdangerous",
  "uvicorn",
  "pytest",
  "jinja2",
  "python-multipart",
  "aiofiles",
  "python-dotenv",
  "packaging",
  "email-validator",
  "prometheus-client",
  "cryptography",
  "motor",
  "pymongo",
];

function registryPythonWorks(py) {
  if (py.includes(path.sep) && !existsSync(py)) return false;
  const probe = run(py, ["-c", REGISTRY_IMPORT_CHECK], {
    cwd: registryRepo,
    timeout: 30_000,
  });
  return probe.status === 0;
}

function pickRegistryPython() {
  const bootVenv = path.join(os.tmpdir(), "wire-tenant-isolation-registry-venv");
  const bootPython = path.join(bootVenv, "bin", "python");
  const candidates = [
    process.env.FD_REGISTRY_PYTHON,
    path.join(registryRepo, ".venv", "bin", "python"),
    bootPython,
    "python3.14",
    "python3.13",
    "python3.12",
    "python3",
  ].filter(Boolean);
  for (const py of candidates) {
    if (registryPythonWorks(py)) return py;
  }

  // Reusable cache venv built with uv (only when an existing interpreter lacks
  // the registry dependency set). Missing uv/network still fails red below.
  const uv = process.env.FD_UV || "uv";
  const uvProbe = run(uv, ["--version"], { timeout: 15_000 });
  if (uvProbe.status !== 0) return null;
  const pyCandidates = [
    process.env.FD_PYTHON314,
    "/opt/homebrew/opt/python@3.14/bin/python3.14",
    "python3.14",
    "python3",
  ].filter(Boolean);
  let venvPy = null;
  for (const base of pyCandidates) {
    if (base.includes(path.sep) && !existsSync(base)) continue;
    const mk = run(uv, ["venv", bootVenv, "--python", base, "--clear"], {
      timeout: 60_000,
    });
    if (mk.status === 0 && existsSync(bootPython)) {
      venvPy = base;
      break;
    }
  }
  if (!venvPy) return null;
  let inst = run(uv, ["pip", "install", "--python", bootPython, "--offline", ...REGISTRY_PIP_DEPS], {
    timeout: 120_000,
  });
  if (inst.status !== 0) {
    inst = run(uv, ["pip", "install", "--python", bootPython, ...REGISTRY_PIP_DEPS], {
      timeout: 240_000,
    });
  }
  if (inst.status !== 0) return null;
  return registryPythonWorks(bootPython) ? bootPython : null;
}

function readWire(rel) {
  try {
    return readFileSync(path.join(wireRepo, rel), "utf8");
  } catch {
    fail(`fd-wire 缺文件 ${rel}——判不出`);
  }
}

function assertDocsContract() {
  const onboarding = readWire("docs/customer-onboarding-integration.md");
  assert(
    /## 1\.[\s\S]*?互不可见、互不可调/.test(onboarding),
    "onboarding 文档 §1 缺「企业之间互不可见、互不可调」契约",
  );
  assert(
    /\/fd-wire-cell-<customer_id>\/mcp/.test(onboarding),
    "onboarding 文档缺本企业 cell 路径 /fd-wire-cell-<customer_id>/mcp",
  );
  assert(
    /\/fd-find-data-business-mcp\/mcp/.test(onboarding),
    "onboarding 文档缺共享业务面 /fd-find-data-business-mcp/mcp",
  );
  assert(
    /跨企业：请求别家的 cell 路径 → \*\*403\*\*/.test(onboarding),
    "onboarding 文档缺跨企业 403 契约",
  );
}

function runCellManagerTests() {
  const python = pickCellPython();
  const cwd = path.join(wireRepo, "cell-manager");
  const r = run(
    python,
    [
      "-m",
      "pytest",
      "tests/test_isolation.py",
      "tests/test_grant.py::test_grant_upserts_scope_and_reregisters_with_visibility",
      "tests/test_registry_http.py::test_register_includes_group_restricted_visibility_fields",
      "tests/test_registry_http.py::test_upsert_scope_posts_import_payload_with_create_in_idp_false",
      "-q",
      "-p",
      "no:cacheprovider",
    ],
    { cwd, timeout: 120_000 },
  );
  const out = stripAnsi(`${r.stdout ?? ""}\n${r.stderr ?? ""}`);
  if (r.error) fail(`无法运行 fd-wire cell-manager pytest：${r.error.message}`);
  if (r.status !== 0) fail(`fd-wire cell-manager 隔离/授权束测试未全绿（exit ${r.status}）：${tail(out)}`);
  if (!/\b7 passed\b/.test(out)) {
    fail(`fd-wire cell-manager 隔离/授权束测试期望 7 passed，实际：${tail(out)}`);
  }
  return "cell-manager 隔离/授权束 pytest 7/7 passed";
}

function runRegistryProbe() {
  const python = pickRegistryPython();
  if (!python) {
    fail(
      "找不到能跑 fd-mcp-registry 的 Python（需 fastapi/jwt/boto3/motor 等；可设 FD_REGISTRY_PYTHON，或安装 uv 自动建缓存 venv）",
    );
  }
  const probe = path.join(ROOT, "scripts", "wire-tenant-isolation-probe.py");
  const r = run(python, ["-B", probe, wireRepo, registryRepo, scenario], {
    cwd: registryRepo,
    timeout: 120_000,
  });
  const rawOut = stripAnsi(r.stdout ?? "");
  const rawErr = stripAnsi(r.stderr ?? "");
  if (r.error) fail(`无法运行隔离场景探针：${r.error.message}`);
  const lines = rawOut.trim().split("\n").filter(Boolean);
  let parsed;
  try {
    parsed = JSON.parse(lines[lines.length - 1] ?? "");
  } catch {
    fail(`隔离场景探针输出非 JSON（exit ${r.status}）：${tail(`${rawOut}\n${rawErr}`)}`);
  }
  if (r.status !== 0 || parsed?.ok !== true) {
    fail(`隔离场景探针失败：${JSON.stringify(parsed ?? {})} ${tail(rawErr)}`);
  }
  assert(parsed.scenario === scenario, `隔离场景探针 scenario 不符：${parsed.scenario}`);
  return parsed;
}

assertDocsContract();
const cellDetail = runCellManagerTests();
const probeDetail = runRegistryProbe();
console.log(
  `pass ${story}.${scenario}: ${probeDetail.detail}；${cellDetail}（fd-wire=${wireRepo}, fd-mcp-registry=${registryRepo}）`,
);