#!/usr/bin/env python3
"""Generate management dashboards for FACET's bundled *builtin* packs.

FACET's Pack Workbench only lists an installed pack when its manifest declares
`dashboards[]`. Builtin packs are installed/refreshed from `packs/<id>` at boot,
so a builtin without a dashboard silently disappears from the workbench as soon
as it is installed (same failure mode as library/fleet packs). This generator
fills `packs/<id>/dashboard/web/index.html` for every builtin pack that has no
dashboard yet and embeds the same HTML in `manifest.json` as `dashboards[]`.

Packs that already declare a dashboard (bench, facet-steward-team) are left
untouched. The generated page is deliberately self-contained and read-only:
KPI counts, table of contents, skills / agents / MCP declarations / plugin &
surface entries / guide steps / notes, all rendered from the manifest itself.

Usage:
    python3 scripts/generate_builtin_pack_dashboards.py
    python3 scripts/generate_builtin_pack_dashboards.py --dry-run
    python3 scripts/generate_builtin_pack_dashboards.py --only domain-mcp-text
"""

from __future__ import annotations

import argparse
import html
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PACKS_DIR = ROOT / "packs"
CUSTOM_DASHBOARD_MARKER = "<!-- facet:custom-dashboard -->"
DASHBOARD_ID = "pack-overview"
ACCENT = "#6db8ff"
ACCENT_SOFT = "#182b40"

PAGE = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
  :root {
    --bg: #0e1117;
    --panel: #161b24;
    --panel-2: #1c2330;
    --line: #2a3342;
    --text: #eef2f7;
    --dim: #9aa8ba;
    --accent: __ACCENT__;
    --accent-soft: __ACCENT_SOFT__;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); }
  body {
    padding: 22px 24px 18px;
    font: 14px/1.6 -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  }
  .wrap { max-width: 1080px; margin: 0 auto; }
  header { border-bottom: 1px solid var(--line); padding-bottom: 16px; margin-bottom: 18px; }
  .eyebrow { color: var(--accent); font-size: 11px; letter-spacing: 2px; text-transform: uppercase; margin-bottom: 4px; }
  h1 { margin: 0 0 6px; font-size: 26px; letter-spacing: 0.5px; font-weight: 800; }
  .sub { color: var(--dim); margin: 0 0 12px; font-size: 13.5px; line-height: 1.65; max-width: 980px; }
  .badges { display: flex; flex-wrap: wrap; gap: 7px; }
  .badge {
    background: var(--accent-soft); color: var(--accent);
    border: 1px solid var(--line); border-radius: 999px;
    padding: 1px 10px; font-size: 12px; white-space: nowrap;
  }
  .badge.soft { background: var(--panel); color: var(--dim); }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 9px; margin: 0 0 14px; }
  .kpi {
    background: var(--panel); border: 1px solid var(--line); border-radius: 9px;
    padding: 10px 12px; min-width: 0;
  }
  .kpi .k-label { color: var(--dim); font-size: 11.5px; line-height: 1.4; }
  .kpi .k-value { color: var(--text); font-size: 22px; font-weight: 800; line-height: 1.25; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .kpi .k-hint { color: var(--dim); font-size: 11px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .toc { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 18px; }
  .toc a {
    color: var(--dim); text-decoration: none; font-size: 12px; line-height: 1.6;
    background: var(--panel); border: 1px solid var(--line); border-radius: 999px; padding: 2px 10px;
  }
  .toc a:hover, .toc a:focus-visible { color: var(--accent); border-color: var(--accent); outline: none; }
  html { scroll-behavior: smooth; }
  h2 { scroll-margin-top: 12px; }
  h2 {
    display: flex; align-items: center; gap: 10px;
    font-size: 14px; margin: 0 0 11px; color: var(--dim); font-weight: 700; letter-spacing: 1px;
  }
  h2::after { content: ""; flex: 1; height: 1px; background: var(--line); }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-bottom: 18px; }
  .grid.wide { grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); }
  .card {
    background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
    padding: 14px 15px 13px; position: relative; min-width: 0;
  }
  .card::before {
    content: ""; position: absolute; left: 0; top: 12px; bottom: 12px; width: 3px;
    border-radius: 0 3px 3px 0; background: var(--accent);
  }
  .card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
  .role { font-size: 15px; font-weight: 800; word-break: break-word; }
  .type { font-size: 11px; color: var(--accent); white-space: nowrap; }
  .ref { color: var(--dim); font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11px; margin-bottom: 8px; word-break: break-all; }
  .card p { margin: 0 0 8px; color: var(--dim); font-size: 12.5px; line-height: 1.55; white-space: pre-line; }
  .chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
  .chip {
    font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 10.5px; color: var(--accent);
    background: var(--accent-soft); border-radius: 4px; padding: 0 6px;
  }
  .chip.plain { color: var(--dim); background: var(--panel-2); font-family: inherit; font-size: 11.5px; }
  .meta-list { margin: 0 0 18px; padding: 0; list-style: none; display: grid; gap: 6px; }
  .meta-list li {
    background: var(--panel); border: 1px solid var(--line); border-radius: 8px;
    padding: 8px 12px; color: var(--dim); font-size: 12.5px; line-height: 1.55;
  }
  .meta-list strong { color: var(--text); font-weight: 700; }
  .notes {
    background: color-mix(in srgb, var(--accent) 5%, var(--panel));
    border: 1px solid var(--line); border-radius: 9px; padding: 12px 15px; margin-bottom: 16px;
  }
  .notes ul { margin: 0; padding-left: 18px; color: var(--dim); font-size: 13px; }
  .notes li { margin: 2px 0; }
  .notes strong { color: var(--text); }
  .live-panel {
    background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
    padding: 12px 14px; margin: 0 0 14px;
  }
  .live-panel[hidden] { display: none; }
  .live-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
  .live-title { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--dim); }
  .live-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dim); }
  .live-panel[data-live="live"] .live-dot { background: #4ade80; animation: live-pulse 1.8s ease-in-out infinite; }
  .live-panel[data-live="offline"] .live-dot { background: #f87171; }
  @keyframes live-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }
  .live-actions { display: flex; gap: 6px; }
  .live-btn {
    background: var(--panel-2); color: var(--text); border: 1px solid var(--line);
    border-radius: 6px; padding: 3px 9px; font-size: 11.5px; cursor: pointer; font-family: inherit;
  }
  .live-btn:hover { border-color: var(--accent); color: var(--accent); }
  .live-btn.primary { background: var(--accent-soft); color: var(--accent); }
  .live-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
  .live-cell { background: var(--panel-2); border: 1px solid var(--line); border-radius: 7px; padding: 8px 10px; min-width: 0; }
  .live-label { color: var(--dim); font-size: 10.5px; letter-spacing: .4px; }
  .live-value { font-size: 14px; font-weight: 700; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .live-hint { color: var(--dim); font-size: 10.5px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  footer {
    border-top: 1px solid var(--line); padding-top: 11px; color: var(--dim); font-size: 11.5px;
    display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px;
  }
  footer .live { color: var(--accent); }
  @media (max-width: 720px) {
    body { padding: 16px 14px; }
    h1 { font-size: 22px; }
    .grid, .grid.wide { grid-template-columns: 1fr; }
    .live-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="eyebrow">__EYEBROW__</div>
    <h1>__TITLE__</h1>
    <p class="sub">__DESCRIPTION__</p>
    <div class="badges">__BADGES__</div>
  </header>
  __LIVE_PANEL_HTML__
  __KPI_HTML__
  __TOC_HTML__
  __SECTIONS_HTML__
  __NOTES_HTML__
  <footer>
    <span>__TITLE__ · __FOLDER__</span>
    <span class="live" id="facet-live-status">本页为静态管理看板：展示 Pack 声明内容与能力总览。</span>
  </footer>
</div>
</body>
</html>
"""

LIVE_PANEL_HTML = """<section class="live-panel" id="facet-live-panel" hidden data-live="idle" aria-label="实时运行态">
    <div class="live-head">
      <div class="live-title"><span class="live-dot"></span><span id="live-state">运行态连接中…</span></div>
      <div class="live-actions">
        <button type="button" class="live-btn" data-live-action="refresh-runtime">刷新运行态</button>
        <button type="button" class="live-btn primary" data-live-action="open-runtime">打开运行时页</button>
      </div>
    </div>
    <div class="live-grid">
      <div class="live-cell"><div class="live-label">FACET 构建</div><div class="live-value" id="live-build">—</div><div class="live-hint" id="live-built-at">—</div></div>
      <div class="live-cell"><div class="live-label">发布版本</div><div class="live-value" id="live-release">—</div><div class="live-hint" id="live-update">—</div></div>
      <div class="live-cell"><div class="live-label">本地运行时</div><div class="live-value" id="live-runtime">—</div><div class="live-hint" id="live-disk">—</div></div>
      <div class="live-cell"><div class="live-label">本 Pack</div><div class="live-value" id="live-pack">—</div><div class="live-hint" id="live-pack-hint">—</div></div>
    </div>
  </section>"""

# Injected into generated boards so a sandboxed iframe can show the host's
# live runtime snapshot (sent by Pack Workbench via postMessage). Standalone
# opens keep the static footer; the script never fetches or trusts any origin.
# Buttons post a narrow action whitelist back to the host workbench.
LIVE_BRIDGE_SCRIPT = """<script>
(function () {
  var panel = document.getElementById("facet-live-panel");
  var el = document.getElementById("facet-live-status");
  if (!el) return;
  var last = null;
  function pad(n) { return n < 10 ? "0" + n : "" + n; }
  function fmtTime(iso) {
    var d = iso ? new Date(iso) : new Date();
    if (isNaN(d.getTime())) d = new Date();
    return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  }
  function fmtDateTime(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return "—";
    return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }
  function shortSha(v) { return v ? String(v).slice(0, 12) : "—"; }
  function setText(id, v) { var n = document.getElementById(id); if (n) n.textContent = v; }
  function render(m) {
    var facet = m.facet || {};
    var rt = m.runtime || null;
    var stats = m.stats || {};
    var parts = [];
    if (facet.ok === false) parts.push("FACET 离线");
    else if (facet.buildSha) parts.push("FACET 在线 · 构建 " + shortSha(facet.buildSha));
    else parts.push("FACET 在线");
    if (m.installed) parts.push("本 Pack 已安装" + (m.packVersion != null ? " · v" + m.packVersion : ""));
    else parts.push("本 Pack 未安装");
    if (rt && rt.pendingShort) parts.push("待更新 " + rt.pendingShort);
    parts.push("运行态快照 " + fmtTime(m.sampledAt));
    el.textContent = parts.join(" · ");
    el.setAttribute("data-live", "live");
    if (!panel) return;
    panel.hidden = false;
    panel.setAttribute("data-live", facet.ok === false ? "offline" : "live");
    setText("live-state", (facet.ok === false ? "FACET 离线" : "运行态已连接") + " · 快照 " + fmtTime(m.sampledAt));
    setText("live-build", facet.buildSha ? shortSha(facet.buildSha) : "—");
    setText("live-built-at", facet.builtAt ? "构建于 " + fmtDateTime(facet.builtAt) : "构建时间不可用");
    if (rt) {
      setText("live-release", rt.activeShort || shortSha(facet.buildSha));
      if (rt.pendingShort) {
        setText("live-update", "待更新 " + rt.pendingShort + (rt.behind != null ? " · origin 落后 " + rt.behind : ""));
      } else if (rt.upToDate) {
        setText("live-update", "已是最新");
      } else if (rt.behind != null) {
        setText("live-update", "origin 落后 " + rt.behind + " 个提交");
      } else {
        setText("live-update", "本地发布版运行中");
      }
      setText("live-runtime", rt.diskOk === false ? "磁盘余量预警" : "本地运行时正常");
      var hints = [];
      if (rt.freeGb != null) hints.push("磁盘余量 " + rt.freeGb + " GB");
      if (rt.leaseCount != null) hints.push("租约 " + rt.leaseCount);
      if (rt.staleLeases) hints.push("stale " + rt.staleLeases);
      setText("live-disk", hints.join(" · ") || "本地运行时已连接");
    } else {
      setText("live-release", facet.buildSha ? shortSha(facet.buildSha) : "—");
      setText("live-update", "本地运行时读面不可用");
      setText("live-runtime", facet.ok === false ? "离线" : "在线");
      setText("live-disk", "仅健康检查可用");
    }
    setText("live-pack", m.installed ? "已安装" + (m.packVersion != null ? " v" + m.packVersion : "") : "未安装");
    var statBits = [];
    if (stats.skills != null) statBits.push("技能 " + stats.skills);
    if (stats.agents != null) statBits.push("岗位 " + stats.agents);
    if (stats.toolkits != null) statBits.push("工具包 " + stats.toolkits);
    if (stats.views != null) statBits.push("看板 " + stats.views);
    setText("live-pack-hint", statBits.join(" · ") || "Pack 已安装");
  }
  window.addEventListener("message", function (ev) {
    if (ev.source !== window.parent) return;
    var m = ev.data;
    if (!m || m.type !== "facet:pack-runtime-v1") return;
    last = m;
    render(m);
  });
  if (panel) {
    var btns = panel.querySelectorAll("[data-live-action]");
    for (var i = 0; i < btns.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          if (!last) return;
          var action = btn.getAttribute("data-live-action");
          if (action === "refresh-runtime") setText("live-state", "正在刷新运行态…");
          window.parent.postMessage({ type: "facet:workbench-action", action: action, packId: last.packId || null }, "*");
        });
      })(btns[i]);
    }
  }
})();
</script>"""


def esc(value: object) -> str:
    return html.escape(str(value if value is not None else ""), quote=True)


def clip(value: object, limit: int) -> str:
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def chip(text: object, plain: bool = False) -> str:
    cls = "chip plain" if plain else "chip"
    return f'<span class="{cls}">{esc(text)}</span>'


def chips(values: object, plain: bool = False) -> str:
    if not isinstance(values, list) or not values:
        return ""
    return '<div class="chips">' + "".join(chip(v, plain=plain) for v in values if str(v)) + "</div>"


def frontmatter_tools(content: object) -> list[str]:
    if not isinstance(content, str):
        return []
    m = re.search(r"^allowed-tools:\s*(.+)$", content, re.M)
    if not m:
        return []
    raw = m.group(1).strip()
    raw = raw.strip("[]")
    return [p.strip().strip("'\"") for p in raw.split(",") if p.strip()][:12]


def set_html(entries: list[str], tag: str) -> str:
    return "\n    ".join(entries) if entries else f"<{tag}></{tag}>"


def render_skill(skill: dict) -> str:
    name = skill.get("name") or skill.get("id") or "skill"
    desc = clip(skill.get("description") or skill.get("summary") or "", 260) or "（无描述）"
    tools = frontmatter_tools(skill.get("content"))
    chips_html = ""
    if tools:
        chips_html = '<div class="chips">' + "".join(chip(t, plain=True) for t in tools) + "</div>"
    kind = skill.get("kind") or "技能"
    return (
        f'<div class="card"><div class="card-head"><span class="role">{esc(name)}</span>'
        f'<span class="type">{esc(kind)}</span></div>'
        f'<p>{esc(desc)}</p>{chips_html}</div>'
    )


def render_agent(agent: dict) -> str:
    name = agent.get("name") or agent.get("id") or "agent"
    aid = agent.get("id") or ""
    desc = clip(agent.get("description") or agent.get("persona") or "", 260) or "（无描述）"
    return (
        f'<div class="card"><div class="card-head"><span class="role">{esc(name)}</span>'
        f'<span class="type">岗位</span></div>'
        f'<div class="ref">{esc(aid)}</div><p>{esc(desc)}</p></div>'
    )


def render_server(server: dict) -> str:
    name = server.get("registryName") or server.get("name") or "mcp"
    desc = clip(server.get("description") or "", 200)
    tools = server.get("allowTools") if isinstance(server.get("allowTools"), list) else []
    form = server.get("form")
    meta = f'<div class="ref">{esc(name)}{" · " + esc(form) if form else ""}</div>'
    body = f"<p>{esc(desc)}</p>" if desc else ""
    chips_html = chips(tools) if tools else chip("未声明 allowTools", plain=True)
    return (
        f'<div class="card"><div class="card-head"><span class="role">{esc(name)}</span>'
        f'<span class="type">{len(tools)} 个工具</span></div>{meta}{body}{chips_html}</div>'
    )


def render_entry_row(parts: list[str]) -> str:
    return "<li>" + " · ".join(parts) + "</li>"


def build_page(manifest: dict, folder: str) -> tuple[str, int]:
    name = manifest.get("name") or manifest.get("id") or folder
    description = clip(manifest.get("description") or "", 600)
    skills = manifest.get("skills") if isinstance(manifest.get("skills"), list) else []
    agents = manifest.get("agents") if isinstance(manifest.get("agents"), list) else []
    servers = manifest.get("mcpServers") if isinstance(manifest.get("mcpServers"), list) else []
    surfaces = manifest.get("surfaces") if isinstance(manifest.get("surfaces"), list) else []
    capabilities = manifest.get("capabilities") if isinstance(manifest.get("capabilities"), list) else []
    ability_refs = manifest.get("abilityRefs") if isinstance(manifest.get("abilityRefs"), list) else []
    plugin = manifest.get("facetPlugin") if isinstance(manifest.get("facetPlugin"), dict) else None
    guide = manifest.get("guide") if isinstance(manifest.get("guide"), dict) else None
    guide_steps = guide.get("steps") if guide and isinstance(guide.get("steps"), list) else []

    tool_count = sum(len(s.get("allowTools") or []) for s in servers if isinstance(s, dict))
    badges = [f'<span class="badge">{esc(manifest.get("id") or folder)}</span>', '<span class="badge">内置 Pack</span>']
    for key in ("version", "category", "visibility"):
        if manifest.get(key):
            badges.append(f'<span class="badge soft">{esc(key)} {esc(manifest[key])}</span>')
    for tag in (manifest.get("tags") if isinstance(manifest.get("tags"), list) else [])[:8]:
        badges.append(f'<span class="badge soft">{esc(tag)}</span>')

    kpis = [
        ("技能", len(skills), "skills"),
        ("岗位", len(agents), "agents"),
        ("MCP 服务", len(servers), "mcpServers"),
        ("声明工具", tool_count, "allowTools"),
    ]
    if capabilities:
        kpis.append(("能力项", len(capabilities), "capabilities"))
    if ability_refs:
        kpis.append(("全局 Ability", len(ability_refs), "abilityRefs"))
    if surfaces:
        kpis.append(("入口", len(surfaces), "surfaces"))
    if plugin:
        kpis.append(("插件", 1, "facetPlugin"))
    kpi_html = '<div class="kpis">' + "".join(
        f'<div class="kpi"><div class="k-label">{esc(label)}</div>'
        f'<div class="k-value">{value}</div><div class="k-hint">{esc(field)}</div></div>'
        for label, value, field in kpis
    ) + "</div>"

    toc = []
    sections = []
    anchors: dict[str, str] = {}
    if ability_refs:
        anchors["abilities"] = "全局 Ability"
        toc.append(("abilities", "全局 Ability"))
    if skills:
        anchors["skills"] = "技能"
        toc.append(("skills", "技能"))
    if agents:
        anchors["agents"] = "岗位"
        toc.append(("agents", "岗位"))
    if servers:
        anchors["mcp"] = "MCP 服务"
        toc.append(("mcp", "MCP 服务"))
    if surfaces or capabilities or plugin:
        anchors["entries"] = "能力与入口"
        toc.append(("entries", "能力与入口"))
    if guide_steps:
        anchors["guide"] = "使用指引"
        toc.append(("guide", "使用指引"))
    if manifest.get("notes"):
        anchors["notes"] = "说明"
        toc.append(("notes", "说明"))
    toc_html = (
        '<nav class="toc">' + "".join(f'<a href="#{key}">{esc(label)}</a>' for key, label in toc) + "</nav>"
        if toc else ""
    )

    def section(key: str, title: str, inner: str) -> str:
        return f'<section id="{key}"><h2>{esc(title)}</h2>{inner}</section>'

    if ability_refs:
        cards = []
        for ref in ability_refs:
            if isinstance(ref, str):
                rid, rng, channel = ref, "*", ""
            elif isinstance(ref, dict):
                rid = ref.get("id") or ""
                rng = ref.get("range") or "*"
                channel = ref.get("channel") or ""
            else:
                continue
            meta = f"range {esc(rng)}" + (f" · channel {esc(channel)}" if channel else "")
            cards.append(
                f'<div class="card"><div class="card-head"><span class="role">{esc(rid)}</span>'
                f'<span class="type">ability/1</span></div><div class="ref">{meta}</div></div>'
            )
        sections.append(section("abilities", "全局 Ability", f'<div class="grid">{"".join(cards)}</div>'))
    if skills:
        cards = "".join(render_skill(s) for s in skills if isinstance(s, dict))
        sections.append(section("skills", "技能", f'<div class="grid">{"".join([cards])}</div>'))
    if agents:
        cards = "".join(render_agent(a) for a in agents if isinstance(a, dict))
        sections.append(section("agents", "岗位", f'<div class="grid">{cards}</div>'))
    if servers:
        cards = "".join(render_server(s) for s in servers if isinstance(s, dict))
        sections.append(section("mcp", "MCP 服务", f'<div class="grid wide">{cards}</div>'))
    entries: list[str] = []
    if surfaces:
        rows = []
        for surface in surfaces:
            if not isinstance(surface, dict):
                continue
            rows.append(render_entry_row([
                "<strong>入口面</strong>",
                f'slug {esc(surface.get("slug") or "")}',
                f'container {esc(surface.get("container") or "")}',
                f'route <code>{esc(surface.get("route") or "")}</code>',
            ]))
        entries.append(f'<ul class="meta-list">{"".join(rows)}</ul>')
    if plugin:
        provides = plugin.get("provides") if isinstance(plugin.get("provides"), dict) else {}
        parts = ["<strong>插件</strong>", esc(plugin.get("id") or "")]
        if isinstance(plugin.get("contributes"), list):
            parts.append("contributes " + "、".join(esc(x) for x in plugin["contributes"]))
        if isinstance(provides.get("routes"), list):
            parts.append("routes " + "、".join(esc(x) for x in provides["routes"]))
        if isinstance(provides.get("surfaces"), list):
            parts.append("surfaces " + "、".join(esc(x) for x in provides["surfaces"]))
        entries.append(f'<ul class="meta-list">{render_entry_row(parts)}</ul>')
    if capabilities:
        rows = []
        for cap in capabilities:
            if not isinstance(cap, dict):
                continue
            parts = [
                f'<strong>{esc(cap.get("id") or "")}</strong>',
                esc(cap.get("kind") or ""),
                esc(clip(cap.get("summary") or "", 160)),
            ]
            if isinstance(cap.get("provides"), list) and cap["provides"]:
                parts.append("provides " + "、".join(esc(x) for x in cap["provides"][:8]))
            rows.append(render_entry_row(parts))
        entries.append(f'<ul class="meta-list">{"".join(rows)}</ul>')
    if entries:
        sections.append(section("entries", "能力与入口", "".join(entries)))
    if guide_steps:
        rows = []
        for i, step in enumerate(guide_steps, 1):
            if not isinstance(step, dict):
                continue
            rows.append(
                f'<li><strong>{i}. {esc(step.get("title") or "")}</strong> — '
                f'{esc(clip(step.get("body") or "", 240))}</li>'
            )
        sections.append(section("guide", "使用指引", f'<ul class="notes"><li>{"</li><li>".join(rows)}</li></ul>'))
    notes_html = ""
    if manifest.get("notes"):
        notes = manifest["notes"]
        if isinstance(notes, list):
            notes_text = "".join(f"<li>{esc(n)}</li>" for n in notes)
        else:
            notes_text = f"<li>{esc(clip(notes, 1200))}</li>"
        notes_html = section("notes", "说明", f'<div class="notes"><ul>{notes_text}</ul></div>')

    sections_html = "\n  ".join(sections)
    page = (
        PAGE.replace("__TITLE__", esc(name))
        .replace("__ACCENT__", ACCENT)
        .replace("__ACCENT_SOFT__", ACCENT_SOFT)
        .replace("__EYEBROW__", "FACET BUILT-IN PACK · 管理看板")
        .replace("__DESCRIPTION__", esc(description) or "（无描述）")
        .replace("__BADGES__", "".join(badges))
        .replace("__LIVE_PANEL_HTML__", LIVE_PANEL_HTML)
        .replace("__KPI_HTML__", kpi_html)
        .replace("__TOC_HTML__", toc_html)
        .replace("__SECTIONS_HTML__", sections_html)
        .replace("__NOTES_HTML__", notes_html)
        .replace("__FOLDER__", esc(f"packs/{folder}"))
        .replace("</body>", LIVE_BRIDGE_SCRIPT + "\n</body>")
    )
    size_hint = 900 + min(320, (len(skills) + len(agents) + len(servers)) * 24)
    return page, size_hint


def _cell(value: object, limit: int = 220) -> str:
    if isinstance(value, str):
        return clip(value, limit)
    if isinstance(value, (int, float)) or isinstance(value, bool):
        return str(value)
    if value is None:
        return ""
    return clip(json.dumps(value, ensure_ascii=False), limit)


def _rows(items: object, limit: int = 80) -> list[dict]:
    """Normalise manifest list entries into table rows (strings/dicts are both legal)."""
    out: list[dict] = []
    if not isinstance(items, list):
        return out
    for idx, item in enumerate(items[:limit]):
        if isinstance(item, str):
            out.append({"name": clip(item, 120), "detail": ""})
            continue
        if not isinstance(item, dict):
            continue
        name = item.get("name") or item.get("id") or item.get("title") or item.get("registryName") or ""
        if not name and isinstance(item.get("ref"), str):
            name = item["ref"]
        detail = (
            item.get("description")
            or item.get("summary")
            or item.get("persona")
            or item.get("role")
            or item.get("range")
            or ""
        )
        extra = item.get("id") or item.get("form") or item.get("kind") or ""
        tools = item.get("allowTools")
        if isinstance(tools, list) and tools:
            extra = f"{extra} · {len(tools)} tools" if extra else f"{len(tools)} tools"
        out.append({"name": _cell(name, 120) or f"#{idx + 1}", "kind": _cell(extra, 80), "detail": _cell(detail, 220)})
    return out


def build_spec(manifest: dict, folder: str) -> dict:
    """Build the workbench-spec/1 看板 from the manifest itself (declarative, read-only).

    Every widget is `static: true` because the numbers/rows are computed from the
    pack manifest at generation time — there is no live upstream op to bind to yet,
    and a static widget is labelled 「静态」 by <Workbench> instead of pretending to
    be a live number.
    """
    name = manifest.get("name") or manifest.get("id") or folder
    description = clip(manifest.get("description") or "", 600)
    skills = manifest.get("skills") if isinstance(manifest.get("skills"), list) else []
    agents = manifest.get("agents") if isinstance(manifest.get("agents"), list) else []
    servers = manifest.get("mcpServers") if isinstance(manifest.get("mcpServers"), list) else []
    surfaces = manifest.get("surfaces") if isinstance(manifest.get("surfaces"), list) else []
    capabilities = manifest.get("capabilities") if isinstance(manifest.get("capabilities"), list) else []
    ability_refs = manifest.get("abilityRefs") if isinstance(manifest.get("abilityRefs"), list) else []
    plugin = manifest.get("facetPlugin") if isinstance(manifest.get("facetPlugin"), dict) else None
    guide = manifest.get("guide") if isinstance(manifest.get("guide"), dict) else None
    guide_steps = guide.get("steps") if guide and isinstance(guide.get("steps"), list) else []
    tools_count = sum(len(s.get("allowTools") or []) for s in servers if isinstance(s, dict))

    metrics = [
        ("kpi-skills", "技能", len(skills), "skills"),
        ("kpi-agents", "岗位", len(agents), "agents"),
        ("kpi-mcp", "MCP 服务", len(servers), "mcpServers"),
        ("kpi-tools", "声明工具", tools_count, "allowTools"),
    ]
    if capabilities:
        metrics.append(("kpi-capabilities", "能力项", len(capabilities), "capabilities"))
    if ability_refs:
        metrics.append(("kpi-abilities", "全局 Ability", len(ability_refs), "abilityRefs"))
    if surfaces:
        metrics.append(("kpi-surfaces", "入口", len(surfaces), "surfaces"))
    if plugin:
        metrics.append(("kpi-plugin", "插件", 1, "facetPlugin"))

    overview_widgets = [
        {
            "id": wid,
            "type": "metric",
            "title": title,
            "static": True,
            "value": value,
            "hint": hint,
            "span": {"col": 1},
        }
        for wid, title, value, hint in metrics
    ]
    groups: list[dict] = [{"id": "overview", "title": "概览", "widgets": overview_widgets}]

    roster = ("name", "kind", "detail")
    columns = [
        {"key": "name", "header": "名称"},
        {"key": "kind", "header": "类型"},
        {"key": "detail", "header": "说明"},
    ]

    def table(wid: str, title: str, rows: list[dict]) -> dict:
        return {
            "id": wid,
            "type": "table",
            "title": title,
            "static": True,
            "rowKey": "name",
            "span": {"col": 3},
            "columns": columns,
            "rows": rows,
        }

    def group(gid: str, title: str, widgets: list[dict]) -> None:
        if widgets:
            groups.append({"id": gid, "title": title, "widgets": widgets})

    group("roster", "在册清单", [
        w for w in (
            table("table-abilities", "全局 Ability", _rows(ability_refs)) if ability_refs else None,
            table("table-skills", "技能", _rows(skills)) if skills else None,
            table("table-agents", "岗位", _rows(agents)) if agents else None,
            table("table-mcp", "MCP 服务", _rows(servers)) if servers else None,
            table("table-entries", "能力与入口", _rows(surfaces + capabilities + ([plugin] if plugin else []))) if (surfaces or capabilities or plugin) else None,
        )
        if w is not None
    ])

    if guide_steps:
        lines = []
        for idx, step in enumerate(guide_steps[:40], start=1):
            if isinstance(step, dict):
                title = step.get("title") or step.get("name") or step.get("id") or ""
                body = step.get("description") or step.get("detail") or step.get("prompt") or ""
                lines.append(f"{idx}. {title} — {clip(body, 300)}" if body else f"{idx}. {title}")
            else:
                lines.append(f"{idx}. {clip(step, 300)}")
        groups.append({
            "id": "guide",
            "title": "使用指引",
            "widgets": [{
                "id": "guide-steps",
                "type": "text",
                "title": "步骤",
                "static": True,
                "span": {"col": 3},
                "text": "\n".join(lines),
            }],
        })

    if manifest.get("notes"):
        groups.append({
            "id": "notes",
            "title": "说明",
            "widgets": [{
                "id": "notes",
                "type": "text",
                "title": "说明",
                "static": True,
                "span": {"col": 3},
                "text": clip(manifest.get("notes"), 1200),
            }],
        })

    return {
        "schema": "workbench-spec/1",
        "id": DASHBOARD_ID,
        "surface": "dashboard",
        "domain": "pack",
        "title": f"{name} · 管理看板",
        "subtitle": description,
        "sources": {},
        "groups": groups,
    }


def build_preview(manifest: dict, folder: str, spec: dict) -> tuple[str, int]:
    """Minimal static preview.html: the same manifest facts, no script, no data request.

    The executable face of the board is the spec (`dashboard/spec.json`, rendered by
    <Workbench>); this file exists only so a pack's board is still openable standalone.
    """
    name = manifest.get("name") or manifest.get("id") or folder
    parts: list[str] = []
    for g in spec.get("groups", []):
        title = g.get("title") or g.get("id") or ""
        parts.append(f"<h2>{esc(title)}</h2>")
        for w in g.get("widgets", []):
            wtype = w.get("type")
            if wtype == "metric":
                parts.append(
                    f'<div class="kpi"><div class="k-label">{esc(w.get("title") or w.get("id"))}</div>'
                    f'<div class="k-value">{esc(w.get("value"))}</div><div class="k-hint">{esc(w.get("hint") or "")}</div></div>'
                )
            elif wtype == "table":
                cols = w.get("columns") or []
                head = "".join(f"<th>{esc(c.get('header') or c.get('key'))}</th>" for c in cols)
                body = "".join(
                    "<tr>" + "".join(f"<td>{esc(row.get(c.get('key'), ''))}</td>" for c in cols) + "</tr>"
                    for row in (w.get("rows") or [])
                )
                parts.append(
                    f'<h3>{esc(w.get("title") or w.get("id"))}</h3>'
                    f'<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>'
                )
            elif wtype == "text":
                body = str(w.get("text") or "").replace("\n", "<br>")
                parts.append(f'<h3>{esc(w.get("title") or w.get("id"))}</h3><p class="prose">{body}</p>')
    page = (
        "<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"utf-8\">\n"
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
        f"<title>{esc(spec.get('title'))}</title>\n"
        "<!-- facet:static-preview — 无脚本、无数据请求；可执行面是 dashboard/spec.json，由宿主 <Workbench> 渲染 -->\n"
        "<style>body{margin:0;padding:24px;font:14px/1.6 -apple-system,'PingFang SC','Microsoft YaHei',sans-serif;"
        "background:#0e1117;color:#eef2f7}main{max-width:1080px;margin:0 auto}h1{font-size:22px;margin:0 0 6px}"
        "h2{margin:22px 0 10px;font-size:14px;color:#9aa8ba;letter-spacing:.02em}.sub{color:#9aa8ba;margin:0 0 14px}"
        ".kpi{display:inline-block;min-width:140px;margin:0 10px 10px 0;padding:10px 12px;border:1px solid #2a3342;"
        "border-radius:8px;background:#161b24}.k-label{color:#9aa8ba;font-size:12px}.k-value{font-size:22px;font-weight:600}"
        ".k-hint{color:#9aa8ba;font-size:11px}table{width:100%;border-collapse:collapse;margin:6px 0 14px}"
        "th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #2a3342;vertical-align:top}"
        "th{color:#9aa8ba;font-weight:500;font-size:12px}.prose{color:#c7d0dc;white-space:normal}</style>\n"
        "</head>\n<body>\n<main>\n"
        f"<h1>{esc(spec.get('title'))}</h1>\n<p class=\"sub\">{esc(spec.get('subtitle') or '')}</p>\n"
    )
    page += "\n".join(parts) + f"\n<p class=\"sub\">来源：packs/{esc(folder)}/manifest.json</p>\n</main>\n</body>\n</html>\n"
    size_hint = 900 + min(320, (len(manifest.get("skills") or []) + len(manifest.get("agents") or []) + len(manifest.get("mcpServers") or [])) * 24)
    return page, size_hint


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--only", action="append", default=[])
    ap.add_argument("--force", action="store_true", help="regenerate already generated pack-overview boards")
    args = ap.parse_args()
    only = set(args.only)
    changed = 0
    for manifest_path in sorted(PACKS_DIR.glob("*/manifest.json")):
        folder = manifest_path.parent.name
        if only and folder not in only:
            continue
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        dashboards = manifest.get("dashboards")
        if isinstance(dashboards, list) and dashboards:
            dash_ids = [d.get("id") for d in dashboards if isinstance(d, dict)]
            if not (args.force and dash_ids == [DASHBOARD_ID]):
                continue
            existing_files = dashboards[0].get("files") if isinstance(dashboards[0], dict) else None
            existing_html = existing_files.get("web/index.html", "") if isinstance(existing_files, dict) else ""
            disk_html_path = manifest_path.parent / "dashboard" / "web" / "index.html"
            disk_html = disk_html_path.read_text(encoding="utf-8") if disk_html_path.exists() else ""
            if CUSTOM_DASHBOARD_MARKER in existing_html or CUSTOM_DASHBOARD_MARKER in disk_html:
                continue
        spec = build_spec(manifest, folder)
        preview_text, height = build_preview(manifest, folder, spec)
        spec_text = json.dumps(spec, ensure_ascii=False, indent=2) + "\n"
        rel = "web/index.html"
        spec_rel = "web/spec.json"
        disk_dir = manifest_path.parent / "dashboard"
        if args.dry_run:
            print(f"would generate {folder}: spec {len(spec_text)} bytes, preview {len(preview_text)} bytes, height={height}")
            changed += 1
            continue
        (disk_dir / rel).parent.mkdir(parents=True, exist_ok=True)
        (disk_dir / rel).write_text(preview_text, encoding="utf-8")
        (disk_dir / spec_rel).write_text(spec_text, encoding="utf-8")
        manifest["dashboards"] = [
            {
                "id": DASHBOARD_ID,
                "entry": rel,
                "assetsDir": "web/",
                "title": f"{manifest.get('name') or folder} · 管理看板",
                "height": height,
                "files": {rel: preview_text, spec_rel: spec_text},
            }
        ]
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        changed += 1
        print(f"generated {folder}: spec {len(spec_text)} bytes, preview {len(preview_text)} bytes")
    print(f"done: {changed} builtin pack(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())