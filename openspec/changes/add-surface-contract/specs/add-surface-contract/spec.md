# add-surface-contract Specification

## Purpose

把交互面的所有权落在仓内：表面契约覆盖 workbench / dashboard / entry / object，FD components 与契约层
成为两个前端可依赖的包，界面实现只有一个入口且由构建期闸门判死。本规格只锁规范与接线，不锁具体界面。

## ADDED Requirements

### Requirement: 表面契约覆盖工作台与看板

`packages/ds/contract/surfaces.json` SHALL 声明 `workbench` / `dashboard` / `entry` / `object` 四类表面，
每类带 `title`、`allowed`（组件白名单）、`maxRung` 与反模式清单；`detail` 保留但标记 deprecated，
并指向 `object`。未知 surface MUST fail-closed。

#### Scenario: 四类表面进入契约且契约闸门通过

- **WHEN** 运行 `npx ds verify --full` 与 `npx ds contract`
- **THEN** 校验 exit 0；四类表面均存在且字段完整；`ds contract` 判定为 minor（新增表面）而非 major

#### Scenario: 越界组件被拒绝并给出替代

- **WHEN** 一份 `dashboard` 表面页面使用不在 allowed 集内的组件（如 `FormDialog`）
- **THEN** `npx ds lint` exit 非零，错误码 `SURFACE_COMPONENT_NOT_ALLOWED`，消息含该 surface 允许的替代组件

#### Scenario: 未知表面不被默认放行

- **WHEN** 使用未声明的 surface 名（如 `console`）校验或渲染
- **THEN** 报 `SURFACE_UNKNOWN` 并拒绝，不按默认表面通过

### Requirement: FD components 与契约层被主链路依赖

两个前端 SHALL 直接依赖 `@finddatatechnology/facet-components` 与仓内契约产物；`web/src/components/ui/*`
MUST 只保留 re-export；`facet/web` MUST NOT 通过路径别名引用 `web/src`。

#### Scenario: 两个前端构建通过且 components/ui 无实现体

- **WHEN** 运行 `npx ds verify --full` 与 `npm run build`（`web/`、`facet/web/`）
- **THEN** 全部 exit 0；`web/src/components/ui/*.tsx` 每个文件只含 re-export；`fleet` 报表显示的收敛仓数不减少

#### Scenario: FACET 脱离壹座源码仍可渲染

- **WHEN** 删除 `facet/web/vite.config.ts` 中的 `WEB_SRC` 别名并构建
- **THEN** 构建 exit 0，启动后首页与一个详情页渲染成功；构建日志与产物中不出现解析到 `web/src` 的模块

### Requirement: 界面实现只有一个入口（导入闸门）

`ds lint:imports` SHALL 拒绝三类写法并给出修复建议：`import ... from "antd"`、
跨包引用业务源码（`../../web/src/...` 或等价别名）、`components/ui/` 下新增含实现体的文件。

#### Scenario: 三类违规各自被拒

- **WHEN** 在示例目录分别写入 `import { Button } from "antd"`、`from "../../web/src/lib/x"`、
  新增 `components/ui/demo.tsx` 含实现体，运行 `npx ds lint:imports`
- **THEN** exit 非零，逐条输出文件/行号与错误码 `IMPORT_THIRD_PARTY_UI` / `IMPORT_CROSS_APP_SOURCE` / `COMPONENT_COPY`，
  每条附替换写法

#### Scenario: 真实代码零误报

- **WHEN** 对 `web/src` 与 `facet/web/src` 的真实代码运行同一命令（先完成接线）
- **THEN** exit 0，且输出中无任何 warning 级误报
