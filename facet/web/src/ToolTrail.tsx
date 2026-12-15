// facet-acp-conversation-surface 1.2 — the tool trail, in the Orca/Hermes
// runtime form. ONE collapsible trail per tool call (or per workflow
// run/member): collapsed shows name + status + duration, expanded shows the
// argument summary and result. Nested subtasks are already linked by the
// model's parentId, so the tree assembles here without re-reading the log.
//
// Uses native <details> for the collapse: accessible (no JS toggle, no
// focus trap to hand-roll) and the only state the trail needs.

import { ChevronRight } from "lucide-react";
import type { ToolTrailBlock } from "./conversation-model";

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
          <span className={`shrink-0 ${STATUS_CLASS[block.status]}`}>{STATUS_LABEL[block.status]}</span>
          {block.durationMs !== undefined && <span className="tabular-nums">{formatDuration(block.durationMs)}</span>}
        </summary>

        <div className="ml-4 border-l border-border pl-2">
          {block.argsSummary !== "" && (
            <p className="mt-0.5 break-words font-mono text-[11px] text-muted-foreground">{block.argsSummary}</p>
          )}
          {block.resultSummary !== undefined && (
            <p className="mt-0.5 break-words text-[11px]">{block.resultSummary}</p>
          )}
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
