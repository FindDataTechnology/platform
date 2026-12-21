// ── progress-digest: the PURE half of `tide digest` ─────────────────────────
//
// WHY (2026-12-13, user): 「需要做一个方案，让人和 ai 都能很快的理解项目的进展」.
// Answering "进展如何" used to require five sources (tide status / blueprint list /
// reader logs / dashboard / MORNING-BRIEFING) and no page of conclusions. This
// module owns the testable rules only — gate-check classification, change
// grouping, decisions parsing, report assembly, the ≤30-line human render. All
// IO (sqlite ledger, buildBoard, fs) stays in scripts/tide-digest.mjs so these
// rules can be judged by `node --test` with no database.
//
// 判据来源（每段一个，不混；见 openspec/changes/add-progress-digest/design.md D2）:
//   产品面 = buildBoard() 的 kpis（同源，不自己数 verdict）
//   在做什么 = task_ledger status=running
//   卡在哪 = blocked/ready 卡的最近一次 task.gate checks
//   需拍板 = decisions.md 未勾选行

import { renderBaselineTable } from "../../lib/eval-baseline.js";

export const DIGEST_SCHEMA = "progress-digest/v1";

/** 固定顺序：人读版按这个顺序印，JSON 消费方不用猜。 */
export const BUCKET_ORDER = Object.freeze(["ci", "acceptance", "openspec", "other"]);

export const BUCKET_LABELS = Object.freeze({
  ci: "等 CI 判词",
  acceptance: "acceptance 真欠",
  openspec: "openspec 红",
  other: "其它",
  undetermined: "判不出（无 gate 记录）",
});

/**
 * Same two words as `gateCheckSatisfied` in server/tide-gate.js: a check is
 * satisfied by pass OR not_applicable. Restating only "pass" here would count
 * every legitimately waived check as a missing item.
 */
export function checkSatisfied(status) {
  return status === "pass" || status === "not_applicable";
}

/**
 * The non-pass check ids of one gate detail, in wire order.
 * `null` = no readable gate record (NOT "all passed"): the caller must show it
 * as 判不出, never fold it into a bucket.
 */
export function gateMissingIds(detail) {
  if (!detail || typeof detail !== "object" || !Array.isArray(detail.checks)) return null;
  return detail.checks
    .filter((check) => check && typeof check === "object" && !checkSatisfied(check.status))
    .map((check) => String(check.id ?? "?"));
}

/**
 * Newest `task.gate*` event (task.gate / task.gate_settled / task.gate_unknown)
 * that carries a gate detail. Later kinds only re-word the same judgement; the
 * card's gap still comes from the LAST thing the gate said (design D3).
 */
export function latestGate(events = []) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (typeof event?.kind !== "string" || !event.kind.startsWith("task.gate")) continue;
    if (!event.detail || typeof event.detail !== "object") continue;
    return event;
  }
  return null;
}

/** First failing acceptance item id, from the acceptance check's own evidence. */
export function acceptanceMissingId(detail) {
  const acceptance = Array.isArray(detail?.checks)
    ? detail.checks.find((check) => check?.id === "acceptance")
    : null;
  const items = Array.isArray(acceptance?.evidence?.items) ? acceptance.evidence.items : [];
  const failing = items.find((item) => item && !checkSatisfied(item.status));
  return failing ? String(failing.id ?? "") || null : null;
}

/**
 * Classify one card's gap from its LATEST `task.gate` detail. Rules (design D3):
 *   only ci        → 等 CI 判词
 *   contains acc   → acceptance 真欠 (+ first missing acceptance id)
 *   contains spec  → openspec 红
 *   other / mixed  → 其它, carrying the raw check ids
 *   no gate record → 判不出（无 gate 记录）, single separate bucket
 * Precedence is fixed (acceptance before openspec before ci-only) so a mixed
 * set cannot silently land in two places.
 */
export function classifyGap(detail) {
  const missing = gateMissingIds(detail);
  if (missing === null) {
    return { key: "undetermined", label: BUCKET_LABELS.undetermined, missing: null, acceptanceId: null, note: null };
  }
  let key;
  if (missing.includes("acceptance")) key = "acceptance";
  else if (missing.includes("openspec")) key = "openspec";
  else if (missing.length > 0 && missing.every((id) => id === "ci")) key = "ci";
  else key = "other";
  return {
    key,
    label: BUCKET_LABELS[key],
    missing,
    acceptanceId: key === "acceptance" ? acceptanceMissingId(detail) : null,
    // A gate that exists but names no failing check is a card blocked for a
    // reason outside the four checks; say so instead of inventing a check id.
    note: key === "other" && missing.length === 0 ? "checks 全过" : null,
  };
}

/**
 * Group blocked/ready cards by MISSING ITEM, not by change (design D3: listing
 * by change is the thing the user cannot finish reading). Examples are capped
 * at 3 per bucket; counts are exact.
 */
export function summarizeStuck(cards = []) {
  const buckets = BUCKET_ORDER.map((key) => ({ key, label: BUCKET_LABELS[key], count: 0, examples: [] }));
  const undetermined = { key: "undetermined", label: BUCKET_LABELS.undetermined, count: 0, examples: [] };
  const byKey = new Map(buckets.map((bucket) => [bucket.key, bucket]));
  const sorted = [...cards].sort((a, b) => String(a?.taskId ?? "").localeCompare(String(b?.taskId ?? "")));
  for (const card of sorted) {
    const gap = classifyGap(card?.gate ?? null);
    const target = gap.key === "undetermined" ? undetermined : byKey.get(gap.key);
    target.count += 1;
    if (target.examples.length < 3) {
      target.examples.push({
        taskId: card?.taskId ?? null,
        changeId: card?.changeId ?? null,
        status: card?.status ?? null,
        missing: gap.missing,
        acceptanceId: gap.acceptanceId,
        note: gap.note,
      });
    }
  }
  return { count: cards.length, buckets, undetermined };
}

/** One line per change for status=running cards (design D2). */
export function groupActive(cards = []) {
  const map = new Map();
  const sorted = [...cards].sort((a, b) => String(a?.changeId ?? "").localeCompare(String(b?.changeId ?? ""))
    || String(a?.taskId ?? "").localeCompare(String(b?.taskId ?? "")));
  for (const card of sorted) {
    const changeId = String(card?.changeId ?? "(无 change)");
    if (!map.has(changeId)) map.set(changeId, { changeId, repo: card?.repo ?? null, cards: [] });
    map.get(changeId).cards.push({
      taskId: card?.taskId ?? null,
      kind: card?.kind ?? "implement",
      status: card?.status ?? null,
    });
  }
  return { count: cards.length, changes: [...map.values()] };
}

/**
 * Product face: totals are the SUM of buildBoard's own kpis — this function
 * never re-derives a story verdict (spec: MUST NOT 自行重算蓝图).
 */
export function summarizeProduct(boards = [], { deliveredToday = 0, archivedToday = null } = {}) {
  const totals = { stories: 0, verified: 0, blocked: 0, ready: 0, draft: 0, verifiedRatio: 0 };
  for (const board of boards) {
    const kpis = board?.kpis ?? {};
    totals.stories += Number(kpis.total ?? 0);
    totals.verified += Number(kpis.verified ?? 0);
    totals.blocked += Number(kpis.blocked ?? 0);
    totals.ready += Number(kpis.ready ?? 0);
    totals.draft += Number(kpis.draft ?? 0);
  }
  totals.verifiedRatio = totals.stories ? Math.round((totals.verified / totals.stories) * 1000) / 1000 : 0;
  return {
    boards: boards.map((board) => ({ id: board?.product?.id ?? null, kpis: board?.kpis ?? null })),
    totals,
    deliveredToday,
    archivedToday,
  };
}

/**
 * decisions.md line shape: `- [ ] 一句话 · 需<谁> · YYYY-MM-DD · <依据>`.
 * Only unchecked lines are "open" for the digest; checked ones are history.
 * A line that does not match the full shape is still kept (text = whole body)
 * rather than dropped — a silently invisible decision is worse than an ugly one.
 */
export function parseDecisions(text = "") {
  const open = [];
  const done = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const match = raw.match(/^\s*-\s*\[( |x|X)\]\s*(.+?)\s*$/);
    if (!match) continue;
    const item = parseDecisionBody(match[2]);
    if (match[1].toLowerCase() === "x") done.push(item);
    else open.push(item);
  }
  return { open, done };
}

function parseDecisionBody(body) {
  const parts = String(body).split(" · ").map((part) => part.trim()).filter(Boolean);
  const text = parts[0] ?? String(body).trim();
  const needPart = parts.find((part) => part.startsWith("需")) ?? null;
  const datePart = parts.find((part) => /^\d{4}-\d{2}-\d{2}$/.test(part)) ?? null;
  const evidence = parts.slice(1).filter((part) => part !== needPart && part !== datePart).join(" · ") || null;
  return {
    text,
    need: needPart ? needPart.replace(/^需/, "").trim() || null : null,
    date: datePart,
    evidence,
  };
}

/** `to:done` transitions since `sinceMs` — the one definition of 交付. */
export function countDelivered(events = [], sinceMs = 0) {
  let count = 0;
  for (const event of events) {
    if (event?.kind !== "task.transition") continue;
    if (event?.detail?.to !== "done") continue;
    if (Number(event?.at ?? 0) < Number(sinceMs ?? 0)) continue;
    count += 1;
  }
  return count;
}

/** The whole report object both faces print (`--json`) or render (human). */
export function assembleDigest({
  now = new Date(),
  productSource = "buildBoard",
  gateSource = null,
  boards = [],
  deliveredToday = 0,
  archivedToday = null,
  activeCards = [],
  stuckCards = [],
  decisions = null,
  excludedMergeCards = 0,
  evalReport = null,
} = {}) {
  const product = summarizeProduct(boards, { deliveredToday, archivedToday });
  return {
    schema: DIGEST_SCHEMA,
    generatedAt: new Date(now).toISOString(),
    product: { source: productSource, gateSource, ...product },
    active: groupActive(activeCards),
    stuck: { ...summarizeStuck(stuckCards), excludedMergeCards: Number(excludedMergeCards ?? 0) },
    decisions: {
      path: decisions?.path ?? "decisions.md",
      present: Boolean(decisions?.present),
      open: Array.isArray(decisions?.open) ? decisions.open : [],
      openCount: Array.isArray(decisions?.open) ? decisions.open.length : 0,
    },
    // null = 没接线（纯单测 fixture 的形状）；对象 = tide metrics show 同源产物。
    eval: evalReport ?? null,
  };
}

export function formatStamp(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "??-?? ??:??";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function shortTaskId(taskId, changeId) {
  const id = String(taskId ?? "");
  const prefix = changeId ? `bl-${changeId}--` : "";
  return prefix && id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

function circled(n) {
  const marks = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"];
  return marks[n - 1] ?? `${n}.`;
}

function exampleOf(bucket) {
  const example = bucket?.examples?.[0];
  if (!example) return "—";
  if (bucket.key === "undetermined") return example.taskId ?? "—";
  if (bucket.key === "acceptance") {
    return `${example.taskId ?? "—"}${example.acceptanceId ? ` 缺 ${example.acceptanceId}` : ""}`;
  }
  if (bucket.key === "other") {
    if (example.note) return `${example.taskId ?? "—"}（${example.note}）`;
    const missing = Array.isArray(example.missing) ? example.missing.join("/") : "";
    return `${example.taskId ?? "—"}${missing ? `（${missing}）` : ""}`;
  }
  return example.taskId ?? "—";
}

export const EVAL_SECTION_HEADER = "━━ 评估基准 ━━";

/**
 * 「评估基准」小节（tide-eval-baseline 1.3）：与 `tide metrics show` 同一份
 * rows（`compareWithBaseline` 的产物，由 IO 侧算好传进来），只列 up/down 指标
 * ——info 指标只作读数，不进退化判定。行体直接复用 `renderBaselineTable`，
 * 保证「当前 / 基线(n=N) / Δ% / 判定词」与 CLI 表同形，不出现第二份格式。
 *
 * 只挂在 --full：人读版默认 ≤30 行（design D4），8 行指标明细归明细面。
 */
export function renderEvalSection(evalReport) {
  if (!evalReport) return [];
  if (evalReport.ok === false) {
    return [
      `${EVAL_SECTION_HEADER}  无快照`,
      `  ${evalReport.message ?? "先跑 tide metrics snapshot 或 tide metrics backfill"}`,
    ];
  }
  const rows = Array.isArray(evalReport.rows)
    ? evalReport.rows.filter((row) => row && row.direction !== "info")
    : [];
  const alarms = Array.isArray(evalReport.alarms) ? evalReport.alarms.length : 0;
  const bucket = evalReport.bucket ? `  bucket=${evalReport.bucket}` : "";
  const lines = [`${EVAL_SECTION_HEADER}${bucket}${alarms ? ` · 退化 ${alarms} 项` : ""}`];
  for (const line of renderBaselineTable(rows).split("\n")) lines.push(`  ${line}`);
  return lines;
}

/**
 * Human face. Hard budget (design D4): ≤30 lines unless `--full` — over budget
 * means the detail moves behind the flag, not that the reader scrolls.
 *
 * Worst case (non-full): 1 header + 1 product + 1 在做什么 + 8 changes + 1 spill
 * + 1 卡在哪 + 4 buckets + 1 undetermined + 1 需拍板 + 8 items + 1 spill = 29.
 */
export function renderDigest(report, { full = false } = {}) {
  const lines = [];
  const product = report?.product ?? {};
  const totals = product.totals ?? {};

  lines.push(`进展 · ${formatStamp(report?.generatedAt)}`);

  if (product.source && product.source !== "buildBoard") {
    lines.push(`━━ 产品面 ━━  判不出（${product.source}）`);
  } else {
    const ratio = totals.stories ? `${Math.round((totals.verified / totals.stories) * 100)}%` : "0%";
    // 逐 board 明细只在 --full（实测 10 个 board 铺在一行 = 263 字符，人读版
    // 就不再是「一眼看完」；proposal 的人读示意也只有 verified 比/交付/归档）。
    // JSON 面的 product.boards 一直带全量，信息不丢。
    const perBoard = full && (product.boards ?? []).length > 1
      ? ` · ${product.boards.map((board) => `${board.id ?? "?"} ${board.kpis?.verified ?? 0}/${board.kpis?.total ?? 0}`).join(" · ")}`
      : "";
    const archived = product.archivedToday === null || product.archivedToday === undefined
      ? "归档判不出"
      : `近24h 归档 ${product.archivedToday} change`;
    lines.push(`━━ 产品面 ━━  verified ${totals.verified ?? 0}/${totals.stories ?? 0} (${ratio}) · 近24h 交付 ${product.deliveredToday ?? 0} 卡 · ${archived}${perBoard}`);
  }

  const active = report?.active ?? { count: 0, changes: [] };
  lines.push(`━━ 在做什么 ━━  ${active.count ?? 0} 卡`);
  if (!active.count) {
    lines.push("  没有 running 卡");
  } else {
    const max = full ? active.changes.length : 8;
    for (const group of active.changes.slice(0, max)) {
      const cards = (group.cards ?? [])
        .map((card) => `${shortTaskId(card.taskId, group.changeId)}(${card.kind})`)
        .join(" · ");
      lines.push(`  ${group.changeId} · ${cards}`);
    }
    if (active.changes.length > max) lines.push(`  …另 ${active.changes.length - max} 个 change（--full）`);
  }

  const stuck = report?.stuck ?? { count: 0, buckets: [], undetermined: { count: 0, examples: [] } };
  lines.push(`━━ 卡在哪 ━━  ${stuck.count ?? 0} 卡`);
  if (!stuck.count) {
    lines.push("  没有卡住的卡");
  } else {
    for (const bucket of (stuck.buckets ?? []).filter((row) => row.count > 0)) {
      lines.push(`  ${bucket.label} ${bucket.count} · 例 ${exampleOf(bucket)}`);
    }
    if (stuck.undetermined?.count) {
      lines.push(`  ${stuck.undetermined.label} ${stuck.undetermined.count} · 例 ${exampleOf(stuck.undetermined)}`);
    }
  }

  const decisions = report?.decisions ?? { open: [] };
  lines.push(`━━ 需拍板 ━━  ${decisions.openCount ?? decisions.open?.length ?? 0} 项`);
  if (!decisions.present) {
    lines.push(`  （无 ${decisions.path ?? "decisions.md"}：待拍板项写进该文件，一行一项）`);
  } else if (!decisions.open?.length) {
    lines.push("  没有待拍板项");
  } else {
    const max = full ? decisions.open.length : 8;
    decisions.open.slice(0, max).forEach((item, index) => {
      const need = item.need ? ` · 需${item.need}` : "";
      const date = item.date ? ` · ${item.date}` : "";
      lines.push(`  ${circled(index + 1)} ${item.text}${need}${date}`);
    });
    if (decisions.open.length > max) lines.push(`  …另 ${decisions.open.length - max} 项（--full）`);
  }

  // 评估基准（tide-eval-baseline 1.3）：--full 才铺明细，默认版守住 30 行预算。
  if (full) {
    for (const line of renderEvalSection(report?.eval)) lines.push(line);
  }

  return lines.join("\n");
}
