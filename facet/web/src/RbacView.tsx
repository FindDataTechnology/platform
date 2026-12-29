// ── 权限与决策（agent-rbac 的用户可见面）────────────────────────────────────
//
// 人在这里做三件事：看现在有哪些策略、看每一笔裁决、改/撤一条策略。
// 设计取舍：
//   · 「默认档」必须在页面上说清——没配策略就放行，这是收编期的既有事实，
//     藏着会让人误以为已经在管。所以顶部常显一句「当前默认：放行 / 影子档策略只记录」。
//   · 撤销是软删（revokedAt），列表默认只显示活的，勾「含已撤销」才看见历史。
//   · 预演只问不写：给一条候选策略/一个动作，回答「会怎么判」，不改任何状态。

import { useCallback, useEffect, useMemo, useState } from "react";
import { lt } from "./local-i18n";

type Principal = { kind: string; id: string };
type Policy = {
  id: string;
  principal: Principal;
  resource: string;
  actions: string[];
  effect: "allow" | "deny";
  mode: "shadow" | "enforce";
  conditions?: unknown;
  note?: string | null;
  createdBy?: string | null;
  createdAt?: string | null;
  revokedAt?: string | null;
};
type Decision = {
  at: string;
  principalKind: string | null;
  principalId: string | null;
  teamId: string | null;
  action: string | null;
  resource: string | null;
  verdict: string;
  decision: boolean;
  enforced: boolean;
  policyId: string | null;
  mode: string | null;
  reason: string | null;
  channel: string | null;
};

const ACTIONS = ["read", "create", "update", "delete", "call"] as const;
const KINDS = ["user", "agent", "team", "role", "service"] as const;

type ViewAction = {
  action: string;
  label: string;
  allowed?: boolean;
  schema?: unknown;
  conditional?: boolean;
  conditions?: unknown;
  denyConditions?: unknown;
};
type ViewResource = {
  resource: string;
  title: string;
  kind: string;
  actions: ViewAction[];
  allowedActions?: string[];
  conditionalActions?: string[];
};
type Views = {
  human?: { resources: ViewResource[] };
  agent?: { resources: ViewResource[] };
};

const verdictTone: Record<string, string> = {
  allow: "text-emerald-600",
  "default-allow": "text-muted-foreground",
  deny: "text-red-600",
  "default-deny": "text-red-700",
};

async function jfetch(url: string, init?: RequestInit) {
  const r = await fetch(url, {
    headers: { "content-type": "application/json" },
    ...init,
  });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.error ?? `${r.status}`);
  return body;
}

export function RbacView() {
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [principalFilter, setPrincipalFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadOk, setLoadOk] = useState(true);
  const [decisionsOk, setDecisionsOk] = useState(true);
  const [busy, setBusy] = useState(false);

  const [settings, setSettings] = useState<{ defaultEffect: "allow" | "deny"; effectiveFor?: Record<string, string> } | null>(null);
  const [surface, setSurface] = useState<{ ok: boolean; total: number; enforced: number; unenforced: number; unobserved: number; alarms: { code: string; message: string; sessionId?: string | null; harness?: string | null }[] } | null>(null);
  const [viewQuery, setViewQuery] = useState({ principal: "agent:", teamId: "", roleId: "" });
  const [projection, setProjection] = useState<{ host: Views; self: Views } | null>(null);
  const [mcpCount, setMcpCount] = useState<number | null>(null);
  const [roleTemplates, setRoleTemplates] = useState<{ id: string; name?: string; description?: string; actions?: string[]; resources?: string[]; groups?: string[]; revokedAt?: string | null }[]>([]);
  const [roleAssignments, setRoleAssignments] = useState<{ id: number | string; principalKind?: string; principalId?: string; roleId?: string; scope?: string; revokedAt?: string | null }[]>([]);

  const [form, setForm] = useState({
    kind: "user" as (typeof KINDS)[number],
    principalId: "*",
    teamId: "",
    resource: "/api/*",
    actions: ["create", "update", "delete"] as string[],
    effect: "deny" as "allow" | "deny",
    mode: "enforce" as "shadow" | "enforce",
    conditions: "",
    note: "",
  });

  const load = useCallback(async () => {
    // One failing read must not blank the whole page: policies/decisions are
    // the core surface, settings/surface are independent read-outs. Settle all
    // four, keep whatever answered, and surface the real reason for the rest
    // (instead of leaving every label stuck on "读取中…").
    const [p, d, st, sf, rt, ra] = await Promise.allSettled([
      jfetch(`/api/rbac/policies${includeRevoked ? "?includeRevoked=1" : ""}`),
      jfetch(`/api/rbac/decisions?limit=100${principalFilter ? `&principal=${encodeURIComponent(principalFilter)}` : ""}`),
      jfetch(`/api/rbac/settings`),
      jfetch(`/api/rbac/surface`),
      jfetch(`/api/rbac/role-templates`),
      jfetch(`/api/rbac/role-assignments`),
    ]);
    const problemOf = (r: PromiseSettledResult<unknown>): string | null => {
      if (r.status === "rejected") return r.reason instanceof Error ? r.reason.message : String(r.reason);
      const body = r.value as { ok?: boolean; error?: string } | null;
      if (body && body.ok === false) return body.error || lt("请求失败");
      return null;
    };
    const problems: string[] = [];
    const addProblem = (r: PromiseSettledResult<unknown>) => {
      const message = problemOf(r);
      if (message && !problems.includes(message)) problems.push(message);
    };

    const pOk = p.status === "fulfilled" && (p.value as { ok?: boolean } | null)?.ok !== false;
    const dOk = d.status === "fulfilled" && (d.value as { ok?: boolean } | null)?.ok !== false;
    if (pOk) setPolicies((p as PromiseFulfilledResult<{ policies?: Policy[] }>).value?.policies ?? []);
    else { setPolicies([]); addProblem(p); }
    if (dOk) setDecisions((d as PromiseFulfilledResult<{ decisions?: Decision[] }>).value?.decisions ?? []);
    else { setDecisions([]); addProblem(d); }

    if (st.status === "fulfilled" && st.value?.ok) {
      setSettings({ defaultEffect: st.value.defaultEffect === "deny" ? "deny" : "allow", effectiveFor: st.value.effectiveFor });
    } else {
      setSettings(null);
      addProblem(st);
    }
    if (sf.status === "fulfilled" && sf.value?.ok !== false) {
      setSurface(sf.value as typeof surface);
    } else {
      setSurface(null);
      addProblem(sf);
    }

    if (rt.status === "fulfilled" && rt.value?.ok !== false) {
      setRoleTemplates((rt.value?.templates ?? []).filter((t: { revokedAt?: string | null }) => !t.revokedAt));
    }
    if (ra.status === "fulfilled" && ra.value?.ok !== false) {
      setRoleAssignments((ra.value?.assignments ?? []).filter((a: { revokedAt?: string | null }) => !a.revokedAt));
    }

    // Counts ride the policies read alone; a decisions failure must not blank
    // a policy list that did load.
    setLoadOk(pOk);
    setDecisionsOk(dOk);
    setError(problems.length > 0 ? problems.join(lt("；")) : null);
    setLoading(false);
  }, [includeRevoked, principalFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadProjection = async () => {
    setBusy(true);
    try {
      const qs = new URLSearchParams({
        principal: viewQuery.principal,
        ...(viewQuery.teamId ? { teamId: viewQuery.teamId } : {}),
        ...(viewQuery.roleId ? { roleId: viewQuery.roleId } : {}),
      });
      const [v, t] = await Promise.all([
        jfetch(`/api/rbac/views?${qs.toString()}`),
        jfetch(`/api/rbac/mcp-tools?${qs.toString()}`),
      ]);
      setProjection({ host: v?.human, self: v?.agent });
      setMcpCount((t?.tools ?? []).length);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const live = useMemo(() => policies.filter((p) => !p.revokedAt), [policies]);
  const enforced = useMemo(() => live.filter((p) => p.mode === "enforce"), [live]);

  const save = async () => {
    setBusy(true);
    try {
      let conditions: unknown = undefined;
      if (form.conditions.trim()) {
        try {
          conditions = JSON.parse(form.conditions);
        } catch {
          throw new Error("条件不是合法 JSON");
        }
      }
      await jfetch("/api/rbac/policies", {
        method: "POST",
        body: JSON.stringify({
          principal: { kind: form.kind, id: form.principalId || "*" },
          ...(form.kind === "role" && form.teamId ? { teamId: form.teamId } : {}),
          resource: form.resource,
          actions: form.actions,
          effect: form.effect,
          mode: form.mode,
          ...(conditions !== undefined ? { conditions } : {}),
          note: form.note || null,
        }),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setBusy(true);
    try {
      await jfetch(`/api/rbac/policies/${encodeURIComponent(id)}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const setDefaultEffect = async (defaultEffect: "allow" | "deny") => {
    setBusy(true);
    try {
      await jfetch("/api/rbac/settings", { method: "POST", body: JSON.stringify({ defaultEffect }) });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleMode = async (p: Policy) => {
    setBusy(true);
    try {
      await jfetch("/api/rbac/policies", {
        method: "POST",
        body: JSON.stringify({ ...p, mode: p.mode === "enforce" ? "shadow" : "enforce" }),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 space-y-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">{lt("权限与决策")}</h1>
        <p className="text-sm text-muted-foreground">
          {lt("主体 × 动作 × 资源在一处裁决，每笔判定留同一条记录。Agent / 服务默认档：")}
          <strong>{settings ? (settings.defaultEffect === "deny" ? lt("拒绝") : lt("放行")) : loading ? lt("读取中…") : lt("不可用")}</strong>
          {lt("；人类账号仍按登录鉴权默认放行（显式 deny 策略可拦）；新建策略默认强制档。")}
        </p>
        <div className="flex flex-wrap gap-4 text-sm">
          <span>{lt("活策略")} <strong>{loadOk ? live.length : "—"}</strong></span>
          <span>{lt("强制档")} <strong>{loadOk ? enforced.length : "—"}</strong></span>
          <span>{lt("影子档")} <strong>{loadOk ? live.length - enforced.length : "—"}</strong></span>
        </div>
        {error && (
          <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert" data-testid="rbac-load-error">
            {lt("读面错误：")}{lt(error)}
          </p>
        )}
      </header>

      <section className="rounded-lg border p-4 space-y-3">
        <h2 className="font-medium">{lt("全局默认档（Agent / 服务）")}</h2>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span>
            {lt("当前：")}<strong>{settings ? (settings.defaultEffect === "deny" ? lt("拒绝（未授权即拒）") : lt("放行（沿用旧链路）")) : loading ? lt("读取中…") : lt("不可用（读取失败）")}</strong>
            {" "}{lt("· 人类账号：默认放行（显式 deny 策略仍可拦）")}
          </span>
          <button
            className="rounded border px-3 py-1.5 disabled:opacity-50"
            disabled={busy || !settings || settings.defaultEffect === "deny"}
            onClick={() => void setDefaultEffect("deny")}
          >
            {lt("收紧为默认拒绝")}
          </button>
          <button
            className="rounded border px-3 py-1.5 disabled:opacity-50"
            disabled={busy || !settings || settings.defaultEffect === "allow"}
            onClick={() => void setDefaultEffect("allow")}
          >
            {lt("退回默认放行")}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-muted-foreground">{lt("权限面（ACP 工具/目录限制是否真生效）：")}</span>
          {surface ? (
            surface.unenforced > 0 ? (
              <span className="text-red-600">
                {lt("报警")} {surface.unenforced} {lt("个会话未生效（总")} {surface.total}{lt("，已生效")} {surface.enforced}{lt("）")}
              </span>
            ) : (
              <span className="text-green-700">
                {lt("无报警（总")} {surface.total}{lt("，已生效")} {surface.enforced}{lt("，未观察")} {surface.unobserved}{lt("）")}
              </span>
            )
          ) : loading ? (
            <span className="text-muted-foreground">{lt("读取中…")}</span>
          ) : (
            <span className="text-amber-700">{lt("不可用（读取失败）")}</span>
          )}
        </div>
        {surface && surface.alarms.length > 0 && (
          <ul className="text-sm text-red-600 space-y-1">
            {surface.alarms.map((a) => (
              <li key={`${a.code}-${a.sessionId ?? "none"}`}>{a.code}{lt("：")}{a.message}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border p-4 space-y-3" data-testid="rbac-role-templates">
        <h2 className="font-medium">{lt("角色模板与看板门（dashboard / ability 资源授权）")}</h2>
        <p className="text-sm text-muted-foreground">
          {lt("角色模板决定看板查看、个人工作台编辑与团队模板发布；人类账号的个人编辑默认放行但仍受显式 deny 约束，发布团队模板默认拒绝并按 approver / admin 角色放行。")}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {roleTemplates.map((t) => (
            <div key={t.id} className="rounded border p-3 text-sm space-y-1" data-testid={`rbac-role-template-${t.id}`}>
              <div className="font-medium">{t.name || t.id} <span className="text-muted-foreground">({t.id})</span></div>
              <div className="text-muted-foreground">{lt(t.description || "")}</div>
              <div className="text-xs text-muted-foreground">{lt("动作：")}{(t.actions ?? []).join(", ")}</div>
              <div className="text-xs text-muted-foreground">{lt("资源：")}{(t.resources ?? []).join(", ")}</div>
              <div className="text-xs text-muted-foreground">{lt("组：")}{(t.groups ?? []).join(", ") || "—"}</div>
            </div>
          ))}
          {roleTemplates.length === 0 && <div className="text-sm text-muted-foreground">{loading ? lt("读取中…") : lt("无角色模板")}</div>}
        </div>
        <div className="text-sm">
          <span className="text-muted-foreground">{lt("显式角色绑定：")}{roleAssignments.length}</span>
          {roleAssignments.length > 0 && (
            <ul className="mt-1 space-y-1 text-xs">
              {roleAssignments.slice(0, 10).map((a) => (
                <li key={String(a.id)}>{a.principalKind}{lt("：")}{a.principalId} → {a.roleId}{a.scope ? ` (${a.scope})` : ""}</li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="rounded-lg border p-4 space-y-3">
        <h2 className="font-medium">{lt("新建策略")}</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-sm space-y-1">
            <span className="block text-muted-foreground">{lt("主体类型")}</span>
            <select
              className="w-full rounded border px-2 py-1.5 bg-transparent"
              value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value as typeof form.kind })}
            >
              {KINDS.map((k) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </select>
          </label>
          <label className="text-sm space-y-1">
            <span className="block text-muted-foreground">{lt("主体 id（* = 该类全部）")}</span>
            <input
              className="w-full rounded border px-2 py-1.5 bg-transparent"
              value={form.principalId}
              onChange={(e) => setForm({ ...form, principalId: e.target.value })}
              placeholder="email / agent id / team id"
            />
          </label>
          {form.kind === "role" && (
            <label className="text-sm space-y-1">
              <span className="block text-muted-foreground">{lt("团队 id（岗位声明只能是团队授权子集）")}</span>
              <input
                className="w-full rounded border px-2 py-1.5 bg-transparent"
                value={form.teamId}
                onChange={(e) => setForm({ ...form, teamId: e.target.value })}
                placeholder="legal"
              />
            </label>
          )}
          <label className="text-sm space-y-1">
            <span className="block text-muted-foreground">{lt("资源（* / 前缀:* / 精确）")}</span>
            <input
              className="w-full rounded border px-2 py-1.5 bg-transparent"
              value={form.resource}
              onChange={(e) => setForm({ ...form, resource: e.target.value })}
              placeholder="/api/tide/*"
            />
          </label>
          <label className="text-sm space-y-1">
            <span className="block text-muted-foreground">{lt("效果 / 档位")}</span>
            <div className="flex gap-2">
              <select
                className="w-full rounded border px-2 py-1.5 bg-transparent"
                value={form.effect}
                onChange={(e) => setForm({ ...form, effect: e.target.value as "allow" | "deny" })}
              >
                <option value="deny">deny</option>
                <option value="allow">allow</option>
              </select>
              <select
                className="w-full rounded border px-2 py-1.5 bg-transparent"
                value={form.mode}
                onChange={(e) => setForm({ ...form, mode: e.target.value as "shadow" | "enforce" })}
              >
                <option value="shadow">shadow</option>
                <option value="enforce">enforce</option>
              </select>
            </div>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-muted-foreground">{lt("动作")}</span>
          {ACTIONS.map((a) => (
            <label key={a} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={form.actions.includes(a)}
                onChange={(e) =>
                  setForm({
                    ...form,
                    actions: e.target.checked
                      ? [...form.actions, a]
                      : form.actions.filter((x) => x !== a),
                  })
                }
              />
              {a}
            </label>
          ))}
          <input
            className="ml-auto w-64 rounded border px-2 py-1.5 bg-transparent"
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
            placeholder={lt("备注（给下一个人看）")}
          />
          <button
            className="rounded bg-primary px-3 py-1.5 text-primary-foreground disabled:opacity-50"
            disabled={busy || form.actions.length === 0}
            onClick={() => void save()}
          >
            {lt("保存")}
          </button>
        </div>
        <label className="block text-sm space-y-1">
          <span className="block text-muted-foreground">
            条件（JSON，可选）· 例如 {"{"}"field":"args.amount","op":"lte","value":1000{"}"}；组合用 all / any / not
          </span>
          <textarea
            className="w-full rounded border px-2 py-1.5 bg-transparent font-mono text-xs"
            rows={3}
            value={form.conditions}
            onChange={(e) => setForm({ ...form, conditions: e.target.value })}
            placeholder='留空 = 无条件；非法条件会被服务端 400 拒收'
          />
        </label>
      </section>

      <section className="rounded-lg border p-4 space-y-3">
        <div className="space-y-1">
          <h2 className="font-medium">{lt("视图投影（同一策略：人类视图 vs Agent 视图）")}</h2>
          <p className="text-xs text-muted-foreground">
            {lt("人类视图列出全部资源并标 allowed；Agent 视图只返回被允许的「资源 × 动作」，每条入参 schema 来自资源动作定义。")}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="space-y-1">
            <span className="block text-muted-foreground">{lt("主体（kind:id）")}</span>
            <input
              className="w-56 rounded border px-2 py-1.5 bg-transparent"
              value={viewQuery.principal}
              onChange={(e) => setViewQuery({ ...viewQuery, principal: e.target.value })}
              placeholder="agent:legal-bot"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-muted-foreground">{lt("团队 id（可选）")}</span>
            <input
              className="w-32 rounded border px-2 py-1.5 bg-transparent"
              value={viewQuery.teamId}
              onChange={(e) => setViewQuery({ ...viewQuery, teamId: e.target.value })}
            />
          </label>
          <label className="space-y-1">
            <span className="block text-muted-foreground">{lt("岗位 id（可选）")}</span>
            <input
              className="w-32 rounded border px-2 py-1.5 bg-transparent"
              value={viewQuery.roleId}
              onChange={(e) => setViewQuery({ ...viewQuery, roleId: e.target.value })}
            />
          </label>
          <button className="rounded border px-3 py-1.5" disabled={busy || !viewQuery.principal.includes(":")} onClick={() => void loadProjection()}>
            {lt("看投影")}
          </button>
          {mcpCount !== null && <span className="text-muted-foreground">{lt("MCP 工具数：")}{mcpCount}</span>}
        </div>
        {projection ? (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{lt("Agent 能力视图（只有 R × A）")}</h3>
              {(projection.self?.resources ?? []).length === 0 && (
                <p className="text-sm text-muted-foreground">{lt("该主体当前没有被允许的资源动作。")}</p>
              )}
              {(projection.self?.resources ?? []).map((r) => (
                <div key={r.resource} className="rounded border p-2 text-sm">
                  <div className="font-mono text-xs">{r.resource}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {r.actions.map((a) => (
                      <span key={a.action} className="rounded bg-muted px-1.5 py-0.5 text-xs" title={a.schema ? JSON.stringify(a.schema) : ""}>
                        {a.action} · {a.label}
                        {a.conditional && (
                          <span className="ml-1 text-amber-700" title={JSON.stringify({ conditions: a.conditions, denyConditions: a.denyConditions })}>
                            · 条件
                          </span>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{lt("人类视图（资源与动作位全在，标 allowed）")}</h3>
              {(projection.host?.resources ?? []).map((r) => (
                <div key={r.resource} className="rounded border p-2 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs">{r.resource}</span>
                    <span className="text-xs text-muted-foreground">
                      {lt("可")} {r.actions.filter((a) => a.allowed).map((a) => a.action).join(",") || "—"}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {r.actions.map((a) => (
                      <span
                        key={a.action}
                        className={`rounded px-1.5 py-0.5 text-xs ${a.allowed ? (a.conditional ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-700") : "bg-muted text-muted-foreground"}`}
                        title={a.conditional ? JSON.stringify({ conditions: a.conditions, denyConditions: a.denyConditions }) : ""}
                      >
                        {a.action}{a.conditional ? " · 条件" : ""}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{lt("填一个主体后点「看投影」，这里按当前生效策略现算两份视图。")}</p>
        )}
      </section>

      <section className="rounded-lg border">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h2 className="font-medium">{lt("策略")}</h2>
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input type="checkbox" checked={includeRevoked} onChange={(e) => setIncludeRevoked(e.target.checked)} />
            {lt("含已撤销")}
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="px-4 py-2">{lt("主体")}</th>
                <th className="px-4 py-2">{lt("资源")}</th>
                <th className="px-4 py-2">{lt("动作")}</th>
                <th className="px-4 py-2">{lt("判定")}</th>
                <th className="px-4 py-2">{lt("档位")}</th>
                <th className="px-4 py-2">{lt("备注")}</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {policies.length === 0 && (
                <tr>
                  <td className="px-4 py-6 text-muted-foreground" colSpan={7}>
                    {loadOk
                      ? lt("还没有策略。所以现在每条请求都走默认档（放行），决策记录里记为 default-allow。")
                      : lt("策略暂不可用：上方读取失败，当前空表不代表没有策略。")}
                  </td>
                </tr>
              )}
              {policies.map((p) => (
                <tr key={p.id} className={`border-t ${p.revokedAt ? "opacity-50" : ""}`}>
                  <td className="px-4 py-2">{p.principal.kind}:{p.principal.id}</td>
                  <td className="px-4 py-2 font-mono text-xs">
                    {p.resource}
                    {p.conditions !== undefined && p.conditions !== null && (
                      <div className="mt-1 font-sans text-xs text-amber-700" title={JSON.stringify(p.conditions)}>
                        条件：{JSON.stringify(p.conditions)}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2">{p.actions.join(", ")}</td>
                  <td className={`px-4 py-2 ${p.effect === "deny" ? "text-red-600" : "text-emerald-600"}`}>{p.effect}</td>
                  <td className="px-4 py-2">
                    <button
                      className="underline decoration-dotted"
                      disabled={busy || Boolean(p.revokedAt)}
                      onClick={() => void toggleMode(p)}
                      title={lt("点一下切换 影子/强制")}
                    >
                      {p.mode}
                    </button>
                  </td>
                  <td className="px-4 py-2 text-muted-foreground">{p.note || "—"}</td>
                  <td className="px-4 py-2 text-right">
                    {!p.revokedAt && (
                      <button className="text-red-600 underline" disabled={busy} onClick={() => void revoke(p.id)}>
                        {lt("撤销")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h2 className="font-medium">{lt("决策记录")}</h2>
          <div className="flex items-center gap-2 text-sm">
            <input
              className="rounded border px-2 py-1 bg-transparent"
              placeholder={lt("按主体过滤（email / agent id）")}
              value={principalFilter}
              onChange={(e) => setPrincipalFilter(e.target.value)}
            />
            <button className="rounded border px-2 py-1" onClick={() => void load()}>{lt("刷新")}</button>
          </div>
        </div>
        <div className="overflow-x-auto max-h-[28rem]">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-background text-left text-muted-foreground">
              <tr>
                <th className="px-4 py-2">{lt("时间")}</th>
                <th className="px-4 py-2">{lt("主体")}</th>
                <th className="px-4 py-2">{lt("动作")}</th>
                <th className="px-4 py-2">{lt("资源")}</th>
                <th className="px-4 py-2">{lt("判定")}</th>
                <th className="px-4 py-2">{lt("原因")}</th>
              </tr>
            </thead>
            <tbody>
              {decisions.length === 0 && (
                <tr>
                  <td className="px-4 py-6 text-muted-foreground" colSpan={6}>
                    {decisionsOk
                      ? lt("还没有裁决记录。这里只显示真有请求经过闸之后的判定，不预置演示数据。")
                      : lt("裁决记录暂不可用：上方读取失败，当前空表不代表没有裁决。")}
                  </td>
                </tr>
              )}
              {decisions.map((d) => (
                <tr key={`${d.at}-${d.principalKind}-${d.principalId}-${d.action}-${d.resource}-${d.verdict}`} className="border-t">
                  <td className="px-4 py-2 whitespace-nowrap text-muted-foreground">{d.at?.slice(11, 19)}</td>
                  <td className="px-4 py-2">{d.principalKind}:{d.principalId}</td>
                  <td className="px-4 py-2">{d.action}</td>
                  <td className="px-4 py-2 font-mono text-xs">{d.resource}</td>
                  <td className={`px-4 py-2 ${verdictTone[d.verdict] ?? ""}`}>
                    {d.verdict}
                    {d.enforced ? lt(" · 已拦") : ""}
                  </td>
                  <td className="px-4 py-2 text-muted-foreground">{d.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
