# §1.5 workspace 演示验证占位笔记（2026-12-07）

## 状态：BLOCKED_DEPLOY

§1.5 要求在真实平台用需求方套装跑一次首试（只读种子 + 生成不写入的承诺草稿），
把 `verified_at` 与 evidence 写入 `domain-demo-channels.json` 的 `commitment-market.workspace`，
并在 `domain-catalog.json` 补 `demo` 块（prompt/agent/steps/expected/sample/channels/entry）。

### 阻塞原因

v11 镜像（facet sha-c5833a3 / platform sha-c5833a3）尚未部署到 cheap 集群。
本机 8GB 无法驱动浏览器首试，无人值守会话不可用。

### 解除条件

- v11 镜像已上产（facet/facet sha-c5833a3 可用）
- 主窗口用 ego-browser（登录态 aloadtree@gmail.com）跑首试

### 验证脚本

已创建 `fd-infra-deploy/tools/verify_commitment_workspace_demo.py`：
- `--dry-run`：打印预期步骤清单
- `--write`：检查并提示手动补证据行（不能自动写入，需登录态）

### 预期步骤（首试流程）

1. 登录平台（aloadtree@gmail.com 或测试账号）
2. 进入承诺市场方案页（#/domains/commitment-market）
3. 点击需求方套装入口，进入工作区首试
4. 只读取承诺 cm-seed20261206（get_commitment）
5. 只读取裁决 v-seed20261206（get_verdict），确认 state=pass / stale=true
6. 生成一份不写入的承诺草稿（交付/拒收/判据/期限/在险额）
7. 不点击写入按钮，确认承诺草稿不被提交到 fd-commitment-registry

### 证据行格式（待补）

```json
"commitment-market": {
  "workspace": {
    "verified_at": "2026-12-07",
    "evidence": "workspace: 需求方套装首试只读种子 cm-seed20261206 / v-seed20261206，state=pass stale=true，未写入承诺草稿（2026-12-07）"
  }
}
```

### 目录 demo 块（待 1.5 完成后补）

需补的 `domain-catalog.json` `commitment-market` 条目字段：
- `demo.prompt` / `demo.prompt_en`
- `demo.agent.name` / `demo.agent.blurb`
- `demo.steps`（三步）
- `demo.expected`（含 source / as_of）
- `demo.sample`（含 body / body_en）
- `demo.channels: ["workspace"]`
- `demo.entry`（kind/url）

### 回滚

本笔记无回滚需求——它是占位记录，不改任何数据文件。