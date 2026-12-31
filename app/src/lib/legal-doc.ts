// 协议 / 隐私政策在原生端的登记表（mobile-clients / S-app-store-ready A2）。
//
// 商店审核要求协议可见：两条路由各自有真页面，正文 key 与桌面端 legal.* 同名，
// 占位文案由 app/src/i18n 的 zh-CN / en 两份文案包提供，不在这里编造条款。

export type AppLegalDocKind = "terms" | "privacy";

export interface AppLegalDocEntry {
  kind: AppLegalDocKind;
  route: string;
  titleKey: string;
  placeholderKey: string;
}

export const APP_LEGAL_DOCS: Record<AppLegalDocKind, AppLegalDocEntry> = {
  terms: {
    kind: "terms",
    route: "/legal/terms",
    titleKey: "legal.terms.title",
    placeholderKey: "legal.terms.placeholder",
  },
  privacy: {
    kind: "privacy",
    route: "/legal/privacy",
    titleKey: "legal.privacy.title",
    placeholderKey: "legal.privacy.placeholder",
  },
};

export function legalDocEntry(kind: AppLegalDocKind): AppLegalDocEntry {
  return APP_LEGAL_DOCS[kind];
}
