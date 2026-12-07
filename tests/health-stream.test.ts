import test from "node:test";
import assert from "node:assert/strict";
import { HealthMeter } from "../server/health-meter";
import { compareHealth, healthKey, summarizeHealth, type ModelHealth } from "../shared/health";
import { compareObservedModels } from "../shared/health-comparison";

test("text flow distinguishes slow delivery without charging startup, thinking, tools or completion waits", () => {
  for (const initial of [100, 100000]) for (const toolMs of [100, 100000]) {
    const measure = (decodeMs: number) => {
      const meter = new HealthMeter(0);
      meter.response("reasoning", 50);
      meter.text("first batch", initial, "a");
      meter.text("中🙂".repeat(50), initial + decodeMs, "a");
      meter.pause("tool", "tool", true, initial + decodeMs + 10);
      meter.pause("tool", "tool", false, initial + decodeMs + 10 + toolMs);
      meter.response("reasoning", initial + decodeMs + toolMs + 100);
      const next = initial + decodeMs + toolMs + 20000;
      meter.text("new first batch", next, "b");
      meter.text("x".repeat(100), next + decodeMs, "b");
      return meter.metrics(next + decodeMs + 20000);
    };
    assert.equal(measure(1000).streamCharsPerSecond, 100);
    assert.equal(measure(10000).streamCharsPerSecond, 10);
  }
});

test("whole replies and same-time batches retain efficiency without inventing a flow rate", () => {
  const whole = new HealthMeter(0), burst = new HealthMeter(0);
  whole.text("x".repeat(1000), 10000, "a");
  for (let n = 0; n < 100; n++) burst.text("x".repeat(10), 10000, "a");
  for (const meter of [whole, burst]) {
    assert.equal(meter.metrics(10000).streamCharsPerSecond, undefined);
    assert.equal(meter.metrics(10000).charsPerSecond, 100);
  }
  const short = new HealthMeter(0);
  short.text("large initial batch".repeat(100), 10000);
  short.text("tail", 10001);
  assert.equal(short.metrics(20000).streamCharsPerSecond, undefined);
});

test("only measured growth is pooled by duration, independent of chunk size and tail delay", () => {
  const meter = new HealthMeter(0);
  meter.text("buffered initial batch".repeat(1000), 1000, "a");
  meter.text("more initial batch", 1000, "a");
  meter.text("x".repeat(100), 1500, "a");
  meter.text("x".repeat(100), 2000, "a");
  meter.text("buffered second message", 50000, "b");
  meter.text("x".repeat(100), 60000, "b");
  assert.equal(meter.metrics(100000).streamCharsPerSecond, 300 / 11);
  assert.deepEqual(meter.metrics(100000), meter.metrics(100000));
});

test("observed reasoning breaks a body window and long unexplained stalls remain slow", () => {
  const meter = new HealthMeter(0);
  meter.text("intro", 1000);
  meter.text("x".repeat(100), 2000);
  meter.response("reasoning", 2100);
  meter.text("new body", 60000);
  meter.text("x".repeat(100), 61000);
  assert.equal(meter.metrics(62000).streamCharsPerSecond, 100);
  // Do not remove gaps with a 2-second heuristic: that would hide slow delivery.
  const stalled = new HealthMeter(0);
  stalled.text("intro", 1000);
  stalled.text("x".repeat(100), 101000);
  assert.equal(stalled.metrics(102000).streamCharsPerSecond, 1);
});

test("completed-only notifications split windows without deleting valid measurements", () => {
  const meter = new HealthMeter(0);
  meter.text("intro", 1000);
  meter.text("x".repeat(100), 2000);
  meter.pause("tool", "notice", false, 3000);
  meter.text("whole reply", 60000);
  assert.equal(meter.metrics(60000).streamCharsPerSecond, 100);
  assert.equal(meter.metrics(60000).speedApproximate, true);
});

test("clock reversal, early completion and stream loss cannot produce a fake fast rate", () => {
  for (const kind of ["reverse", "end", "disconnect"]) {
    const meter = new HealthMeter(0);
    meter.text("first", 1000);
    meter.text("x".repeat(100), 2000);
    if (kind === "reverse") meter.text("late", 1500);
    if (kind === "disconnect") meter.invalidate();
    const sample = meter.metrics(kind === "end" ? 1500 : 3000);
    assert.equal(sample.streamCharsPerSecond, undefined);
    assert.equal(sample.charsPerSecond, undefined);
  }
});

const row = (provider: string, flow?: number, efficiency = 10): ModelHealth => ({
  provider, model: "m", samples: Array.from({length: 3}, (_, i) => ({
    id: String(i).repeat(64), at: Date.now(), outcome: "completed", timingVersion: 4,
    firstResponseMs: 1000, charsPerSecond: efficiency, streamCharsPerSecond: flow,
  })),
});

test("flow and efficiency use separate colors, medians and ranking keys", () => {
  const fast = row("fast", 100, 1), slow = row("slow", 10, 1000), whole = row("whole", undefined, 10000);
  const result = compareObservedModels({available: true, rows: [fast, slow, whole]});
  assert.equal(result.get(healthKey("fast", "m"))!.streamCharsPerSecond.grade, "better");
  assert.equal(result.get(healthKey("fast", "m"))!.charsPerSecond.grade, "worse");
  assert.equal(result.get(healthKey("whole", "m"))!.streamCharsPerSecond.grade, "missing");
  assert.equal(result.get(healthKey("fast", "m"))!.streamCharsPerSecond.peers, 2);
  assert.ok(compareHealth(fast, slow) < 0);
  assert.ok(compareHealth(slow, whole) < 0);
  // Different sample counts cannot substitute for 3 actual flow observations.
  delete fast.samples[0].streamCharsPerSecond;
  assert.ok(compareHealth(slow, fast) < 0);
});

test("v3 efficiency remains usable without being relabeled as v4 flow", () => {
  const mixed = row("mixed", 20);
  mixed.samples[0].timingVersion = 3;
  mixed.samples[0].streamCharsPerSecond = 9000;
  mixed.samples[1].outcome = "failed";
  const stats = summarizeHealth(mixed);
  assert.equal(stats.streamCharsPerSecond, 20);
  assert.equal(stats.streamSpeedCount, 1);
  assert.equal(stats.speedCount, 2);
  assert.equal(stats.charsPerSecond, 10);
});
