import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@platform/core/shared/components/ui/button";
import { localizeAbilityDescription, localizeAbilityLabel } from "@platform/core/shared/lib/localizedContent";

type Ability = {
  id: string;
  label: string;
  label_en?: string;
  description?: string;
  description_en?: string;
  i18n?: Record<string, Record<string, string>> | null;
  domainIds?: string[];
};
type Dashboard = { key: string; title?: string; description?: string; kind?: string; href?: string };
type Workbench = {
  id: string; deskId: string; dashboardId: string; title: string;
  layout: { cols?: number; density?: string; [k: string]: unknown };
  selectedAbilities: string[]; dashboardRefs: string[]; version: number; updatedAt?: string;
};
type Version = { version: number; snapshot: Partial<Workbench>; createdBy?: string | null; createdAt?: string };
type Event = { id: number; eventType: string; actor?: string | null; createdAt?: string; detail?: Record<string, unknown> };
type Payload = {
  ok: boolean; error?: string; principal?: { id: string; groups: string[] };
  workbenches: Workbench[]; catalog: { abilities: Ability[]; abilitiesOmitted?: number; dashboards: Dashboard[]; dashboardsOmitted?: number };
  templates: Array<{ id: string; title: string; version: number; publishedBy?: string }>;
};

const DEFAULT_ID = "personal";

export function WorkbenchView() {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [cols, setCols] = useState(3);
  const [density, setDensity] = useState("comfortable");
  const [selected, setSelected] = useState<string[]>([]);
  const [refs, setRefs] = useState<string[]>([]);
  const [versions, setVersions] = useState<Version[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const current = useMemo(
    () => data?.workbenches?.find((w) => w.dashboardId === DEFAULT_ID) ?? null,
    [data],
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await fetch("/api/workbench", { credentials: "include" });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setError(j.error || `HTTP ${r.status}`);
        return;
      }
      setData(j);
      const wb = (j.workbenches ?? []).find((w: Workbench) => w.dashboardId === DEFAULT_ID);
      if (wb) {
        setTitle(wb.title || "");
        setCols(Number(wb.layout?.cols) || 3);
        setDensity(String(wb.layout?.density || "comfortable"));
        setSelected(wb.selectedAbilities ?? []);
        setRefs(wb.dashboardRefs ?? []);
      }
      const vr = await fetch(`/api/workbench/${DEFAULT_ID}/versions`, { credentials: "include" });
      const vj = await vr.json();
      if (vr.ok && vj.ok) { setVersions(vj.versions ?? []); setEvents(vj.events ?? []); }
    } catch (e) {
      setError(String((e as Error)?.message || e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const toggle = (arr: string[], set: (v: string[]) => void, id: string) => {
    set(arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]);
  };

  const save = async (): Promise<Workbench | null> => {
    setBusy(true); setNotice(null);
    try {
      const r = await fetch(`/api/workbench/${DEFAULT_ID}`, {
        method: "PUT", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title || "我的工作台",
          layout: { cols, density },
          selectedAbilities: selected,
          dashboardRefs: refs,
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) { setNotice(`保存失败：${j.error || r.status}`); return null; }
      setNotice(`已保存 v${j.workbench.version}`);
      await load();
      return j.workbench as Workbench;
    } catch (e) {
      setNotice(`保存失败：${String((e as Error)?.message || e)}`);
      return null;
    } finally { setBusy(false); }
  };

  const restore = async (version: number) => {
    setBusy(true); setNotice(null);
    try {
      const r = await fetch(`/api/workbench/${DEFAULT_ID}/restore`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) { setNotice(`恢复失败：${j.error || r.status}`); return; }
      setNotice(`已从 v${version} 恢复为 v${j.workbench.version}`);
      await load();
    } finally { setBusy(false); }
  };

  const publish = async () => {
    setBusy(true); setNotice(null);
    try {
      if (!current) { setNotice("请先保存个人工作台"); return; }
      const r = await fetch(`/api/workbench/${DEFAULT_ID}/publish`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId: DEFAULT_ID, title: title || "我的工作台" }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setNotice(j.error === "dashboard_publish_forbidden"
          ? "发布被 RBAC 拒绝：只有 approver/admin 可以发布团队模板"
          : `发布失败：${j.error || r.status}`);
        return;
      }
      setNotice(`已发布团队模板 v${j.template.version}`);
      await load();
    } finally { setBusy(false); }
  };

  if (error) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-10" data-testid="workbench-view">
        <h1 className="text-2xl font-semibold">我的工作台 · Personal workbench</h1>
        <p className="mt-3 text-sm text-muted-foreground" data-testid="workbench-error">
          {error === "Authentication required" ? "请先登录后再编辑个人工作台。" : `无法加载工作台：${error}`}
        </p>
      </main>
    );
  }
  if (!data) return <main className="mx-auto max-w-5xl px-4 py-10 text-sm text-muted-foreground" data-testid="workbench-loading">正在加载工作台…</main>;

  const abilities = data.catalog?.abilities ?? [];
  const dashboards = data.catalog?.dashboards ?? [];
  const q = query.trim().toLowerCase();
  const shownAbilities = q
    ? abilities.filter((a) => `${localizeAbilityLabel(a, locale)} ${localizeAbilityDescription(a, locale)} ${a.label} ${a.id}`.toLowerCase().includes(q))
    : abilities;

  return (
    <main className="mx-auto max-w-6xl px-4 py-8" data-testid="workbench-view">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">我的工作台 · Personal workbench</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {data.principal?.id} · 个人组合层：只保存对全局 Ability 与已授权看板的引用和布局，不复制能力、不改变全局 Ability 数量。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="#/abilities/board" className="text-xs text-primary no-underline hover:underline">能力总账 →</a>
          <a href="#/rbac" className="text-xs text-primary no-underline hover:underline">RBAC 授权门 →</a>
        </div>
      </div>

      {notice ? <div className="mt-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm" data-testid="workbench-notice">{notice}</div> : null}

      <section className="mt-6 grid gap-4 md:grid-cols-3">
        <div className="rounded-xl border border-border bg-background p-4">
          <div className="text-xs text-muted-foreground">当前版本</div>
          <div className="mt-1 text-2xl font-semibold" data-testid="workbench-version">v{current?.version ?? 0}</div>
          <div className="mt-1 text-xs text-muted-foreground">{current?.updatedAt ? `更新于 ${current.updatedAt}` : "尚未保存"}</div>
        </div>
        <div className="rounded-xl border border-border bg-background p-4">
          <div className="text-xs text-muted-foreground">可见 Ability（挂载门）</div>
          <div className="mt-1 text-2xl font-semibold" data-testid="workbench-abilities-count">{abilities.length}</div>
          <div className="mt-1 text-xs text-muted-foreground">被裁剪 {data.catalog?.abilitiesOmitted ?? 0} 个</div>
        </div>
        <div className="rounded-xl border border-border bg-background p-4">
          <div className="text-xs text-muted-foreground">可见看板（挂载门）</div>
          <div className="mt-1 text-2xl font-semibold" data-testid="workbench-dashboards-count">{dashboards.length}</div>
          <div className="mt-1 text-xs text-muted-foreground">被裁剪 {data.catalog?.dashboardsOmitted ?? 0} 个</div>
        </div>
      </section>

      <section className="mt-6 rounded-xl border border-border bg-background p-4">
        <h2 className="text-base font-semibold">布局与偏好</h2>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <label className="text-sm">
            <span className="text-muted-foreground">名称</span>
            <input
              data-testid="workbench-title"
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
              value={title} onChange={(e) => setTitle(e.target.value)} placeholder="我的工作台"
            />
          </label>
          <label className="text-sm">
            <span className="text-muted-foreground">列数</span>
            <select data-testid="workbench-cols" className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm" value={cols} onChange={(e) => setCols(Number(e.target.value))}>
              {[2, 3, 4].map((n) => <option key={n} value={n}>{n} 列</option>)}
            </select>
          </label>
          <label className="text-sm">
            <span className="text-muted-foreground">密度</span>
            <select data-testid="workbench-density" className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm" value={density} onChange={(e) => setDensity(e.target.value)}>
              <option value="comfortable">舒适</option>
              <option value="compact">紧凑</option>
            </select>
          </label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button data-testid="workbench-save" disabled={busy} onClick={() => { void save(); }}>保存个人工作台</Button>
          <Button variant="outline" data-testid="workbench-publish" disabled={busy} onClick={() => { void publish(); }}>发布为团队模板</Button>
        </div>
      </section>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-background p-4">
          <h2 className="text-base font-semibold">选择的 Ability</h2>
          <input
            className="mt-2 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
            placeholder="筛选 Ability…" value={query} onChange={(e) => setQuery(e.target.value)}
          />
          <div className="mt-3 max-h-80 space-y-1 overflow-auto pr-1" data-testid="workbench-abilities">
            {shownAbilities.map((a) => (
              <label key={a.id} className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-sm hover:bg-muted/50">
                <input type="checkbox" checked={selected.includes(a.id)} onChange={() => toggle(selected, setSelected, a.id)} />
                <span><span className="font-medium">{localizeAbilityLabel(a, locale)}</span> <span className="text-xs text-muted-foreground">{a.id}</span></span>
              </label>
            ))}
          </div>
          <div className="mt-2 text-xs text-muted-foreground">已选 {selected.length} 个</div>
        </section>

        <section className="rounded-xl border border-border bg-background p-4">
          <h2 className="text-base font-semibold">引用的看板</h2>
          <p className="mt-1 text-xs text-muted-foreground">仅列出当前身份通过挂载门后可见的看板；引用不等于执行权，每个 widget 执行仍单独裁决。</p>
          <div className="mt-3 max-h-80 space-y-1 overflow-auto pr-1" data-testid="workbench-dashboards">
            {dashboards.map((d) => (
              <label key={d.key} className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-sm hover:bg-muted/50">
                <input type="checkbox" checked={refs.includes(d.key)} onChange={() => toggle(refs, setRefs, d.key)} />
                <span><span className="font-medium">{d.title || d.key}</span> <span className="text-xs text-muted-foreground">{d.key}</span></span>
              </label>
            ))}
          </div>
          <div className="mt-2 text-xs text-muted-foreground">已引用 {refs.length} 个</div>
        </section>
      </div>

      <section className="mt-6 grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-border bg-background p-4">
          <h2 className="text-base font-semibold">版本历史</h2>
          <div className="mt-2 space-y-1 text-sm" data-testid="workbench-versions">
            {versions.length === 0 ? <div className="text-muted-foreground">暂无版本</div> : versions.map((v) => (
              <div key={v.version} className="flex items-center justify-between gap-2 border-b border-border/60 py-1 last:border-0">
                <span>v{v.version} · {v.createdAt ?? ""}</span>
                <button className="text-xs text-primary" disabled={busy || v.version === current?.version} onClick={() => { void restore(v.version); }}>恢复</button>
              </div>
            ))}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-background p-4">
          <h2 className="text-base font-semibold">事件与团队模板</h2>
          <div className="mt-2 text-sm" data-testid="workbench-templates">
            {data.templates?.length ? data.templates.map((tpl) => (
              <div key={tpl.id} className="flex items-center justify-between border-b border-border/60 py-1 last:border-0">
                <span>{tpl.title} <span className="text-xs text-muted-foreground">{tpl.id}</span></span>
                <span className="text-xs text-muted-foreground">v{tpl.version}</span>
              </div>
            )) : <div className="text-muted-foreground">暂无已发布团队模板</div>}
          </div>
          <div className="mt-3 text-xs text-muted-foreground">最近事件：{events.slice(0, 3).map((e) => e.eventType).join(" · ") || "—"}</div>
        </div>
      </section>
    </main>
  );
}
