import { useEffect, useState } from "react";
import { Input, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { PagesetGate } from "@/pagesets";
import { IdentityMissing, useSurfaceIdentity } from "@/pagesets/surface-gate";
import { restApi } from "@/pagesets/ops-api-wire";
import PageHeader from "@/components/PageHeader";

export default function MembersPage() {
  const identity = useSurfaceIdentity("restaurant.ops");
  const ready = identity.value !== null;
  // biome-ignore lint/suspicious/noExplicitAny: 行数据来自租户自建表单，字段由运行时定义
  const [rows, setRows] = useState<any[]>([]);
  const [f, setF] = useState({ identifier: "", name: "", amount: "100", external_ref: "" });
  // biome-ignore lint/suspicious/noExplicitAny: 会员记录同样是租户定义的动态形状
  const [member, setMember] = useState<any>(null);
  const set = (k: keyof typeof f) => (e: { detail: { value: string } }) => setF((v) => ({ ...v, [k]: e.detail.value }));

  async function load() {
    try { setRows(await restApi.members()); } catch (e) { Taro.showToast({ title: (e as Error).message, icon: "none" }); }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: load 是稳定的页面内闭包，ready 变化时才需要重跑。
  useEffect(() => { if (ready) load(); }, [ready]);
  async function create() {
    if (!ready) return;
    try { setMember(await restApi.createMember({ identifier: f.identifier, name: f.name })); await load(); }
    catch (e) { Taro.showToast({ title: (e as Error).message, icon: "none" }); }
  }
  async function topup() {
    if (!ready) return;
    if (!member) return;
    try {
      const out = await restApi.storedValue(member.ref, { kind: "topup", amount: f.amount, external_ref: f.external_ref, channel: "miniapp" });
      Taro.showToast({ title: `余额 ${(out as { balance?: string | number }).balance}`, icon: "success" });
    } catch (e) { Taro.showToast({ title: (e as Error).message, icon: "none" }); }
  }
  return (
    <PagesetGate pagePath="pages/ops/members">
      <View className="ue-page">
        <PageHeader title="会员与储值" onBack={() => Taro.navigateBack({ fail: () => Taro.reLaunch({ url: "/pages/ops/home" }) })} />
        <ScrollView scrollY className="ue-scroll"><View className="ue-body">
          {!ready ? <IdentityMissing identity={identity} /> : null}
          <Text className="ue-note-line">储值只记商家负债；不提供退款/提现/资金池。</Text>
          <Input className="ue-input" placeholder="手机号或 openid" value={f.identifier} onInput={set("identifier")} />
          <Input className="ue-input" placeholder="姓名" value={f.name} onInput={set("name")} />
          <Text className="ue-row-action" onClick={create}>建档</Text>
          <Input className="ue-input" placeholder="充值金额" value={f.amount} onInput={set("amount")} />
          <Input className="ue-input" placeholder="外部支付流水（必填）" value={f.external_ref} onInput={set("external_ref")} />
          <Text className="ue-row-action" onClick={topup}>充值（所选会员）</Text>
          {member ? <Text className="ue-note-line">当前会员：{member.ref}</Text> : null}
          {rows.map((m) => (
            <View key={m.ref} className="ue-row-card" onClick={() => setMember(m)}>
              <Text className="ue-product-title">{m.payload?.name || m.payload?.identifier}</Text>
              <Text className="ue-product-meta">{m.ref}</Text>
            </View>
          ))}
        </View></ScrollView>
      </View>
    </PagesetGate>
  );
}
