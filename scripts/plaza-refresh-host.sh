#!/usr/bin/env bash
# ── 正本说明（2026-11-14 收入仓内）────────────────────────────────────────
# 这份文件是 cheap1 主机 cron 实际执行的 /opt/fd/plaza-refresh.sh 的**仓内正本**。
# 此前它只存在于那台主机上：没有版本历史、没有 diff、换机即失传，而它正是
# 「广场机器面每天刷新」的唯一执行者。收入仓内后：改这一份 → scp 到主机落点 →
# 跑 fd-infra-deploy/tools/check_plaza_export_copy.py 核对字节一致（那道闸会报漂移）。
#
# 落点：cheap1:/opt/fd/plaza-refresh.sh（cron `17 4 * * *`，root）
# 料目录：cheap1:/opt/fd/plaza/{scripts,site}（scripts 由同期导出器 + plaza-stage.sh 组成）
#
# plaza-refresh — 让 plaza 的四个根机器面自己跟上市场（fix-supply-machine-faces 4.x）
#
# 为什么落在主机上而不是 GitHub Actions：私有仓的 Actions 被计费挡住（job 根本
# 不启动：「recent account payments have failed or your spending limit needs to
# be increased」），而镜像仓是快照产物、既没有 deploy-plaza.sh 也没有 site-plaza/。
# 所以走这台机自己的 cron——它本来就是发布目标，不需要跨机 ssh。
#
# 为什么不装 node：这台机是雷池/WAF 宿主，不往上加运行时；导出一趟用一次性
# 容器（node:22-alpine，镜像已缓存），导出物落在 tmpfs 外的临时目录。
#
# 语义与 deploy-plaza.sh 一致：导出 → 打包 → 交给 plaza-stage.sh 原子落位 →
# 四个根路径自检。落位逻辑不复制：直接调仓里那份 scripts/plaza-stage.sh。
set -uo pipefail

PLAZA_DIR="${PLAZA_DIR:-/srv/agent-plaza-site}"
WORK=/opt/fd/plaza
PUBLIC_BASE="${PUBLIC_BASE:-https://agent.finddatatech.cloud}"
OUT=$(mktemp -d /tmp/plaza-gen.XXXXXX)
TAR=$(mktemp /tmp/plaza-bundle.XXXXXX.tar.gz)
STAGE=""
trap 'rm -rf "$OUT" "$TAR" "${STAGE:-}"' EXIT

log() { printf '%s plaza-refresh: %s\n' "$(date -u +%FT%TZ)" "$*"; }

# 1) 导出（--allow-stale：上游不可达时回放上份快照并标 stale，不落半套）
if ! docker run --rm -v "$WORK/scripts":/w:ro -v "$OUT":/out -w /w node:22-alpine \
      node plaza-export.mjs --out /out --allow-stale >>/tmp/plaza-refresh.log 2>&1; then
  log "导出失败：不发布（旧快照继续服务）"; exit 1
fi
for f in llms.txt llms-full.txt catalog.json; do
  [ -s "$OUT/$f" ] || { log "缺 $f：拒绝落位"; exit 1; }
done

# 2) 打包：站点件 + 新导出物（结构与 deploy-plaza.sh 的包一致）
STAGE=$(mktemp -d /tmp/plaza-stage-src.XXXXXX)
cp -R "$WORK"/site/. "$STAGE"/
mkdir -p "$STAGE/generated"
cp "$OUT"/*.json "$OUT"/*.txt "$STAGE/generated"/ 2>/dev/null
tar -czf "$TAR" -C "$STAGE" .

# 3) 原子落位（同一份 plaza-stage.sh）
if ! bash "$WORK/scripts/plaza-stage.sh" "$TAR" "$PLAZA_DIR" >>/tmp/plaza-refresh.log 2>&1; then
  log "落位失败：站点根未被替换"; exit 1
fi

# 4) 自检：四个根路径必须 200，且 catalog 的 generatedAt 得是今天
fail=0
for u in /llms.txt /llms-full.txt /catalog.json /robots.txt; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$PUBLIC_BASE$u")
  [ "$code" = "200" ] || { log "自检失败 $u -> $code"; fail=1; }
done
if [ "$fail" = 0 ]; then
  # 原先这里写的是 `grep -oE '"generatedAt":"[^"]+"'`，从没匹配上过：catalog.json 是
  # 美化过的（`"generatedAt": "2026-11-13"`，冒号后有空格），于是日志一直打「完成（空）」，
  # 而头注里声称的「generatedAt 得是今天」从来没被验过一次。
  #
  # 判据改成「线上这份 == 本次刚导出的那份」，而不是「等于今天」：
  #   · 它验的正是这一步真正想保的东西——原子落位到底生效没有（含 CDN 缓存未刷新）；
  #   · `--allow-stale` 是设计内的合法路径（上游不可达时回放上份快照、保留旧的
  #     generatedAt），拿「今天」判会把「按设计降级」判成失败，天天红；
  #   · 抽取要容忍冒号后的空格。
  extract_gen() { tr ',' '\n' | grep -oE '"generatedAt":[[:space:]]*"[^"]+"' | head -1 | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}'; }
  gen_pub=$(curl -s --max-time 20 "$PUBLIC_BASE/catalog.json" | extract_gen)
  gen_out=$(extract_gen < "$OUT/catalog.json")
  if [ -z "$gen_pub" ] || [ -z "$gen_out" ]; then
    log "自检失败 generatedAt 抽取为空（线上='$gen_pub' 本次导出='$gen_out'）"; fail=1
  elif [ "$gen_pub" != "$gen_out" ]; then
    log "自检失败 线上 generatedAt=$gen_pub ≠ 本次导出=$gen_out（落位未生效或缓存未刷新）"; fail=1
  else
    log "完成：四个根路径全 200（generatedAt=$gen_pub，与本次导出一致）"
  fi
fi
exit "$fail"
