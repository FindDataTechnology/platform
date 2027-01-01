// 能力详情（mobile-clients / S-mobile-control-plane-read A1）：小程序侧，只读。
//
// 与桌面 /abilities/:abilityId 读同一份能力目录：内核 fetchAbilities 归一化 +
// groupAbilitiesByDomain 归并；本页按 abilityId 找条目，展示结构（域/标识）、
// 版本、状态与目录里登记的说明。未知 id 给出诚实失败态，不拿第一条顶替。
// 503 = 能力库没起来，404 = 实例没有能力目录面，各说各话、都不是「没有这条能力」。

import { useCallback, useState } from "react";
import { ScrollView, Text, View } from "@tarojs/components";
import { useDidShow, useRouter } from "@tarojs/taro";
import PageHeader from "@/components/PageHeader";
import {
  abilityVersionLabel,
  fetchAbilities,
  groupAbilitiesByDomain,
  isControlPlaneAbsent,
  isControlPlaneUnavailable,
  type AbilitySummary,
} from "@platform/core";

function readAbilityId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

function findAbility(list: AbilitySummary[], abilityId: string): AbilitySummary | null {
  const want = abilityId.trim();
  if (!want) return null;
  const exact = list.find((a) => a && a.id === want);
  if (exact) return exact;
  const lower = want.toLowerCase();
  return list.find((a) => a && typeof a.id === "string" && a.id.toLowerCase() === lower) ?? null;
}

function statusText(a: AbilitySummary): string {
  if (a.deprecated) return "已弃用";
  if (a.stableVersion || a.latestVersion) return "在用";
  return "状态未知";
}

export default function AbilityDetailPage() {
  const router = useRouter();
  const abilityId = readAbilityId(router.params?.abilityId);
  const [rows, setRows] = useState<AbilitySummary[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(() => {
    setRows(null);
    setNotice(null);
    setFailure(null);
    fetchAbilities()
      .then((list) => setRows(list))
      .catch((e: unknown) => {
        if (isControlPlaneUnavailable(e)) setNotice("这个实例的能力库还没起来（503），能力详情读不到（不是没有这条能力）。");
        else if (isControlPlaneAbsent(e)) setNotice("这个实例没有能力目录面（404）。");
        else setFailure(`能力详情读取失败（${String((e as Error)?.message ?? e)}）。`);
      });
  }, []);

  useDidShow(() => {
    load();
  });

  const groups = rows ? groupAbilitiesByDomain(rows) : [];
  const ability = rows && abilityId ? findAbility(rows, abilityId) : null;
  const group = ability ? groups.find((g) => g.items.some((x) => x.id === ability.id)) : null;
  const missing = rows !== null && !ability;
  const state = failure || notice || missing ? "error" : rows === null ? "loading" : "ready";

  return (
    <View className="ab-page" data-testid="mp-ability-detail" data-page-state={state}>
      <PageHeader title="能力详情" />

      <ScrollView scrollY className="ab-scroll" enhanced showScrollbar={false}>
        {state === "loading" ? (
          <>
            {[0, 1, 2].map((i) => (
              <View key={i} className="ab-skel" />
            ))}
          </>
        ) : null}

        {notice ? (
          <View className="ab-empty" data-testid="mp-ability-detail-notice">
            <Text>{notice}</Text>
          </View>
        ) : null}

        {failure ? (
          <View className="ab-err" data-testid="mp-ability-detail-error">
            <Text className="ab-err-text">{failure}</Text>
            <Text className="ab-err-retry" data-testid="mp-ability-detail-retry" onClick={load}>
              重试
            </Text>
          </View>
        ) : null}

        {missing ? (
          <View className="ab-empty" data-testid="mp-ability-detail-missing">
            <Text>{`未找到该能力${abilityId ? `「${abilityId}」` : "（缺少 abilityId 参数）"}。`}</Text>
            <Text className="ab-empty-hint">能力标识来自能力目录；请从控制面「能力」页进入。</Text>
          </View>
        ) : null}

        {ability ? (
          <>
            <View className="ab-row" data-testid="mp-ability-detail-card">
              <View className="ab-row-main">
                <Text className="ab-row-title">
                  {ability.name || ability.id}
                  {ability.deprecated ? <Text className="ab-row-badge ab-row-badge-warn"> 已弃用</Text> : null}
                </Text>
                <Text className="ab-row-meta">{ability.id}</Text>
              </View>
              <Text className="ab-row-badge">{statusText(ability)}</Text>
            </View>

            <View className="ab-row" data-testid="mp-ability-detail-version">
              <View className="ab-row-main">
                <Text className="ab-row-meta">版本</Text>
                <Text className="ab-row-title">{abilityVersionLabel(ability) || "版本未知"}</Text>
              </View>
            </View>

            <View className="ab-row" data-testid="mp-ability-detail-domain">
              <View className="ab-row-main">
                <Text className="ab-row-meta">所属域</Text>
                <Text className="ab-row-title">
                  {[
                    group?.domain ?? ability.domain ?? "未归域",
                    group && group.items.length > 1 ? `同域还有 ${group.items.length - 1} 条能力` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>
            </View>

            <View className="ab-row" data-testid="mp-ability-detail-explain">
              <View className="ab-row-main">
                <Text className="ab-row-meta">说明</Text>
                <Text className="ab-row-title">
                  {ability.description?.trim() ? ability.description : "该能力在目录里没有登记说明。"}
                </Text>
              </View>
            </View>
          </>
        ) : null}

        <Text className="ab-readonly">手机端只读：能力在桌面端或 facet ability publish 发布。</Text>
      </ScrollView>
    </View>
  );
}
