#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// us-wp-safe-self-serve-onboarding A1/A2 场景判据（change: wire-platform-safe-onboarding-evidence）。
// 真跑兄弟仓 fd-wire 的开户实现（不触网、不猜）：
//   平台侧开户（cell-manager）：pytest 幂等/非法 id 5 例 + wire-onboarding-probe.py
//     （真实 CellManager/CellGrant/runner + FakeDriver/FakeRegistry + 临时 sqlite 控制台首登）
//   控制台首登开户（wire-api）：pytest 4 例（首登、失败恢复、minted 断点续作不重复铸 key）
// 再核对文档 §2 幂等口径与 customer_id 白名单、以及接线（validate 先于建卷/create；
// ACTIVE no-op；grant 幂等且不触 key 通道；pending 才铸 key）。
// 兄弟仓或运行依赖缺失 → fail（退出 1），不放绿。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORY = "us-wp-safe-self-serve-onboarding";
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

function wireRepo() {
  const explicit = process.env.FD_WIRE_ROOT;
  const reposRoot = process.env.FD_REPOS_ROOT || path.join(os.homedir(), "finddata");
  const candidates = (
    explicit
      ? [explicit]
      : [
          path.join(reposRoot, "fd-wire"),
          path.join(ROOT, "..", "fd-wire"),
          path.join(ROOT, "..", "..", "fd-wire"),
        ]
  ).filter(Boolean);
  for (const c of candidates) {
    if (
      existsSync(path.join(c, "cell-manager", "cell_manager", "manager.py")) &&
      existsSync(path.join(c, "api", "fd_wire_api", "console", "onboarding.py")) &&
      existsSync(path.join(c, "docs", "customer-onboarding-integration.md"))
    ) {
      return path.resolve(c);
    }
  }
  fail(`未找到兄弟仓 fd-wire（可设 FD_WIRE_ROOT；尝试过：${candidates.join(", ")}）`);
}

function run(cmd, args, { cwd, env, timeout = 180_000 } = {}) {
  return spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...(env ?? {}) },
  });
}

function pickPython(repo) {
  const candidates = [
    process.env.FD_WIRE_PYTHON,
    path.join(repo, "api", ".venv", "bin", "python"),
    path.join(repo, "api", ".venv", "bin", "python3"),
    "python3",
  ].filter(Boolean);
  const tried = [];
  for (const py of candidates) {
    if (py.includes(path.sep) && !existsSync(py)) continue;
    const probe = run(py, ["-c", "import sqlalchemy, pytest, fastapi; print('ok')"], {
      cwd: repo,
      timeout: 30_000,
    });
    if (probe.status === 0) return py;
    tried.push(`${py}: ${tail(`${probe.stderr ?? ""}${probe.stdout ?? ""}${probe.error?.message ?? ""}`, 120)}`);
  }
  fail(`找不到能跑 fd-wire 开户探针的 Python（可设 FD_WIRE_PYTHON；${tried.join(" | ") || "无候选"}）`);
}

function readWire(repo, rel) {
  try {
    return readFileSync(path.join(repo, rel), "utf8");
  } catch {
    fail(`fd-wire 缺文件 ${rel}——判不出`);
  }
}

function runCellTests(repo, python) {
  const cellDir = path.join(repo, "cell-manager");
  const nodes = [
    "tests/test_lifecycle.py::TestProvision::test_provision_is_idempotent_when_active",
    "tests/test_lifecycle.py::TestProvision::test_provision_rejects_unsafe_customer_id",
    "tests/test_grant.py::test_grant_upserts_scope_and_reregisters_with_visibility",
    "tests/test_runner.py::test_idempotent_rerun_skips_provision",
    "tests/test_cli.py::test_cli_invalid_customer_id_rejected",
  ];
  const pt = run(python, ["-B", "-m", "pytest", ...nodes, "-q", "-p", "no:cacheprovider"], {
    cwd: cellDir,
    timeout: 120_000,
    env: { PYTHONPATH: cellDir },
  });
  const out = stripAnsi(`${pt.stdout ?? ""}\n${pt.stderr ?? ""}`);
  if (pt.error) fail(`无法运行 fd-wire cell-manager pytest：${pt.error.message}`);
  if (pt.status !== 0) fail(`fd-wire cell-manager 幂等/校验测试未全绿（exit ${pt.status}）：${tail(out)}`);
  if (!/\b5 passed\b/.test(out)) fail(`fd-wire cell-manager 期望 5 passed，实际：${tail(out)}`);
  return "cell-manager pytest 5/5 passed";
}

function runConsoleTests(repo, python) {
  const apiDir = path.join(repo, "api");
  const nodes = [
    "tests/test_console_api.py::test_session_first_login_auto_onboarding",
    "tests/test_console_api.py::test_session_sub2api_down_fail_closed_then_recover",
    "tests/test_console_api.py::test_session_mint_failure_resume_does_not_duplicate_mint",
    "tests/test_console_api.py::test_session_minted_breakpoint_retry_never_rekeys",
  ];
  const pt = run(python, ["-B", "-m", "pytest", ...nodes, "-q", "-p", "no:cacheprovider"], {
    cwd: apiDir,
    timeout: 180_000,
  });
  const out = stripAnsi(`${pt.stdout ?? ""}\n${pt.stderr ?? ""}`);
  if (pt.error) fail(`无法运行 fd-wire api pytest：${pt.error.message}`);
  if (pt.status !== 0) fail(`fd-wire 控制台首登开户测试未全绿（exit ${pt.status}）：${tail(out)}`);
  if (!/\b4 passed\b/.test(out)) fail(`fd-wire api 期望 4 passed，实际：${tail(out)}`);
  return "wire-api 控制台开户 pytest 4/4 passed";
}

function runScenarioProbe(repo, python) {
  const apiDir = path.join(repo, "api");
  const cellDir = path.join(repo, "cell-manager");
  const probe = path.join(ROOT, "scripts", "wire-onboarding-probe.py");
  const pr = run(python, ["-B", probe, repo, scenario], {
    cwd: apiDir,
    timeout: 90_000,
    env: { PYTHONPATH: `${apiDir}${path.delimiter}${cellDir}` },
  });
  const prOut = `${pr.stdout ?? ""}\n${pr.stderr ?? ""}`;
  if (pr.error) fail(`无法运行开户场景探针：${pr.error.message}`);
  if (pr.status !== 0) fail(`开户场景探针失败（exit ${pr.status}）：${tail(prOut)}`);
  const lines = stripAnsi(pr.stdout).trim().split("\n").filter(Boolean);
  let parsed;
  try {
    parsed = JSON.parse(lines[lines.length - 1]);
  } catch {
    fail(`开户场景探针输出非 JSON：${tail(prOut)}`);
  }
  assert(parsed?.ok === true, `开户场景探针未报 ok：${JSON.stringify(parsed)}`);
  assert(parsed.scenario === scenario, `开户场景探针 scenario 不符：${parsed.scenario}`);
  return parsed;
}

function assertA1Wiring(repo) {
  const manager = readWire(repo, "cell-manager/cell_manager/manager.py");
  const grant = readWire(repo, "cell-manager/cell_manager/grant.py");
  const runnerSrc = readWire(repo, "cell-manager/cell_manager/runner.py");
  const onboarding = readWire(repo, "api/fd_wire_api/console/onboarding.py");
  const doc = readWire(repo, "docs/customer-onboarding-integration.md");

  // provision：已 ACTIVE 时 no-op 返回现状（不重复建容器/注册）
  assert(
    /幂等：已 ACTIVE 则 no-op 返回现状（不重复建容器\/注册）/.test(manager),
    "manager.provision 缺少 ACTIVE no-op 幂等语义",
  );
  assert(
    /if state == ACTIVE:\s*\n\s*return self\.status\(customer_id\), \{"idempotent": True\}/.test(manager),
    "manager.provision 的 ACTIVE 分支不是幂等返回现状",
  );

  // grant：幂等 upsert scope + 同可见性/组重注册 + 不触 key 通道
  const grantBody = grant.slice(
    grant.indexOf("    def grant(self, customer_id: str)"),
    grant.indexOf("    def mint_customer_key("),
  );
  assert(grantBody.length > 0, "grant.py 找不到 grant() 实现");
  assert(/幂等/.test(grantBody), "grant() 未声明幂等语义");
  assert(/self\._registry\.upsert_scope\(scope\)/.test(grantBody), "grant() 未 upsert scope 文档");
  assert(
    /visibility="group-restricted"/.test(grantBody) &&
      /allowed_groups=\(self\._config\.cell_group\(customer_id\),\)/.test(grantBody),
    "grant() 重注册未带同款 group-restricted + 本客户合成组",
  );
  assert(
    /self\._write_preflight_map\(customer_id, identity\)/.test(grantBody),
    "grant() 未写预检映射",
  );
  assert(
    !/_key_channel|\.mint\(|\.revoke\(/.test(grantBody),
    "grant() 不应触碰 key 通道（重跑不换 key 的前提）",
  );

  // runner：ACTIVE 短路跳过 provision/grant
  assert(/if current\.state == "active":/.test(runnerSrc), "runner 缺少 ACTIVE 短路");
  assert(/already active, skip provision/.test(runnerSrc), "runner 短路未记录 already active 步骤");

  // console 首登开户：已映射客户早退不重铸；仅 pending 才铸 key
  assert(
    /if existing is not None:\s*\n\s*return OnboardingOutcome\(customer=existing, key_once=None\)/.test(
      onboarding,
    ),
    "onboard_console_customer 对已映射客户未早退（会重复铸 key）",
  );
  const mintIdx = onboarding.indexOf("channel.mint(");
  const pendingIdx = onboarding.indexOf('if row.status == "pending":');
  assert(mintIdx > 0 && pendingIdx > 0 && pendingIdx < mintIdx, "console 铸 key 未以 pending 状态门控");
  assert(/重试\*\*不再重复铸 key\*\*/.test(onboarding), "console 断点续作未声明不重复铸 key");

  // 文档 §2 幂等口径
  assert(
    doc.includes("平台侧开户是幂等的：重跑不会重复建容器、不会换掉已有授权；同一家企业可以安全重入。"),
    "onboarding 文档 §2 缺少幂等口径原文",
  );
}

function assertA2Wiring(repo) {
  const cfg = readWire(repo, "cell-manager/cell_manager/config.py");
  const manager = readWire(repo, "cell-manager/cell_manager/manager.py");
  const grant = readWire(repo, "cell-manager/cell_manager/grant.py");
  const doc = readWire(repo, "docs/customer-onboarding-integration.md");

  assert(
    /_CUSTOMER_ID_RE = re\.compile\(r"\^\[A-Za-z0-9\]\[A-Za-z0-9\._-\]\{0,63\}\$"\)/.test(cfg),
    "config.py 的 customer_id 白名单正则与场景不符（字母数字开头 + [A-Za-z0-9._-] + ≤64）",
  );
  assert(
    /raise InvalidCustomerIdError\(/.test(cfg) && /alnum start, no path separators/.test(cfg),
    "validate_customer_id 未给出可读的拒绝原因",
  );

  const provBody = manager.slice(
    manager.indexOf("    def provision(self, customer_id: str)"),
    manager.indexOf("    def pause(self, customer_id: str)"),
  );
  assert(provBody.length > 0, "manager.py 找不到 provision() 实现");
  const validateAt = provBody.indexOf("validate_customer_id(customer_id)");
  const initVolumeAt = provBody.indexOf("init_volume(volume_dir)");
  const createAt = provBody.indexOf("self._driver.create(spec)");
  assert(validateAt >= 0, "provision() 未调用 validate_customer_id");
  assert(
    initVolumeAt > validateAt && createAt > validateAt,
    "provision() 必须先校验 customer_id 再建卷/建容器（不留半开状态）",
  );

  const identityBody = grant.slice(
    grant.indexOf("    def _identity(self, customer_id: str)"),
    grant.indexOf("    def _key_channel_or_fail("),
  );
  const iValidate = identityBody.indexOf("validate_customer_id(customer_id)");
  const iLookup = identityBody.indexOf("customer_identity_map");
  assert(iValidate >= 0 && iLookup > iValidate, "CellGrant._identity 未先校验 customer_id");
  const mintBody = grant.slice(
    grant.indexOf("    def mint_customer_key("),
    grant.indexOf("    def revoke_customer_key("),
  );
  assert(
    mintBody.indexOf("self._identity(customer_id)") >= 0 &&
      mintBody.indexOf("self._identity(customer_id)") < mintBody.indexOf("channel.mint("),
    "mint_customer_key 未在铸 key 前校验 customer_id",
  );

  assert(
    doc.includes("字母数字开头，仅 `[A-Za-z0-9._-]`，≤64"),
    "onboarding 文档 §2 缺少 customer_id 白名单规则",
  );
}

const repo = wireRepo();
const python = pickPython(repo);
const cellDetail = runCellTests(repo, python);
const consoleDetail = runConsoleTests(repo, python);
const probe = runScenarioProbe(repo, python);
if (scenario === "A1") assertA1Wiring(repo);
if (scenario === "A2") assertA2Wiring(repo);
console.log(
  `pass ${story}.${scenario}: ${cellDetail}；${consoleDetail}；探针「${probe.detail}」；文档/接线核对通过（${repo}）`,
);