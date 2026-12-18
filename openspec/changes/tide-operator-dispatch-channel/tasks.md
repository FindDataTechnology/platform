# Tasks

## 1. 派发通道
- [ ] 1.1 `scripts/tide-run-backlog.mjs`：`ROLE_AGENTS` 加 `operator: "tide-operator"`；`TASK_LEDGER_KINDS` 加 `operate`；`unroutableCardRolesOf` 的白名单自动跟随。
- [ ] 1.2 单测钉住「四处 kind 枚举一致」（ledger / gate / 探针 / plan parser），负例：漏一处必须红。

## 2. 交付判据
- [ ] 2.1 operate 卡的 gate：验收 = `notes/op-*.md` 存在且含判据命令与真实输出；缺则 block 并点名。
- [ ] 2.2 「破坏性动作先落计划」判据：证据里计划段必须在执行段之前（无计划段判 block）。

## 3. playbook 库
- [ ] 3.1 给 `tide-operator` 写六类 playbook skills（磁盘压力 / 镜像被 GC / Pod 驱逐 / 上游 502 / IdP 不可达 / 节点 NotReady），每类含判据命令 + 处置 + 回滚 + 证据格式 + 最近实测日期。
- [ ] 3.2 重铸 `tide-coding-roles` 包（cast --check + validate_manifest）并发布新版本。

## 4. 验证
- [ ] 4.1 `openspec validate tide-operator-dispatch-channel --strict`。
- [ ] 4.2 真机：`--role operator` 派一张真实运维卡（例如 cheap-8 磁盘巡检），证据文件落地、gate 判过、探针 byRole=operator。
