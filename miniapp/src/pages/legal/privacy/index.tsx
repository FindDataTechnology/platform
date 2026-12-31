// 隐私政策（mobile-clients / S-miniapp-ship-ready A2）：小程序侧只读。
//
// 正文与桌面端 /legal/privacy 同源（目前是法务定稿前的占位文案，绝不编造条款）。
// 三态：loading 出骨架、ready 展示正文、失败态明确说「正文读不到」并给重试，
// 不留空白页。返回走 PageHeader 默认的 safeBack（栈空回控制面，内核表已登记）。

import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "@tarojs/components";
import PageHeader from "@/components/PageHeader";
import {
  legalFailureMessage,
  legalPageState,
  loadLegalDocument,
  type LegalDocument,
} from "../legal-doc";

export default function LegalPrivacyPage() {
  const [doc, setDoc] = useState<LegalDocument | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt 是重试开关，重跑同一个 load 是目的
  useEffect(() => {
    let alive = true;
    setDoc(null);
    setFailed(false);
    loadLegalDocument("privacy")
      .then((next) => {
        if (alive) setDoc(next);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  const state = legalPageState({ doc, failed });

  return (
    <View className="ab-page" data-testid="mp-legal-privacy" data-page-state={state}>
      <PageHeader title="隐私政策" />

      <ScrollView scrollY className="ab-scroll" enhanced showScrollbar={false}>
        {state === "loading" ? <View className="ab-skel" data-testid="mp-legal-privacy-loading" /> : null}

        {failed ? (
          <View className="ab-err" data-testid="mp-legal-privacy-failed">
            <Text className="ab-err-text">{legalFailureMessage("privacy")}</Text>
            <Text
              className="ab-err-retry"
              data-testid="mp-legal-privacy-retry"
              onClick={() => setAttempt((n) => n + 1)}
            >
              重试
            </Text>
          </View>
        ) : null}

        {state === "ready" && doc ? (
          <View className="ab-row" data-testid="mp-legal-privacy-body">
            <View className="ab-row-main">
              <Text className="ab-row-title">{doc.title}</Text>
              <Text className="ab-row-meta">{doc.placeholder}</Text>
              <Text className="ab-row-meta">{doc.sourceNote}</Text>
            </View>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
