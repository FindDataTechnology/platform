# facet-video-pack Specification

## Purpose

视频/内容制作任务经 FACET 通用派发内核的 content/video pack 统一派发、收敛与结算：
与编程任务共享槽位、租约、心跳、结算与台账，但不套用 Tide 的编程门禁。

## ADDED Requirements

### Requirement: content/video pack 以落盘产物与 video job 完成态收敛结算

`server/content-pack.js` MUST 注册为 FACET dispatch pack `content`（别名含 `video`），默认 agent `content-producer`，
gate MUST 检查 `artifact-exists` 与 `video-job-completed`。
artifact 文件真实落盘且非空时 `artifact-exists=pass`；附已完成 `videoJobId` 时 `video-job-completed=pass`，
未挂 job 时 `not_applicable`；GATE 通过则任务落 done。

#### Scenario: acc-jc-fp-1 视频任务卡带落盘 artifact（可附已完成 videoJobId）

- **WHEN** 通过 content pack 派发并收敛结算
- **THEN** `artifact-exists=pass`；附已完成 videoJobId 则 `video-job-completed=pass`，否则 `not_applicable`，任务落 done

### Requirement: running job 不收敛；artifact 缺失 GATE 判 block

`videoJobId` 对应 job 仍在 running 时，收敛 MUST 判 `not_converged/video_job_running`，任务保持 ready 不落 done；
GATE 时 artifact 缺失或为空 MUST 使 `artifact-exists=fail`、gate verdict=block、任务落 blocked。

#### Scenario: acc-jc-fp-2 job 仍在 running 或 GATE 时 artifact 缺失

- **WHEN** 尝试结算该视频任务
- **THEN** running 时保持 ready 不落 done；产物缺失时 GATE block 落 blocked
