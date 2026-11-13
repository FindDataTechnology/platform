## 1. 先写能红的用例

- [ ] 1.1 新增 `scripts/test-fleet-digest-render.mjs`：`{value}` / `{value,delta短}` / `{value,delta长}` / 数组 / 标量 / null 六种形状逐条钉住，断言**输出里没有 `[object Object]`**——在未改动的实现上必须失败（当前实现 `String(v)` 全中）
- [ ] 1.2 同一用例覆盖投递标题：新建会话写 `集群日报 · <名>`；已存在会话（主人改过标题）不被覆盖——未改动实现上必须失败
- [ ] 1.3 记录红输出

## 2. 修渲染

- [ ] 2.1 `renderDigest` 槽位格式化走一个纯函数（对象取 `value`；短 delta 括号附上；数组确定性呈现；长度上限不变）——验证：1.1 转绿
- [ ] 2.2 `runDueDigests` 在新会话上把标题写成内容首行；已存在会话跳过——验证：1.2 转绿

## 3. 回归

- [ ] 3.1 `node --test scripts/test-fleet-digest-render.mjs` 全绿
- [ ] 3.2 既有 `test-fleet-*` 相关用例全绿（投递链路未改，但订阅/退订路径要复跑）
- [ ] 3.3 `openspec validate fix-fleet-digest-rendering --strict` 通过

## 4. 上线

- [ ] 4.1 出片并在镜像里真跑一次入口加载
- [ ] 4.2 四处引用同片（`platform.yaml` 主容器+browser-lane、`platform-demo.yaml`、两台 runner），`fd-image-coherence-gate.py` exit 0
- [ ] 4.3 顺带上 operator 基线补 `fleet-architect`（GitOps 已提交 0d58970），一次重启同时生效
- [ ] 4.4 pod 内验证：`/app/mcp.json` 含 `fleet-architect`；cell profile 的 `mcp.patch.yml` 含它；digest 下个 tick 渲染出值不是 `[object Object]`，会话标题为 `集群日报 · …`
