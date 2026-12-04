# Tasks

## 1. 登录页换址清身份

- [x] 1.1 核实 `miniapp/src/pages/login/index.tsx` 换址分支：确为地址变化时 `switchBase()`、确实漏 `clearToken()/recordEmail("")`，且 `switchBase` 不自行清 token。
  - 证据：改前 `login/index.tsx:156-165` 为 `if (changed) setBaseUrl(next); … if (changed) void runtime.switchBase(); else runtime.reconnectNow();`，文件内无 `clearToken/recordEmail`（`hasToken` 在 `:28` 证明登录页持 token）。`runtime.switchBase()`（`runtime.ts:184-196`）只 `client?.close()/client=null/starting=null/authFailed=false/loginRequired=false/status=disconnected; boot()`，不清 token；`start()` 的 `ensureAuth()`/`installHttp()` 从 storage 读旧 token。
- [x] 1.2 换址变化时先 `clearToken(); recordEmail("");` 再 `switchBase()`（import 同兄弟页：`@/lib/config` 与 `@/lib/auth`）；地址未变仍 `reconnectNow()`。
  - 证据：`login/index.tsx` import `clearToken`（`@/lib/config`）与 `recordEmail`（`@/lib/auth`）；点击处理改为 `applyServerChange(serverDraft, currentBaseUrl(), {setBaseUrl, clearToken, recordEmail})`，`switch` 分支（内含 clear）后 `void runtime.switchBase()`，否则 `runtime.reconnectNow()`。
- [x] 1.3 抽 `applyServerChange(next, current, deps)` 到 `miniapp/src/lib/server-switch.ts`，登录页与历史抽屉共用；判定/清除逻辑可单测。
  - 证据：`server-switch.ts` 新增 `applyServerChange`（trim→空返回 null→变化时 `setBaseUrl/clearToken/recordEmail("")`）；`HistoryDrawer.tsx::saveServer` 同步改用它（行为不变）。

## 2. 验收

- [x] 2.1 单测：换址 → `setBaseUrl/clearToken/recordEmail` 各调用一次；未变/空输入 → 一次都不调用（负例：若漏清，断言红）。
  - 证据：`miniapp/src/lib/server-switch.test.mjs` 4 用例断言调用序列 `[setBaseUrl, clearToken, recordEmail ""]`；未变与空输入断言 `calls == []`。
- [x] 2.2 回归：`miniapp npm run test:unit` 全绿。
  - 证据：`npm run -s test:unit` → `tests 114 / pass 114 / fail 0`。
