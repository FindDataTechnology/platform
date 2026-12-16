# cell-cold-data-offsite Specification

## Purpose
定义 cell 冷数据离站层（`opt/platform/cell-cold-data.js`）的行为契约：哪些数据允许离站、归档何时算"真的落地"、本地副本何时可删、远端读面如何区分"问不到"与"不存在"，以及节点磁盘何时该先归档而不是等 kubelet 驱逐。热库（`data/data/app.db*`、`data/trace.db`）不在本能力范围内，任何实现 MUST NOT 移动或删除它们。

## Requirements

### Requirement: 冷区白名单，热库永不入候选

离站候选 MUST 只来自三个冷区：`dsh/sessions/`、`exports/`、`workspace/browser/`（相对 cell 根）。规划器 SHALL 按 mtime 与保留窗口切分，窗口内的文件 MUST 留在本地。遍历 MUST NOT 跟随符号链接，被拒绝的条目 SHALL 计入 `skipped` 而不是静默当作不存在。

#### Scenario: 热 SQLite 即使 mtime 很老也不是候选

- **WHEN** 一个 cell 根的 `data/data/app.db` 被改成 40 天前
- **THEN** `planColdFiles` 对三个冷区的并集不含任何 `app.db` 条目，冷区候选数与真实冷文件数一致

#### Scenario: 冷区内的符号链接不被归档

- **WHEN** `exports/escape.zip` 是指向 cell 根之外真实文件的符号链接，且目标 mtime 已过窗口
- **THEN** 该链接不出现在候选里，`skipped` 计数加一

### Requirement: 归档落地以 listing 为判据

`archiveCellColdData` SHALL 先 PUT 一个 `cell-cold-data/<cellId>/<yyyy-mm-dd>/<yyyyMMddTHHmm>Z.tar.gz` 对象，再用 ListObjectsV2 以该 key 为前缀列出桶内对象；只有 listing 命中该 key 才 SHALL 返回 `verified: true`。PUT 返回 200 但 listing 未确认时 MUST 返回 `verify_failed`，MUST NOT 视为成功。目标未配置、远端不可达、无冷文件三种情形 SHALL 分别返回 `offsite_unconfigured` / `offsite_unavailable` / `no_cold_files`，不得互相冒充。归档 MUST 直读原文件打包（不落暂存副本），且 tmp 可用空间小于输入字节时 SHALL 以 `insufficient_temp_space` 拒跑。

#### Scenario: 真 RustFS 上归档被 listing 确认

- **WHEN** 对一个含 3 个过期冷文件的 cell 根执行归档，PUT 成功且桶内 listing 命中该 key
- **THEN** 结果为 `ok: true`、`verified: true`、`files: 3`，且读回字节的 sha256 与归档时一致

#### Scenario: PUT 200 但 listing 查不到

- **WHEN** PUT 返回 200，随后 listing 返回 200 但对象列表不含该 key
- **THEN** 结果为 `ok: false`、`reason: "verify_failed"`，调用方不得据此删除任何本地文件

#### Scenario: 远端不可达不等于没有冷数据

- **WHEN** 目标已配置但 PUT 连不上（status 0）
- **THEN** 结果为 `reason: "offsite_unavailable"`，MUST NOT 返回 `no_cold_files` 或伪造一个空归档

### Requirement: 本地删除只删已验证归档覆盖的精确选集

`pruneLocal` MUST NOT 接受裸 key，只接受带 `verified: true` 与 `selection` 的归档结果，且只删除该 `selection` 列出的文件；MUST NOT 在 prune 时重新 plan（重新 plan 会把"上传后才变冷"的未归档文件删掉）。保留窗口为 0（或非正数）SHALL 表示"全本地"：不归档、不删除，作为回滚开关。

#### Scenario: 未验证的归档阻断删除

- **WHEN** 归档结果为 `verify_failed`，调用 `pruneLocal`
- **THEN** 返回 `deleted: 0`、`reason: "archive_not_verified"`，本地文件原样保留

#### Scenario: 窗口 0 什么都不删

- **WHEN** `days = 0` 且归档已验证
- **THEN** `pruneLocal` 返回 `deleted: 0`、`reason: "retention_disabled"`，本地文件全部保留

#### Scenario: 只删这次归档覆盖的那批

- **WHEN** 归档覆盖 3 个过期文件，同 cell 还有窗口内的 `session.lock` 与热库 `app.db`
- **THEN** prune 删除恰好 3 个，`session.lock` 与 `app.db` 仍存在

### Requirement: 冷读面四态，不可达不得塌缩为不存在

`readColdObject` SHALL 返回四态之一：`present`（带 `body` 字节）、`absent`（远端明确答 404）、`offsite_unavailable`（网络错误、0、401/403、5xx、目标未配置），或由调用方走本地路径。`offsite_unavailable` MUST NOT 被表示为 `absent`。404 SHALL 视为终局、不重试；其余"问不到"的答案 SHALL 有界重试（默认 2 次）后仍报 `offsite_unavailable`。

#### Scenario: 远端连不上时报不可达

- **WHEN** GET 返回网络错误（status 0）且重试耗尽
- **THEN** 结果为 `offsite_unavailable`，MUST NOT 是 `absent`

#### Scenario: 404 是终局

- **WHEN** GET 返回 404
- **THEN** 结果为 `absent`，不再重试

#### Scenario: 对象存在时字节与校验和可核

- **WHEN** 对象已在桶内
- **THEN** 结果为 `present`，`body` 的 sha256 与 PUT 时记录的 sha256 一致

### Requirement: 容量水位闸先于驱逐线

`classifyDiskPressure` SHALL 以可用比例给出 `ok` / `near` / `over` 三态（默认 `near < 30%`、`over < 15%`，高于 kubelet evictionHard 的 5%——等到 5% 已经在被驱逐）。`shouldArchiveOnPressure` SHALL 仅在 `near`/`over` 或调用方 `--force` 时放行自动归档。CLI 退出码 SHALL 为：0 = 归档已验证或无冷数据可做，1 = 离站/校验失败，2 = 目标未配置（显式的仅本地 no-op）。

#### Scenario: 真实满盘判 over

- **WHEN** 对一个可用比例 8.3% 的挂载点分类
- **THEN** 结果为 `over`，`shouldArchiveOnPressure` 返回 true

#### Scenario: 健康节点不触发

- **WHEN** 可用比例 60% 且未传 `--force`
- **THEN** 结果为 `ok`，`shouldArchiveOnPressure` 返回 false，CLI 不启动归档
