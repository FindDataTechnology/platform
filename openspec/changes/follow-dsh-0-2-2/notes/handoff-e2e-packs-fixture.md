# 交接 · 两个 e2e spec 的夹具/时序缺口（不属跟版变更）

公开仓 CI 的 e2e 聚合仍在红，唯一触发「无 flake 历史 ⇒ 按回归处理」的是
`e2e/packs.spec.js`。现场（run 46121911549，shard 3）：

```
[WebServer] [mcp-preflight] e2e-registry-mcp: server-error (initialize 404)
Error: expect(locator).toContainText(expected) failed
Expected substring: "e2e-registry-mcp"   (Timeout 5000ms)
```

即：新用例「registry MCP reference installs under the subscriber's own credential」
期望安装后出现 `e2e-registry-mcp`，但该 spec 起的 mock registry 对 MCP
`initialize` 返回 404 —— 夹具没实现这条路由，服务端如实报 `server-error`，
于是 UI 永远等不到那个名字。

同 spec 上一个失败用例是「uninstall warns…（退订包 仍在）」，**每轮红在不同用例**
⇒ 说明该 spec 与安装/重启时序耦合；配合本轮已合的目录 persona 修复，先确认
现象是否只剩这一条夹具缺口。

## 建议处置（归 e2e/pack 车道）

1. 在 spec 的 mock registry 里补 `POST …/mcp` 的 initialize 应答（或让该用例
   走本地 stdio server，避开 registry 通道）。
2. 或把该用例标 `test.fixme` 并在台账记下缺口，等夹具补齐再开。
3. 补齐后连跑 3 次建立 flake 历史（聚合闸的口径就是「standalone 3×」）。

## 与本变更的关系

- 跟版本身与它无关；目录 persona 缺陷（`dsh-profile.js` 的 `{{cwd}}`）已修，
  那个缺陷会让 pack 预设首次发言失败。本条剩余部分是 e2e 夹具。

## 2026-11-28 追加：`plan-progress.spec.js`

聚合闸这一轮点名两个 spec 无 flake 历史（红 8 ≤ 预算 10，只因这两条）：

```
plan-progress.spec.js — expect(locator).toHaveText("0/1") 5s 超时
  （前一行断言 plan-list 不含占位文案已通过 ⇒ 面板渲染了，进度数字没在 5s 内到位）
```

两条都像「面板已渲染、数字/名字晚到」，与 packs 那条的 initialize 404 不同。
连同 packs 一起按同一处置：补夹具或加等待，然后 **standalone 连跑 3 次**建立
flake 历史，聚合闸自然放行。

现状：unit 8/8、gates、dsh contracts、e2e 4 个分片**全绿**；唯一红是这条聚合策略。
