> **2026-11-20 裁决：放弃。** 理由：次日日更轮观察需真机，本轮裁决不动。
> 归档目的仅为清出在途清单，内容原样保留于 `changes/archive/`；若将来重启，从归档目录取回即可。

## Why

thinking 级别被写成了**路由级（provider 级）配置**，而它其实是**单个模型**的能力。

产线实证（cell `2b043ce050ca134c`，2026-11-13）：该 cell 的 profile 里

```yaml
        models:
          - id: deepseek-v4.1-flash
            reasoningEfforts: { low: low, medium: medium, high: high }
          - id: glm-5.3-flash
            reasoningEfforts: false        # 声明：非推理模型
        reasoning: high                    # ← 路由级，作用于该路由下的每一个模型
```

结果：`standard` 岗位的日更轮（`0 9 * * *`、`30 7 * * *`）每次都以
`pi-ai provider "volces" model "cohere/north-mini-code:free" does not support reasoning effort "high"`
失败——2026-11-10、11-11、11-13 各有记录，从未成功过。运营侧看到的只是"这个岗位从来不报数"。

为什么会写成路由级：`llm.effort.<provider>` 这个偏好键本身就是按 provider 存的，
`buildLlmProfile()` 在构造 profile 时把它投影成 `providers.<id>.reasoning`。
于是「为 deepseek 选的 high」成了「volces 这条路由所有模型的默认 high」。

代码里其实有两道**运行期**防护（`switchModelTo` 与 `switchEffortToInner` 各自校验目标模型），
但它们都只在"本次要切换"时才跑；**profile 里的路由级 `reasoning` 不经过任何校验**，
它在每次请求组装时就已经生效了。防护挡的是"切换"，漏的是"默认值"。

## What Changes

- thinking 级别 SHALL NOT 写入 provider 级配置。profile 里 MUST NOT 出现
  `providers.<id>.reasoning`；级别只能随**某一次模型选择**（`model/set` 的选择项、
  或初始化握手里的 `effort`）下发。
- 级别的持久化 SHALL 按模型寻址（`llm.effort.<provider>.<model>`），并在读取时
  回退到旧的 `llm.effort.<provider>`——旧键是一次性迁移源，不是长期语义。
- 下发前 SHALL 过唯一闸门（`server/effort-gate.js`）：目标模型 `reasoningEfforts`
  未声明该级别（含 `false` 与缺省）时，级别 MUST 被丢弃而不是发送；丢弃 SHALL 留一条
  命名的日志/通知，使"为什么这轮没有 thinking"可读。
- 自愈 SHALL 保留：读到不兼容的旧偏好时清掉该值，而不是每一轮都重新踩一次。
- 非推理模型 SHALL NOT 因别人的 thinking 选择而失败：它的请求里 MUST NOT 出现
  reasoning 参数，服务端能力声明（`reasoningEfforts: false`）SHALL 被尊重。

**BREAKING**：无。默认行为对"支持该级别的模型"逐字节相同；变化只发生在
"把级别发给不声明它的模型"这一种情况——它今天的结果是整轮失败。

## Capabilities

### New Capabilities

- `llm-thinking-level`: thinking 级别的归属、持久化寻址与下发闸门。

### Modified Capabilities

（无。）

## Impact

- `dsh-profile.js`：`buildLlmProfile()` 不再写 `p.reasoning`；读取偏好改为按模型寻址 + 旧键回退。
- `server/effort-gate.js`（新增）：唯一能力闸门（纯函数，可单测）。
- `dsh-bridge.js`：`setModel` / `restart` 在下发前过闸门（唯一咽喉，宿主侧任何短路径都绕不过）。
- `server.js`：启动恢复 thinking 级别时同样过闸门（已有等价判断，改为复用闸门）。
- 测试：profile 生成不产生路由级 `reasoning`（红→绿）；`setModel` 丢弃不支持的级别；
  旧键迁移只影响兼容的模型。
- 产线收益：`standard` 这类岗位从"每天必败"恢复为"每天成功"；任何用户改 thinking
  级别都不会再把同路由的非推理模型打挂。
