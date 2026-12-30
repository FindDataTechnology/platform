import { useState } from "react";
import { Input, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { PagesetGate } from "@/pagesets";
import { IdentityMissing, useSurfaceIdentity } from "@/pagesets/surface-gate";
import { restApi } from "@/pagesets/ops-api-wire";
import PageHeader from "@/components/PageHeader";

export default function RecipesPage() {
  const identity = useSurfaceIdentity("restaurant.ops");
  const ready = identity.value !== null;
  const [f, setF] = useState({ product: "", output_qty: "10", yield_rate: "0.8", components: '[{"sku":"RM-1","qty":"2"}]' });
  const set = (k: keyof typeof f) => (e: { detail: { value: string } }) => setF((v) => ({ ...v, [k]: e.detail.value }));
  async function submit() {
    if (!ready) return;
    try {
      const components = JSON.parse(f.components);
      const out = await restApi.createRecipe({ product: f.product, output_qty: f.output_qty, yield_rate: f.yield_rate, components });
      Taro.showToast({ title: `配方 v${(out as { version?: number }).version ?? "?"}`, icon: "success" });
    } catch (e) {
      Taro.showToast({ title: (e as Error).message, icon: "none" });
    }
  }
  return (
    <PagesetGate pagePath="pages/ops/recipes">
      <View className="ue-page">
        <PageHeader title="中央厨房配方" onBack={() => Taro.navigateBack({ fail: () => Taro.reLaunch({ url: "/pages/ops/home" }) })} />
        <ScrollView scrollY className="ue-scroll"><View className="ue-body">
          {!ready ? <IdentityMissing identity={identity} /> : null}
          <Text className="ue-note-line">出成率必填；组件需求量 = 用量 × 目标产出 ÷ (产出 × 出成率)。半成品请逐层建工单。</Text>
          <Input className="ue-input" placeholder="产品 SKU" value={f.product} onInput={set("product")} />
          <Input className="ue-input" placeholder="配方产出数量" value={f.output_qty} onInput={set("output_qty")} />
          <Input className="ue-input" placeholder="出成率 (0,1]" value={f.yield_rate} onInput={set("yield_rate")} />
          <Input className="ue-input" placeholder='组件 JSON' value={f.components} onInput={set("components")} />
          <Text className="ue-row-action" onClick={submit}>登记配方</Text>
        </View></ScrollView>
      </View>
    </PagesetGate>
  );
}
