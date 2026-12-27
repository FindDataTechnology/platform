# Delta for video-generation-self-hosted-render-evidence

## Purpose

锁定 `us-vg-self-hosted-render`（自有算力渲染，成片可取回）故事的两条验收场景判据：按渲染时长/算力预算在自有算力上产出可取回成片并证明零外部生成服务调用，以及算力不足或超时时明确报「渲染未完成」、保留可续跑状态且不交付截断成片，作为 `video-generation-self-hosted-render-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: us-vg-self-hosted-render 以真实 CLI 探针为场景证据

`video-generation` 蓝图的 `us-vg-self-hosted-render`（自有算力渲染，成片可取回）SHALL 以真实 CLI（`scripts/video-render.mjs`）在临时声明工程上的预算渲染、未完成停止与同 `--out` 续跑行为为证据对象；两条场景判据 MUST 可执行，成片与声明不符、发生外部生成服务调用、未完成时交付截断成片或续跑成片不一致时 MUST 具名报红。

#### Scenario: A1 预算内渲染产出可取回成片且零外部生成服务调用

- **WHEN** 运行 `node scripts/test-video-generation-stories.mjs --story us-vg-self-hosted-render --scenario A1`（真实 CLI：`node scripts/video-render.mjs <project> --out <dir> --budget-seconds 30`）
- **THEN** 退出 0：exit 0、`output.avi` 可取回且字节大小/SHA-256 等于 manifest 声明、AVI 尺寸与帧数等于声明 canvas 与场景时长之和（总时长符合声明）、manifest `render.mode=self-hosted` 且 `externalServices=[]`、成功后无 `.render-state` 残留；零外部生成服务调用由两部分共同证明：①静态 import 图只允许 `lib/video-generation` 内部模块与 `node:crypto|fs|path|zlib|perf_hooks`；②通过 `--import` 预载 guard 把 `fetch`/`XMLHttpRequest`/`http(s).request`/`net.connect`/`tls.connect`/`dns.lookup`/`child_process.*` 全部替换为抛错函数并写入 armed 标记，渲染仍成功

#### Scenario: A2 算力不足或超时中途停止报「渲染未完成」并保留可续跑状态

- **WHEN** 运行 `node scripts/test-video-generation-stories.mjs --story us-vg-self-hosted-render --scenario A2`
- **THEN** 退出 0：真实 CLI 三段链路均成立：①`--max-frames 4` 触发算力不足 → exit 4，stdout `status=incomplete`、`reason=compute`、`completedFrames=4/9`、`resumable=true`，stderr 含「渲染未完成」与「算力不足」，输出目录不存在，`<out>.render-state` 中 `state.json` 标记 incomplete、journal 恰有 4 帧、`output.part.avi` 头部声明 9 帧但实际只有 4 帧；②`--budget-seconds 0.000001` 触发超时 → exit 4、`reason=timeout`、stderr 含「渲染未完成」与「超时」，输出目录仍不存在且状态保留；③同 `--out` 以 `--budget-seconds 30` 续跑 → exit 0、`resumedFrames` 等于超时后的已完成帧数、状态目录清理、成片与连续渲染的 baseline 字节一致（`output.sha256` 与 manifest frames 相同）