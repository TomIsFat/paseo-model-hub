import { healthKey, summarizeHealth, type HealthSnapshot } from "./health";

export type RelativeGrade = "better" | "middle" | "worse" | "equal" | "alone" | "missing";
export interface ComparedMetric {
  value?: number;
  grade: RelativeGrade;
  /** Number of provider/model pairs with a value for this metric. */
  peers: number;
  /** Usable observations in this provider/model's retained window. */
  observations: number;
  approximate?: boolean;
}
export interface HealthComparison {
  successRate: ComparedMetric;
  firstResponseMs: ComparedMetric;
  charsPerSecond: ComparedMetric;
  streamCharsPerSecond: ComparedMetric;
}
type Metric = keyof HealthComparison;
const metrics: Metric[] = ["successRate", "firstResponseMs", "charsPerSecond", "streamCharsPerSecond"];

/** Equal weight per provider/model. Compare the displayed window summaries globally,
 * before search or provider filtering. No fixed latency/throughput thresholds. */
export function compareObservedModels(health?: HealthSnapshot): Map<string, HealthComparison> {
  const result = new Map<string, HealthComparison>();
  if (!health?.available) return result;
  for (const row of health.rows) {
    const stats = summarizeHealth(row);
    const decided = stats.success + stats.failed;
    const metric = (observations: number, value?: number): ComparedMetric => ({ value, grade: "missing", peers: 0, observations });
    result.set(healthKey(row.provider, row.model), {
      successRate: metric(decided, decided ? stats.success / decided : undefined),
      firstResponseMs: metric(stats.responseCount, stats.firstResponseMs),
      charsPerSecond: { ...metric(stats.speedCount, stats.charsPerSecond), ...(stats.approximateSpeedCount ? { approximate: true } : {}) },
      streamCharsPerSecond: metric(stats.streamSpeedCount, stats.streamCharsPerSecond),
    });
  }
  for (const name of metrics) {
    const measured = [...result.values()].map((row) => row[name])
      .filter((metric) => metric.value !== undefined && Number.isFinite(metric.value))
      .sort((a, b) => a.value! - b.value!);
    const count = measured.length;
    for (const row of result.values()) row[name].peers = count;
    for (let start = 0; start < count;) {
      let end = start + 1;
      while (end < count && measured[end].value === measured[start].value) end++;
      // Average ranks for ties, with 0 = worst and 1 = best. A lone value or
      // identical values are never painted as a measured advantage/disadvantage.
      let grade: RelativeGrade;
      if (count === 1) grade = "alone";
      else if (end - start === count) grade = "equal";
      else {
        // Compare doubled ranks with integer cutoffs so the exact thirds remain
        // symmetric when latency reverses the direction (no float rounding).
        const rank = start + end - 1;
        const performance = name === "firstResponseMs" ? 2 * (count - 1) - rank : rank;
        grade = 3 * performance >= 4 * (count - 1) ? "better"
          : 3 * performance <= 2 * (count - 1) ? "worse" : "middle";
      }
      for (let i = start; i < end; i++) measured[i].grade = grade;
      start = end;
    }
  }
  return result;
}
