import { Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { PagesetGate } from "@/pagesets";
import PageHeader from "@/components/PageHeader";

export default function AgriHomePage() {
  return (
    <PagesetGate pagePath="pages/agriculture/home">
      <View className="ue-page">
        <PageHeader title="农业溯源台账" onBack={() => Taro.navigateBack({ fail: () => Taro.reLaunch({ url: "/pages/agriculture/home" }) })} />
        <View className="ue-body">
          <Text className="ue-note-line">作业记录只追加、修改留痕、作废不删除；批次二维码对外只展示白名单字段。</Text>
          <View className="ue-row-card" onClick={() => Taro.navigateTo({ url: "/pages/agriculture/records" })}>
            <Text className="ue-product-title">作业记录</Text>
            <Text className="ue-product-meta">播种 / 施肥 / 打药 / 采收 / 加工 / 出入库</Text>
          </View>
          <View className="ue-row-card" onClick={() => Taro.navigateTo({ url: "/pages/agriculture/batches" })}>
            <Text className="ue-product-title">批次与二维码</Text>
            <Text className="ue-product-meta">建批次、看批次号与不可枚举令牌</Text>
          </View>
        </View>
      </View>
    </PagesetGate>
  );
}
