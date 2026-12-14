#!/usr/bin/env bash
# deploy-plaza.sh — 壹座·智能体素材广场 上机脚本（雷池 + Caddy 配方，同 yongyi/memory 家法）
#
# 用法：
#   scripts/deploy-plaza.sh bundle                    # 只打部署包（不发车）
#   scripts/deploy-plaza.sh <user@host> [目标目录]     # 导出→打包→上传→落位，并打印后续两步
#   PLAZA_DIR=/srv/plaza scripts/deploy-plaza.sh user@host
#
# 前置：本机 ssh <user@host> 免密可登录（密钥已装）；目标机有 tar。
# 雷池侧不需要仓库——它只反代上游；静态文件由雷池机本地 Caddy file_server 提供。

set -euo pipefail
cd "$(dirname "$0")/.."

TARGET="${1:?用法: scripts/deploy-plaza.sh <user@host|bundle> [目标目录]}"
PLAZA_DIR="${PLAZA_DIR:-${2:-/srv/agent-plaza-site}}"
BUNDLE="/tmp/agent-plaza-site.tar.gz"

echo "① 导出（G1 对账/G2 形状/G3 六 lint 全绿才发车；facet 断连自动退上次快照）..."
node scripts/plaza-export.mjs --out site-plaza/generated --allow-stale

echo "② 打包..."
# 图标与社交卡图必须进包：它们是 index.html 里 rel="icon" / og:image 的落点，
# 漏掉时页面声明了一个线上不存在的文件（2026-11-20 实测：打包清单只列举了
# index/style/script/locales/generated/deploy，favicon.svg 与 og.png 都漏了）。
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$BUNDLE" -C site-plaza \
  index.html style.css script.js locales generated deploy \
  favicon.svg og.png
echo "   包: $BUNDLE ($(du -h "$BUNDLE" | cut -f1 | tr -d '\t'))"

[ "$TARGET" = "bundle" ] && { echo "（bundle 模式到此为止）"; exit 0; }

echo "③ 上传并落位 $TARGET:$PLAZA_DIR ..."
ssh "$TARGET" "mkdir -p '$PLAZA_DIR' 2>/dev/null || sudo mkdir -p '$PLAZA_DIR'"
scp -q "$BUNDLE" "$TARGET:/tmp/agent-plaza-site.tar.gz"

# 落位逻辑在 scripts/plaza-stage.sh（单一来源：本地测试跑的是同一个文件）。
# 语义见该文件头：staging 解包 → 四个根机器面成套校验 → 逐个原子 mv。
ssh "$TARGET" 'bash -s' -- "'/tmp/agent-plaza-site.tar.gz'" "'$PLAZA_DIR'" < scripts/plaza-stage.sh

# 2.2 发布后自检：根机器面必须 200 且类型正确；任何一条不符即非零退出并点名。
# 这一步是「根路径真的存在」的判据本体——脚本自报成功而线上 404，正是本次要修的坏。
# 2026-11-21 C2：机器面归 facet 进程，自检打正门。agent. 仍可用（兼容门直出机器面），
# 但正门才是权威——它挂了 agent. 也挂。
PLAZA_PUBLIC_BASE="${PLAZA_PUBLIC_BASE:-https://facet.finddatatech.cloud}"
echo "③b 机器面自检 $PLAZA_PUBLIC_BASE ..."
check_machine_face() {
  local path="$1" want_type="$2" out code type body
  out=$(curl -fsS -o /tmp/mf.body -w '%{http_code} %{content_type}' "$PLAZA_PUBLIC_BASE$path" 2>/dev/null) || {
    echo "   ✗ $path 不可取（curl 失败）" >&2; return 1; }
  code=${out%% *}; type=${out#* }
  [ "$code" = "200" ] || { echo "   ✗ $path HTTP $code" >&2; return 1; }
  case "$type" in "$want_type"*) ;; *) echo "   ✗ $path content-type=$type（应为 $want_type）" >&2; return 1;; esac
  body=$(head -c 200 /tmp/mf.body)
  case "$body" in *'<!doctype'*|*'<html'*) echo "   ✗ $path 返回的是 HTML 壳，不是机器面" >&2; return 1;; esac
  [ -s /tmp/mf.body ] || { echo "   ✗ $path 空体" >&2; return 1; }
  echo "   ✓ $path ($type, $(wc -c < /tmp/mf.body | tr -d ' ') bytes)"
}
failed=0
check_machine_face "/llms.txt"      "text/plain"      || failed=1
check_machine_face "/llms-full.txt" "text/plain"      || failed=1
check_machine_face "/catalog.json"  "application/json" || failed=1
check_machine_face "/marketplace.json" "application/json" || failed=1
check_machine_face "/robots.txt"    "text/plain"      || failed=1
[ "$failed" -eq 0 ] || { echo "③b 失败：机器面未就位，别对外宣称发布完成。" >&2; exit 1; }

cat <<EOF

④ 门面归属（2026-11-21 C2 之后，**这段变了**）：
   供给域正门已归 facet 进程（`facet.finddatatech.cloud`）——门厅、四个根机器面、
   每素材页都由它直供。**不要再往 agent. 或 skills. 加静态块**：
   · `agent.` 是兼容门：HTML 301 到正门，机器面与素材页直通不跳转；
   · `skills.` 301 到 `facet./?species=skill`。
   边缘配置在仓内 `fd-infra-deploy/tools/host/edge/Caddyfile`（含改法与三个陷阱）。

   若这座站是**新环境**（还没有 facet），临时静态块仍可照旧：
       <你的域名> {
           root * $PLAZA_DIR
           encode gzip zstd
           header Cache-Control "public, max-age=300"
           file_server
       }
   改配置必须 `caddy validate --config <new>` 再 `systemctl restart caddy`
   ——该 unit 是 `caddy run`，**没有 ExecReload**，`systemctl reload` 会报 not applicable。

⑤ 雷池侧（仅新站/新域时才走本步）：域名与源站按现状照抄同域条目
   （源站 http://127.0.0.1:8080），证书按 zhiyu 同法签发（Safeline 证书管理）。
   既有域的证书 SAN **只增不减**——重签掉了旧域是失败。

⑥ 验证（2026-11-21 之后的正确形态）：
   curl -sI https://agent.finddatatech.cloud/            # 301 -> facet./（HTML）
   curl -sI https://agent.finddatatech.cloud/llms.txt    # 200 直出，不跳转
   curl -sI https://skills.finddatatech.cloud/           # 301 -> facet./?species=skill
   curl -sI https://mcp.finddatatech.cloud/              # 302 -> facet./?species=mcp
   curl -s  https://facet.finddatatech.cloud/generated/counts.json   # 六类计数
   curl -s  https://facet.finddatatech.cloud/llms.txt | head -5
EOF
