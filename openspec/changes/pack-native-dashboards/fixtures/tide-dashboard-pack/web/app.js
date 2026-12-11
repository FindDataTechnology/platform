// The Tide dashboard app — pack-native, pure static, zero server code.
//
// Renders: KPI row · wave lanes · task table (real pagination + gate expansion
// + evidence links) · pack discovery. All maths lives in core.mjs; this file is
// fetch + DOM only. The same bytes run standalone, inside facet's embedded app,
// and inside 壹座's external-service iframe — the base URL is runtime config
// (see resolveBase), never a baked domain.

import {
  ACTIVE_STATUSES,
  PAGE_SIZE,
  STATUS_ORDER,
  escapeHtml,
  filterTasks,
  formatBytes,
  formatDuration,
  formatRate,
  gateDetail,
  kpiFrom,
  packRows,
  paginate,
  resolveBase,
  waveRow,
} from "./core.mjs";

const state = {
  base: resolveBase(window.location.search, window),
  overview: null,
  tasks: null,
  packs: { installed: null, catalog: null },
  filter: readFilter(),
  page: 1,
  expanded: new Set(),
  error: null,
  loading: true,
  packsError: null,
};

function readFilter() {
  const q = new URLSearchParams(window.location.search);
  return { change: q.get("change") ?? "", status: q.get("status") ?? "all" };
}

function writeFilter() {
  const q = new URLSearchParams(window.location.search);
  if (state.filter.change) q.set("change", state.filter.change);
  else q.delete("change");
  if (state.filter.status && state.filter.status !== "all") q.set("status", state.filter.status);
  else q.delete("status");
  const next = `${window.location.pathname}${q.toString() ? `?${q}` : ""}`;
  window.history.replaceState(null, "", next);
}

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (res.status === 401) {
    throw Object.assign(new Error("login required"), { code: 401 });
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function load() {
  const base = state.base;
  state.loading = true;
  state.error = null;
  render();
  try {
    const [overview, tasks] = await Promise.all([
      getJson(`${base}/api/tide/overview`),
      getJson(`${base}/api/tide/tasks`),
    ]);
    state.overview = overview;
    state.tasks = Array.isArray(tasks?.tasks) ? tasks.tasks : [];
  } catch (err) {
    state.error = err?.code === 401 ? "login" : String(err?.message ?? err);
    state.overview = null;
    state.tasks = null;
  } finally {
    state.loading = false;
    render();
  }
  void loadPacks();
}

async function loadPacks() {
  const base = state.base;
  state.packsError = null;
  const [installed, catalog] = await Promise.allSettled([
    getJson(`${base}/api/mypacks`),
    getJson(`${base}/api/marketplace/marketplace.json`),
  ]);
  state.packs.installed = installed.status === "fulfilled" ? installed.value?.packs ?? [] : null;
  state.packs.catalog = catalog.status === "fulfilled" ? catalog.value?.plugins ?? [] : null;
  if (state.packs.installed === null && state.packs.catalog === null) {
    state.packsError = installed.status === "rejected" ? installed.reason : catalog.reason;
  }
  render();
}

// ── render ──────────────────────────────────────────────────────────────────

function kpiCard(label, value, hint) {
  return `<div class="kpi" data-testid="kpi-${label}">
    <div class="kpi-value">${escapeHtml(value)}</div>
    <div class="kpi-label">${escapeHtml(label)}</div>
    ${hint ? `<div class="kpi-hint">${escapeHtml(hint)}</div>` : ""}
  </div>`;
}

function renderKpis() {
  const k = kpiFrom({ overview: state.overview, tasks: state.tasks ?? [] });
  return `<section class="kpis" data-testid="tide-kpis">
    ${kpiCard("运行中波次", k.openWaves, `${k.totalWaves} 总波次`)}
    ${kpiCard("活跃任务", k.activeTasks, `${ACTIVE_STATUSES.join(" / ")}`)}
    ${kpiCard("24h gate 通过率", formatRate(k.gatePassRate24h), "无判定显示 —")}
    ${kpiCard("blocked", k.blocked, "需人工处置")}
    ${kpiCard("24h 失败", k.failed24h, "窗口内 failed")}
    ${kpiCard("待派", k.unassigned, "queued")}
  </section>`;
}

function renderBars(row) {
  return `<div class="bars" title="${escapeHtml(JSON.stringify(row.counts))}">${row.bars
    .map(
      (b) =>
        `<span class="bar bar-${escapeHtml(b.status)}" style="width:${Math.max(2, b.pct)}%" title="${escapeHtml(
          `${b.status} ${b.count}`,
        )}"></span>`,
    )
    .join("")}</div>`;
}

function renderWaves() {
  const waves = (state.overview?.waves ?? []).map((w) => waveRow(w));
  const open = waves.filter((w) => w.open);
  const closed = waves.filter((w) => !w.open);
  const card = (w) => `<article class="wave ${w.open ? "wave-open" : "wave-closed"}" data-testid="wave-${escapeHtml(w.waveId)}">
      <header>
        <span class="badge badge-${escapeHtml(w.status)}">${escapeHtml(w.status)}</span>
        <strong>${escapeHtml(w.waveId)}</strong>
        <span class="muted">${escapeHtml(w.fleetId ?? "—")} · ${formatDuration(w.ageMs)}</span>
      </header>
      ${renderBars(w)}
      <div class="wave-meta">
        <span>${w.taskCount} 任务</span>
        ${Object.entries(w.counts)
          .map(([s, n]) => `<span class="chip chip-${escapeHtml(s)}">${escapeHtml(s)} ${n}</span>`)
          .join("")}
        <span class="muted">gate: ${w.gates.pass} pass / ${w.gates.fail} fail / ${w.gates.unknown} 未判</span>
      </div>
    </article>`;
  return `<section class="waves" data-testid="tide-waves">
    <h2>波次泳道</h2>
    ${open.length ? open.map(card).join("") : `<p class="empty">没有 open 波次</p>`}
    ${
      closed.length
        ? `<details class="closed-waves"><summary>已关闭波次（${closed.length}）</summary>${closed.map(card).join("")}</details>`
        : ""
    }
  </section>`;
}

function renderFilters() {
  const statuses = ["all", ...STATUS_ORDER];
  return `<div class="filters" data-testid="tide-filters">
    <label>change <input id="filter-change" type="text" value="${escapeHtml(state.filter.change)}" placeholder="change id"></label>
    <label>status <select id="filter-status">${statuses
      .map((s) => `<option value="${s}" ${state.filter.status === s ? "selected" : ""}>${s}</option>`)
      .join("")}</select></label>
  </div>`;
}

function renderTaskRow(t) {
  const gate = gateDetail(t);
  const open = state.expanded.has(t.taskId);
  const evidence = gate.evidence.length
    ? gate.evidence
        .map(
          (e) =>
            `<a href="${escapeHtml(`${state.base}/api/browser/evidence/${e.path}`)}" target="_blank" rel="noreferrer">${escapeHtml(
              e.check ?? e.path,
            )}</a>`,
        )
        .join(" ")
    : "—";
  return `<tr class="task-row ${open ? "expanded" : ""}" data-testid="task-${escapeHtml(t.taskId)}">
      <td class="mono"><button class="expand" data-task="${escapeHtml(t.taskId)}" aria-expanded="${open}">${open ? "▾" : "▸"}</button> ${escapeHtml(
        t.taskId,
      )}</td>
      <td class="mono">${escapeHtml(t.changeId ?? "—")}</td>
      <td><span class="chip chip-${escapeHtml(t.status)}">${escapeHtml(t.status)}</span></td>
      <td><span class="chip chip-gate-${escapeHtml(gate.verdict)}">${escapeHtml(gate.verdict)}</span></td>
      <td>${evidence}</td>
      <td class="muted">${t.updatedAt ? escapeHtml(new Date(Number(t.updatedAt)).toLocaleString()) : "—"}</td>
    </tr>
    ${
      open
        ? `<tr class="gate-detail"><td colspan="6">
            <div><strong>gate:</strong> ${escapeHtml(gate.verdict)} — ${escapeHtml(gate.reason)}</div>
            ${
              gate.missing.length
                ? `<ul class="missing">${gate.missing.map((m) => `<li>${escapeHtml(m)}</li>`).join("")}</ul>`
                : ""
            }
            ${gate.evidence.length ? `<div><strong>证据:</strong> ${evidence}</div>` : ""}
          </td></tr>`
        : ""
    }`;
}

function renderTasks() {
  const filtered = filterTasks(state.tasks ?? [], state.filter);
  const page = paginate(filtered, state.page, PAGE_SIZE);
  state.page = page.page;
  return `<section class="tasks" data-testid="tide-tasks">
    <h2>任务 <span class="muted">${page.total} 条</span></h2>
    ${renderFilters()}
    ${
      page.total === 0
        ? `<p class="empty">当前筛选下没有任务</p>`
        : `<table data-testid="task-table">
      <thead><tr><th>task</th><th>change</th><th>status</th><th>gate</th><th>evidence</th><th>updated</th></tr></thead>
      <tbody>${page.rows.map(renderTaskRow).join("")}</tbody>
    </table>
    <nav class="pager" data-testid="task-pager">
      <button data-page="prev" ${page.hasPrev ? "" : "disabled"}>上一页</button>
      <span>第 ${page.page} / ${page.pageCount} 页 · 每页 ${page.pageSize}</span>
      <button data-page="next" ${page.hasNext ? "" : "disabled"}>下一页</button>
    </nav>`
    }
  </section>`;
}

function renderPacks() {
  const rows = packRows(state.packs.installed ?? [], state.packs.catalog ?? []);
  const body = rows.length
    ? rows
        .map(
          (r) => `<tr data-testid="pack-${escapeHtml(r.packId)}">
        <td class="mono">${escapeHtml(r.packId)}</td>
        <td>${escapeHtml(r.name)}${r.dashboard ? ` <span class="badge badge-dash" title="自带 dashboard：${escapeHtml(r.dashboard.title)}">dashboard</span>` : ""}</td>
        <td>${r.installed ? `v${escapeHtml(String(r.version ?? "?"))}` : `<span class="muted">未安装</span>`}</td>
        <td>${
          r.updateAvailable
            ? `<span class="badge badge-update">可更新 v${escapeHtml(String(r.version))} → v${escapeHtml(String(r.latest))}</span>`
            : r.latest
              ? `<span class="muted">v${escapeHtml(String(r.latest))}</span>`
              : "—"
        }</td>
        <td>${escapeHtml(r.marketCategory ?? r.source ?? "—")}</td>
        <td>${
          r.dashboard
            ? `${escapeHtml(r.dashboard.title)} · ${r.dashboard.fileCount} 文件 · ${formatBytes(r.dashboard.bytes)}`
            : `<span class="muted">—</span>`
        }</td>
      </tr>`,
        )
        .join("")
    : "";
  return `<section class="packs" data-testid="tide-packs">
    <h2>Pack 发现与管理 <span class="muted">只读 · 安装/更新走宿主</span></h2>
    ${
      state.packsError
        ? `<p class="error" data-testid="packs-error">pack 读面不可达（${escapeHtml(
            String(state.packsError?.message ?? state.packsError),
          )}）——已装/在册清单需要宿主会话，沙箱内不注入凭据。</p>`
        : rows.length
          ? `<table data-testid="pack-table">
      <thead><tr><th>pack</th><th>名称</th><th>已装</th><th>最新</th><th>来源</th><th>dashboard</th></tr></thead>
      <tbody>${body}</tbody></table>`
          : `<p class="empty">没有已装或在册的 pack</p>`
    }
  </section>`;
}

function renderError() {
  const login = state.error === "login";
  return `<div class="state error" data-testid="tide-error">
    <strong>${login ? "需要登录" : "读端点不可达"}</strong>
    <p>${
      login
        ? "这个 dashboard 是纯静态资产，不带凭据；/api/tide/* 需要本部署的会话。在宿主（壹座 / facet）里打开即继承会话。"
        : escapeHtml(String(state.error))
    }</p>
    <button id="retry">重试</button>
  </div>`;
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;
  if (state.loading) {
    root.innerHTML = `<div class="state loading" data-testid="tide-loading">加载中…</div>`;
    return;
  }
  if (state.error) {
    root.innerHTML = renderError();
    root.querySelector("#retry")?.addEventListener("click", () => void load());
    return;
  }
  const sampled = state.overview?.sampledAt ? new Date(Number(state.overview.sampledAt)).toLocaleString() : "—";
  root.innerHTML = `
    <header class="top">
      <div>
        <h1>Tide Dashboard</h1>
        <p class="muted">pack 自带看板 · 数据来自 /api/tide/*（只读）· 采样 ${escapeHtml(sampled)}</p>
      </div>
      <button id="refresh" data-testid="tide-refresh">刷新</button>
    </header>
    ${renderKpis()}
    ${renderWaves()}
    ${renderTasks()}
    ${renderPacks()}
  `;
  wire();
}

function wire() {
  document.getElementById("refresh")?.addEventListener("click", () => void load());
  const change = document.getElementById("filter-change");
  change?.addEventListener("change", () => {
    state.filter.change = change.value;
    state.page = 1;
    writeFilter();
    render();
  });
  const status = document.getElementById("filter-status");
  status?.addEventListener("change", () => {
    state.filter.status = status.value;
    state.page = 1;
    writeFilter();
    render();
  });
  for (const btn of document.querySelectorAll(".expand")) {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-task");
      if (state.expanded.has(id)) state.expanded.delete(id);
      else state.expanded.add(id);
      render();
    });
  }
  for (const btn of document.querySelectorAll("[data-page]")) {
    btn.addEventListener("click", () => {
      state.page += btn.getAttribute("data-page") === "next" ? 1 : -1;
      render();
    });
  }
}

export { render, state };
void load();
