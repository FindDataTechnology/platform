# 模型训练 Pack 管理

## 安装后自检

1. 校验 Pack manifest：确认 `packs/model-training/manifest.json` 通过 `validatePackManifest`，且 `dashboards[]` 已嵌入与磁盘一致的管理看板。
2. 检查全局 Ability：确认 `abilityRefs` 里的 10 个 `model-training-*` 版本已发布到 Ability 注册表，并在 `#/abilities` 可见；Pack 只引用它们，不在 Pack 内部复制定义。
3. 打开 Pack Workbench 的「模型训练」看板，确认能力、技能与实时运行桥均可见；刷新按钮能请求运行时状态。
4. 核对本机能力面：需要真实训练时确认外部 trainer 与 GPU 资源就绪；未就绪时把状态标为未验证，而不是用 fixture 证明训练成功。

## 故障定位

- **Pack 安装后不显示**：先检查 `dashboards[]` 是否非空、`pack-overview` 文件是否存在且嵌入 HTML 与磁盘一致。
- **Ability 挂载失败**：检查 `abilityRefs` 的 id/range 是否能在注册表解析到 active 版本，以及 `#/abilities` 的挂载与契约事件。
- **门禁反复失败**：读取 `assess-export` / `apply-eval-gate` 的真实输出，按具名 blocker 回到数据或评估步骤，不自动放宽阈值。
- **推理端加载失败**：按 `resolve-active-adapter` 的 fail-closed 原因检查 active 指针、provenance 与文件摘要，不绕过校验加载权重。

## 管理边界

- 不把 Pack 当成模型仓库或训练调度器；训练执行、GPU 资源与推理服务由外部运行时提供。
- 不通过修改训练数据或评估集来让门禁变绿；确需重做时走新的导出/版本并保留审计。
- 不提供控制面写 HTTP API；晋升、回滚、训练执行只走显式 CLI 与门禁。

## 护栏

- 安装后未实证的能力必须标为未验证，不把 fixture 或单测当作用户可见面可跑的证据。
- 发现 Ability 或文件摘要不一致时 fail-closed，不跳过校验继续训练或加载权重。