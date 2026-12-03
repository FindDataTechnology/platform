# Tasks

## 1. 基线

- [x] 1.1 在基于 `gitee/main` 的 worktree 动手。验证：HEAD 等于当前 `gitee/main`。
- [x] 1.2 复现残留：装 v1（skills A、B）→ 装 v2（只有 A）→ 查 `custom_skills` 仍有 B、materialized 目录仍在。把复现脚本/输出写进 `evidence.md`。这是本变更「判据在真实数据上会触发」的自证。

## 2. 剪枝实现

- [x] 2.1 `installPack` 识别升级：`db.getInstalledPack(packId)` 存在即取旧 manifest。验证：单测可注入「已有安装行」。
- [x] 2.2 计算剪枝集合并在新行写入后删除：
      - skills：`listCustomSkillsByPack` − 新 `manifest.skills` 名，逐个 `db.deleteCustomSkill` + `skillMaterialize.removeSkill`。
      - bots：`packOwnedBots(packId, 旧manifest)` − 新 `manifest.bots` id，`bots.stop` + 凭据进 detach ledger + `db.deleteBot`。
      验证：复现脚本在升级后 B 不再存在。
- [x] 2.3 被修改保护：复用 `uninstallPreview` 的 modified 判定；默认保留并记入 `report.pruned.keptModified`，`force` 才删。验证：改 B 后升级，B 仍在、报告点名；force 后删除。
- [x] 2.4 报告字段 `report.pruned = {skills, bots, keptModified}`；安装接口 `force` 透传（若尚无）。验证：接口测试断言字段存在。

## 3. 测试

- [x] 3.1 升级剪枝：v1(A,B)→v2(A)，B 的 DB 行与磁盘目录都消失；bot 同理。
- [x] 3.2 修改保护负例：改过 B 再升级，B 保留且 `keptModified` 含 B；force 才删。
- [x] 3.3 幂等：v2 重装 v2，剪枝集合为空、无删除。
- [x] 3.4 回归：重叠 skill 内容更新、bot enabled/credentials 保持（既有语义不破）。
- [x] 3.5 本机只跑受影响单文件；全量交 GitHub CI。

## 4. 验收

- [x] 4.1 真机（或 hermetic 目录）跑一次 v1→v2 往返，确认残留消失且 modified 项按规则保留。写进 `evidence.md`。
- [~] 4.2 等一次含本变更的公开 CI run 报绿后再归档。（提交已推 gitee/main；CI 绿后由归档步骤勾选。）
      —— 代码+单测绿 @ `659d089c3`/`433a0320c`（`test-pack-upgrade-prune.mjs` 5/5）；CI 全绿由后续公开 run 判。
