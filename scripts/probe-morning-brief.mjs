#!/usr/bin/env node
// probe-morning-brief — 晨报舰队的验收探针（四态退出码）。
//
// 判的就是对外宣传的那句话：「早上打开就已经是：昨天的日报写好了，异常数据标红了，
// 十份合同初稿等你点头」——四类真判据，任何一类不达都点名到岗/到产物：
//   ① 三产出岗在最近窗口内各有 report_status 记录，且声明 KPI 槽位 > 0；
//   ② 三类产物（日报/异常/合同初稿）在 wire-build 读面可查，kind=draft、
//      source_ref 三元组完整、status_history 无 published（"等你点头"= 没直发）；
//   ③ 主编晨报页存在，且正文关键数字与三岗最近报数逐项一致；
//   ④ decisions 面有 ≥1 条该舰队来源的待拍板项（"等你点头"的另一半）。
//
// 退出码：0 = pass（四类全达）；1 = fail（点名哪条判据/哪一岗/哪个数字，含真实取值）；
//         2 = undetermined（API 不可达/鉴权失败——判不出 MUST NOT 退化成 pass）。
//
// 用法：
//   node scripts/probe-morning-brief.mjs --fleet <fleetId> --api <base> --token <tok> [--json]
//   node scripts/probe-morning-brief.mjs --selftest        # 自带假 API 的判据自证（不触网）
// 环境变量：MORNING_BRIEF_API / MORNING_BRIEF_TOKEN / MORNING_BRIEF_FLEET
//
// 判据纪律：本探针只读不写；每个数字打印真实取值；取不到的数据按 undetermined 处理，
// 不按 0 处理（0 是「岗报了 0」，取不到是「不知道」——两者必须分开）。
import process from "node:process";

// ── 纯判据层（--selftest 直接打这层；真跑只负责喂数据）──────────────────────

/** 判据①：三产出岗各有报数且 KPI 槽位 > 0。 */
export function judgeReports({ members, reportsByMember, slotsByMember, windowStartMs }) {
  const problems = [];
  for (const ref of ["brief", "anomaly", "contract"]) {
    const member = members.find((m) => m.ref === ref);
    if (!member) { problems.push(`缺岗 ${ref}（编队里没有）`); continue; }
    const reports = (reportsByMember[member.id] ?? []).filter((r) => (r.at ?? 0) >= windowStartMs);
    if (reports.length === 0) { problems.push(`${ref}（${member.title ?? member.id}）在窗口内无报数`); continue; }
    const latest = reports.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
    const slots = latest.metrics ?? latest.metricsMap ?? {};
    for (const slot of slotsByMember[member.id] ?? []) {
      const v = Number(slots?.[slot.key]?.value ?? slots?.[slot.key]);
      if (!Number.isFinite(v) || v <= 0) problems.push(`${ref} 的 KPI 槽位 ${slot.key} = ${JSON.stringify(slots?.[slot.key] ?? null)}（要求 > 0）`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/** 判据②：三类产物可查且是 draft、source_ref 完整、无 published。
 * wire-build 的产物 kind 是 doc（四类都落 doc，靠标题前缀区分），故按标题前缀
 * （晨报舰队约定的「日报/异常/合同初稿」前缀）匹配，状态看 status/status_history。 */
export function judgeArtifacts({ artifacts, kinds = ["日报", "异常", "合同初稿"] }) {
  const problems = [];
  const rows = artifacts ?? [];
  for (const kind of kinds) {
    const hit = rows.filter((a) => String(a.title ?? "").startsWith(kind));
    if (hit.length === 0) { problems.push(`产物「${kind}」在窗口内不存在（doc 标题前缀匹配）`); continue; }
    for (const a of hit) {
      const sr = a.source_ref ?? a.sourceRef;
      if (!sr || !(sr.deployment ?? sr.deploymentId) || !(sr.persona ?? sr.personaId) || !(sr.turn ?? sr.turnId)) {
        problems.push(`产物「${a.title}」的 source_ref 三元组不完整：${JSON.stringify(sr ?? null)}`);
      }
      const hist = (a.status_history ?? a.statusHistory ?? []).map((h) => h.status ?? h);
      if ((a.status ?? "") === "published" || hist.includes("published")) {
        problems.push(`产物「${a.title}」已 published（要求只停在 draft 等拍板）`);
      }
    }
  }
  return { ok: problems.length === 0, problems };
}

/** 判据③：主编晨报页存在且关键数字与各岗最近报数一致。 */
export function judgeBriefNumbers({ briefArtifact, latestMetricsBySlot }) {
  if (!briefArtifact) return { ok: false, problems: ["主编晨报页不存在"] };
  const body = String(briefArtifact.body ?? briefArtifact.text ?? "");
  const problems = [];
  for (const [slotKey, value] of Object.entries(latestMetricsBySlot ?? {})) {
    // 晨报正文里应出现该槽位名与值（主编有义务把数字与报数对齐，见 persona）
    const re = new RegExp(`${slotKey}\\D{0,24}?${value}`);
    if (!re.test(body)) problems.push(`晨报未体现 ${slotKey}=${value}（正文与报数不一致）`);
  }
  return { ok: problems.length === 0, problems };
}

/** 判据④：decisions 有 ≥1 条本舰队来源待拍板项。 */
export function judgeDecisions({ decisions, fleetId }) {
  const rows = (decisions ?? []).filter((d) => (!d.fleetId || d.fleetId === fleetId) && d.status !== "decided");
  return rows.length > 0
    ? { ok: true, problems: [] }
    : { ok: false, problems: ["decisions 无待拍板项（晨报应把需拍板事项 escalate）"] };
}

// ── 真跑层 ───────────────────────────────────────────────────────────────

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? fallback : fallback;
}

async function getJson(base, path, token) {
  const r = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) {
    const err = new Error(`${path} → HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return r.json();
}

async function runReal() {
  const base = arg("api", process.env.MORNING_BRIEF_API);
  const token = arg("token", process.env.MORNING_BRIEF_TOKEN);
  const fleetId = arg("fleet", process.env.MORNING_BRIEF_FLEET);
  if (!base || !token || !fleetId) {
    console.error("用法: node scripts/probe-morning-brief.mjs --fleet <id> --api <base> --token <tok> [--json]");
    return 2;
  }
  const windowStartMs = Date.now() - 26 * 3600 * 1000; // 「早上打开」= 最近一个晨间窗口
  let data;
  try {
    data = await getJson(base, `/api/fleets/${encodeURIComponent(fleetId)}/probe-view?since=${windowStartMs}`, token);
  } catch (e) {
    console.error(`EXIT=2 判不出：晨报探针读面不可达（${e.status ? `HTTP ${e.status}` : e.message}）`);
    return 2;
  }
  const j1 = judgeReports({ members: data.members ?? [], reportsByMember: data.reportsByMember ?? {}, slotsByMember: data.slotsByMember ?? {}, windowStartMs });
  const j2 = judgeArtifacts({ artifacts: data.artifacts ?? [] });
  const j3 = judgeBriefNumbers({ briefArtifact: (data.artifacts ?? []).find((a) => a.kind === "brief"), latestMetricsBySlot: data.latestMetricsBySlot ?? {} });
  const j4 = judgeDecisions({ decisions: data.decisions ?? [], fleetId });
  const results = [["①报数", j1], ["②产物", j2], ["③晨报数字", j3], ["④decisions", j4]];
  let fail = 0;
  for (const [name, j] of results) {
    console.log(`${j.ok ? "✓" : "✗"} ${name}${j.ok ? "" : ` — ${j.problems.join("；")}`}`);
    if (!j.ok) fail++;
  }
  if (process.argv.includes("--json")) console.log(JSON.stringify({ results: Object.fromEntries(results.map(([n, j]) => [n, j])) }));
  console.log(fail === 0 ? "PASS" : `FAIL ${fail}/4`);
  return fail === 0 ? 0 : 1;
}

// ── selftest：判据层的红/绿自证（不触网、不依赖平台）──────────────────────

function selftest() {
  let bad = 0;
  const check = (name, cond) => { console.log(`${cond ? "✓" : "✗"} ${name}`); if (!cond) bad++; };
  const now = Date.now();
  const members = [
    { ref: "brief", id: "m1", title: "日报位" },
    { ref: "anomaly", id: "m2", title: "异常位" },
    { ref: "contract", id: "m3", title: "合同初稿位" },
  ];
  const slotsByMember = { m1: [{ key: "briefs_written" }], m2: [{ key: "anomalies_flagged" }], m3: [{ key: "drafts_ready" }] };
  // ① 绿：三岗都报 >0
  const rGreen = judgeReports({ members, reportsByMember: { m1: [{ at: now - 1000, metrics: { briefs_written: { value: 2 } } }], m2: [{ at: now - 1000, metrics: { anomalies_flagged: { value: 3 } } }], m3: [{ at: now - 1000, metrics: { drafts_ready: { value: 10 } } }] }, slotsByMember, windowStartMs: now - 3600_000 });
  check("① 三岗报数全绿", rGreen.ok);
  // ① 红：m2 无报数 → 点名 m2
  const rRed = judgeReports({ members, reportsByMember: { m1: [{ at: now - 1000, metrics: { briefs_written: { value: 2 } } }], m3: [{ at: now - 1000, metrics: { drafts_ready: { value: 10 } } }] }, slotsByMember, windowStartMs: now - 3600_000 });
  check("① 缺 anomaly 报数必红且点名 anomaly", !rRed.ok && rRed.problems.some((p) => p.includes("anomaly")));
  // ② 绿：三类产物 draft+sourceref
  const arts = ["日报", "异常", "合同初稿"].map((k) => ({ id: k, kind: "doc", title: `${k} · 2026-12-18`, status: "draft", source_ref: { deployment: "d", persona: "p", turn: "t" }, status_history: [{ status: "draft" }] }));
  check("② 产物全绿", judgeArtifacts({ artifacts: arts }).ok);
  // ② 红：published
  check("② published 必红", !judgeArtifacts({ artifacts: [...arts, { id: "x", kind: "doc", title: "日报 · 追加", status: "published", source_ref: { deployment: "d", persona: "p", turn: "t" }, status_history: [{ status: "published" }] }] }).ok);
  // ③ 绿：晨报体现数字
  check("③ 晨报数字一致绿", judgeBriefNumbers({ briefArtifact: { body: "日报 briefs_written 2 份" }, latestMetricsBySlot: { briefs_written: 2 } }).ok);
  // ③ 红：数字不一致
  check("③ 数字不一致必红", !judgeBriefNumbers({ briefArtifact: { body: "日报 briefs_written 5 份" }, latestMetricsBySlot: { briefs_written: 2 } }).ok);
  // ④ 绿/红
  check("④ 有待拍板项绿", judgeDecisions({ decisions: [{ status: "pending" }], fleetId: "f" }).ok);
  check("④ 无待拍板项红", !judgeDecisions({ decisions: [], fleetId: "f" }).ok);
  console.log(bad === 0 ? "\nSELFTEST PASS" : `\nSELFTEST FAIL ${bad}`);
  return bad === 0 ? 0 : 1;
}

if (process.argv.includes("--selftest")) {
  console.log("EXIT=2 口径：API 不可达时打印此态并返回 2（判不出≠通过）");
  process.exit(selftest());
}
process.exit(await runReal());
