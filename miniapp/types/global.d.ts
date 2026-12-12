declare module "*.css";

declare const defineAppConfig: (config: {
  pages: string[];
  /**
   * 业务页集分包（openspec: ship-miniprogram-inside-wechat-limit）：root 形如
   * "pages/ue"，pages 是该 root 下的相对页名。WeChat 只对静态注册的页面建路由，
   * 分包也不例外（不动态装载）。
   */
  subPackages?: Array<{ root: string; pages: string[]; independent?: boolean }>;
  window?: Record<string, unknown>;
  [key: string]: unknown;
}) => unknown;

declare const definePageConfig: (config: Record<string, unknown>) => unknown;
