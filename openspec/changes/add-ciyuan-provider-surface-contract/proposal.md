## Why

词元（萬星·词元，`router.finddatatech.cloud`）的对外能力面契约已经分散成多条：`ciyuan-gateway-lanes`
（三车道）、`ciyuan-media-lane`（图像/视频）、`ciyuan-embedding-lane`（嵌入）、`ciyuan-capability-endpoint`
（能力快照）。这四条各自都写成了「实现归属 sub2api fork 仓，本 spec 为跨仓行为契约」，但它们**共同缺一句
话**：这些能力各自要从哪种上游获得、以及「换一家上游供应商」时对调用者意味着什么。

这个缺口在 2026-11 变得具体：需求从「一条 OpenAI-Next 通道」变成「多家渠道方的资源 + 语音/图像/视频/
embedding/reranking 全模态」。如果不先把契约写下来，动工的人（和审计的人）会各自解读"支持多渠道"是
什么——一方以为是「网关不再拒绝」，另一方以为是「上游全部可用」。

本 change 只写契约，不改代码：它把「多渠道」拆成两个可判定的问题——**准入面**（网关认不认这个模型名）
与**服务面**（上游是否真能服务）——并规定对调用者与对运营各自的语义。

## What Changes

- 新增跨仓契约 `ciyuan-provider-surface`（消费方视角）：
  - **准入 vs 服务 MUST 分离**：「网关不再拒绝」不等于「该模型可用」；消费方 MUST NOT 把前者当后者。
  - **换上游对调用者透明**：同一模型名背后的上游供应商变更，对外协议形状与响应语义 MUST 不变。
  - **失败归属可判别**：准入层拒绝（模型名不被承认）与上游失败（渠道不可用）MUST 在响应与观测面
    可区分，不允许都表现为「模型不存在」。
  - **能力面必须可读**：调用者 MUST 能从能力快照读出「某模态当前是否有可调度上游」，且「不知道」与
    「确实没有」 MUST 可区分（沿用既有 null ≠ false 口径）。
  - **计费口径不随渠道变化**：同一车道/模态的单价来源（分组价目）MUST 与上游供应商无关。
- 登记两条消费方义务（不在本 change 实现）：①各线接入时以「准入通过 ≠ 可用」为判据做降级；
  ②运维侧新增渠道时先登记模型族与平台，再看服务面是否可用。

## Capabilities

### New Capabilities

- `ciyuan-provider-surface`: 词元多渠道供货面的对外契约——准入面与服务面的分离、换上游的调用者透明性、
  失败归属可判别性、能力面可读性（含「不知道」与「没有」的区分）、以及计费口径与上游无关。

### Modified Capabilities

（无——`ciyuan-gateway-lanes` / `ciyuan-media-lane` / `ciyuan-embedding-lane` /
`ciyuan-capability-endpoint` 四条一字不改；本契约只补它们共同缺的「供货面」维度）

## Impact

- **代码**：零（本 change 只有 spec delta）
- **运行时**：零
- **消费方**：为各线接入提供统一判据；未接入前行为与今天一致
- **审计**：新增一条按「文件间一致性」核对的契约对象——审计时需对照 sub2api fork 仓的
  `ciyuan-lane-upstream-registry` 与 `ciyuan-model-family-registry` 两个 change 的实现，任何一侧
  单独改动即视为漂移
