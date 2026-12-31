// 协议 / 隐私政策正文（mobile-clients / S-miniapp-ship-ready A2）。
//
// 桌面端 /legal/terms 与 /legal/privacy 目前是占位页（文案待法务出，见
// web/src/locales/*/common.json 的 legal.*）：这里读同一份占位文案，绝不
// 自行编造条款。三态（loading / ready / error）由纯函数判定，页面只负责画：
// 正文读不到时给出诚实失败态与重试，不渲染空白页。

export type LegalDocKind = "terms" | "privacy";

export interface LegalDocument {
  kind: LegalDocKind;
  title: string;
  placeholder: string;
  /** 页面上的小字说明：与桌面端同源、正式文本发布前不展示虚构条款。 */
  sourceNote: string;
}

export type LegalViewState = "loading" | "ready" | "error";

export const LEGAL_DOCS: Record<LegalDocKind, LegalDocument> = {
  terms: {
    kind: "terms",
    title: "用户协议",
    placeholder: "占位页：用户协议文案待法务出，法务定稿后将发布正式文本。",
    sourceNote: "与桌面端 /legal/terms 使用同一份占位文案；法务定稿后随版本更新。",
  },
  privacy: {
    kind: "privacy",
    title: "隐私政策",
    placeholder: "占位页：隐私政策文案待法务出，法务定稿后将发布正式文本。",
    sourceNote: "与桌面端 /legal/privacy 使用同一份占位文案；法务定稿后随版本更新。",
  },
};

/** 正文来源是否可用：非空标题 + 非空正文才算 ready，缺正文是 error 不是空白。 */
export function legalViewState(doc: LegalDocument | null | undefined): LegalViewState {
  if (!doc) return "loading";
  if (!String(doc.title ?? "").trim() || !String(doc.placeholder ?? "").trim()) return "error";
  return "ready";
}

/** 页面级三态：加载失败优先落 error（不是永远 loading），加载成功但正文残缺同样判 error。 */
export function legalPageState(input: { doc: LegalDocument | null | undefined; failed: boolean }): LegalViewState {
  if (input.failed) return "error";
  return legalViewState(input.doc);
}

/** 页面展示的失败文案：明确说「读不到」，不伪装成空白协议。 */
export function legalFailureMessage(kind: LegalDocKind): string {
  const title = LEGAL_DOCS[kind]?.title ?? (kind === "terms" ? "用户协议" : "隐私政策");
  return `${title}正文暂时读不到（不是空白协议）。请稍后重试。`;
}

/** 端点返回归一化：将来正文由服务端下发时也走这一条；
 *  不可用（非 2xx / 正文为空）返回 null，由调用方进入诚实失败态。 */
export function normalizeLegalResponse(
  kind: LegalDocKind,
  response: { ok?: boolean; status?: number; body?: unknown } | null | undefined,
): LegalDocument | null {
  if (!response || response.ok !== true) return null;
  if (typeof response.status === "number" && (response.status < 200 || response.status >= 300)) return null;
  const raw = response.body as { title?: unknown; placeholder?: unknown; sourceNote?: unknown } | null | undefined;
  const title = typeof raw?.title === "string" ? raw.title.trim() : "";
  const placeholder = typeof raw?.placeholder === "string" ? raw.placeholder.trim() : "";
  if (!title || !placeholder) return null;
  return {
    kind,
    title,
    placeholder,
    sourceNote:
      typeof raw?.sourceNote === "string" && raw.sourceNote.trim()
        ? raw.sourceNote.trim()
        : LEGAL_DOCS[kind].sourceNote,
  };
}

/** 读正文：当前实例不提供独立法务端点，正文随客户端打包（与桌面占位同源）；
 *  留给未来服务端下发一个显式 seam，返回 null / 抛错时页面进入失败态。 */
export async function loadLegalDocument(
  kind: LegalDocKind,
  fetchRemote?: () => Promise<{ ok?: boolean; status?: number; body?: unknown } | null | undefined>,
): Promise<LegalDocument> {
  if (fetchRemote) {
    const remote = normalizeLegalResponse(kind, await fetchRemote());
    if (remote) return remote;
    throw new Error(`legal document unavailable: ${kind}`);
  }
  const bundled = normalizeLegalResponse(kind, { ok: true, status: 200, body: LEGAL_DOCS[kind] });
  if (!bundled) throw new Error(`legal document missing: ${kind}`);
  return bundled;
}
