# Tasks

## 1. 剔除

- [x] 1.1 `git rm -r --cached graphify-out` —— `git status` 显示 4,811 条 deletion、0 条 modification（说明没有人在里面改过东西）。
- [x] 1.2 工作树文件仍在：`find graphify-out -type f | wc -l` = 4,811（与剔除前一致），文件未被删除。
- [x] 1.3 提交，消息写明「仅剔索引，工作树与历史不变」+ 协作者 pull 后会发生什么。

## 2. 注释

- [x] 2.1 `.gitignore` 的注释块补两行：①已从索引剔除；②pull 后出现 4,811 条删除是预期的，若被挡则 `rm -rf graphify-out` 再 pull。

## 3. 闸

- [x] 3.1 `scripts/check-tracked-artifacts.mjs`（新增）：判据为**具名路径清单**（当前：`graphify-out/`），断言 `git ls-files <path>` 为空；非空则报红并给出条数与总字节。
- [x] 3.2 **红证**：`evidence/red-before-purge.txt` —— 剔除前跑出 `graphify-out/ is IN THE INDEX (4811 files / 104.8 MB)`，exit 1。
- [x] 3.3 **负对照**：`MUST_TRACK = ["web/src/"]` 常驻在脚本里，且由 `test-tracked-artifacts.mjs` 断言它确实被跟踪——闸不会「见目录就红」。
- [x] 3.4 接入 unit 套件（`scripts/test-*.mjs` 前缀）。

## 4. 影响面确认

- [x] 4.1 全仓 grep 对 `graphify-out` 的索引级引用：无依赖；快照链排除已确认（`make-public-snapshot.mjs:375`）。
- [x] 4.2 新建的临时 clone 实测：`find graphify-out -type f | wc -l` = **0**，工作树不再物化。

## 5. 收尾修正

- [x] 5.1 **红证的实现返工过一次**。第一版用 `git ls-tree HEAD^` 取夹具，本地（完整历史）通过、CI（单个合成快照 commit，无父提交）失败——测试测的是一个 CI 里不存在的前提。改为在索引里伪造一条 cache entry：`git update-index --add --cacheinfo 100644,<hash>,<path>`。git 拒绝全零 sha，用 `"1".repeat(40)`。判据仍是 `git ls-files`，不关心 blob 是否存在于任何 commit。
