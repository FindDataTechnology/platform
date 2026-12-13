#!/usr/bin/env bash
set -u

CH="tide-blueprint-change-impact"
REPO="/Users/chengsishi/finddata/paas-tide-drive-blueprint-chan-wt"
WT="/Users/chengsishi/finddata/paas-tide-drive-blueprint-chan-wt"
BR="drive/blueprint-chan"
CHDIR="$REPO/openspec/changes/$CH"

say() { printf "\n== %s\n" "$*"; }

say "STEWARD merge round: $CH (repo=$REPO worktree=$WT)"
if [ -z "$BR" ]; then BR=$(git -C "$REPO" branch --show-current); fi

say "1/8 admit read-face"
if [ "${STEWARD_ALLOW_OWN_ROW:-0}" = "1" ]; then
  node "$REPO/scripts/tide.mjs" admit --change "$CH" --json --db "/Users/chengsishi/.facet/tide.db" || echo "admit 非 0 —— 已声明 own-row 例外（唯一缺的是本卡行），继续"
else
  node "$REPO/scripts/tide.mjs" admit --change "$CH" --json --db "/Users/chengsishi/.facet/tide.db" || { echo "STOP(no-admit): 上面就是结论——结束回合，不要开合并"; exit 4; }
fi

say "2/8 worktree clean guard ($WT)"
DIRTY=$(git -C "$WT" status --porcelain) || { echo "STOP(status_failed)"; exit 3; }
if [ -n "$DIRTY" ]; then printf "%s\n" "$DIRTY"; echo "STOP(pre_existing_dirt): 未提交改动不是本回合的清理对象"; exit 3; fi

say "3/8 merge --no-ff $BR"
git -C "$REPO" merge --no-ff "$BR" -m "merge $CH ($BR)" || { echo "STOP(conflict): 在 $WT 解冲突后重跑本脚本"; exit 5; }

say "4/8 validate --strict"
command -v openspec >/dev/null 2>&1 || { echo "STOP(not_wired): openspec 不在 PATH"; exit 6; }
openspec validate "$CH" --strict || { echo "STOP(strict_failed): 不归档"; exit 6; }

say "5/8 notes（归档前写，归档后 $CHDIR 就不在了）"
mkdir -p "$CHDIR/notes"
{
  echo "# steward merge — $CH"
  echo
  echo "- repo: $REPO"
  echo "- worktree: $WT"
  echo "- branch: $BR"
  echo "- merged: $(git -C "$REPO" rev-parse HEAD)"
} > "$CHDIR/notes/steward-merge.md"

say "6/8 backup + archive"
BACKUP="/tmp/openspec-specs-$(date +%Y%m%d-%H%M%S)-$CH"
cp -R "$CHDIR" "$BACKUP" || { echo "STOP(backup_failed): 不归档"; exit 6; }
openspec archive "$CH" || { echo "STOP(archive_failed): 备份在 $BACKUP"; exit 6; }

say "7/8 push $BR"
git -C "$REPO" push origin "$BR" || { echo "STOP(push): 拒绝就是拒绝，不伪造结论"; exit 7; }

say "8/8 post-merge admit + file the merge card"
node "$REPO/scripts/tide.mjs" admit --change "$CH" --json --db "/Users/chengsishi/.facet/tide.db"; ADMIT_RC=$?
if [ -d "$CHDIR" ]; then printf "%s\n" "- post-merge admit: exit $ADMIT_RC" >> "$CHDIR/notes/steward-merge.md"; fi
if [ "$ADMIT_RC" = "0" ]; then node "$REPO/scripts/tide.mjs" review-state "bl-tide-blueprint-change-impact--merge" --verdict pass --reasons "merged $(git -C "$REPO" rev-parse --short HEAD); post-merge admit: pass" --db "/Users/chengsishi/.facet/tide.db" || echo "review-state 失败——本卡保持未判，这是诚实结果"; else echo "post-merge admit exit $ADMIT_RC —— 不 file pass（合并不能过门就不是落地）"; fi

echo "DONE: 上面的真实输出就是你的报告。"