import { useEffect, useState } from "react";
import { Input, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { PagesetGate } from "@/pagesets";
import { IdentityMissing, useSurfaceIdentity } from "@/pagesets/surface-gate";
import { restApi } from "@/pagesets/ops-api-wire";
import PageHeader from "@/components/PageHeader";

export default function LaborPage() {
  const identity = useSurfaceIdentity("restaurant.ops");
  const ready = identity.value !== null;
  const [store, setStore] = useState("S1");
  const [shift, setShift] = useState<{ ref: string } | null>(null);
  const [roster, setRoster] = useState<{ ref: string; payload?: { staff?: string; date?: string } }[]>([]);
  const [hours, setHours] = useState<{ total_hours?: number } | null>(null);
  const [f, setF] = useState({ name: "早班", start: "09:00", end: "17:00", staff: "E1", date: "" });
  const set = (k: keyof typeof f) => (e: { detail: { value: string } }) => setF((v) => ({ ...v, [k]: e.detail.value }));

  async function refresh() {
    try {
      setRoster((await restApi.roster(store)) as { ref: string; payload?: { staff?: string; date?: string } }[]);
      setHours(await restApi.hours(store, "2026-01-01", "2026-12-31"));
    } catch (e) {
      Taro.showToast({ title: (e as Error).message, icon: "none" });
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh 是稳定的页面内闭包，ready 变化时才需要重跑。
  useEffect(() => { if (ready) refresh(); }, [ready]);
  async function createShift() {
    if (!ready) return;
    try {
      setShift((await restApi.createShift({ store, name: f.name, start: f.start, end: f.end })) as { ref: string } | null);
      Taro.showToast({ title: "班次已建", icon: "success" });
    } catch (e) { Taro.showToast({ title: (e as Error).message, icon: "none" }); }
  }
  async function assign() {
    if (!ready) return;
    if (!shift) return;
    try {
      await restApi.assign({ store, staff: f.staff, date: f.date, shift_ref: shift.ref });
      await refresh();
    } catch (e) { Taro.showToast({ title: (e as Error).message, icon: "none" }); }
  }
  return (
    <PagesetGate pagePath="pages/ops/labor">
      <View className="ue-page">
        <PageHeader title="门店排班" onBack={() => Taro.navigateBack({ fail: () => Taro.reLaunch({ url: "/pages/ops/home" }) })} />
        <ScrollView scrollY className="ue-scroll"><View className="ue-body">
          {!ready ? <IdentityMissing identity={identity} /> : null}
          <Text className="ue-note-line">只到工时事实，不计算薪资/社保个税。</Text>
          <Input className="ue-input" placeholder="门店" value={store} onInput={(e) => setStore(e.detail.value)} />
          <Input className="ue-input" placeholder="班次名" value={f.name} onInput={set("name")} />
          <Input className="ue-input" placeholder="开始 HH:MM" value={f.start} onInput={set("start")} />
          <Input className="ue-input" placeholder="结束 HH:MM" value={f.end} onInput={set("end")} />
          <Text className="ue-row-action" onClick={createShift}>建班次</Text>
          <Input className="ue-input" placeholder="员工" value={f.staff} onInput={set("staff")} />
          <Input className="ue-input" placeholder="排班日期" value={f.date} onInput={set("date")} />
          <Text className="ue-row-action" onClick={assign}>排班</Text>
          <Text className="ue-note-line">总工时：{hours?.total_hours ?? "-"}</Text>
          {roster.map((r) => <Text key={r.ref} className="ue-product-meta">{r.ref} · {r.payload?.staff} · {r.payload?.date}</Text>)}
        </View></ScrollView>
      </View>
    </PagesetGate>
  );
}
