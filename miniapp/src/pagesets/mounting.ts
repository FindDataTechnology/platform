// 页面集「注册 ↔ 落盘」一致性（change: guard-pageset-mounting；
// 求值域改造：wire-pageset-entries-and-mounting-gate D2）。
//
// 一次页面集装载要三处同时对，少一处就是**声明了但没挂载**：
//   1. registry.ts 的 pages[] —— 决定入口是否出现、需要什么 grant；
//   2. src/<path>/index.tsx + index.config.ts —— 真正能被打开的页面；
//   3. app.config.ts 的 pages[] —— Taro 只在静态登记里找页面。
// 三处任何一处漏掉，用户看到的是「入口在、点进去白屏」或「页面在、永远进不去」，
// 而单元测试、类型检查、构建都可以全绿——2026-11-12 在 REST 那一层就撞过同类
// （端点做完、契约没写，一路绿到归档），所以这里也把它变成机器判据。
//
// 2026-12-09（wire-pageset-entries-and-mounting-gate）：原来
// `DEFAULT_SURFACES = ["ue","se","sp","cp"]` 是硬编码，ops/entry 两套页集
// 的「孤儿页面」反向检查**静默不生效**——闸的名字声称覆盖全部页集，求值域
// 却窄了（judge-domain-must-not-narrow-beneath-its-name 的形态）。现在域
// 一律从 pagesets 的 homePath 推导（pages/<surface>/...），并随报告输出，
// 使「声称覆盖」与「实际检查」可被逐字核对；推导不出来的 homePath 直接报红，
// 绝不静默跳过。
//
// 纯函数：调用方喂数据，便于用 fixture 造红，也便于在 worktree 里跑。

import { surfaceOfPath } from "./registry.ts";

export interface PagesetPageRef {
  id: string;
  path: string;
}

export interface PagesetRef {
  key: string;
  /** 注册表的 homePath：闸的求值域从它推导（唯一来源，不再硬编码）。 */
  homePath: string;
  pages: PagesetPageRef[];
}

export interface MountingInput {
  /** registry.ts 导出的页面集 */
  pagesets: PagesetRef[];
  /**
   * app.config.ts 的静态登记（主包 pages[] + 各 subPackages 的 root 展开成完整路径）。
   * 分包后页集页只在 subPackages 里出现，解析器必须把 root + "/" + 页名还原成
   * registry 的完整路径，否则会把 48 个分包页误判成「未登记」。
   */
  declaredPages: string[];
  /** 落盘页面目录（相对 miniapp/src，形如 pages/se/invoice-audit） */
  pageDirs: string[];
  /** 已经带 index.config.ts 的目录（可与 pageDirs 相同集合，也可更小） */
  configuredDirs: string[];
  /**
   * 仅测试用的「域收窄」负例：生产调用必须省略（域永远从 pagesets 推导）。
   * 传了就按传入集合求值，但推导集里缺席的 surface 会作为 [域收窄] 报红。
   */
  surfaces?: string[];
}

export interface MountingReport {
  /** 本次实际检查的 surface 集合（排序去重）——「声称覆盖全部页集」的可核对域。 */
  surfaces: string[];
  /** 从注册表推导出的 surface 集合（排序去重）：域的上界。 */
  registered: string[];
  /** 问题清单（空数组 = 一致）。每条都写「是什么」+「怎么修」。 */
  problems: string[];
}

/** 从注册表推导求值域；推导不出的 homePath 单独列出（绝不静默跳过）。 */
export function deriveSurfaces(pagesets: readonly PagesetRef[]): { surfaces: string[]; unresolved: string[] } {
  const surfaces = new Set<string>();
  const unresolved: string[] = [];
  for (const ps of pagesets) {
    const surface = surfaceOfPath(ps.homePath);
    if (surface) surfaces.add(surface);
    else unresolved.push(`${ps.key}（${ps.homePath}）`);
  }
  return { surfaces: [...surfaces].sort(), unresolved };
}

/** 一行可核对摘要：闸实际检查了哪些 surface（CI 打印或断言用）。 */
export function formatMountingReport(report: MountingReport): string {
  const head = `checked surfaces: [${report.surfaces.join(", ")}]（registry: [${report.registered.join(", ")}]）`;
  if (report.problems.length === 0) return `${head} —— 零问题`;
  return [head, ...report.problems.map((p) => `  ${p}`)].join("\n");
}

/** 返回求值域 + 问题清单（problems 为空 = 一致）。 */
export function checkMounting(input: MountingInput): MountingReport {
  const problems: string[] = [];
  const derived = deriveSurfaces(input.pagesets);
  // 生产调用：域 = 推导集。测试调用：域 = 传入集（用于造「域收窄」负例）。
  const surfaces = input.surfaces ? [...new Set(input.surfaces)].sort() : derived.surfaces;

  for (const missing of derived.unresolved) {
    problems.push(
      `[无法推导 surface] ${missing} 不是 pages/<surface>/... 形式的静态路由 —— 修正 homePath；闸不得静默跳过`,
    );
  }
  const narrowed = derived.surfaces.filter((s) => !surfaces.includes(s));
  if (narrowed.length > 0) {
    problems.push(
      `[域收窄] 注册表还有 ${narrowed.join("/")} 未进入求值域 [${surfaces.join(", ")}] —— 域的来源必须是 pagesets.homePath，生产调用不要传 surfaces（域不得比其名称窄）`,
    );
  }

  const registered = new Set<string>();
  const declared = new Set(input.declaredPages);
  const dirs = new Set(input.pageDirs);
  const configured = new Set(input.configuredDirs);

  // registry 自身：路径不得重复、不得跨页面集重名
  const seen = new Map<string, string>();
  for (const ps of input.pagesets) {
    for (const page of ps.pages) {
      const prev = seen.get(page.path);
      if (prev) {
        problems.push(
          `[重复注册] ${page.path} 同时出现在 ${prev} 与 ${ps.key} 的 pages[] —— 一个路径只能属于一个页面集`,
        );
      } else {
        seen.set(page.path, ps.key);
      }
      registered.add(page.path);
    }
  }

  for (const ps of input.pagesets) {
    for (const page of ps.pages) {
      // 2) 落盘：目录 + 页面本体 + 页面配置
      if (!dirs.has(page.path)) {
        problems.push(
          `[未落盘] ${ps.key} 的 ${page.id}（${page.path}）没有页面目录 —— 建 src/${page.path}/index.tsx，或从 registry 撤掉这条`,
        );
      } else if (!configured.has(page.path)) {
        problems.push(
          `[缺页面配置] ${page.path} 没有 index.config.ts —— 补一个 definePageConfig（导航标题），否则打包时会缺页面元信息`,
        );
      }
      // 3) app.config：Taro 的静态登记（主包 pages[] 或分包 subPackages）
      if (!declared.has(page.path)) {
        problems.push(
          `[未登记] ${page.path} 不在 app.config.ts 的 pages[] / subPackages 里 —— Taro 只在静态登记里找页面，漏了等于这条入口永远打不开`,
        );
      }
    }
  }

  // 反向：求值域内已有的页面目录若没被任何页面集注册，就是「页面在、永远进不去」
  const prefixes = surfaces.map((s) => `pages/${s}/`);
  for (const dir of input.pageDirs) {
    if (!prefixes.some((p) => dir.startsWith(p))) continue;
    if (!registered.has(dir)) {
      problems.push(
        `[孤儿页面] ${dir} 有页面文件但没有任何页面集注册它 —— 加进对应 pageset 的 pages[]（或在 app.config 里也不登记，把它删掉）`,
      );
    }
  }

  return { surfaces, registered: derived.surfaces, problems };
}
