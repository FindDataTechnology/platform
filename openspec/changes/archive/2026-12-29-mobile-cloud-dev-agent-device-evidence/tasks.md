# Tasks

## 1. 故事证据载体与 A3 回执

- [x] 1.1 为 change `mobile-cloud-dev-agent-device-evidence` 补 `proposal.md`（frontmatter `stories: [us-mcd-agent-device-layer]` + `## Stories` 段 + 边界声明），使 `links.changes` 关系可被 `check-product-blueprint.mjs changes` 识别
- [x] 1.2 在云端设备主机 `cheap4`（KVM Android 11 模拟器）上真跑 `agent-device proxy` + 客户端 `ssh -L` 隧道，跑通 `open→snapshot→press→screenshot→close→disconnect`，落盘 `receipts/agent-device-proxy-ssh-l-android-cloud-2026-12-29.{json,png}`
- [x] 1.3 `lib/agent-device-device-layer.js` 新增 `validateCloudProxyHost`（A3 主机侧判据：proxy+ssh-L / ssh -L / fleet cheapN 主机 / 回环 URL / android），`scripts/test-mobile-cloud-dev-stories.mjs` 的 A3 判据改读 2026-12-29 回执并复用该函数，`lib/agent-device-device-layer.test.mjs` 补单测
- [x] 1.4 同步 `specs/mobile-cloud-dev-evidence/spec.md` 的 A3 口径（fleet `cheapN`，本次实测 `cheap4`）

## 2. 验证

- [x] 2.1 `node --test lib/agent-device-device-layer.test.mjs` 全部 pass
- [x] 2.2 `node scripts/test-mobile-cloud-dev-stories.mjs --story us-mcd-agent-device-layer --scenario A1|A2|A3` 三条均 `pass`
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs mobile-cloud-dev-agent-device-evidence`、`openspec validate mobile-cloud-dev-agent-device-evidence --strict`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/mobile-cloud-dev.yaml`、`git diff --check` 通过
- [x] 2.4 补全 `docs/tide/sprints/sprint-20261229-092128/pkt-019-change-summary/instance.json`（status=review）

## Workflow follow-up

- 归档 change 时将 `specs/mobile-cloud-dev-evidence/spec.md` 合并到 `openspec/specs/` 对应位置，并确认 Goal Loop 扫描不再出现 `us-mcd-agent-device-layer` 缺口。
- 故事 `status` 仍为 `draft`：CI 的 macOS runner（iOS Simulator）与 ubuntu KVM（Android 模拟器）两条设备主机接线尚未实跑，首次实跑后把 run 链接补进本 change 再评估是否升 `verified`。
- 若后续需要 Windows 原生 host 宣称，先在真实 Windows host 上跑出同等回执，再改宣称面。