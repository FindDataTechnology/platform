# Tasks

## 1. 剔除

- [ ] 1.1 `git rm -r --cached graphify-out`，确认 `git status` 为 4,811 条 deletion + 0 条 modification（若出现后者，说明有人在里面改过东西，停下来查清再继续）。
- [ ] 1.2 确认工作树文件仍在：`ls graphify-out | wc -l` 与剔除前一致，`graphify` 命令仍可用。
- [ ] 1.3 提交，消息里写明「仅剔索引，工作树与历史不变」+ 协作者 pull 后会发生什么。

## 2. 注释

- [ ] 2.1 `.gitignore:148-155` 的注释块补两行：①已从索引剔除（commit sha）；②pull 后出现 4811 条删除是预期的，若被挡则 `rm -rf graphify-out` 再 pull。

## 3. 闸

- [ ] 3.1 `scripts/check-tracked-artifacts.mjs`（新增）：判据为**具名路径清单**（当前：`graphify-out/`），对每项断言 `git ls-files <path>` 为空；非空则报红并给出条数与总字节。
- [ ] 3.2 **红证**：在剔除前的 HEAD 上运行，必须红并指名 `4811 files / 104.8 MB`。输出落 `evidence/red-before-purge.txt`。
- [ ] 3.3 **负对照**：同一脚本对 `web/src/` 断言 `git ls-files` 非空（即闸不会见目录就红）。这条必须常驻在测试里，不是一次性手工验证。
- [ ] 3.4 接入 `npm run test:unit` 的文件列表（`scripts/test-*.mjs` 前缀）。

## 4. 影响面确认

- [ ] 4.1 全仓 grep 对 `graphify-out` 的索引级引用（`git show`/`git ls-tree`/`git checkout` 该路径的脚本与文档），确认无依赖后收口。已验证快照链排除（`make-public-snapshot.mjs:375`）。
- [ ] 4.2 在**新建的临时 clone** 上实测一次：`git clone --no-checkout` 后 checkout，确认工作树不含 `graphify-out/`，且 `npm run test:unit` 的 graphify 相关用例（若有）不受影响。
