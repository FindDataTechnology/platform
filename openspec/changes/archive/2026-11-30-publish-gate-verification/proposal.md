# Proposal

## Why

`pack-verification-deeds` 建好了逐次验证的存储与读面，但没有生产着。发布校验本身就是一次真实的、可复算的确定性检查——每次成功发布都应留下一条验证记录，让验证类实绩自然产生，而无需外部系统先接入。

## What Changes

- 发布成功后（通过全部发布闸），记录一条 `publish-gate` 验证：`passed: true`、`source: publish-gate`、`evidenceRef: validate:v<version>`。
- 记录为失败不阻断发布（fire-and-forget）；失败的发布本就不落库、不产生记录。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `pack-deeds-evidence`: 新增「发布校验记录为一次验证」要求。

## Impact

- `gateway/packs.js` 发布路由一处记录调用；无运行时契约变化，读面复用既有 deeds。
