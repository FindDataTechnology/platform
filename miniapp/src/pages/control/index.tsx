// 控制面（mobile-clients / S-mobile-control-plane）：小程序侧，只读。
//
// 手机上看四件事：Tide 目标跑到哪了（第几轮、还剩几轮、卡在哪个状态）、这个实例
// 手上到底有哪些能力、机群节点是否在线，以及产品蓝图的故事跑到哪一步（S-mobile-
// control-plane-read A1）。四者都是「手机不该写」的面——派活、改目标、发布能力、
// 改故事状态仍在桌面端——所以这一页只有一个交互：点一行复制标识，拿到对话里用。
//
// 三条不糊弄的显示规则（都在 @platform/core 的 mobile-control-plane 里判）：
//   • 实例没接台账库（503）⇒「读不到」，绝不当成「没有目标」；
//   • 接口没挂（404）⇒「没有这个面」，不是空列表；
//   • 目标缺 stats ⇒ 显示「轮次未知」，绝不写 0/12（那会读成「什么都没在跑」）。

import { useCallback, useState } from "react";
import { ScrollView, Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";
import PageHeader from "@/components/PageHeader";
import {
  abilityVersionLabel,
  fetchAbilities,
  fetchBlueprintReport,
  fetchFleetNodes,
  fetchGoalSummaries,
  fleetMinutesSinceHeartbeat,
  fleetNodeHasAlert,
  fleetNodeStatus,
  goalRoundsLabel,
  groupAbilitiesByDomain,
  groupStoriesByBlueprint,
  isControlPlaneAbsent,
  isControlPlaneUnavailable,
  shortProjectTime,
  sortFleetNodes,
  type AbilitySummary,
  type BlueprintDoc,
  type BlueprintReport,
  type FleetNode,
  type GoalSummary,
  type StoryDigest,
} from "@platform/core";

const GOAL_STATUS: Record<string, string> = {
  active: "进行中",
  paused: "已暂停",
  completed: "已完成",
};

const ROUND_STATUS: Record<string, string> = {
  local_converging: "本地收敛中",
  ci_pending: "等 CI",
  verified: "已验收",
  paused: "已暂停",
  abandoned: "已放弃",
  cancelled: "已取消",
};

type Tab = "goals" | "abilities" | "fleet" | "blueprints";

// 故事状态的手机说法。unknown 是「蓝图没写 status」，不是 ready —— 两个词必须不同。
const STORY_STATUS: Record<string, string> = {
  verified: "已验收",
  ready: "待实现",
  partial: "部分达成",
  planned: "计划中",
  blocked: "受阻",
  deprecated: "已废弃",
  unknown: "未声明",
};

const FLEET_STATUS: Record<string, string> = {
  online: "在线",
  silent: "离线（心跳超 30 分钟）",
  never_reported: "从未上报心跳",
};

function heartbeatText(node: FleetNode, now: number): string {
  const mins = fleetMinutesSinceHeartbeat(node, now);
  if (mins === null) return "从未上报";
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} 小时 ${m} 分前` : `${h} 小时前`;
}

interface SectionState<T> {
  rows: T[] | null;
  /** 一句话说明为什么这里是空的：缺席 / 无库 / 真没有。 */
  notice: string | null;
  error: string | null;
}

const EMPTY_GOALS: SectionState<GoalSummary> = { rows: null, notice: null, error: null };
const EMPTY_ABILITIES: SectionState<AbilitySummary> = { rows: null, notice: null, error: null };
const EMPTY_FLEET: SectionState<FleetNode> = { rows: null, notice: null, error: null };

/** 蓝图故事这一格要同时保留报告本体（摘要 + 分组），所以单独一份状态。 */
interface BlueprintState {
  report: BlueprintReport | null;
  notice: string | null;
  error: string | null;
}

const EMPTY_BLUEPRINTS: BlueprintState = { report: null, notice: null, error: null };

export default function ControlPage() {
  const [tab, setTab] = useState<Tab>("goals");
  const [goals, setGoals] = useState<SectionState<GoalSummary>>(EMPTY_GOALS);
  const [abilities, setAbilities] = useState<SectionState<AbilitySummary>>(EMPTY_ABILITIES);
  const [fleet, setFleet] = useState<SectionState<FleetNode>>(EMPTY_FLEET);
  const [blueprints, setBlueprints] = useState<BlueprintState>(EMPTY_BLUEPRINTS);
  const [loading, setLoading] = useState(false);

  const loadGoals = useCallback(async () => {
    setLoading(true);
    try {
      setGoals({ rows: await fetchGoalSummaries(), notice: null, error: null });
    } catch (e) {
      if (isControlPlaneUnavailable(e)) {
        setGoals({ rows: null, notice: "这个实例没接台账库，Tide 轮次读不到（不是没有目标）。", error: null });
      } else if (isControlPlaneAbsent(e)) {
        setGoals({ rows: null, notice: "这个实例没有 Tide 台账面。", error: null });
      } else {
        setGoals({ rows: null, notice: null, error: `Tide 轮次读取失败（${String((e as Error)?.message ?? e)}）。` });
      }
    }
    setLoading(false);
  }, []);

  const loadAbilities = useCallback(async () => {
    setLoading(true);
    try {
      setAbilities({ rows: await fetchAbilities(), notice: null, error: null });
    } catch (e) {
      if (isControlPlaneUnavailable(e)) {
        setAbilities({ rows: null, notice: "这个实例的能力库还没起来。", error: null });
      } else if (isControlPlaneAbsent(e)) {
        setAbilities({ rows: null, notice: "这个实例没有能力目录面。", error: null });
      } else {
        setAbilities({ rows: null, notice: null, error: `能力目录读取失败（${String((e as Error)?.message ?? e)}）。` });
      }
    }
    setLoading(false);
  }, []);

  const loadFleet = useCallback(async () => {
    setLoading(true);
    try {
      setFleet({ rows: await fetchFleetNodes(), notice: null, error: null });
    } catch (e) {
      if (isControlPlaneUnavailable(e)) {
        setFleet({ rows: null, notice: "这个实例的机群名录暂时读不到（机群库未就绪）。", error: null });
      } else if (isControlPlaneAbsent(e)) {
        setFleet({ rows: null, notice: "这个实例没有机群面。", error: null });
      } else {
        setFleet({ rows: null, notice: null, error: `机群状态读取失败（${String((e as Error)?.message ?? e)}）。` });
      }
    }
    setLoading(false);
  }, []);

  const loadBlueprints = useCallback(async () => {
    setLoading(true);
    try {
      const report = await fetchBlueprintReport();
      // absent 是「这个部署没有 product-blueprints 目录」，不是「0 条故事」。
      setBlueprints({
        report,
        notice: report.absent ? "这个实例没有产品蓝图（product-blueprints 目录不存在）。" : null,
        error: null,
      });
    } catch (e) {
      if (isControlPlaneUnavailable(e)) {
        setBlueprints({ report: null, notice: "这个实例的产品蓝图暂时读不到。", error: null });
      } else if (isControlPlaneAbsent(e)) {
        setBlueprints({ report: null, notice: "这个实例没有产品蓝图面。", error: null });
      } else {
        setBlueprints({ report: null, notice: null, error: `产品蓝图读取失败（${String((e as Error)?.message ?? e)}）。` });
      }
    }
    setLoading(false);
  }, []);

  const load = useCallback(() => {
    if (tab === "goals") void loadGoals();
    else if (tab === "abilities") void loadAbilities();
    else if (tab === "fleet") void loadFleet();
    else void loadBlueprints();
  }, [tab, loadGoals, loadAbilities, loadFleet, loadBlueprints]);

  useDidShow(() => {
    load();
  });

  const copy = (value: string, label: string) => {
    void Taro.setClipboardData({ data: value }).then(() => {
      void Taro.showToast({ title: `已复制 ${label}`, icon: "none", duration: 1500 });
    });
  };

  // 四格共用的「提示 / 报错 / 骨架」状态；蓝图那一格没有 row 列表，rows 恒为 null。
  const section: SectionState<unknown> =
    tab === "goals"
      ? goals
      : tab === "abilities"
        ? abilities
        : tab === "fleet"
          ? fleet
          : { rows: null, notice: blueprints.notice, error: blueprints.error };
  const groups = tab === "abilities" && abilities.rows ? groupAbilitiesByDomain(abilities.rows) : [];
  // Recomputed on every render with the phone's own clock: pulling to refresh
  // after the 30-minute threshold flips a silent node even if the server
  // payload still says online.
  const now = Date.now();
  const fleetRows = fleet.rows ? sortFleetNodes(fleet.rows, { now }) : [];
  const blueprintReport = blueprints.report;
  const blueprintGroups = blueprintReport ? groupStoriesByBlueprint(blueprintReport) : [];
  const digest: StoryDigest | null = blueprintReport?.digest ?? null;
  const digestText =
    digest && digest.total !== null
      ? [`${digest.total} 条故事`, `已验收 ${digest.verified ?? 0}`, `待实现 ${digest.ready ?? 0}`]
          .concat(digest.unknown ? [`未声明 ${digest.unknown}`] : [])
          .join(" · ")
      : null;
  const docLine = (doc: BlueprintDoc | null): string => {
    if (!doc) return "未登记在蓝图索引里";
    const version = doc.version === null ? "版本未知" : `v${doc.version}`;
    const done = doc.storyCount === null || doc.verified === null ? "已验收数未知" : `已验收 ${doc.verified}/${doc.storyCount}`;
    return [doc.id, version, done, shortProjectTime(doc.updated)].filter(Boolean).join(" · ");
  };

  return (
    <View className="cp-page" data-testid="mp-control-page">
      <PageHeader title="控制面" />

      <View className="cp-tabs">
        {(
          [
            ["goals", "轮次"],
            ["abilities", "能力"],
            ["fleet", "机群"],
            ["blueprints", "蓝图"],
          ] as Array<[Tab, string]>
        ).map(([key, label]) => (
          <Text
            key={key}
            className={tab === key ? "cp-tab cp-tab-on" : "cp-tab"}
            data-testid={`mp-control-tab-${key}`}
            onClick={() => {
              if (key === tab) return;
              setTab(key);
              if (key === "goals") void loadGoals();
              else if (key === "abilities") void loadAbilities();
              else if (key === "fleet") void loadFleet();
              else void loadBlueprints();
            }}
          >
            {label}
          </Text>
        ))}
      </View>

      <ScrollView scrollY className="cp-scroll" enhanced showScrollbar={false}>
        {loading && section.rows === null ? (
          <>
            {[0, 1, 2].map((i) => (
              <View key={i} className="cp-skel" />
            ))}
          </>
        ) : null}

        {section.notice ? (
          <View className="cp-empty" data-testid="mp-control-notice">
            <Text>{section.notice}</Text>
          </View>
        ) : null}

        {section.error ? (
          <View className="cp-err" data-testid="mp-control-error">
            <Text className="cp-err-text">{section.error}</Text>
            <Text className="cp-err-retry" onClick={load}>
              重试
            </Text>
          </View>
        ) : null}

        {tab === "goals" ? (
          <>
            {goals.rows && goals.rows.length === 0 && !goals.notice && !goals.error ? (
              <View className="cp-empty">
                <Text>还没有 Tide 目标。</Text>
                <Text className="cp-empty-hint">目标在桌面端或 Tide 里开，手机端只读。</Text>
              </View>
            ) : null}
            {goals.rows?.map((g) => {
              const rounds = goalRoundsLabel(g);
              const roundText = g.openRound ? `第 ${g.openRound.number} 轮 · ${ROUND_STATUS[g.openRound.status] ?? g.openRound.status}` : null;
              return (
                <View key={g.id} className="cp-row" data-testid={`mp-control-goal-${g.id}`} onClick={() => copy(g.id, g.title)}>
                  <View className="cp-row-main">
                    <Text className="cp-row-title">{g.title}</Text>
                    <Text className="cp-row-meta">
                      {/* 轮次未知时这里空着，不写 0/12 */}
                      {[GOAL_STATUS[g.status] ?? g.status, rounds || "轮次未知", roundText, shortProjectTime(g.updatedAt)]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                    {g.pauseReason ? <Text className="cp-row-note">{g.pauseReason}</Text> : null}
                  </View>
                  <Text className="cp-row-copy">复制</Text>
                </View>
              );
            })}
          </>
        ) : tab === "abilities" ? (
          <>
            {abilities.rows && abilities.rows.length === 0 && !abilities.notice && !abilities.error ? (
              <View className="cp-empty">
                <Text>这个实例还没有发布能力。</Text>
              </View>
            ) : null}
            {groups.map((group) => (
              <View key={group.domain ?? "__none"}>
                <View className="cp-section">
                  <Text>{group.domain ?? "未归域"}</Text>
                </View>
                {group.items.map((a) => (
                  <View key={a.id} className="cp-row" data-testid={`mp-control-ability-${a.id}`} onClick={() => copy(a.id, a.name)}>
                    <View className="cp-row-main">
                      <Text className="cp-row-title">
                        {a.name}
                        {a.deprecated ? <Text className="cp-row-tag">已弃用</Text> : null}
                      </Text>
                      <Text className="cp-row-meta">{[abilityVersionLabel(a) || "版本未知", a.description].filter(Boolean).join(" · ")}</Text>
                    </View>
                    <Text
                      className="cp-row-copy"
                      data-testid={`mp-control-ability-detail-${a.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void Taro.navigateTo({
                          url: `/pages/ability-detail/index?abilityId=${encodeURIComponent(a.id)}`,
                        });
                      }}
                    >
                      详情
                    </Text>
                    <Text className="cp-row-copy">复制</Text>
                  </View>
                ))}
              </View>
            ))}
          </>
        ) : tab === "fleet" ? (
          <>
            {fleet.rows && fleet.rows.length === 0 && !fleet.notice && !fleet.error ? (
              <View className="cp-empty">
                <Text>还没有接入的机群节点。</Text>
                <Text className="cp-empty-hint">在桌面端「机器」里配对后这里会出现。</Text>
              </View>
            ) : null}
            {fleetRows.map((n) => {
              const status = fleetNodeStatus(n, { now });
              const alert = fleetNodeHasAlert(n, { now });
              return (
                <View key={n.deviceId} className="cp-row" data-testid={`mp-control-fleet-${n.deviceId}`} onClick={() => copy(n.deviceId, n.label)}>
                  <View className="cp-row-main">
                    <Text className="cp-row-title">
                      {n.label}
                      {alert ? <Text className="cp-row-tag">异常</Text> : null}
                    </Text>
                    <Text className="cp-row-meta">
                      {[FLEET_STATUS[status] ?? status, `最后心跳 ${heartbeatText(n, now)}`, n.alerts.length ? `${n.alerts.length} 条告警` : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  </View>
                  <Text className="cp-row-copy">复制</Text>
                </View>
              );
            })}
          </>
        ) : (
          <>
            {blueprintReport ? (
              <View className="cp-empty" data-testid="mp-control-blueprint-digest">
                <Text>{digestText ?? "故事条数未知（服务端没给统计）。"}</Text>
                {blueprintReport.problems ? (
                  <Text className="cp-empty-hint">{blueprintReport.problems} 行读不出来（YAML 读不懂或故事缺 id），服务端已记下。</Text>
                ) : null}
              </View>
            ) : null}

            {blueprintReport && !blueprintReport.absent && blueprintReport.stories.length === 0 ? (
              <View className="cp-empty">
                <Text>这份蓝图还没有登记故事。</Text>
                <Text className="cp-empty-hint">故事写在 product-blueprints 目录的 yaml 里，手机端只读。</Text>
              </View>
            ) : null}

            {blueprintGroups.map((group) => (
              <View key={group.doc?.id ?? group.stories[0]?.blueprint ?? "orphan"}>
                <View className="cp-section">
                  <Text>{docLine(group.doc)}</Text>
                </View>
                {group.stories.map((story) => (
                  <View
                    key={story.id}
                    className="cp-row"
                    data-testid={`mp-control-story-${story.id}`}
                    onClick={() => copy(story.id, story.title)}
                  >
                    <View className="cp-row-main">
                      <Text className="cp-row-title">
                        {story.title}
                        {story.statusKnown ? null : <Text className="cp-row-tag">未声明</Text>}
                      </Text>
                      <Text className="cp-row-meta">
                        {[
                          STORY_STATUS[story.status] ?? story.status,
                          story.acceptanceCount === null ? "验收条数未知" : `验收 ${story.acceptanceCount} 条`,
                          story.verdict ? `裁决 ${story.verdict}` : null,
                          story.id,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </View>
                    <Text className="cp-row-copy">复制</Text>
                  </View>
                ))}
              </View>
            ))}
          </>
        )}

        {/* 下钻入口（mobile-control-plane-tier1）：这两页是同一批数据的独立
            可寻址面——看板页按状态筛选 + 分页，组合页按域看声明与上线差额。
            放进控制面底部而不是新开 tab：它们都是只读二级面。 */}
        <View className="cp-drill" data-testid="mp-control-drill">
          <Text
            className="cp-drill-link"
            data-testid="mp-control-drill-tide"
            onClick={() => void Taro.navigateTo({ url: "/pages/tide/index" })}
          >
            潮汐看板（按状态筛选 · 分页）›
          </Text>
          <Text
            className="cp-drill-link"
            data-testid="mp-control-drill-abilities-board"
            onClick={() => void Taro.navigateTo({ url: "/pages/abilities-board/index" })}
          >
            能力组合（按域看声明与上线差额）›
          </Text>
          {/* 第二梯队（mobile-control-plane-tier2）：协议/隐私是审核要求的常驻
              可寻址页；能力详情页的入口在「能力」那格的每一行（带上 abilityId）。 */}
          <Text
            className="cp-drill-link"
            data-testid="mp-control-drill-legal-terms"
            onClick={() => void Taro.navigateTo({ url: "/pages/legal/terms/index" })}
          >
            用户协议 ›
          </Text>
          <Text
            className="cp-drill-link"
            data-testid="mp-control-drill-legal-privacy"
            onClick={() => void Taro.navigateTo({ url: "/pages/legal/privacy/index" })}
          >
            隐私政策 ›
          </Text>
        </View>

        <Text className="cp-foot">手机端控制面只读：派活、改目标、发布能力、改故事状态都在桌面端。</Text>
      </ScrollView>
    </View>
  );
}
