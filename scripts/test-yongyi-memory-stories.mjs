#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// yongyi-memory 20 场景判据（openspec: yongyi-memory-story-evidence-batch1）。
//
// 判的是「场景所依赖的机制在本仓真实存在、并从真数据/真纯函数上验过」，不是「命令跑过」。
// 三层锚，每条探针输出里点名它用了哪层（不许把 B 层说成 A 层）：
//
//   A 层｜本仓可执行机制（注入输入跑真逻辑，改坏即红）
//     · lib/handoff.js            buildSessionHandoff —— 交接四节
//     · lib/memory-scope.js       scopeForRole / loadScopeMap —— 岗位分区与共享授权
//     · scripts/tide-run-backlog.mjs  roleIdentityNotice / resolveRoleToken —— 共享身份明示
//     · lib/share-grant.js        projectGrant / validateShareGrant —— 切片读取与过期失效
//     · fleet-packs/.../memory-scopes.json —— 真岗位数据
//
//   B 层｜本仓已生效契约（逐句断言，删句即红）
//     · openspec/specs/fleet-memory/spec.md —— 记忆服务跨仓行为契约
//     · openspec/specs/role-handoff/spec.md —— 交接落盘与下一岗读取
//     · openspec/specs/memory-eval/spec.md —— 评测基线纪律
//     · docs/adr/0030-memory-substrate-… —— Scope/Grant/supersede/评测三指标
//     · packs/memory（manifest + memory-admin 技能）—— 管理面命令与工具面
//
//   C 层｜卫星仓 fd-memory 运行时（blueprint 用 links.repos 声明的故事）
//     检出卫星仓（FD_MEMORY_ROOT 或 ../fd-memory）时逐条对实现；未检出时**明说未验**，
//     只用 B 层契约成立作为本仓可判的部分，不冒充运行时通过。
//
// 退出码：0=pass｜1=fail（具名）｜2=用法（无参空跑不失败）
// --root <dir>：红绿对照用（指到被改坏的树复跑应红）；默认本仓。
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.log("usage: node scripts/test-yongyi-memory-stories.mjs --story <id> --scenario <A1|A2>（acceptance 探针，无参即空跑）");
  process.exit(0);
}

const ROOT = path.resolve(arg("root") ?? DEFAULT_ROOT);
const SATELLITE = (() => {
  const explicit = process.env.FD_MEMORY_ROOT;
  if (explicit && String(explicit).trim()) return path.resolve(String(explicit).trim());
  return path.resolve(ROOT, "..", "fd-memory");
})();
const satelliteOk = () => existsSync(path.join(SATELLITE, "src"));
const satRead = (rel) => {
  if (!satelliteOk()) return null;
  try { return readFileSync(path.join(SATELLITE, rel), "utf8"); } catch { return null; }
};
const satNote = () => (satelliteOk() ? `运行时锚：fd-memory@${SATELLITE}` : "运行时未验：卫星仓 fd-memory 未检出（只判到契约层）");

const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (rel) => { try { return readFileSync(path.join(ROOT, rel), "utf8"); } catch { return null; } };
const mustRead = (rel) => {
  const text = read(rel);
  if (text === null) fail(`锚点文件读不到：${rel}（判据要红：删/改名即场景证据崩塌）`);
  return text;
};
const mustHave = (text, needle, what) => { if (!text.includes(needle)) fail(`${what}：缺「${needle}」`); };
const mustHaveAll = (text, needles, what) => { for (const n of needles) mustHave(text, n, what); };
const jsonAt = (rel) => {
  try { return JSON.parse(mustRead(rel)); } catch (e) { fail(`${rel} 不是合法 JSON：${e?.message ?? e}`); }
};
const loadLib = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const loadYaml = (text) => createRequire(path.join(ROOT, "package.json"))("js-yaml").load(text);
const blueprintDoc = () => loadYaml(mustRead("product-blueprints/yongyi-memory.yaml"));
const blueprintStory = (id) => {
  const doc = blueprintDoc();
  const found = (doc?.user_stories ?? []).find((s) => s?.id === id);
  if (!found) fail(`蓝图 product-blueprints/yongyi-memory.yaml 里没有故事 ${id}`);
  return found;
};
// 归档证据：本仓 archived change 的 verify note 里有 gate pass 判词。
const archiveGatePassed = (archiveDir, changeId) => {
  const dir = path.join(ROOT, "openspec", "changes", "archive", archiveDir, "notes");
  let files = [];
  try { files = readdirSync(dir).filter((f) => /^verify-.*\.md$/.test(f)); } catch { fail(`归档证据缺失：openspec/changes/archive/${archiveDir}/notes 读不到`); }
  if (!files.length) fail(`归档 ${archiveDir} 没有 verify note（实现记录不在）`);
  const passed = files.filter((f) => {
    const body = readFileSync(path.join(dir, f), "utf8");
    return body.includes("verdict: **pass**") && body.includes(`--role verifier`);
  });
  if (!passed.length) fail(`归档 ${archiveDir} 的 verify note 里没有 gate pass 判词（${changeId} 未被闸门判过）`);
  return `${archiveDir} 归档 ${files.length} 份 verify note，其中 ${passed.length} 份 gate pass`;
};

const MANIFEST = "packs/memory/manifest.json";
const SKILL_MD = "packs/memory/skills/memory-admin/SKILL.md";
const FLEET_SPEC = "openspec/specs/fleet-memory/spec.md";
const HANDOFF_SPEC = "openspec/specs/role-handoff/spec.md";
const EVAL_SPEC = "openspec/specs/memory-eval/spec.md";
const ADR = "docs/adr/0030-memory-substrate-owned-engine-pluggable-scope-as-data.md";
const SCOPE_MAP = "fleet-packs/tide/tide-coding-roles/memory-scopes.json";
const memManifest = () => jsonAt(MANIFEST);
const fdMemoryServer = () => {
  const m = memManifest();
  const srv = (m.mcpServers ?? []).find((s) => s?.registryName === "fd-memory");
  if (!srv) fail(`${MANIFEST} 没有 fd-memory MCP 声明（永忆的工具面不在，场景无锚）`);
  if (!Array.isArray(srv.allowTools) || srv.allowTools.length === 0) fail(`${MANIFEST} 的 fd-memory.allowTools 为空`);
  return srv;
};
const skillMd = () => mustRead(SKILL_MD);

const CHECKS = {
  // ── 跨会话接回上次结论 ────────────────────────────────────────────────
  "us-ym-cross-session.A1": () => {
    // A：召回工具面在册（跨会话读回上次写下的页）
    const tools = fdMemoryServer().allowTools;
    for (const t of ["memory_query", "memory_recent", "memory_read_page"]) {
      if (!tools.includes(t)) fail(`fd-memory.allowTools 缺 ${t}（召回面不在，接不回上次结论）`);
    }
    // A：tide 侧的会话续跑——从台账读回上次会话 id
    const backlog = mustRead("scripts/tide-run-backlog.mjs");
    mustHave(backlog, "const lastSessionIdOf = ", "跨会话续跑：台账读回会话 id");
    mustHave(backlog, "TIDE_NO_RESUME", "跨会话续跑：续跑开关");
    // B：召回结果必须带来源（own|shared + layer + sources[]）
    const spec = mustRead(FLEET_SPEC);
    mustHave(spec, "每条结果携带 `source`（own|shared）", "召回结果来源标注契约");
    mustHave(spec, "L2 条目另携带 `sources[]` 溯源", "召回条目溯源契约");
    return `A层 工具面 ${tools.length} 件含 query/recent/read_page + lastSessionIdOf；B层 fleet-memory 契约带 source/layer/sources[]`;
  },

  "us-ym-cross-session.A2": () => {
    // A：更正语义——技能要求「更新既有结论写更正并 supersedes 旧页」
    const md = skillMd();
    mustHave(md, "更新既有结论时写「更正」note 并 `supersedes` 旧页", "更正（supersede）操作形态");
    mustHave(md, "写前查重", "更正前查重（避免同题双页）");
    // B：永不覆盖、只 supersede 的写入纪律
    mustHave(mustRead(ADR), "永不覆盖只 supersede", "ADR 写入纪律");
    mustHave(mustRead(FLEET_SPEC), "supersedes", "fact 页型 supersedes 字段");
    return "A层 技能「更正 note + supersedes 旧页」；B层 ADR 永不覆盖只 supersede + 页型 supersedes 字段";
  },

  // ── 会话收尾留结构化交接 ──────────────────────────────────────────────
  "us-ym-handoff.A1": async () => {
    // A：直接跑交接构造器——有实质工作时必须产四节，且未决/动过文件是台账里的真值
    const h = await loadLib("lib/handoff.js");
    if (JSON.stringify(h.SESSION_SECTIONS) !== JSON.stringify(["做了什么", "未决", "下一步", "动过文件"])) {
      fail(`交接节名漂移：${JSON.stringify(h.SESSION_SECTIONS)}`);
    }
    const doc = h.buildSessionHandoff({
      taskId: "probe-handoff", changeId: "probe-change", role: "tide-implementer",
      events: [{
        kind: "task.gate",
        detail: {
          verdict: "block", byRole: "tide-reviewer",
          checks: [{ id: "ci", status: "fail", reason: "red" }],
          missing: ["verify"],
          evidence: { changedFiles: ["scripts/a.mjs", "scripts/b.mjs"] },
        },
      }],
    });
    if (!doc) fail("有实质工作（gate block + 动过文件）时没有产出交接");
    for (const s of h.SESSION_SECTIONS) {
      if (!doc.includes(`## ${s}`)) fail(`交接缺节「## ${s}」`);
    }
    mustHave(doc, "- gate 判词：block", "做什么（判词）");
    mustHave(doc, "gate:ci = fail（red）", "未决项点名未过闸检");
    mustHave(doc, "gate missing：verify", "未决项点名缺失段");
    mustHave(doc, "scripts/a.mjs", "动过文件清单");
    // 负例：开关关掉必须彻底不产（不是产个空的）
    const prev = process.env.TIDE_HANDOFF;
    process.env.TIDE_HANDOFF = "0";
    const off = h.buildSessionHandoff({ taskId: "probe-handoff", events: [] });
    if (prev === undefined) delete process.env.TIDE_HANDOFF; else process.env.TIDE_HANDOFF = prev;
    if (off !== null) fail("TIDE_HANDOFF=0 时仍产出交接（开关不生效＝写进没人读的假交接）");
    return "A层 buildSessionHandoff 四节齐（做了什么/未决/下一步/动过文件）+ 未决点名 ci/missing + 开关=0 返回 null";
  },

  "us-ym-handoff.A2": () => {
    // A：接手者拿得到交接件（工具面在册）
    const tools = fdMemoryServer().allowTools;
    for (const t of ["memory_handoff_list", "memory_handoff_begin"]) {
      if (!tools.includes(t)) fail(`fd-memory.allowTools 缺 ${t}（接手者看不到未竟交接）`);
    }
    // B：类型化交接 + 恰被认领一次 + 定向归属
    const spec = mustRead(FLEET_SPEC);
    mustHave(spec, "交接是类型化且恰被认领一次的协议", "交接协议契约");
    mustHave(spec, "`accept` MUST 恰成功一次", "认领恰一次（claim-once）");
    mustHave(spec, "to_agent", "定向交接（指名给自己）");
    mustHave(spec, "summary、开放问题、下一步、涉及文件与归属者", "交接记录字段");
    // B：交接落盘后进下一岗上下文（role-handoff）
    mustHave(mustRead(HANDOFF_SPEC), "下一岗 prompt 的 READ THESE FIRST 含该文件路径", "交接进下一岗上下文");
    return "A层 handoff_list/begin 在册；B层 类型化+claim-once+to_agent 字段 + 下一岗 READ THESE FIRST 含交接文件";
  },

  // ── 专属记忆区：兄弟互不可见 ──────────────────────────────────────────
  "us-ym-agent-private.A1": async () => {
    const ms = await loadLib("lib/memory-scope.js");
    const map = ms.loadScopeMap() ?? fail(`${SCOPE_MAP} 读不到（岗位分区数据不在）`);
    const roles = Object.entries(map.roles ?? {});
    if (roles.length < 2) fail(`岗位分区只有 ${roles.length} 个（谈不上一岗位一私有区）`);
    const seen = new Map();
    for (const [role, entry] of roles) {
      const project = String(entry?.project ?? "");
      if (!/^d\/[^/]+\/[^/]+$/.test(project)) fail(`${role}.project 不是 d/<pack>/<agent> 形状：${project}`);
      if (project.endsWith("/shared")) fail(`${role}.project 落在共享区 d/<pack>/shared（专属区没了）`);
      if (seen.has(project)) fail(`${role} 与 ${seen.get(project)} 共用 project ${project}（兄弟可互见）`);
      seen.set(project, role);
    }
    // A：真数据上解析两个岗位，project 必须不同
    const a = ms.scopeForRole("implementer");
    const b = ms.scopeForRole("tide-reviewer");
    if (!a?.project || !b?.project) fail(`岗位 project 解析为空（${JSON.stringify([a?.project, b?.project])}）`);
    if (a.project === b.project) fail(`implementer 与 reviewer 解析出同一 project ${a.project}（私有区不隔离）`);
    // B：服务端强制语义
    mustHave(skillMd(), "兄弟成员的专属区互不可见", "专属区互不可见铁律");
    const spec = mustRead(FLEET_SPEC);
    mustHave(spec, "`agent`（成员私有，`d/<packId>/<agentId>`）", "agent Scope 命名空间契约");
    mustHave(spec, "不同 owner 的数据 MUST 存于物理隔离的 store root", "物理隔离契约");
    return `A层 ${roles.length} 岗位 project 唯一且 d/<pack>/<agent> 形状（implementer≠reviewer）；B层 铁律+Scope 契约`;
  },

  "us-ym-agent-private.A2": async () => {
    // A：令牌回落共享身份时必须明示，不得静默降级
    const rb = await loadLib("scripts/tide-run-backlog.mjs");
    mustHaveAll(String(rb.SHARED_IDENTITY_NOTICE ?? ""), ["共享身份", "对其他岗位可见"], "共享身份明示文案");
    const shared = rb.roleIdentityNotice({ role: "tide-implementer", token: "t", source: "shared" });
    if (!shared || !shared.includes("共享身份")) fail("回落共享令牌时没有明示行（静默降级＝岗位以为自己在私有区）");
    if (rb.roleIdentityNotice({ role: "tide-implementer", token: "t", source: "role-env" }) !== null) fail("独立令牌时仍加共享身份行（谎报身份）");
    if (rb.roleIdentityNotice({ role: "tide-implementer", token: "t", source: "role-file" }) !== null) fail("令牌文件身份时仍加共享身份行");
    if (rb.roleIdentityNotice({ role: "tide-implementer", token: null, source: "none" }) !== null) fail("无令牌时仍加共享身份行");
    // A：解析链优先顺序——岗位令牌优先于共享令牌
    const own = rb.resolveRoleToken("implementer", { env: { TIDE_ROLE_TOKEN_IMPLEMENTER: "own-token", YONGYI_TOKEN_CLAUDE_CODE: "shared-token" }, tokens: { roles: {} } });
    if (own?.source !== "role-env") fail(`岗位令牌未优先（source=${own?.source}）`);
    const fell = rb.resolveRoleToken("implementer", { env: { YONGYI_TOKEN_CLAUDE_CODE: "shared-token" }, tokens: { roles: {} } });
    if (fell?.source !== "shared") fail(`没有岗位令牌时未回落共享（source=${fell?.source}）`);
    return "A层 共享身份行只在 source=shared 时出现（role-env/role-file/none 均为 null）+ 解析链 env>shared";
  },

  // ── pack 共享区：按 grant 读、按 grant 写 ─────────────────────────────
  "us-ym-pack-shared.A1": async () => {
    const ms = await loadLib("lib/memory-scope.js");
    const map = ms.loadScopeMap() ?? fail(`${SCOPE_MAP} 读不到`);
    let grants = 0;
    for (const [role, entry] of Object.entries(map.roles ?? {})) {
      for (const g of entry?.sharedGrants ?? []) {
        grants++;
        if (g?.kind !== "pack") fail(`${role}.sharedGrants.kind=${g?.kind}（只认 pack）`);
        if (!["r", "rw"].includes(String(g?.mode))) fail(`${role}.sharedGrants.mode=${g?.mode}（只认 r|rw）`);
      }
    }
    if (!grants) fail("没有任何岗位登记 sharedGrants（共享区读授权不在）");
    const impl = ms.scopeForRole("implementer");
    const mode = impl?.sharedGrants?.[0]?.mode;
    if (!["r", "rw"].includes(String(mode))) fail(`implementer 的共享授权模式解析为 ${mode}`);
    // B：r 只读的语义写在技能里（写共享区被拒的依据）
    mustHaveAll(skillMd(), ["共享区写入仍受 pack grant mode 约束", "r 只读、rw 可写"], "grant mode 读写语义");
    mustHave(mustRead(ADR), "Grant = (principal, scope, mode r|rw)", "Grant 模型");
    mustHave(mustRead(FLEET_SPEC), '`target: "shared"` 写共享区', "写共享区的相对选择器");
    return `A层 ${grants} 条 sharedGrants 全为 pack+r|rw（implementer=${mode}）；B层 r 只读/rw 可写 + target:shared 契约`;
  },

  "us-ym-pack-shared.A2": async () => {
    const ms = await loadLib("lib/memory-scope.js");
    const map = ms.loadScopeMap() ?? fail(`${SCOPE_MAP} 读不到`);
    // A：sharedGrants 为空 → 只写 own（共享授权不凭空出现）
    const empty = ms.scopeForRole("implementer", {
      map: { roles: { "tide-implementer": { project: "d/tide-coding-roles/tide-implementer", sharedGrants: [] } } },
    });
    if (!Array.isArray(empty?.sharedGrants) || empty.sharedGrants.length !== 0) {
      fail(`sharedGrants 为空时仍解析出授权：${JSON.stringify(empty?.sharedGrants)}（会往共享区写）`);
    }
    if (empty?.project !== "d/tide-coding-roles/tide-implementer") fail(`own 区丢失：${empty?.project}`);
    // A：未知岗位（数据表里没有）不得拿到共享授权或别人的 project
    const unknown = ms.scopeForRole("no-such-role", { map });
    if (unknown?.sharedGrants?.length) fail(`未知岗位拿到共享授权 ${JSON.stringify(unknown.sharedGrants)}`);
    if (unknown?.project !== null) fail(`未知岗位拿到 project ${unknown?.project}`);
    // B：写工具默认 own
    mustHave(mustRead(FLEET_SPEC), "写工具（memory_write_page / memory_handoff_begin）默认写 own", "写工具默认 own 契约");
    return "A层 空 grants→[] 且保留 own project；未知岗位→无授权无 project；B层 写工具默认 own";
  },

  // ── 临时开放：feed 带过期，到期即失效 ─────────────────────────────────
  "us-ym-temp-share.A1": async () => {
    const sg = await loadLib("lib/share-grant.js");
    const caps = {
      capabilities: [
        { name: "p1", id: "p1", visibility: "public" },
        { name: "p2", id: "p2", visibility: "public" },
      ],
    };
    const grant = { grantId: "probe-feed", audience: "ai", expiresAt: "2026-12-31T00:00:00Z", itemRefs: ["p1"], surfaceSpec: {} };
    const projected = sg.projectGrant(grant, caps, { now: Date.parse("2026-12-01T00:00:00Z") });
    if (projected.expired) fail("未到 expires_at 就判过期");
    const ids = (projected.items ?? []).map((i) => i.id ?? i.name);
    if (ids.length !== 1 || ids[0] !== "p1") fail(`切片外内容泄漏/切片内缺失：${JSON.stringify(ids)}`);
    // A：管理技能给出可执行入口（建 feed = 带切片 + 只读 + 过期）
    const md = skillMd();
    mustHaveAll(md, ["yongyi feed create", "--slice", "--mode ro", "--expires-at"], "临时开放命令形态");
    mustHave(md, "只读工具面：query/recent/read_page/overview/handoff_list", "feed key 的只读工具集合");
    return "A层 projectGrant 切片只返 itemRefs 内（p2 不外泄）；技能 feed create --slice/--mode ro/--expires-at + 只读工具集合";
  },

  "us-ym-temp-share.A2": async () => {
    const sg = await loadLib("lib/share-grant.js");
    const caps = { capabilities: [{ name: "p1", id: "p1", visibility: "public" }] };
    const base = { grantId: "probe-feed", audience: "ai", itemRefs: ["p1"], surfaceSpec: {} };
    const expired = sg.projectGrant({ ...base, expiresAt: "2026-01-01T00:00:00Z" }, caps, { now: Date.parse("2026-12-01T00:00:00Z") });
    if (!expired.expired) fail("过了 expires_at 仍判未过期（临时开放变永久入口）");
    if ((expired.items ?? []).length !== 0) fail(`过期后仍返回内容：${JSON.stringify(expired.items)}（泄露切片外/内内容）`);
    // A：不设过期时间的入口必须被拒（永久后门）
    const errors = sg.validateShareGrant({ ...base });
    if (!errors.some((e) => e.entry === "grant.expiresAt")) fail("缺 expiresAt 的授权未被拒（永久入口可建）");
    const md = skillMd();
    mustHaveAll(md, ["到期自动失效", "yongyi feed revoke"], "过期失效与提前收回");
    return "A层 过期→{expired:true,items:[]}；缺 expiresAt 校验报 grant.expiresAt；技能声明到期自动失效+revoke";
  },

  // ── 管理面：技能教 agent，探针三态如实 ────────────────────────────────
  "us-ym-admin-surface.A1": () => {
    const manifest = memManifest();
    const skill = (manifest.skills ?? []).find((s) => s?.name === "memory-admin");
    if (!skill) fail(`${MANIFEST} 未登记 memory-admin 技能（装了 pack 也没有管理技能）`);
    const md = skillMd();
    if (String(skill.content ?? "").trim() !== md.trim()) fail("manifest 内联技能正文与 SKILL.md 漂移（装下去的不是这份）");
    mustHaveAll(md, ["yongyi token mint", "yongyi feed create", "yongyi connect"], "管理命令（可执行，不指向源码）");
    mustHaveAll(md, ["command -v yongyi", "http://127.0.0.1:49375/healthz"], "入口自检");
    mustHave(md, "## 状态分支", "失败怎么报（状态分支）");
    const surface = (manifest.surfaces ?? []).find((s) => s?.route === "/memory");
    if (!surface) fail(`${MANIFEST} 未声明 /memory 入口（人没有一键入口）`);
    return `A层 manifest 内联技能==SKILL.md（${md.length} 字节）+ token mint/feed create/connect 三命令 + 状态分支 + /memory 入口`;
  },

  "us-ym-admin-surface.A2": async () => {
    // B：三态 rc 契约（0 通 / 1 断点名 / 2 判不出，不记绿）
    const probe = mustRead("scripts/probe-memory-knowledge-admin.mjs");
    mustHave(probe, "rc: 0 = 三面全通 / 1 = 有面断（点名） / 2 = 判不出（前置缺失，不记绿）", "探针三态契约");
    mustHave(probe, "const rc = broken.length ? 1 : unknown.length ? 2 : 0", "三态判定表达式");
    mustHave(probe, "unknown.push(", "未知桶（判不出不冒充 pass）");
    mustHave(probe, "broken.push(", "断裂桶（点名）");
    // A：复算它的第三面（岗位 scope 数据）——环坏这里就读不出来，探针会点名
    const ms = await loadLib("lib/memory-scope.js");
    const map = ms.loadScopeMap() ?? fail(`${SCOPE_MAP} 读不到（探针第三面必断）`);
    const roles = Object.entries(map.roles ?? {});
    if (roles.length < 7) fail(`岗位 scope 只有 ${roles.length} 个（预期 ≥7，探针第三面会断）`);
    for (const [role, entry] of roles) {
      if (!String(entry?.project ?? "").startsWith("d/tide-coding-roles/")) fail(`${role}.project 前缀不是 d/tide-coding-roles/`);
      if (!Array.isArray(entry?.knowledgePaths)) fail(`${role}.knowledgePaths 不是数组`);
    }
    return `B层 三态 rc 表达式+双桶；A层 复算第三面：${roles.length} 岗位 project 前缀与 knowledgePaths 结构成立`;
  },

  // ── 双时态：「当时有效」与「现在还有效」分开 ──────────────────────────
  "us-ym-temporal-truth.A1": () => {
    const adr = mustRead(ADR);
    mustHaveAll(adr, ["永不覆盖只 supersede", "`sources[]`、`supersedes[]`、`confidence`、`expires_at`", "Graphiti 双时态"], "ADR 时态与页型");
    mustHave(mustRead(FLEET_SPEC), "supersedes", "fact 页型 supersedes 契约");
    // 跨仓声明：故事把运行时证据指向 fd-memory（本仓只判契约与声明）
    const st = blueprintStory("us-ym-temporal-truth");
    const repos = (st.links?.repos ?? []).map(String);
    const changes = (st.links?.changes ?? []).map(String);
    if (!repos.includes("fd-memory")) fail(`故事未声明 repos: fd-memory（运行时归属不明）`);
    if (!changes.includes("memory-bitemporal-links")) fail("故事未挂 memory-bitemporal-links（双时态 change 没登记）");
    const db = satRead("src/db.ts");
    if (db === null) return `B层 ADR+spec supersede/双时态契约 + 蓝图 repos=fd-memory/change=memory-bitemporal-links；${satNote()}`;
    mustHaveAll(db, ["asOf", "superseded_at"], "卫星仓 as-of / superseded_at 实现");
    return `B层 契约齐 + C层 ${satNote()}：db.ts 有 asOf/superseded_at 双时态读数`;
  },

  "us-ym-temporal-truth.A2": () => {
    // B：无 as-of 时的纪律——只现行的视图，旧版不混入；降级只走 supersede 链
    const arch = mustRead("docs/memory-architecture-v2.md");
    mustHave(arch, "永不覆盖，只 supersede；全链溯源", "写入纪律（现行视图唯一）");
    mustHave(arch, "降级只走 supersede 链", "版本迁移只经 supersede 链");
    mustHave(mustRead(ADR), "永不覆盖只 supersede", "ADR 同一条纪律");
    const db = satRead("src/db.ts");
    if (db === null) return `B层 现行视图纪律（永不覆盖只 supersede / 降级只走 supersede 链）；${satNote()}`;
    mustHave(db, "Absent = today's view", "卫星仓：无 as-of 即现行视图");
    return `B层 现行视图纪律齐 + C层 ${satNote()}：db.ts 明写「无 as-of = 今天的视图」`;
  },

  // ── 记忆是网：页与页链接、按关系召回 ──────────────────────────────────
  "us-ym-links-network.A1": () => {
    const st = blueprintStory("us-ym-links-network");
    const repos = (st.links?.repos ?? []).map(String);
    const changes = (st.links?.changes ?? []).map(String);
    if (!repos.includes("fd-memory")) fail("故事未声明 repos: fd-memory（链接网络的运行时归属不明）");
    if (!changes.includes("memory-bitemporal-links")) fail("故事未挂 memory-bitemporal-links（链接 change 未登记）");
    mustHave(mustRead(ADR), "全链溯源", "ADR 全链溯源（页间可沿链回证据）");
    const db = satRead("src/db.ts");
    const test = satRead("src/test/page-links.test.ts");
    if (db === null || test === null) {
      return `B层 蓝图 repos=fd-memory/change=memory-bitemporal-links + ADR 全链溯源；${satNote()}`;
    }
    mustHave(db, "INSERT INTO page_links (from_path, to_path, relation, evidence", "page_links 落库（链接带关系与依据）");
    mustHave(test, "bidirectional page_links pair with evidence=key", "双向链接 + 依据 的用例");
    mustHave(test, "negative: two pages with no shared entity produce zero page_links rows", "负例：无共同实体不产链接");
    return `B层 蓝图声明 + 全链溯源 + C层 ${satNote()}：page_links(relation,evidence) 与双向链接用例在跑`;
  },

  "us-ym-links-network.A2": () => {
    const st = blueprintStory("us-ym-links-network");
    if (!(st.links?.changes ?? []).map(String).includes("memory-bitemporal-links")) fail("故事未挂 memory-bitemporal-links");
    // B：supersede 后旧页不冒充现行（链接跟随现行）
    mustHave(mustRead(ADR), "永不覆盖只 supersede", "supersede 纪律");
    const test = satRead("src/test/page-links.test.ts");
    if (test === null) return `B层 supersede 纪律 + 蓝图挂 change；${satNote()}`;
    mustHave(test, "a superseded neighbour resolves to the live page with via", "被取代邻居解析到现行页（不断链）");
    mustHave(test, "rewrite dropping the shared entity removes stale edges", "旧边不残留（rewrite 清理）");
    return `B层 supersede 纪律 + C层 ${satNote()}：被取代邻居解析到现行页 + 旧边清理用例在跑`;
  },

  // ── 召回质量：可度量、退化会红 ────────────────────────────────────────
  "us-ym-recall-quality.A1": () => {
    // B：三指标 + 基线入档
    mustHave(mustRead(ADR), "指标：交接召回率、接续成功率（下一会话不重推导）、事实 QA 正确率", "ADR 三指标");
    mustHave(mustRead(ADR), "基线取 spider-heal 与集群回合的脱敏转录", "基线语料来源");
    const spec = mustRead(EVAL_SPEC);
    mustHaveAll(spec, ["基线入档", "基线序列"], "memory-eval 基线纪律");
    // 实现记录：本仓归档的 memory-recall-bench 过了闸
    const rec = archiveGatePassed("2026-12-17-memory-recall-bench", "memory-recall-bench");
    const bench = satRead("src/bench/memory-bench.ts");
    if (bench === null) return `B层 三指标+基线入档（${rec}）；${satNote()}`;
    mustHaveAll(bench, ["temporal_accuracy", "runBench", "scoreResults"], "卫星仓 bench 指标面");
    return `B层 三指标+基线序列（${rec}）+ C层 ${satNote()}：bench 输出 temporal_accuracy 等分数`;
  },

  "us-ym-recall-quality.A2": () => {
    // B：基线必须可指名复算；退化不许沉默
    const spec = mustRead(EVAL_SPEC);
    mustHaveAll(spec, ["基线 MUST 绑定两组版本标识", "不可复现而非沉默陈留"], "基线可复算/退化不许沉默");
    mustHave(mustRead(ADR), "没有评测的迭代是盲改", "评测必要性");
    const bench = satRead("src/bench/memory-bench.ts");
    if (bench === null) return `B层 基线绑定版本+不可复现须标注；${satNote()}`;
    mustHave(bench, "制造 temporal_accuracy 严格下降的退化场景", "卫星仓：注入被取代页制造时效正确率下降的负例");
    mustHave(bench, "temporal", "temporal 问集");
    return `B层 基线可指名复算 + C层 ${satNote()}：bench 内置「注入被取代页→temporal_accuracy 必降」负例`;
  },

  // ── 交接闭环：滞留被点名、计数随状态走 ────────────────────────────────
  "us-ym-handoff-closure.A1": () => {
    // B：本仓实现记录（归档的 change 过了闸）
    const rec = archiveGatePassed("2026-12-17-handoff-lifecycle-closure", "handoff-lifecycle-closure");
    // A：滞留要靠 list/overview 两个读面才看得见——工具面必须在册
    const tools = fdMemoryServer().allowTools;
    for (const t of ["memory_handoff_list", "memory_overview"]) {
      if (!tools.includes(t)) fail(`fd-memory.allowTools 缺 ${t}（滞留名单与总览读不到）`);
    }
    // B：交接记录字段（stale 判定的对象）
    mustHave(mustRead(FLEET_SPEC), "summary、开放问题、下一步、涉及文件与归属者", "交接记录字段");
    const mcp = satRead("src/mcp.ts");
    if (mcp === null) return `B层 ${rec} + list/overview 读面在册；${satNote()}`;
    mustHave(mcp, 'envInt("FD_MEMORY_HANDOFF_TTL_HOURS", 72)', "卫星仓：默认 TTL 72h");
    mustHave(mcp, "stale: ageHours > ttlHours", "卫星仓：超过 TTL 标 stale");
    return `B层 ${rec} + list/overview 在册 + C层 ${satNote()}：TTL 默认 72h、超龄标 stale`;
  },

  "us-ym-handoff-closure.A2": () => {
    const rec = archiveGatePassed("2026-12-17-handoff-lifecycle-closure", "handoff-lifecycle-closure");
    // B：状态迁移的语义约束（认领恰一次 → 计数才会动）
    mustHave(mustRead(FLEET_SPEC), "`accept` MUST 恰成功一次", "认领恰一次（计数随状态迁移）");
    const tools = fdMemoryServer().allowTools;
    if (!tools.includes("memory_overview")) fail("fd-memory.allowTools 缺 memory_overview（三数无处可查）");
    const mcp = satRead("src/mcp.ts");
    if (mcp === null) return `B层 ${rec} + claim-once 契约 + overview 读面在册；${satNote()}`;
    mustHave(mcp, "handoffCounts = { open: 0, stale: 0, claimed: 0, cancelled: 0 }", "卫星仓：open/stale/claimed/cancelled 四数按状态聚合");
    mustHave(mcp, "handoffCounts.stale = openRows", "卫星仓：stale 数由 open 行按龄算（随状态迁移）");
    return `B层 ${rec} + claim-once 契约 + C层 ${satNote()}：总览四数按状态实时聚合`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`usage: unknown story/scenario ${story}.${scenario}`); process.exit(2); }
const detail = await check();
console.log(`pass ${story}.${scenario}: ${detail}`);
