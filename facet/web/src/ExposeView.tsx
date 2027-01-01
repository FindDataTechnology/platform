// ── 对外入口（cross-machine-expose 的控制台可见面）────────────────────────────
//
// 「我的机器 → 对外入口」一页做完三件事：
//   1. 看：登记了哪些机器（在线/离线）、哪些服务（private/granted/public-anonymous）、
//      还有哪些生效的 grant，以及最近 20 条访问审计；
//   2. 做：登记机器（一次性 nodeToken + 目标机安装命令）、登记/停用/移除服务、
//      给某个服务签发短时链接（枢纽直连 hubGrantUrl + 泛域名 grantUrl）、撤销 grant；
//   3. 说清边界：管理接口走 /api/expose/* 自己的账号边界（local/oidc/forward-auth/
//      tailscale/none 由 FACET_AUTH_MODE 决定）；本页未登录时给出对外入口登录入口。
//
// 文案按本地运营面约定走 lt()（zh 原样，其它语言查 local-i18n.en.json 英文表）。

import { useCallback, useEffect, useMemo, useState } from "react";
import { lt } from "./local-i18n";
import {
  buildServicePayload,
  firstGrantScope,
  grantIsActive,
  hubDirectUrl,
  nodeInstallCommand,
  normalizeHubBase,
  type ExposeMode,
  type ServiceFormValues,
} from "./expose-model";

type Machine = {
  id: string;
  name: string;
  account?: string;
  online?: boolean;
  agentVersion?: string | null;
  lastSeenAt?: number | null;
  createdAt?: number;
};

type Service = {
  id: string;
  machineId: string;
  name: string;
  slug: string;
  upstream: string;
  mode: ExposeMode;
  pathPrefixes?: string[];
  ability?: string | null;
  abilityEndpoint?: string | null;
  enabled?: boolean;
  ttlSec?: number | null;
  expiresAt?: number | null;
  expired?: boolean;
  online?: boolean;
  host?: string;
  url?: string;
};

type Grant = {
  id: string;
  serviceId: string;
  serviceSlug?: string;
  sub: string;
  scope?: string[];
  createdAt?: number;
  expiresAt?: number;
  revokedAt?: number | null;
  active?: boolean;
};

type AuditRow = {
  ts?: number;
  requestId?: string | null;
  via?: string;
  slug?: string | null;
  serviceId?: string | null;
  mode?: string | null;
  method?: string;
  path?: string;
  subject?: string | null;
  ip?: string;
  allow?: boolean;
  status?: number | null;
  reason?: string | null;
};

type AuthInfo = {
  mode?: string;
  bootstrapRequired?: boolean;
  bootstrapTokenFile?: string | null;
};

type Summary = {
  ok: boolean;
  account: string;
  auth?: AuthInfo;
  edge?: { publicDomain?: string; publicScheme?: string; onlineMachines?: number };
  machines: Machine[];
  services: Service[];
  grants?: { total?: number; active?: number };
  recentAudit?: AuditRow[];
};

type IssuedGrant = {
  grant?: Grant;
  token?: string;
  grantUrl?: string;
  hubGrantUrl?: string | null;
};

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function jfetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { ...(init?.body ? { "content-type": "application/json" } : {}), ...((init?.headers as Record<string, string>) || {}) };
  const r = await fetch(url, { credentials: "same-origin", ...init, headers });
  const body = await r.json().catch(() => null);
  if (!r.ok || (body && body.ok === false)) throw new ApiError(body?.error || `HTTP ${r.status}`, r.status);
  return body as T;
}

const emptyServiceForm: ServiceFormValues = {
  machineId: "",
  name: "",
  slug: "",
  upstream: "",
  mode: "private",
  paths: "",
  ability: "",
  ttlSec: "",
};

function fmtTime(ms?: number | null): string {
  if (!ms) return "—";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

const MODE_LABEL: Record<string, string> = {
  private: "private（同账号登录）",
  granted: "granted（短时 grant 链接）",
  "public-anonymous": "public-anonymous（匿名 + 路径前缀）",
};

export function ExposeView() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [auth, setAuth] = useState<AuthInfo | null>(null);
  const [tick, setTick] = useState(() => Date.now());

  const [machineName, setMachineName] = useState("");
  const [newMachine, setNewMachine] = useState<{ machine: Machine; nodeToken: string } | null>(null);

  const [showSvcForm, setShowSvcForm] = useState(false);
  const [svcForm, setSvcForm] = useState<ServiceFormValues>(emptyServiceForm);

  const [grantFor, setGrantFor] = useState<string | null>(null);
  const [grantSub, setGrantSub] = useState("");
  const [grantScope, setGrantScope] = useState("");
  const [grantTtl, setGrantTtl] = useState("600");
  const [issued, setIssued] = useState<{ slug: string; sub: string; url: string; hubUrl: string; expiresAt?: number } | null>(null);

  const [hubBase, setHubBase] = useState(() => {
    try {
      return window.localStorage.getItem("facet.expose.hubBase") || window.location.origin;
    } catch {
      return typeof window !== "undefined" ? window.location.origin : "";
    }
  });
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem("facet.expose.hubBase", hubBase);
    } catch {
      /* localStorage unavailable */
    }
  }, [hubBase]);

  useEffect(() => {
    const t = window.setInterval(() => setTick(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [s, g] = await Promise.all([
        jfetch<Summary>("/api/expose/summary"),
        jfetch<{ ok: boolean; grants: Grant[] }>("/api/expose/grants"),
      ]);
      setSummary(s);
      setGrants(g.grants ?? []);
      setNeedLogin(false);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setNeedLogin(true);
        jfetch<AuthInfo & { ok?: boolean }>("/api/expose/auth/config")
          .then((c) => setAuth({ mode: c.mode, bootstrapRequired: c.bootstrapRequired }))
          .catch(() => {});
      } else {
        setError((e as Error).message);
      }
    } finally {
      setLoading(false);
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const machines = useMemo(() => summary?.machines ?? [], [summary]);
  const services = useMemo(() => summary?.services ?? [], [summary]);
  const audit = useMemo(() => [...(summary?.recentAudit ?? [])].reverse(), [summary]);
  const onlineMachines = useMemo(() => machines.filter((m) => m.online).length, [machines]);
  const activeGrants = useMemo(() => grants.filter((g) => grantIsActive(g, tick)).length, [grants, tick]);
  const machineLabel = useCallback((id: string) => machines.find((m) => m.id === id)?.name ?? id, [machines]);
  const serviceLabel = useCallback(
    (id: string, slug?: string) => slug || services.find((s) => s.id === id)?.slug || id,
    [services],
  );

  const run = async (fn: () => Promise<void>, after?: () => void) => {
    setBusy(true);
    try {
      await fn();
      setError(null);
      after?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setNeedLogin(true);
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const copy = async (text: string, key: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error("clipboard unavailable");
      }
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        /* best effort */
      }
      document.body.removeChild(ta);
    }
    setCopied(key);
    window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
  };

  const addMachine = () =>
    run(async () => {
      const name = machineName.trim();
      if (!name) throw new Error("请先填写机器名");
      const r = await jfetch<{ machine: Machine; nodeToken: string }>("/api/expose/machines", {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      setNewMachine({ machine: r.machine, nodeToken: r.nodeToken });
      setMachineName("");
      await load();
    });

  const removeMachine = (m: Machine) => {
    if (!window.confirm(`移除机器「${m.name}」？它的节点密钥会立即失效。`)) return;
    void run(async () => {
      await jfetch(`/api/expose/machines/${encodeURIComponent(m.id)}`, { method: "DELETE" });
      await load();
    });
  };

  const openServiceForm = () => {
    setSvcForm((f) => ({ ...f, machineId: f.machineId || machines[0]?.id || "" }));
    setShowSvcForm((v) => !v);
  };

  const addService = () =>
    run(async () => {
      const payload = buildServicePayload(svcForm);
      await jfetch("/api/expose/services", { method: "POST", body: JSON.stringify(payload) });
      setShowSvcForm(false);
      setSvcForm(emptyServiceForm);
      await load();
    });

  const toggleService = (s: Service) =>
    run(async () => {
      await jfetch(`/api/expose/services/${encodeURIComponent(s.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: s.enabled === false }),
      });
      await load();
    });

  const removeService = (s: Service) => {
    if (!window.confirm(`移除服务「${s.slug}」？该入口立即下线（已签发链接随服务一起失效）。`)) return;
    void run(async () => {
      await jfetch(`/api/expose/services/${encodeURIComponent(s.id)}`, { method: "DELETE" });
      await load();
    });
  };

  const openGrantForm = (s: Service) => {
    if (grantFor === s.id) {
      setGrantFor(null);
      return;
    }
    setGrantFor(s.id);
    setGrantSub("");
    setGrantScope(firstGrantScope(s.pathPrefixes));
    setGrantTtl("600");
    setIssued(null);
  };

  const issueGrant = (s: Service) =>
    run(async () => {
      const sub = grantSub.trim();
      if (!sub) throw new Error("请填写被授权主体 sub");
      const body: Record<string, unknown> = { sub, ttlSec: Number(grantTtl) || 600 };
      if (grantScope.trim()) body.scopes = grantScope.trim();
      const hub = normalizeHubBase(hubBase);
      if (hub) body.hubBaseUrl = hub;
      const r = await jfetch<IssuedGrant>(`/api/expose/services/${encodeURIComponent(s.id)}/grants`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setIssued({
        slug: s.slug,
        sub,
        url: r.grantUrl || "",
        hubUrl: r.hubGrantUrl || "",
        expiresAt: r.grant?.expiresAt,
      });
      setGrantFor(null);
      await load();
    });

  const revokeGrant = (g: Grant) =>
    run(async () => {
      await jfetch(`/api/expose/grants/${encodeURIComponent(g.id)}/revoke`, { method: "POST", body: "{}" });
      await load();
    });

  const loginGate = (
    <section className="rounded-lg border p-5 space-y-3" data-testid="facet-expose-login">
      <h2 className="font-medium">{lt("对外入口管理需要单独登录")}</h2>
      <p className="text-sm text-muted-foreground">
        {lt("对外入口按自己的账号边界管理（FACET_AUTH_MODE 可配 local / oidc / forward-auth / tailscale / none），与 FACET 控制台登录相互独立。")}
        {auth?.mode ? ` ${lt("当前 provider：")}${auth.mode}` : ""}
      </p>
      <a
        className="inline-block rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground"
        href={`/api/expose/auth/login?next=${encodeURIComponent("/#/expose")}`}
      >
        {lt("去登录对外入口")}
      </a>
      <p className="text-xs text-muted-foreground">
        {lt("本机回环直连（local/none 模式）会自动认作 owner，不需要这一步；从别的机器浏览器打开时才需要登录。")}
      </p>
    </section>
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 space-y-8" data-testid="facet-expose-page">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{lt("对外入口")}</h1>
          {loading && <span className="text-sm text-muted-foreground">{lt("读取中…")}</span>}
          <button
            className="ml-auto rounded border px-3 py-1.5 text-sm disabled:opacity-50"
            onClick={() => void load()}
            disabled={busy}
            data-testid="facet-expose-refresh"
          >
            {lt("刷新")}
          </button>
        </div>
        <p className="text-sm text-muted-foreground">
          {lt("把某台机器上的本机端口有授权地开放给别的机器和人：机器凭节点凭据、人凭登录或短时 grant 链接，默认拒绝、逐次审计。")}
        </p>
        {!needLogin && summary && (
          <>
            <div className="flex flex-wrap gap-4 text-sm">
              <span>
                {lt("账号：")}
                <strong>{summary.account}</strong>
              </span>
              <span>
                {lt("机器")} <strong>{machines.length}</strong>（{lt("在线")} {onlineMachines}）
              </span>
              <span>
                {lt("服务")} <strong>{services.length}</strong>
              </span>
              <span>
                {lt("生效授权")} <strong>{activeGrants}</strong>
              </span>
              <span className="text-muted-foreground">
                {lt("鉴权")}: {summary.auth?.mode || "—"}
                {summary.edge?.publicDomain ? ` · ${summary.edge.publicScheme || "http"}://<slug>.${summary.edge.publicDomain}` : ""}
              </span>
            </div>
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">{lt("给别的机器用的枢纽地址")}</span>
              <input
                className="w-72 rounded border px-2 py-1.5 bg-transparent text-sm"
                value={hubBase}
                onChange={(e) => setHubBase(e.target.value)}
                placeholder="http://chengs-mac:3155"
                data-testid="facet-expose-hub-base"
              />
              <span className="text-xs text-muted-foreground">
                {lt("签发链接以此地址开头；从 127.0.0.1 打开时改成 tailnet 地址（如 http://chengs-mac:3155），别的机器浏览器才能直开。")}
              </span>
            </label>
          </>
        )}
        {error && (
          <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert" data-testid="facet-expose-error">
            {lt("操作失败：")}
            {error}
          </p>
        )}
        {!needLogin && summary?.auth?.mode === "local" && summary.auth.bootstrapRequired && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {lt("尚未创建对外入口管理员账号：要让别的机器浏览器登录 private 服务，先在 Mac 上执行 facet expose auth login --email … --password … --bootstrap-token <令牌>。bootstrap 令牌文件：")}
            <code>{summary.auth.bootstrapTokenFile || "—"}</code>
          </p>
        )}
      </header>

      {needLogin ? (
        loginGate
      ) : (
        <>
          {newMachine && (
            <section className="rounded-lg border border-emerald-300 bg-emerald-50/60 p-4 space-y-3" data-testid="facet-expose-new-machine">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-medium">
                  {lt("机器已登记：")}
                  {newMachine.machine.name}
                </h2>
                <button className="ml-auto rounded border px-2 py-1 text-xs" onClick={() => setNewMachine(null)}>
                  {lt("关闭")}
                </button>
              </div>
              <p className="text-sm">
                {lt("节点密钥只显示这一次。请在目标机器（如 Windows laptop）上执行下面的命令装节点代理；它会出站连枢纽，无需公网 IP 或入站端口。")}
              </p>
              <textarea
                readOnly
                rows={2}
                className="w-full rounded border px-2 py-1.5 bg-background font-mono text-xs"
                value={nodeInstallCommand({ machineId: newMachine.machine.id, nodeToken: newMachine.nodeToken, hub: hubBase || window.location.origin })}
                onFocus={(e) => e.currentTarget.select()}
                data-testid="facet-expose-install-command"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  className="rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground"
                  onClick={() =>
                    void copy(
                      nodeInstallCommand({ machineId: newMachine.machine.id, nodeToken: newMachine.nodeToken, hub: hubBase || window.location.origin }),
                      "install",
                    )
                  }
                >
                  {copied === "install" ? lt("已复制") : lt("复制安装命令")}
                </button>
                <span className="text-xs text-muted-foreground">
                  {lt("装好后在目标机执行 facet expose endpoints sync（常驻节点会每 300s 自动同步能力端点）。")}
                </span>
              </div>
              <p className="text-xs text-muted-foreground break-all">
                machineId: <code>{newMachine.machine.id}</code> · nodeToken（一次性）: <code>{newMachine.nodeToken}</code>
              </p>
            </section>
          )}

          <section className="rounded-lg border p-4 space-y-3" data-testid="facet-expose-machines">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">{lt("机器")}</h2>
              <span className="text-xs text-muted-foreground">
                {lt("在线")} {onlineMachines} / {machines.length}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                className="w-64 rounded border px-2 py-1.5 bg-transparent text-sm"
                value={machineName}
                onChange={(e) => setMachineName(e.target.value)}
                placeholder={lt("机器名（如 win-laptop）")}
                data-testid="facet-expose-machine-name"
              />
              <button
                className="rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
                onClick={() => void addMachine()}
                disabled={busy || !machineName.trim()}
                data-testid="facet-expose-add-machine"
              >
                {lt("登记机器")}
              </button>
              <span className="text-xs text-muted-foreground">{lt("登记后返回一次性节点密钥，在那台机器上装节点代理即可上线。")}</span>
            </div>
            {machines.length === 0 ? (
              <p className="text-sm text-muted-foreground">{lt("还没有登记机器。先登记一台（如 win-laptop），再到那台机器上执行安装命令。")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-3 font-normal">{lt("名称")}</th>
                      <th className="py-1 pr-3 font-normal">machineId</th>
                      <th className="py-1 pr-3 font-normal">{lt("节点代理")}</th>
                      <th className="py-1 pr-3 font-normal">{lt("最近上线")}</th>
                      <th className="py-1 pr-3 font-normal">{lt("操作")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {machines.map((m) => (
                      <tr key={m.id} className="border-t align-middle">
                        <td className="py-2 pr-3 font-medium">{m.name}</td>
                        <td className="py-2 pr-3 font-mono text-xs">{m.id}</td>
                        <td className="py-2 pr-3">
                          <span className={m.online ? "text-emerald-600" : "text-muted-foreground"}>
                            {m.online ? lt("● 在线") : lt("○ 离线")}
                          </span>
                          {m.agentVersion ? <span className="ml-2 text-xs text-muted-foreground">v{m.agentVersion}</span> : null}
                        </td>
                        <td className="py-2 pr-3 text-xs text-muted-foreground">{fmtTime(m.lastSeenAt)}</td>
                        <td className="py-2 pr-3">
                          <button className="rounded border px-2 py-1 text-xs" onClick={() => removeMachine(m)} disabled={busy}>
                            {lt("移除")}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-lg border p-4 space-y-3" data-testid="facet-expose-services">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">{lt("服务（对外入口）")}</h2>
              <span className="text-xs text-muted-foreground">
                {lt("本机端口 → 授权模式 → 其他机器/人访问")}
              </span>
              <button
                className="ml-auto rounded border px-3 py-1.5 text-sm disabled:opacity-50"
                onClick={openServiceForm}
                disabled={busy || machines.length === 0}
                data-testid="facet-expose-toggle-service-form"
              >
                {showSvcForm ? lt("收起表单") : lt("登记服务")}
              </button>
            </div>

            {showSvcForm && (
              <div className="rounded-md border p-3 space-y-3" data-testid="facet-expose-service-form">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <label className="text-sm space-y-1">
                    <span className="block text-muted-foreground">{lt("机器")}</span>
                    <select
                      className="w-full rounded border px-2 py-1.5 bg-transparent"
                      value={svcForm.machineId}
                      onChange={(e) => setSvcForm({ ...svcForm, machineId: e.target.value })}
                    >
                      {machines.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}（{m.online ? lt("在线") : lt("离线")}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-sm space-y-1">
                    <span className="block text-muted-foreground">{lt("名称")}</span>
                    <input
                      className="w-full rounded border px-2 py-1.5 bg-transparent"
                      value={svcForm.name}
                      onChange={(e) => setSvcForm({ ...svcForm, name: e.target.value })}
                      placeholder={lt("如：FACET 看板")}
                    />
                  </label>
                  <label className="text-sm space-y-1">
                    <span className="block text-muted-foreground">slug</span>
                    <input
                      className="w-full rounded border px-2 py-1.5 bg-transparent"
                      value={svcForm.slug}
                      onChange={(e) => setSvcForm({ ...svcForm, slug: e.target.value })}
                      placeholder="dash"
                    />
                  </label>
                  <label className="text-sm space-y-1">
                    <span className="block text-muted-foreground">{lt("本机 upstream")}</span>
                    <input
                      className="w-full rounded border px-2 py-1.5 bg-transparent"
                      value={svcForm.upstream}
                      onChange={(e) => setSvcForm({ ...svcForm, upstream: e.target.value })}
                      placeholder="127.0.0.1:3155"
                    />
                  </label>
                  <label className="text-sm space-y-1">
                    <span className="block text-muted-foreground">{lt("授权模式")}</span>
                    <select
                      className="w-full rounded border px-2 py-1.5 bg-transparent"
                      value={svcForm.mode}
                      onChange={(e) => setSvcForm({ ...svcForm, mode: e.target.value as ExposeMode })}
                    >
                      <option value="private">{MODE_LABEL.private}</option>
                      <option value="granted">{MODE_LABEL.granted}</option>
                      <option value="public-anonymous">{MODE_LABEL["public-anonymous"]}</option>
                    </select>
                  </label>
                  <label className="text-sm space-y-1">
                    <span className="block text-muted-foreground">{lt("路径前缀（逗号分隔，空=全部）")}</span>
                    <input
                      className="w-full rounded border px-2 py-1.5 bg-transparent"
                      value={svcForm.paths}
                      onChange={(e) => setSvcForm({ ...svcForm, paths: e.target.value })}
                      placeholder="/api,/mcp/fd-memory"
                    />
                  </label>
                  <label className="text-sm space-y-1">
                    <span className="block text-muted-foreground">ability（{lt("可选")}）</span>
                    <input
                      className="w-full rounded border px-2 py-1.5 bg-transparent"
                      value={svcForm.ability}
                      onChange={(e) => setSvcForm({ ...svcForm, ability: e.target.value })}
                      placeholder="fd-memory / library"
                    />
                  </label>
                  <label className="text-sm space-y-1">
                    <span className="block text-muted-foreground">TTL {lt("秒（可选，0=不过期）")}</span>
                    <input
                      className="w-full rounded border px-2 py-1.5 bg-transparent"
                      value={svcForm.ttlSec}
                      onChange={(e) => setSvcForm({ ...svcForm, ttlSec: e.target.value })}
                      placeholder="600"
                    />
                  </label>
                </div>
                {svcForm.mode === "public-anonymous" && (
                  <p className="text-xs text-amber-700">{lt("public-anonymous 必须显式填写路径前缀，匿名模式不允许整站开放。")}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    className="rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
                    onClick={() => void addService()}
                    disabled={busy}
                    data-testid="facet-expose-service-submit"
                  >
                    {lt("登记")}
                  </button>
                  <button className="rounded border px-3 py-1.5 text-sm" onClick={() => setShowSvcForm(false)}>
                    {lt("取消")}
                  </button>
                </div>
              </div>
            )}

            {services.length === 0 ? (
              <p className="text-sm text-muted-foreground">{lt("还没有登记服务。登记一个本机端口，例如 127.0.0.1:3155（FACET 看板）或 127.0.0.1:7391（永忆/知库 MCP）。")}</p>
            ) : (
              <div className="space-y-3">
                {services.map((s) => {
                  const disabled = s.enabled === false;
                  const status = disabled
                    ? lt("已停用")
                    : s.expired
                      ? lt("已过期")
                      : s.online
                        ? lt("● 在线")
                        : lt("○ 机器离线");
                  return (
                    <div key={s.id} className="rounded-md border p-3 space-y-2" data-testid={`facet-expose-service-${s.slug}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm">{s.name}</strong>
                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{s.slug}</code>
                        <span className="rounded border px-1.5 py-0.5 text-xs">{s.mode}</span>
                        {s.ability ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs">ability: {s.ability}</span> : null}
                        <span
                          className={`ml-auto text-xs ${
                            disabled || s.expired || !s.online ? "text-muted-foreground" : "text-emerald-600"
                          }`}
                        >
                          {status}
                        </span>
                      </div>
                      <div className="text-xs text-muted-foreground break-all">
                        {lt("机器：")}
                        {machineLabel(s.machineId)} · {lt("上游：")}
                        {s.upstream} · {lt("路径：")}
                        {(s.pathPrefixes || []).join(", ") || lt("（全部）")}
                        {s.abilityEndpoint ? (
                          <>
                            {" · "}
                            {lt("能力端点：")}
                            <code>{s.abilityEndpoint}</code>
                          </>
                        ) : null}
                        {s.url ? (
                          <>
                            {" · "}
                            <code>{s.url}</code>
                          </>
                        ) : null}
                      </div>
                      {(() => {
                        const firstPath = firstGrantScope(s.pathPrefixes);
                        const hub = normalizeHubBase(hubBase);
                        const machineUrl = hubDirectUrl(hub, "x", s.slug, firstPath === "/" ? "" : firstPath);
                        const webUrl = hubDirectUrl(hub, "b", s.slug, firstPath === "/" ? "" : firstPath);
                        if (!machineUrl) return null;
                        return (
                          <div className="text-xs text-muted-foreground break-all space-y-0.5">
                            <div>
                              {lt("枢纽直连（机器）：")}
                              <code data-testid={`facet-expose-hub-machine-url-${s.slug}`}>{machineUrl}</code>
                            </div>
                            <div>
                              {lt("枢纽直连（浏览器）：")}
                              <code data-testid={`facet-expose-hub-web-url-${s.slug}`}>{webUrl}</code>
                            </div>
                          </div>
                        );
                      })()}
                      <div className="flex flex-wrap gap-2 text-sm">
                        <button className="rounded border px-2 py-1 text-xs" onClick={() => openGrantForm(s)} disabled={busy}>
                          {grantFor === s.id ? lt("收起签发") : lt("签发链接")}
                        </button>
                        <button className="rounded border px-2 py-1 text-xs" onClick={() => void toggleService(s)} disabled={busy}>
                          {disabled ? lt("启用") : lt("停用")}
                        </button>
                        <button className="rounded border px-2 py-1 text-xs" onClick={() => removeService(s)} disabled={busy}>
                          {lt("移除")}
                        </button>
                      </div>
                      {grantFor === s.id && (
                        <div className="rounded border p-3 space-y-2" data-testid="facet-expose-grant-form">
                          <div className="grid gap-2 sm:grid-cols-3">
                            <label className="text-xs space-y-1">
                              <span className="block text-muted-foreground">{lt("被授权主体 sub")}</span>
                              <input
                                className="w-full rounded border px-2 py-1.5 bg-transparent text-sm"
                                value={grantSub}
                                onChange={(e) => setGrantSub(e.target.value)}
                                placeholder="agent:r2 / guest@example.com"
                                data-testid="facet-expose-grant-sub"
                              />
                            </label>
                            <label className="text-xs space-y-1">
                              <span className="block text-muted-foreground">{lt("scope（路径前缀）")}</span>
                              <input
                                className="w-full rounded border px-2 py-1.5 bg-transparent text-sm"
                                value={grantScope}
                                onChange={(e) => setGrantScope(e.target.value)}
                                placeholder="/api/chat"
                                data-testid="facet-expose-grant-scope"
                              />
                            </label>
                            <label className="text-xs space-y-1">
                              <span className="block text-muted-foreground">TTL（{lt("秒")}）</span>
                              <input
                                className="w-full rounded border px-2 py-1.5 bg-transparent text-sm"
                                value={grantTtl}
                                onChange={(e) => setGrantTtl(e.target.value)}
                                placeholder="600"
                                data-testid="facet-expose-grant-ttl"
                              />
                            </label>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              className="rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
                              onClick={() => void issueGrant(s)}
                              disabled={busy || !grantSub.trim()}
                              data-testid="facet-expose-grant-submit"
                            >
                              {lt("签发")}
                            </button>
                            <span className="text-xs text-muted-foreground">
                              {lt("生成的枢纽直连链接以 ")}
                              <code>{normalizeHubBase(hubBase) || "—"}</code>
                              {lt(" 开头；令牌只在签发时显示一次。")}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {issued && (
              <div className="rounded-md border border-emerald-300 bg-emerald-50/60 p-3 space-y-2" data-testid="facet-expose-issued">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-sm">
                    {lt("已签发链接：")}
                    {issued.slug}（{issued.sub}）
                  </strong>
                  <button className="ml-auto rounded border px-2 py-1 text-xs" onClick={() => setIssued(null)}>
                    {lt("关闭")}
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">
                  {lt("令牌只显示这一次；链接在到期或被撤销前有效。")}
                  {issued.expiresAt ? ` ${lt("到期：")}${fmtTime(issued.expiresAt)}` : ""}
                </p>
                {issued.hubUrl && (
                  <label className="block text-xs space-y-1">
                    <span className="text-muted-foreground">{lt("枢纽直连链接（别的机器浏览器/智能体可直开）")}</span>
                    <div className="flex gap-2">
                      <input
                        readOnly
                        className="w-full rounded border px-2 py-1 bg-background font-mono text-xs"
                        value={issued.hubUrl}
                        onFocus={(e) => e.currentTarget.select()}
                        data-testid="facet-expose-issued-hub-url"
                      />
                      <button className="rounded border px-2 py-1 text-xs" onClick={() => void copy(issued.hubUrl, "hub-url")}>
                        {copied === "hub-url" ? lt("已复制") : lt("复制")}
                      </button>
                    </div>
                  </label>
                )}
                {issued.url && (
                  <label className="block text-xs space-y-1">
                    <span className="text-muted-foreground">{lt("泛域名一次性链接（本机/泛域名可用时）")}</span>
                    <div className="flex gap-2">
                      <input
                        readOnly
                        className="w-full rounded border px-2 py-1 bg-background font-mono text-xs"
                        value={issued.url}
                        onFocus={(e) => e.currentTarget.select()}
                        data-testid="facet-expose-issued-grant-url"
                      />
                      <button className="rounded border px-2 py-1 text-xs" onClick={() => void copy(issued.url, "grant-url")}>
                        {copied === "grant-url" ? lt("已复制") : lt("复制")}
                      </button>
                    </div>
                  </label>
                )}
              </div>
            )}
          </section>

          <section className="rounded-lg border p-4 space-y-3" data-testid="facet-expose-grants">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">{lt("授权（grant）")}</h2>
              <span className="text-xs text-muted-foreground">
                {lt("生效")} {activeGrants} / {lt("共")} {grants.length}
              </span>
            </div>
            {grants.length === 0 ? (
              <p className="text-sm text-muted-foreground">{lt("还没有签发过 grant。在上面的服务里点「签发链接」生成一次性链接。")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-3 font-normal">{lt("服务")}</th>
                      <th className="py-1 pr-3 font-normal">sub</th>
                      <th className="py-1 pr-3 font-normal">scope</th>
                      <th className="py-1 pr-3 font-normal">{lt("到期")}</th>
                      <th className="py-1 pr-3 font-normal">{lt("状态")}</th>
                      <th className="py-1 pr-3 font-normal">{lt("操作")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...grants]
                      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
                      .map((g) => {
                        const active = grantIsActive(g, tick);
                        const status = active ? lt("生效") : g.revokedAt ? lt("已撤销") : lt("已过期");
                        return (
                          <tr key={g.id} className="border-t align-middle">
                            <td className="py-2 pr-3">
                              <code className="text-xs">{serviceLabel(g.serviceId, g.serviceSlug)}</code>
                            </td>
                            <td className="py-2 pr-3 text-xs">{g.sub}</td>
                            <td className="py-2 pr-3 font-mono text-xs">{(g.scope || []).join(", ") || "/"}</td>
                            <td className="py-2 pr-3 text-xs text-muted-foreground">{fmtTime(g.expiresAt)}</td>
                            <td className="py-2 pr-3 text-xs">
                              <span className={active ? "text-emerald-600" : "text-muted-foreground"}>{status}</span>
                            </td>
                            <td className="py-2 pr-3">
                              {active ? (
                                <button
                                  className="rounded border px-2 py-1 text-xs"
                                  onClick={() => void revokeGrant(g)}
                                  disabled={busy}
                                  data-testid={`facet-expose-revoke-${g.id}`}
                                >
                                  {lt("撤销")}
                                </button>
                              ) : (
                                <span className="text-xs text-muted-foreground">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-lg border p-4 space-y-3" data-testid="facet-expose-audit">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">{lt("最近访问审计")}</h2>
              <span className="text-xs text-muted-foreground">{lt("最近 20 条（当前仍在目录里的服务）；每次访问逐条记录，默认拒绝也有记录。")}</span>
            </div>
            {audit.length === 0 ? (
              <p className="text-sm text-muted-foreground">{lt("暂无审计记录。别的机器/人访问过某个对外入口后，这里会列出结果与原因。")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-3 font-normal">{lt("时间")}</th>
                      <th className="py-1 pr-3 font-normal">{lt("结果")}</th>
                      <th className="py-1 pr-3 font-normal">{lt("请求")}</th>
                      <th className="py-1 pr-3 font-normal">{lt("服务")}</th>
                      <th className="py-1 pr-3 font-normal">{lt("主体")}</th>
                      <th className="py-1 pr-3 font-normal">{lt("原因")}</th>
                      <th className="py-1 pr-3 font-normal">{lt("通道")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.map((r) => (
                      <tr
                        key={r.requestId || `${r.ts ?? 0}-${r.slug ?? ""}-${r.path ?? ""}-${r.status ?? ""}`}
                        className="border-t align-top"
                      >
                        <td className="py-1.5 pr-3 whitespace-nowrap text-muted-foreground">{fmtTime(r.ts)}</td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">
                          <span className={r.allow ? "text-emerald-600" : "text-red-600"}>
                            {r.allow ? "ALLOW" : "DENY"} {r.status ?? ""}
                          </span>
                        </td>
                        <td className="py-1.5 pr-3 font-mono">
                          {r.method || "GET"} {r.path || "/"}
                        </td>
                        <td className="py-1.5 pr-3">
                          <code>{r.slug || "—"}</code>
                          {r.mode ? ` · ${r.mode}` : ""}
                        </td>
                        <td className="py-1.5 pr-3">{r.subject || lt("匿名")}</td>
                        <td className="py-1.5 pr-3">{r.reason || "—"}</td>
                        <td className="py-1.5 pr-3 text-muted-foreground">{r.via || "host"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
