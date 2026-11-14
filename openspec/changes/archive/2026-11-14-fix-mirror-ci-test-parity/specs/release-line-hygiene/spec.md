## ADDED Requirements

### Requirement: Snapshot exclusions and test read paths must agree

公开快照的排除清单与单元测试的读路径 SHALL 保持一致：被排除的路径（或仓外路径）**不得**被仍会进快照的测试无条件读取。

判据方向是单向的：排除清单是承诺（这些内容不进公开 drop），而测试是消费者——一个测试在本地能读、在快照里读不到，结果就是镜像仓的 unit 分片必红。而镜像仓的 CI 与出片是两条 workflow，红不会挡住出片，于是**红着出片**成为可能，且只能靠人翻运行历史发现（2026-11-14 实历：连续 5 轮红、两个多小时无人看见）。

- 仍会进快照的测试 SHALL NOT 无条件读取被排除路径或仓外路径。
- 允许的形态是**在场才校验**：读之前用 `existsSync` 守卫，或整条判据按缺席 skip 并写明原因——缺席表达的是「在此树不可判」，SHALL NOT 被当作通过。
- 测试本身若只对内部被测物有意义，SHALL 把测试加入排除清单，而不是留一个在快照里必然失败的用例。
- 该一致性 SHALL 有一道本地闸：解析排除清单，扫测试中的字面量读路径，逐条点名冲突文件、行号、路径与两种修法。
- 闸 SHALL 在判不出时失败（清单解析不到、或一个候选都核不到），SHALL NOT 以「扫了 0 条」报绿。

#### Scenario: a test reads an excluded path unconditionally

- **WHEN** 某个仍进快照的测试无条件读取一个被排除清单命中的路径
- **THEN** 本地闸 SHALL FAIL，并指名测试文件、行号与该路径
- **AND** 输出 SHALL 给出两种修法：加在场守卫，或把该测试加入排除清单

#### Scenario: the guarded form passes

- **WHEN** 测试在读取前用 `existsSync` 守卫（或按缺席 skip 并写明原因）
- **THEN** 闸 SHALL 放行——缺席只表示「在此树不可判」

#### Scenario: the gate cannot judge

- **WHEN** 排除清单无法解析，或扫描没有命中任何落在排除范围的读点
- **THEN** 闸 SHALL FAIL 并说明判不出，SHALL NOT 报告通过
