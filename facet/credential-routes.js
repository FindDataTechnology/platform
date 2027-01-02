// 凭据能力的网页读面：`/credentials`（人看的清单） + `/api/credentials`（机器读的元数据）
// 与 `/api/credentials/:id/reveal`（本机 owner 审批后一次性读明文）。
//
// 三件事刻意不做：
//  1) 不明文落页面：reveal 只在点击时按需取，响应带 no-store，页面本身不含任何秘密；
//  2) 不给 agent 开后门：网页读明文只认本机人类 owner；agent 走 CLI（同一颗裁决点）；
//  3) 不做"看不懂的技术字段堆砌"：一屏讲清「有哪些凭据、覆盖哪台机、什么时候换的」。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultVaultDir, isLocalOwner, normalizePrincipal, openVault, resolvePrincipal, sessionHint, vaultStatus } from "../lib/credential-vault.js";

function makeAuditLogger(env) {
  if (env.FACET_CRED_AUDIT_LOG === "off") return () => {};
  const file = env.FACET_CRED_AUDIT_LOG || path.join(defaultVaultDir(env), "audit.log");
  return (event) => {
    try {
      fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, { mode: 0o600 });
    } catch {
      /* 审计失败不阻断读面 */
    }
  };
}

function statusOf(env) {
  return vaultStatus({ dir: defaultVaultDir(env), env });
}

function principalOf(req, resolveUser) {
  const user = resolveUser?.(req) ?? null;
  if (!user) return { user: null, principal: null };
  // 免登录 loopback 身份（via=local，email 是占位串 owner@local）就是"这台机器的主人"：
  // 不把它换成本机账号，网页读面就会把一个 403 糊在本机人脸上（CLI 侧本来就按 os 账号认人）。
  const id = user.via === "local" ? osOwner() : user.email || user.name || user.username || user.id || "local";
  return { user, principal: normalizePrincipal(`user:${id}`) };
}

function osOwner() {
  try {
    return os.userInfo().username;
  } catch {
    return "owner";
  }
}

const scopeText = (scope = {}) => {
  const parts = [];
  if (scope.hosts?.length) parts.push(`host: ${scope.hosts.join(", ")}`);
  if (scope.projects?.length) parts.push(`project: ${scope.projects.join(", ")}`);
  if (scope.spaces?.length) parts.push(`space: ${scope.spaces.join(", ")}`);
  return parts.join(" · ") || "*";
};

export function registerCredentialRoutes(app, { resolveUser, env = process.env } = {}) {
  app.get("/api/credentials", (req, res) => {
    res.set("Cache-Control", "no-store");
    const st = statusOf(env);
    const { user, principal } = principalOf(req, resolveUser);
    if (!user) return res.status(401).json({ ok: false, error: { code: "UNAUTHENTICATED" } });
    if (!st.present) {
      return res.json({
        ok: false,
        available: false,
        error: {
          code: "CRED_RUNTIME_MISSING",
          message: st.dir,
          hint: "在目标机器上跑 bash scripts/install-cred-runtime.sh（建空 vault + facet-cred 入口）",
        },
      });
    }
    try {
      const vault = openVault({ dir: defaultVaultDir(env), env, create: false });
      const listed = vault.list({ principal });
      if (!listed.ok) return res.status(403).json({ ok: false, error: listed.error });
      return res.json({
        ok: true,
        available: true,
        node: env.FACET_NODE_ID || null,
        principal: principal.id,
        policySource: st.policySource,
        entries: listed.entries.map((e) => ({
          id: e.id,
          kind: e.kind,
          label: e.label,
          owner: e.owner ?? null,
          scope: e.scope ?? {},
          scopeText: scopeText(e.scope ?? {}),
          meta: { user: e.meta?.user ?? null, port: e.meta?.port ?? null },
          rotatedAt: e.rotatedAt ?? null,
        })),
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: { code: err.code ?? "CRED_ERROR", message: err.message } });
    }
  });

  app.post("/api/credentials/:id/reveal", (req, res) => {
    res.set("Cache-Control", "no-store");
    const { user, principal } = principalOf(req, resolveUser);
    if (!user) return res.status(401).json({ ok: false, error: { code: "UNAUTHENTICATED" } });
    const id = String(req.params.id ?? "");
    const reason = String(req.body?.reason ?? "").trim();
    const confirmed = req.body?.confirm === true;
    if (!confirmed || reason.length < 4) {
      return res.status(400).json({
        ok: false,
        error: { code: "CRED_REVEAL_NEEDS_APPROVAL", message: "网页读明文需要本机 owner 明确确认并填写用途（≥4 字）" },
      });
    }
    // 网页面只给人类 owner：agent 要走 CLI，由同一颗裁决点决定能不能读。
    if (!isLocalOwner(principal)) {
      return res.status(403).json({
        ok: false,
        error: {
          code: "CRED_WEB_OWNER_ONLY",
          message: "网页读明文只对本机人类 owner 开放；agent 会话请用 `facet cred get <id> --reveal`（按策略裁决并留审计）",
        },
      });
    }
    const st = statusOf(env);
    if (!st.present) return res.status(409).json({ ok: false, error: { code: "CRED_RUNTIME_MISSING", message: st.dir } });
    const audit = makeAuditLogger(env);
    try {
      const vault = openVault({ dir: defaultVaultDir(env), env, logger: audit, create: false });
      const got = vault.reveal({ id, principal });
      if (!got.ok) return res.status(403).json({ ok: false, error: got.error });
      audit({
        event: "cred.reveal.web",
        id,
        principal: principal.id,
        reason,
        sessionId: sessionHint(env),
        channel: "credentials-web",
      });
      return res.json({ ok: true, id, kind: got.entry.kind, secret: got.secret, rotatedAt: got.entry.rotatedAt ?? null });
    } catch (err) {
      return res.status(500).json({ ok: false, error: { code: err.code ?? "CRED_ERROR", message: err.message } });
    }
  });

  app.get("/credentials", (req, res) => {
    const { user } = principalOf(req, resolveUser);
    const st = statusOf(env);
    const identity = resolvePrincipal({ env, explicit: null });
    res.set("Cache-Control", "no-store");
    res.type("html").send(credentialsPage({ authed: Boolean(user), status: st, identity }));
  });
}

/** 单页、无外部依赖：本地能力读面不该为了一张清单去跑一次前端构建。 */
export function credentialsPage({ authed, status, identity }) {
  const payload = {
    authed,
    available: Boolean(status?.present),
    dir: status?.dir ?? null,
    entries: status?.entries ?? 0,
    policySource: status?.policySource ?? null,
    policyCount: status?.policyCount ?? 0,
    principal: identity?.principal ?? null,
    principalSource: identity?.source ?? null,
  };
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>凭据 · FACET</title>
<style>
  :root { color-scheme: light dark; --fg:#1b1d21; --muted:#6b7280; --line:#e5e7eb; --bg:#fbfbfc; --card:#fff; --accent:#0f62fe; --warn:#b45309; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e8eaed; --muted:#9aa0a6; --line:#2a2d33; --bg:#17181b; --card:#1e2024; --accent:#8ab4ff; --warn:#fbbf24; } }
  * { box-sizing: border-box; }
  body { margin:0; padding:32px 20px; background:var(--bg); color:var(--fg); font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue","PingFang SC",sans-serif; }
  .wrap { max-width: 980px; margin: 0 auto; }
  h1 { font-size: 19px; margin: 0 0 4px; letter-spacing:.2px; }
  .sub { color: var(--muted); font-size: 12.5px; margin-bottom: 18px; }
  .bar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:16px; }
  .chip { border:1px solid var(--line); background:var(--card); border-radius:999px; padding:3px 10px; font-size:12px; color:var(--muted); }
  .chip b { color: var(--fg); font-weight:600; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; overflow:hidden; }
  table { width:100%; border-collapse:collapse; }
  th,td { text-align:left; padding:10px 14px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { font-size:12px; color:var(--muted); font-weight:600; background:transparent; }
  tr:last-child td { border-bottom:none; }
  code { font-family: ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; }
  button { font:inherit; font-size:12.5px; border-radius:8px; border:1px solid var(--line); background:transparent; color:var(--fg); padding:5px 12px; cursor:pointer; }
  button.primary { border-color: var(--accent); color: var(--accent); }
  button:disabled { opacity:.45; cursor:not-allowed; }
  .secret { margin-top:8px; padding:10px 12px; border:1px dashed var(--line); border-radius:8px; background:rgba(127,127,127,.06); white-space:pre-wrap; word-break:break-all; }
  .note { color:var(--muted); font-size:12.5px; }
  .warn { color: var(--warn); }
  .empty { padding:22px 14px; color:var(--muted); }
  dialog { border:1px solid var(--line); border-radius:12px; padding:18px; background:var(--card); color:var(--fg); max-width:420px; }
  dialog input { width:100%; margin:10px 0 14px; padding:8px 10px; border-radius:8px; border:1px solid var(--line); background:var(--bg); color:var(--fg); font:inherit; }
  .row { display:flex; gap:8px; justify-content:flex-end; }
</style>
</head>
<body>
<div class="wrap">
  <h1>凭据 <span class="note" data-i18n="title">Credential ability</span></h1>
  <div class="sub" data-i18n="sub">只有元数据对外可见；明文需要本机 owner 确认后一次性读取，全程留审计。</div>
  <div class="bar" id="bar"></div>
  <div class="card"><table>
    <thead><tr>
      <th data-i18n="th.id">ID</th><th data-i18n="th.kind">类型</th>
      <th data-i18n="th.scope">覆盖范围</th><th data-i18n="th.rotated">最近轮换</th>
      <th></th>
    </tr></thead>
    <tbody id="rows"><tr><td colspan="5" class="empty" data-i18n="loading">读取中…</td></tr></tbody>
  </table></div>
  <p class="note" id="foot"></p>
</div>

<dialog id="ask">
  <form method="dialog" id="askForm">
    <strong data-i18n="ask.title">读明文需要确认</strong>
    <div class="note" data-i18n="ask.body">这条凭据的明文会显示一次。请写明用途，审计会记录身份、用途与会话。</div>
    <input id="reason" placeholder="用途（例如：给 xinru2 配新的启动口令）" />
    <div class="row">
      <button value="cancel" data-i18n="ask.cancel">取消</button>
      <button value="ok" class="primary" id="ok" data-i18n="ask.ok">确认读取</button>
    </div>
  </form>
</dialog>

<script>
const BOOT = ${JSON.stringify(payload)};
const I18N = {
  zh: {}, en: {
    title: "Credential ability",
    sub: "Metadata is visible; plaintext needs local-owner confirmation, read once, always audited.",
    "th.id": "ID", "th.kind": "Kind", "th.scope": "Scope", "th.rotated": "Rotated",
    "ask.title": "Confirm plaintext read",
    "ask.body": "The secret is shown once. Write the purpose; identity, purpose and session are audited.",
    "ask.cancel": "Cancel", "ask.ok": "Read it",
  }
};
const lang = (navigator.language || "zh").toLowerCase().startsWith("zh") ? "zh" : "en";
if (lang === "en") for (const el of document.querySelectorAll("[data-i18n]")) {
  const k = el.getAttribute("data-i18n"); const v = I18N.en[k]; if (v) el.textContent = v;
}
const bar = document.getElementById("bar");
const rows = document.getElementById("rows");
const foot = document.getElementById("foot");
function chip(label, value, warn) {
  const d = document.createElement("span"); d.className = "chip";
  d.innerHTML = label + " <b" + (warn ? ' class="warn"' : "") + ">" + value + "</b>";
  bar.appendChild(d);
}
chip("runtime", BOOT.available ? "present" : "missing", !BOOT.available);
chip("policy", (BOOT.policySource ? "enforce (" + BOOT.policyCount + ")" : "bootstrap-owner"), !BOOT.policySource);
chip("principal", BOOT.principal || "-", false);
if (!BOOT.authed) {
  rows.innerHTML = '<tr><td colspan="5" class="empty">未登录：请先登录本机 FACET 再打开这个页面。</td></tr>';
} else if (!BOOT.available) {
  rows.innerHTML = '<tr><td colspan="5" class="empty">这台机器还没装凭据运行时：<code>bash scripts/install-cred-runtime.sh</code> 之后再刷新（不会静默退回去翻 ~/.ssh）。</td></tr>';
} else {
  fetch("/api/credentials", { credentials: "same-origin" })
    .then((r) => r.json())
    .then((data) => {
      if (!data.ok) { rows.innerHTML = '<tr><td colspan="5" class="empty">' + (data.error?.code || "ERROR") + " " + (data.error?.message || "") + "</td></tr>"; return; }
      if (!data.entries.length) { rows.innerHTML = '<tr><td colspan="5" class="empty">这台机器上还没有凭据。</td></tr>'; return; }
      rows.innerHTML = "";
      for (const e of data.entries) {
        const tr = document.createElement("tr");
        tr.innerHTML = "<td><code>" + e.id + "</code></td><td>" + e.kind + "</td><td>" + e.scopeText + "</td><td>" + (e.rotatedAt ? e.rotatedAt.slice(0, 10) : "-") + "</td><td></td>";
        const cell = tr.lastElementChild;
        const btn = document.createElement("button");
        btn.className = "primary"; btn.textContent = "读取明文";
        btn.onclick = () => askAndReveal(e.id, cell);
        cell.appendChild(btn);
        rows.appendChild(tr);
      }
      foot.textContent = "共 " + data.entries.length + " 条；清单来自 " + (BOOT.dir || "本机 vault") + "。";
    })
    .catch((err) => { rows.innerHTML = '<tr><td colspan="5" class="empty">读取失败：' + err.message + "</td></tr>"; });
}
const dlg = document.getElementById("ask");
let pending = null;
function askAndReveal(id, cell) {
  pending = { id, cell };
  document.getElementById("reason").value = "";
  dlg.showModal();
}
document.getElementById("askForm").addEventListener("submit", async (ev) => {
  const action = ev.submitter ? ev.submitter.value : "cancel";
  if (action !== "ok" || !pending) return;
  const reason = document.getElementById("reason").value.trim();
  if (reason.length < 4) { alert("请写明用途（≥4 字）"); ev.preventDefault(); return; }
  const { id, cell } = pending; pending = null;
  const r = await fetch("/api/credentials/" + encodeURIComponent(id) + "/reveal", {
    method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ confirm: true, reason }),
  });
  const data = await r.json();
  cell.innerHTML = "";
  if (!data.ok) {
    const p = document.createElement("div"); p.className = "note warn";
    p.textContent = (data.error?.code || "ERROR") + " " + (data.error?.message || "");
    cell.appendChild(p); return;
  }
  const pre = document.createElement("pre"); pre.className = "secret"; pre.textContent = data.secret;
  const hide = document.createElement("button"); hide.textContent = "隐藏";
  hide.onclick = () => { pre.remove(); hide.remove(); };
  cell.append(pre, hide);
});
</script>
</body>
</html>`;
}
