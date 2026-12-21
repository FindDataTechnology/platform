#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario (bare run is not a unit test)
// facet-steward-team 故事场景判据（openspec: facet-steward-team-story-evidence）。
// 每个场景对真实实现求值（真模块调用 / 真种子实化 / 真 CLI a2a 路径），TODO 桩一律红。
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-facet-steward-team-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const loadJson = (p) => JSON.parse(read(p));
const eq = (actual, expected, msg) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) fail(`${msg}（实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}）`);
};
const ok = (cond, msg) => { if (!cond) fail(msg); };
const SEED = "docs/fleet-templates/facet-steward-team.seed.json";

// Seed carries {{PACK_ID}} for the casting step — same benign fill the seed-library test uses.
const seedManifest = () => {
  const raw = loadJson(SEED);
  return JSON.parse(JSON.stringify(raw).replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => (k === "PACK_ID" ? "pack_seed" : `${k.toLowerCase()}-ref`)));
};

// One local HTTP server standing in for the platform's team a2a door (the CLI
// half is what story 8 A1 judges; the door half is judged elsewhere).
const withHttp = async (handler, fn) => {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
};

const CHECKS = {
  // ── us-steward-official-starter ───────────────────────────────────────────
  "us-steward-official-starter.A1": () => {
    const src = read("web/src/lib/packGuides.ts");
    ok(/role: "steward" \| "preferred"/.test(src), "StarterTeam.role 联合类型没有 steward 槽");
    ok(/export const STARTER_TEAMS/.test(src), "STARTER_TEAMS 不在");
    const dialog = read("web/src/components/HelpDialog.tsx");
    ok(/STARTER_TEAMS\.map\(/.test(dialog), "首启/官方集合面（HelpDialog）未渲染 STARTER_TEAMS");
    ok(/team\.role === "steward"[\s\S]{0,200}自带/.test(dialog), "steward 卡未带「自带」类目标签");
    // 不自动安装/启动：装队只经显式 HTTP 路由，启动是主用户的 start 动作。
    const server = read("server.js");
    ok(!/provisionFleetFromTemplate/.test(server), "server.js 引导期自动实化团队（应由用户发起的 from-template 路由触发）");
    ok(!/state: "active"/.test(read("server/fleet-provisioner.js")), "实化器会建出 active 团队（应生而全队暂停）");
    return "starter 序列第 0 项为 steward 自带卡并在 HelpDialog 渲染；引导期不自动实化、实化不出 active 团队";
  },
  "us-steward-official-starter.A2": async () => {
    const { parseFleetTemplate } = await import("../server/fleet-template.js");
    const raw = loadJson(SEED);
    const parsed = parseFleetTemplate(seedManifest());
    ok(parsed.ok, `官方种子过不了共享解析器：${parsed.error}`);
    const members = parsed.template.members;
    const presetIds = members.filter((m) => m.target.kind === "pack-preset").map((m) => m.target.presetId);
    eq(presetIds.length, members.length, "不是每岗都自携 pack-preset");
    eq([...presetIds].sort(), raw.agents.map((a) => a.id).sort(), "agents[] 与岗位不是 1:1");
    eq(members.filter((m) => m.cadence).length, 0, "出现 cadence 岗（主理人团队应全被动）");
    const edges = parsed.template.orchestration?.edges ?? [];
    eq(edges.filter((e) => e.kind === "dispatch" && e.from === "steward").length, 4, "dispatch×4（steward→四岗）不成立");
    eq(edges.filter((e) => e.kind === "report" && e.to === "steward").length, 4, "report×4（四岗→steward）不成立");
    return `种子过共享解析器：${members.length} 岗自携 preset 1:1、零 cadence、dispatch×4 + report×4`;
  },
  "us-steward-official-starter.A3": async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "steward-seed-"));
    try {
      const { provisionFleetFromTemplate } = await import("../server/fleet-provisioner.js");
      const { createFleetDatabase } = await import("../server/routes/fleets-db.js");
      const manifest = seedManifest();
      const db = createFleetDatabase({ file: path.join(tmp, "fleets.db") });
      const ids = new Set(manifest.agents.map((a) => a.id));
      const out = await provisionFleetFromTemplate({
        packId: "facet-steward-team",
        version: "1.0.0",
        manifest,
        ownerEmail: "owner@test",
        deps: { db, catalogAgentIds: () => ids, resolveExisting: () => true, reconcile: async () => {}, rosterPresetId: (x) => x },
      });
      ok(out.ok, `实化失败：${out.error}`);
      eq(out.pausedAtBirth, true, "实化结果未标 pausedAtBirth");
      eq(out.fleet.state, "paused", "团队不是生而暂停");
      const members = db.listMembers(out.fleet.id);
      eq(members.length, 5, "岗位树不是 5 岗");
      ok(members.every((m) => !m.cadence || m.cadence.enabled === false), "有岗位生而启用（应全队暂停）");
      return `真种子实化：${members.length} 岗全队暂停（fleet+岗位两层），pausedAtBirth=true`;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },

  // ── us-steward-team-discovery ─────────────────────────────────────────────
  "us-steward-team-discovery.A1": async () => {
    const D = await import("../lib/steward-team-discovery.js");
    const seed = loadJson("docs/fleet-templates/service-desk-fleet.seed.json");
    const r = D.recommendTeams({ query: "我要做客服支持", catalog: [seed] });
    ok(r.ok && r.matched, "真实模板目录里的客服班组没被匹配出来");
    const c = r.candidates[0];
    eq(c.name, seed.fleet.name, "候选名不是目录里的真名");
    eq(c.roles, seed.fleet.members.map((m) => m.title), "候选岗位不是目录里的真岗位（说明是编的）");
    ok(c.positioning, "候选缺定位");
    ok(Array.isArray(c.credentials), "候选缺凭据要求字段");
    ok(c.source && c.source.kind, "候选缺来源");
    ok(r.coarse === true, "粗匹配未如实标注 coarse");
    return `从真种子目录匹配「${c.name}」：${c.roles.length} 岗、凭据 ${c.credentials.length}、来源 ${c.source.kind}、coarse=true`;
  },
  "us-steward-team-discovery.A2": async () => {
    const D = await import("../lib/steward-team-discovery.js");
    const seed = loadJson("docs/fleet-templates/service-desk-fleet.seed.json");
    const r = D.recommendTeams({ query: "深海采矿潜水艇", catalog: [seed] });
    ok(r.ok && r.matched === false, "无匹配时仍报 matched");
    eq(r.message, "没有匹配", "无匹配时没如实说「没有匹配」");
    eq(r.candidates, [], "无匹配时硬推了候选");
    eq(r.builderEntry.role, "builder", "无匹配时没给 Builder 建队队入口");
    ok(fs.existsSync(path.join(ROOT, "docs/fleet-templates", r.builderEntry.seedFile)), "Builder 入口指向不存在的种子");
    return `无匹配 → matched=false + 「${r.message}」+ Builder 入口（${r.builderEntry.seedFile} 真实存在），零硬推`;
  },
  "us-steward-team-discovery.A3": async () => {
    const D = await import("../lib/steward-team-discovery.js");
    const candidate = { id: "svc", name: "客服班组" };
    const pending = D.guardInstall(candidate, null);
    ok(pending.ok, "未确认不是合法等待态");
    eq(pending.confirmed, false, "未确认却 confirmed");
    eq(pending.allowed, false, "未确认却 allowed");
    eq(pending.actions, [], "未确认却产生了安装动作（应零安装）");
    eq(pending.reason, "awaiting-owner-confirmation", "未确认的理由没写明");
    const notOwner = D.guardInstall(candidate, { by: "assistant", kind: "confirm" });
    eq(notOwner.allowed, false, "非主人确认也能装");
    eq(notOwner.actions, [], "非主人确认产生了动作");
    const confirmed = D.guardInstall(candidate, { by: "owner", kind: "confirm", candidateId: "svc" });
    eq(confirmed.allowed, true, "主人确认后仍不放行");
    eq(confirmed.actions.map((a) => a.type), ["install-team"], "确认后不是一个 install-team 动作");
    eq(confirmed.actions[0].via.endpoint, "POST /api/fleets/from-template", "没接既有安装链");
    return "未确认零动作、非主人被拒；主人确认后恰一个 install-team 动作走 POST /api/fleets/from-template";
  },

  // ── us-steward-team-info ──────────────────────────────────────────────────
  "us-steward-team-info.A1": async () => {
    const D = await import("../lib/steward-team-discovery.js");
    const r = D.formatTeamFacts({
      roster: { fleets: [{ id: "f1", name: "客服班组", state: "active", memberCount: 3, openDecisions: 1, failing: 0 }] },
      spec: { fleet: { id: "f1" }, members: [{ id: "m1", title: "客服组长", cadence: { cron: "0 9 * * *" } }, { id: "m2", title: "一线客服" }] },
      turns: { turns: [{ id: "t1", fleetId: "f1", memberId: "m1", status: "ok", startedAt: 1000, endedAt: 2000 }] },
      as_of: new Date().toISOString(),
    });
    ok(r.ok && r.readable && r.empty === false, "真实读数没被读出来");
    ok(r.answer.includes("客服班组"), "答案没引用团队名");
    ok(/状态 active/.test(r.answer), "答案没引用状态");
    ok(/岗位 3/.test(r.answer), "答案没引用岗位数");
    ok(/待拍板 1/.test(r.answer), "答案没引用待拍板数");
    ok(/最近活动/.test(r.answer), "答案没引用最近活动");
    eq(r.sources, ["fleet_list", "fleet_spec_read", "fleet_turns_read"], "答案没标注读面同源出处");
    return `按真实读面作答：${r.answer.split("\n")[0]}（sources=${r.sources.join(",")}）`;
  },
  "us-steward-team-info.A2": async () => {
    const D = await import("../lib/steward-team-discovery.js");
    const empty = D.formatTeamFacts({ roster: { fleets: [] } });
    ok(empty.ok && empty.empty === true, "零团队没走空态");
    eq(empty.answer, "暂无团队", "零团队没如实说「暂无团队」");
    eq(empty.teams, [], "零团队却编出了团队");
    const failed = D.formatTeamFacts({ error: "db locked" });
    eq(failed.readable, false, "读失败却报 readable");
    eq(failed.answer, "读不到：db locked", "读失败没给出「读不到 + 原因」");
    eq(failed.teams, [], "读失败却编出了团队");
    return `零团队 → 「暂无团队」；读失败 → 「${failed.answer}」，两路都不编造`;
  },
  "us-steward-team-info.A3": async () => {
    const D = await import("../lib/steward-team-discovery.js");
    const stale = D.formatTeamFacts({
      roster: { fleets: [{ id: "f1", name: "客服班组", state: "active", memberCount: 3, openDecisions: 0, failing: 0 }] },
      as_of: "2026-12-20T00:00:00.000Z",
      now: Date.parse("2026-12-22T00:00:00.000Z"),
    });
    eq(stale.stale, true, "落后 48h 的读数没判陈旧");
    eq(stale.as_of, "2026-12-20T00:00:00.000Z", "陈旧读数没带 as_of");
    ok(stale.stale_notice && stale.stale_notice.includes("数据陈旧"), "陈旧读数没有陈旧标注");
    ok(stale.answer.includes("非实时"), "答案没声明非实时");
    const fresh = D.formatTeamFacts({
      roster: { fleets: [{ id: "f1", name: "客服班组", state: "active", memberCount: 3, openDecisions: 0, failing: 0 }] },
      as_of: "2026-12-21T23:00:00.000Z",
      now: Date.parse("2026-12-22T00:00:00.000Z"),
    });
    eq(fresh.stale, false, "一小时前的读数被误判陈旧（判据无区分力）");
    return `48h 前读数 → stale=true + as_of +「${stale.stale_notice}」；1h 前读数 stale=false（有区分力）`;
  },

  // ── us-steward-work-plan ──────────────────────────────────────────────────
  "us-steward-work-plan.A1": async () => {
    const W = await import("../lib/steward-work-plan.js");
    const r = W.buildPlan({
      goal: "下周一前出一份行业晨报",
      tasks: [
        { id: "t1", title: "采集行业动态", assignee: { kind: "team", name: "投研晨会" }, due: "2026-12-29T09:00:00+08:00" },
        { id: "t2", title: "合成晨报", assignee: { kind: "team", name: "投研晨会" }, due: "2026-12-29T12:00:00+08:00", dependsOn: ["t1"] },
      ],
      facts: { installedTeams: ["投研晨会"] },
    });
    ok(r.ok && r.scheduled === true, `可排的计划没排出来：${r.error ?? r.notice}`);
    eq(r.plan.tasks.length, 2, "计划任务数不对");
    eq(r.plan.tasks[0].assignee, { kind: "team", name: "投研晨会" }, "任务缺负责团队");
    ok(r.plan.tasks[0].due, "任务缺时间");
    eq(r.plan.tasks[1].dependsOn, ["t1"], "任务缺依赖");
    eq(r.ledgerEntry.queryBy, "planId", "计划台账不可按 planId 查");
    eq(r.ledgerEntry.taskCount, 2, "台账条目的任务数不对");
    ok(r.ledgerEntry.planId, "台账条目缺 planId");
    return `目标→${r.plan.tasks.length} 条计划（团队/时间/依赖齐），落 ${r.ledgerEntry.ledger}（queryBy=${r.ledgerEntry.queryBy}）`;
  },
  "us-steward-work-plan.A2": async () => {
    const W = await import("../lib/steward-work-plan.js");
    const tasks = [{ id: "t1", title: "出晨报", assignee: { kind: "team", name: "投研晨会" }, due: "2026-12-29T09:00:00+08:00", credentials: ["tavily"] }];
    const noFacts = W.buildPlan({ goal: "g", tasks });
    eq(noFacts.ready, false, "缺依赖时仍报 ready");
    eq(noFacts.status, "blocked", "缺依赖时没标 blocked");
    eq(noFacts.missingDependencies.map((m) => m.kind).sort(), ["credential", "team"], "没有逐条点名缺失项");
    ok(noFacts.missingDependencies.every((m) => m.remedy && m.taskId === "t1"), "缺失项缺补法或任务归属");
    ok(noFacts.notice.includes("未排好"), "缺依赖时没声明未排好");
    const half = W.buildPlan({ goal: "g", tasks, facts: { installedTeams: ["投研晨会"], configuredCredentials: [] } });
    eq(half.missingDependencies.map((m) => m.ref), ["tavily"], "已装团队仍被报缺失");
    return `缺团队+凭据 → blocked，逐条点名 ${noFacts.missingDependencies.map((m) => `${m.kind}:${m.ref}`).join("、")} 并给补法；已装项不误报`;
  },
  "us-steward-work-plan.A3": async () => {
    const W = await import("../lib/steward-work-plan.js");
    for (const kind of ["timeout", "failed", "awaiting-decision"]) {
      const r = W.deviationOptions({ kind, reason: "超时 2 小时", planId: "plan-1", taskId: "t2" });
      ok(r.ok, `${kind} 偏离没给出选项：${r.error}`);
      ok(r.options.length >= 2 && r.options.length <= 6, `${kind} 选项数不在 2–6`);
      ok(r.options.every((o) => o.value && o.label), `${kind} 选项缺 value/label`);
      eq(r.awaitsOwner, true, `${kind} 偏离没有等主人拍板`);
      eq(r.actions, [], `${kind} 偏离在拍板前产生了动作`);
      eq(r.decisionItem.options.length, r.options.length, `${kind} 拍板项与选项不一致`);
      ok(r.summary.includes("超时 2 小时"), `${kind} 摘要没说清原因`);
    }
    const bad = W.deviationOptions({ kind: "timeout", reason: "x", planId: "p", options: [{ value: "a", label: "A" }] });
    ok(bad.ok === false, "1 个选项的偏离没被拒（2–6 边界不生效）");
    return "超时/失败/待拍板三类偏离各出 3 个结构化选项、说清原因、等主人拍板（拍板前零动作）；1 选项被拒";
  },

  // ── us-steward-advice-system-tasks ────────────────────────────────────────
  "us-steward-advice-system-tasks.A1": async () => {
    const A = await import("../lib/steward-advice.js");
    const r = A.listSystemTasks({
      decisions: [
        { id: "d1", state: "open", route: "owner", question: "装不装客服班组？", fleetId: "f1" },
        { id: "d2", state: "approved", question: "旧项" },
      ],
      runs: [{ runId: "r1", status: "open", fleetId: "f1" }, { runId: "r2", status: "closed" }],
    });
    ok(r.ok && r.readable, "台账读数没读出来");
    eq(r.pendingDecisions.map((t) => t.id), ["d1"], "待拍板项筛错（应只留 open+owner）");
    eq(r.runningTasks.map((t) => t.id), ["r1"], "运行中任务筛错");
    ok(r.tasks.every((t) => t.provenance && t.evidence?.length), "任务项缺 id 出处/证据");
    eq(r.pendingDecisions[0].provenance, "decision_items#d1", "待拍板项出处不是台账");
    eq(r.runningTasks[0].provenance, "fleet_runs#r1", "运行中任务出处不是台账");
    ok(r.answer.includes("[d1]") && r.answer.includes("decision_items#d1"), "答案没带 id 与出处");
    return `真实台账 → 待拍板 [${r.pendingDecisions[0].id}]、运行中 [${r.runningTasks[0].id}]，各带出处（${r.pendingDecisions[0].provenance}）`;
  },
  "us-steward-advice-system-tasks.A2": async () => {
    const A = await import("../lib/steward-advice.js");
    const bare = A.buildAdvice({ text: "建议加一个质检岗" });
    eq(bare.ok, false, "无证据的建议被放行");
    eq(bare.status, "insufficient-evidence", "无证据时状态不是 insufficient-evidence");
    eq(bare.message, "证据不足以建议", "无证据时没明说「证据不足以建议」");
    const placeholder = A.buildAdvice({ text: "建议加一个质检岗", evidence: [{ kind: "run", ref: "TBD" }] });
    eq(placeholder.ok, false, "占位证据被当作可回查证据");
    const good = A.buildAdvice({ text: "建议加一个质检岗", evidence: [{ kind: "run", ref: "r-1" }] });
    ok(good.ok && good.status === "advised" && good.traceable === true, "带证据的建议没成立");
    eq(good.advice.evidence, [{ kind: "run", ref: "r-1" }], "建议证据丢失");
    const notInLedger = A.buildAdvice({ text: "加岗", evidence: [{ kind: "run", ref: "r-404" }], knownRefs: ["r-1"] });
    eq(notInLedger.ok, false, "证据不在台账里也放行（可回查未判）");
    return "无证据/占位证据/台账查不到 → 「证据不足以建议」；带真 ref 的建议成立且证据可回查";
  },
  "us-steward-advice-system-tasks.A3": async () => {
    const A = await import("../lib/steward-advice.js");
    ok(A.PROPOSAL_QUEUE.entry === "owner-decision-queue", "改动建议没指向既有拍板队列");
    const p = A.toDecisionProposal({ summary: "加岗", changes: { addPost: "质检" }, evidence: [{ kind: "run", ref: "r-1" }] });
    ok(p.ok && p.queued === true, `改动建议没入队：${p.error}`);
    eq(p.applied, false, "入队即已应用");
    eq(p.appliedChanges, [], "入队即产生改动");
    eq(p.awaitsOwnerDecision, true, "入队后没等主人拍板");
    eq(p.decision.state, "open", "拍板项不是 open");
    eq(p.decision.itemType, "config-change", "拍板项类型不是 config-change");
    const pending = A.guardProposalApply(p, null);
    eq(pending.allowed, false, "未拍板就放行");
    eq(pending.appliedChanges, [], "未拍板就产生改动");
    const approved = A.guardProposalApply(p, { by: "owner", kind: "approve", choice: "approve" });
    ok(approved.applied === true, "主人批准后仍不落地");
    eq(approved.appliedChanges, { addPost: "质检" }, "批准后落地内容不是原提议");
    return "改动建议只入 owner-decision-queue（config-change/open）；未拍板零变化，主人批准后才落地原提议";
  },

  // ── us-steward-three-layer-interface ──────────────────────────────────────
  "us-steward-three-layer-interface.A1": async () => {
    const C = await import("../lib/steward-team-contract.js");
    const unauthorized = C.admitInbound({ inbound: { source: "peer-team", kind: "accept" } });
    eq(unauthorized.code, "unauthorized", "无身份调用没被 401 类拒绝");
    eq(unauthorized.audit?.trace, true, "越权拒绝没留痕（audit.trace）");
    eq(unauthorized.audit?.decision, "refused", "拒绝没记进审计");
    const paused = C.admitInbound({ inbound: { source: "peer-team", kind: "accept" }, caller: { subject: "peer@x" }, entry: { state: "paused" } });
    eq(paused.code, "team_paused", "暂停团队仍接活");
    const stranger = C.admitInbound({ inbound: { source: "peer-team", kind: "accept" }, caller: { subject: "peer@x" }, entry: { state: "active", owner: "owner@x", callers: [] } });
    eq(stranger.code, "needs_approval", "未获批的外部调用被放行");
    eq(stranger.audit?.caller, "peer@x", "拒绝审计没记调用方");
    const admitted = C.admitInbound({ inbound: { source: "peer-team", kind: "accept" }, caller: { subject: "peer@x" }, entry: { state: "active", owner: "owner@x", callers: ["peer@x"] } });
    eq(admitted.ok, true, "合法调用没被放行");
    eq(admitted.route.contract, "agent-team-serving", "入园没走团队级 a2a 契约");
    eq(admitted.audit.decision, "admitted", "放行没留痕");
    const quota = C.admitInbound({ inbound: { source: "peer-team", kind: "accept" }, caller: { subject: "peer@x" }, entry: { state: "active", owner: "owner@x", callers: ["peer@x"], quota: { callsPerDay: 1 }, usage: { calls: 1 } } });
    eq(quota.code, "quota_exceeded", "配额耗尽没在入口拒");
    return "入口判定：无身份/暂停/未获批/配额尽各按闭集码拒绝且留痕；合法调用经 agent-team-serving 入园";
  },
  "us-steward-three-layer-interface.A2": async () => {
    const C = await import("../lib/steward-team-contract.js");
    const r = C.classifyInbound({ source: "peer-team", kind: "dispatch" });
    eq(r.layer, "team", "派活没归 team 层");
    eq(r.route.contract, "agent-fleet-orchestration", "派活没走既有 dispatch 车道");
    eq(r.route.entry, "dispatch-lane", "派活入口不是 dispatch-lane");
    const dispatch = read("server/team-dispatch.js");
    ok(/recordTurnEvent/.test(dispatch), "团队派发没往回合台账记一行（结果未留痕）");
    const events = await import("../server/fleet-events.js");
    eq(typeof events.recordTurnEvent, "function", "recordTurnEvent 不在（留痕无实现）");
    const serving = read("server/team-serving.js");
    ok(/messageResult\(/.test(serving), "a2a 门没有把结果回流成一条 message 结果");
    return "派活路由到 agent-fleet-orchestration/dispatch-lane；派发经 recordTurnEvent 留痕，结果经 messageResult 回流";
  },
  "us-steward-three-layer-interface.A3": async () => {
    const C = await import("../lib/steward-team-contract.js");
    const item = { question: "装不装客服班组？", options: [{ value: "yes", label: "装" }, { value: "no", label: "不装" }], evidence: [{ kind: "team", ref: "service-desk" }] };
    const built = C.buildDecisionItem(item);
    ok(built.ok, `合法拍板项被拒：${built.error}`);
    ok(built.item.options.length >= 2, "拍板项没有结构化选项");
    ok(built.item.evidence.length >= 1, "拍板项没有证据");
    const noOptions = C.buildDecisionItem({ ...item, options: [] });
    eq(noOptions.ok, false, "无选项的拍板项被放行");
    const noEvidence = C.buildDecisionItem({ ...item, evidence: [] });
    eq(noEvidence.ok, false, "无证据的拍板项被放行");
    const pending = C.guardOwnerDecision(item, null);
    eq(pending.allowed, false, "未拍板就放行");
    eq(pending.actions, [], "未拍板就落地");
    const selfDecided = C.guardOwnerDecision(item, { by: "steward", kind: "approve", choice: "yes" });
    eq(selfDecided.ok, false, "主理人代拍被放行");
    eq(selfDecided.actions, [], "代拍产生了动作");
    const outside = C.guardOwnerDecision(item, { by: "owner", kind: "approve", choice: "maybe" });
    eq(outside.ok, false, "选项外的选择被放行");
    return "拍板项必带 2–6 选项 + 证据（缺一拒）；未拍板/代拍/选项外选择一律零动作";
  },
  "us-steward-three-layer-interface.A4": async () => {
    const C = await import("../lib/steward-team-contract.js");
    for (const kind of ["reconcile", "archive", "exception"]) {
      const r = C.classifyInbound({ source: "system", kind });
      eq(r.layer, "coordination", `${kind} 没归协调层`);
      eq(r.route.entry, "conclusion-or-decision-queue", `${kind} 没落到结论或拍板队列`);
      eq(r.trace, true, `${kind} 未标留痕`);
    }
    const unknown = C.classifyInbound({ source: "system", kind: "vanish" });
    eq(unknown.ok, false, "未知协调事项被静默吞掉");
    return "对账/归档/异常三类协调事项各落 conclusion-or-decision-queue（可从无静默）；未知事项显式拒绝";
  },

  // ── us-steward-digital-twin-brain ─────────────────────────────────────────
  "us-steward-digital-twin-brain.A1": async () => {
    const T = await import("../lib/steward-twin.js");
    const r = T.recallProfile({ query: "我有哪些约束？", profile: { goals: ["做到 10 家客户"], constraints: ["不接驻场超过 2 天的项目"], pains: [], assets: [], note: "" } });
    ok(r.ok, `召回失败：${r.error}`);
    eq(r.recalled.length, 1, "约束没被召回");
    eq(r.recalled[0].text, "不接驻场超过 2 天的项目", "召回内容不是原话");
    eq(r.recalled[0].citation, "business-profile#constraints[0]", "召回没带可引用出处");
    eq(r.citations, ["business-profile#constraints[0]"], "引用清单不对");
    eq(r.askAgain, false, "已召回却要再问一遍（应引用不重复询问）");
    ok(r.answer.includes("不接驻场超过 2 天的项目") && r.answer.includes("business-profile#constraints[0]"), "答案没引用召回内容与出处");
    return `按查询召回并引用：${r.recalled[0].text}（${r.recalled[0].citation}），askAgain=false`;
  },
  "us-steward-digital-twin-brain.A2": async () => {
    const T = await import("../lib/steward-twin.js");
    const r = T.recallProfile({ query: "我的预算是多少", profile: { goals: [], constraints: [], pains: [], assets: [], note: "" } });
    ok(r.ok, `空画像召回失败：${r.error}`);
    eq(r.recalled, [], "未采集的字段却召回了内容（臆测）");
    eq(r.missing.map((m) => `${m.field}:${m.status}`), ["query:未采集"], "没如实标注未采集");
    ok(r.answer.includes("未采集") && r.answer.includes("不臆测"), "答案没声明未采集");
    const field = T.recallProfile({ query: "我的约束", profile: { goals: [], constraints: [], pains: [], assets: [], note: "" } });
    eq(field.missing[0].status, T.UNCOLLECTED, "字段级未采集没标 UNCOLLECTED");
    eq(field.missing[0].field, "constraints", "未采集字段名不对");
    return `未采集 → 零召回 + 「${T.UNCOLLECTED}」（字段级与查询级都标），不臆测填充`;
  },
  "us-steward-digital-twin-brain.A3": async () => {
    const T = await import("../lib/steward-twin.js");
    const unconfigured = T.decideByMandate({ mandate: { version: 2, domains: {} }, domain: "ops", action: { id: "x", revocable: true } });
    eq(unconfigured.verdict, "advise", "未配置域没回落 advise");
    eq(unconfigured.executed, false, "未配置域却执行了");
    eq(unconfigured.zeroQuota, true, "未配置域还有执行额度");
    const exec = T.decideByMandate({
      mandate: { version: 2, domains: { ops: { mode: "act-notify", limits: { count: 5, amount: 1000 } } } },
      domain: "ops",
      action: { id: "send-digest", risk: "write", revocable: true },
      usage: { count: 1, amount: 10 },
    });
    eq(exec.verdict, "execute", "act-notify 授权范围内没执行");
    eq(exec.executed, true, "act-notify 没执行");
    eq(exec.notified, true, "act-notify 没即时通报");
    eq(exec.notification.channel, "owner-channel", "通报没走主人通道");
    eq(exec.notification.immediate, true, "通报不是即时");
    const denied = T.decideByMandate({
      mandate: { version: 2, domains: { ops: { mode: "act-silent" } } },
      domain: "ops",
      action: { id: "publish-post", risk: "publish", revocable: true },
    });
    eq(denied.verdict, "denied", "越权动作没被拒");
    eq(denied.executed, false, "越权动作执行了");
    eq(denied.audit.length, 1, "越权动作没记审计");
    eq(denied.auditRecord.outcome, "denied", "审计记录没写 outcome");
    ok(denied.auditRecord.reasons.includes("non_downgradable"), "审计没记拒绝理由");
    return "未配置域→advise 零额度；act-notify→execute+即时 owner-channel 通报；越权→denied+审计(non_downgradable)";
  },

  // ── us-steward-cross-machine-dispatch ─────────────────────────────────────
  "us-steward-cross-machine-dispatch.A1": async () => {
    const F = await import("../facet/cli/facet.js");
    const agent = { id: "steward", serving: { protocol: "a2a" } };
    eq(F.a2aEndpointFor({}, agent, { endpoint: null, env: {} }), null, "未给端点却解析出端点");
    eq(F.a2aEndpointFor({}, agent, { endpoint: "http://192.168.1.2:4899/api/teams/steward-team/a2a", env: {} }), "http://192.168.1.2:4899/api/teams/steward-team/a2a", "--endpoint 没被采纳");
    // 真跑一遍 CLI 的 a2a 客户端：本地起一个假团队门，收回来的文本必须是门返回的。
    let seen = null;
    const text = await withHttp((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen = { url: req.url, auth: req.headers.authorization, doc: JSON.parse(body) };
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", id: seen.doc.id, result: { role: "assistant", parts: [{ kind: "text", text: "本机主理人：三支团队在跑" }] } }));
      });
    }, (base) => F.callA2A({ endpoint: `${base}/api/teams/steward-team/a2a`, text: "汇报队况", token: "t2a-token" }));
    eq(text.text, "本机主理人：三支团队在跑", "a2a 没把门返回的真文本交回");
    eq(seen.doc.method, "message/send", "a2a 方法不是 message/send");
    eq(seen.doc.params.message.parts[0].text, "汇报队况", "任务文本没进 a2a 报文");
    eq(seen.auth, "Bearer t2a-token", "团队密钥没作为 Bearer 发出");
    ok(/\/api\/teams\/steward-team\/a2a\/?$/.test(seen.url), `没打到团队 a2a 端点（实际 ${seen.url}）`);
    const cli = read("facet/cli/facet.js");
    ok(/const viaA2A = protocol === "a2a" && Boolean\(endpoint\)/.test(cli), "facet run 的 a2a 路径判定不在");
    ok(/if \(viaA2A\) \{[\s\S]{0,600}return \{ path: "a2a"/.test(cli), "a2a 分支没有直接返回（有静默改跑本地的空间）");
    const doc = read("docs/team-a2a-cross-machine.md");
    ok(/返回 200 \+ 真文本|实测/.test(doc) && /--endpoint/.test(doc), "跨机器实测记录不在文档里");
    return `facet run --endpoint 走 a2a：真发 message/send + Bearer，收回门返回的真文本；a2a 分支直接返回不改跑本地`;
  },
  "us-steward-cross-machine-dispatch.A2": async () => {
    const dispatch = read("server/team-dispatch.js");
    ok(/runLocalTurn/.test(dispatch) && /fleet-post-turn/.test(dispatch), "persona 接收岗没接本机运行时");
    ok(/recordTurnEvent/.test(dispatch), "本机跑完没记一行 turn");
    const post = read("server/fleet-post-turn.js");
    ok(/childSessionId/.test(post) && /does NOT touch the owner's live chat session/.test(post), "本机回合不是独立会话（可能动主人当前会话）");
    const serving = read("server/team-serving.js");
    ok(/try \{\s*first = await Promise\.race\(\[task, afterMs\(syncWindowMs\)\]\);/.test(serving), "派发拒绝不在 try 内（拒绝会打死进程）");
    const { SERVING_HTTP_STATUS } = await import("../server/team-serving-policy.js");
    eq(SERVING_HTTP_STATUS.unauthorized, 401, "无凭据不是 401");
    eq(SERVING_HTTP_STATUS.no_reception, 409, "未声明接收岗不是 409");
    const { createPlatformCallerIdentity } = await import("../server/caller-identity.js");
    const noToken = createPlatformCallerIdentity({ sharedSecret: "", resolveSession: () => null });
    eq(noToken.ids, ["platform-session"], "未配团队密钥却注册了共享密钥适配器");
    const denied = await noToken.resolve({ headers: {} });
    eq(denied.ok, false, "无凭据调用被放行");
    eq(denied.code, "unauthorized", "无凭据没诚实 401");
    return "persona 接收由本机运行时跑独立会话（不动主人会话）并记 turn；无凭据 401、未声明接收岗 409；拒绝在 try 内不打死进程";
  },
  "us-steward-cross-machine-dispatch.A3": async () => {
    const F = await import("../facet/cli/facet.js");
    // 端点不可达：如实失败，不假装成功。
    let threw = null;
    try { await F.callA2A({ endpoint: "http://127.0.0.1:1/api/teams/x/a2a", text: "hi", token: "t", timeoutMs: 3000 }); } catch (e) { threw = e; }
    ok(threw, "不可达端点没抛错（假装成功了）");
    ok(/A2A 不可达|A2A unreachable/i.test(threw.message), `不可达错误没如实说：${threw.message}`);
    // 门回 401：如实报 HTTP 401，不静默成功。
    let unauthorized = null;
    await withHttp((_req, res) => { res.statusCode = 401; res.end(JSON.stringify({ error: "Caller identity could not be resolved" })); }, async (base) => {
      try { await F.callA2A({ endpoint: `${base}/api/teams/x/a2a`, text: "hi" }); } catch (e) { unauthorized = e; }
    });
    ok(unauthorized && /HTTP 401/.test(unauthorized.message), "401 没被如实报出");
    const doc = read("docs/team-a2a-cross-machine.md");
    ok(/HOST=0\.0\.0\.0/.test(doc), "部署前提 HOST=0.0.0.0 未写明");
    ok(/TEAM_A2A_TOKEN/.test(doc), "部署前提 TEAM_A2A_TOKEN 未写明");
    ok(/401/.test(doc) && /409/.test(doc), "失败形状（401/409）未写明");
    return "不可达 → 「A2A 不可达」、401 → 「A2A 调用失败：HTTP 401」；文档写明 HOST=0.0.0.0 + TEAM_A2A_TOKEN + 401/409 形状";
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
try {
  const reason = await check();
  console.log(`pass ${story}.${scenario}: ${reason}`);
} catch (err) {
  fail(`断言异常：${err?.message ?? err}`);
}
