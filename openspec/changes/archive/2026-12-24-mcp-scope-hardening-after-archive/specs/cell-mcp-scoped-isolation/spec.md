# Delta: cell-mcp-scoped-isolation

## ADDED Requirements

### Requirement: off 组合的逐字节基线以合入时的 trunk 为准

`MCP_SCOPE_MODE` 缺失、`off` 或未知字面量时，MCP 组合的输出（`mcp.patch.yml` 与 `tool-filter.json`）SHALL 与「本次改动合入前的 trunk」在**同一夹具、同一环境变量钉定**下逐字节一致。基线提交 MUST 明确写在夹具注释里；基线提交早于 trunk 上与该输出相关的合法改动（例如远端条目的 `reconnect` 块、`startupTimeoutMs` 钉定）时，基线 MUST 在合入时的 trunk 上重捕，MUST NOT 沿用旧提交捕获的字节继续充当门。

#### Scenario: 三种关闭输入逐字节相等

- **WHEN** 以 `MCP_SCOPE_MODE` 缺失、`off`、未知字面量（如 `GROUP`）三种输入分别组合包含 `mcp.json` + DB 行 + focus + overlay 的夹具
- **THEN** 两次输出都与基线文件逐字节相等，比对器在一字节被篡改时必然失败

#### Scenario: 基线提交与 trunk 的关系必须可查

- **WHEN** 审阅该门
- **THEN** 夹具注释写明基线是在哪个提交上捕获、为何在该提交捕获，以及 trunk 侧哪些合法改动导致了重捕

### Requirement: per-preset 面损坏只收窄到 shared，不滑向并集

`tool-filter.json` 可解析但某个 preset 的 `mcpTools` 段不可读（非数组、非对象）时，该 preset 的工具面 SHALL 降级为「只放 `scope.shared` 列出的 server」，MUST NOT 落成以 `mcpTools` 键为 server 集的 closed face（那会把 shared 挡掉、把别的 preset 的私有键放进来）。`scope.shared` 不可知时 MUST 全拒；`denyTools` 仍生效；内建工具不受影响。

#### Scenario: 段损坏只放 shared

- **WHEN** 文档含 `scope.shared: ["s-shared","op-base"]`，而 `byPreset.a.mcpTools` 为字符串 `"corrupt"`
- **THEN** `preset a` 调 `s-shared` 的工具放行，调 `priv-b` 的工具给出可读拒绝（closed-world fail-closed），且不会被 `priv-b` 的条目「补成可见」

#### Scenario: 段损坏且 shared 不可知则全拒

- **WHEN** 文档只有 `byPreset.a.mcpTools: "corrupt"`、没有 `scope.shared`
- **THEN** `preset a` 的任何 MCP 调用都被拒，拒绝原因可读，内建工具照常

### Requirement: 私有面裁剪按会话档位确定性取舍

scope 过滤之后的私有 MCP server 超过硬限（30）时，裁剪 SHALL 按确定性档位取舍：在跑/流式回合所用 preset = 3，默认 preset = 2，其他活跃 preset = 1（显式 `presetPriorities` 优先于默认值），同档按名字升序丢弃；被丢条目 MUST 逐条点名并记原因；shared 基线 MUST 永不参与裁剪与计数。

#### Scenario: 档位压过名字序

- **WHEN** 默认 preset 的私有面与另一活跃 preset 的私有面合计超硬限
- **THEN** 先丢档位更低的（其他活跃 preset），同档才按名字序从尾部丢，默认 preset 的私有集优先保留

#### Scenario: 流式会话最高档

- **WHEN** 某个 preset 正被流式/在跑回合使用
- **THEN** 它的私有 server 档位为 3，先于默认 preset 与其他活跃 preset 保留

#### Scenario: shared 不计数不裁剪

- **WHEN** 组合集里 shared 基线条目很多、私有条目也超限
- **THEN** 裁剪只作用于私有条目，shared 条目数量与顺序不变