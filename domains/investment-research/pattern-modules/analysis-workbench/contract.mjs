// @generated-by: domain-pattern/analysis-workbench@0.5.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "investment-research",
  "pattern": {
    "id": "analysis-workbench",
    "version": "0.5.0",
    "name": "分析决策型"
  },
  "applies_when": [
    "用户核心动作是分析、比较、评估、形成判断",
    "结论需要可复核：给出依据、口径、计算过程或校准证据",
    "需要持续跟踪对象或指标的变化"
  ],
  "blueprint_requires": [
    "分析对象与关键指标定义（口径、时间范围、单位）",
    "数据源与 schema 说明",
    "典型分析任务与期望产出（报告/图表/评级/建议）",
    "可复核要求：哪些结论必须能追到原始数据与计算"
  ],
  "frontend": {
    "pages": [
      "工作台（筛选/对象选择 + 图表 + 结论区）",
      "报告/详情页（结论、依据、口径、更新时间）"
    ],
    "principles": [
      "每个数字与结论都能点开到依据（数据来源、口径、计算）",
      "图表与表格可切换，图表不替代可核对的明细",
      "分析结果标明时间范围与口径版本"
    ],
    "i18n": "文案走平台多语言机制"
  },
  "abilities": {
    "domains": [
      "数据接入与规范化",
      "指标计算/分析（纯函数优先，可复跑）",
      "报告生成与导出"
    ],
    "contract_fields": [
      "输入数据版本与口径版本",
      "输出含结论、依据引用、可信度/局限说明"
    ],
    "gates": [
      "分析 Ability 有可复核样例且结果可复跑",
      "基准/校准记录齐备"
    ],
    "permissions": [
      "分析任务按登录态与配额控制；敏感数据按权限过滤"
    ]
  },
  "data_integration": [
    "数据源经平台数据/MCP/连接器接入",
    "分析结果与原始数据版本可关联追溯"
  ],
  "platform_bindings": {
    "schema": "platform-bindings/v1",
    "required": [
      {
        "capability": "connector-ability",
        "purpose": "数据源与外部系统统一接入，领域只提供 provider/映射"
      },
      {
        "capability": "credential-resolve",
        "purpose": "数据源与外部调用凭据按引用解析，禁止明文落库"
      },
      {
        "capability": "ability-runtime",
        "purpose": "分析 Ability 由平台统一运行时加载与执行"
      },
      {
        "capability": "ability-contract",
        "purpose": "分析 Ability 输入/输出契约按平台契约校验"
      },
      {
        "capability": "ability-manifest",
        "purpose": "分析 Ability 按平台 manifest 注册与发现"
      },
      {
        "capability": "rbac-decision",
        "purpose": "分析任务权限、敏感数据过滤走统一 RBAC 裁决点"
      },
      {
        "capability": "artifact-ledger",
        "purpose": "报告、图表与校准证据经统一产物账本记录与引用"
      },
      {
        "capability": "ability-i18n",
        "purpose": "工作台与 Ability 文案走平台多语言机制"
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
      },
      {
        "capability": "goal-loop",
        "purpose": "长程目标轮次、决策与执行适配复用平台 Goal Loop 账本与状态机"
      },
      {
        "capability": "ability-composition",
        "purpose": "按 Ability 组装范式交付能力包（contract+toolkit/components/dashboards），pack 仅按版本语义引用不复制实现"
      }
    ],
    "conditional": [
      {
        "capability": "notification-router",
        "when": "领域存在订阅、告警或持续跟踪通知时",
        "purpose": "通知必须经平台 router 与渠道 provider 发送"
      },
      {
        "capability": "usage-attribution",
        "when": "领域存在配额、计费或调用计量时",
        "purpose": "用量按平台 usage-attribution 归因"
      }
    ],
    "forbidden_reimplementations": [
      "自建明文凭据存储或绕过 credential-resolve 直接读取密钥",
      "自建通用通知通道/重试队列代替 notification-router",
      "绕过 rbac-decision 自行判定权限",
      "自建通用报告/证据账本代替 artifact-ledger"
    ]
  },
  "verification": [
    {
      "id": "reproducible-sample",
      "gate": "至少 2 个可复核样例从原始数据到结论全链路可复跑"
    },
    {
      "id": "evidence-chain",
      "gate": "结论可追到依据与口径"
    },
    {
      "id": "calibration",
      "gate": "基准/校准证据存在且与当前版本一致"
    },
    {
      "id": "freshness",
      "gate": "数据与计算结果的更新时间可查"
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
    "数据源新鲜度与样例回归",
    "结论依据链完整性巡检"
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
        "升级蓝图 pin 到 analysis-workbench@0.4.0",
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
