import { Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { PagesetGate } from "@/pagesets";
import PageHeader from "@/components/PageHeader";

const LINKS = [
  ["/pages/restaurant/recipes", "中央厨房配方", "出成率、组件、逐层工单"],
  ["/pages/restaurant/work-orders", "生产工单", "按配方展开需求量"],
  ["/pages/restaurant/labor", "门店排班", "班次、排班、工时（不算薪）"],
  ["/pages/restaurant/members", "会员与储值", "建档、充值、消费、积分"],
];

export default function RestHomePage() {
  return (
    <PagesetGate pagePath="pages/restaurant/home">
      <View className="ue-page">
        <PageHeader title="餐饮运营台" onBack={() => Taro.navigateBack({ fail: () => Taro.reLaunch({ url: "/pages/restaurant/home" }) })} />
        <View className="ue-body">
          <Text className="ue-note-line">只到工时与台账事实；不提供薪资发放、资金执行、退款/提现。</Text>
          {LINKS.map(([url, title, meta]) => (
            <View key={url} className="ue-row-card" onClick={() => Taro.navigateTo({ url })}>
              <Text className="ue-product-title">{title}</Text>
              <Text className="ue-product-meta">{meta}</Text>
            </View>
          ))}
        </View>
      </View>
    </PagesetGate>
  );
}
