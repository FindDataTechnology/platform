// @generated-by: domain-pattern/retrieval-catalog@0.3.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "gov-politics",
  "pattern": {
    "id": "retrieval-catalog",
    "version": "0.3.0",
    "name": "检索目录型"
  },
  "applies_when": [
    "用户核心动作是查找、筛选、对比、查看某条记录",
    "领域价值来自数据覆盖度、准确性、来源可信与新鲜度",
    "写操作少，最多是订阅、收藏、导出等轻量入口"
  ],
  "blueprint_requires": [
    "数据面清单：每个数据面的数据来源、覆盖范围、更新频率、许可与使用限制",
    "目标用户与典型查询场景（至少 3 条真实查询样例）",
    "结果字段与详情字段的定义（含来源字段）",
    "失败与降级口径：无结果、数据源不可用、部分覆盖分别怎么呈现"
  ],
  "frontend": {
    "pages": [
      "检索页（查询框 + 筛选 + 结果列表）",
      "详情页（记录 + 来源 + 许可 + 更新时间）"
    ],
    "principles": [
      "空结果与通道故障分开提示，不把报错伪装成没有结果",
      "每条记录可追溯到来源，来源信息与记录同屏可见",
      "筛选条件与查询词体现在 URL，可分享可复现",
      "列表/详情组件沿用平台组件供给，不新起一套"
    ],
    "i18n": "文案走平台多语言机制"
  },
  "abilities": {
    "domains": [
      "检索与详情读取（只读为主）",
      "数据源适配（每个来源一个适配器，可独立降级）"
    ],
    "contract_fields": [
      "查询入参与返回字段的稳定命名",
      "来源字段与许可字段必填"
    ],
    "gates": [
      "声明了的数据面真实可调用并有样例",
      "降级路径明确（单源故障不拖垮整体）"
    ],
    "permissions": [
      "读公开；写入口按登录态与配额控制"
    ]
  },
  "data_integration": [
    "数据源经平台数据/MCP/连接器接入，不硬编码私有凭证",
    "来源、许可、更新时间作为一等字段落库/返回"
  ],
  "platform_bindings": {
    "schema": "platform-bindings/v1",
    "required": [
      {
        "capability": "connector-ability",
        "purpose": "数据面与外部数据源经平台 connector provider 接入"
      },
      {
        "capability": "credential-resolve",
        "purpose": "数据源凭据按引用解析，禁止硬编码私有凭证"
      },
      {
        "capability": "rbac-decision",
        "purpose": "写入口权限与配额控制走统一 RBAC 裁决点"
      },
      {
        "capability": "ability-runtime",
        "purpose": "检索与详情 Ability 由平台统一运行时加载"
      },
      {
        "capability": "ability-contract",
        "purpose": "检索查询入参与返回字段按平台契约定义"
      },
      {
        "capability": "ability-manifest",
        "purpose": "检索 Ability 按平台 manifest 注册与发现"
      },
      {
        "capability": "artifact-ledger",
        "purpose": "样例查询与新鲜度证据经统一产物账本留档"
      },
      {
        "capability": "ability-i18n",
        "purpose": "检索页与结果文案走平台多语言机制"
      }
    ],
    "conditional": [
      {
        "capability": "notification-router",
        "when": "存在订阅、收藏提醒或数据更新通知时",
        "purpose": "通知必须经平台 router 与渠道 provider 发送"
      },
      {
        "capability": "usage-attribution",
        "when": "存在查询配额或计费口径时",
        "purpose": "用量按平台 usage-attribution 归因"
      }
    ],
    "forbidden_reimplementations": [
      "自建抓取脚本或硬编码凭据绕过 connector-ability",
      "自建明文凭据存储",
      "自建通用通知发送代替 notification-router",
      "自建通用证据/产物账本代替 artifact-ledger"
    ]
  },
  "verification": [
    {
      "id": "sample-queries",
      "gate": "至少 3 条真实查询样例可复跑并命中预期字段"
    },
    {
      "id": "provenance",
      "gate": "每条结果带来源与许可信息"
    },
    {
      "id": "empty-vs-error",
      "gate": "无结果与数据源故障分别返回不同状态与文案"
    },
    {
      "id": "freshness",
      "gate": "数据面更新时间可查且与声明一致"
    },
    {
      "id": "platform-bindings",
      "gate": "领域模块必须绑定并复用范式声明的平台公共能力，且绑定证据有效"
    }
  ],
  "patrol": [
    "数据面可用性与新鲜度巡检",
    "样例查询回归"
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
