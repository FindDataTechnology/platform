// 隐私政策（mobile-clients / S-app-store-ready A2）：原生侧只读展示。
//
// 正文与桌面端 /legal/privacy 同源（目前是法务定稿前的占位文案，不编造条款）。
// 深色跟系统走（useThemedStyles 从 palette 取色）；栈空返回落在资源页（内核表已登记）。

import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { type Palette, useThemedStyles } from "@/components/palette";
import { appSafeBack } from "@/lib/back";
import { legalDocEntry } from "@/lib/legal-doc";

const ROW_MIN = 56;
const DOC = legalDocEntry("privacy");

export default function LegalPrivacyScreen() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  return (
    <View style={[styles.page, { paddingTop: insets.top }]} testID="app-legal-privacy-page">
      <View style={styles.head}>
        <Pressable
          onPress={() => appSafeBack(router, DOC.route)}
          style={styles.back}
          accessibilityRole="button"
          accessibilityLabel={t("legal.back")}
          testID="app-legal-privacy-back"
        >
          <Text style={styles.backGlyph}>‹</Text>
        </Pressable>
        <Text style={styles.title}>{t(DOC.titleKey)}</Text>
        <View style={styles.back} />
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.body}>
        <View style={styles.card} testID="app-legal-privacy-body">
          <Text style={styles.cardTitle}>{t(DOC.titleKey)}</Text>
          <Text style={styles.cardText}>{t(DOC.placeholderKey)}</Text>
        </View>
      </ScrollView>
    </View>
  );
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: palette.paper, paddingHorizontal: 16 },
    head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: ROW_MIN },
    back: { width: ROW_MIN, justifyContent: "center" },
    backGlyph: { fontSize: 26, color: palette.ink },
    title: { fontSize: 20, fontWeight: "600", color: palette.ink },
    scroll: { flex: 1, minHeight: 0 },
    body: { paddingBottom: 24 },
    card: {
      padding: 16,
      borderRadius: 12,
      backgroundColor: palette.card,
      borderWidth: 1,
      borderColor: palette.line,
      gap: 8,
    },
    cardTitle: { fontSize: 16, fontWeight: "600", color: palette.ink },
    cardText: { fontSize: 14, color: palette.ink, lineHeight: 22 },
  });
