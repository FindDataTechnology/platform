// Root error boundary for the Expo app.
//
// Expo Router's stock boundary renders only error.message ("Something went
// wrong"), which is useless for CI forensics on a release bundle where JS
// console output is not visible. This boundary keeps the same retry affordance
// and additionally shows the JS stack + component stack on screen, so a
// failing Maestro screenshot (and the captured simulator log, which receives
// the console.error line under process "app") carries the exact frame.

import { useEffect } from "react";
import { ScrollView, Text, Pressable, StyleSheet } from "react-native";
import { schemeConstant } from "./palette";

interface BoundaryProps {
  error?: Error | null;
  retry?: () => void | Promise<void>;
}

export function AppErrorBoundary({ error, retry }: BoundaryProps) {
  const message = error?.message ?? String(error ?? "Unknown error");
  const stack = error?.stack ?? "";
  // Belt-and-braces: release builds route console to the native log; the CI
  // capture predicate now includes process == "app" so this line lands in
  // simulator.log even if the screenshot clips long stacks.
  useEffect(() => {
    console.error("[app-error] rendering failed:", message, "\n", stack);
  }, [message, stack]);
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <Text testID="app-error-boundary" style={styles.title}>
        Something went wrong
      </Text>
      <Text style={styles.message}>Error: {message}</Text>
      {stack ? (
        <Text testID="app-error-stack" selectable style={styles.stack}>
          {stack}
        </Text>
      ) : null}
      {retry ? (
        <Pressable style={styles.retry} onPress={() => void retry()}>
          <Text style={styles.retryText}>Retry</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#000" },
  content: { paddingHorizontal: 24, paddingTop: 64, paddingBottom: 32 },
  title: { color: "#fff", fontSize: 26, fontWeight: "700", marginBottom: 8 },
  message: { color: "#fff", fontSize: 16, marginBottom: 12 },
  // Crash screen is scheme-independent by design: always black, always white
  // text, so it reads the same whether the phone is in light or dark.
  stack: { color: schemeConstant.crashInk, fontSize: 10, lineHeight: 14, fontFamily: "Menlo" },
  retry: {
    marginTop: 24,
    borderWidth: 1,
    borderColor: "#fff",
    paddingVertical: 12,
    alignItems: "center",
  },
  retryText: { color: "#fff", fontSize: 16, fontWeight: "600" },
});