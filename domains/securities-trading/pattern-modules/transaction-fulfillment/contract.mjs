// @generated-by: domain-pattern/transaction-fulfillment@0.3.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "securities-trading",
  "pattern": {
    "id": "transaction-fulfillment",
    "version": "0.3.0",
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
    }
  ],
  "patrol": [
    "挂账/对账差异巡检",
    "渠道可用性与回调失败巡检"
  ],
  "migrations": [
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
