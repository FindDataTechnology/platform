import { useEffect, useState } from "react";
import { Input, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { PagesetGate } from "@/pagesets";
import { IdentityMissing, useSurfaceIdentity } from "@/pagesets/surface-gate";
import { agriApi } from "@/pagesets/ops-api-wire";
import PageHeader from "@/components/PageHeader";

// biome-ignore lint/suspicious/noExplicitAny: 行数据来自租户自建表单，字段由运行时定义
 type Row = Record<string, any>;

export default function AgriRecordsPage() {
  const identity = useSurfaceIdentity("agriculture.entry");
  const ready = identity.value !== null;
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ date: "", plot: "", crop: "", qty: "", person: "" });
  const [kind, setKind] = useState("sow");

  async function load() {
    try {
      setRows(await agriApi.operations());
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: load 是稳定的页面内闭包，ready 变化时才需要重跑。
  useEffect(() => { if (ready) load(); }, [ready]);

  async function submit() {
    if (!ready) return;
    try {
      await agriApi.createOperation({ kind, ...form, client_ref: `ui-${Date.now()}` });
      setForm({ date: "", plot: "", crop: "", qty: "", person: "" });
      await load();
    } catch (e) {
      Taro.showToast({ title: (e as Error).message, icon: "none" });
    }
  }

  const set = (k: keyof typeof form) => (e: { detail: { value: string } }) => setForm((f) => ({ ...f, [k]: e.detail.value }));
  return (
    <PagesetGate pagePath="pages/entry/records">
      <View className="ue-page">
        <PageHeader title="作业记录" onBack={() => Taro.navigateBack({ fail: () => Taro.reLaunch({ url: "/pages/entry/home" }) })} />
        <ScrollView scrollY className="ue-scroll">
          <View className="ue-body">
            {!ready ? <IdentityMissing identity={identity} /> : null}
            {error ? <Text className="ue-note-line">读取失败：{error}</Text> : null}
            <View className="ue-row-card">
              <Text className="ue-note-line">类型：{kind}</Text>
              <Input className="ue-input" placeholder="类型：sow/fertilize/spray/harvest" value={kind} onInput={(e) => setKind(e.detail.value)} />
              <Input className="ue-input" placeholder="日期 YYYY-MM-DD" value={form.date} onInput={set("date")} />
              <Input className="ue-input" placeholder="地块 ref（AG-PLOT-…）" value={form.plot} onInput={set("plot")} />
              <Input className="ue-input" placeholder="作物 ref（harvest/sow 用）" value={form.crop} onInput={set("crop")} />
              <Input className="ue-input" placeholder="数量" value={form.qty} onInput={set("qty")} />
              <Input className="ue-input" placeholder="操作人" value={form.person} onInput={set("person")} />
              <Text className="ue-row-action" onClick={submit}>提交记录</Text>
            </View>
            {rows.map((r) => (
              <View key={r.ref} className="ue-row-card">
                <Text className="ue-product-title">{r.kind} · {r.payload?.date}</Text>
                <Text className="ue-product-meta">{r.ref} · 地块 {r.payload?.plot} · {r.voided ? "已作废" : ""}</Text>
              </View>
            ))}
          </View>
        </ScrollView>
      </View>
    </PagesetGate>
  );
}
