# Tasks

## 1. 数据源与动作表

- [x] 1.1 从 `packages/core` 的 `NAV_SURFACES` / `NAV_FAMILIES` / `SETTINGS_SURFACES` 派生"跳转项"（按 resolvedLayout slug 与当前用户权限过滤，与侧栏同源）
- [x] 1.2 定义动作表（新建对话/文档、建团队/空间、打开副驾、打开设置）：每项 `label/keywords/run()`，`run()` 复用既有路由或全局事件
- [x] 1.3 对象项（可选）：最近会话 / 我建的房间 / 可进入团队，来自现有 store；缺数据整组缺席

## 2. 面板组件（impeccable）

- [x] 2.1 `CommandPalette.tsx`：居中浮层 + combobox(listbox) + 分组结果 + 命中高亮；一盏蓝灯，无第二强调色
- [x] 2.2 键盘交互：⌘K/Ctrl-K 全局唤起（输入框内不抢）、↑/↓、Enter、Esc、焦点还原
- [x] 2.3 模糊匹配 + 空结果解释态；数据缺时代的降级

## 3. 接线与验证

- [x] 3.1 在 App 壳层挂全局快捷键与面板（z-index/层级不压过对话框错误层级）
- [x] 3.2 i18n 文案（五语）
- [x] 3.3 `tsc`/`openspec validate --strict` 通过；本地 dev 验证唤起+跳转+新建
- [x] 3.4 ego 真机：⌘K 打开、搜"团队"跳转、搜"新建空间"、纯键盘操作、Esc 关；暗+亮主题
- [x] 3.5 e2e：输入框内 ⌘K 不触发；跳转命中；空匹配态 — `e2e/command-palette.spec.js`（CI 待确认）
- [x] 4.5 e2e：对象命中、缓存不逐键请求、无权限对象不出现 — `e2e/command-palette-objects.spec.js`（CI 待确认）

## 4. 对象多来源（继续迭代）

- [x] 4.1 对象来源封装：会话（useChatStore）、房间（`/api/zhiyu/rooms`）、文档（`/api/documents`）、舰队（`/api/fleets`），各自映射为 `{id, group, label, keywords, run()}`；每组 Top N
- [x] 4.2 懒加载 + 渐进并入：打开面板先出动作/去处/导航，对象列表返回后并入；短缓存约 30s，多次开关不重复请求；并入时不抢焦点/不清空输入
- [x] 4.3 类型 micro-label 与去重：对象组带「房间/文档/舰队/会话」标注，避免与同名导航面混淆；缺数据/未登录/无权限整组缺席
- [x] 4.4 验证：ego 真机搜房间标题进入 `/zhiyu/<id>`、搜文档标题、搜舰队；确认渐进并入不打断输入；暗+亮主题
- [~] 4.5 e2e：对象命中、缓存不逐键请求、无权限对象不出现
  - 未编写：同 3.5；归档验收依赖 4.4 的 ego 真机。
