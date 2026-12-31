// Materialises the E2E capture audio fixture inside the app's own cache.
//
// The CI emulator boots with -noaudio, so there is no microphone input for the
// long-recording flow. The build-time seam (EXPO_PUBLIC_E2E_CAPTURE) swaps
// ONLY the recorder adapter: start/stop hand back a tiny RIFF-tagged file the
// app owns, while slice upload, ASR, AI minutes, the topic picker and room
// delivery all stay production's code paths.
import { File, Paths } from "expo-file-system";

/** Write a tiny RIFF-prefixed take into the app cache and return its file:// URI. */
export function materializeE2eCapture(fixtureName: string): { uri: string; fileName: string } {
  const fileName = fixtureName.split("/").pop() || "e2e-capture.m4a";
  const file = new File(Paths.cache, fileName);
  if (file.exists) file.delete();
  file.create();
  // RIFF magic is accepted by the server's container gate; the body is filler
  // because the mock upstream never decodes audio.
  file.write("RIFF" + "0".repeat(2048));
  return { uri: file.uri, fileName };
}

/**
 * Deterministic recorder adapter for the e2e capture flow. `stop()` always
 * reports at least MIN_SLICE_MS so a pause/stop landing immediately after
 * `start()` still produces one uploadable slice (production's MIN_SLICE_MS is
 * 500ms).
 */
export function createE2eCaptureAdapter(fixtureName: string) {
  let startedAt = 0;
  let current: { uri: string; fileName: string } | null = null;

  return {
    isSupported: () => true,
    requestPermission: async () => true,
    start: async () => {
      current = materializeE2eCapture(fixtureName);
      startedAt = Date.now();
    },
    stop: async () => {
      const elapsed = startedAt > 0 ? Date.now() - startedAt : 0;
      const file = current ?? materializeE2eCapture(fixtureName);
      const durationMs = Math.max(elapsed, 1200);
      return { artifact: { uri: file.uri, durationMs }, fileName: file.fileName, durationMs, empty: false };
    },
    cancel: async () => {
      startedAt = 0;
      current = null;
    },
  };
}