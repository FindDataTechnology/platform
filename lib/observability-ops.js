// ── 观测看板各区块的 ability op（observability 页物理下线的读面）──────────────
//
// `facet/web/public/observability.html` 曾是一张自带的控制台页（13 个区块 +
// 十几个 /api/* 读面 + 自带样式与脚本）。统一到 workbench-spec/1 之后，这张页的
// 每个区块都改由 `<Workbench>` 的 widget 渲染，widget 只能通过 ability op 取数：
//
//   ability = facet-runtime-observability，op = obs.*
//
// 每个 op 通过请求上下文（req.protocol + Host）回读 FACET 自己的读面 API —
// 与页面当年 fetch 的是同一批端点，因此**不复制任何查询逻辑**，也不另造数字。
// 上游不可用（HTTP 非 2xx / ok:false / available:false）时返回 `{ ok:false, reason }`，
// 由路由层翻成 read-envelope 的 ok:false（widget 显示错误态与原因，绝不画 0）。
// 无请求上下文（单测）时可用 `fetchJson` 注入替身。

const ABILITY = "facet-runtime-observability";
const OPS = "facet-runtime-observability";

function originOf(req) {
  if (!req || typeof req.get !== "function") return null;
  const host = req.get("host");
  if (!host) return null;
  const proto = String(req.protocol || "http").split(",")[0].trim() || "http";
  return `${proto}://${host}`;
}

function fmtPctRatio(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return "—";
  return `${(Number(v) * 100).toFixed(1)}%`;
}

function fmtPctNum(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return "—";
  return `${Number(v)}%`;
}

function fmtNum(v, digits = 1) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return "—";
  return Number(v).toFixed(digits);
}

function fmtCompact(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return "—";
  const n = Number(v);
  if (!Number.isInteger(n)) return n.toFixed(1);
  return String(n);
}

/** 协作指标的单位格式（与旧观测页 fmtMetricValue 同口径）。 */
function fmtMetricValue(metric, value = metric?.value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const n = Number(value);
  const unit = metric?.unit || "";
  if (unit === "ratio") return `${(n * 100).toFixed(1)}%`;
  if (unit === "seconds") return n >= 3600 ? `${(n / 3600).toFixed(1)} h` : n >= 60 ? `${(n / 60).toFixed(1)} min` : `${n.toFixed(1)} s`;
  if (unit === "hours") return `${n.toFixed(2)} h`;
  if (unit === "minutes") return `${n.toFixed(2)} min`;
  if (unit === "count") return String(Math.round(n));
  if (unit === "usd") return `$${n.toFixed(3)}`;
  return `${n.toFixed(2)}${unit ? ` ${unit}` : ""}`;
}

function fmtAge(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return "—";
  const s = Math.floor(Number(ms) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${(s / 3600).toFixed(1)}h`;
  return `${(s / 86400).toFixed(1)}d`;
}

const SLOT_STATE = Object.freeze({
  working: "工作中",
  preparing: "准备中",
  idle: "空闲",
  dead: "进程已死",
  stale: "超时未动",
  occupied: "占用",
});

function slotState(slot) {
  if (slot?.status === "idle") return "空闲";
  if (slot?.dead || slot?.alive === false) return "进程已死";
  if (slot?.stale) return "超时未动";
  return SLOT_STATE[slot?.status] ?? String(slot?.status ?? "—");
}

const CM_FAMILY_LABEL = Object.freeze({
  continuity: "连续性与新鲜度",
  memory_knowledge: "记忆与知识",
  decisions: "决策与审批",
  standards: "标准与治理",
  self_iteration: "自迭代与交付",
  experience: "体验与噪声",
  guardrail: "护栏",
});

/** `facet-runtime-observability` 的读面 op 集合。 */
export function observabilityOps({ fetchJson } = {}) {
  // 同一张看板同时加载 obs.bdd 与 obs.bdd.missing：两次都回读 /api/tide/stories
  // （1.3MB、首次计算偏重）。短 TTL 记忆让它们共享一次读取，既省时又避免把同一
  // 重读面并发打两次；TTL 内返回的是同一次真实采样的结果。
  const memo = new Map();

  function interpret(pathname, body) {
    if (!body || typeof body !== "object") {
      return { ok: false, code: "SOURCE_UNAVAILABLE", reason: `${pathname} 返回的不是 JSON 对象` };
    }
    if (body.ok === false) {
      const detail = body.detail || body.error || (body.empty && body.empty.reason) || "ok:false";
      return { ok: false, code: "SOURCE_UNAVAILABLE", reason: `${pathname} → ${detail}` };
    }
    if (body.available === false) {
      const gap = Array.isArray(body.gaps) && body.gaps[0] ? `${body.gaps[0].code}: ${body.gaps[0].detail || ""}` : "available=false";
      return { ok: false, code: "SOURCE_UNAVAILABLE", reason: `${pathname} → ${gap}` };
    }
    return { ok: true, body };
  }

  async function read(req, pathname, { timeoutMs = 30000, ttlMs = 0 } = {}) {
    if (ttlMs > 0) {
      const cached = memo.get(pathname);
      // 记住的是 in-flight Promise：同一张看板并发加载的 obs.bdd / obs.bdd.missing、
      // obs.workstations / obs.blueprints 会合流到同一次回读，而不是各算各的。
      if (cached && Date.now() - cached.at < ttlMs) return cached.promise;
    }
    const promise = (async () => {
      try {
        if (typeof fetchJson === "function") {
          const body = await fetchJson(pathname);
          return interpret(pathname, typeof body === "string" ? JSON.parse(body) : body);
        }
        const origin = originOf(req);
        if (!origin) {
          return { ok: false, code: "SOURCE_UNAVAILABLE", reason: `读取 ${pathname} 需要请求上下文（no req / fetchJson）` };
        }
        const url = new URL(pathname.replace(/^\//, ""), `${origin}/`).toString();
        const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          const detail = body?.detail || body?.error || `HTTP ${res.status}`;
          return { ok: false, code: "SOURCE_UNAVAILABLE", reason: `${pathname} → ${detail}` };
        }
        return interpret(pathname, body);
      } catch (error) {
        return { ok: false, code: "SOURCE_UNAVAILABLE", reason: `${pathname} 读取失败：${error?.message ?? error}` };
      }
    })();
    if (ttlMs > 0) {
      memo.set(pathname, { at: Date.now(), promise });
      promise.then((result) => {
        if (!result.ok && memo.get(pathname)?.promise === promise) memo.delete(pathname);
      });
    }
    return promise;
  }

  return {
    [`${OPS}/obs.workstations`]: async ({ req }) => {
      const r = await read(req, "api/tide/runtime", { ttlMs: 1500 });
      if (!r.ok) return r;
      const d = r.body.slots || {};
      const slots = Array.isArray(d.slots) ? d.slots : [];
      if (slots.length === 0) {
        return { empty: true, reason: "暂无槽位数据（/api/tide/runtime slots.slots 为空）", sources: [{ id: "tide-runtime", label: "GET /api/tide/runtime → slots" }] };
      }
      const rows = [...slots]
        .sort((a, b) => Number(a.seat ?? 0) - Number(b.seat ?? 0))
        .map((slot) => ({
          seat: `#${slot.seat ?? "—"}`,
          state: slotState(slot),
          mode: slot.mode ?? "—",
          change: slot.change ?? slot.key ?? "—",
          since: slot.status === "idle" ? "—" : fmtAge(slot.ageMs),
          last: slot.lastEvent?.text ? String(slot.lastEvent.text).slice(0, 60) : "—",
        }));
      return {
        data: rows,
        sources: [{ id: "tide-runtime", label: `GET /api/tide/runtime → slots（并发目标 ${d.target ?? slots.length}，工作 ${d.working ?? 0}，空闲 ${d.idle ?? 0}）` }],
      };
    },

    [`${OPS}/obs.blueprints`]: async ({ req }) => {
      const r = await read(req, "api/tide/runtime", { ttlMs: 1500 });
      if (!r.ok) return r;
      const list = Array.isArray(r.body.slots?.blueprints) ? r.body.slots.blueprints : [];
      if (list.length === 0) {
        return { empty: true, reason: "暂无蓝图数据（/api/tide/runtime slots.blueprints 为空）", sources: [{ id: "tide-runtime", label: "GET /api/tide/runtime → slots.blueprints" }] };
      }
      const rows = list.map((b) => ({
        name: String(b.name ?? "—"),
        stories: String(b.stories ?? "—"),
        changes: `${b.changesDone ?? 0}/${b.changes ?? 0}`,
        cards: `${b.done ?? 0}/${b.total ?? 0}`,
        slots: `${b.activeSlots ?? 0}（台账 ${b.running ?? 0}）`,
        actionable: String(b.actionable ?? 0),
        blocked: String(b.blocked ?? 0),
        eta: String(b.etaText ?? "—"),
      }));
      const active = r.body.slots?.blueprintActive || {};
      return {
        data: rows,
        sources: [{
          id: "tide-runtime",
          label: `GET /api/tide/runtime → slots.blueprints（${rows.length} 个蓝图；在跑席位 总 ${active.totalActiveSlots ?? 0} = 归属 ${active.assignedActiveSlots ?? 0} + 未归属 ${active.unassignedActiveSlots ?? 0}）`,
        }],
      };
    },

    [`${OPS}/obs.bdd`]: async ({ req }) => {
      const r = await read(req, "api/tide/stories", { ttlMs: 5000 });
      if (!r.ok) return r;
      const acc = r.body.acceptance;
      if (!acc || acc.available !== true) {
        return { ok: false, code: "SOURCE_UNAVAILABLE", reason: "当前 /api/tide/stories 未返回场景声明覆盖（acceptance.available=false）" };
      }
      const stories = Number(acc.stories) || 0;
      const full = Number(acc.storiesFullyDeclared) || 0;
      const scenarios = Number(acc.scenarios) || 0;
      const declared = Number(acc.declared) || 0;
      const missing = Number(acc.missing) || 0;
      return {
        data: {
          label: "BDD 验收覆盖",
          value: fmtPctRatio(acc.coverageRatio),
          hint: `故事全场景声明 ${full}/${stories} · 场景声明 ${declared}/${scenarios} · 缺声明 ${missing} 个`,
        },
        sources: [{ id: "tide-stories", label: "GET /api/tide/stories → acceptance" }],
      };
    },

    [`${OPS}/obs.bdd.missing`]: async ({ req }) => {
      const r = await read(req, "api/tide/stories", { ttlMs: 5000 });
      if (!r.ok) return r;
      const rows = [];
      for (const p of Array.isArray(r.body.products) ? r.body.products : []) {
        for (const s of Array.isArray(p.index) ? p.index : []) {
          const cov = s?.scenarioCoverage;
          if (!cov || !Array.isArray(cov.missing) || cov.missing.length === 0) continue;
          rows.push({
            row: `${p.productId || p.name || "—"} / ${s.storyId || "—"}`,
            product: String(p.productId || p.name || "—"),
            story: String(s.storyId || "—"),
            declared: `${Number(cov.declared) || 0}/${Number(cov.total) || 0}`,
            missing: String(cov.missing.join("、")),
            verdict: String(s.verdict || "—"),
          });
        }
      }
      if (rows.length === 0) {
        return { empty: true, reason: "所有故事的全部场景均已在 acceptance.yaml 声明", sources: [{ id: "tide-stories", label: "GET /api/tide/stories → products[].index[].scenarioCoverage" }] };
      }
      rows.sort((a, b) => b.missing.length - a.missing.length || a.product.localeCompare(b.product) || a.story.localeCompare(b.story));
      const top = rows.slice(0, 30);
      return {
        data: top,
        sources: [{ id: "tide-stories", label: `GET /api/tide/stories → 未完整覆盖故事，按缺声明场景数排序，前 ${top.length} / ${rows.length}` }],
      };
    },

    [`${OPS}/obs.harness`]: async ({ req }) => {
      const r = await read(req, "api/harness/overview", { ttlMs: 3000 });
      if (!r.ok) return r;
      const h = r.body;
      const cb = h.contractBoard || {};
      const cap = h.capabilities || {};
      const cand = h.capabilityCandidates || {};
      const mem = h.memory?.health || {};
      const inter = h.interactions || {};
      const rows = [
        { metric: "契约故事", value: cb.available === false ? "—" : `${cb.contractStories ?? "—"}（契约能力 ${cb.requiredCapabilitiesDistinct ?? "—"} 项）` },
        { metric: "open 契约失败", value: cb.available === false ? "—" : `${cb.openGateFailures ?? "—"} change（gate ${cb.gateOk ? "通过" : "未通过"}）` },
        { metric: "能力账本", value: `${cap.ready ?? "—"}/${cap.total ?? "—"} ready` },
        { metric: "能力复用", value: `${fmtPctRatio(cap.reuseRate)}（${cap.reuseEvents ?? "—"} 次事件）` },
        { metric: "能力候选（待评审）", value: `${cand.proposed ?? "—"} / ${cand.total ?? "—"}（已晋升 ${cand.promoted ?? "—"}）` },
        { metric: "待处理交互", value: `${inter.open ?? "—"} / ${inter.total ?? "—"}` },
        { metric: "运行装配（沙箱）", value: String(h.runtimeAssemblies?.total ?? "—") },
        { metric: "运行执行记录", value: String(h.runtimeExecutions?.total ?? "—") },
        { metric: "恢复检查点", value: String(h.runtimeCheckpoints?.total ?? "—") },
        { metric: "记忆卫生", value: mem.available === false ? "—" : `${fmtPctRatio(mem.hygieneScore)}（active ${mem.active ?? "—"} / total ${mem.totalEntries ?? "—"}）` },
      ];
      return {
        data: rows,
        sources: [{ id: "harness-overview", label: "GET /api/harness/overview（contractBoard / capabilities / capabilityCandidates / memory / interactions / runtime*）" }],
      };
    },

    [`${OPS}/obs.runtime`]: async ({ req }) => {
      const r = await read(req, "api/metrics");
      if (!r.ok) return r;
      const m = r.body;
      const rows = [
        { metric: "broker 存活", value: m.ok ? "1（ok）" : "0（不可用）" },
        { metric: "近 1 分钟请求", value: `${fmtCompact(m.requests1m)} req` },
        { metric: "近 5 分钟请求", value: `${fmtCompact(m.requests5m)} req` },
        { metric: "QPS", value: `${fmtNum(m.qps1m, 2)} req/s` },
        { metric: "5xx 错误数（5m）", value: fmtCompact(m.errors5m) },
        { metric: "5xx 错误率（5m）", value: fmtPctRatio(m.errorRate5m) },
        { metric: "延迟 P50", value: `${fmtCompact(m.latencyP50Ms)} ms` },
        { metric: "延迟 P95", value: `${fmtCompact(m.latencyP95Ms)} ms` },
        { metric: "平均延迟", value: `${fmtNum(m.latencyAvgMs, 1)} ms` },
        { metric: "累计 /api 请求", value: fmtCompact(m.requestsTotal) },
      ];
      if (m.rssBytes != null) rows.push({ metric: "RSS", value: `${(Number(m.rssBytes) / 1048576).toFixed(1)} MiB` });
      if (m.uptimeSec != null) rows.push({ metric: "运行时长", value: fmtAge(Number(m.uptimeSec) * 1000) });
      return { data: rows, sources: [{ id: "facet-metrics", label: "GET /api/metrics" }] };
    },

    [`${OPS}/obs.retro`]: async ({ req }) => {
      const r = await read(req, "api/tide/retro?days=7");
      if (!r.ok) return r;
      const m = r.body.metrics || {};
      const rows = [
        { metric: "收尾 ok 率", value: fmtPctRatio(m.settle_ok_rate) },
        { metric: "一次通过率", value: fmtPctRatio(m.first_pass_rate) },
        { metric: "返工率", value: fmtPctRatio(m.rework_rate) },
        { metric: "代码级 gate 通过率", value: fmtPctRatio(m.gate_pass_code) },
        { metric: "审核通过率（wave_reviews）", value: fmtPctRatio(m.review_pass_rate) },
        { metric: "收尾总数", value: fmtCompact(m.settled_total) },
        { metric: "收尾 ok", value: fmtCompact(m.settled_ok) },
        { metric: "返工卡", value: fmtCompact(m.rework_cards) },
        { metric: "一次通过卡", value: fmtCompact(m.first_pass_cards) },
        { metric: "gate 判定 / 通过", value: `${m.gate_total ?? "—"} / ${m.gate_pass ?? "—"}` },
        { metric: "CI 噪声 gate", value: fmtCompact(m.gate_infra_red) },
        { metric: "超时事件", value: fmtCompact(m.timeout_events) },
      ];
      return { data: rows, sources: [{ id: "tide-retro", label: `GET /api/tide/retro?days=7（bucket ${r.body.bucket ?? "—"} · backend ${r.body.backend ?? "—"}）` }] };
    },

    [`${OPS}/obs.eval`]: async ({ req }) => {
      const r = await read(req, "api/tide/eval?days=7");
      if (!r.ok) return r;
      const days = Array.isArray(r.body.days) ? r.body.days : [];
      if (days.length === 0) {
        return { empty: true, reason: "暂无评测日桶（/api/tide/eval days 为空）", sources: [{ id: "tide-eval", label: "GET /api/tide/eval?days=7" }] };
      }
      const rows = days.map((d) => ({
        bucket: `${d.bucket ?? "—"}${d.partial_day ? "（部分）" : ""}`,
        done: fmtCompact(d.done_cards),
        cycle: fmtCompact(d.cycle_p50),
        gate: fmtPctNum(d.gate_pass_code),
        sessions: fmtCompact(d.sessions),
        stale: fmtPctNum(d.stale_reap_pct),
        attributed: fmtNum(d.slot_hours_per_card_attributed, 2),
        effective: fmtNum(d.slot_hours_per_card_attributed_effective, 2),
      }));
      return { data: rows, sources: [{ id: "tide-eval", label: `GET /api/tide/eval?days=7（schema ${r.body.schema ?? "—"} · backend ${r.body.backend ?? "—"}）` }] };
    },

    [`${OPS}/obs.observation`]: async ({ req }) => {
      const r = await read(req, "api/tide/observation?days=7");
      if (!r.ok) return r;
      const days = Array.isArray(r.body.days) ? r.body.days : [];
      if (days.length === 0) {
        return { empty: true, reason: "暂无完整自然日快照（/api/tide/observation days 为空）", sources: [{ id: "bench-obs", label: "GET /api/tide/observation?days=7" }] };
      }
      const cell = (d, id, digits = 0) => (d.quality?.[id] === "no_denominator" ? "—" : fmtNum(d.values?.[id], digits));
      const rows = days.map((d) => ({
        bucket: String(d.bucket ?? "—"),
        done: cell(d, "tide.done_cards"),
        sessions: cell(d, "tide.sessions"),
        gate: cell(d, "retro.gate_pass_code", 1) === "—" ? "—" : `${fmtNum(d.values?.["retro.gate_pass_code"], 1)}%`,
        attributed: cell(d, "tide.eval.slot_hours_per_card_attributed", 2),
        effective: cell(d, "tide.eval.slot_hours_per_card_attributed_effective", 2),
      }));
      const range = r.body.range ? `${r.body.range.from}..${r.body.range.to}` : "—";
      const digest = Array.isArray(r.body.catalog_digests) && r.body.catalog_digests[0] ? String(r.body.catalog_digests[0]).slice(0, 12) : "—";
      return {
        data: rows,
        sources: [{ id: "bench-obs", label: `GET /api/tide/observation?days=7（bench_obs · ${digest} · ${range} · 快照 ${r.body.snapshot_count ?? "—"}）` }],
      };
    },

    [`${OPS}/obs.capability`]: async ({ req }) => {
      const r = await read(req, "api/capability/loop?days=7");
      if (!r.ok) return r;
      const caps = Array.isArray(r.body.attribution?.capabilities) ? r.body.attribution.capabilities : [];
      if (caps.length === 0) {
        return { empty: true, reason: `近 7 天没有带 capabilitySet 快照的卡或执行记录（已扫 ${r.body.packs ?? 0} 个 pack）`, sources: [{ id: "capability-loop", label: "GET /api/capability/loop?days=7" }] };
      }
      const rows = caps.map((c) => ({
        capability: String(c.id ?? "—"),
        selected: fmtCompact(c.selectedCount ?? 0),
        executed: fmtCompact(c.executionCount ?? 0),
        passRate: fmtPctRatio(c.acceptancePassRate),
        tokens: c.avgRealTokens == null ? "—" : String(Math.round(Number(c.avgRealTokens))),
        deviation: c.costDeviationRatio == null ? "—" : `${(Number(c.costDeviationRatio) * 100).toFixed(1)}%`,
        deferred: `${c.deferredNoMatchCount ?? 0} / ${c.deferredBudgetCount ?? 0} / ${c.deferredMaxOptionalCount ?? 0}`,
        excluded: fmtCompact(c.excludedPermissionCount ?? 0),
      }));
      const t = r.body.attribution?.totals || {};
      const proposals = Array.isArray(r.body.proposals?.proposals) ? r.body.proposals.proposals : [];
      return {
        data: rows,
        sources: [{
          id: "capability-loop",
          label: `GET /api/capability/loop?days=7（快照 ${t.snapshots ?? "—"} 张 · 执行 ${t.executions ?? "—"} 次 · 待批修订草稿 ${proposals.filter((p) => (p.status ?? "draft") === "draft").length} 个 · 已应用 ${r.body.revisions?.counts?.applied ?? 0}）`,
        }],
      };
    },

    [`${OPS}/obs.goals`]: async ({ req }) => {
      const r = await read(req, "api/goal/loops");
      if (!r.ok) return r;
      const goals = Array.isArray(r.body.goals) ? r.body.goals : [];
      if (goals.length === 0) {
        return { empty: true, reason: "还没有 Goal Loop 目标（facet goal declare --file <goal.json>）", sources: [{ id: "goal-loops", label: "GET /api/goal/loops" }] };
      }
      const rows = goals.map((g) => {
        const st = g.stats || {};
        const open = g.openRound || null;
        return {
          goalId: String(g.goalId ?? "—"),
          title: String(g.title ?? "").slice(0, 60),
          status: String(g.status ?? "—"),
          round: open ? `r${open.roundNumber ?? "—"} · ${open.status ?? "—"}` : "—",
          candidates: `${st.candidates ?? 0} 候选 / ${st.verifiedCandidates ?? 0} 已验证 / ${st.totalRounds ?? 0}/${st.maxRounds ?? "—"} rounds`,
          pause: String(g.pauseReason ?? "—"),
        };
      });
      const active = goals.filter((g) => g.status === "active").length;
      return {
        data: rows,
        sources: [{ id: "goal-loops", label: `GET /api/goal/loops（共 ${goals.length} 个 · 活跃 ${active}）` }],
      };
    },

    [`${OPS}/obs.narratives`]: async ({ req }) => {
      const r = await read(req, "api/work-narratives?limit=200");
      if (!r.ok) return r;
      const list = Array.isArray(r.body.narratives) ? r.body.narratives : [];
      if (list.length === 0) {
        return { empty: true, reason: "还没有叙事投影（运行 facet narrative sync 或打开 /work-narratives 同步来源）", sources: [{ id: "work-narratives", label: "GET /api/work-narratives?limit=200" }] };
      }
      const rows = list.slice(0, 20).map((n) => ({
        id: String(n.narrativeId ?? "—"),
        kind: String(n.kindLabel || n.kind || "—"),
        status: String(n.statusLabel || n.status || "—"),
        title: String(n.title || "").slice(0, 70),
        unread: String(n.unreadCount ?? 0),
      }));
      const f = r.body.facets || {};
      return {
        data: rows,
        sources: [{ id: "work-narratives", label: `GET /api/work-narratives?limit=200（叙事总数 ${f.total ?? list.length} · 未读 ${f.unread ?? "—"} · 前 ${rows.length} 条）` }],
      };
    },

    [`${OPS}/obs.collab`]: async ({ req }) => {
      const r = await read(req, "api/collab-metrics?tenant=default&window=14d&generation=g1&harness=all&role=all");
      if (!r.ok) return r;
      const metrics = Array.isArray(r.body.metrics) ? r.body.metrics : [];
      if (metrics.length === 0) {
        return { empty: true, reason: "接口未返回任何指标快照（/api/collab-metrics metrics 为空）", sources: [{ id: "collab-metrics", label: "GET /api/collab-metrics" }] };
      }
      const summary = r.body.summary || {};
      const ns = metrics.find((m) => m.id === "north_star_continuation_success_rate") || null;
      const breaches = Array.isArray(summary.guardrailBreaches) ? summary.guardrailBreaches.length : 0;
      const present = metrics.filter((m) => m.value !== null && m.value !== undefined).length;
      return {
        data: {
          label: "长期协作指标",
          value: ns && ns.value !== null && ns.value !== undefined ? fmtMetricValue(ns) : "—",
          hint: `北极星接力成功率 · 有值指标 ${present}/${metrics.length} · 护栏告警 ${breaches} 项 · cohort ${r.body.cohortKey ?? "—"}`,
        },
        sources: [{ id: "collab-metrics", label: `GET /api/collab-metrics?tenant=default&window=14d&generation=g1（catalog v${r.body.catalogVersion ?? "—"}）` }],
      };
    },

    [`${OPS}/obs.collab.detail`]: async ({ req }) => {
      const r = await read(req, "api/collab-metrics?tenant=default&window=14d&generation=g1&harness=all&role=all");
      if (!r.ok) return r;
      const metrics = Array.isArray(r.body.metrics) ? r.body.metrics : [];
      if (metrics.length === 0) {
        return { empty: true, reason: "接口未返回任何指标快照（/api/collab-metrics metrics 为空）", sources: [{ id: "collab-metrics", label: "GET /api/collab-metrics" }] };
      }
      const rows = metrics.map((m) => ({
        metric: String(m.title || m.id || "—"),
        family: CM_FAMILY_LABEL[m.family] ?? String(m.family ?? "—"),
        value: fmtMetricValue(m),
        status: String(m.status ?? "—"),
      }));
      return { data: rows, sources: [{ id: "collab-metrics", label: `GET /api/collab-metrics（${rows.length} 项指标 · cohort ${r.body.cohortKey ?? "—"}）` }] };
    },
  };
}

export const OBSERVABILITY_ABILITY = ABILITY;
