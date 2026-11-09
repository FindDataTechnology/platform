# 上产与演练记录

日期：2026-11-10　真源 paas `5c3508c4e`　镜像 `law-bench/platform:sha-eb20ffb`

## 一、根因（一句话）

停车判据是 `e?.code === -32003`，而 `-32003` **只在** `platform/stream` 的
`finish` + `reason.kind === "error"` 帧上产生（`harness/dsh.js:530`）。模型 SDK 抛的
`APIError("403 status code (no body)")` 在帧之前冒泡，`e.code` 为 `undefined` ⇒
分类器不触发 ⇒ 从不探测、从不 parking，只剩 `rollover.js:128` 一行 warn。

旁证：`status code (no body)` 这串字**在 paas 仓里一处也不存在**——它是 SDK 的措辞，
不是我们的。判据与病因不同形态，所以保险连续数周一次没生效。

## 二、实现

- `isBillingRejectionShape(e)`（纯函数，模块级导出）：`e.status`/`statusCode`/
  `e.response.status` ∈ {401,403}，或 message 匹配 `/^40[13]\b.*status code/i`。
- 触发：`e?.code === -32003 || isBillingRejectionShape(e)`。
  **安全支点**：形态只买一次零花费 `/models` 探测；停车权仍在探测裁决（fail-open 不变）。
- 失败分支 `turn_ended` 增 `error_kind`：`timeout` / `child_exit` / `llm_failed` /
  `billing_unconfirmed`，无形态则**字段缺席**（不是 null）；`billing_rejected` 不在此处
  ——探测是 fire-and-forget，判决由随后的 `billing_parked` 事件承载。

## 三、测试

| 套 | 结果 |
|---|---|
| `scripts/test-billing-shape-classification.mjs`（新增） | 3/3 |
| `agent-runner/test/` | 37/37 |
| `scripts/test-persona-park-lane.mjs` | 9/9 |
| `scripts/test-agent-runner.mjs` | 36/73 —— **改动前后逐条相同**（`git stash` 对照），既有环境问题（`options is not defined`） |

## 四、上产链

1. gitee `fd-craw-private` @ `release/cell-session-persona`：提交 `5c3508c4`
   （本地 `44c198cfd` 被 pre-push `oxlint` 挡住——报错在**他人提交的**
   `scripts/missed-recalibrate.mjs:93`；用干净克隆 cherry-pick 只带自己的提交）
2. 公开快照：`make-public-snapshot.mjs --ref release/cell-session-persona`
   （私有仓不能直推公开仓，`fd-build-snapshot` 主动拒绝了；裁剪：排除 4596 内部文件、
   35/36 引用改写、2109 文本禁词净、gitleaks 净）
3. 快照仓 `scs001/platform-image-verify` 提交 `eb20ffb` → run 42693171900 绿（5m6s）
4. 手工补 ccr（relay 未轮到）：`skopeo copy --all hkccr→ccr`
5. GitOps 三件（`agent-runner-b/c/serving`）`sha-b3a68fc → sha-eb20ffb`；
   `agent-runner-c` 与 `-serving` 已 successful rolled out 并跑在新镜像上

## 五、过程中踩的两个坑（都值得记）

### 5.1 我改错了容器

第一版 GitOps 提交用正则改 `image: …/platform:sha-b3a68fc`，命中了文件里**第一个**
镜像——`initContainers` 的 `chown-home`，而不是 `containers` 里的 `runner`。
结果：pod 重建了、看起来"滚了"，但真正跑回合的代码还是旧的。

判据：`awk '/- name: runner/{r=1} r&&/image:/'` 取到的那一行必须是新 tag。
修正提交 `18a6fa0`。

### 5.2 rollover 只滚「热」的子进程

```js
async check() {                       // 每 60s 一次
  for (const [key, entry] of this.manager.entries) {
    if (this.manager.pausedKeys.has(key)) continue;
    if (this.manager.isParked?.(key)) continue;
    if (!this.manager.children.has(key)) continue;   // ← 冷 agent 直接跳过
    await this.#roll(key, entry, day);
  }
}
```

所以**一个冷掉且坏掉的 agent 永远不会重试它的 digest**。之前"每分钟一次 403"是因为
当时它还有热子进程在重试；重启（滚版）之后 `0 child(ren)`，重试就停了。

含义：本 change 让「有回合发生」时的分类正确，但**"根本没有回合"是另一层静默**——
那一层只能靠外部回合或它的 rhythm 把它热起来才会暴露。`wx-alpha` 的 rhythm 是
`[{"every":"1h"}]`，所以要等下一次 tick。

## 六、演练状态

- 已做：resume `wx-alpha`（200，`paused:false`）；观察 ~6 分钟，时间线只有
  `agent_unhealthy` / `resumed` / `state_changed paused→warm`，**无 digest 尝试**
  （与 5.2 一致），因此 `billing_parked` 尚未出现。
- 待做：等下一个整点 rhythm tick 把它热起来（`onSpawn` 钩子会立即滚一次），
  届时应在**一个失败回合**内看到 `billing_parked`，且 `turn_ended` 带 `error_kind`。
- 无论结果，验证完都要把它 `pause` 回去——计费键仍然失效，不该继续跑。

## 七、遗留

1. 5.2 那层静默（无回合）本 change 不覆盖。要覆盖需「无回合」也进入健康判定——
   fd-wanxing 侧的 `silent` 态已经区分了这件事，但 runner 侧的 digest 重试不动，
   两者是不同层面。
2. `error_kind` 目前只有形态级精度；`billing_rejected` 的确认值仍只在
   `billing_parked` 上。若观测面想直接显示"凭证失效"，读 park 事件即可。
