# 2026-12-11 — whitelist 推导噪声对照（任务 2.3）

夹具：`openspec/changes/facet-components/`（proposal/design/tasks + specs 全部 .md），工作树 `/Users/chengsishi/finddata/paas-gate-elec`。

复现：

```bash
# 旧产物（HEAD 版 whitelistFor，逐字复刻到 /tmp/fd-old-whitelist.mjs）
node /tmp/fd-old-whitelist.mjs /Users/chengsishi/finddata/paas-gate-elec/openspec/changes/facet-components /Users/chengsishi/finddata/paas-gate-elec > /tmp/fd-wl-old.json
# 新产物（真实 CLI，--dry-run 不派发任何任务）
TIDE_WHITELIST_DUMP=1 node scripts/tide-run-backlog.mjs \
  --changes facet-components --repo /Users/chengsishi/finddata/paas-gate-elec \
  --cwd /Users/chengsishi/finddata/paas-gate-elec --db /tmp/fd-wl-diff.db --dry-run
# 输出里的 TIDE_WHITELIST JSON 行即新产物
```

## 数量与交集

| 项 | 值 |
|---|---|
| 旧产物 | 136 条 |
| 新产物 | 74 条 |
| 旧 ∩ 新 | 74 条 |
| 新 \ 旧 | 0 条 |
| 旧 \ 新 | 62 条 |
| 交集 / 新产物 | 100%（新产物无一凭空产生） |
| 交集 / 旧产物 | 74/136 = 54.4% |

## 明确消失的垃圾路径

新产物不含下列任一条（旧产物全部含）：

- `Next.js`、`Next.ts`、`Next.tsx`、`Next.jsx` —— 散文/兼容性矩阵里的框架名（`specs/facet-components/package/spec.md:70`）。
- `index.d.ts`、`index.d.tsx`、`index.d.js`、`index.d.jsx` —— 散文里 `index.d.ts` 的四种扩展名膨胀（同文件 `:31`）。
- `package-lock.js`、`package-lock.ts`、`package-lock.tsx`、`package-lock.jsx` —— 旧正则把 `package-lock.json` 的前缀 `package-lock.js` 当成路径后膨胀（specs/web-shell-kit/spec.md:9）。
- 其余旧 \ 新 62 条主要是同类：`capability-index/package/schema/*.schema/definitions` 的 `.json` 前缀 + 四扩展名，以及 `index.*`/`ResourcesPage.*` 的裸名别名。完整枚举见上面复现命令产出的 `/tmp/fd-wl-old.json`。

## 覆盖率判定

- 新产物是旧产物的**严格子集**（新 \ 旧 = 0），74 条全部有旧产物出处；对「旧产物里真正属于本仓的可验证路径」覆盖率 100%——本工作树里唯一实际存在的是 `openspec/changes/facet-components/`，新产物保留。
- 被丢掉的 62 条里没有一条存在于本工作树或同机 `paas/` 树中；它们是别仓文件的裸名引用或扩展名假路径。两条看起来像真文件的裸名（`ResourcesPage.tsx` in tasks.md:88、`test/dom/setup.ts` in tasks.md:112 的列表续行）按 2.1 规则（fence 外仅收列表行首且含 `/`）不收；完整路径形态 `paas/web/src/pages/FacetComponentsSentinel.tsx`、`test/dom/components.test.ts` 等仍在白名单中。
- 即便推导仍漏掉真文件也不再阻塞：任务 3.1 把 change-bound 越界降为 pass-with-note，越界路径进 `evidence.outside` 供审计。

## 单测证据

`node --test scripts/test-tide-whitelist-derive.mjs` 三夹具全绿：散文零命中、code fence 命中 `scripts/tide.mjs`、Impact 清单全收且裸 `Next.js` 不产生四变体。
