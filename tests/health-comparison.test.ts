import test from "node:test";
import assert from "node:assert/strict";
import { compareObservedModels } from "../shared/health-comparison";
import { compareHealth, healthKey, type HealthSample, type HealthSnapshot, type ModelHealth } from "../shared/health";
import { rankedChoices, type PickerChoice } from "../shared/model-picker";

const sample = (values: Partial<HealthSample> = {}): HealthSample => ({
  id: "a".repeat(64), at: Date.now(), outcome: "completed", timingVersion: 3, ...values,
});
const row = (provider: string, firstResponseMs: number, charsPerSecond: number, successes = 1, failures = 0): ModelHealth => ({
  provider, model: "same-model", samples: [
    ...Array.from({ length: successes }, () => sample({ firstResponseMs, charsPerSecond })),
    ...Array.from({ length: failures }, () => sample({ outcome: "failed" })),
  ],
});
const snapshot = (...rows: ModelHealth[]): HealthSnapshot => ({ available: true, rows });

test("global comparison favors lower latency, higher speed and higher success independently", () => {
  const health = snapshot(row("fast", 100, 90, 9, 1), row("middle", 500, 50, 5, 5), row("slow", 900, 10, 1, 9));
  const before = JSON.stringify(health);
  const result = compareObservedModels(health);
  for (const [provider, grade] of [["fast", "better"], ["middle", "middle"], ["slow", "worse"]]) {
    const metrics = result.get(healthKey(provider, "same-model"))!;
    assert.deepEqual(Object.values(metrics).map((m) => m.grade), [grade, grade, grade, "missing"]);
    assert.deepEqual(Object.values(metrics).map((m) => m.peers), [3, 3, 3, 0]);
  }
  assert.equal(JSON.stringify(health), before);
});

test("exact third boundaries are symmetric when latency reverses ranks", () => {
  const result = compareObservedModels(snapshot(...[1, 2, 3, 4].map((n) => row(String(n), n * 100, n * 10))));
  assert.deepEqual([...result.values()].map((m) => m.firstResponseMs.grade), ["better", "better", "worse", "worse"]);
  assert.deepEqual([...result.values()].map((m) => m.charsPerSecond.grade), ["worse", "worse", "better", "better"]);
});

test("ties share a midrank; identical observations and a lone measured model stay neutral", () => {
  const rows = [row("a", 100, 10), row("b", 500, 50), row("c", 500, 50), row("d", 900, 90)];
  const result = compareObservedModels(snapshot(...rows));
  assert.deepEqual([...result.values()].map((m) => m.firstResponseMs.grade), ["better", "middle", "middle", "worse"]);
  assert.deepEqual([...result.values()].map((m) => m.successRate.grade), ["equal", "equal", "equal", "equal"]);
  assert.deepEqual([...compareObservedModels(snapshot(rows[0])).values()].map((m) => m.firstResponseMs.grade), ["alone"]);
  const reversed = compareObservedModels(snapshot(...rows.toReversed()));
  for (const [key, metrics] of result) assert.deepEqual(reversed.get(key), metrics);
});

test("cancellations do not lower success rate and failed timings do not pollute successful medians", () => {
  const health = snapshot({ provider: "a", model: "m", samples: [
    sample({ firstResponseMs: 100, charsPerSecond: 10, at: 0 }),
    sample({ firstResponseMs: 300, charsPerSecond: 30 }),
    sample({ firstResponseMs: 900, charsPerSecond: 90 }),
    sample({ outcome: "failed", firstResponseMs: 10000, charsPerSecond: 10000 }),
    sample({ outcome: "canceled" }), sample({ outcome: "interrupted" }),
  ] });
  const metrics = compareObservedModels(health).get(healthKey("a", "m"))!;
  assert.equal(metrics.successRate.value, 0.75);
  assert.equal(metrics.firstResponseMs.value, 300);
  assert.equal(metrics.charsPerSecond.value, 30);
});

test("missing metrics remain unknown, genuine zeroes are measured, and missing health is safe", () => {
  const health = snapshot(row("zero", 0, 0), { provider: "unknown", model: "same-model", samples: [sample({ outcome: "canceled" })] },
    { provider: "failed", model: "same-model", samples: [sample({ outcome: "failed" })] });
  const result = compareObservedModels(health);
  const unknown = result.get(healthKey("unknown", "same-model"))!;
  assert.equal(unknown.successRate.value, undefined);
  assert.equal(unknown.successRate.grade, "missing");
  assert.equal(unknown.firstResponseMs.grade, "missing");
  assert.equal(unknown.firstResponseMs.peers, 1);
  assert.equal(result.get(healthKey("zero", "same-model"))!.firstResponseMs.grade, "alone");
  assert.equal(result.get(healthKey("failed", "same-model"))!.successRate.value, 0);
  assert.equal(result.get(healthKey("failed", "same-model"))!.firstResponseMs.value, undefined);
  assert.equal(compareObservedModels().size, 0);
  assert.equal(compareObservedModels({ ...health, available: false }).size, 0);
});

test("each provider/model has equal weight regardless of call volume and picker filtering", () => {
  const health = snapshot(row("fast", 100, 90, 1), row("middle", 500, 50, 10), row("slow", 900, 10, 9));
  const choices: PickerChoice[] = health.rows.map((r) => ({ ...r, historyModel: r.model, label: r.model, connection: r.provider, agent: "Codex" }));
  const comparisons = compareObservedModels(health);
  for (const [provider, query] of [[null, ""], ["middle", ""], [null, "middle"]] as const) {
    const visible = rankedChoices(choices, health, provider, query);
    const middle = visible.find((r) => r.choice.provider === "middle")!.choice;
    const metrics = comparisons.get(healthKey(middle.provider, middle.historyModel))!;
    assert.equal(metrics.firstResponseMs.grade, "middle");
    assert.equal(metrics.charsPerSecond.peers, 3);
  }
});

test("old body waits never acquire response colors and each metric reports its own usable count", () => {
  const health = snapshot({ provider: "old", model: "m", samples: [sample({ timingVersion: undefined, firstTextMs: 250000, charsPerSecond: 9000 })] },
    { provider: "mixed", model: "m", samples: [
      sample({ timingVersion: undefined, firstTextMs: 250000, charsPerSecond: 9000 }),
      sample({ timingVersion: 2, firstResponseMs: 44000, charsPerSecond: 9000 }),
      sample({ firstResponseMs: 42000, charsPerSecond: 20 }),
    ] });
  const comparison = compareObservedModels(health);
  const old = comparison.get(healthKey("old", "m"))!;
  assert.equal(old.successRate.value, 1);
  assert.equal(old.firstResponseMs.grade, "missing");
  assert.equal(old.charsPerSecond.grade, "missing");
  const mixed = comparison.get(healthKey("mixed", "m"))!;
  assert.equal(mixed.firstResponseMs.value, 43000);
  assert.equal(mixed.firstResponseMs.observations, 2);
  assert.equal(mixed.charsPerSecond.value, 20);
  assert.equal(mixed.charsPerSecond.observations, 1);
  assert.equal(mixed.successRate.observations, 3);
});

test("text speed ranks after reliability and response; old streaming speeds never break the tie", () => {
  const slow = row("slow", 100, 10, 3), fast = row("fast", 100, 20, 3);
  assert.ok(compareHealth(fast, slow) < 0);
  const old = row("old", 100, 9999, 3);
  old.samples.forEach((s) => { s.timingVersion = 2; });
  assert.ok(compareHealth(slow, old) < 0);
  fast.samples[0].timingVersion = 2;
  assert.ok(compareHealth(slow, fast) < 0); // Only two usable speed samples remain.
  const oldMetric = compareObservedModels(snapshot(old, slow)).get(healthKey("old", "same-model"))!;
  assert.equal(oldMetric.firstResponseMs.value, 100);
  assert.equal(oldMetric.charsPerSecond.grade, "missing");
});

test("approximate text speed is labeled and participates in comparison without affecting response", () => {
  const fast = row("fast", 100, 20, 3), slow = row("slow", 100, 10, 3);
  fast.samples[0].speedApproximate = true;
  const metrics = compareObservedModels(snapshot(fast, slow)).get(healthKey("fast", "same-model"))!;
  assert.equal(metrics.charsPerSecond.value, 20);
  assert.equal(metrics.charsPerSecond.approximate, true);
  assert.equal(metrics.charsPerSecond.grade, "better");
  assert.equal(metrics.firstResponseMs.approximate, undefined);
  assert.ok(compareHealth(fast, slow) < 0);
});
