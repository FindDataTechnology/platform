// The build-time seam for the mobile long-recording Maestro flow.
//
// Kept free of `expo-file-system` so node tests can import it (the fixture
// materialiser and adapter live in e2e-capture-fixture.ts). Production never
// sets EXPO_PUBLIC_E2E_CAPTURE, so e2eCaptureName() is null there and the
// capture control uses the real expo recorder.
//
// Read the env var through a literal `process.env.EXPO_PUBLIC_*` expression:
// babel-preset-expo only statically inlines that exact shape at bundle time.
const INLINED_E2E_CAPTURE = process.env.EXPO_PUBLIC_E2E_CAPTURE;

/** The e2e fixture file name, or null in any normal build. */
export function e2eCaptureName(env?: Record<string, string | undefined>): string | null {
  const raw = String((env ? env.EXPO_PUBLIC_E2E_CAPTURE : INLINED_E2E_CAPTURE) ?? "").trim();
  return raw || null;
}