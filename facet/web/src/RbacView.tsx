// ── 权限与决策（agent-rbac 的用户可见面）────────────────────────────────────
//
// 人在这里做三件事：看现在有哪些策略、看每一笔裁决、改/撤一条策略。
// 设计取舍：
//   · 「默认档」必须在页面上说清——没配策略就放行，这是收编期的既有事实，
//     藏着会让人误以为已经在管。所以顶部常显一句「当前默认：放行 / 影子档策略只记录」。
//   · 撤销是软删（revokedAt），列表默认只显示活的，勾「含已撤销」才看见历史。
//   · 预演只问不写：给一条候选策略/一个动作，回答「会怎么判」，不改任何状态。

import { useCallback, useEffect, useMemo, useState } from "react";

type Principal = { kind: string; id: string };
type Policy = {
  id: string;
  principal: Principal;
  resource: string;
  actions: string[];
  effect: "allow" | "deny";
  mode: "shadow" | "enforce";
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
const KINDS = ["user", "agent", "team", "service"] as const;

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
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({
    kind: "user" as (typeof KINDS)[number],
    principalId: "*",
    resource: "/api/*",
    actions: ["create", "update", "delete"] as string[],
    effect: "deny" as "allow" | "deny",
    mode: "shadow" as "shadow" | "enforce",
    note: "",
  });

  const load = useCallback(async () => {
    try {
      const [p, d] = await Promise.all([
        jfetch(`/api/rbac/policies${includeRevoked ? "?includeRevoked=1" : ""}`),
        jfetch(`/api/rbac/decisions?limit=100${principalFilter ? `&principal=${encodeURIComponent(principalFilter)}` : ""}`),
      ]);
      setPolicies(p?.policies ?? []);
      setDecisions(d?.decisions ?? []);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [includeRevoked, principalFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const live = useMemo(() => policies.filter((p) => !p.revokedAt), [policies]);
  const enforced = useMemo(() => live.filter((p) => p.mode === "enforce"), [live]);

  const save = async () => {
    setBusy(true);
    try {
      await jfetch("/api/rbac/policies", {
        method: "POST",
        body: JSON.stringify({
          principal: { kind: form.kind, id: form.principalId || "*" },
          resource: form.resource,
          actions: form.actions,
          effect: form.effect,
          mode: form.mode,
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
        <h1 className="text-2xl font-semibold">权限与决策</h1>
        <p className="text-sm text-muted-foreground">
          主体 × 动作 × 资源在一处裁决，每笔判定留同一条记录。当前默认档：<strong>放行</strong>
          ；策略默认影子档（只记录不拦截），改成强制档才开始真拦。
        </p>
        <div className="flex flex-wrap gap-4 text-sm">
          <span>活策略 <strong>{live.length}</strong></span>
          <span>强制档 <strong>{enforced.length}</strong></span>
          <span>影子档 <strong>{live.length - enforced.length}</strong></span>
        </div>
        {error && <p className="text-sm text-red-600">读面错误：{error}</p>}
      </header>

      <section className="rounded-lg border p-4 space-y-3">
        <h2 className="font-medium">新建策略</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-sm space-y-1">
            <span className="block text-muted-foreground">主体类型</span>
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
            <span className="block text-muted-foreground">主体 id（* = 该类全部）</span>
            <input
              className="w-full rounded border px-2 py-1.5 bg-transparent"
              value={form.principalId}
              onChange={(e) => setForm({ ...form, principalId: e.target.value })}
              placeholder="email / agent id / team id"
            />
          </label>
          <label className="text-sm space-y-1">
            <span className="block text-muted-foreground">资源（* / 前缀:* / 精确）</span>
            <input
              className="w-full rounded border px-2 py-1.5 bg-transparent"
              value={form.resource}
              onChange={(e) => setForm({ ...form, resource: e.target.value })}
              placeholder="/api/tide/*"
            />
          </label>
          <label className="text-sm space-y-1">
            <span className="block text-muted-foreground">效果 / 档位</span>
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
          <span className="text-muted-foreground">动作</span>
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
            placeholder="备注（给下一个人看）"
          />
          <button
            className="rounded bg-primary px-3 py-1.5 text-primary-foreground disabled:opacity-50"
            disabled={busy || form.actions.length === 0}
            onClick={() => void save()}
          >
            保存
          </button>
        </div>
      </section>

      <section className="rounded-lg border">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h2 className="font-medium">策略</h2>
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input type="checkbox" checked={includeRevoked} onChange={(e) => setIncludeRevoked(e.target.checked)} />
            含已撤销
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="px-4 py-2">主体</th>
                <th className="px-4 py-2">资源</th>
                <th className="px-4 py-2">动作</th>
                <th className="px-4 py-2">判定</th>
                <th className="px-4 py-2">档位</th>
                <th className="px-4 py-2">备注</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {policies.length === 0 && (
                <tr>
                  <td className="px-4 py-6 text-muted-foreground" colSpan={7}>
                    还没有策略。所以现在每条请求都走默认档（放行），决策记录里记为 default-allow。
                  </td>
                </tr>
              )}
              {policies.map((p) => (
                <tr key={p.id} className={`border-t ${p.revokedAt ? "opacity-50" : ""}`}>
                  <td className="px-4 py-2">{p.principal.kind}:{p.principal.id}</td>
                  <td className="px-4 py-2 font-mono text-xs">{p.resource}</td>
                  <td className="px-4 py-2">{p.actions.join(", ")}</td>
                  <td className={`px-4 py-2 ${p.effect === "deny" ? "text-red-600" : "text-emerald-600"}`}>{p.effect}</td>
                  <td className="px-4 py-2">
                    <button
                      className="underline decoration-dotted"
                      disabled={busy || Boolean(p.revokedAt)}
                      onClick={() => void toggleMode(p)}
                      title="点一下切换 影子/强制"
                    >
                      {p.mode}
                    </button>
                  </td>
                  <td className="px-4 py-2 text-muted-foreground">{p.note || "—"}</td>
                  <td className="px-4 py-2 text-right">
                    {!p.revokedAt && (
                      <button className="text-red-600 underline" disabled={busy} onClick={() => void revoke(p.id)}>
                        撤销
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
          <h2 className="font-medium">决策记录</h2>
          <div className="flex items-center gap-2 text-sm">
            <input
              className="rounded border px-2 py-1 bg-transparent"
              placeholder="按主体过滤（email / agent id）"
              value={principalFilter}
              onChange={(e) => setPrincipalFilter(e.target.value)}
            />
            <button className="rounded border px-2 py-1" onClick={() => void load()}>刷新</button>
          </div>
        </div>
        <div className="overflow-x-auto max-h-[28rem]">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-background text-left text-muted-foreground">
              <tr>
                <th className="px-4 py-2">时间</th>
                <th className="px-4 py-2">主体</th>
                <th className="px-4 py-2">动作</th>
                <th className="px-4 py-2">资源</th>
                <th className="px-4 py-2">判定</th>
                <th className="px-4 py-2">原因</th>
              </tr>
            </thead>
            <tbody>
              {decisions.length === 0 && (
                <tr>
                  <td className="px-4 py-6 text-muted-foreground" colSpan={6}>
                    还没有裁决记录。这里只显示真有请求经过闸之后的判定，不预置演示数据。
                  </td>
                </tr>
              )}
              {decisions.map((d, i) => (
                <tr key={`${d.at}-${i}`} className="border-t">
                  <td className="px-4 py-2 whitespace-nowrap text-muted-foreground">{d.at?.slice(11, 19)}</td>
                  <td className="px-4 py-2">{d.principalKind}:{d.principalId}</td>
                  <td className="px-4 py-2">{d.action}</td>
                  <td className="px-4 py-2 font-mono text-xs">{d.resource}</td>
                  <td className={`px-4 py-2 ${verdictTone[d.verdict] ?? ""}`}>
                    {d.verdict}
                    {d.enforced ? " · 已拦" : ""}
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
