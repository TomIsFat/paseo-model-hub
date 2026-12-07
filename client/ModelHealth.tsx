import { Text, View } from "react-native";
import { summarizeHealth, type ModelHealth } from "../shared/health";
import { Badge, useLayout, useTokens, useTr } from "./ui";

export function ModelHealthInfo({ row, expanded, active = 0 }: { row?: ModelHealth; expanded: boolean; active?: number }) {
  const { theme, compact } = useLayout();
  const { tr } = useTr();
  const t = useTokens(theme, compact);
  const stats = summarizeHealth(row);
  const outcome = { completed: tr("成功", "Success"), failed: tr("失败", "Failed"), canceled: tr("取消", "Canceled"), interrupted: tr("观测中断", "Observation interrupted") };
  const failure = { auth: tr("认证", "Authentication"), rate_limit: tr("限流/额度", "Rate limit/quota"), network: tr("网络", "Network"), other: tr("其他运行错误", "Other runtime error") };
  return (
    <View style={{ gap: 5 }}>
      {active ? <Badge tone="accent" label={tr(`正在观测 ${active} 个回合 · 结束后更新`, `Observing ${active} active turns · updates when finished`)} /> : null}
      {!stats.total ? <Text style={t.muted}>{tr("实际对话：暂无已结束记录", "Actual conversations: no finished observations")}</Text> : <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
        <Badge label={tr(`近 ${stats.total}/10 次 · 成功 ${stats.success} · 失败 ${stats.failed}`, `Last ${stats.total}/10 · ${stats.success} succeeded · ${stats.failed} failed`)}
          tone={stats.failed ? "warning" : stats.success ? "success" : "neutral"} />
        {stats.canceled ? <Badge label={tr(`取消 ${stats.canceled}`, `${stats.canceled} canceled`)} /> : null}
        {stats.interrupted ? <Badge label={tr(`中断 ${stats.interrupted}`, `${stats.interrupted} interrupted`)} /> : null}
        {stats.stale ? <Badge label={tr("数据超过 7 天", "Observations over 7 days old")} /> : null}
      </View>
      <Text style={t.muted}>
        {tr("首次响应", "First response")} {stats.firstResponseMs === undefined ? "—" : `${(stats.firstResponseMs / 1000).toFixed(2)} s (${stats.responseCount})`}
        {" · "}{tr("流式速度", "Text flow")} {stats.streamCharsPerSecond === undefined ? "—" : `${stats.streamCharsPerSecond.toFixed(1)} ${tr("字/秒", "chars/s")} (${stats.streamSpeedCount})`}
        {" · "}{tr("回复效率（含等待）", "Reply efficiency (includes wait)")} {stats.charsPerSecond === undefined ? tr("未测得", "Unmeasured") : `${stats.approximateSpeedCount ? "≈ " : ""}${stats.charsPerSecond.toFixed(1)} ${tr("字/秒", "chars/s")} (${stats.speedCount})`}
        {" · "}{tr("成功回合中位数", "successful-turn medians")}
      </Text>
      {stats.legacyTimingCount ? <Text style={t.tiny}>{tr("旧记录的成功/失败仍计入；旧计时不参与快慢比较。", "Older outcomes still count; older timings are excluded from performance comparisons.")}</Text> : null}
      {stats.lastAt ? <Text style={t.muted}>{tr("最近记录", "Last observed")}: {new Date(stats.lastAt).toLocaleString()}</Text> : null}
      </>}
      {expanded && row ? (
        <View style={{ gap: 3 }}>
          {[...row.samples].reverse().map((sample) => (
            <Text key={sample.id} style={t.muted}>
              {new Date(sample.at).toLocaleString()} · {outcome[sample.outcome]}
              {sample.failure ? ` · ${failure[sample.failure]}` : ""}
              {sample.failureSource === "response_error" ? ` · ${tr("错误作为正文返回", "Executor error returned as text")}` : ""}
              {sample.timingVersion !== undefined && sample.firstResponseMs !== undefined ? ` · ${tr("首次响应", "First response")} ${(sample.firstResponseMs / 1000).toFixed(2)} s` : ""}
              {sample.firstTextMs === undefined ? "" : ` · ${tr("正文等待", "Wait for body")} ${(sample.firstTextMs / 1000).toFixed(2)} s${sample.timingVersion !== undefined ? "" : tr("（旧计时）", " (old timing)")}`}
              {sample.timingVersion === 4 && sample.streamCharsPerSecond !== undefined ? ` · ${tr("流式速度", "Text flow")} ${sample.streamCharsPerSecond.toFixed(1)} ${tr("字/秒", "chars/s")}` : ""}
              {sample.timingVersion !== undefined && sample.charsPerSecond !== undefined ? ` · ${sample.timingVersion >= 3 ? tr("回复效率（含等待）", "Reply efficiency (includes wait)") : tr("旧输出速度", "Old streaming speed")} ${sample.speedApproximate ? "≈ " : ""}${sample.charsPerSecond.toFixed(1)} ${tr("字/秒", "chars/s")}` : ""}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}
