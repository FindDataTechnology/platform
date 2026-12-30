# Tasks

## 1. 实现与证据载体

- [x] 1.1 新增 `lib/artifact-delivery-refs.js`：内容哈希引用（`sha256:<hex>`）、确定性对象键（`<prefix>/sha256/<hex>`）、`deliverArtifact`（`hasObject` 判重 → `putObject` → 成功后原子更新引用映射；失败返回 `ok:false` + 待重试记录 + 不写映射）、`retryPendingArtifacts`、目录/S3 对象存储适配器与引用映射/待重试日志读写
- [x] 1.2 新增 `scripts/artifact-delivery.mjs` 运维 CLI：`deliver`/`retry`/`show`，支持 `--store-dir` 本地目录对象存储或 `ARTIFACT_S3_*` 环境变量的 S3 适配器，输出 JSON 与 0/1/2 退出码
- [x] 1.3 新增 `test/artifact-delivery-refs.test.mjs`：A1/A2 命名验收用例（同产物交付两次同一 ref 且只有一个对象/一次 PUT、不可达 store 抛错/503/真 S3 回环关闭端口三种失败路径、待重试记录落盘、既有映射字节不变、恢复后重试、CLI 子进程执行）
- [x] 1.4 新增 `openspec/changes/artifact-delivery-refs/acceptance.yaml`，以 `command-succeeds` 覆盖 `us-wxr-artifact-delivery` 的 A1/A2 两条场景
- [x] 1.5 新增 `openspec/changes/artifact-delivery-refs/specs/artifact-delivery-refs/spec.md` 规格增量（归档时合并进主规格；不预建同名主规格以免 change/spec 同名导致 `openspec validate` 歧义）
- [x] 1.6 补全 `docs/tide/sprints/sprint-1798605728980/pkt-010-change-summary/instance.json` 与 `docs/tide/sprints/sprint-1798605728980/pkt-010-architecture-impact/instance.json`（status=review）

## 2. 验证

- [x] 2.1 `node --test test/artifact-delivery-refs.test.mjs` → `tests 6 / pass 6 / fail 0`
- [x] 2.2 `node scripts/check-story-acceptance-decl.mjs artifact-delivery-refs` → `2 scenario declaration(s) valid`
- [x] 2.3 `openspec validate artifact-delivery-refs --strict` → valid
- [x] 2.4 `git diff --check` 与文档对象校验（对象实例 blocks schema / refs 可解析 / 无占位符）

## Workflow follow-up

- 归档时由 OpenSpec 将 delta 规格合并进 `openspec/specs/artifact-delivery-refs/spec.md`；故事 `us-wxr-artifact-delivery` 的 `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算，不手改 `verified`。
- 真实 S3/RustFS 对象存储写入需要部署侧 `ARTIFACT_S3_*` 凭据；无凭据时以自包含判据（目录对象存储 + 真 S3 适配器不可达路径）为准，不把未实测的线上写入写成已验证。