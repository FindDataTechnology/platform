// facet-acp-conversation-surface 1.2 — the tool trail, in the Orca/Hermes
// runtime form. ONE collapsible trail per tool call (or per workflow
// run/member): collapsed shows name + status + duration, expanded shows the
// argument summary and result. Nested subtasks are already linked by the
// model's parentId, so the tree assembles here without re-reading the log.
//
// Uses native <details> for the collapse: accessible (no JS toggle, no
// focus trap to hand-roll) and the only state the trail needs.

import { ChevronRight } from "lucide-react";
import { lt } from "./local-i18n";
import type { ToolTrailBlock } from "./conversation-model";

export interface DiffRow {
  id: string;
  kind: "same" | "add" | "del";
  text: string;
}

/** Line-level LCS diff (bounded) for ACP tool diff content; falls back to
 *  delete-all/add-all for very large files rather than freezing the UI. */
export function buildDiffRows(oldText: string, newText: string): DiffRow[] {
  const a = String(oldText ?? "").split("\n");
  const b = String(newText ?? "").split("\n");
  if ((a.length === 1 && a[0] === "") && (b.length === 1 && b[0] === "")) return [];
  let seq = 0;
  const row = (kind: DiffRow["kind"], text: string): DiffRow => ({ id: `r${seq++}`, kind, text });
  if (a.length > 400 || b.length > 400 || a.length * b.length > 80_000) {
    return [...a.map((text) => row("del", text)), ...b.map((text) => row("add", text))];
  }
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      rows.push(row("same", a[i]));
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rows.push(row("del", a[i]));
      i += 1;
    } else {
      rows.push(row("add", b[j]));
      j += 1;
    }
  }
  while (i < a.length) rows.push(row("del", a[i++]));
  while (j < b.length) rows.push(row("add", b[j++]));
  return rows;
}

function DiffBlock({ diff }: { diff: { path: string; oldText?: string; newText?: string } }) {
  const rows = buildDiffRows(diff.oldText ?? "", diff.newText ?? "");
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind === "add") added += 1;
    else if (row.kind === "del") removed += 1;
  }
  return (
    <div className="mt-1.5 overflow-hidden rounded-md border border-border/70" data-testid="tool-diff">
      <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/40 px-2 py-1 text-[11px]">
        <span className="truncate font-mono text-foreground" title={diff.path}>{diff.path || lt("(未命名文件)")}</span>
        <span className="shrink-0 tabular-nums text-[10px]">
          <span className="text-emerald-600">+{added}</span> <span className="text-destructive">-{removed}</span>
        </span>
      </div>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">
        {rows.map((row) => (
          <div
            key={row.id}
            className={
              row.kind === "add"
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : row.kind === "del"
                  ? "bg-destructive/10 text-destructive"
                  : "text-muted-foreground"
            }
            data-diff-kind={row.kind}
          >
            <span className="select-none px-1.5 opacity-70">{row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}</span>
            {row.text || " "}
          </div>
        ))}
      </pre>
    </div>
  );
}

const STATUS_LABEL: Record<ToolTrailBlock["status"], string> = {
  running: "运行中",
  ok: "完成",
  error: "失败",
};

const STATUS_CLASS: Record<ToolTrailBlock["status"], string> = {
  running: "text-muted-foreground",
  ok: "text-emerald-600",
  error: "text-destructive",
};

function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const tenths = Math.round(ms / 100);
  // Carry before printing minutes: 59.95s used to render "0m60s".
  if (tenths < 600) return `${tenths / 10}s`;
  const seconds = Math.round(tenths / 10);
  // shortcut: past an hour still renders as minutes (e.g. "90m0s"); trails are short.
  return `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

export interface ToolTrailProps {
  /** One trail block. */
  block: ToolTrailBlock;
  /** Its direct children (nested runs/members), gathered by the caller. */
  children?: TrailNode[];
  /** Root trail starts at 0; a member nests by one. */
  depth?: number;
}

export function ToolTrail({ block, children = [], depth = 0 }: ToolTrailProps) {
  return (
    <div className="flex flex-col" data-kind="toolTrail" data-depth={depth}>
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/50">
          <ChevronRight className="h-3 w-3 shrink-0 transition-transform group-open:rotate-90" aria-hidden />
          <span className="font-mono text-xs text-foreground">{block.name}</span>
          <span className={`shrink-0 ${STATUS_CLASS[block.status]}`}>{lt(STATUS_LABEL[block.status])}</span>
          {block.durationMs !== undefined && <span className="tabular-nums">{formatDuration(block.durationMs)}</span>}
        </summary>

        <div className="ml-4 border-l border-border pl-2">
          {block.rawInputText ? (
            <div className="mt-1" data-testid="tool-args-full">
              <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{lt("参数")}</div>
              <pre className="mt-0.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 px-1.5 py-1 font-mono text-[11px] text-muted-foreground">
                {block.rawInputText}
              </pre>
            </div>
          ) : block.argsSummary !== "" ? (
            <p className="mt-0.5 break-words font-mono text-[11px] text-muted-foreground">{block.argsSummary}</p>
          ) : null}
          {block.diffs && block.diffs.length > 0
            ? block.diffs.map((diff) => (
                <DiffBlock
                  key={`${diff.path}:${diff.oldText?.length ?? 0}:${diff.newText?.length ?? 0}`}
                  diff={diff}
                />
              ))
            : null}
          {block.resultFull ? (
            <div className="mt-1" data-testid="tool-result-full">
              <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{lt("输出")}</div>
              <pre className="mt-0.5 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 px-1.5 py-1 text-[11px]">
                {block.resultFull}
              </pre>
            </div>
          ) : block.resultSummary !== undefined ? (
            <p className="mt-0.5 break-words text-[11px]">{block.resultSummary}</p>
          ) : null}
          {children.length > 0 && (
            <div className="mt-1 flex flex-col gap-1">
              {children.map((child) => (
                <ToolTrail key={child.block.id} block={child.block} depth={depth + 1}>
                  {child.children}
                </ToolTrail>
              ))}
            </div>
          )}
        </div>
      </details>
    </div>
  );
}

/** A trail with its direct children, resolved once from a flat block list. */
export interface TrailNode {
  block: ToolTrailBlock;
  children: TrailNode[];
}

/** Build the trail tree: roots carry their direct children, so a flat
 *  model block list renders as nesting without re-deriving parent links.
 *  A node whose parent is not in the list (a sliced turn, a truncated log)
 *  draws as a root — a trail never vanishes because its parent is missing.
 *  A malformed chain that loops back on itself is promoted to root the same
 *  way: a trail must not vanish into a cycle either (silence is the worse
 *  failure), and the visitor must never walk a loop. */
export function trailTree(blocks: readonly ToolTrailBlock[]): TrailNode[] {
  const byId = new Map<string, TrailNode>();
  for (const block of blocks) if (!byId.has(block.id)) byId.set(block.id, { block, children: [] });
  const parentOf = (id: string): string | undefined => {
    const parentId = byId.get(id)?.block.parentId;
    return parentId !== undefined && parentId !== id && byId.has(parentId) ? parentId : undefined;
  };
  // For each node: does its parent chain end at a root? A walk stops at the
  // first node already decided, so the whole build stays linear.
  const reachesRoot = new Map<string, boolean>();
  const walk = (start: string): boolean => {
    const chain: string[] = [];
    const onChain = new Set<string>();
    let cur: string | undefined = start;
    let result: boolean;
    for (;;) {
      if (cur === undefined) {
        result = true;
        break;
      }
      const decided = reachesRoot.get(cur);
      if (decided !== undefined) {
        result = decided;
        break;
      }
      if (onChain.has(cur)) {
        result = false; // the chain loops: nobody on it reaches a root
        break;
      }
      onChain.add(cur);
      chain.push(cur);
      cur = parentOf(cur);
    }
    for (const id of chain) reachesRoot.set(id, result);
    return result;
  };
  const roots: TrailNode[] = [];
  for (const node of byId.values()) {
    const parentId = parentOf(node.block.id);
    if (parentId !== undefined && walk(node.block.id)) byId.get(parentId)!.children.push(node);
    else roots.push(node);
  }
  return roots;
}
