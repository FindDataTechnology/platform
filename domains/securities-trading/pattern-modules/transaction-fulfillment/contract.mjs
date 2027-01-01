// @generated-by: domain-pattern/transaction-fulfillment@0.5.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "securities-trading",
  "pattern": {
    "id": "transaction-fulfillment",
    "version": "0.5.0",
    "name": "交易履约型"
  },
  "applies_when": [
    "用户核心动作是下单、确认、履约、售后等带状态推进的业务",
    "涉及资产/权益变更或外部渠道（支付、物流、交易所、平台）",
    "需要幂等、对账、可追溯与风控"
  ],
  "blueprint_requires": [
    "核心实体与订单/合约状态机定义（状态、事件、迁移条件）",
    "外部渠道清单与各自约束（限额、时限、不可逆点）",
    "账本与对账口径",
    "售后/退款/撤销规则与风控边界"
  ],
  "frontend": {
    "pages": [
      "下单/确认页（费用、规则、不可逆点明示）",
      "订单与售后页（状态时间线、可执行动作、凭证）"
    ],
    "principles": [
      "每个不可逆动作前明示后果并二次确认",
      "订单状态与可执行动作由状态机驱动，不在前端自行推断",
      "金额、数量、单位与账本口径一致"
    ],
    "i18n": "金额/日期/文案走平台多语言与本地化机制"
  },
  "abilities": {
    "domains": [
      "实体与订单状态机",
      "渠道履约与回调处理",
      "账本与对账",
      "风控与限额"
    ],
    "contract_fields": [
      "订单 id、状态、金额/数量、渠道单号、幂等键、审计轨迹"
    ],
    "gates": [
      "状态迁移只经状态机，非法迁移被拒",
      "渠道回调幂等、可重放不重复记账"
    ],
    "permissions": [
      "写操作按角色与限额控制；退款/撤销按审批级别"
    ]
  },
  "data_integration": [
    "外部渠道凭证走凭据管理，不入库明文",
    "回调与轮询均可对账，不一致进挂账列表"
  ],
  "platform_bindings": {
    "schema": "platform-bindings/v1",
    "required": [
      {
        "capability": "connector-ability",
        "purpose": "支付/物流/交易/平台等外部渠道经平台 connector provider 适配"
      },
      {
        "capability": "credential-resolve",
        "purpose": "渠道密钥与证书按引用解析，禁止明文入库"
      },
      {
        "capability": "rbac-decision",
        "purpose": "写操作、退款、撤销与限额审批走统一 RBAC 裁决点"
      },
      {
        "capability": "ability-runtime",
        "purpose": "交易与履约 Ability 由平台统一运行时加载"
      },
      {
        "capability": "ability-contract",
        "purpose": "状态机与履约 Ability 契约按平台规范定义"
      },
      {
        "capability": "ability-manifest",
        "purpose": "交易 Ability 按平台 manifest 注册与发现"
      },
      {
        "capability": "artifact-ledger",
        "purpose": "回执、对账样例与执行证据经统一产物账本留档"
      },
      {
        "capability": "ability-i18n",
        "purpose": "订单、售后页面与文案走平台多语言机制"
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
        "when": "存在回调失败、退款或售后状态通知时",
        "purpose": "通知必须经平台 router 与渠道 provider 发送"
      },
      {
        "capability": "usage-attribution",
        "when": "存在手续费、配额或计费口径时",
        "purpose": "用量按平台 usage-attribution 归因"
      },
      {
        "capability": "audit-trail",
        "when": "存在多租户合规审计要求时",
        "purpose": "审计记录使用平台租户审计能力，不单独发明审计格式"
      }
    ],
    "forbidden_reimplementations": [
      "自建支付/物流/交易所通道抽象代替 connector provider",
      "明文保存渠道密钥或证书",
      "绕过 rbac-decision 自行判定退款/撤销/审批权限",
      "自建通用通知与重试队列代替 notification-router"
    ]
  },
  "verification": [
    {
      "id": "state-machine-tests",
      "gate": "状态机全迁移路径有测试，非法迁移被拒"
    },
    {
      "id": "idempotency",
      "gate": "重复提交/重复回调不产生重复扣减或重复状态"
    },
    {
      "id": "reconciliation",
      "gate": "对账任务可跑并产出差异清单"
    },
    {
      "id": "after-sales-path",
      "gate": "退款/售后主路径有端到端样例"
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
    "挂账/对账差异巡检",
    "渠道可用性与回调失败巡检"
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
        "升级蓝图 pin 到 transaction-fulfillment@0.4.0",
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
