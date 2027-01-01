// @generated-by: domain-pattern/execution-tooling@0.5.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "video-creation",
  "pattern": {
    "id": "execution-tooling",
    "version": "0.5.0",
    "name": "执行工具型"
  },
  "applies_when": [
    "用户核心动作是提交任务或素材，得到一个产物（文档、代码、视频等）",
    "执行过程有副作用，需要权限、沙箱、配额与可追溯回执",
    "失败可重试、可回滚或可人工接管"
  ],
  "blueprint_requires": [
    "动作清单：每个动作的输入、输出、执行前提与限制",
    "执行环境要求（沙箱/本机/云端）与权限边界",
    "配额与计费口径（如有）",
    "失败类型与重试/回滚/接管策略"
  ],
  "frontend": {
    "pages": [
      "任务提交页（输入/参数/预览）",
      "任务与产物页（进度、回执、产物下载/再编辑入口）"
    ],
    "principles": [
      "执行前展示影响范围与权限要求，执行后给出可核对回执",
      "长任务显示真实阶段进度，不伪造完成",
      "失败给可操作原因与下一步（重试/改参/接管）"
    ],
    "i18n": "文案走平台多语言机制"
  },
  "abilities": {
    "domains": [
      "动作契约与调度（提交、排队、状态机）",
      "执行器适配（每类执行环境一个适配器）",
      "产物与回执存储"
    ],
    "contract_fields": [
      "任务 id、动作 id、输入摘要、状态、错误码、产物引用"
    ],
    "gates": [
      "每个动作契约有真实执行样例",
      "审批/权限路径被执行器强制校验"
    ],
    "permissions": [
      "按动作风险分级：只读/可逆/需审批/禁止"
    ]
  },
  "data_integration": [
    "执行环境经平台沙箱/本机执行器接入，不绕过权限层"
  ],
  "platform_bindings": {
    "schema": "platform-bindings/v1",
    "required": [
      {
        "capability": "ability-runtime",
        "purpose": "动作契约与执行器由平台统一运行时加载和执行"
      },
      {
        "capability": "ability-contract",
        "purpose": "动作输入/输出/错误码按平台契约定义"
      },
      {
        "capability": "ability-manifest",
        "purpose": "动作与执行器按平台 manifest 注册与发现"
      },
      {
        "capability": "rbac-decision",
        "purpose": "审批、权限分级与执行前校验走统一 RBAC 裁决点"
      },
      {
        "capability": "credential-resolve",
        "purpose": "执行环境凭据按引用解析，禁止明文保存"
      },
      {
        "capability": "artifact-ledger",
        "purpose": "产物、回执与下载引用经统一产物账本记录"
      },
      {
        "capability": "goal-loop",
        "purpose": "异步任务排队、状态推进与重试接入平台 goal-loop/work ledger"
      },
      {
        "capability": "ability-composition",
        "purpose": "按 Ability 组装范式交付能力包（contract+toolkit/components/dashboards），pack 仅按版本语义引用不复制实现"
      },
      {
        "capability": "notification-router",
        "purpose": "任务完成、失败与待接管通知经平台通知 router 发送"
      },
      {
        "capability": "usage-attribution",
        "purpose": "配额、计费与调用计量按平台 usage-attribution 归因"
      },
      {
        "capability": "ability-i18n",
        "purpose": "任务提交与产物页面文案走平台多语言机制"
      },
      {
        "capability": "domain-pattern-engine",
        "purpose": "领域范式校验、pin 升级/迁移、模块契约物化与验收门评估统一走构造器，不另造第二套范式解释器"
      },
      {
        "capability": "orchestration-mode",
        "purpose": "长程任务按可版本化 Mode 契约编排，模式选择/校验/快照统一从注册表读取"
      },
      {
        "capability": "sprint-packetization",
        "purpose": "按蓝图/领域/模块边界切出互不重叠的工作包并在 18 槽并发池内调度"
      },
      {
        "capability": "acp-dispatch-policy",
        "purpose": "按 change 体量与现场信号选择 single/small-batch/goal-session 派发机制"
      },
      {
        "capability": "verification-bindings",
        "purpose": "故事场景到测试/证据的绑定与分片审计统一由验证清单内核仲裁"
      },
      {
        "capability": "work-narrative",
        "purpose": "Goal Loop/change/work/fleet 同源投影成人类看板与智能体上下文包，长程任务跨会话不丢上下文"
      },
      {
        "capability": "goal-gap-scan",
        "purpose": "从蓝图故事、OpenSpec change 与巡检缺口确定性扫描出目标轮次候选"
      }
    ],
    "conditional": [],
    "forbidden_reimplementations": [
      "自建任务状态机/队列代替 goal-loop 与 work ledger",
      "自建产物存储/回执格式代替 artifact-ledger",
      "绕过 rbac-decision 自行判定审批或权限",
      "明文保存执行环境凭据"
    ]
  },
  "verification": [
    {
      "id": "e2e-run",
      "gate": "至少 1 条主链路任务端到端真跑通并留回执"
    },
    {
      "id": "failure-path",
      "gate": "失败与重试/回滚路径有样例记录"
    },
    {
      "id": "permission-gate",
      "gate": "未授权调用被执行器拒绝"
    },
    {
      "id": "platform-bindings",
      "gate": "领域模块必须绑定并复用范式声明的平台公共能力，且绑定证据有效"
    },
    {
      "id": "orchestration-mode-ready",
      "gate": "长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力"
    },
    {
      "id": "orchestration-story-ready",
      "gate": "领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事"
    },
    {
      "id": "verification-bindings",
      "gate": "领域 ready 故事的场景已登记 verification/bindings 验证绑定"
    },
    {
      "id": "solution-iteration",
      "gate": "领域 solution-design 实例与确定性巡检闭环健康"
    },
    {
      "id": "ability-composition",
      "gate": "领域按能力组装范式声明 ability-kits 模块并绑定平台 ability-composition 能力"
    }
  ],
  "patrol": [
    "执行器可用性与任务积压巡检",
    "样例任务回归与回执完整性检查"
  ],
  "migrations": [
    {
      "from": "0.4.0",
      "to": "0.5.0",
      "steps": [
        "试点域先运行 node scripts/domain-pattern-transition.mjs plan --pattern <id> --from 0.4.0 --to 0.5.0 生成按域隔离的过渡工作包（共享 map 由 integrator 串行写）",
        "运行 node scripts/domain-pattern-transition.mjs apply --domain <域> --pattern <id> --from 0.4.0 --to 0.5.0 --write 升级 pin、物化 ability-kits 骨架并登记 ability-composition 模块证据",
        "按领域蓝图故事补齐能力交付面（toolkit/components/dashboards）与 pack abilityId@range 语义引用、验证绑定分片",
        "运行 node scripts/domain-pattern.mjs verify --domain <域>、check-domain-patterns --strict、check-platform-capabilities 复核"
      ]
    },
    {
      "from": "0.3.0",
      "to": "0.4.0",
      "steps": [
        "升级蓝图 pin 到 execution-tooling@0.4.0",
        "运行 apply --upgrade --scaffold --write 物化编排模块契约与骨架",
        "为编排模块登记平台能力绑定证据与 verification/bindings 场景绑定",
        "运行 node scripts/domain-orchestration.mjs verify --all 与 check:domain-patterns --strict 复核"
      ]
    },
    {
      "from": "0.2.0",
      "to": "0.3.0",
      "steps": [
        "为每个模块 implementation.json 增加 platform_bindings 能力绑定及证据路径",
        "运行 apply --upgrade --scaffold --write 升级 pin 并重写 contract.mjs",
        "运行 verify --domain <id> 与 check-domain-patterns --strict 复核 platform-bindings 门"
      ]
    }
  ]
};
