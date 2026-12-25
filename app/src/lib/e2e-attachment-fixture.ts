// Materialises the E2E attachment fixture inside the app's own cache.
//
// The build-time seam (EXPO_PUBLIC_E2E_ATTACHMENT) only needs to be truthy. A
// fixture pushed by adb to /data/local/tmp is NOT readable by the Android app
// sandbox (SELinux), so run 51859705039 opened no picker (the inline seam
// worked) but the upload failed and the chip showed "0 B · failed". Writing
// the fixture through expo-file-system yields a file:// URI the app owns, so
// RN's FormData uploads it through production's file path.
import { File, Paths } from "expo-file-system";
import { e2ePickedFile, type PickedFile } from "./room-attachment-transport";

export const E2E_ATTACHMENT_CONTENT = "maestro attachment fixture\n";

export function materializeE2eAttachment(fixturePath: string): PickedFile {
  const base = fixturePath.split("/").pop() || "maestro-attachment.txt";
  const file = new File(Paths.cache, base);
  if (file.exists) file.delete();
  file.create();
  file.write(E2E_ATTACHMENT_CONTENT);
  return { ...e2ePickedFile(file.uri), name: base, size: file.size };
}