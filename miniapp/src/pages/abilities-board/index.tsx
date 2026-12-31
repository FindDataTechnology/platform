// 能力组合看板（mobile-clients / S-mobile-control-plane-read A1）：小程序侧，只读。
//
// 与控制面「能力」那一格的差别：控制面按域列能力清单（有哪些），这一页看
// 组合面——哪些域已经接入、每个域声明了多少能力、其中多少在线上注册表里
// 真的存在（哪些还没有）。合并规则与 web 的 /abilities/board 同源：
// 声明来自 /api/abilities，在线与否按注册表 id 判定。
//
// 一条不糊弄的显示规则：能力在声明里但注册表里没有 ⇒ 显示「未上线」，
// 不显示成 0 个能力，也不把整个域藏起来（藏起来会让人以为这个域不存在）。

import { useCallback, useEffect, useState } from "react";
import { ScrollView, Text, View } from "@tarojs/components";
import { useDidShow } from "@tarojs/taro";
import PageHeader from "@/components/PageHeader";
import {
  fetchAbilities,
  groupAbilitiesByDomain,
  isControlPlaneAbsent,
  isControlPlaneUnavailable,
  type AbilitySummary,
} from "@platform/core";

interface DomainRow {
  domain: string | null;
  label: string;
  declared: number;
  online: number;
}

/** 把「按域分组的声明」折成组合面的一行：声明数 + 在线数。 */
function toDomainRows(abilities: AbilitySummary[]): DomainRow[] {
  return groupAbilitiesByDomain(abilities).map((group) => ({
    domain: group.domain,
    label: group.domain ?? "未归域",
    declared: group.items.length,
    // deprecated 也算「在线上」：它确实发布过，只是标记了弃用；把弃用
    // 当成不存在会让「在线数」对不上注册表。
    online: group.items.filter((a) => a.stableVersion || a.latestVersion).length,
  }));
}

export default function AbilitiesBoardPage() {
  const [rows, setRows] = useState<DomainRow[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(() => {
    setRows(null);
    setNotice(null);
    setError(null);
    fetchAbilities()
      .then((abilities) => setRows(toDomainRows(abilities)))
      .catch((e: unknown) => {
        // 内核的两个专用错误：503 ⇒ 能力库没起来；404 ⇒ 没有这个面。
        if (isControlPlaneUnavailable(e)) setNotice("这个实例的能力库还没起来（不是没有能力）。");
        else if (isControlPlaneAbsent(e)) setNotice("这个实例没有能力目录面。");
        else setError(`能力组合读取失败（${String((e as Error)?.message ?? e)}）。`);
      });
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey 是重试开关，重跑同一个 load 是目的
  useEffect(() => {
    load();
  }, [load, reloadKey]);

  useDidShow(() => {
    load();
  });

  const totalDeclared = rows ? rows.reduce((n, r) => n + r.declared, 0) : 0;

  return (
    <View className="ab-page" data-testid="mp-abilities-board-page">
      <PageHeader title="能力组合" />

      <ScrollView scrollY className="ab-scroll" enhanced showScrollbar={false}>
        {rows === null && !notice && !error ? (
          <>
            {[0, 1, 2, 3].map((i) => (
              <View key={i} className="ab-skel" />
            ))}
          </>
        ) : null}

        {notice ? (
          <View className="ab-empty" data-testid="mp-abilities-board-notice">
            <Text>{notice}</Text>
          </View>
        ) : null}

        {error ? (
          <View className="ab-err" data-testid="mp-abilities-board-error">
            <Text className="ab-err-text">{error}</Text>
            <Text className="ab-err-retry" onClick={() => setReloadKey((n) => n + 1)}>
              重试
            </Text>
          </View>
        ) : null}

        {rows && rows.length === 0 && !notice && !error ? (
          <View className="ab-empty" data-testid="mp-abilities-board-empty">
            <Text>这个实例还没有发布能力。</Text>
            <Text className="ab-empty-hint">能力在桌面端或 `facet ability publish` 发布，手机端只读。</Text>
          </View>
        ) : null}

        {rows && rows.length > 0 ? (
          <View className="ab-summary" data-testid="mp-abilities-board-summary">
            <Text>{`${rows.length} 个域 · 共 ${totalDeclared} 条能力声明`}</Text>
          </View>
        ) : null}

        {rows?.map((row) => {
          const offline = row.declared - row.online;
          return (
            <View key={row.domain ?? "__none"} className="ab-row" data-testid={`mp-abilities-board-domain-${row.domain ?? "none"}`}>
              <View className="ab-row-main">
                <Text className="ab-row-title">{row.label}</Text>
                <Text className="ab-row-meta">
                  {[
                    `声明 ${row.declared} 条`,
                    // 在线数与声明数不一致时点名差额，而不是只报一个总数。
                    offline > 0 ? `其中 ${offline} 条未上线` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>
              <Text className={offline > 0 ? "ab-row-badge ab-row-badge-warn" : "ab-row-badge"}>
                {offline > 0 ? "部分未上线" : "全部在线"}
              </Text>
            </View>
          );
        })}

        <Text className="ab-readonly">手机端只读：发布、弃用与接线能力都在桌面端。</Text>
      </ScrollView>
    </View>
  );
}
