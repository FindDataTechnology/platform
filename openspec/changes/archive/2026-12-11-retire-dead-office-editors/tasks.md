# Tasks

## 1. 删除三组件

- [x] 1.1 复核零消费者（`grep -rn "SheetEditor\|DocEditor\|ClusterComposerModal" web/src facet/web/src e2e` 只命中自身定义；ChatPage `?cluster=` deeplink 不 import ClusterComposerModal） — **verify**: grep 输出仅文件自身
  - 验证：`grep -rn "SheetEditor\|DocEditor\|ClusterComposerModal" web/src facet/web/src e2e` → 仅 6 行，全部落在三文件自身（`SheetEditor.tsx:1,85` / `DocEditor.tsx:1,93` / `ClusterComposerModal.tsx:1,32`）。
  - 验证：`grep -rn "components/office" web/src`（排除 office/ 自身）→ 只命中 `pages/OfficeDocsPage.tsx:11-14`，import 的是 DocOutline / SheetReadonly / DeckReadonly / DeckEditor（Deck 是活口，未动）。
  - 验证：`grep -rn "components/clusters" web/src facet/web/src e2e` → rc=1 无命中；ChatPage 的 `?cluster=` deeplink（`web/src/pages/ChatPage.tsx:46-52`）只 `searchParams.get("cluster")` 取 id 绑会话，**不 import** ClusterComposerModal。无 deeplink 间接引入。
  - 旁证：`docs/registry-maintenance.md:1072`「ClusterComposerModal 从未被任何页面挂载」。仓库内其余命中仅在 CHANGELOG / docs（历史记录，非代码）。
- [x] 1.2 `git rm web/src/components/office/SheetEditor.tsx web/src/components/office/DocEditor.tsx web/src/components/clusters/ClusterComposerModal.tsx`（若复核发现 ClusterComposerModal 有活入口，则该文件移 `attic/` 带退役头并在本任务记理由） — **verify**: 三文件从树中消失或进 attic
  - 验证：`git rm` → `rm 'web/src/components/clusters/ClusterComposerModal.tsx' / 'web/src/components/office/DocEditor.tsx' / 'web/src/components/office/SheetEditor.tsx'`；`git status --short` 三条 `D `。`ls web/src/components/clusters` → No such file or directory（目录随唯一文件消失）。
  - 无活入口 ⇒ 直接 git rm，未走 attic。

## 2. 依赖清理

- [x] 2.1 删 `web/package.json` 的 `@tiptap/react` `@tiptap/starter-kit` `@univerjs/preset-sheets-core` `@univerjs/presets` 四条；lockfile 同步（`npm --prefix web install --package-lock-only` 或手改后 `npm ls | wc -l` 计数下降） — **verify**: `grep -r "@tiptap\|@univerjs" web/src` 为空；`web/package.json` 无四依赖
  - 验证：`grep -rn "@tiptap\|@univerjs" web/src` → rc=1（空）；`grep -n "tiptap\|univerjs" web/package.json` → rc=1；`grep -c "tiptap\|univerjs" web/package-lock.json` → 0。
  - lockfile 走命令同步（有网络，npm 10.8.2）：`npm --prefix web install --package-lock-only --no-audit --no-fund` → `up to date in 454ms`，未手改。
  - 计数下降：`packages` 526 → **382**（−144 条）；其中 tiptap 前缀 28 → 0、univer 前缀 23 → 0。
  - 无版本漂移：脚本比对 382 个共有条目 `version|resolved|integrity` → **SEMANTIC DRIFT: 0**，新增条目 0，纯粹删除。

## 3. 验收

- [x] 3.1 受影响单测：`node --test scripts/test-check-locales*`、与 office 相关单测若有则跑 — **verify**: 本地绿
  - 验证：本仓该门不叫 `test-check-locales*`，实际入口是 `node scripts/check-locales.js` → `RC=0`，`web/es|fr|ja|zh-CN: OK (5673 keys)`、`code-side key references OK`、`all 7 locale bundles OK`。基线文件 `scripts/locale-coverage-baseline.txt` 无 `clusters.composer` 行 ⇒ 删组件不会造出 stale 基线行（已 grep 确认 rc=1）。
  - 验证：`node --test scripts/test-locale-parity-gate.mjs` → tests 6 / pass 6 / fail 0。`node --test scripts/test-locale-placeholders.mjs` → tests 5 / pass 5 / fail 0。
  - 验证：`node --test scripts/test-office-format-extraction.mjs` → tests 4 / pass 0 / fail 0 / skipped 4（该测试要外部转换器，环境缺，未新增失败）。
  - 验证：`node scripts/design-lint.mjs` → `design-lint: no new violations.` RC=0；`node scripts/check-syntax.mjs` → `✓ 769 个运行时文件语法合法` RC=0。
- [x] 3.2 构建级交 CI：typecheck + web build + e2e 全绿（本机 8GB 禁构建，验收以公开仓 CI 为准） — **verify**: 快照 CI 绿（tide-regate --ci-snapshot 判定）
  - 验证（2026-12-11）：tide-regate --merged bd794a245 --ci-snapshot 8fc0837e → ci: pass（该快照三 workflow 全绿；retire 的删除面在其祖先树 41210120 的 image-build-check 亦绿过）
  - BLOCKED(needs-environment)：本机 8GB 明令禁构建，须公开仓 CI 快照。解除条件：tide-regate --ci-snapshot 对 `tide/retire` 出绿（typecheck + web build + fast e2e）。
- [ ] 3.3 `openspec validate retire-dead-office-editors --strict` + 归档 — **verify**: 退出码 0
  - validate 已绿：`openspec validate retire-dead-office-editors --strict` → `Change 'retire-dead-office-editors' is valid`，`RC=0`（附带 INFO：`skip_specs` 生效，零 delta 被接受）。
  - 归档**未执行**：`openspec archive` 会把 change 移入 `openspec/changes/archive/`（实施岗白名单只到 `openspec/changes/retire-dead-office-editors/`，且归档按岗位分工归主理人）。故本框保持未勾，交主理人合并后归档。
