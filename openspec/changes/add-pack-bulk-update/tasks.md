## 1. 计数与集合同源

- [x] 1.1 `MyPacksView.tsx` 抽出 `updatables` 派生（`packs.filter(p => (latest[p.packId] ?? p.version) > p.version)`），单包更新的 `hasUpdate` 改读同一集合（消除两处判据可能分叉）。验证：单测或组件测断言「集合成员 === 各自显示更新徽标的包」。
- [x] 1.2 列表顶部渲染可更新计数（有更新才显示）。验证：`updatables.length > 0` 时有文案、为 0 时元素不存在。
- [x] 1.3 市场不可达时不显示计数且不显示「已是最新」。验证：mock `listPacks` 抛错 → 计数区为空、无「最新」字样。

## 2. 批量执行

- [x] 2.1 「全部更新」按钮：`updatables.length > 0` 时出现，点击后串行 `for…of` 依次 `subscribePack` → `installPack`，每条结果 push 进 `results`。验证：组件测断言调用顺序与条数。
- [x] 2.2 执行中状态：显示「正在更新 n/N」，且按钮禁用（不可重复触发）。验证：组件测断言执行中 `disabled` 且文案含进度。
- [x] 2.3 单条失败不中断：`try/catch` 包住每条，失败记 `failed(reason)` 后继续下一条。验证：mock 第二个包抛错 → 第三个仍被调用。
- [x] 2.4 `already-latest` 分支：执行时若 `subscribePack` 返回版本 ≤ 已装版本，记 `already-latest` 而非 `failed`，且不重复安装。验证：单测覆盖该分支。

## 3. 结果回执

- [x] 3.1 批量结束后渲染逐条结果（包名 + `updated`/`already-latest`/`failed` + 失败原因）。验证：e2e/组件测断言三条各自有对应文案与被点名的包名。
- [x] 3.2 失败项在列表里保持更新按钮（可单点重试）。验证：批量后断言失败行仍有更新动作。

## 4. 五语与收口

- [x] 4.1 五语 locale 补齐（计数、全部更新、进行中、三种结果态）。验证：`node scripts/check-locales.js` 绿。
- [ ] 4.2 真机验收：生产用 aloadtree 账号制造「2 个包落后」→ 列表显示「2 个可更新」→ 点全部更新 → 逐条结果为 updated → 计数消失。验证：真机记录 + 截图存档。
- [x] 4.3 `openspec validate add-pack-bulk-update --strict` 绿；`npm run web:build` 通过。
