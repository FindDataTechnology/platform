// web/src/pages/OfficeDocsPage.tsx
//
// Office 文档页面（openspec: ai-editable-office-docs 6.x 的人工可验面）。
//
// 目的：让"AI 改 → 人审 → 落库/导出"这条链在浏览器里点得出来，而不是只能靠 API。
// 渲染与编辑都复用 components/office 下的组件：页面只负责取数、串联、展示状态。

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { usePromptDialog } from "@/components/ui/prompt-dialog";
import { DocOutline, type DocModel } from "@/components/office/DocOutline";
import { SheetReadonly, type SheetModel } from "@/components/office/SheetReadonly";
import { type DeckModel } from "@/components/office/DeckReadonly";
import { DeckEditor } from "@/components/office/DeckEditor";

type Kind = "sheet" | "doc" | "deck";

interface DocMeta {
  id: string;
  kind: Kind;
  title: string;
  rev: number;
  updatedAt: number;
}

interface DocDetail extends DocMeta {
  model: SheetModel | DocModel | DeckModel;
}

async function jcall<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error((json as { error?: string })?.error || `${res.status}`);
  return json as T;
}

const EMPTY: Record<Kind, () => SheetModel | DocModel | DeckModel> = {
  sheet: () => ({ kind: "sheet", sheets: [{ name: "Sheet1", cells: {} }] }),
  doc: () => ({ kind: "doc", blocks: [] }),
  deck: () => ({ kind: "deck", slides: [] }),
};

export function OfficeDocsPage() {
  const { prompt: promptDialog, dialog: promptDialogEl } = usePromptDialog();
  const [docs, setDocs] = useState<DocMeta[]>([]);
  const [active, setActive] = useState<DocDetail | null>(null);
  const [proposal, setProposal] = useState<{ id: string; summary: string[]; previewModel: unknown; stale: boolean } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await jcall<{ documents: DocMeta[] }>("GET", "/api/office/docs");
      setDocs(r.documents || []);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openDoc = async (id: string) => {
    setErr(null);
    setProposal(null);
    try {
      const r = await jcall<{ document: DocDetail }>("GET", `/api/office/docs/${encodeURIComponent(id)}`);
      setActive(r.document);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const createDoc = async (kind: Kind) => {
    setErr(null);
    try {
      const title = await promptDialog({
        title: "文档标题",
        defaultValue: kind === "sheet" ? "新表格" : kind === "doc" ? "新文档" : "新演示",
      });
      if (title === null) return;
      const r = await jcall<{ document: DocMeta }>("POST", "/api/office/docs", { kind, title, model: EMPTY[kind]() });
      await load();
      await openDoc(r.document.id);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  // AI 演示：给当前文档提一个改动（真实场景由 agent 调同一接口）
  const aiPropose = async () => {
    if (!active) return;
    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      const ops = demoOps(active.kind);
      const r = await jcall<{ proposal: { id: string; summary: string[]; previewModel: unknown; stale: boolean } }>(
        "POST",
        `/api/office/docs/${encodeURIComponent(active.id)}/propose`,
        { operations: ops, by: "ai" },
      );
      setProposal(r.proposal);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const decide = async (approve: boolean) => {
    if (!proposal) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await jcall<{ approved: boolean; rev: number }>(
        "POST",
        `/api/office/proposals/${encodeURIComponent(proposal.id)}/decide`,
        { approve },
      );
      setMsg(approve ? `已批准，文档 rev=${r.rev}` : "已拒绝，文档未改动");
      setProposal(null);
      await openDoc(active!.id);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** 人在幻灯片里拖动/改字 → 直接落库（人改不需要 AI 提案那套审批）。 */
  const saveDeck = useCallback(async (next: DeckModel) => {
    if (!active) return;
    try {
      const r = await jcall<{ rev: number }>("POST", `/api/office/docs/${encodeURIComponent(active.id)}/replace`, { model: next });
      setActive((cur) => (cur ? { ...cur, model: next, rev: r.rev } : cur));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [active]);

  const exportDoc = async () => {
    if (!active) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/office/docs/${encodeURIComponent(active.id)}/export`, { method: "POST" });
      if (res.status === 501) {
        const b = await res.json().catch(() => ({}));
        setErr(`导出未接通：${(b as { error?: string }).error || "依赖未安装"}`);
        return;
      }
      if (!res.ok) throw new Error(`${res.status}`);
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("json")) {
        setMsg(`导出描述已生成（${(await res.json()) as Record<string, unknown>} → 交给库打包）`);
      } else {
        const blob = await res.blob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `${active.id}.xlsx`;
        a.click();
        URL.revokeObjectURL(a.href);
        setMsg("已下载 .xlsx");
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-6" data-testid="office-docs-page">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Office 文档</h1>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void createDoc("sheet")} data-testid="office-new-sheet">新建表格</Button>
          <Button size="sm" variant="outline" onClick={() => void createDoc("doc")} data-testid="office-new-doc">新建文档</Button>
          <Button size="sm" variant="outline" onClick={() => void createDoc("deck")} data-testid="office-new-deck">新建演示</Button>
        </div>
      </div>

      {err && <div className="mt-3 rounded border border-status-failed/40 bg-status-failed/5 px-3 py-2 text-sm" data-testid="office-error">{err}</div>}
      {msg && <div className="mt-3 rounded border border-border bg-muted/40 px-3 py-2 text-sm" data-testid="office-msg">{msg}</div>}

      <div className="mt-4 grid grid-cols-[220px_1fr] gap-4">
        <aside className="space-y-1">
          {docs.length === 0 && <p className="text-sm text-muted-foreground">还没有文档</p>}
          {docs.map((d) => (
            <Button variant="bare"
              key={d.id}
              type="button"
              onClick={() => void openDoc(d.id)}
              className={`w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted ${active?.id === d.id ? "bg-muted font-medium" : ""}`}
              data-testid={`office-doc-${d.id}`}
            >
              <div className="truncate">{d.title}</div>
              <div className="text-xs text-muted-foreground">{d.kind} · rev {d.rev}</div>
            </Button>
          ))}
        </aside>

        <section className="min-w-0">
          {!active ? (
            <p className="text-sm text-muted-foreground">从左侧选一个文档，或新建一个。</p>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{active.title}</span>
                <span className="text-xs text-muted-foreground">rev {active.rev}</span>
                <div className="ml-auto flex gap-2">
                  <Button size="sm" onClick={() => void aiPropose()} disabled={busy} data-testid="office-ai-propose">
                    AI 提改动
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void exportDoc()} disabled={busy} data-testid="office-export">
                    导出
                  </Button>
                </div>
              </div>

              {proposal && (
                <div className="rounded border border-border bg-muted/30 px-3 py-2" data-testid="office-proposal">
                  <div className="text-sm font-medium">AI 提议的改动</div>
                  <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
                    {proposal.summary.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                  {proposal.stale && <div className="mt-1 text-xs text-status-warn">文档在你审查前已变动，批准时会按最新版本重放</div>}
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" onClick={() => void decide(true)} disabled={busy} data-testid="office-approve">批准</Button>
                    <Button size="sm" variant="outline" onClick={() => void decide(false)} disabled={busy} data-testid="office-reject">拒绝</Button>
                  </div>
                </div>
              )}

              <div className="rounded border border-border/60 p-3">
                {active.kind === "sheet" && <SheetReadonly model={active.model as SheetModel} />}
                {active.kind === "doc" && <DocOutline model={active.model as DocModel} />}
                {active.kind === "deck" && (
                  <DeckEditor
                    model={active.model as DeckModel}
                    onChange={(next) => void saveDeck(next)}
                  />
                )}
              </div>
            </div>
          )}
        </section>
      </div>
      {promptDialogEl}
    </div>
  );
}

/** 按类型给一个能立刻看懂的演示改动（真实场景由 agent 按用户意图生成操作集）。 */
function demoOps(kind: Kind) {
  if (kind === "sheet") {
    return [
      { op: "set_cell", cell: "A1", value: "品名" },
      { op: "set_cell", cell: "B1", value: "单价" },
      { op: "set_cell", cell: "A2", value: "矿泉水" },
      { op: "set_cell", cell: "B2", value: 128 },
      { op: "set_cell", cell: "B3", formula: "B2*2" },
    ];
  }
  if (kind === "doc") {
    return [
      { op: "insert_block", at: 0, text: "AI 生成的标题", style: "heading-1" },
      { op: "insert_block", at: 1, text: "这是一段 AI 起草的正文，请你审阅。" },
    ];
  }
  return [
    { op: "add_slide", elements: [{ type: "text", text: "AI 生成的第一页", x: 1, y: 1, w: 8, h: 1.5 }] },
  ];
}