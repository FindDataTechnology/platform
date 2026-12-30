# 模型训练全局 Ability 目录

这里的 10 份 `ability/1` manifest 是「模型训练」能力域的全局、可版本化定义；`packs/model-training` 只通过 `abilityRefs` 引用它们，不复制训练内核。

## 能力清单

| Ability | 覆盖阶段 | 主要命令 |
| --- | --- | --- |
| `model-training-lineage` | 训练数据谱系与挂载快照 | `collect-ability` |
| `model-training-data-export` | 导出、校验、合并、差异与就绪门禁 | `export-training` / `validate-export` / `merge-export` / `diff-export` / `assess-export` |
| `model-training-package` | 训练包打包与完整性校验 | `package-export --require-ready` / `validate-package` |
| `model-training-job` | 训练作业准备与外部 trainer 执行 | `prepare-training-job` / `run-training-job` |
| `model-training-eval-set` | 冻结 held-out 评估集与防泄漏校验 | `export-eval-set` / `validate-eval-set` |
| `model-training-eval-report` | 逐 ability 评估报告与多报告稳健性 | `build-eval-report` |
| `model-training-eval-gate` | 评估阈值门禁与晋升裁决 | `apply-eval-gate` |
| `model-training-adapter-registry` | Adapter provenance、注册表与显式回滚 | `validate-adapter-registry` / `adapter-status` / `rollback-adapter` |
| `model-training-adapter-consumption` | Active adapter 只读消费解析（fail-closed） | `resolve-active-adapter` |
| `model-training-loop-api` | 闭环确定性索引与只读 API | `index-exports` |

## 发布与校验

```bash
# 校验单份 manifest（不需要数据库）
facet ability validate --file abilities/model-training/<id>.json

# 发布到本机 FACET Ability 注册表（stable 通道）
facet ability publish --file abilities/model-training/<id>.json \
  --url postgres://chengsishi@127.0.0.1:5432/facet \
  --published-by model-training-pack
```

约定：

- 每份 manifest 均为 `schema: "ability/1"`、`version: "1.0.0"`、`domain: "model-training"`。
- 命令契约以 `zhiyantai-internal` 仓库 `python scripts/bench_obs.py <command> --help` 的真实输出为准。
- 真实 GPU QLoRA/SFT 与权重加载是外部资源边界；fixture 只验证契约，不冒充真实训练结论。
- 发布新版本走不可变版本发布；跨 major 需声明 `compatibility.breaking: true`。