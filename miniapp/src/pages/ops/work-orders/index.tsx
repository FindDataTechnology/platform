import { useState } from "react";
import { Input, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { PagesetGate } from "@/pagesets";
import { IdentityMissing, useSurfaceIdentity } from "@/pagesets/surface-gate";
import { restApi } from "@/pagesets/ops-api-wire";
import PageHeader from "@/components/PageHeader";

export default function WorkOrdersPage() {
  const identity = useSurfaceIdentity("restaurant.ops");
  const ready = identity.value !== null;
  const [f, setF] = useState({ product: "", qty: "1", ref: "" });
  const [out, setOut] = useState<{ batches?: number; requirements?: unknown } | null>(null);
  const set = (k: keyof typeof f) => (e: { detail: { value: string } }) => setF((v) => ({ ...v, [k]: e.detail.value }));
  async function submit() {
    if (!ready) return;
    try {
      setOut(await restApi.workOrder(f));
    } catch (e) {
      Taro.showToast({ title: (e as Error).message, icon: "none" });
    }
  }
  return (
    <PagesetGate pagePath="pages/ops/work-orders">
      <View className="ue-page">
        <PageHeader title="生产工单" onBack={() => Taro.navigateBack({ fail: () => Taro.reLaunch({ url: "/pages/ops/home" }) })} />
        <ScrollView scrollY className="ue-scroll"><View className="ue-body">
          {!ready ? <IdentityMissing identity={identity} /> : null}
          <Input className="ue-input" placeholder="产品 SKU" value={f.product} onInput={set("product")} />
          <Input className="ue-input" placeholder="目标产出数量" value={f.qty} onInput={set("qty")} />
          <Input className="ue-input" placeholder="工单 ref（幂等键）" value={f.ref} onInput={set("ref")} />
          <Text className="ue-row-action" onClick={submit}>展开需求量</Text>
          {out ? <Text className="ue-note-line">批次 {out.batches}：{JSON.stringify(out.requirements)}</Text> : null}
        </View></ScrollView>
      </View>
    </PagesetGate>
  );
}
