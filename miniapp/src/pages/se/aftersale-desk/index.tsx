// SE 售后处置（add-erp-aftersale-disposition）：运营侧接单/审核/完成/驳回。
// 完成态要求绑定已确认的入库/出库单——数量事实由库存作业车道产生，本页不造库存。

import { useState } from "react";
import { Input, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { PagesetGate } from "@/pagesets";
import { seApi } from "@/pagesets/se-api-wire";
import { type SeAftersaleDetail, type SeAftersaleRow } from "@/pagesets/surface-api";
import { ErrorLine, IdentityMissing, useSurfaceIdentity, useSurfaceRead } from "@/pagesets/surface-gate";
import { ErpStateLine } from "@/pagesets/ue-states";
import PageHeader from "@/components/PageHeader";

const PAGE_PATH = "pages/se/aftersale-desk";
const SURFACE = "supply-chain.se" as const;

const STATUS_LABEL: Record<string, string> = {
  submitted: "待接单",
  accepted: "已接单",
  processing: "处置中",
  completed: "已完成",
  rejected: "已驳回",
};

export default function SeAftersaleDeskPage() {
  const identity = useSurfaceIdentity(SURFACE);
  const ready = identity.value !== null;
  const [status, setStatus] = useState<string>("submitted");
  const read = useSurfaceRead(
    () => seApi.aftersaleQueue({ status: status === "all" ? undefined : status, limit: 50 }),
    ready,
    status,
  );
  const rows: SeAftersaleRow[] = read.data?.data ?? [];
  const [selected, setSelected] = useState<SeAftersaleDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [inventoryRef, setInventoryRef] = useState("");
  const [reason, setReason] = useState("");

  async function open(requestId?: string) {
    if (!requestId) return;
    setBusy(true);
    try {
      setSelected(await seApi.aftersaleDetail(requestId));
      setInventoryRef("");
      setReason("");
    } catch {
      Taro.showToast({ title: "读取失败", icon: "none" });
    } finally {
      setBusy(false);
    }
  }

  async function run(action: () => Promise<SeAftersaleDetail>) {
    setBusy(true);
    try {
      setSelected(await action());
      Taro.showToast({ title: "已提交", icon: "success" });
      read.reload();
    } catch {
      Taro.showToast({ title: "操作失败，请看服务端原因", icon: "none" });
    } finally {
      setBusy(false);
    }
  }

  const id = selected?.requestId;

  return (
    <PagesetGate pagePath={PAGE_PATH}>
      <View className="ue-page" data-testid="se-aftersale-desk-page">
        <PageHeader
          title="售后处置"
          onBack={() => Taro.navigateBack({ fail: () => Taro.reLaunch({ url: "/pages/se/home" }) })}
        />
        <ScrollView scrollY className="ue-scroll">
          <View className="ue-body">
            {!ready ? <IdentityMissing identity={identity} /> : null}

            {ready ? (
              <View className="ue-chip-row">
                {([
                  ["submitted", "待接单"],
                  ["accepted", "已接单"],
                  ["processing", "处置中"],
                  ["completed", "已完成"],
                  ["rejected", "已驳回"],
                  ["all", "全部"],
                ] as const).map(([v, label]) => (
                  <Text
                    key={v}
                    className={`ue-chip${status === v ? " ue-chip-active" : ""}`}
                    onClick={() => {
                      setStatus(v);
                      setSelected(null);
                    }}
                  >
                    {label}
                  </Text>
                ))}
              </View>
            ) : null}

            {ready && read.loading ? <ErpStateLine text="加载中…" /> : null}
            {ready && read.error ? <ErrorLine error={read.error} /> : null}
            {ready && !read.loading && !read.error && rows.length === 0 ? (
              <ErpStateLine text="没有该状态的售后申请" />
            ) : null}

            <View className="ue-list" data-testid="se-aftersale-list">
              {rows.map((r) => (
                <View
                  key={r.requestId}
                  className="ue-row-card"
                  data-testid="se-aftersale-row"
                  onClick={() => open(r.requestId)}
                >
                  <View className="ue-row-main">
                    <Text className="ue-product-title">
                      {r.requestId} · {r.kind}
                    </Text>
                    <Text className="ue-product-meta">
                      {STATUS_LABEL[r.status ?? ""] ?? r.status} · 订单 {r.orderId}
                    </Text>
                  </View>
                  <Text className="ue-row-action">处置</Text>
                </View>
              ))}
            </View>

            {selected ? (
              <View className="ue-body" data-testid="se-aftersale-detail">
                <Text className="ue-product-title">
                  {selected.requestId} · {STATUS_LABEL[selected.status ?? ""] ?? selected.status}
                </Text>
                <Text className="ue-product-meta">{selected.next_action}</Text>
                {(selected.lines ?? []).map((ln) => (
                  <Text key={ln.product} className="ue-product-meta">
                    {ln.product} × {ln.qty}
                    {ln.unit ? ` ${ln.unit}` : ""}
                    {ln.applied_total ? `（累计申请 ${ln.applied_total}）` : ""}
                  </Text>
                ))}
                {(selected.timeline ?? []).map((t) => (
                  <Text key={`${t.status}-${t.at}`} className="ue-note-line">
                    {STATUS_LABEL[t.status ?? ""] ?? t.status} · {t.at}
                    {t.reason ? ` · ${t.reason}` : ""}
                  </Text>
                ))}

                {selected.status === "submitted" ? (
                  <Text
                    className="ue-row-action"
                    data-testid="se-aftersale-accept"
                    onClick={() => !busy && run(() => seApi.aftersaleAccept(id!, {}))}
                  >
                    接单
                  </Text>
                ) : null}
                {selected.status === "accepted" ? (
                  <Text
                    className="ue-row-action"
                    onClick={() => !busy && run(() => seApi.aftersaleProcessing(id!, {}))}
                  >
                    开始处置
                  </Text>
                ) : null}
                {selected.status === "processing" ? (
                  <View>
                    <Text className="ue-note-line">
                      完成前须绑定已确认的入库/出库单（数量事实由库存作业车道产生）
                    </Text>
                    <Input
                      className="ue-input"
                      placeholder="库存单据号（如 IR-… / IO-…）"
                      value={inventoryRef}
                      onInput={(e) => setInventoryRef(e.detail.value)}
                    />
                    <Text
                      className="ue-row-action"
                      onClick={() =>
                        !busy &&
                        inventoryRef.trim() &&
                        run(() => seApi.aftersaleComplete(id!, { inventoryRef: inventoryRef.trim() }))
                      }
                    >
                      完成处置
                    </Text>
                  </View>
                ) : null}
                {selected.status !== "completed" && selected.status !== "rejected" ? (
                  <View>
                    <Input
                      className="ue-input"
                      placeholder="驳回理由（必填）"
                      value={reason}
                      onInput={(e) => setReason(e.detail.value)}
                    />
                    <Text
                      className="ue-row-action"
                      onClick={() =>
                        !busy && reason.trim() && run(() => seApi.aftersaleReject(id!, { reason: reason.trim() }))
                      }
                    >
                      驳回
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}

            <Text className="ue-note-line">
              受理与接单不产生库存或分录；退货入库/换货出库须在仓管作业过确认门后才可完成售后。
            </Text>
            <View className="ue-bottom-pad" />
          </View>
        </ScrollView>
      </View>
    </PagesetGate>
  );
}
