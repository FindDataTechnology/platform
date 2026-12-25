# component-adoption Specification

## Purpose

让「组件库支撑内部所有系统迭代开发」可度量、可逐仓推进：全系统接入清单、旧原语冻结棘轮门、迁移映射与真实页面迁移。

## ADDED Requirements

### Requirement: 全系统接入清单

仓库 SHALL 有一份机器可校验的内部系统接入清单（`docs/component-library-adoption.json` 或等价物），逐条列出每个 React/Astro 内部系统的 path、repo、stack、status、owner、sentinel；校验脚本 SHALL 核对清单项与仓库现状，未接入条目 MUST NOT 标为 done。

#### Scenario: 清单校验通过并枚举全量系统

- **WHEN** 运行 `node scripts/check-component-adoption.mjs --self-check`
- **THEN** 退出 0 并输出系统总数与各状态计数（含 13 个 React 与 5 个 Astro 系统）

#### Scenario: 负例：清单漏一个 React 系统

- **WHEN** 从清单删掉 `fd-wire/web` 并重跑校验
- **THEN** 校验非零退出并点名缺失的系统

### Requirement: 旧原语冻结（只减不增）

已接入系统 MUST 有哨兵（路由或测试）与 design-lint 门；对旧原语目录（如 `web/src/components/ui/*`）的新增引用 MUST 被 lint 判红并点名文件；旧原语文件 SHALL 标 `@deprecated`。

#### Scenario: 新增旧原语引用被判红

- **WHEN** 在已接入页面新增 `import { Button } from "@/components/ui/button"` 并运行 `node scripts/design-lint.mjs`
- **THEN** design-lint 非零退出并点名该文件

#### Scenario: 已迁移系统哨兵通过

- **WHEN** 运行已接入系统的哨兵测试
- **THEN** 退出 0 且哨兵路由无 console error

### Requirement: 旧原语到新库的迁移映射

仓库 SHALL 提供迁移映射表（`docs/component-library-migration.md`），逐项列出 `web/src/components/ui` 下全部原语到新库组件或保留原语的目的地；至少 1 个真实页面 SHALL 完成迁移并通过构建、单测与哨兵。

#### Scenario: 映射表覆盖全部旧原语

- **WHEN** 运行 `node scripts/check-migration-map.mjs`
- **THEN** 退出 0，`web/src/components/ui` 下全部原语（当前 25 个：19 旧原语 + DS 新增 6 个转发层）都有映射项

#### Scenario: 真实页面迁移验收

- **WHEN** 运行 `npm --prefix web run build` 与迁移页面相关测试
- **THEN** 全部退出 0，迁移页面不再 import `@/components/ui/*` 旧原语