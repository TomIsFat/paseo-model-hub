import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { exportProvidersRpc, type Connection, type PortableProvider } from "../shared/contracts";
import { MAX_TRANSFER_CHARS, parseProviderTransfer } from "../shared/provider-transfer";
import { protocolLabel } from "./format";
import { readClipboardText } from "./web";
import type { ManagerState } from "./useManager";
import { Badge, Btn, EmptyState, Notice, Sheet, TextField, useLayout, useTokens, useTr } from "./ui";

export function ProviderTransferActions({ manager }: { manager: ManagerState }) {
  const { theme, compact } = useLayout();
  const { tr, lang } = useTr();
  const t = useTokens(theme, compact);
  const toast = useToast();
  const exportProviders = useRpc(exportProvidersRpc);
  const [mode, setMode] = useState<"export" | "import" | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [providers, setProviders] = useState<PortableProvider[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [text, setText] = useState("");
  const [copyFallback, setCopyFallback] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pasteHint, setPasteHint] = useState(false);
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  // Discard clipboard responses from a dismissed or replaced sheet.
  const session = useRef(0);

  const all = (length: number) => new Set(Array.from({ length }, (_, index) => index));
  const reset = () => {
    session.current++;
    setProviders([]);
    setSelected(new Set());
    setText("");
    setCopyFallback("");
    setError(null);
    setPasteHint(false);
  };
  const close = () => {
    if (locked.current) return;
    reset();
    setMode(null);
  };
  const parse = (value: string) => {
    session.current++;
    setError(null);
    try {
      const data = parseProviderTransfer(value, lang);
      setProviders(data.providers);
      setSelected(all(data.providers.length));
      setText("");
      setPasteHint(false);
    } catch (error) {
      setProviders([]);
      setSelected(new Set());
      setError((error as Error).message);
    }
  };
  const paste = async () => {
    const current = ++session.current;
    setError(null);
    setProviders([]);
    setSelected(new Set());
    setText("");
    setPasteHint(false);
    try {
      const value = await readClipboardText();
      if (session.current !== current) return;
      if (value.trim()) parse(value);
      else setError(tr("剪贴板为空，请先复制 Provider 导出数据。", "The clipboard is empty. Copy an exported provider bundle first."));
    } catch {
      if (session.current === current) setPasteHint(true);
    }
  };
  const openExport = () => {
    reset();
    const rows = manager.snapshot?.connections ?? [];
    setConnections(rows);
    setSelected(all(rows.length));
    setMode("export");
  };
  const openImport = () => {
    reset();
    setMode("import");
    // Read in the click handler to retain browser clipboard permission gestures.
    void paste();
  };
  const rows = mode === "export" ? connections : providers;
  const submit = async () => {
    if (locked.current || !selected.size) return;
    locked.current = true;
    setPending(true);
    setError(null);
    let done = false;
    try {
      if (mode === "export") {
        const data = await exportProviders({
          connections: connections.filter((_, index) => selected.has(index)).map((conn) => conn.id), lang,
        });
        const json = JSON.stringify(data, null, 2);
        if (json.length > MAX_TRANSFER_CHARS)
          throw new Error(tr("导出内容超过 10 MB，请减少所选 Provider 并分批导出。", "Export exceeds 10 MB. Select fewer providers per batch."));
        setCopyFallback(json);
        // Await the actual clipboard write; an RPC success alone is not a copy.
        await copyText(json);
        toast.show(tr(`已复制 ${selected.size} 个 Provider。`, `Copied ${selected.size} providers.`), { variant: "success" });
        done = true;
      } else {
        done = await manager.run({
          type: "importProviders", providers: providers.filter((_, index) => selected.has(index)),
        }, { key: "importProviders", errorPrefix: tr("导入失败", "Import failed") });
      }
    } catch {
      setError(mode === "export"
        ? tr("导出或复制失败。可重试；若下方已有导出内容，也可全选后手动复制。内容过大时请分批导出。", "Export or copy failed. Retry, or select and copy the prepared text below. Use smaller batches for large exports.")
        : tr("导入失败，请检查数据后重试。", "Import failed. Check the data and try again."));
    } finally {
      locked.current = false;
      setPending(false);
      if (done) close();
    }
  };
  const retryCopy = async () => {
    try {
      await copyText(copyFallback);
      toast.show(tr("已复制到剪贴板。", "Copied to clipboard."), { variant: "success" });
      close();
    } catch {
      setError(tr("剪贴板不可用，请全选下方文本并复制。", "Clipboard unavailable. Select all the text below and copy it."));
    }
  };

  return (
    <>
      <Btn label={tr("批量导出", "Export providers")} icon="Copy" size={compact ? "sm" : "md"}
        onPress={openExport} disabled={!manager.snapshot || Boolean(manager.busy)} testID="ppm-export-providers" />
      <Btn label={tr("批量导入", "Import providers")} icon="ClipboardPaste" size={compact ? "sm" : "md"}
        onPress={openImport} disabled={!manager.snapshot || Boolean(manager.busy)} testID="ppm-import-providers" />
      {mode ? (
        <Sheet open title={mode === "export" ? tr("批量导出 Provider", "Export providers") : tr("批量导入 Provider", "Import providers")}
          onOpenChange={(open) => { if (!open) close(); }} testID="ppm-provider-transfer"
          footer={
            <>
              <Btn label={tr("取消", "Cancel")} onPress={close} disabled={pending} />
              <Btn label={mode === "export" ? tr(`复制所选（${selected.size}）`, `Copy selected (${selected.size})`) : tr(`导入所选（${selected.size}）`, `Import selected (${selected.size})`)}
                variant="primary" onPress={() => void submit()} pending={pending}
                disabled={!selected.size || Boolean(manager.busy)} testID="ppm-transfer-submit" />
            </>
          }>
          <Text style={t.small}>{mode === "export"
            ? tr("选择要复制的 Provider。包含连接、API Key、模型设置及各 Agent 的模型选择。", "Choose providers to copy, including connections, API keys, model settings and each agent's model selections.")
            : tr("选择要导入的 Provider。按连接名生成的 ID 匹配：相同则覆盖连接、API Key、模型设置和各 Agent 的模型选择，不存在则新增。", "Choose providers to import. Matching name-derived IDs overwrite the connection, API key, model settings and each agent's model selections; new IDs are added.")}</Text>
          {mode === "export" ? <Notice tone="warning" title={tr("导出内容含明文 API Key", "Export includes API keys in plain text")} /> : null}
          {error ? <Notice tone="danger" title={error} /> : null}
          {mode === "import" ? (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Btn label={tr("从剪贴板粘贴", "Paste from clipboard")} icon="ClipboardPaste"
                  onPress={() => void paste()} disabled={pending} testID="ppm-transfer-paste" />
                {providers.length ? <Btn label={tr("重新输入", "Enter another bundle")} onPress={reset} disabled={pending} /> : null}
              </View>
              {pasteHint ? <Notice tone="accent" title={tr("请在下方输入框粘贴", "Paste into the field below")}>
                {tr("当前设备未开放直接读取剪贴板。点击输入框后使用粘贴，或按 Ctrl+V / ⌘V。", "Direct clipboard reading is unavailable. Use Paste in the field, or press Ctrl+V / ⌘V.")}
              </Notice> : null}
              {!providers.length ? <>
                <TextField label={tr("Provider 导出内容", "Exported provider data")} value={text}
                  onChangeText={(value) => { session.current++; setText(value); setError(null); }}
                  multiline monospace editable={!pending} placeholder={tr("在此粘贴 JSON…", "Paste JSON here…")} testID="ppm-transfer-input" />
                <Btn label={tr("读取列表", "Read provider list")} onPress={() => parse(text)} disabled={pending || !text.trim()} testID="ppm-transfer-parse" />
              </> : null}
            </>
          ) : null}
          {rows.length ? <>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <Text style={t.small}>{tr(`已选 ${selected.size} / ${rows.length}`, `Selected ${selected.size} / ${rows.length}`)}</Text>
              <Btn label={tr("全选", "Select all")} size="sm" onPress={() => { setSelected(all(rows.length)); setCopyFallback(""); }} disabled={pending} testID="ppm-transfer-all" />
              <Btn label={tr("取消全选", "Deselect all")} size="sm" onPress={() => { setSelected(new Set()); setCopyFallback(""); }} disabled={pending} testID="ppm-transfer-none" />
            </View>
            {rows.map((row, index) => {
              const checked = selected.has(index);
              const bindings = mode === "export"
                ? manager.snapshot?.bindings.filter((binding) => binding.connection === connections[index].id) ?? []
                : providers[index].bindings;
              return <Pressable key={index} accessibilityRole="checkbox" accessibilityLabel={row.name}
                aria-checked={checked} aria-disabled={pending}
                accessibilityState={{ checked, disabled: pending }} disabled={pending} testID={`ppm-transfer-row-${index}`}
                onPress={() => { setSelected((current) => { const next = new Set(current); if (next.has(index)) next.delete(index); else next.add(index); return next; }); setCopyFallback(""); }}
                style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 10,
                  borderWidth: 1, borderColor: checked ? theme.colors.accent : theme.colors.border, backgroundColor: theme.colors.surface1 }}>
                <Icon name={checked ? "SquareCheck" : "Square"} size={20} color={checked ? theme.colors.accent : theme.colors.foregroundMuted} />
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <Text style={[t.bodyStrong, { flexShrink: 1 }]}>{row.name}</Text>
                    <Badge label={protocolLabel(row.protocol)} />
                  </View>
                  <Text style={t.tiny} numberOfLines={2}>{row.url}</Text>
                  <Text style={t.tiny}>{tr(`${row.models.length} 个模型`, `${row.models.length} models`)}
                    {bindings.length ? ` · ${bindings.map((binding) => binding.agent).join(", ")}` : ""}</Text>
                </View>
              </Pressable>;
            })}
          </> : mode === "export" ? <EmptyState icon="Server" title={tr("没有可导出的 Provider", "No providers to export")} description={tr("先在连接库添加连接。", "Add a connection to the library first.")} /> : null}
          {copyFallback ? <>
            <TextField label={tr("待复制内容（含 API Key）", "Prepared export (includes API keys)")} value={copyFallback} onChangeText={() => {}} multiline monospace />
            <Btn label={tr("再次复制", "Retry copy")} onPress={() => void retryCopy()} disabled={pending} />
          </> : null}
        </Sheet>
      ) : null}
    </>
  );
}
