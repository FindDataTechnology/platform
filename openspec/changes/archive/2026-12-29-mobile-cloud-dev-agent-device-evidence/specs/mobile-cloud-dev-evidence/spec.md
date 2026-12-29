# mobile-cloud-dev-evidence Specification

## Purpose

锁定 mobile-cloud-dev 蓝图故事 `us-mcd-agent-device-layer`（agent 交互式设备层——开源 agent-device，Steel 同款形态）三条验收场景的可执行判据：A1 设备主机 doctor 全绿 + open/snapshot/press/screenshot/close 往返 + PNG 证据 + close 后无残留 lease；A2 不存在的设备名报错 DEVICE_NOT_FOUND 并点名设备、不派发到别的设备；A3 云端设备主机（proxy + ssh -L 路径）真调用记录可复现，且不把未实测的 Windows 原生 host 写进宣称面。

## ADDED Requirements

### Requirement: us-mcd-agent-device-layer 的验收以 agent-device 真跑回执为证据源

`us-mcd-agent-device-layer` 的三条场景 SHALL 以仓内可复跑命令产出的
`agent-device-device-layer-receipt/1` 回执与 PNG 字节为证据对象；回执字段
（doctor 检查项、五步 argv/退出码、PNG 签名/尺寸/sha256、close 后 session 与
connection 状态）MUST 逐项校验，不能只做文件存在性检查。

#### Scenario: A1 设备主机上 doctor 全绿 + 往返 + 无残留 lease
- **WHEN** 运行 `node scripts/test-mobile-cloud-dev-stories.mjs --story us-mcd-agent-device-layer --scenario A1`
- **THEN** 回执 doctor 全 pass（允许 info）、`open/snapshot/press/screenshot/close` 全部退出 0、PNG 真实可解码且 sha256/尺寸与回执一致、`close` 后立即查 `sessions=[]` 且 `residual_lease=false`；`.github/workflows/agent-device.yml` 含 macOS runner（iOS Simulator）与 ubuntu KVM（Android 模拟器）两条设备主机接线

#### Scenario: A2 不存在的设备名必须报错点名且不落到别的设备
- **WHEN** 运行 `node scripts/test-mobile-cloud-dev-stories.mjs --story us-mcd-agent-device-layer --scenario A2`
- **THEN** 回执里 `open --device <不存在设备名>` 退出码非 0、`error.code=DEVICE_NOT_FOUND`、`error.message` 点名该设备、`details.dispatched="no"`，且失败后没有残留 session

#### Scenario: A3 云端设备主机 proxy/ssh -L 真调用记录 + 不宣称未实测 host
- **WHEN** 运行 `node scripts/test-mobile-cloud-dev-stories.mjs --story us-mcd-agent-device-layer --scenario A3`
- **THEN** 回执 `host.transport=proxy+ssh-L`、记录 `ssh -L` 隧道命令与云端设备主机（fleet cheapN，本次实测 cheap4）+ `--platform android` 模拟器、doctor 全绿、五步退出 0、PNG 真实、`disconnect` 后 `connection_connected_after=false`；宣称面（workflow）不出现未实测的 Windows host 字样，proposal 写明「未实测 Windows 原生 host 前不得写进宣称面」