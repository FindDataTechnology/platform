# 设计：真知库/永忆检索 adapter 与待补回流

遵循已落地的 live-stage ability 契约：通用能力（stage-present / intro-corpus / voice-tts）不变，频道差异与新增集成均落在 adapter 与配置，不复制能力实现。真机根为 Windows `D:\live-stage\`（SSH: `chengsi@100.64.0.10`），Mac 工作副本 `/tmp/live-probe/stage/`；仓内 `abilities/live-stage/` 保存契约、测试与真机证据快照。

## 验收原则
- 每条验收命令在仓内 `node --test` 可执行，且覆盖真机/真链路读数或明确负例；
- 不把本地快照冒充真机实测；不可达的外部依赖必须 fail loud 或明确降级，不伪造成功。
