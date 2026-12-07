import { Platform } from "react-native";

/** Paseo exposes copyText on all platforms; browser paste is an optional convenience. */
export async function readClipboardText(): Promise<string> {
  if (Platform.OS !== "web") throw new Error("Use the input's Paste action.");
  const clipboard = (globalThis as unknown as {
    navigator?: { clipboard?: { readText?: () => Promise<string> } };
  }).navigator?.clipboard;
  if (!clipboard?.readText) throw new Error("Clipboard reading is unavailable.");
  return clipboard.readText();
}
