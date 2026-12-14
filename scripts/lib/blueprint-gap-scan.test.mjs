// blueprintGapScan 判据（「持续优化」链的核心：缺口必须既不是恒绿也不是恒红）。
// 正例：有域无蓝图、无人认领 → 计为缺口；
// 负例：蓝图 covers 与 in-flight plan claimed 两条豁免路径都要放行。
import test from "node:test";
import assert from "node:assert/strict";
import { blueprintGapScan } from "./blueprint-gap-scan.mjs";

const domains = ["alpha", "beta", "gamma"];

test("正例：无蓝图且无人认领的域计为缺口（保持 domains 顺序）", () => {
  const r = blueprintGapScan({ domains, blueprints: [{ uses: { domains: ["alpha"] } }], claimedDomains: [] });
  assert.deepEqual(r.gaps, ["beta", "gamma"]);
  assert.deepEqual(r.covered, ["alpha"]);
});

test("负例：蓝图覆盖的域不算缺口", () => {
  const r = blueprintGapScan({ domains, blueprints: [{ uses: { domains: ["alpha", "beta", "gamma"] } }], claimedDomains: [] });
  assert.deepEqual(r.gaps, []);
});

test("负例：在途 plan 认领的域不算缺口（提案已立未落地）", () => {
  const r = blueprintGapScan({ domains, blueprints: [], claimedDomains: ["beta"] });
  assert.deepEqual(r.gaps, ["alpha", "gamma"]);
  assert.deepEqual(r.claimed, ["beta"]);
});

test("判据有区分度：真实仓当前全绿（回归哨兵——新增域没配蓝图时这里会变红）", async () => {
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const { runGapScan } = await import("./blueprint-gap-scan.mjs");
  const r = await runGapScan({ repoRoot });
  assert.deepEqual(r.gaps, [], `存在无蓝图缺口域: ${r.gaps.join(", ")}（补 product-blueprints/<domain>.yaml 或在途 plan 认领）`);
});

// ── discovery union (blueprint-discovery-beyond-registry 1.1) ────────────────
// 判据：注册表（domains.json）不再是唯一视野。能力图里未注册的面必须被看见；
// 两图都覆盖的面只报一次（作为域，不是未注册面）。

test("正例：能力图里未注册进 domains.json 的面必须出现在 unregisteredSurfaces", () => {
  const r = blueprintGapScan({
    domains: ["alpha"],
    blueprints: [],
    claimedDomains: [],
    capabilitySurfaces: ["alpha", "data-intelligence", "crawl-platform"],
  });
  assert.deepEqual(r.unregisteredSurfaces, ["crawl-platform", "data-intelligence"], "有序：日志要可 diff");
  assert.deepEqual(r.gaps, ["alpha"], "未注册面是 metric，不得混进 gaps");
});

test("负例：两图都覆盖的面不得重复报告（已在 domains.json 的面不进 unregisteredSurfaces）", () => {
  const r = blueprintGapScan({
    domains: ["alpha", "beta"],
    blueprints: [{ uses: { domains: ["alpha", "beta"] } }],
    claimedDomains: [],
    capabilitySurfaces: ["alpha", "beta"],
  });
  assert.deepEqual(r.unregisteredSurfaces, []);
  assert.deepEqual(r.gaps, []);
});

test("多源并集：蓝图 uses.capabilities 引用的面即使不在能力图里也算已存在", () => {
  const r = blueprintGapScan({
    domains: ["alpha"],
    blueprints: [{ uses: { domains: ["alpha"], capabilities: ["cap-z"] } }],
    claimedDomains: [],
    capabilitySurfaces: [],
  });
  assert.deepEqual(r.unregisteredSurfaces, ["cap-z"]);
});

// 注册表不得是发现的闸门：蓝图用 uses.domains 声明的域就是该面自己的身份。
// 真仓形状（career.yaml）只改一处——声明的 id 还没进 domains.json。改前实测：
// unregisteredSurfaces=[] 且 gaps 里也没有它（两条路一起漏）。
test("正例：蓝图声明的域若未注册，必须出现在 unregisteredSurfaces（不得被文件名顶替）", () => {
  const r = blueprintGapScan({
    domains: ["alpha"],
    blueprints: [{ file: "career.yaml", uses: { domains: ["pending-face"] } }],
    claimedDomains: [],
  });
  assert.deepEqual(r.unregisteredSurfaces, ["pending-face"], "声明的域 id 就是身份，不是文件名 career");
  assert.deepEqual(r.gaps, ["alpha"], "未注册面是 metric，不得混进 gaps（注册仍归人裁决）");
});

test("负例：声明的域已注册时不得再报一次（同一面一个 id）", () => {
  const r = blueprintGapScan({
    domains: ["pending-face"],
    blueprints: [{ file: "career.yaml", uses: { domains: ["pending-face"] } }],
    claimedDomains: [],
  });
  assert.deepEqual(r.unregisteredSurfaces, []);
  assert.deepEqual(r.gaps, []);
});

// 第三源（proposal:30-33「已存在蓝图文件名」）：只靠一份蓝图文件存在、且在注册表
// 里没有身份的面，必须被看见——ops / tide / facet-core / wire-platform 的形态。
test("正例：不声明 uses.domains 的蓝图文件，其文件名本身就是未注册面", () => {
  const r = blueprintGapScan({
    domains: ["alpha"],
    blueprints: [
      { file: "ops.yaml", schema: "product-blueprint/v1" },
      { file: "product-blueprints/facet-core.yaml", uses: { components: ["x"] } },
      { file: "alpha.yaml", uses: { domains: ["alpha"] } },
    ],
    claimedDomains: [],
  });
  assert.deepEqual(r.unregisteredSurfaces, ["facet-core", "ops"]);
});

test("负例：声明了 uses.domains 的蓝图不得把文件名再报一次（一个面不报两个 id）", () => {
  // 真仓 career.yaml：uses.domains=[commitment-market]（已注册）。若把文件名 career
  // 也算未注册面，同一产品面会被提案泵当成两个缺口。
  const r = blueprintGapScan({
    domains: ["commitment-market"],
    blueprints: [{ file: "career.yaml", uses: { domains: ["commitment-market"] } }],
    claimedDomains: [],
  });
  assert.deepEqual(r.gaps, []);
  assert.deepEqual(r.unregisteredSurfaces, []);
});

test("负例：蓝图文件名已注册进 domains.json 时不算未注册面", () => {
  const r = blueprintGapScan({
    domains: ["ops"],
    blueprints: [{ file: "ops.yaml" }],
    claimedDomains: [],
  });
  assert.deepEqual(r.unregisteredSurfaces, []);
});

test("真仓哨兵：unregisteredSurfaces 必须非空（能力面躺着没人看见 = 假绿）", async () => {
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const { runGapScan, loadDomainsJson, loadCapabilitySurfaces, loadBlueprints } = await import("./blueprint-gap-scan.mjs");
  const capabilitySlugs = loadCapabilitySurfaces({ repoRoot });
  assert.ok(capabilitySlugs.length > 0, "真实仓必须有一张能力图 site-plaza/capability-domains.json");
  const r = await runGapScan({ repoRoot });
  // 2026-12-14 普查：12 个能力面 + 4 个只靠蓝图文件存在的面全部未注册。大于零即证明
  // 发现机制走到了真实数据（不钉死计数——人把面注册进 domains.json 是期望的后续动作）。
  assert.ok(
    r.unregisteredSurfaces.length > 0,
    `unregisteredSurfaces=${r.unregisteredSurfaces.length}——能力图 ${capabilitySlugs.length} 个面在注册表里一个都没看见`
  );
  // 负例在真实数据上：注册面绝不能重复报告。
  const registered = new Set(loadDomainsJson({ repoRoot }));
  assert.deepEqual(
    r.unregisteredSurfaces.filter((s) => registered.has(s)),
    [],
    "已注册的面不得出现在 unregisteredSurfaces"
  );
  // 接线哨兵（review 2026-12-14 round1 理由 3）：只断言 length>0 时，runGapScan 漏传
  // loadCapabilitySurfaces 仍会绿——真仓蓝图的 uses.capabilities 恰好覆盖 3 个 slug。
  // 改为逐个面点名：能力图里每个未注册 slug 都必须在场。
  const bps = loadBlueprints({ repoRoot });
  const missingCap = capabilitySlugs.filter((s) => !registered.has(s) && !r.unregisteredSurfaces.includes(s));
  assert.deepEqual(missingCap, [], `能力图未注册面未被发现: ${missingCap.join(", ")}`);
  // 第三源同样点名：只靠蓝图文件存在的面必须出现（已注册的除外）。
  const fileOnly = bps
    .filter((bp) => !(Array.isArray(bp?.uses?.domains) && bp.uses.domains.length > 0))
    .map((bp) => path.basename(bp.file ?? "").replace(/\.ya?ml$/i, ""))
    .filter(Boolean);
  const missingFileOnly = fileOnly.filter((id) => !registered.has(id) && !r.unregisteredSurfaces.includes(id));
  assert.deepEqual(missingFileOnly, [], `只靠蓝图文件存在的面未被发现: ${missingFileOnly.join(", ")}`);
  // 第二源（uses.domains 声明的面）：今天声明的 16 个 id 全已注册，所以这里断言为空——
  // 这是真实数据上的不变量：哪天有人先写蓝图、后注册，这条会点出该面有没有被看见。
  const declared = bps.flatMap((bp) => (Array.isArray(bp?.uses?.domains) ? bp.uses.domains : []));
  const missingDeclared = [...new Set(declared)].filter((d) => !registered.has(d) && !r.unregisteredSurfaces.includes(d));
  assert.deepEqual(missingDeclared, [], `蓝图声明但未注册的面未被发现: ${missingDeclared.join(", ")}`);
  // 反向：报出来的每个面都必须能追到仓内三源之一，不许凭空冒出 id。
  const traceable = new Set([...capabilitySlugs, ...fileOnly, ...declared]);
  assert.deepEqual(r.unregisteredSurfaces.filter((s) => !traceable.has(s)), [], "unregisteredSurfaces 出现无来源 id");
});

test("depthByDomain: 按域合计故事数、gap 排序、多板同域求和", async () => {
  const { depthByDomain } = await import("./blueprint-gap-scan.mjs");
  const mk = (domains, stories, faces) => ({
    uses: { domains },
    outcomes: Array.from({ length: faces }, (_, i) => ({ id: `O${i}` })),
    roles: [{ id: "R1" }],
    user_stories: Array.from({ length: stories }, (_, i) => ({ id: `S${i}`, domains: [domains[0]], acceptance: [{ id: "A1" }, { id: "A2" }] })),
  });
  const rows = depthByDomain([mk(["a"], 3, 3), mk(["a"], 2, 1), mk(["b"], 1, 2)]);
  const a = rows.find((r) => r.domain === "a");
  // a: 两板故事合计 5；entryFaces 取最大板 (3+1=4) → target 8 → gap 3
  assert.equal(a.stories, 5);
  assert.equal(a.entryFaces, 4);
  assert.equal(a.depthGap, 3);
  const b = rows.find((r) => r.domain === "b");
  assert.equal(b.depthGap, (2 + 1) * 2 - 1);
  // 负例：无 uses.domains 的蓝图不产生行
  assert.deepEqual(depthByDomain([{ uses: { components: ["X"] }, user_stories: [{ id: "S", domains: ["a"] }] }]), []);
});

test("suggestionAction: 浅域信号不被「无缺失域」吞掉（判据域对称性回归）", async () => {
  const { suggestionAction } = await import("./blueprint-gap-scan.mjs");
  const depth = [{ domain: "a", depthGap: 5 }];
  // 16 域全覆盖 + 有浅域 → 必须发声（旧实现 gaps=[] 即 silent）
  assert.equal(suggestionAction({ gaps: [], depthGaps: depth, dryRun: true }), "print-only");
  assert.equal(suggestionAction({ gaps: [], depthGaps: depth, prevDepthGaps: [] }), "print-and-emit");
  // 浅域读数未变 → 寂静（15s 泵不刷屏）
  assert.equal(suggestionAction({ gaps: [], depthGaps: depth, prevDepthGaps: depth }), "silent");
  // 两类都空 → 寂静
  assert.equal(suggestionAction({ gaps: [], depthGaps: [] }), "silent");
});
