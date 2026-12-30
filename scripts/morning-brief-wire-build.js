#!/usr/bin/env node
// morning-brief-wire-build — 晨报舰队四岗错峰节奏（wire-build 接线计划）的单一 JS 定义与校验器。
//
// 与 fleet-packs/wire/morning-brief-fleet/template.json 对齐（时区 Asia/Shanghai）：
//   07 40  brief-daily     日报位      cron 40 7 * * *   KPI briefs_written
//   07 50  anomaly-watch   异常位      cron 50 7 * * *   KPI anomalies_flagged
//   08 00  contract-draft  合同初稿位  cron 0 8 * * *    KPI drafts_ready
//   08 10  chief-editor    主编位      cron 10 8 * * *   KPI brief_published
//
// 编队边：四条 trigger（cron 点火四岗，主编在三产出岗之后收口）+ 三条 handoff（三产出岗 → 主编）。
// 本脚本只产出接线计划并校验节奏不变量（不写盘、不铸造；落盘归 fleet-packs 的铸造器）。
//
// 用法：
//   node scripts/morning-brief-wire-build.js            # 打印四岗 cron 表
//   node scripts/morning-brief-wire-build.js --json     # 输出接线计划 JSON
//   node scripts/morning-brief-wire-build.js --check    # 校验节奏不变量 + parseFleetTemplate（rc=0/1）

import process from "node:process";
import { parseFleetTemplate } from "../server/fleet-template.js";

export const MORNING_BRIEF_TIMEZONE = "Asia/Shanghai";

/** 对外窗口文案（「时 分」人读格式；cron 字段顺序是 分 时，二者不要混）。 */
export const MORNING_BRIEF_WINDOW = Object.freeze({
  timezone: MORNING_BRIEF_TIMEZONE,
  opens: "07 40",
  closes: "08 10",
});

export const MORNING_BRIEF_POSTS = Object.freeze([
  Object.freeze({
    id: "brief-daily",
    ref: "brief",
    title: "日报位",
    cron: "40 7 * * *",
    tz: MORNING_BRIEF_TIMEZONE,
    kpiSlot: Object.freeze({ key: "briefs_written", label: "日报草稿", unit: "份" }),
    promptTemplate:
      "汇总昨日各线运营事实成一份日报草稿（数字逐条带来源，取不到的如实标注），落 doc 草稿不直发。收尾必 report_status（槽位 briefs_written）。{{fleetContext}}",
  }),
  Object.freeze({
    id: "anomaly-watch",
    ref: "anomaly",
    title: "异常位",
    cron: "50 7 * * *",
    tz: MORNING_BRIEF_TIMEZONE,
    kpiSlot: Object.freeze({ key: "anomalies_flagged", label: "标红异常", unit: "条" }),
    promptTemplate:
      "对照基线逐条判异常并标红，产出异常清单草稿；无异常如实报 0，绝不凑数。收尾必 report_status（槽位 anomalies_flagged）。{{fleetContext}}",
  }),
  Object.freeze({
    id: "contract-draft",
    ref: "contract",
    title: "合同初稿位",
    cron: "0 8 * * *",
    tz: MORNING_BRIEF_TIMEZONE,
    kpiSlot: Object.freeze({ key: "drafts_ready", label: "合同初稿", unit: "份" }),
    promptTemplate:
      "按待办清单批量起合同初稿（缺失事实留【待确认】占位，绝不编造），落 draft 交审不直发。收尾必 report_status（槽位 drafts_ready）。{{fleetContext}}",
  }),
  Object.freeze({
    id: "chief-editor",
    ref: "chief",
    title: "主编位",
    cron: "10 8 * * *",
    tz: MORNING_BRIEF_TIMEZONE,
    kpiSlot: Object.freeze({ key: "brief_published", label: "晨报", unit: "份" }),
    promptTemplate:
      "汇总三岗报数与草稿成晨报页（缺位岗标「未收到」，数字与报数一致），待拍板事项 escalate 进 decisions；落草稿不直发。收尾必 report_status（槽位 brief_published）。{{fleetContext}}",
  }),
]);

/** 三产出岗 → 主编 的三条 handoff（编队边的行为面）。 */
export const MORNING_BRIEF_HANDOFFS = Object.freeze([
  Object.freeze({ kind: "handoff", from: "brief", to: "chief" }),
  Object.freeze({ kind: "handoff", from: "anomaly", to: "chief" }),
  Object.freeze({ kind: "handoff", from: "contract", to: "chief" }),
]);

const EXPECTED_IDS = Object.freeze(["brief-daily", "anomaly-watch", "contract-draft", "chief-editor"]);
const EXPECTED_KPI_KEYS = Object.freeze({
  "brief-daily": "briefs_written",
  "anomaly-watch": "anomalies_flagged",
  "contract-draft": "drafts_ready",
  "chief-editor": "brief_published",
});

/** 解析每日 cron（5 段：分 时 * * *），返回 { minute, hour, minutesOfDay }；不合形状即抛错。 */
export function parseDailyCron(expr) {
  const parts = String(expr ?? "")
    .trim()
    .split(/\s+/);
  if (parts.length !== 5) throw new Error(`cron must have 5 fields: ${expr}`);
  const [minRaw, hourRaw, dom, mon, dow] = parts;
  if (dom !== "*" || mon !== "*" || dow !== "*") {
    throw new Error(`cron must run daily (* * *): ${expr}`);
  }
  if (!/^\d{1,2}$/.test(minRaw) || !/^\d{1,2}$/.test(hourRaw)) {
    throw new Error(`cron minute/hour must be numbers: ${expr}`);
  }
  const minute = Number(minRaw);
  const hour = Number(hourRaw);
  if (minute > 59) throw new Error(`cron minute out of range: ${expr}`);
  if (hour > 23) throw new Error(`cron hour out of range: ${expr}`);
  return { minute, hour, minutesOfDay: hour * 60 + minute };
}

/** 分钟数 → 「时 分」人读格式（如 440 → "07 40"）。 */
export function formatClock(minutesOfDay) {
  const h = Math.floor(minutesOfDay / 60);
  const m = minutesOfDay % 60;
  return `${String(h).padStart(2, "0")} ${String(m).padStart(2, "0")}`;
}

/** 按岗位生成 trigger 边：cron(<expr>) → 成员 ref。 */
export function triggerEdges(posts = MORNING_BRIEF_POSTS) {
  return posts.map((p) => ({ kind: "trigger", from: `cron(${p.cron})`, to: p.ref }));
}

/** wire-build 接线计划：四岗 cadence + 窗口 + 编队边（纯数据，可 JSON 化）。 */
export function buildWireBuildPlan({
  posts = MORNING_BRIEF_POSTS,
  handoffs = MORNING_BRIEF_HANDOFFS,
} = {}) {
  return {
    timezone: MORNING_BRIEF_TIMEZONE,
    window: { ...MORNING_BRIEF_WINDOW },
    posts: posts.map((p) => ({
      id: p.id,
      ref: p.ref,
      title: p.title,
      cron: p.cron,
      tz: p.tz,
      at: formatClock(parseDailyCron(p.cron).minutesOfDay),
      kpiSlot: { ...p.kpiSlot },
    })),
    handoffs: handoffs.map((h) => ({ ...h })),
    orchestration: {
      mode: "schedule",
      edges: [...triggerEdges(posts), ...handoffs.map((h) => ({ ...h }))],
    },
  };
}

/** 供 server/fleet-template.js parseFleetTemplate 校验的最小 manifest 片段。 */
export function buildFleetManifest({
  posts = MORNING_BRIEF_POSTS,
  handoffs = MORNING_BRIEF_HANDOFFS,
} = {}) {
  return {
    name: "morning-brief-fleet",
    fleet: {
      name: "晨报集群",
      members: posts.map((p) => ({
        ref: p.ref,
        title: p.title,
        parentRef: null,
        target: { kind: "pack-preset", packId: "morning-brief-fleet", presetId: p.id },
        kpiSlots: [{ ...p.kpiSlot }],
        cadence: { cron: p.cron, tz: p.tz, promptTemplate: p.promptTemplate },
      })),
      orchestration: {
        mode: "schedule",
        edges: [...triggerEdges(posts), ...handoffs.map((h) => ({ ...h }))],
      },
    },
  };
}

/** 节奏不变量校验：岗位集合/时区/每日 cron/错峰顺序/KPI 槽位/三条 handoff 汇入主编。 */
export function validateWiring({
  posts = MORNING_BRIEF_POSTS,
  handoffs = MORNING_BRIEF_HANDOFFS,
} = {}) {
  const errors = [];
  const ids = posts.map((p) => p.id);
  if (JSON.stringify(ids) !== JSON.stringify(EXPECTED_IDS)) {
    errors.push(`岗位集合/顺序应为 ${EXPECTED_IDS.join(", ")}，实际 ${ids.join(", ")}`);
  }

  let prevMinutes = -1;
  for (const post of posts) {
    const label = post.id ?? "(unnamed)";
    if (post.tz !== MORNING_BRIEF_TIMEZONE) {
      errors.push(`${label} 的时区应为 ${MORNING_BRIEF_TIMEZONE}，实际 ${JSON.stringify(post.tz ?? null)}`);
    }
    const expectedKpi = EXPECTED_KPI_KEYS[post.id];
    if (expectedKpi && post.kpiSlot?.key !== expectedKpi) {
      errors.push(`${label} 的 KPI 槽位应为 ${expectedKpi}，实际 ${JSON.stringify(post.kpiSlot?.key ?? null)}`);
    }
    let parsed;
    try {
      parsed = parseDailyCron(post.cron);
    } catch (e) {
      errors.push(`${label} 的 cron 非法：${e.message}`);
      continue;
    }
    if (parsed.minutesOfDay <= prevMinutes) {
      errors.push(`${label} 的 cron ${post.cron} 未错峰（须晚于上一岗）`);
    }
    prevMinutes = parsed.minutesOfDay;
  }

  // 窗口文案与首末岗位的真实 cron 时间一致。
  const first = posts[0];
  const last = posts[posts.length - 1];
  if (first?.cron && last?.cron) {
    try {
      const opens = formatClock(parseDailyCron(first.cron).minutesOfDay);
      const closes = formatClock(parseDailyCron(last.cron).minutesOfDay);
      if (MORNING_BRIEF_WINDOW.opens !== opens || MORNING_BRIEF_WINDOW.closes !== closes) {
        errors.push(
          `窗口文案 ${MORNING_BRIEF_WINDOW.opens}–${MORNING_BRIEF_WINDOW.closes} 与首末岗位 ${opens}–${closes} 不一致`,
        );
      }
    } catch {
      // cron 解析错误已在上面点名，这里不重复。
    }
  }

  const chief = posts.find((p) => p.id === "chief-editor");
  const producers = posts.filter((p) => p.id !== "chief-editor");
  const expectedHandoffs = new Set(producers.map((p) => `${p.ref}->${chief?.ref}`));
  const seenHandoffs = new Set();
  for (const h of handoffs) {
    if (h.kind !== "handoff") {
      errors.push(`handoff 边 kind 应为 handoff，实际 ${JSON.stringify(h.kind ?? null)}`);
      continue;
    }
    const key = `${h.from}->${h.to}`;
    if (seenHandoffs.has(key)) errors.push(`重复的 handoff 边 ${key}`);
    seenHandoffs.add(key);
    if (!expectedHandoffs.has(key)) {
      errors.push(`handoff 边 ${key} 不是「三产出岗 → 主编位」之一`);
    }
  }
  for (const key of expectedHandoffs) {
    if (!seenHandoffs.has(key)) errors.push(`缺少 handoff 边 ${key}`);
  }
  if (handoffs.length !== producers.length) {
    errors.push(`handoff 边应恰有 ${producers.length} 条，实际 ${handoffs.length}`);
  }

  return { ok: errors.length === 0, errors };
}

/** 全量校验：节奏不变量 + 模板解析器 parseFleetTemplate 真过一遍。 */
export function checkMorningBriefWiring(opts = {}) {
  const wiring = validateWiring(opts);
  const parsed = parseFleetTemplate(buildFleetManifest(opts));
  const errors = [...wiring.errors];
  if (!parsed.ok) errors.push(`parseFleetTemplate 拒绝：${parsed.error}`);
  return { ok: errors.length === 0, errors };
}

function printTable() {
  const plan = buildWireBuildPlan();
  console.log(`晨报舰队四岗节奏（${plan.timezone}，窗口 ${plan.window.opens}–${plan.window.closes}）：`);
  for (const p of plan.posts) {
    console.log(
      `  ${p.at}  ${p.id.padEnd(15)} ${p.title.padEnd(6)} cron(${p.cron})  kpi=${p.kpiSlot.key}`,
    );
  }
  console.log(
    `handoff: ${plan.handoffs.map((h) => `${h.from} → ${h.to}`).join(" / ")}`,
  );
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("用法: node scripts/morning-brief-wire-build.js [--json | --check]");
  } else if (process.argv.includes("--json")) {
    console.log(JSON.stringify(buildWireBuildPlan(), null, 2));
  } else if (process.argv.includes("--check")) {
    const result = checkMorningBriefWiring();
    if (result.ok) {
      console.log("CHECK OK: 四岗节奏、错峰顺序、三条 handoff 与 parseFleetTemplate 全部通过");
      process.exit(0);
    }
    for (const err of result.errors) console.error(`✗ ${err}`);
    console.error(`CHECK FAIL: ${result.errors.length} 项不达`);
    process.exit(1);
  } else {
    printTable();
  }
}