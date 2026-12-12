#!/usr/bin/env node
// ── bench-contract-parity 的闸自身测试（openspec: bench-contract-parity 1.2/1.4/1.5 + 2.1）──
//
// 闸的价值在于「能红也能绿且有人看」。本仓一周内的反例（design「反例与失效模式」）
// 有两种死法，这里各钉一条：
//
//   形态 A（闸自己坏了）：`check_domain_render_parity.mjs` 恒 red 一整天，
//     `test-public-snapshot-test-parity.mjs` 解析出 0 条还自检通过。
//     → 「解析出 0 条必须红」的测试在下面（sanity 段），
//     → 以及真实树上必须 exit 0（green baseline）。
//
//   形态 B（取样面没跟上）：`check-i18n-split.mjs` 只读 entry chunk。
//     → 「改一字段名必红 / 删一路径必红」两书夹具；改的是**真源码的副本**，
//       不是另写一份玩具契约 —— 玩具夹具绿了只能证明玩具自圆其说。
//
// Run: node --test scripts/bench-contract-parity.test.mjs

// workspace-only: the green-baseline cases read the sibling ../law-bench producer
// tree (maintenance root), absent in the public CI checkout — the shard walker
// drops this file when the sibling is missing (same posture as tide-topology.test).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = join(ROOT, "scripts/bench-contract-parity.mjs");

const g = await import("./bench-contract-parity.mjs");

const {
  assertSanity,
  canonicalPath,
  parseClient,
  parseProducer,
  stripComments,
  templateSkeleton,
} = g;

/** The scripts under test live in the maintenance root; both may not exist everywhere. */
const PRODUCER_FILES = [
  "law-bench/src/web/routes/distribution.py",
  "law-bench/src/web/routes/console.py",
  "law-bench/src/web/auth/deps.py",
];

function producerRoot() {
  const hit = g.resolveProducerPath(ROOT, PRODUCER_FILES[0]);
  return hit ? hit.root : null;
}

const PRODUCER = producerRoot();
const tmpDirs = [];
after(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

function gate(args, { cwd = ROOT } = {}) {
  const res = spawnSync(process.execPath, [GATE, ...args], { cwd, encoding: "utf8" });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
}

function tempTree(label) {
  const dir = mkdtempSync(join(tmpdir(), `bench-parity-${label}-`));
  tmpDirs.push(dir);
  mkdirSync(join(dir, "lib"), { recursive: true });
  for (const f of ["lib/bench-proposal-client.js", "lib/bench-ops-client.js"]) {
    cpSync(join(ROOT, f), join(dir, f));
  }
  for (const f of PRODUCER_FILES) {
    const src = resolve(PRODUCER, f);
    const dest = join(dir, f);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest);
  }
  return dir;
}

function edit(file, from, to) {
  const text = readFileSync(file, "utf8");
  assert.ok(text.includes(from), `fixture precondition: ${file} must contain ${JSON.stringify(from)}`);
  writeFileSync(file, text.replace(from, to));
}

// ── 1. green baseline：真实树上必须 exit 0，且两侧都被真读到 ──────────────────

test("真实树：闸 exit 0，并打印两侧 parsed counts（坐标自证）", () => {
  const { code, out } = gate(["--self-evidence"]);
  assert.equal(code, 0, `expected green baseline, got:\n${out}`);
  // 两侧都被真读到 —— 0 条解析不是绿，是闸瘸了。
  assert.match(out, /parsed: client paths (\d+) \(proposal \d+ \/ machine \d+\)/);
  assert.match(out, /producer routes \d+/);
  assert.match(out, /^OK: /m);
  // 坐标自证：读的是本仓与维护根的卫星仓，不是一个数字。
  assert.match(out, /root=.*paas-tide/);
  assert.match(out, /client\s+lib\/bench-proposal-client\.js/);
  assert.match(out, /producer law-bench\/src\/web\/routes\/distribution\.py/);
});

test("真实树：客户端解析出机器面的四个手 + 提案口，一个都不少", () => {
  const client = parseClient(readFileSync(join(ROOT, "lib/bench-ops-client.js"), "utf8"), { face: "machine" });
  const paths = new Set(client.paths.map((p) => p.canonical));
  for (const p of [
    "/api/v1/distribution/{}/work-orders",
    "/api/v1/distribution/{}/work-orders/{}/claim",
    "/api/v1/distribution/{}/work-orders/{}/complete",
    "/api/v1/distribution/{}/runs",
  ]) {
    assert.ok(paths.has(p), `missing ${p} in:\n${[...paths].join("\n")}`);
  }
  // GET 与 POST 在同一路径上是两条契约，不能去重成一条。
  const verdicts = client.paths.filter((p) => p.canonical === "/api/v1/distribution/{}/verdicts");
  assert.deepEqual(verdicts.map((p) => p.method).sort(), ["GET", "POST"]);
});

test("真实树：请求体解析到确切的字段集（含嵌套 verdict 的解包）", () => {
  const client = parseClient(readFileSync(join(ROOT, "lib/bench-ops-client.js"), "utf8"), { face: "machine" });
  const byPath = new Map(client.bodies.map((b) => [b.canonical, b.fields]));
  assert.deepEqual(byPath.get("/api/v1/distribution/{}/work-orders/{}/complete"), ["artifact_refs", "note"]);
  assert.deepEqual(byPath.get("/api/v1/distribution/{}/runs"), [
    "artifact_refs", "counts", "detail", "outcome", "remaining", "role", "runner_ref", "task_id", "verdict",
  ]);
  // verdictBody = { subject_* , ...body.verdict } — spread 必须被解到键，否则
  // 生产方的 ruler 四字段永远对不上，闸只会报「客户端少发」。
  assert.deepEqual(byPath.get("/api/v1/distribution/{}/verdicts"), [
    "gate", "outcome", "ruler_derived_from", "ruler_digest", "ruler_key", "ruler_kind",
    "ruling_domain_path", "subject_key", "subject_kind", "subject_version",
  ]);
});

test("真实树：两个认证面各自解析出唯一正确的头", () => {
  const proposal = parseClient(readFileSync(join(ROOT, "lib/bench-proposal-client.js"), "utf8"), { face: "proposal" });
  const machine = parseClient(readFileSync(join(ROOT, "lib/bench-ops-client.js"), "utf8"), { face: "machine" });
  assert.deepEqual(proposal.auth.machine, ["x-consumer-token"]);
  assert.deepEqual(proposal.auth.session, ["authorization", "x-api-key"]);
  assert.deepEqual(machine.auth.machine, ["x-consumer-token"]);
  // 机器面不发 Logto 那两枚头：混发会让「是谁」取决于服务端先看哪个。
  assert.deepEqual(machine.auth.session, []);
});

// ── 2. 双书夹具：配套→绿，改一字段名→红，删一路径→红 ────────────────────────

test("夹具配套：副本树应同样 exit 0（闸对 --root 是忠实的）", { skip: !PRODUCER && "law-bench not on this machine" }, () => {
  const dir = tempTree("ok");
  const { code, out } = gate(["--root", dir]);
  assert.equal(code, 0, out);
  assert.match(out, /^OK: /m);
});

test("字段漂移：生产方把 complete 的 note 改名 → 红，且指名 note", { skip: !PRODUCER && "law-bench not on this machine" }, () => {
  const dir = tempTree("field");
  edit(join(dir, "law-bench/src/web/routes/distribution.py"), 'body.get("note")', 'body.get("remark")');
  const { code, out } = gate(["--root", dir]);
  assert.equal(code, 1, out);
  assert.match(out, /^DRIFT/m);
  assert.match(out, /field: \/api\/v1\/distribution\/\{\}\/work-orders\/\{\}\/complete/);
  assert.match(out, /`note`/); // 指名漂移项，不是「有 1 项不一致」
});

test("路径漂移：生产方删掉 claim 路由 → 红，且指名该路径", { skip: !PRODUCER && "law-bench not on this machine" }, () => {
  const dir = tempTree("path");
  edit(
    join(dir, "law-bench/src/web/routes/distribution.py"),
    '"/api/v1/distribution/{domain_key}/work-orders/{task_id}/claim"',
    '"/api/v1/distribution/{domain_key}/work-orders/{task_id}/grab"',
  );
  const { code, out } = gate(["--root", dir]);
  assert.equal(code, 1, out);
  assert.match(out, /path: \/api\/v1\/distribution\/\{\}\/work-orders\/\{\}\/claim/);
});

test("认证面漂移：生产方改读另一枚头 → 红，且指名两个头", { skip: !PRODUCER && "law-bench not on this machine" }, () => {
  const dir = tempTree("auth");
  edit(
    join(dir, "law-bench/src/web/routes/distribution.py"),
    'request.headers.get("x-consumer-token")',
    'request.headers.get("x-bench-token")',
  );
  const { code, out } = gate(["--root", dir]);
  assert.equal(code, 1, out);
  assert.match(out, /auth: /);
  assert.match(out, /x-consumer-token/);
  assert.match(out, /x-bench-token/);
});

test("基线之外才红：已登记的差异不拦，未登记的同形差异照拦", { skip: !PRODUCER && "law-bench not on this machine" }, () => {
  const dir = tempTree("baseline");
  // submitted_by 在基线里：客户端发、生产方不读，不判红。
  const clean = gate(["--root", dir]);
  assert.equal(clean.code, 0, clean.out);
  assert.match(clean.out, /known baseline 2/);
  // 换一个未登记的字段：同一侧同一形态，但基线里没有它 → 红。
  edit(join(dir, "lib/bench-ops-client.js"), "if (note) body.note = String(note);", "if (note) body.remark = String(note);");
  const drifted = gate(["--root", dir]);
  assert.equal(drifted.code, 1, drifted.out);
  assert.match(drifted.out, /`remark`/);
});

// ── 3. 坐标纪律：缺失显式 SKIP，绝不伪造绿 ──────────────────────────────────

test("生产方缺失：显式 SKIP 并注明缺失坐标，exit 0", () => {
  const dir = tempTree("skip");
  rmSync(join(dir, "law-bench"), { recursive: true, force: true });
  const { code, out } = gate(["--root", dir]);
  assert.equal(code, 0, out);
  assert.match(out, /^SKIP: producer source not found at .*distribution\.py$/m);
  // 不许顺手打出 OK —— SKIP 与「契约一致」必须能一眼分开。
  assert.doesNotMatch(out, /^OK: /m);
});

// CI 主机没有卫星仓：这一步只剩客户端那半能判。若不判，SKIP 就等于一个
// 永远绿的 step —— 客户端解析器哪天被重构瘸了，CI 也只会打印 SKIP。
test("生产方缺失但客户端解析塌陷：仍是 SELF-CHECK FAILED，不因 SKIP 放过", () => {
  const dir = tempTree("skip-clientsanity");
  rmSync(join(dir, "law-bench"), { recursive: true, force: true });
  // 把 ops client 掏空成注释：路径数掉到下界以下。
  writeFileSync(join(dir, "lib/bench-ops-client.js"), "// emptied\n");
  const { code, out } = gate(["--root", dir]);
  assert.equal(code, 1, out);
  assert.match(out, /SELF-CHECK FAILED: 客户端解析健全性断言不过/);
  assert.match(out, /客户端只解析出 \d+ 条路径/);
  assert.doesNotMatch(out, /^SKIP: /m);
});

test("不读旧 checkout：paas/ 与 paas-tide 不一致时结果只看当前树", { skip: !PRODUCER && "law-bench not on this machine" }, () => {
  const dir = tempTree("coord");
  // 旧 checkout 的幻影：内容与被判对象矛盾。如果闸去读它，就会红。
  mkdirSync(join(dir, "paas/law-bench/src/web/routes"), { recursive: true });
  writeFileSync(join(dir, "paas/law-bench/src/web/routes/distribution.py"), "# stale checkout\n");
  const withStale = gate(["--root", dir]);
  assert.equal(withStale.code, 0, withStale.out);
  rmSync(join(dir, "paas"), { recursive: true, force: true });
  const withoutStale = gate(["--root", dir]);
  assert.equal(withoutStale.code, 0, withoutStale.out);
  // 两次输出除 root 外应逐行一致：旧树的存在与否不影响判定。
  const strip = (s) => s.split("\n").filter((l) => !l.startsWith("bench-contract-parity · root=")).join("\n");
  assert.equal(strip(withStale.out), strip(withoutStale.out));
});

// ── 4. 自检：解析出 0 条必须红，不许静默绿 ──────────────────────────────────

test("解析健全性：生产方解析出 0 条路由 → SELF-CHECK FAILED，不是绿", { skip: !PRODUCER && "law-bench not on this machine" }, () => {
  const dir = tempTree("sanity");
  // 一条都不留：只剩注释与空行。
  writeFileSync(join(dir, "law-bench/src/web/routes/distribution.py"), "# emptied\n");
  writeFileSync(join(dir, "law-bench/src/web/routes/console.py"), "# emptied\n");
  const { code, out } = gate(["--root", dir]);
  assert.equal(code, 1, out);
  assert.match(out, /SELF-CHECK FAILED/);
  assert.match(out, /生产方只解析出 0 条路由/);
});

test("解析健全性：必需路径不在集合里 → 自检红（即使其余对得上）", () => {
  const producers = [
    { canonical: "/api/v1/distribution/{}/work-orders", fields: [], fn: "x" },
  ];
  const clients = [parseClient(readFileSync(join(ROOT, "lib/bench-ops-client.js"), "utf8"), { face: "machine" })];
  const problems = assertSanity({ clients, producerRoutes: producers });
  assert.ok(problems.some((p) => /生产方只解析出 1 条路由/.test(p)), problems.join("\n"));
  assert.ok(problems.some((p) => /必需路径未解析到/.test(p)), problems.join("\n"));
});

test("客户端源缺失是红，不是 SKIP：闸的坐标坏了不能当对端漂移", () => {
  const dir = tempTree("noclient");
  rmSync(join(dir, "lib/bench-ops-client.js"));
  const { code, out } = gate(["--root", dir]);
  assert.equal(code, 1, out);
  assert.match(out, /FAIL: client source not found/);
});

// ── 5. 解析器单元（形状回归：这些是「改风格就误报」的第一道防线）────────────

test("canonicalPath：参数名漂移不算漂移，查询串不算路径", () => {
  assert.equal(
    canonicalPath("/api/v1/distribution/{domain_key}/work-orders/{task_id}/claim"),
    "/api/v1/distribution/{}/work-orders/{}/claim",
  );
  assert.equal(canonicalPath("/api/v1/distribution/${encodeURIComponent(domain)}/runs"), "/api/v1/distribution/{}/runs");
  assert.equal(canonicalPath("http://bench.test/api/d/legal/proposals"), "/http://bench.test/api/d/legal/proposals");
  assert.equal(canonicalPath("/api/v1/distribution/{}/verdicts?limit=5"), "/api/v1/distribution/{}/verdicts");
});

test("templateSkeleton：常量展开、复杂替换截断（查询串不进契约）", () => {
  const consts = { PREFIX: "/api/v1/distribution" };
  assert.deepEqual(templateSkeleton("`${PREFIX}/{domain}/work-orders`", consts), {
    skeleton: "/api/v1/distribution/{domain}/work-orders",
    truncated: false,
  });
  const query = templateSkeleton("`${PREFIX}/{domain}/verdicts${qs ? `?${qs}` : \"\"}`", consts);
  assert.equal(query.skeleton, "/api/v1/distribution/{domain}/verdicts");
  assert.equal(query.truncated, true);
});

test("stripComments：注释里的路径不当真，字符串里的 // 不被当注释", () => {
  const src = [
    "// POST /api/d/{domain}/proposals is written here in prose",
    'const a = "http://bench.test/api/v1/x";',
    "/* /api/v1/distribution/{d}/runs */ const b = 1;",
  ].join("\n");
  const out = stripComments(src);
  assert.doesNotMatch(out, /proposals is written here/);
  assert.doesNotMatch(out, /\/\* /);
  assert.match(out, /http:\/\/bench\.test\/api\/v1\/x/);
});

test("stripPythonComments：撇号与 # 注释都不会污染生产方取样面（JS 剥离器会）", () => {
  const py = [
    "# the payload's shape is the authority",
    "# see also GET /api/v1/phantom/route for the prose version",
    '@router.post("/api/v1/x")',
    "def f():",
    '    return request.headers.get("x-consumer-token")',
    '    """a docstring naming GET /api/public/overview"""',
  ].join("\n");
  const routes = parseProducer(py);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].canonical, "/api/v1/x");
  assert.deepEqual(routes[0].fields, []);
  assert.deepEqual(g.parseHeaderReads(py), ["x-consumer-token"]);
  // 对照：JS 剥离器把一个撇号当成字符串开头，把文件尾部整体吞进一个字面量
  // （`@router.post` 都在里面）—— 那就是「取样面形状错了还自以为读到了」。
  // 生产方因此必须有独立的剥离器。
  const jsLiterals = g.collectPathLiterals(stripComments(py), {});
  assert.equal(jsLiterals.length, 1);
  assert.match(jsLiterals[0].raw, /@router\.post/, "JS stripper is expected to swallow the tail into one literal");
});

test("生产方字段抽取：交给库函数的 payload 变量也算读取（alias 链）", () => {
  const py = [
    "@write_router.post(",
    '    "/api/v1/distribution/{domain_key}/runs", name="x",',
    ")",
    "async def record_run(domain_key: str, request: Request):",
    "    payload = await request.json()",
    '    runner_ref = str(payload.get("runner_ref") or "")',
    '    role = str(payload.get("role") or "")',
    "    return {}",
  ].join("\n");
  const [route] = parseProducer(py);
  assert.equal(route.canonical, "/api/v1/distribution/{}/runs");
  assert.equal(route.method, "POST");
  assert.deepEqual(route.fields, ["role", "runner_ref"]);
});

// ── 6. 配置解析合并（tasks 2.1/2.2：四组合 + 旧导出逐字段一致）──────────────

test("resolveBenchConfig：一份解析给出两套凭据面与 domain", async () => {
  const { resolveBenchConfig } = await import("../lib/bench-config.js");
  const cfg = resolveBenchConfig({
    BENCH_URL: "http://bench.test///",
    BENCH_CONSUMER_TOKEN: "  lbk_session_0001 ",
    BENCH_FLEET_TOKEN: "fleet_0001",
    BENCH_PROPOSAL_DOMAIN: " legal ",
    BENCH_FLEET_REF: "fleet_a",
  });
  assert.equal(cfg.url, "http://bench.test"); // 尾斜杠只在解析里剥一次
  assert.equal(cfg.domain, "legal");
  assert.equal(cfg.mode, "session");
  assert.equal(cfg.proposalToken, "lbk_session_0001");
  assert.equal(cfg.machineToken, "fleet_0001");
  assert.equal(cfg.fleetRef, "fleet_a");
});

test("resolveConfig/resolveOpsConfig：四组合（url 缺失 / machine 缺 token / proposal 缺 token / 齐备）", async () => {
  const { resolveConfig } = await import("../lib/bench-proposal-client.js");
  const { resolveOpsConfig } = await import("../lib/bench-ops-client.js");
  const full = {
    BENCH_URL: "http://bench.test",
    BENCH_CONSUMER_TOKEN: "lbk_session_0001",
    BENCH_FLEET_TOKEN: "fleet_0001",
    BENCH_PROPOSAL_DOMAIN: "legal",
  };
  // 齐备
  assert.deepEqual(resolveConfig(full), {
    url: "http://bench.test", token: "lbk_session_0001", domain: "legal", mode: "session", fleetRef: "",
  });
  assert.deepEqual(resolveOpsConfig(full), {
    url: "http://bench.test", token: "fleet_0001", domain: "legal",
  });
  // url 缺失：两面都拒绝，且都点名 BENCH_URL
  for (const fn of [resolveConfig, resolveOpsConfig]) {
    assert.throws(() => fn({ ...full, BENCH_URL: "" }), (err) => {
      assert.equal(err.kind, "config");
      assert.equal(err.retryable, false);
      assert.match(err.message, /BENCH_URL/);
      return true;
    });
  }
  // proposal 缺 token：只有提案面拒绝；机器面不受影响（凭据面不可互换也要互不牵连）
  assert.throws(() => resolveConfig({ ...full, BENCH_CONSUMER_TOKEN: "" }), /BENCH_CONSUMER_TOKEN/);
  assert.equal(resolveOpsConfig({ ...full, BENCH_CONSUMER_TOKEN: "" }).token, "fleet_0001");
  // machine 缺 token：只有机器面拒绝，并解释「另一枚值顶不上」
  assert.throws(() => resolveOpsConfig({ ...full, BENCH_FLEET_TOKEN: "" }), (err) => {
    assert.match(err.message, /BENCH_FLEET_TOKEN/);
    assert.match(err.message, /BENCH_CONSUMER_TOKEN belongs to the proposal face/);
    return true;
  });
  assert.equal(resolveConfig({ ...full, BENCH_FLEET_TOKEN: "" }).token, "lbk_session_0001");
});

test("机器面不吃坏模式名，提案面照旧拒绝（合并不能把一面的校验漏给另一面）", async () => {
  const { resolveConfig, MODES } = await import("../lib/bench-proposal-client.js");
  const { resolveOpsConfig } = await import("../lib/bench-ops-client.js");
  const env = {
    BENCH_URL: "http://bench.test",
    BENCH_CONSUMER_TOKEN: "lbk_session_0001",
    BENCH_FLEET_TOKEN: "fleet_0001",
    BENCH_PROPOSAL_DOMAIN: "legal",
    BENCH_PROPOSAL_MODE: "machin",
  };
  assert.throws(() => resolveConfig(env), (err) => err.kind === "config" && /machin/.test(err.message));
  assert.equal(resolveOpsConfig(env).token, "fleet_0001");
  // 合法机器模式选另一枚令牌，且一步都不多。
  const machine = resolveConfig({ ...env, BENCH_PROPOSAL_MODE: MODES.MACHINE, BENCH_FLEET_REF: "fleet_a" });
  assert.equal(machine.token, "fleet_0001");
  assert.equal(machine.mode, "machine");
});

test("无第二份 BENCH_URL 解析：lib/ 里只有 bench-config.js 真的解析它", () => {
  const files = ["lib/bench-proposal-client.js", "lib/bench-ops-client.js", "lib/bench-config.js", "lib/bench-turn-writeback.js"];
  const parsers = files.filter((f) => {
    const text = readFileSync(join(ROOT, f), "utf8");
    // 解析 = 读环境变量并规范化（不是注释里提到这个名字）。
    return /String\(\s*env(?:\[[^\]]*\]|\.BENCH_URL)\s*\|\|[^)]*\)\s*\.trim\(\)/.test(text);
  });
  assert.deepEqual(parsers, ["lib/bench-config.js"]);
});
