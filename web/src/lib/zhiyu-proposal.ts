// 智语提案卡的解析（openspec: copilot-per-surface）。纯函数，便于在不加载
// React 的测试里验证三种真实到达形状：MCP 文本内容数组、JSON 字符串、已解析
// 对象。

export interface ZhiyuProposal {
  kind: string;
  title: string;
  fields: { label: string; value: string }[];
  confirm: { method: string; path: string; body?: unknown };
}

function fromObject(value: unknown): ZhiyuProposal | null {
  if (!value || typeof value !== "object") return null;
  const p = (value as { proposal?: unknown }).proposal ?? value;
  if (!p || typeof p !== "object") return null;
  const c = p as Partial<ZhiyuProposal>;
  if (typeof c.kind !== "string" || typeof c.title !== "string") return null;
  if (!c.confirm || typeof c.confirm.path !== "string" || typeof c.confirm.method !== "string") return null;
  return {
    kind: c.kind,
    title: c.title,
    fields: Array.isArray(c.fields)
      ? c.fields
          .filter((f) => f && typeof f === "object")
          .map((f) => ({ label: String((f as { label: unknown }).label ?? ""), value: String((f as { value: unknown }).value ?? "") }))
      : [],
    confirm: { method: c.confirm.method, path: c.confirm.path, body: c.confirm.body },
  };
}

export function parseZhiyuProposal(result: unknown): ZhiyuProposal | null {
  if (!result) return null;
  if (typeof result === "string") {
    try {
      return parseZhiyuProposal(JSON.parse(result));
    } catch {
      return null;
    }
  }
  if (Array.isArray(result)) {
    // MCP tool result: { content: [{ type: "text", text: "<json>" }] }
    const text = result.find((part) => part && typeof part === "object" && (part as { type?: string }).type === "text");
    return text ? parseZhiyuProposal((text as { text?: unknown }).text) : null;
  }
  if (typeof result === "object" && Array.isArray((result as { content?: unknown }).content)) {
    return parseZhiyuProposal((result as { content: unknown[] }).content);
  }
  return fromObject(result);
}

/** ToolBlock dispatch: the wire name is `mcp__zhiyu-manager__zhiyu_propose_<verb>`.
 *  Match on the `<server>__<leaf-prefix>` seam, not a trailing underscore — the
 *  first version ended with `__zhiyu_propose_` and silently never fired. */
export function isZhiyuProposalTool(name: string): boolean {
  return name.includes("__zhiyu_propose_");
}
