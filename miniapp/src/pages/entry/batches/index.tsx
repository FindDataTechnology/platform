import { useEffect, useState } from "react";
import { Input, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { PagesetGate } from "@/pagesets";
import { IdentityMissing, useSurfaceIdentity } from "@/pagesets/surface-gate";
import { agriApi } from "@/pagesets/ops-api-wire";
import PageHeader from "@/components/PageHeader";

// biome-ignore lint/suspicious/noExplicitAny: 行数据来自租户自建表单，字段由运行时定义
 type Row = Record<string, any>;

export default function AgriBatchesPage() {
  const identity = useSurfaceIdentity("agriculture.entry");
  const ready = identity.value !== null;
  const [rows, setRows] = useState<Row[]>([]);
  const [form, setForm] = useState({ plot: "", crop: "", start: "", end: "" });
  const [error, setError] = useState("");

  async function load() {
    try { setRows(await agriApi.batches()); setError(""); }
    catch (e) { setError((e as Error).message); }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: load 是稳定的页面内闭包，ready 变化时才需要重跑。
  useEffect(() => { if (ready) load(); }, [ready]);
  const set = (k: keyof typeof form) => (e: { detail: { value: string } }) => setForm((f) => ({ ...f, [k]: e.detail.value }));

  async function submit() {
    if (!ready) return;
    try {
      await agriApi.createBatch(form);
      setForm({ plot: "", crop: "", start: "", end: "" });
      await load();
    } catch (e) {
      Taro.showToast({ title: (e as Error).message, icon: "none" });
    }
  }
  return (
    <PagesetGate pagePath="pages/entry/batches">
      <View className="ue-page">
        <PageHeader title="批次与二维码" onBack={() => Taro.navigateBack({ fail: () => Taro.reLaunch({ url: "/pages/entry/home" }) })} />
        <ScrollView scrollY className="ue-scroll">
          <View className="ue-body">
          {!ready ? <IdentityMissing identity={identity} /> : null}
            {error ? <Text className="ue-note-line">读取失败：{error}</Text> : null}
            <View className="ue-row-card">
              <Input className="ue-input" placeholder="地块 ref" value={form.plot} onInput={set("plot")} />
              <Input className="ue-input" placeholder="作物 ref" value={form.crop} onInput={set("crop")} />
              <Input className="ue-input" placeholder="起始日" value={form.start} onInput={set("start")} />
              <Input className="ue-input" placeholder="截止日" value={form.end} onInput={set("end")} />
              <Text className="ue-row-action" onClick={submit}>创建批次</Text>
            </View>
            {rows.map((b) => (
              <View key={b.ref} className="ue-row-card">
                <Text className="ue-product-title">{b.payload?.code}</Text>
                <Text className="ue-product-meta">{b.ref} · {b.payload?.start}~{b.payload?.end}</Text>
                <Text className="ue-note-line">公开令牌：{b.payload?.public_token}</Text>
              </View>
            ))}
          </View>
        </ScrollView>
      </View>
    </PagesetGate>
  );
}
