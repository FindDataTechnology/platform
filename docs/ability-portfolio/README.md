# 能力档案（ability portfolio）

这个目录收的是**实录**，不是设计稿。每篇都对应一次真实跑通的演练，写清：当时对着哪个端点、拿到什么返回值、哪一步可能失败、失败了意味着什么。

为什么要有它：我们把"能力"当作可搬运的东西对外承诺，但"搬走什么"这件事最容易被含糊掉。设计文档里写"支持迁移"很容易，跑一遍才知道到底搬走了声明、还是搬走了行为。实录的价值就在于它不能含糊——数字和返回码是硬的。

## 现有篇目

| 编号 | 标题 | 对应 openspec | 一句话结论 |
| --- | --- | --- | --- |
| 0001 | 从公有态到本地挂载：一次真实的五步 | 9.3 | 同一份 manifest 在本地重算摘要与云端逐字节一致；远端读面未登录时 fail-closed |
| 0002 | 能力搬走时，搬走的是什么 | 9.4 | 声明可携带（摘要不变、部署行可重建），实现不可携带（bundle 里没有可执行物）；重件行为留在云端 |

## 复算方式

两篇都由仓库内脚本生成，不靠人工誊抄：

```bash
node scripts/ability-migration-drill.mjs   --base https://facet.finddatatech.cloud --ability artifact-building --out /tmp/ability-drill-prod
node scripts/ability-portability-drill.mjs --base https://facet.finddatatech.cloud --ability artifact-building --out /tmp/ability-portability
```

退出码 0 = 全步骤符合预期，2 = 有步骤不符合（报告里能看清是哪一步、返回什么）。

## 两条约定

1. **失败要写进报告，不许静默跳过。** 比如本地实例没有 `FACET_ABILITY_TOKEN_SECRET` 时 `decide` 返回 503 `token_secret_missing`——这是配置缺口，报告里原样记下，不当作"通过"。
2. **不把偶发当能力。** 演练只证明"这一次、这个端点、这个能力"发生过什么；不据此推断所有能力都如此，也不据此写对外承诺。重件能否导出，看 0002 的技术根据，不看单次结果。
