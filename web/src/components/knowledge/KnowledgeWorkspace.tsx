// Knowledge wiki workspace (openspec: knowledge-wiki-okf).
//
// Wiki-first surface for the /knowledge route: concept list by space, a
// reader/editor, backlinks, trust badges, human review, lifecycle/freshness
// controls, and the health report. Document upload/list/collections stay in
// DocumentsPage below this panel.

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  createKnowledgePage,
  deleteKnowledgePage,
  getKnowledgeHealth,
  getKnowledgePage,
  linkKnowledgePages,
  renameKnowledgePage,
  getKnowledgeGraph,
  listKnowledgeComputations,
  exportKnowledgeBundle,
  importKnowledgeBundle,
  getLatestAttestation,
  runKnowledgeComputation,
  publishKnowledgePage,
  unpublishKnowledgePage,
  listKnowledgePages,
  listKnowledgeTypes,
  updateKnowledgePage,
  verifyKnowledgePage,
  type KnowledgeHealth,
  type KnowledgeGraph,
  type ComputationSpec,
  type KnowledgePage,
} from "@platform/core";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { showToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

const KnowledgeGraphView = lazy(() => import("./KnowledgeGraphView"));

const TRUST_LABEL: Record<string, string> = {
  "human-reviewed": "人审",
  "machine-confirmed": "机核",
  unverified: "未审",
};

const TRUST_CLASS: Record<string, string> = {
  "human-reviewed": "bg-success/15 text-success",
  "machine-confirmed": "bg-warning/15 text-warning",
  unverified: "bg-muted text-muted-foreground",
};

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  stable: "稳定",
  deprecated: "已弃用",
};

type KnowledgeDraft = {
  title?: string;
  description?: string;
  type?: string;
  status?: string;
  body?: string;
  stale_after?: string;
  superseded_by?: string;
};

function groupByType(pages: KnowledgePage[]) {
  const groups = new Map<string, KnowledgePage[]>();
  for (const p of pages) {
    const type = p.type || "Unknown";
    if (!groups.has(type)) groups.set(type, []);
    groups.get(type)!.push(p);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function groupBySpace(pages: KnowledgePage[]) {
  const groups = new Map<string, KnowledgePage[]>();
  for (const p of pages) {
    const space = p.id.includes("/") ? p.id.slice(0, p.id.lastIndexOf("/")) : "(根)";
    if (!groups.has(space)) groups.set(space, []);
    groups.get(space)!.push(p);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function KnowledgeWorkspace({ onConverse }: { onConverse?: (conceptId: string) => void }) {
  const [pages, setPages] = useState<KnowledgePage[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [selected, setSelected] = useState<KnowledgePage | null>(null);
  const [health, setHealth] = useState<KnowledgeHealth | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<KnowledgeDraft>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The rename flow asks one yes/no question ("keep a deprecated stub at the
  // old id?") — a themed ConfirmDialog instead of window.confirm (design
  // system forbids native dialogs). Confirm sets the ref, then the dialog's
  // own close handler runs the rename with that flag; cancel/Esc closes with
  // no flag, which the handler reads as "do not keep the stub".
  const [pendingRename, setPendingRename] = useState<{ from: string; to: string } | null>(null);
  const keepStubOnClose = useRef<boolean | null>(null);
  const [linkTarget, setLinkTarget] = useState("");
  const [onlyReview, setOnlyReview] = useState(false);
  const [view, setView] = useState<"list" | "graph" | "map">("list");
  const [graph, setGraph] = useState<KnowledgeGraph | null>(null);
  const [computationSpecs, setComputationSpecs] = useState<ComputationSpec[]>([]);
  const [computeInputs, setComputeInputs] = useState<Record<string, unknown>>({});
  const [computeResult, setComputeResult] = useState<Record<string, unknown> | null>(null);
  const [computeLatest, setComputeLatest] = useState<Record<string, unknown> | null>(null);
  const [computing, setComputing] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [creating, setCreating] = useState({ type: "Note", title: "", space: "notes" });

  const refresh = useCallback(async () => {
    try {
      const [list, h] = await Promise.all([listKnowledgePages(), getKnowledgeHealth()]);
      setPages(list);
      setHealth(h);
      setHealthError(null);
    } catch (err) {
      setHealthError((err as Error).message);
      showToast({ title: "知识库加载失败", description: (err as Error).message, severity: "error" });
    }
  }, []);

  useEffect(() => {
    void fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((me) => setIsAdmin(Array.isArray(me?.groups) && me.groups.includes("platform")))
      .catch(() => setIsAdmin(false));
    void listKnowledgeTypes().then(setTypes).catch(() => setTypes([]));
    void listKnowledgeComputations().then(setComputationSpecs).catch(() => setComputationSpecs([]));
  }, []);

  const doExport = useCallback(async () => {
    try {
      const blob = await exportKnowledgeBundle();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "knowledge-bundle.tar.gz";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast({ title: "导出失败", description: (err as Error).message, severity: "error" });
    }
  }, []);

  const doImport = useCallback(async (file: File) => {
    try {
      const report = await importKnowledgeBundle(file);
      if (report.ok) {
        showToast({ title: "导入完成", description: `新增 ${report.imported?.length ?? 0} · 跳过 ${report.skipped?.length ?? 0}`, severity: "success" });
        await refresh();
      } else {
        showToast({ title: "导入被拒绝", description: report.reason || "conflict", severity: "error" });
      }
    } catch (err) {
      showToast({ title: "导入失败", description: (err as Error).message, severity: "error" });
    }
  }, [refresh]);

  const groups = useMemo(() => groupBySpace(onlyReview ? pages.filter((p) => p.trust !== "human-reviewed") : pages), [pages, onlyReview]);

  const open = useCallback(async (id: string) => {
    window.history.replaceState({}, "", `${window.location.pathname}?page=${encodeURIComponent(id)}`);
    setBusy(true);
    try {
      const page = await getKnowledgePage(id);
      setSelected(page);
      setComputeResult(null);
      if (page.type === "Attested Computation") {
        void getLatestAttestation(page.id).then(setComputeLatest).catch(() => setComputeLatest(null));
      } else {
        setComputeLatest(null);
      }
      setDraft({
        title: page.title,
        description: page.description,
        type: page.type,
        status: page.status,
        body: page.body ?? "",
        stale_after: (page.frontmatter?.stale_after as string) || "",
        superseded_by: page.supersededBy ?? "",
      });
      setLinkTarget("");
    } catch (err) {
      showToast({ title: "打开失败", description: (err as Error).message, severity: "error" });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void refresh().then(() => {
      const id = new URLSearchParams(window.location.search).get("page");
      if (id) void open(id);
    });
  }, [refresh, open]);

  const save = useCallback(async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const updated = await updateKnowledgePage(selected.id, {
        title: draft.title,
        description: draft.description,
        type: draft.type,
        status: draft.status,
        body: draft.body,
        stale_after: draft.stale_after || "",
        superseded_by: draft.superseded_by || "",
      });
      setSelected(updated);
      showToast({ severity: "success", title: "已保存", description: `${updated.id} · ${TRUST_LABEL[updated.trust]}` });
      await refresh();
    } catch (err) {
      showToast({ title: "保存失败", description: (err as Error).message, severity: "error" });
    } finally {
      setBusy(false);
    }
  }, [selected, draft, refresh]);

  const review = useCallback(async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const updated = await verifyKnowledgePage(selected.id);
      setSelected(updated);
      showToast({ severity: "success", title: "已审核", description: `信任档：${TRUST_LABEL[updated.trust]}` });
      await refresh();
    } catch (err) {
      showToast({ title: "审核失败", description: (err as Error).message, severity: "error" });
    } finally {
      setBusy(false);
    }
  }, [selected, refresh]);

  const create = useCallback(async () => {
    if (!creating.title.trim()) return;
    setBusy(true);
    try {
      const page = await createKnowledgePage(creating);
      setCreating({ type: "Note", title: "", space: "notes" });
      await refresh();
      await open(page.id);
    } catch (err) {
      showToast({ title: "新建失败", description: (err as Error).message, severity: "error" });
    } finally {
      setBusy(false);
    }
  }, [creating, refresh, open]);

  const addLink = useCallback(async () => {
    if (!selected || !linkTarget.trim()) return;
    try {
      const updated = await linkKnowledgePages(selected.id, linkTarget.trim());
      setSelected(updated);
      setLinkTarget("");
      await refresh();
    } catch (err) {
      showToast({ title: "链接失败", description: (err as Error).message, severity: "error" });
    }
  }, [selected, linkTarget, refresh]);

  const remove = useCallback(async () => {
    if (!selected) return;
    try {
      await deleteKnowledgePage(selected.id);
      setSelected(null);
      await refresh();
    } catch (err) {
      showToast({ title: "删除失败", description: (err as Error).message, severity: "error" });
    }
  }, [selected, refresh]);

  const runComputation = useCallback(async () => {
    if (!selected) return;
    setComputing(true);
    try {
      const result = await runKnowledgeComputation(selected.id, computeInputs);
      setComputeResult(result);
      setComputeLatest((result as { receipt?: Record<string, unknown> }).receipt
        ? { verdict: result.verdict, computedAt: (result as { receipt?: { computed_at?: string } }).receipt?.computed_at }
        : { verdict: result.verdict, reason: result.reason });
      await refresh();
    } catch (err) {
      showToast({ title: "运行失败", description: (err as Error).message, severity: "error" });
    } finally {
      setComputing(false);
    }
  }, [selected, computeInputs, refresh]);
  const doRename = useCallback(
    async (from: string, to: string, keepStub: boolean) => {
      try {
        const renamed = await renameKnowledgePage(from, to, keepStub);
        setSelected(renamed);
        await refresh();
        await open(renamed.id);
      } catch (err) {
        showToast({ title: "改名失败", description: (err as Error).message, severity: "error" });
      }
    },
    [refresh, open],
  );

  const publish = useCallback(async () => {
    if (!selected) return;
    try {
      const page = await publishKnowledgePage(selected.id);
      showToast({ severity: "success", title: "已共享到团队", description: `${selected.id} · ${page.unchanged ? "未变化" : "已发布"}` });
      await refresh();
    } catch (err) {
      showToast({ title: "共享失败", description: (err as Error).message, severity: "error" });
    }
  }, [selected, refresh]);

  const unpublish = useCallback(async () => {
    if (!selected) return;
    try {
      await unpublishKnowledgePage(selected.id);
      showToast({ severity: "success", title: "已取消共享", description: selected.id });
      await refresh();
    } catch (err) {
      showToast({ title: "取消共享失败", description: (err as Error).message, severity: "error" });
    }
  }, [selected, refresh]);

  const rename = useCallback(async () => {
    if (!selected) return;
    const to = window.prompt("新的 concept id（不含 .md）", selected.id);
    if (!to || to === selected.id) return;
    setPendingRename({ from: selected.id, to });
  }, [selected]);

  const toggleGraph = useCallback(async () => {
    if (view === "graph") {
      setView("list");
      return;
    }
    try {
      setGraph(await getKnowledgeGraph());
      setView("graph");
    } catch (err) {
      showToast({ title: "图谱不可用，回到列表", description: (err as Error).message, severity: "error" });
      setView("list");
    }
  }, [view]);

  return (
    <Card className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">知识页 · OKF Wiki</h3>
          <p className="text-xs text-muted-foreground">
            Markdown 是真源；信任档由生成/审核事件现算，agent 改写会让人审失效。
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant={view === "map" ? "secondary" : "outline"} onClick={() => setView(view === "map" ? "list" : "map")}>
            地图
          </Button>
          <Button size="sm" variant={view === "graph" ? "secondary" : "outline"} onClick={toggleGraph}>
            图谱
          </Button>
          <Button size="sm" variant="outline" onClick={doExport}>导出</Button>
          <label className="inline-flex h-9 cursor-pointer items-center rounded-md border border-input bg-background px-3 text-sm hover:bg-accent">
            导入
            <input
              type="file"
              accept=".gz,application/gzip"
              className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = ""; }}
            />
          </label>
          <Button size="sm" variant="outline" onClick={refresh} disabled={busy}>
            刷新
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-[240px_1fr]">
        {/* list + create */}
        <div className="space-y-3">
          <div className="space-y-2 rounded border border-border p-2">
            <div className="grid grid-cols-2 gap-1">
              <select
                className="h-8 rounded border border-input bg-background px-2 text-xs"
                value={creating.type}
                onChange={(e) => setCreating((c) => ({ ...c, type: e.target.value }))}
              >
                {(types.length ? types : ["Note"]).map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
              <Input
                className="h-8 text-xs"
                placeholder="目录 space"
                value={creating.space}
                onChange={(e) => setCreating((c) => ({ ...c, space: e.target.value }))}
              />
            </div>
            <Input
              className="h-8 text-xs"
              placeholder="新页标题"
              value={creating.title}
              onChange={(e) => setCreating((c) => ({ ...c, title: e.target.value }))}
              onKeyDown={(e) => { if (e.key === "Enter") void create(); }}
            />
            <Button size="sm" className="w-full" onClick={create} disabled={busy || !creating.title.trim()}>
              新建页
            </Button>
          </div>

          {view === "map" && (
            <div className="max-h-[420px] overflow-auto space-y-3 rounded border border-border p-2">
              {groups.map(([space, list]) => (
                <div key={space}>
                  <div className="px-1 pb-1 text-[11px] font-medium">{space}</div>
                  {groupByType(list).map(([type, items]) => (
                    <div key={`${space}:${type}`} className="mb-1">
                      <div className="px-1 text-xs text-muted-foreground">{type}</div>
                      <div className="flex flex-wrap gap-1">
                        {items.map((p) => (
                          <button key={p.id} className="rounded bg-muted px-2 py-1 text-xs hover:underline" onClick={() => open(p.id)}>
                            {p.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {view === "graph" && graph && (
            <Suspense fallback={<div className="rounded border border-border p-4 text-xs text-muted-foreground">图谱加载中…</div>}>
              <KnowledgeGraphView graph={graph} onOpen={open} />
            </Suspense>
          )}

          <label className="flex items-center gap-2 px-1 text-[11px] text-muted-foreground">
            <input type="checkbox" checked={onlyReview} onChange={(e) => setOnlyReview(e.target.checked)} />
            只看待审核（{pages.filter((p) => p.trust !== "human-reviewed").length}）
          </label>
          {view === "list" && (
          <div className="max-h-[420px] overflow-auto space-y-3">
            {groups.map(([space, list]) => (
              <div key={space}>
                <div className="px-1 pb-1 text-[11px] font-medium text-muted-foreground">{space}</div>
                <div className="space-y-0.5">
                  {list.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => open(p.id)}
                      className={cn(
                        "w-full rounded px-2 py-1 text-left text-xs hover:bg-muted",
                        selected?.id === p.id && "bg-muted",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate">{p.title}</span>
                        <span className={cn("rounded px-1 py-1 text-xs", TRUST_CLASS[p.trust])}>
                          {TRUST_LABEL[p.trust]}
                        </span>
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {p.type} · {STATUS_LABEL[p.status] || p.status}{p.stale ? " · 过期" : ""}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {!pages.length && <p className="px-1 text-xs text-muted-foreground">还没有知识页。</p>}
          </div>
          )}

          {healthError && (
            <div className="rounded border border-destructive/40 p-2 text-[11px] text-destructive">
              健康度不可用：{healthError}（知识页读取可能仍可用）
            </div>
          )}
          {health && (
            <div className="rounded border border-border p-2 text-[11px]">
              <div className="font-medium">健康度</div>
              <div className="text-muted-foreground">
                {health.conceptCount} 页 · {health.errorCount} 错误 · {health.warningCount} 警告
              </div>
              <div className="mt-1 max-h-32 overflow-auto space-y-0.5">
                {health.diagnostics.slice(0, 12).map((d) => (
                  <button
                    key={`${d.rel}:${d.ruleId}:${d.message}`}
                    className={cn(
                      "block w-full truncate text-left hover:underline",
                      d.severity === "error" ? "text-destructive" : "text-muted-foreground",
                    )}
                    onClick={() => open(d.rel.replace(/\.md$/, ""))}
                  >
                    {d.ruleId}: {d.rel}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* reader / editor */}
        <div className="space-y-3">
          {!selected ? (
            <div className="rounded border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              选择或新建一个知识页。
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn("rounded px-2 py-1 text-xs", TRUST_CLASS[selected.trust])}>
                  {TRUST_LABEL[selected.trust]}
                </span>
                <span className="text-xs text-muted-foreground">
                  {selected.generatedBy ? `生成 ${selected.generatedBy}` : ""}
                  {selected.verifiedBy ? ` · 审核 ${selected.verifiedBy}` : ""}
                  {selected.stale ? " · 已过期" : ""}
                </span>
                <div className="ml-auto flex gap-2">
                  <Button size="sm" onClick={save} disabled={busy}>保存</Button>
                  <Button size="sm" variant="secondary" onClick={review} disabled={busy}>审核通过</Button>
                  <Button size="sm" variant="outline" onClick={rename} disabled={busy}>改名</Button>
                  {selected.scope !== "team" ? (
                    <Button size="sm" variant="outline" onClick={publish} disabled={busy}>共享到团队</Button>
                  ) : isAdmin ? (
                    <Button size="sm" variant="ghost" onClick={unpublish} disabled={busy}>取消共享</Button>
                  ) : null}
                  {onConverse && (
                    <Button size="sm" variant="secondary" onClick={() => onConverse(selected.id)} disabled={busy}>开启对话</Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)} disabled={busy}>删除</Button>
                </div>
              </div>

              {selected.type === "Attested Computation" && (
                <div className="space-y-2 rounded border border-border p-2 text-xs">
                  <div className="font-medium">可复核计算</div>
                  <div className="text-muted-foreground">
                    runtime={String(selected.frontmatter?.runtime ?? "—")} · computation=
                    {String(selected.frontmatter?.computation ?? "—")}
                    {computeLatest?.verdict ? ` · 最近=${String(computeLatest.verdict)}` : ""}
                    {computeLatest?.computedAt ? ` @ ${String(computeLatest.computedAt)}` : ""}
                  </div>
                  {(() => {
                    const spec = computationSpecs.find((s) => s.id === selected.frontmatter?.computation);
                    if (!spec) return <div className="text-destructive">计算 id 不在注册表中</div>;
                    return (
                      <div className="flex flex-wrap items-end gap-2">
                        {Object.entries(spec.params).map(([name, def]) => (
                          <label key={name} className="flex flex-col gap-1">
                            <span className="text-[11px] text-muted-foreground">{name} ({def.type})</span>
                            {def.type === "enum" ? (
                              <select
                                className="h-8 rounded border border-input bg-background px-2"
                                value={String(computeInputs[name] ?? "")}
                                onChange={(e) => setComputeInputs((v) => ({ ...v, [name]: e.target.value }))}
                              >
                                <option value="">选择…</option>
                                {(def.values || []).map((v) => <option key={v} value={v}>{v}</option>)}
                              </select>
                            ) : (
                              <Input
                                className="h-8 w-40"
                                type={def.type === "number" ? "number" : "text"}
                                value={String(computeInputs[name] ?? "")}
                                onChange={(e) => setComputeInputs((v) => ({
                                  ...v,
                                  [name]: def.type === "number" ? Number(e.target.value) : e.target.value,
                                }))}
                              />
                            )}
                          </label>
                        ))}
                        <Button size="sm" onClick={runComputation} disabled={computing}>运行并核验</Button>
                      </div>
                    );
                  })()}
                  {computeResult && (
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2">
                      {JSON.stringify({
                        verdict: computeResult.verdict,
                        reason: computeResult.reason,
                        result: (computeResult.receipt as { result?: unknown } | undefined)?.result,
                        digest: (computeResult.receipt as { digest?: string } | undefined)?.digest,
                      }, null, 2)}
                    </pre>
                  )}
                </div>
              )}

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label>标题</Label>
                  <Input value={draft.title ?? ""} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} />
                </div>
                <div className="space-y-1">
                  <Label>类型</Label>
                  <select
                    className="h-9 w-full rounded border border-input bg-background px-2 text-sm"
                    value={draft.type ?? "Note"}
                    onChange={(e) => setDraft((d) => ({ ...d, type: e.target.value }))}
                  >
                    {(types.length ? types : ["Note"]).map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label>状态</Label>
                  <select
                    className="h-9 w-full rounded border border-input bg-background px-2 text-sm"
                    value={draft.status ?? "draft"}
                    onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
                  >
                    <option value="draft">draft</option>
                    <option value="stable">stable</option>
                    <option value="deprecated">deprecated</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <Label>过期时刻 (stale_after)</Label>
                  <Input
                    value={draft.stale_after ?? ""}
                    placeholder="2027-03-01T00:00:00Z"
                    onChange={(e) => setDraft((d) => ({ ...d, stale_after: e.target.value }))}
                  />
                </div>
                {(draft.status === "deprecated" || draft.superseded_by) && (
                  <div className="space-y-1 sm:col-span-2">
                    <Label>替代页 (superseded_by)</Label>
                    <Input
                      value={draft.superseded_by ?? ""}
                      placeholder="/decisions/refund-v2.md"
                      onChange={(e) => setDraft((d) => ({ ...d, superseded_by: e.target.value }))}
                    />
                  </div>
                )}
                <div className="space-y-1 sm:col-span-2">
                  <Label>描述</Label>
                  <Input value={draft.description ?? ""} onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} />
                </div>
              </div>

              <div className="grid gap-2 lg:grid-cols-2">
                <div className="space-y-1">
                  <Label>正文（Markdown，链接写 [文字](/path.md)）</Label>
                  <Textarea
                    className="min-h-[280px] font-mono text-xs"
                    value={draft.body ?? ""}
                    onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
                  />
                </div>
                <div className="space-y-1">
                  <Label>预览</Label>
                  <div className="prose prose-sm dark:prose-invert max-w-none min-h-[280px] overflow-auto rounded border border-border p-3 text-sm">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        a: ({ href, children }: { href?: string; children?: ReactNode }) => {
                          const raw = href || "";
                          if (!/\.md$/i.test(raw)) {
                            return <a href={raw} target="_blank" rel="noreferrer">{children}</a>;
                          }
                          const id = raw.replace(/^\.?\/?/, "").replace(/\.md$/i, "");
                          if (!pages.some((p) => p.id === id)) {
                            return (
                              <button
                                type="button"
                                className="text-destructive underline decoration-dotted"
                                title="该页尚未创建"
                                onClick={async () => {
                                  const page = await createKnowledgePage({ id, type: "Note", title: id.split("/").pop() || id });
                                  await refresh();
                                  await open(page.id);
                                }}
                              >
                                {children}
                              </button>
                            );
                          }
                          return (
                            <button type="button" className="text-primary underline" onClick={() => open(id)}>
                              {children}
                            </button>
                          );
                        },
                      }}
                    >{draft.body ?? ""}</ReactMarkdown>
                  </div>
                </div>
              </div>

              <div className="space-y-2 rounded border border-border p-2 text-xs">
                <div className="font-medium">反向链接</div>
                <div className="flex flex-wrap gap-1">
                  {(selected.backlinks || []).map((b) => (
                    <button key={b.fromId} className="rounded bg-muted px-2 py-1 hover:underline" onClick={() => open(b.fromId)}>
                      {b.title || b.fromId}
                    </button>
                  ))}
                  {!(selected.backlinks || []).length && <span className="text-muted-foreground">无</span>}
                </div>
                <div className="flex gap-2">
                  <Input
                    className="h-8 text-xs"
                    list="knowledge-page-ids"
                    placeholder="链接到 concept id，例如 decisions/refund"
                    value={linkTarget}
                    onChange={(e) => setLinkTarget(e.target.value)}
                  />
                  <datalist id="knowledge-page-ids">
                    {pages.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </datalist>
                  <Button size="sm" variant="outline" onClick={addLink} disabled={!linkTarget.trim()}>加链接</Button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="删除知识页"
        description={selected ? `删除 ${selected.id}？文件会从 bundle 中移除。` : ""}
        confirmLabel="删除"
        cancelLabel="取消"
        variant="danger"
        onConfirm={() => {
          setConfirmDelete(false);
          void remove();
        }}
      />
      <ConfirmDialog
        open={pendingRename != null}
        onOpenChange={(next) => {
          if (next || !pendingRename) return;
          const keep = keepStubOnClose.current === true;
          keepStubOnClose.current = null;
          const { from, to } = pendingRename;
          setPendingRename(null);
          void doRename(from, to, keep);
        }}
        title="在旧 id 保留跳转页？"
        description={pendingRename ? `旧 id「${pendingRename.from}」将保留一个 deprecated 跳转页。` : ""}
        confirmLabel="保留"
        cancelLabel="不保留"
        onConfirm={() => {
          keepStubOnClose.current = true;
        }}
      />
    </Card>
  );
}
