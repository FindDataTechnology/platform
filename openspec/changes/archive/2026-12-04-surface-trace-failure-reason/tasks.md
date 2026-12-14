# Tasks

## 1. 事件渲染取原因

- [x] 1.1 `web/src/pages/TracePage.tsx`：给渲染函数加一个 `reasonOf(ev)` 提取器，按 `payload.event.data.failure.message` → `payload.frame.reason.failure.message` → `payload.event.data.message` 顺序取原因，并取 `…failure.code`。
- [x] 1.2 error/retry/`Finish (error)` 事件：在 summary 旁/下以 `text-destructive` 显示原因（截断 ~200 字，`title` 全文）；summary 为空时用原因作主行，避免空「LLM retry: 」。
- [x] 1.3 取不到 message 时显示「原因未记录」+ code（若有），不空白、不伪装成功。

## 2. （可选）服务端派生字段

- [~] 2.1 `/api/trace/turns/:id`（找到其路由）为每个 error 事件附加 `{ reason, code }` 顶层字段，前端直接读，免深挖 payload 形状。若前端提取已够，可省略本步（二选一，注明）。 （省略：前端 reasonOf 已覆盖三种形态，无需服务端派生字段；二选一已注明。）

## 3. 诊断词汇/跳转

- [~] 3.1 若能从 code/errorKind 判定 `fleets.diagnosis.*` 归类，原因旁显示该人话标签；提供跳转到该 turn 所属舰队/岗位（若 turn 关联 cron/fleet）。 （本轮未做：trace payload 无稳定 errorKind，code 不足以可靠映射 fleets.diagnosis；不编造归类。）

## 4. 验收

- [x] 4.1 单测：`reasonOf` 覆盖 failure.message / frame.reason.failure.message / 缺失三形态；渲染断言 error 事件出现原因。
- [~] 4.2 真机 ego：打开一个失败 turn（如真机 `turn_866edee6b7c24e199f3c` 类）→ 页面直接可见「500 … Failed to validate API key」之类原因 + code，无需展开 raw JSON。前后截图。 （未执行：本地禁 build、无已部署构建；需出片后在真机用失败 turn 验收。）
- [x] 4.3 负例：failure 缺 message 的事件 → 显示「原因未记录」+code，不空白。
- [x] 4.4 回归：非错误事件渲染不变；summary 仍在。