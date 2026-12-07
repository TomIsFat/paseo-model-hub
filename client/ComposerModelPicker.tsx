import { useComposer, useRpc, useSubscription, type PluginComposer, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Action, Loading } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { healthWatch } from "../shared/contracts";
import { healthKey, summarizeHealth, type HealthSnapshot } from "../shared/health";
import { compareObservedModels } from "../shared/health-comparison";
import { pick, type Lang } from "../shared/i18n";
import { modelPickerRpc, pickerOutcome, rankedChoices, selectPickerChoice, type PickerChoice } from "../shared/model-picker";
import { errorMessage } from "./format";
import { useLanguage } from "./i18n";
import { HealthMetrics } from "./HealthMetrics";
import { Badge, Btn, Notice, SearchField, Sheet, UiProvider, useLayout, useTokens, useTr } from "./ui";

/** Host-owned composer entry; nothing is fetched until the user opens the picker. */
export function ComposerModelPicker(props: PluginComposerItemProps) {
  const composer = useComposer();
  const { lang } = useLanguage();
  const [open, setOpen] = useState(false);
  return <>
    <Action title={pick(lang, "可用模型", "Available models")} icon="Activity" onPress={() => setOpen(true)} />
    {open ? <UiProvider theme={props.theme} compact={props.layout.compact} lang={lang}>
      <Picker composer={composer} hostId={props.host.id} lang={lang} onClose={() => setOpen(false)} />
    </UiProvider> : null}
  </>;
}

function Picker({ composer, hostId, lang, onClose }: { composer: PluginComposer; hostId: string; lang: Lang; onClose: () => void }) {
  const { theme, compact } = useLayout();
  const { tr } = useTr();
  const t = useTokens(theme, compact);
  const rpc = useRpc(modelPickerRpc);
  const catalog = useQuery({ queryKey: ["ppm-model-picker", hostId], queryFn: () => rpc({}), staleTime: 0, gcTime: 0, retry: false });
  const [liveHealth, setLiveHealth] = useState<HealthSnapshot>();
  const subscription = useSubscription(healthWatch, {}, setLiveHealth);
  const health = liveHealth ?? catalog.data?.health;
  const comparisons = useMemo(() => compareObservedModels(health), [health]);
  const [showColorHelp, setShowColorHelp] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const provider = composer.context === "agent" ? composer.agent.provider : null;
  const ranked = useMemo(() => rankedChoices(catalog.data?.choices ?? [], health, provider, query), [catalog.data?.choices, health, provider, query]);
  const active = new Map((health?.active ?? []).map((row) => [healthKey(row.provider, row.model), row.count]));
  const selection = useMutation({
    mutationFn: async (choice: PickerChoice) => {
      // Revalidate local configuration on click; an open list can outlive a manager edit.
      const current = await rpc({});
      const stillPresent = current.choices.find((candidate) => candidate.provider === choice.provider && candidate.model === choice.model);
      if (!stillPresent) throw new Error(tr("此模型配置已改变，请关闭后重新打开列表。", "This model's configuration changed. Reopen the list."));
      await selectPickerChoice(composer, stillPresent);
    },
    onSuccess: () => {
      onClose();
      // Also dismiss the host's outer controls sheet on a phone and resume typing.
      void composer.focus().catch(() => {});
    },
  });
  const outcomeLabel = { success: tr("最近成功", "Last turn succeeded"), failed: tr("最近失败", "Last turn failed"), stale: tr("记录已过期", "Older observations"), unknown: tr("尚无结果", "No observed result") };
  return <Sheet open title={tr("按可用性选模型", "Choose by recent reliability")} onOpenChange={(open) => { if (!open) onClose(); }} testID="ppm-composer-picker"
    footer={<Btn label={tr("关闭", "Close")} onPress={onClose} />}>
    <SearchField value={query} onChangeText={(text) => { setQuery(text); setLimit(40); }}
      placeholder={tr("搜索模型、中转站或 Agent", "Search model, gateway or agent")} testID="ppm-picker-search" />
    <Text style={t.muted}>{composer.context === "agent"
      ? tr("当前会话的模型 · 按近期成功率、响应和速度排序", "This conversation's models · ranked by reliability, response and speed")
      : tr("全部已启用模型 · 跨中转站按近期表现排序", "All enabled models · ranked across gateways")}</Text>
    <Text style={t.small}>{tr("每个模型最近 10 次；历史表现不保证下一次成功。点击直接选用，失败模型仍可选择。", "Last 10 turns per model; history does not guarantee the next result. Tap to select, including models with failures.")}</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      <Badge label={tr("绿：较好", "Green: better")} tone="success" />
      <Badge label={tr("黄：中等", "Amber: middle")} tone="warning" />
      <Badge label={tr("红：较差", "Red: worse")} tone="danger" />
      <Btn label={tr("全局比较说明", "Global comparison")} size="sm" variant="ghost" onPress={() => setShowColorHelp((value) => !value)} />
    </View>
    {showColorHelp ? <Text style={t.small}>{tr(
      "所有中转站一起比较，同值同色，搜索不改变颜色基准。成功率为成功÷(成功+失败)，取消/中断不计。首次响应是从回合开始到首次正文、思考内容或工具开始。流式速度只测正文连续流出时的新增字数÷对应时间，首次等待、思考段、工具段、收尾等待不混入。只有整块或过短输出时显示回复效率：正文总字数÷扣除已观测工具和授权等待后的回合秒数，包含思考与等待。两项各自比较颜色，不能直接互比；≈ 表示部分工具耗时未能分离。显示成功回合中位数。排序先看近 7 天成功率，再看首次响应、流式速度、回复效率；各项满 3 次才参与，同分优先有有效测量的模型。旧文字速度保留为回复效率。",
      "All gateways share the same baseline, unaffected by search. Success rate excludes cancellations and interruptions. First response ends at the first body text, reasoning or tool start. Text flow measures subsequent body characters over their delivery windows, excluding initial waits, reasoning/tool boundaries and trailing waits. Whole or very short deliveries show reply efficiency: all body characters divided by turn time minus observed tool and permission waits, including thinking and waiting. These two metrics have separate color comparisons; do not compare their numbers directly. ≈ means some tool time could not be separated. Values are successful-turn medians. Ranking uses recent reliability, first response, text flow, then reply efficiency; each timing needs 3 samples, with measured values winning otherwise equal ties. Previous text speeds remain as reply efficiency.")}</Text> : null}
    {subscription.status !== "live" && subscription.status !== "connecting" ? <Notice tone="warning">{tr("实时更新已断开；重新打开可读取最新记录。", "Live updates disconnected. Reopen for the latest records.")}</Notice> : null}
    {health?.available === false ? <Notice tone="warning">{tr("历史暂不可用，暂按原顺序显示。", "History unavailable; showing original order.")}</Notice> : null}
    {catalog.isPending ? <Loading /> : catalog.isError ? <Notice tone="warning"
      action={<Btn label={tr("重试", "Retry")} onPress={() => { void catalog.refetch(); }} />}>
      {tr("读取模型失败：", "Could not read models: ") + errorMessage(catalog.error, lang)}
    </Notice> : null}
    {selection.isError ? <Notice tone="warning">{tr("选择失败：", "Selection failed: ") + errorMessage(selection.error, lang)}</Notice> : null}
    {ranked.slice(0, limit).map(({ choice, health: row }) => {
      const stats = summarizeHealth(row);
      const outcome = pickerOutcome(row);
      const lastResult = row?.samples.findLast((s) => s.outcome === "completed" || s.outcome === "failed");
      const selected = choice.provider === composer.agent.provider && choice.model === composer.agent.model;
      const running = active.get(healthKey(choice.provider, choice.historyModel)) ?? 0;
      return <Pressable key={healthKey(choice.provider, choice.model)} accessibilityRole="button"
        accessibilityLabel={tr(`选用 ${choice.connection} 的 ${choice.label}`, `Select ${choice.label} at ${choice.connection}`)}
        accessibilityState={{ selected, disabled: selection.isPending }} disabled={selection.isPending}
        onPress={() => selection.mutate(choice)} testID={`ppm-pick-${choice.provider}-${choice.model}`}
        style={{ borderWidth: 1, borderColor: selected ? theme.colors.accent : theme.colors.border, borderRadius: 9, padding: 11, gap: 5, backgroundColor: theme.colors.surface1 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text style={[t.bodyStrong, { flexShrink: 1 }]}>{choice.label}</Text>
          {selected ? <Badge label={tr("当前", "Current")} tone="accent" /> : null}
          <Badge label={outcomeLabel[outcome]} tone={outcome === "success" ? "success" : outcome === "failed" ? "warning" : "neutral"} />
        </View>
        <Text style={t.small}>{choice.connection} · {choice.agent}{choice.label !== choice.historyModel ? ` · ${choice.historyModel}` : ""}</Text>
        <HealthMetrics comparison={comparisons.get(healthKey(choice.provider, choice.historyModel))} />
        <Text style={t.small}>{stats.total
          ? tr(`近 ${stats.total}/10 次：成功 ${stats.success} · 失败 ${stats.failed}`, `Last ${stats.total}/10: ${stats.success} succeeded · ${stats.failed} failed`)
          : tr("暂无实际对话记录", "No actual conversation history")}
          {stats.canceled + stats.interrupted > 0 ? tr(` · 取消/中断 ${stats.canceled + stats.interrupted}`, ` · ${stats.canceled + stats.interrupted} canceled/interrupted`) : ""}
        </Text>
        {lastResult?.failureSource === "response_error" ? <Text style={t.small}>{tr("上次执行器错误被作为正文返回", "Last executor error was returned as text")}</Text> : null}
        {stats.legacyTimingCount && !stats.responseCount ? <Text style={t.tiny}>{tr("旧记录保留成功率；响应与速度等待新观测。", "Older outcomes retained; waiting for new timing observations.")}</Text> : null}
        {running ? <Text style={t.small}>{tr(`观测中 ${running}`, `${running} being observed`)}</Text> : null}
      </Pressable>;
    })}
    {!catalog.isPending && !catalog.isError && !ranked.length ? <Text style={t.muted}>{query
      ? tr("没有匹配的模型。", "No matching models.")
      : composer.context === "agent"
        ? tr("当前会话的 provider 没有由管理器维护的模型。已有会话不能更换 provider；新建会话可跨中转站选择。", "No managed models for this conversation's provider. Existing conversations keep their provider; new conversations can choose across gateways.")
        : tr("尚无已启用模型。", "No enabled models.")}</Text> : null}
    {ranked.length > limit ? <Btn label={tr(`再显示 40 个（共 ${ranked.length} 个）`, `Show 40 more (${ranked.length} total)`)} onPress={() => setLimit((value) => value + 40)} /> : null}
  </Sheet>;
}
