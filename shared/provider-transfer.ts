import { providerTransferSchema, type ProviderTransfer } from "./contracts";
import { pick, type Lang } from "./i18n";

export const MAX_TRANSFER_CHARS = 10 * 1024 * 1024;

/** Keep parse errors generic: validation details can contain credentials. */
export function parseProviderTransfer(text: string, lang: Lang): ProviderTransfer {
  if (text.length > MAX_TRANSFER_CHARS)
    throw new Error(pick(lang, "剪贴板内容超过 10 MB，请分批导入。", "Clipboard content exceeds 10 MB. Import in smaller batches."));
  try {
    return providerTransferSchema.parse(JSON.parse(text.replace(/^\uFEFF/, "").trim()));
  } catch {
    throw new Error(pick(lang,
      "内容不是有效的 Provider 导出数据，请复制本插件导出的完整 JSON（版本 1）。",
      "Invalid provider data. Copy the complete JSON exported by this plugin (version 1)."));
  }
}
