# Tasks

## 1. 删除三组件

- [ ] 1.1 复核零消费者（`grep -rn "SheetEditor\|DocEditor\|ClusterComposerModal" web/src facet/web/src e2e` 只命中自身定义；ChatPage `?cluster=` deeplink 不 import ClusterComposerModal） — **verify**: grep 输出仅文件自身
- [ ] 1.2 `git rm web/src/components/office/SheetEditor.tsx web/src/components/office/DocEditor.tsx web/src/components/clusters/ClusterComposerModal.tsx`（若复核发现 ClusterComposerModal 有活入口，则该文件移 `attic/` 带退役头并在本任务记理由） — **verify**: 三文件从树中消失或进 attic

## 2. 依赖清理

- [ ] 2.1 删 `web/package.json` 的 `@tiptap/react` `@tiptap/starter-kit` `@univerjs/preset-sheets-core` `@univerjs/presets` 四条；lockfile 同步（`npm --prefix web install --package-lock-only` 或手改后 `npm ls | wc -l` 计数下降） — **verify**: `grep -r "@tiptap\|@univerjs" web/src` 为空；`web/package.json` 无四依赖

## 3. 验收

- [ ] 3.1 受影响单测：`node --test scripts/test-check-locales*`、与 office 相关单测若有则跑 — **verify**: 本地绿
- [ ] 3.2 构建级交 CI：typecheck + web build + e2e 全绿（本机 8GB 禁构建，验收以公开仓 CI 为准） — **verify**: 快照 CI 绿（tide-regate --ci-snapshot 判定）
- [ ] 3.3 `openspec validate retire-dead-office-editors --strict` + 归档 — **verify**: 退出码 0
