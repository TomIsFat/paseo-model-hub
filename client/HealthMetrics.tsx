import { Text, View } from "react-native";
import type { ComparedMetric, HealthComparison, RelativeGrade } from "../shared/health-comparison";
import { toneColor, useLayout, useTokens, useTr, withAlpha, type BadgeTone } from "./ui";

const tones: Record<RelativeGrade, BadgeTone> = {
  better: "success", middle: "warning", worse: "danger", equal: "neutral", alone: "neutral", missing: "neutral",
};

export function HealthMetrics({ comparison }: { comparison?: HealthComparison }) {
  const { tr } = useTr();
  const streaming = comparison?.streamCharsPerSecond.value !== undefined;
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
    <MetricTile name="success" label={tr("成功率", "Success rate")} metric={comparison?.successRate}
      format={(value) => `${(value * 100).toFixed(0)}%`} speed={false} />
    <MetricTile name="latency" label={tr("首次响应", "First response")} metric={comparison?.firstResponseMs}
      format={(value) => `${(value / 1000).toFixed(2)} s`} speed />
    <MetricTile name="speed" label={streaming ? tr("流式速度", "Text flow") : tr("回复效率", "Reply efficiency")}
      metric={streaming ? comparison?.streamCharsPerSecond : comparison?.charsPerSecond}
      note={streaming ? tr("正文流出时", "During body delivery") : tr("含思考与等待", "Includes thinking/wait")}
      format={(value) => `${value.toFixed(1)}`} unit={tr("字/秒", "chars/s")} speed />
  </View>;
}

function MetricTile({ name, label, metric, format, unit, speed, note }: {
  name: string; label: string; metric?: ComparedMetric; format: (value: number) => string; unit?: string; speed: boolean; note?: string;
}) {
  const { theme, compact } = useLayout();
  const { tr } = useTr();
  const t = useTokens(theme, compact);
  const grade = metric?.grade ?? "missing";
  const color = toneColor(theme, tones[grade]);
  const value = metric?.value === undefined ? "—" : `${metric.approximate ? "≈ " : ""}${format(metric.value)}`;
  const judgment = {
    better: speed ? tr("较快", "Faster") : tr("较高", "Higher"),
    middle: tr("中等", "Middle"),
    worse: speed ? tr("较慢", "Slower") : tr("较低", "Lower"),
    equal: tr("相同", "Equal"),
    alone: tr("待比较", "No peers yet"),
    missing: name === "speed" ? tr("未测得", "Unmeasured") : tr("暂无数据", "No data"),
  }[grade];
  const sampleLabel = metric?.observations ? tr(`${metric.observations} 次`, `${metric.observations} samples`) : "";
  return <View testID={`ppm-metric-${name}`} accessible accessibilityLabel={`${label} ${value}${unit ? ` ${unit}` : ""} · ${judgment} ${sampleLabel}${note ? ` · ${note}` : ""}`}
    style={{ flexGrow: 1, flexBasis: 95, minWidth: 90, padding: 8, gap: 3, borderRadius: 7,
      borderWidth: 1, borderColor: withAlpha(color, 0.22), backgroundColor: withAlpha(color, 0.07) }}>
    <Text style={t.tiny}>{label}</Text>
    <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: 3 }}>
      <Text style={{ color, fontSize: 17, fontWeight: "700" }}>{value}</Text>
      {unit ? <Text style={[t.tiny, { color }]}>{unit}</Text> : null}
    </View>
    <Text style={[t.tiny, { color }]}>{judgment}{sampleLabel ? ` · ${sampleLabel}` : ""}</Text>
    {note ? <Text style={t.tiny}>{note}</Text> : null}
  </View>;
}
