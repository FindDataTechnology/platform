// @generated-by: domain-pattern/transaction-fulfillment@0.2.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "securities-trading",
  "pattern": {
    "id": "transaction-fulfillment",
    "version": "0.2.0",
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
    }
  ],
  "patrol": [
    "挂账/对账差异巡检",
    "渠道可用性与回调失败巡检"
  ],
  "migrations": []
};
