// ── FACET · 知验台统一工作台（/bench/workbench） ─────────────────────────────
//
// One same-origin page served by the bench plugin itself (NOT under the
// sandboxed pack-dashboard CSP): it uses the FACET session through the plugin
// host and reads the local kernel exclusively through `/bench/kernel/*` (the
// kernel proxy injects trusted identity; no secret ever reaches the browser).
// When the kernel is not configured/reachable it stays honest: the offline
// asset face (`/bench/status`, `/bench/assets`) still renders and the UI says
// why the live sections are unavailable instead of fabricating data.

export const WORKBENCH_CSP =
  "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'";

export const WORKBENCH_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>知验台工作台 · FACET</title>
<style>
  :root {
    --bg: #0b1220; --panel: #121c2c; --panel-2: #0f1826; --line: #223347;
    --text: #e9f0f7; --dim: #94a9bd; --accent: #45c7b5; --accent-soft: #163b3a;
    --ok: #4ade80; --warn: #fbbf24; --bad: #fb7185;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: radial-gradient(1200px 500px at 12% -10%, #16324a 0%, transparent 55%), var(--bg); color: var(--text); font: 14px/1.55 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; }
  .wrap { max-width: 1180px; margin: 0 auto; padding: 20px 22px 32px; }
  header { display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-start; justify-content: space-between; border-bottom: 1px solid var(--line); padding-bottom: 14px; }
  .eyebrow { color: var(--accent); font-size: 11px; letter-spacing: 1.6px; font-weight: 700; text-transform: uppercase; }
  h1 { margin: 3px 0 3px; font-size: 25px; letter-spacing: .4px; }
  .sub { margin: 0; color: var(--dim); font-size: 13px; }
  .status { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .dot { width: 9px; height: 9px; border-radius: 999px; background: #94a3b8; display: inline-block; }
  .dot.ok { background: var(--ok); box-shadow: 0 0 0 4px rgba(74,222,128,.12); }
  .dot.warn { background: var(--warn); box-shadow: 0 0 0 4px rgba(251,191,36,.12); }
  .dot.bad { background: var(--bad); box-shadow: 0 0 0 4px rgba(251,113,133,.12); }
  .pill { border: 1px solid var(--line); border-radius: 999px; padding: 2px 10px; color: var(--dim); font-size: 12px; background: var(--panel-2); }
  button, .btn { background: var(--accent-soft); color: var(--accent); border: 1px solid var(--line); border-radius: 7px; padding: 5px 12px; font: inherit; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }
  button:hover, .btn:hover { border-color: var(--accent); }
  button.secondary { background: var(--panel-2); color: var(--dim); }
  button:disabled { opacity: .5; cursor: not-allowed; }
  .tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 14px 0; }
  .tab { background: transparent; color: var(--dim); border: 1px solid transparent; }
  .tab[aria-selected="true"] { background: var(--panel); border-color: var(--line); color: var(--text); }
  .banner { border: 1px solid var(--line); background: var(--panel); border-radius: 9px; padding: 9px 12px; color: var(--dim); font-size: 13px; margin-bottom: 14px; }
  .banner.err { border-color: rgba(251,113,133,.5); color: #fecdd3; background: rgba(251,113,133,.08); }
  .banner.warn { border-color: rgba(251,191,36,.45); color: #fde68a; background: rgba(251,191,36,.07); }
  .hidden { display: none !important; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 10px; margin-bottom: 14px; }
  .kpi { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 11px 13px; min-height: 92px; }
  .kpi .label { color: var(--dim); font-size: 12px; }
  .kpi .value { font-size: 23px; font-weight: 700; margin: 3px 0 2px; }
  .kpi .meta { color: var(--dim); font-size: 12px; }
  .panel { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 14px 15px; margin-bottom: 14px; }
  .panel h2 { margin: 0; font-size: 15px; }
  .panel-head { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin-bottom: 10px; }
  .panel-head .meta { color: var(--dim); font-size: 12px; }
  .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th { text-align: left; color: var(--dim); font-weight: 600; border-bottom: 1px solid var(--line); padding: 6px; white-space: nowrap; }
  td { border-bottom: 1px solid rgba(34,51,71,.65); padding: 6px; vertical-align: top; }
  tr:last-child td { border-bottom: 0; }
  tbody tr.rowlink { cursor: pointer; }
  tbody tr.rowlink:hover { background: rgba(69,199,181,.06); }
  .empty { color: var(--dim); font-size: 13px; padding: 6px 0; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; color: var(--dim); }
  pre { margin: 8px 0 0; padding: 10px; background: var(--panel-2); border: 1px solid var(--line); border-radius: 8px; overflow: auto; max-height: 360px; font-size: 12px; color: #cfe0ee; white-space: pre-wrap; word-break: break-word; }
  .form { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; align-items: end; margin: 8px 0 12px; padding: 10px; border: 1px dashed var(--line); border-radius: 8px; background: var(--panel-2); }
  .form label { display: flex; flex-direction: column; gap: 4px; color: var(--dim); font-size: 12px; }
  input, textarea, select { background: #0b1220; color: var(--text); border: 1px solid var(--line); border-radius: 7px; padding: 6px 8px; font: inherit; }
  textarea { min-height: 60px; resize: vertical; }
  .form-error { grid-column: 1 / -1; color: #fecdd3; font-size: 12px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
  .chip { border: 1px solid var(--line); border-radius: 6px; padding: 1px 8px; color: var(--dim); font-size: 12px; }
  .chip b { color: var(--text); font-weight: 600; }
  dl.kv { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 8px 0 0; font-size: 12.5px; }
  dl.kv dt { color: var(--dim); }
  dl.kv dd { margin: 0; word-break: break-word; }
  footer { border-top: 1px solid var(--line); margin-top: 4px; padding-top: 10px; color: var(--dim); font-size: 12px; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; }
  .ok-text { color: var(--ok); } .warn-text { color: var(--warn); } .bad-text { color: var(--bad); }
  @media (max-width: 620px) { .wrap { padding: 12px; } h1 { font-size: 21px; } }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <div class="eyebrow">FACET · 知验台知识评测内核</div>
      <h1>知验台工作台</h1>
      <p class="sub">FACET 统一入口 · 评测标准、Prompt、评测运行、对比与资产一屏核对；内核走 FACET 本地托管与可信身份代理。</p>
    </div>
    <div class="status">
      <span id="kernel-dot" class="dot"></span>
      <span id="kernel-label" class="pill">检测内核…</span>
      <span id="assets-pill" class="pill">资产…</span>
      <button id="refresh" type="button">刷新</button>
    </div>
  </header>

  <nav class="tabs" role="tablist" aria-label="知验台工作台分区">
    <button class="tab" data-tab="overview" role="tab" aria-selected="true" type="button">概览</button>
    <button class="tab" data-tab="rubrics" role="tab" aria-selected="false" type="button">评测标准</button>
    <button class="tab" data-tab="prompts" role="tab" aria-selected="false" type="button">Prompt</button>
    <button class="tab" data-tab="evaluations" role="tab" aria-selected="false" type="button">评测运行</button>
    <button class="tab" data-tab="compares" role="tab" aria-selected="false" type="button">Prompt 对比</button>
    <button class="tab" data-tab="assets" role="tab" aria-selected="false" type="button">本地资产</button>
  </nav>

  <div id="banner" class="banner hidden" role="status"></div>

  <main>
    <section data-panel="overview">
      <div class="kpis">
        <div class="kpi"><div class="label">内核连接</div><div class="value" id="kpi-kernel" style="font-size:18px">—</div><div class="meta" id="kpi-kernel-meta">/bench/kernel/healthz</div></div>
        <div class="kpi"><div class="label">评测标准</div><div class="value" id="kpi-rubrics">—</div><div class="meta">rubrics</div></div>
        <div class="kpi"><div class="label">Prompt</div><div class="value" id="kpi-prompts">—</div><div class="meta">generation prompts</div></div>
        <div class="kpi"><div class="label">最近评测运行</div><div class="value" id="kpi-evals">—</div><div class="meta">/api/evaluate</div></div>
        <div class="kpi"><div class="label">Prompt 对比</div><div class="value" id="kpi-compares">—</div><div class="meta">/api/compare</div></div>
        <div class="kpi"><div class="label">本地资产台账</div><div class="value" id="kpi-assets" style="font-size:18px">—</div><div class="meta" id="kpi-assets-meta">断网可读</div></div>
      </div>
      <div class="grid2">
        <section class="panel">
          <div class="panel-head"><h2>内核状态</h2><span class="meta">FACET 托管 / 外部内核</span></div>
          <div id="overview-kernel" class="empty">正在探测…</div>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>能力入口</h2><span class="meta">同源 FACET 会话</span></div>
          <div class="chips">
            <span class="chip">评测标准 <b>/api/rubrics</b></span>
            <span class="chip">Prompt <b>/api/prompts</b></span>
            <span class="chip">评测运行 <b>/api/evaluate</b></span>
            <span class="chip">对比 <b>/api/compare</b></span>
            <span class="chip">资产台账 <b>/bench/assets</b></span>
          </div>
          <dl class="kv">
            <dt>内核代理</dt><dd class="mono">/bench/kernel/*</dd>
            <dt>身份透传</dt><dd>FACET 会话 → 可信网关头（不把共享密钥发到浏览器）</dd>
            <dt>离线读面</dt><dd class="mono">/bench/status · /bench/assets</dd>
          </dl>
        </section>
      </div>
    </section>

    <section data-panel="rubrics" class="hidden">
      <section class="panel">
        <div class="panel-head">
          <h2>评测标准（Rubrics）</h2>
          <button id="rubric-new-toggle" type="button">＋ 新建评测标准</button>
        </div>
        <form id="rubric-form" class="form hidden">
          <label>标识 name<input name="name" required placeholder="例如 contract-quality-v1" autocomplete="off"></label>
          <label>上下文 context<input name="context" required value="general" autocomplete="off"></label>
          <label>说明 description<input name="description" placeholder="可选" autocomplete="off"></label>
          <div><button type="submit">创建</button> <button type="button" class="secondary" id="rubric-cancel">取消</button></div>
          <div class="form-error hidden" id="rubric-error"></div>
        </form>
        <div id="rubrics-body" class="empty">等待加载…</div>
      </section>
      <section class="panel hidden" id="rubric-detail-panel">
        <div class="panel-head"><h2 id="rubric-detail-title">评测标准详情</h2><button type="button" class="secondary" id="rubric-detail-close">关闭</button></div>
        <div id="rubric-detail-body"></div>
      </section>
    </section>

    <section data-panel="prompts" class="hidden">
      <section class="panel">
        <div class="panel-head"><h2>生成 Prompt</h2><span class="meta">/bench/kernel/api/prompts</span></div>
        <div id="prompts-body" class="empty">等待加载…</div>
      </section>
      <section class="panel hidden" id="prompt-detail-panel">
        <div class="panel-head"><h2 id="prompt-detail-title">Prompt 详情</h2><button type="button" class="secondary" id="prompt-detail-close">关闭</button></div>
        <div id="prompt-detail-body"></div>
      </section>
    </section>

    <section data-panel="evaluations" class="hidden">
      <section class="panel">
        <div class="panel-head"><h2>最近评测运行</h2><span class="meta">/bench/kernel/api/evaluate?limit=20</span></div>
        <div id="evaluations-body" class="empty">等待加载…</div>
      </section>
    </section>

    <section data-panel="compares" class="hidden">
      <section class="panel">
        <div class="panel-head"><h2>Prompt 对比运行</h2><span class="meta">/bench/kernel/api/compare</span></div>
        <div id="compares-body" class="empty">等待加载…</div>
      </section>
    </section>

    <section data-panel="assets" class="hidden">
      <div class="grid2">
        <section class="panel">
          <div class="panel-head"><h2>资产清单</h2><span class="meta">/bench/assets · 断网可读</span></div>
          <div id="assets-body" class="empty">等待加载…</div>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>存储绑定状态</h2><span class="meta">/bench/status</span></div>
          <div id="status-body"></div>
        </section>
      </div>
    </section>
  </main>

  <footer>
    <span>数据来自 <span class="mono">/bench/status</span>、<span class="mono">/bench/assets</span> 与 <span class="mono">/bench/kernel/api/*</span>；取不到就如实显示不可用。</span>
    <span id="footer-meta"></span>
  </footer>
</div>
<script>
(function () {
  var state = {
    kernel: { ok: false, status: 0, error: '' },
    status: null,
    assets: null,
    rubrics: null,
    prompts: null,
    evals: null,
    compares: null,
    tab: 'overview'
  };
  var $ = function (id) { return document.getElementById(id); };
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(v) {
    if (v == null) return '—';
    if (typeof v === 'object') { try { return JSON.stringify(v); } catch (e) { return String(v); } }
    return String(v);
  }
  function errText(err) {
    return err && err.message ? err.message : String(err);
  }
  function showBanner(kind, text) {
    var el = $('banner');
    if (!text) { el.className = 'banner hidden'; el.textContent = ''; return; }
    el.className = 'banner ' + (kind || '');
    el.textContent = text;
  }
  function api(path) {
    return fetch(path, { credentials: 'same-origin', cache: 'no-store' }).then(function (res) {
      return res.text().then(function (text) {
        var body = null;
        try { body = text ? JSON.parse(text) : null; } catch (e) { body = null; }
        if (!res.ok) {
          var msg = (body && (body.error || body.detail || body.message)) || ('HTTP ' + res.status);
          var err = new Error(msg);
          err.status = res.status;
          err.body = body;
          throw err;
        }
        return body;
      });
    });
  }
  function switchTab(tab) {
    state.tab = tab;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (btn) {
      btn.setAttribute('aria-selected', btn.getAttribute('data-tab') === tab ? 'true' : 'false');
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-panel]'), function (panel) {
      panel.classList.toggle('hidden', panel.getAttribute('data-panel') !== tab);
    });
  }
  function table(rows, columns, onRow) {
    if (!Array.isArray(rows) || rows.length === 0) return '<div class="empty">暂无数据。</div>';
    var head = '<tr>' + columns.map(function (c) { return '<th>' + esc(c.label) + '</th>'; }).join('') + '</tr>';
    var body = rows.map(function (row, idx) {
      return '<tr class="' + (onRow ? 'rowlink' : '') + '" data-idx="' + idx + '">' + columns.map(function (c) {
        var v = typeof c.value === 'function' ? c.value(row) : row[c.key];
        if (typeof v === 'string' && c.mono) return '<td class="mono">' + esc(v) + '</td>';
        return '<td>' + esc(fmt(v)) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    return '<table><thead>' + head + '</thead><tbody id="tbody-' + (table.counter = (table.counter || 0) + 1) + '">' + body + '</tbody></table>';
  }
  function bindRows(container, rows, onRow) {
    Array.prototype.forEach.call(container.querySelectorAll('tbody tr.rowlink'), function (tr) {
      tr.addEventListener('click', function () {
        var row = rows[Number(tr.getAttribute('data-idx'))];
        if (row) onRow(row);
      });
    });
  }
  function kvList(obj) {
    if (!obj || typeof obj !== 'object') return '<pre>' + esc(fmt(obj)) + '</pre>';
    var keys = Object.keys(obj);
    if (!keys.length) return '<div class="empty">（空）</div>';
    return '<dl class="kv">' + keys.map(function (k) {
      var v = obj[k];
      return '<dt>' + esc(k) + '</dt><dd>' + esc(typeof v === 'object' ? JSON.stringify(v) : fmt(v)) + '</dd>';
    }).join('') + '</dl>';
  }
  function renderKernel() {
    var k = state.kernel;
    var dot = $('kernel-dot');
    var label = $('kernel-label');
    var val = $('kpi-kernel');
    var meta = $('kpi-kernel-meta');
    dot.className = 'dot ' + (k.ok ? 'ok' : (k.status === 503 ? 'warn' : (k.status ? 'bad' : '')));
    if (k.ok) {
      label.textContent = '内核已连接';
      val.textContent = '在线';
      val.className = 'value ok-text';
      meta.textContent = '127.0.0.1 本地内核 / 代理可达';
      $('overview-kernel').innerHTML = '<div class="ok-text">内核健康检查通过（/bench/kernel/healthz 200）。</div>' + kvList({ status: 'ok', via: '/bench/kernel proxy', auth: 'FACET trusted headers' });
      return;
    }
    var why = k.status === 503
      ? (k.error || '内核未配置')
      : (k.status ? (k.error || ('HTTP ' + k.status)) : (k.error || '连接失败'));
    label.textContent = k.status === 503 ? '内核未配置' : '内核不可达';
    val.textContent = k.status === 503 ? '未配置' : '离线';
    val.className = 'value ' + (k.status === 503 ? 'warn-text' : 'bad-text');
    meta.textContent = '健康检查失败';
    var hint = k.status === 503
      ? '未配置本地知验台内核：在 FACET 环境设置 BENCH_KERNEL_CMD 或 BENCH_KERNEL_REPO（也可先按 .env.example 启动后设 BENCH_KERNEL_URL），重启 FACET 后这里会自动探测。'
      : '内核当前不可达（可能正在启动/崩溃重启，或 BENCH_KERNEL_URL 指向的服务未运行）。代理会返回 502，页面不伪造数据。';
    $('overview-kernel').innerHTML = '<div class="' + (k.status === 503 ? 'warn-text' : 'bad-text') + '">' + esc(why) + '</div><div class="empty">' + esc(hint) + '</div>';
  }
  function renderAssets() {
    var a = state.assets;
    var s = state.status;
    var stateVal = a && a.state ? a.state : '—';
    $('kpi-assets').textContent = stateVal;
    $('assets-pill').textContent = '资产 ' + stateVal;
    $('kpi-assets-meta').textContent = s && s.store ? ('home=' + (s.store.home == null ? '—' : s.store.home)) : '断网可读';
    if (a && Array.isArray(a.assets) && a.assets.length) {
      $('assets-body').innerHTML = table(a.assets, [
        { label: '类别', key: 'class' },
        { label: '版本', key: 'version' },
        { label: '摘要 digest', key: 'digest', mono: true }
      ]);
    } else {
      $('assets-body').innerHTML = '<div class="empty">' + esc(a && a.error ? ('资产台账不可读：' + a.error) : '暂无资产台账条目。') + '</div>';
    }
    if (s) {
      $('status-body').innerHTML = '<div class="chips"><span class="chip">plugin <b>' + esc(s.plugin) + '</b></span><span class="chip">state <b>' + esc(s.state) + '</b></span><span class="chip">surface <b>' + esc(s.surface) + '</b></span></div>' + kvList({ store: s.store, source: s.source, error: s.error });
    } else {
      $('status-body').innerHTML = '<div class="empty">状态不可读。</div>';
    }
  }
  function renderRubrics() {
    var rows = state.rubrics;
    if (!rows) { $('rubrics-body').innerHTML = '<div class="empty">' + (state.kernel.ok ? '加载中…' : '内核不可用，无法读取评测标准。') + '</div>'; return; }
    if (!Array.isArray(rows) || rows.length === 0) { $('rubrics-body').innerHTML = '<div class="empty">还没有评测标准' + (state.kernel.ok ? '，点右上角「新建评测标准」创建第一条。' : '。') + '</div>'; return; }
    $('rubrics-body').innerHTML = table(rows, [
      { label: '名称', key: 'name' },
      { label: '上下文', key: 'context' },
      { label: '条目数', value: function (r) { return r.criterion_count != null ? r.criterion_count : (r.criteria_count != null ? r.criteria_count : '—'); } },
      { label: '来源', key: 'source' },
      { label: '说明', key: 'description' }
    ], showRubricDetail);
    bindRows($('rubrics-body'), rows, showRubricDetail);
  }
  function showRubricDetail(row) {
    if (!row || !row.name) return;
    var panel = $('rubric-detail-panel');
    panel.classList.remove('hidden');
    $('rubric-detail-title').textContent = '评测标准 · ' + row.name;
    $('rubric-detail-body').innerHTML = '<div class="empty">加载中…</div>';
    api('/bench/kernel/api/rubrics/' + encodeURIComponent(row.name)).then(function (detail) {
      var criteria = Array.isArray(detail && detail.criteria) ? detail.criteria : [];
      var html = '<div class="chips"><span class="chip">context <b>' + esc(detail.context) + '</b></span><span class="chip">source <b>' + esc(detail.source) + '</b></span><span class="chip">criteria <b>' + esc(criteria.length) + '</b></span></div>';
      if (detail.description) html += '<p class="sub">' + esc(detail.description) + '</p>';
      if (criteria.length) {
        html += table(criteria, [
          { label: 'ID', value: function (c) { return c.id != null ? c.id : (c.criterion_id != null ? c.criterion_id : '—'); } },
          { label: '条目', value: function (c) { return c.criterion || c.name || c.title || c.description || '—'; } },
          { label: '权重', value: function (c) { return c.weight != null ? c.weight : '—'; } },
          { label: '严重度', value: function (c) { return c.severity || c.level || '—'; } }
        ]);
      } else {
        html += '<div class="empty">该评测标准暂无条目。</div>';
      }
      html += '<details><summary class="meta">原始 JSON</summary><pre>' + esc(JSON.stringify(detail, null, 2)) + '</pre></details>';
      $('rubric-detail-body').innerHTML = html;
    }).catch(function (err) {
      $('rubric-detail-body').innerHTML = '<div class="bad-text">读取详情失败：' + esc(errText(err)) + '</div>';
    });
  }
  function renderPrompts() {
    var rows = state.prompts;
    if (!rows) { $('prompts-body').innerHTML = '<div class="empty">' + (state.kernel.ok ? '加载中…' : '内核不可用，无法读取 Prompt。') + '</div>'; return; }
    if (!Array.isArray(rows) || rows.length === 0) { $('prompts-body').innerHTML = '<div class="empty">暂无 Prompt。</div>'; return; }
    $('prompts-body').innerHTML = table(rows, [
      { label: '名称', key: 'name' },
      { label: '来源', key: 'source' },
      { label: '说明', value: function (r) { return r.description || r.title || '—'; } }
    ], showPromptDetail);
    bindRows($('prompts-body'), rows, showPromptDetail);
  }
  function showPromptDetail(row) {
    if (!row || !row.name) return;
    var panel = $('prompt-detail-panel');
    panel.classList.remove('hidden');
    $('prompt-detail-title').textContent = 'Prompt · ' + row.name;
    $('prompt-detail-body').innerHTML = '<div class="empty">加载中…</div>';
    api('/bench/kernel/api/prompts/' + encodeURIComponent(row.name)).then(function (detail) {
      var html = '<div class="chips"><span class="chip">source <b>' + esc(detail.source) + '</b></span>';
      if (detail.description) html += '<span class="chip">description <b>' + esc(detail.description) + '</b></span>';
      html += '</div>';
      if (detail.content) html += '<pre>' + esc(detail.content) + '</pre>';
      html += '<details><summary class="meta">原始 JSON</summary><pre>' + esc(JSON.stringify(detail, null, 2)) + '</pre></details>';
      $('prompt-detail-body').innerHTML = html;
    }).catch(function (err) {
      $('prompt-detail-body').innerHTML = '<div class="bad-text">读取详情失败：' + esc(errText(err)) + '</div>';
    });
  }
  function renderEvals() {
    var rows = state.evals;
    if (!rows) { $('evaluations-body').innerHTML = '<div class="empty">' + (state.kernel.ok ? '加载中…' : '内核不可用，无法读取评测运行。') + '</div>'; return; }
    if (!Array.isArray(rows) || rows.length === 0) { $('evaluations-body').innerHTML = '<div class="empty">暂无 API 评测运行。</div>'; return; }
    var keys = Object.keys(rows[0]).slice(0, 7);
    var cols = keys.map(function (k) {
      return { label: k, value: function (r) { var v = r[k]; return (typeof v === 'object') ? JSON.stringify(v) : v; }, mono: k === 'id' || k === 'run_id' || k === 'status' };
    });
    $('evaluations-body').innerHTML = table(rows, cols);
  }
  function renderCompares() {
    var rows = state.compares;
    if (!rows) { $('compares-body').innerHTML = '<div class="empty">' + (state.kernel.ok ? '加载中…' : '内核不可用，无法读取对比运行。') + '</div>'; return; }
    if (!Array.isArray(rows) || rows.length === 0) { $('compares-body').innerHTML = '<div class="empty">暂无 Prompt 对比运行。</div>'; return; }
    var keys = Object.keys(rows[0]).slice(0, 7);
    var cols = keys.map(function (k) {
      return { label: k, value: function (r) { var v = r[k]; return (typeof v === 'object') ? JSON.stringify(v) : v; }, mono: k === 'id' || k === 'compare_id' };
    });
    $('compares-body').innerHTML = table(rows, cols);
  }
  function renderCounts() {
    $('kpi-rubrics').textContent = state.rubrics ? state.rubrics.length : '—';
    $('kpi-prompts').textContent = state.prompts ? state.prompts.length : '—';
    $('kpi-evals').textContent = state.evals ? state.evals.length : '—';
    $('kpi-compares').textContent = state.compares ? state.compares.length : '—';
  }
  function renderAll() {
    renderKernel();
    renderAssets();
    renderCounts();
    renderRubrics();
    renderPrompts();
    renderEvals();
    renderCompares();
    $('footer-meta').textContent = '刷新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  }
  function loadKernel() {
    return api('/bench/kernel/healthz').then(function () {
      state.kernel = { ok: true, status: 200, error: '' };
      return Promise.allSettled([
        api('/bench/kernel/api/rubrics').then(function (d) { state.rubrics = d; }),
        api('/bench/kernel/api/prompts').then(function (d) { state.prompts = d; }),
        api('/bench/kernel/api/evaluate?limit=20').then(function (d) { state.evals = d; }),
        api('/bench/kernel/api/compare').then(function (d) { state.compares = d; })
      ]);
    }).catch(function (err) {
      state.kernel = { ok: false, status: err.status || 0, error: errText(err) };
      state.rubrics = null; state.prompts = null; state.evals = null; state.compares = null;
    });
  }
  function loadOffline() {
    return Promise.allSettled([
      api('/bench/assets').then(function (d) { state.assets = d; }),
      api('/bench/status').then(function (d) { state.status = d; })
    ]);
  }
  function loadAll() {
    showBanner('', '');
    $('refresh').disabled = true;
    return Promise.all([loadOffline(), loadKernel()]).then(function () {
      renderAll();
      if (!state.kernel.ok) {
        var msg = state.kernel.status === 503
          ? '本地知验台内核未配置：实时评测能力不可用；离线资产台账照常显示。'
          : '本地知验台内核暂不可达：实时评测能力不可用；离线资产台账照常显示。';
        showBanner(state.kernel.status === 503 ? 'warn' : 'err', msg + '（' + state.kernel.error + '）');
      } else if (state.rubrics == null || state.prompts == null) {
        showBanner('warn', '内核健康检查通过，但部分数据接口读取失败；已保留可用区块并显示错误。');
      }
    }).finally(function () {
      $('refresh').disabled = false;
    });
  }
  // ── Tabs ─────────────────────────────────────────────────────────────────
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (btn) {
    btn.addEventListener('click', function () { switchTab(btn.getAttribute('data-tab')); });
  });
  $('refresh').addEventListener('click', function () { loadAll(); });
  // ── Rubric create form ──────────────────────────────────────────────────
  function toggleForm(show) {
    $('rubric-form').classList.toggle('hidden', !show);
    $('rubric-error').classList.add('hidden');
    if (show) {
      var first = $('rubric-form').querySelector('input[name="name"]');
      if (first) first.focus();
    }
  }
  $('rubric-new-toggle').addEventListener('click', function () { toggleForm($('rubric-form').classList.contains('hidden')); });
  $('rubric-cancel').addEventListener('click', function () { toggleForm(false); });
  $('rubric-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var form = ev.currentTarget;
    var errEl = $('rubric-error');
    errEl.classList.add('hidden');
    var payload = {
      name: form.elements.name.value.trim(),
      context: form.elements.context.value.trim(),
      description: form.elements.description.value.trim() || null
    };
    if (!payload.name || !payload.context) return;
    var submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    api('/bench/kernel/api/rubrics', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function () {
      form.reset();
      form.elements.context.value = 'general';
      toggleForm(false);
      return loadAll();
    }).catch(function (err) {
      errEl.textContent = '创建失败：' + errText(err);
      errEl.classList.remove('hidden');
    }).finally(function () {
      submit.disabled = false;
    });
  });
  $('rubric-detail-close').addEventListener('click', function () { $('rubric-detail-panel').classList.add('hidden'); });
  $('prompt-detail-close').addEventListener('click', function () { $('prompt-detail-panel').classList.add('hidden'); });
  loadAll();
})();
</script>
</body>
</html>`;

export function serveWorkbench(req, res) {
  if (!req.facetUser) {
    res.statusCode = 401;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end("FACET 登录后才能打开知验台工作台。");
    return;
  }
  res.statusCode = 200;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("content-security-policy", WORKBENCH_CSP);
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("cache-control", "no-store");
  res.end(WORKBENCH_HTML);
}