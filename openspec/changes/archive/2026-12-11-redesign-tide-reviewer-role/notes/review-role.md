# Review Role 重构决策记录

本文件记录 `redesign-tide-reviewer-role` change 的关键取舍与挂账项，供后续维护者参考。

---

## 1. 留痕通道：方案 A（选）vs 方案 B（挂账）

**选定**：方案 A — 审核结论写 fd-memory shared 分区（`tide/<wave>/review/<change>` 页）

**为什么不是方案 B**：
- 方案 B 需要给 `recordReview` 接 HTTP/MCP 暴露，涉及 `server/fleet-mcp.js` TOOLS、`agent-runner/fleet-bridge-rows.js::FLEET_BRIDGE_SERVER_TOOLS`、`DEFAULT_ROLE_TOOLS.reviewer` 三处改动
- Bridge 面收窄语义需重新论证（目前 bridge 只把 `fd-memory` 透传，新增 `fleet` MCP 工具叶会破坏「最小权限」原则）
- 收益（SQLite 表可被 console 直读）在当前阶段小于成本
- **结论**：方案 B 挂账，不实施；留痕在 fd-memory，这是透明降级

---

## 2. OCR CLI 镜像安装：挂账

**现状**：cell 镜像当前无 `ocr`（Dockerfile 无此安装）

**取舍**：技能正文内置降级纪律（`command -v ocr` 失败 → 按 preview 纪律逐文件自审，报数写明 `ocr-unavailable`）

**为什么不装进镜像**：
- 镜像变更属独立 change（Dockerfile pin 安装 + 镜像 smoke）
- 技能先上、镜像后补，是透明降级而非假绿
- **结论**：镜像安装挂账，不实施

---

## 3. dsh 车道不消费 toolFace 的边界

**现状**：`resources.toolFace` 在 dsh 车道（非 ACP harness）没有消费点——声明了也不报错、不执行

**取舍**：仍在 pack 里声明六档 toolFace（orchestrate/docs/code/review/verify/merge），ACP 车道物化生效

**为什么不拦 dsh**：
- dsh 车道对 `resources.toolFace` 无消费点是已知边界，声明了也不报错、不执行
- 强行拦 dsh 会阻断现有流程，收益不大
- **结论**：notes 里写明边界，ACP 车道生效即可

---

## 4. 其余五岗 toolFace：一次性落齐

**决策**：六岗全部声明 toolFace（orchestrate/docs/code/review/verify/merge）

**为什么不只落审核岗**：
- 设计 D10 的 duty 矩阵是「六岗一次写全」的同一份调研产物
- `lib/pack-manifest.js` 的 `RESOURCE_TOOL_FACES` 枚举与 `acp-config-dir.js::TOOL_FACE_RULES` 已支持六档
- 分批落地会引入「五岗声明缺失 → 铸造时 SKIPPED → 以后补」的漂移风险
- **结论**：本 change 一次写全六岗，`cast --check` 与 `validateTideTopology` 均绿

---

## 5. tide-openspec-workflow 技能回填 template.json

**背景**：origin/main 的 `--check` 红：`drifted keys = ['skills', 'agents']`——template.json `skills[]` 为空，而 manifest.json 带 `tide-openspec-workflow`

**动作**：把 manifest 的技能正文搬回 template.json `skills[]`，再叠加两件新技能

**红线扫描修正**：原技能含内部路径（`/Users/chengsishi/finddata`、`openspec/` 等），触发 `skill_redline_scan.py` L1 泄密类报错，已改为业务语义描述（如「本仓」「平台侧」）

---

## 6. 两件 vendor 技能内联 + provenance pin

| 技能 | 源仓库 | revision (40-hex) | license |
|------|--------|-------------------|---------|
| ponytail-review | github.com/DietrichGebert/ponytail | 14f133a35df6c6e629faaec19135c0aa79d05665 | MIT |
| ocr-code-review-delegate | github.com/alibaba/open-code-review | 6bb0753a002fc6277ddb93be8980cba580362eab | Apache-2.0 |

**为什么内联不引用**：pack 契约只允许引用自己声明的技能；内联让技能随 pack 版本走、跨机器一致；两者都是纯文本，无 scripts 依赖物化

---

## 7. 验收清单（可离线判）

- ✅ `cast_fleet_template.py tide/tide-coding-roles --check` → CHECK OK
- ✅ `cast_fleet_template.py tide/tide-coding-fleet --check` → CHECK OK
- ✅ `validate_manifest.py` 两包均绿
- ✅ `check_en_coverage.py` 两包均全覆盖
- ✅ `validateTideTopology` 对真实两 manifest 绿
- ✅ `test_tide_build_gate.py` 7 例全绿
- ✅ `server/tide-topology.test.js` 16 例全绿
- ✅ 无 `recordReview` 字样出现在 persona/promptTemplate（仅 wave-ledger.js 定义与 workbench 测试保留）

---

## 8. 后续解锁条件

| 挂账项 | 解锁条件 | 责任方 |
|--------|----------|--------|
| 方案 B：recordReview HTTP/MCP 暴露 | console blocked 计数成为硬需求 + bridge 面收窄语义论证完成 | 主理人/平台组 |
| OCR CLI 镜像安装 | Dockerfile pin 安装 + 镜像 smoke 通过 | 运维/镜像组 |
| dsh 车道 toolFace 消费 | dsh harness 接入 `applyToolFaceSettings` 或同等机制 | harness 组 |

---

## 9. 收口补记（duty 面双向、工具链修正、两处口径）

- **duty 面是双向的（本次补的判据）**：`validateTideTopology` 原先只判「声明 ⊆ duty 上限」（`TIDE_ROLE_MCP_TOOLS_WIDEN`）。那样删掉审核岗的 `memory_write_page` 不会红——正是 spec「`TIDE_ROLE_TOOLS` 与 pack `mcpTools` 双处声明，缺一处判红」要堵的口子。现在 duty 面同时是下限：`TIDE_ROLE_TOOLS[role]` 授予而 pack 未声明的工具报 `TIDE_ROLE_MCP_TOOLS_REQUIRED`，并点名角色与工具。两方向各实跑一次（`server/tide-topology.test.js` 各一条用例 + 任务 3.2 的两次真 manifest 实验）。
- **`check_en_coverage.py` 两处缺陷（本次顺手修）**：①`run()` 引用了 `_module()` 的局部变量 `cands`，缺模块时抛 `NameError` 而不是报「判不出」；②`--paas` 默认值拼成 `<repo>/../finddata/paas`（多一层 `finddata`），任何工作树布局都指错。修法：抽出 `_candidates()` 供两处共用；`--paas` 默认按 `PAAS_REPO` → `PAAS_ROOT` → 兄弟检出解析。自检 3/3 绿。
- **本地铸造要两个环境变量，不是一个**：`cast_fleet_template.py` 的拓扑闸认 `PAAS_ROOT`，`validatePackManifest` 包装器认 `PAAS_REPO`。本机 `/Users/chengsishi/finddata/paas` 检出既缺 `server/tide-topology.js`，`lib/pack-manifest.js` 也还不认 `resources.toolFace`——只设 `PAAS_ROOT` 会得到假红 `agent resources has unknown dimension 'toolFace'`。两个都指向含这两样的 worktree 才能判绿。
- **声明名 vs 上游 frontmatter 名**：`ocr-code-review-delegate` 的正文 frontmatter 是上游的 `name: open-code-review-delegate`，pack 声明名是 `ocr-code-review-delegate`。物化以声明名为准（`skill-materialize.js::renderSkillMd` 里 `kept.name = name` 覆盖），运行时看到的是声明名；正文保持上游原字节，便于 provenance 对账。
