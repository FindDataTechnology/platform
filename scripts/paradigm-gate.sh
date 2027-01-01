#!/usr/bin/env bash
# 范式闸的本机定期入口：拉一份 fleet-packs 最新 main，按 strict 零违规裁决。
# 只读：不写 fleet-packs、不改任何 manifest。要改由范式迁移机（paradigm-migrate.mjs apply/fix）显式执行。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE="${FLEET_PACKS_DIR:-$HOME/.cache/facet/fleet-packs}"
URL="${FLEET_PACKS_URL:-git@github.com:FindDataTechnology/fleet-packs.git}"
DEF="$ROOT/config/paradigms/solution-pack-consolidation.json"

if [[ -d "$CACHE/.git" ]]; then
  git -C "$CACHE" fetch --depth 1 origin main -q
  git -C "$CACHE" reset --hard origin/main -q
else
  mkdir -p "$(dirname "$CACHE")"
  git clone --depth 1 "$URL" "$CACHE" -q
fi

cd "$ROOT"
echo "== 判定分布（scan）"
node scripts/paradigm-migrate.mjs scan --packs "$CACHE" --definition "$DEF" | tee /tmp/paradigm-scan.json

echo "== 严格闸（lint strict：零违规才放行）"
node scripts/paradigm-migrate.mjs lint --packs "$CACHE" --definition "$DEF" | tee /tmp/paradigm-lint.json

echo "== 注册表 ↔ fleet-packs 能力引用同步"
node scripts/paradigm-ref-check.mjs --packs "$CACHE" | tee /tmp/paradigm-ref-sync.json

echo "== 字段级校验（内核 validatePackManifest；非零只记录，不当作本次失败）"
node scripts/paradigm-migrate.mjs verify --packs "$CACHE" --validator lib/pack-manifest.js > /tmp/paradigm-verify.json || true
node -e "const d=require('/tmp/paradigm-verify.json'); console.log(JSON.stringify({checked:d.checked,bad:d.bad,ok:d.ok}))"
