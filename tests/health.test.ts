import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareHealth, summarizeHealth, type ModelHealth } from "../shared/health";
import { HealthStore, digest, type HealthTarget } from "../server/health-store";
import { HealthMeter } from "../server/health-meter";
import { HealthObserver, targetsFromCatalog } from "../server/health-observer";
import { HealthFeed } from "../server/health-feed";
import { healthSnapshotSchema, type HealthSnapshot } from "../shared/health";
import { setTimeout as delay } from "node:timers/promises";
import type { PaseoApi } from "../server/types";

const target: HealthTarget = { provider: "pm-codex-a", model: "m", runtimeModel: "m", fingerprint: digest("a") };
const sample = (n: number, outcome: "completed" | "failed" | "canceled" = "completed") => ({ id: digest(n), at: 1000 + n, outcome });
const fixture = () => ({
  version: 3,
  connections: [{ id: "c", name: "A", url: "https://invalid.example", protocol: "responses", key: "fixture-secret", models: [{ id: "m", listed: true }, { id: "gone", listed: false }] }],
  bindings: [{ agent: "codex", connection: "c", selected: ["m", "gone"] }],
});

test("bounded persistent windows, separate providers, deduplication, and removal after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-health-"));
  const other = { ...target, provider: "pm-codex-b" };
  const store = new HealthStore(root);
  try {
    await store.load();
    store.reconcile([target, other]);
    for (let n = 0; n < 1000; n++) store.record(target, sample(n));
    store.record(target, sample(999));
    store.record(other, sample(7, "failed"));
    await store.flush();
    assert.deepEqual(store.snapshot().rows[0].samples.map((s) => s.at), Array.from({ length: 10 }, (_, n) => 1990 + n));
    assert.equal(store.snapshot().rows[1].samples.length, 1);
    assert.equal((await stat(store.path)).mode & 0o777, 0o600);
    assert.equal((await readdir(root)).length, 1);
    assert.ok((await stat(store.path)).size < 2500);
    const restarted = new HealthStore(root);
    await restarted.load();
    restarted.reconcile([other]);
    await restarted.dispose();
    assert.deepEqual(restarted.snapshot().rows.map((r) => r.provider), [other.provider]);
    assert.ok(!(await readFile(store.path, "utf8")).includes(target.provider));
    // An old in-flight request cannot resurrect a removed model.
    restarted.record(target, sample(1001));
    assert.equal(restarted.snapshot().rows.length, 1);
  } finally { await store.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("changed endpoint credentials reset history; disk failure and invalid files are isolated", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-health-"));
  const store = new HealthStore(root);
  try {
    await store.load(); store.reconcile([target]); store.record(target, sample(1));
    store.reconcile([{ ...target, fingerprint: digest("changed") }]);
    assert.equal(store.snapshot().rows.length, 0);
    await store.dispose();
    await writeFile(store.path, "{corrupt");
    const damaged = new HealthStore(root);
    await damaged.load(); damaged.reconcile([target]); damaged.record(target, sample(2));
    await damaged.dispose();
    assert.equal(damaged.snapshot().available, false);
    assert.equal(await readFile(store.path, "utf8"), "{corrupt");
    const blockedPath = join(root, "not-a-directory");
    await writeFile(blockedPath, "x");
    const blocked = new HealthStore(blockedPath);
    blocked.reconcile([target]); blocked.record(target, sample(3));
    await blocked.dispose();
    assert.equal(blocked.snapshot().available, false);
  } finally { await store.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("safe catalog identities include the actual picker mapping and exclude deleted models", () => {
  const raw = fixture();
  const targets = targetsFromCatalog(raw);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].provider, "pm-codex-a");
  assert.ok(!JSON.stringify(targets).includes("fixture-secret"));
  const firstFingerprint = targets[0].fingerprint;
  raw.connections[0].key = "new-secret";
  assert.notEqual(targetsFromCatalog(raw)[0].fingerprint, firstFingerprint);
  raw.bindings[0].agent = "opencode";
  assert.equal(targetsFromCatalog(raw)[0].runtimeModel, "ppm/m");
  raw.bindings[0].selected = [];
  assert.deepEqual(targetsFromCatalog(raw), []);
});

test("text speed counts all Unicode body text and subtracts tool time", () => {
  const meter = new HealthMeter(1000);
  meter.text("中文🙂", 1500);
  meter.text("abcd", 2000);
  meter.pause("tool", "read", true, 2500);
  meter.pause("tool", "read", false, 10000);
  meter.text("xyz", 11000);
  // 10 characters / (10 seconds - 7.5 seconds running a tool).
  assert.deepEqual(meter.metrics(11000), { timingVersion: 4, firstResponseMs: 500, responseKind: "text", firstTextMs: 500, charsPerSecond: 4, streamCharsPerSecond: 8 });
  meter.invalidate();
  assert.deepEqual(meter.metrics(11000), {});
  const buffered = new HealthMeter(0);
  buffered.text("x".repeat(1000), 50000);
  assert.deepEqual(buffered.metrics(50000), { timingVersion: 4, firstResponseMs: 50000, responseKind: "text", firstTextMs: 50000, charsPerSecond: 20 });
});

test("first response stops at reasoning or tool start while body wait remains separate", () => {
  const meter = new HealthMeter(0);
  meter.response("reasoning", 44000);
  meter.response("tool", 45000);
  meter.pause("tool", "read", true, 45000);
  meter.pause("tool", "read", false, 245000);
  meter.text("one final reply", 251000);
  assert.deepEqual(meter.metrics(251000), { timingVersion: 4, firstResponseMs: 44000, responseKind: "reasoning", firstTextMs: 251000, charsPerSecond: 15 / 51 });
  const toolFirst = new HealthMeter(1000);
  toolFirst.response("tool", 2000);
  toolFirst.text("reply", 50000);
  assert.equal(toolFirst.metrics(50000).firstResponseMs, 1000);
  assert.equal(toolFirst.metrics(50000).firstTextMs, 49000);
});

test("streamed, buffered, same-time and unidentified chunks have identical whole-turn efficiency", () => {
  const buffered = new HealthMeter(0);
  buffered.text("中文🙂abcdef", 5000);
  const streamed = new HealthMeter(0);
  streamed.text("中文🙂", 1000);
  streamed.text("abc", 3000);
  streamed.text("def", 5000);
  const burst = new HealthMeter(0);
  for (const text of ["中文🙂", "abc", "def"]) burst.text(text, 5000);
  for (const meter of [buffered, streamed, burst]) assert.equal(meter.metrics(5000).charsPerSecond, 1.8);
});

test("overlapping tools and permission waits subtract their union and duplicate updates are harmless", () => {
  const meter = new HealthMeter(0);
  meter.pause("permission", "allow", true, 1000);
  meter.pause("tool", "a", true, 2000);
  meter.pause("tool", "a", true, 2500);
  meter.pause("permission", "allow", false, 3000);
  meter.pause("tool", "b", true, 4000);
  meter.pause("tool", "a", false, 5000);
  meter.pause("tool", "b", false, 6000);
  meter.pause("tool", "b", false, 6500);
  meter.text("x".repeat(60), 11000);
  assert.equal(meter.metrics(11000).charsPerSecond, 10);
});

test("longer tools do not slow text speed; unfinished tool intervals stop at turn completion", () => {
  for (const toolMs of [1000, 1000000]) {
    const meter = new HealthMeter(0);
    meter.pause("tool", "a", true, 1000);
    meter.pause("tool", "a", false, 1000 + toolMs);
    meter.text("x".repeat(40), 2000 + toolMs);
    assert.equal(meter.metrics(2000 + toolMs).charsPerSecond, 20);
  }
  const pending = new HealthMeter(0);
  pending.text("hi", 1000);
  pending.pause("tool", "background", true, 2000);
  assert.equal(pending.metrics(10000).charsPerSecond, 1);
});

test("unmatched terminal tools retain an approximate speed; invalid clocks and empty output do not", () => {
  const lost = new HealthMeter(0);
  lost.text("hi", 1000);
  lost.pause("tool", "missing-start", false, 2000);
  assert.equal(lost.metrics(3000).charsPerSecond, 2 / 3);
  assert.equal(lost.metrics(3000).speedApproximate, true);
  assert.equal(lost.metrics(3000).firstResponseMs, 1000);
  const backwards = new HealthMeter(0);
  backwards.pause("tool", "a", true, 2000);
  backwards.pause("tool", "a", false, 1000);
  backwards.text("hi", 3000);
  assert.equal(backwards.metrics(3000).charsPerSecond, undefined);
  const empty = new HealthMeter(0);
  assert.equal(empty.metrics(1000).charsPerSecond, undefined);
  empty.text("hi", 0);
  assert.equal(empty.metrics(0).charsPerSecond, undefined);
});

test("pause tracking remains bounded across long turns and fails safely above the concurrent cap", () => {
  const sequential = new HealthMeter(0);
  for (let n = 0; n < 10000; n++) {
    sequential.pause("tool", String(n), true, n * 2);
    sequential.pause("tool", String(n), false, n * 2 + 1);
  }
  sequential.text("x".repeat(100), 20000);
  assert.equal(sequential.metrics(20000).charsPerSecond, 10);
  const concurrent = new HealthMeter(0);
  for (let n = 0; n < 129; n++) concurrent.pause("tool", String(n), true, 1000);
  concurrent.text("hi", 2000);
  assert.equal(concurrent.metrics(2000).charsPerSecond, undefined);
});

test("legacy records round-trip unchanged but cannot contaminate corrected timing summaries", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-health-upgrade-"));
  const store = new HealthStore(root);
  const old = { ...sample(1), firstTextMs: 251690, charsPerSecond: 9999 };
  try {
    await writeFile(store.path, JSON.stringify({ version: 1, rows: [{ ...target, samples: [old] }] }));
    await store.load(); store.reconcile([target]);
    const previous = { ...sample(2), timingVersion: 2 as const, firstResponseMs: 44000, responseKind: "reasoning" as const, firstTextMs: 251000, charsPerSecond: 9999 };
    store.record(target, previous);
    store.record(target, { ...sample(3), timingVersion: 3, firstResponseMs: 42000, charsPerSecond: 20 });
    await store.flush();
    const restarted = new HealthStore(root);
    await restarted.load();
    const row = restarted.snapshot().rows[0];
    assert.deepEqual(row.samples[0], old);
    assert.deepEqual(row.samples[1], previous);
    const summary = summarizeHealth(row);
    assert.equal(summary.success, 3);
    assert.equal(summary.firstResponseMs, 43000);
    assert.equal(summary.responseCount, 2);
    assert.equal(summary.legacyTimingCount, 1);
    assert.equal(summary.charsPerSecond, 20);
    assert.equal(summary.speedCount, 1);
    await restarted.dispose();
  } finally { await store.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("ranking handles small samples, missing data, cancelation, and stale evidence", () => {
  const now = Date.now();
  const row = (success: number, failures: number): ModelHealth => ({
    provider: "p", model: "m", samples: Array.from({ length: success + failures }, (_, n) => ({ ...sample(n, n < success ? "completed" : "failed"), at: now })),
  });
  assert.ok(compareHealth(row(9, 1), row(1, 0), now) < 0);
  assert.ok(compareHealth(undefined, row(0, 4), now) < 0);
  assert.ok(compareHealth(row(4, 0), undefined, now) < 0);
  const canceled = row(1, 0);
  canceled.samples.push({ ...sample(99, "canceled"), at: now });
  assert.equal(summarizeHealth(canceled, now).score, summarizeHealth(row(1, 0), now).score);
  assert.equal(summarizeHealth(canceled, now).total, 2);
  const stale = row(0, 5);
  stale.samples.forEach((s) => { s.at = 0; });
  assert.equal(compareHealth(stale, undefined, now), 0);
  assert.equal(summarizeHealth(stale, now).stale, true);
  const measured = row(3, 0);
  measured.samples.forEach((s) => { s.timingVersion = 2; s.firstResponseMs = 100; });
  assert.ok(compareHealth(measured, row(3, 0), now) < 0);
  // Three outcomes with only one new measurement are not three measured turns.
  delete measured.samples[0].timingVersion;
  delete measured.samples[1].timingVersion;
  assert.equal(compareHealth(measured, row(3, 0), now), 0);
});

type Before = Parameters<HealthObserver["before"]>[0];
function beforeEvent(agent: string, turnId: string, provider = "pm-codex-a"): Before {
  return { agent: { id: agent, provider, workspaceId: null, parentAgentId: null, cwd: "/tmp", title: null, background: false, metadata: {} }, turnId };
}

async function observerFixture(agentType: "codex" | "antigravity" = "codex") {
  const root = await mkdtemp(join(tmpdir(), "pm-observer-"));
  const catalog = fixture();
  catalog.bindings[0].agent = agentType;
  const provider = `pm-${agentType}-a`;
  await writeFile(join(root, "state.json"), JSON.stringify(catalog));
  const observer = new HealthObserver(root);
  const listeners = new Map<string, (value: unknown) => void>();
  const turns = new Map<string, string>();
  let model = "m";
  let providerExists = true;
  let configFails = false;
  let refreshBarrier: Promise<void> | undefined;
  let released = 0;
  // No send, run, patch, timeline.refetch or fetch methods exist in this fixture.
  const api = {
    config: { get: async () => {
      if (configFails) throw new Error("Do not leak fixture-secret");
      return { config: { providers: providerExists ? { [provider]: { models: [{ id: "m" }] } } : {} } };
    } },
    agents: { ref: (id: string) => ({
      refresh: async () => { await refreshBarrier; return { agent: { model, provider, activeTurn: { turnId: turns.get(id) } } }; },
      timeline: { subscribe: (listener: (value: unknown) => void) => {
        listeners.set(id, listener);
        return Object.assign(() => { released++; listeners.delete(id); }, { ready: Promise.resolve() });
      } },
    }) },
  } as unknown as PaseoApi;
  await observer.ready;
  const start = async (id: string, turn: string) => { turns.set(id, turn); await observer.before(beforeEvent(id, turn, provider), api); };
  const end = (id: string, turn: string, kind: "completed" | "failed" | "canceled" = "completed") => observer.after({
    ...beforeEvent(id, turn, provider),
    outcome: kind === "failed" ? { kind, error: { message: "HTTP 429 fixture-secret prompt-content" } } : kind === "canceled" ? { kind, reason: "user" } : { kind },
  }, api);
  return { root, observer, api, listeners, start, end, setModel: (value: string) => { model = value; }, removeProvider: () => { providerExists = false; }, failConfig: () => { configFails = true; }, releases: () => released,
    blockRefresh: () => { let release!: () => void; refreshBarrier = new Promise<void>((resolve) => { release = resolve; }); return release; },
    dispose: async () => { await observer.dispose(); await rm(root, { recursive: true, force: true }); } };
}

test("passive hooks record concurrent turns once, never mix tests, and store no secrets or content", async () => {
  const f = await observerFixture();
  try {
    await Promise.all([f.start("a", "1"), f.start("b", "2")]);
    f.listeners.get("a")?.({ event: { type: "timeline", turnId: "1", provider: target.provider, item: { type: "assistant_message", text: "prompt-content secret-response", messageId: "msg" } } });
    await Promise.all([f.end("a", "1"), f.end("b", "2", "failed")]);
    await f.end("a", "1");
    await f.start("a", "3"); await f.end("a", "3", "canceled");
    const summary = summarizeHealth(f.observer.snapshot().rows[0]);
    assert.equal(summary.total, 3); assert.equal(summary.success, 1); assert.equal(summary.failed, 1); assert.equal(summary.canceled, 1);
    assert.equal(f.releases(), 3);
    await f.observer.store.flush();
    const saved = await readFile(f.observer.store.path, "utf8");
    assert.ok(!saved.includes("fixture-secret") && !saved.includes("prompt-content") && !saved.includes("secret-response"));
    assert.ok(saved.includes("rate_limit"));
  } finally { await f.dispose(); }
});

test("model switch and missing turn IDs are not guessed; reconnect invalidates measurements", async () => {
  const f = await observerFixture();
  try {
    await f.observer.before({ ...beforeEvent("none", ""), turnId: null }, f.api);
    assert.equal(f.listeners.size, 0);
    await f.start("a", "1");
    f.setModel("different"); await f.end("a", "1");
    assert.equal(f.observer.snapshot().rows.length, 0);
    f.setModel("m"); await f.start("a", "2");
    f.listeners.get("a")?.({ event: { type: "subscription_restored" } });
    f.listeners.get("a")?.({ event: { type: "timeline", turnId: "2", item: { type: "assistant_message", text: "late" } } });
    await f.end("a", "2");
    assert.equal(f.observer.snapshot().rows[0].samples[0].firstTextMs, undefined);
    assert.equal(f.observer.snapshot().rows[0].samples[0].firstResponseMs, undefined);
  } finally { await f.dispose(); }
});

test("observer measures model activity before a long workflow and ignores non-response events", async (t) => {
  const f = await observerFixture();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  try {
    await f.start("a", "1");
    const emit = (item: unknown, turnId = "1") => f.listeners.get("a")?.({ event: { type: "timeline", turnId, item } });
    now += 1000;
    emit({ type: "user_message", text: "not response" });
    emit({ type: "reasoning", text: "" });
    emit({ type: "plugin", id: "p" });
    emit({ type: "assistant_message", text: "different turn" }, "other");
    now += 43000;
    emit({ type: "reasoning", text: "private reasoning content" });
    now += 1000;
    emit({ type: "tool_call", callId: "read", status: "running" });
    now += 200000;
    emit({ type: "tool_call", callId: "read", status: "completed" });
    now += 6000;
    emit({ type: "assistant_message", text: "final body", messageId: "reply" });
    await f.end("a", "1");
    const sample = f.observer.snapshot().rows[0].samples[0];
    assert.equal(sample.firstResponseMs, 44000);
    assert.equal(sample.responseKind, "reasoning");
    assert.equal(sample.firstTextMs, 251000);
    assert.equal(sample.charsPerSecond, 10 / 51);
    assert.ok(!JSON.stringify(sample).includes("private reasoning"));
    now += 1000;
    await f.start("a", "2");
    now += 500;
    f.listeners.get("a")?.({ event: { type: "timeline", turnId: "2", item: { type: "tool_call", callId: "read", status: "running" } } });
    await f.end("a", "2");
    assert.equal(f.observer.snapshot().rows[0].samples[1].firstResponseMs, 500);
    assert.equal(f.observer.snapshot().rows[0].samples[1].responseKind, "tool");
  } finally { t.mock.restoreAll(); await f.dispose(); }
});

test("terminal-only agent messages and task notifications do not erase response or text speed", async (t) => {
  const f = await observerFixture();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  try {
    await f.start("a", "1");
    const listener = f.listeners.get("a")!;
    const emit = (item: unknown) => listener({ event: { type: "timeline", turnId: "1", item } });
    now += 100;
    emit({ type: "tool_call", callId: "paseo-agent-message:one", name: "agent_message", status: "completed" });
    now += 900;
    emit({ type: "reasoning", text: "private thoughts" });
    now += 1000;
    emit({ type: "tool_call", callId: "read", name: "Read", status: "running" });
    now += 1000;
    // A notification while a real tool is running must not clear that interval.
    emit({ type: "tool_call", callId: "task_notification_one", name: "task_notification", status: "completed" });
    now += 1000;
    emit({ type: "tool_call", callId: "read", name: "Read", status: "completed" });
    now += 1000;
    emit({ type: "tool_call", callId: "task_notification_two", name: "task_notification", status: "completed" });
    now += 1000;
    emit({ type: "assistant_message", text: "x".repeat(40), messageId: "reply" });
    await f.end("a", "1");
    const sample = f.observer.snapshot().rows[0].samples[0];
    assert.equal(sample.outcome, "completed");
    assert.equal(sample.timingVersion, 4);
    assert.equal(sample.firstResponseMs, 1000);
    assert.equal(sample.responseKind, "reasoning");
    assert.equal(sample.charsPerSecond, 10); // 40 chars / (6 - 2) seconds.
    assert.equal(sample.speedApproximate, true);
    await f.observer.store.flush();
    const restarted = new HealthStore(f.root);
    await restarted.load();
    assert.deepEqual(restarted.snapshot().rows[0].samples[0], sample);
    await restarted.dispose();
  } finally { t.mock.restoreAll(); await f.dispose(); }
});

test("terminal-only events do not require provider-specific names and never become first response", async (t) => {
  const f = await observerFixture();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  try {
    await f.start("a", "1");
    const emit = (item: unknown) => f.listeners.get("a")?.({ event: { type: "timeline", turnId: "1", item } });
    now += 100;
    emit({ type: "tool_call", callId: "future-notification", name: "unknown-new-type", status: "completed" });
    now += 1900;
    emit({ type: "assistant_message", text: "hello" });
    await f.end("a", "1");
    const sample = f.observer.snapshot().rows[0].samples[0];
    assert.equal(sample.firstResponseMs, 2000);
    assert.equal(sample.responseKind, "text");
    assert.equal(sample.charsPerSecond, 2.5);
    assert.equal(sample.speedApproximate, true);
  } finally { t.mock.restoreAll(); await f.dispose(); }
});

test("observer excludes overlapping permissions/tools and captures completion before its own reads", async (t) => {
  const f = await observerFixture();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  try {
    await f.start("a", "1");
    const emit = (event: object) => f.listeners.get("a")?.({ event: { ...event, turnId: "1" } });
    now += 1000;
    emit({ type: "permission_requested", request: { id: "allow" } });
    now += 1000;
    emit({ type: "timeline", item: { type: "tool_call", callId: "a", status: "running", detail: { text: "tool-output-not-counted" } } });
    now += 1000;
    emit({ type: "permission_resolved", requestId: "allow" });
    now += 1000;
    emit({ type: "timeline", item: { type: "tool_call", callId: "a", status: "failed" } });
    now += 1000;
    emit({ type: "timeline", item: { type: "assistant_message", text: "x".repeat(40) } });
    const release = f.blockRefresh();
    const finishing = f.end("a", "1");
    now += 10000;
    release();
    await finishing;
    const result = f.observer.snapshot().rows[0].samples[0];
    assert.equal(result.charsPerSecond, 20); // 40 / (5 - 3), not 40 / (15 - 3).
    assert.equal(result.firstResponseMs, 2000);
    assert.equal(result.timingVersion, 4);
    assert.ok(!JSON.stringify(result).includes("tool-output-not-counted"));
  } finally { t.mock.restoreAll(); await f.dispose(); }
});

test("observer persists text-flow segments separately from reply efficiency", async (t) => {
  const f = await observerFixture();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  try {
    await f.start("a", "flow");
    const emit = (item: unknown) => f.listeners.get("a")?.({ event: { type: "timeline", turnId: "flow", item } });
    now += 10000;
    emit({ type: "assistant_message", messageId: "a", text: "first" });
    now += 1000;
    emit({ type: "assistant_message", messageId: "a", text: "x".repeat(100) });
    now += 1000;
    emit({ type: "reasoning", text: "private reasoning" });
    now += 20000;
    emit({ type: "assistant_message", messageId: "a", text: "first" });
    now += 1000;
    emit({ type: "assistant_message", messageId: "a", text: "x".repeat(100) });
    now += 20000;
    emit({ type: "assistant_message", messageId: "b", text: "whole new message" });
    await f.end("a", "flow");
    const sample = f.observer.snapshot().rows[0].samples[0];
    assert.equal(sample.streamCharsPerSecond, 100);
    assert.ok(sample.charsPerSecond! < 5);
    await f.observer.store.flush();
    const restarted = new HealthStore(f.root);
    await restarted.load();
    assert.deepEqual(restarted.snapshot().rows[0].samples[0], sample);
    await restarted.dispose();
  } finally { t.mock.restoreAll(); await f.dispose(); }
});

test("confirmed config deletion prunes; unavailable config preserves history", async () => {
  const f = await observerFixture();
  try {
    await f.start("a", "1"); await f.end("a", "1");
    f.failConfig(); await f.observer.sync(f.api, true);
    assert.equal(f.observer.snapshot().rows.length, 1);
    assert.equal(f.observer.snapshot().available, false);
  } finally { await f.dispose(); }
  const g = await observerFixture();
  try {
    await g.start("a", "1"); await g.end("a", "1");
    g.removeProvider(); await g.observer.sync(g.api, true);
    assert.equal(g.observer.snapshot().rows.length, 0);
  } finally { await g.dispose(); }
});

test("new follow-up and teardown release all subscriptions; no stale result recreates removed history", async () => {
  const f = await observerFixture();
  try {
    await f.start("a", "1");
    await f.start("a", "2"); // Lost end notification becomes interrupted, never failed.
    await f.end("a", "1");
    await f.end("a", "2");
    assert.deepEqual(f.observer.snapshot().rows[0].samples.map((s) => s.outcome), ["interrupted", "completed"]);
    await f.start("b", "3");
    await writeFile(join(f.root, "state.json"), JSON.stringify({ ...fixture(), bindings: [] }));
    await f.observer.sync(f.api, true);
    await f.end("b", "3");
    assert.equal(f.observer.snapshot().rows.length, 0);
    assert.equal(f.listeners.size, 0);
  } finally { await f.dispose(); }
});

test("startup removes no-longer-maintained models without a connected app", async () => {
  const f = await observerFixture();
  try {
    await f.start("a", "1"); await f.end("a", "1");
    await f.observer.dispose();
    await writeFile(join(f.root, "state.json"), JSON.stringify({ ...fixture(), bindings: [] }));
    await writeFile(`${f.observer.store.path}.tmp`, "interrupted write");
    const restarted = new HealthObserver(f.root);
    await restarted.ready;
    assert.equal(restarted.snapshot().rows.length, 0);
    await restarted.dispose();
    assert.deepEqual(JSON.parse(await readFile(restarted.store.path, "utf8")).rows, []);
    assert.ok(!(await readdir(f.root)).some((name) => name.endsWith(".tmp")));
  } finally { await f.dispose(); }
});

test("active observation has a fixed cap and cleanup releases every listener", async () => {
  const f = await observerFixture();
  try {
    await Promise.all(Array.from({ length: 140 }, (_, n) => f.start(`a${n}`, `t${n}`)));
    assert.equal(f.listeners.size, 128);
    await f.observer.dispose();
    assert.equal(f.listeners.size, 0);
    assert.equal(f.releases(), 128);
    assert.equal(f.observer.snapshot().rows[0].samples.length, 10);
  } finally { await f.dispose(); }
});

test("removing and readding a model does not resurrect a completion awaiting identity verification", async () => {
  const f = await observerFixture();
  try {
    await f.start("a", "1");
    const release = f.blockRefresh();
    const ending = f.end("a", "1");
    await writeFile(join(f.root, "state.json"), JSON.stringify({ ...fixture(), bindings: [] }));
    await f.observer.sync(f.api, true);
    await writeFile(join(f.root, "state.json"), JSON.stringify(fixture()));
    await f.observer.sync(f.api, true);
    release(); await ending;
    assert.equal(f.observer.snapshot().rows.length, 0);
  } finally { await f.dispose(); }
});

test("live observers see starts, completions and pruning without per-chunk updates", async () => {
  const f = await observerFixture();
  const controller = new AbortController();
  const events: HealthSnapshot[] = [];
  try {
    f.observer.feed.subscribe(async (value) => { events.push(healthSnapshotSchema.parse(value)); }, controller.signal);
    assert.equal(events.length, 1);
    await f.start("a", "1");
    await delay(150);
    assert.deepEqual(events.at(-1)?.active, [{ provider: target.provider, model: "m", count: 1 }]);
    assert.equal(events.at(-1)?.rows.length, 0);
    const beforeChunks = events.length;
    for (let n = 0; n < 1000; n++) f.listeners.get("a")?.({ event: { type: "timeline", turnId: "1", item: { type: "assistant_message", text: "private text", messageId: "m" } } });
    await delay(150);
    assert.equal(events.length, beforeChunks);
    await f.end("a", "1");
    await delay(150);
    assert.deepEqual(events.at(-1)?.active, []);
    assert.equal(events.at(-1)?.rows[0].samples[0].outcome, "completed");
    f.removeProvider(); await f.observer.sync(f.api, true);
    await delay(150);
    assert.equal(events.at(-1)?.rows.length, 0);
    assert.ok(!JSON.stringify(events).includes("private text"));
    controller.abort();
    const count = events.length;
    f.failConfig(); await f.observer.sync(f.api, true);
    await delay(150);
    assert.equal(events.length, count);
  } finally { controller.abort(); await f.dispose(); }
});

test("slow health subscribers have one in-flight push and only the latest pending snapshot", async () => {
  let version = 0;
  const feed = new HealthFeed(() => ({ available: true, rows: [{ provider: "p", model: String(version), samples: [] }] }));
  const controller = new AbortController();
  const seen: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  try {
    feed.subscribe(async (event) => { seen.push(event.rows[0].model); await blocked; }, controller.signal);
    for (let n = 1; n <= 1000; n++) { version = n; feed.changed(); }
    await delay(150);
    assert.deepEqual(seen, ["0"]);
    release(); await delay(0);
    assert.deepEqual(seen, ["0", "1000"]);
    controller.abort();
    feed.changed(); await delay(150);
    assert.equal(seen.length, 2);
  } finally { release(); feed.dispose(); }
});

test("aborted, rejected, and disposed subscriptions are released", async () => {
  const feed = new HealthFeed(() => ({ available: true, rows: [] }));
  const aborted = new AbortController(); aborted.abort();
  const controller = new AbortController();
  let pushes = 0;
  feed.subscribe(async () => { pushes++; }, aborted.signal);
  assert.equal(pushes, 0);
  feed.subscribe(async () => { pushes++; throw new Error("disconnected"); }, controller.signal);
  await delay(0);
  feed.changed(); await delay(150);
  assert.equal(pushes, 1);
  feed.subscribe(async () => { pushes++; }, controller.signal);
  feed.dispose(); feed.changed();
  await delay(150);
  assert.equal(pushes, 2);
  controller.abort();
});

test("Antigravity error text overrides completed without counting error characters as model speed", async () => {
  const f = await observerFixture("antigravity");
  const text = "\n⚠ agent executor error: generating and executing: Error 404, Message: Requested entity was not found., Status: NOT_FOUND, Details: []\n";
  try {
    await f.start("a", "error-text");
    const emit = (chunk: string) => f.listeners.get("a")?.({event:{type:"timeline",turnId:"error-text",item:{type:"assistant_message",messageId:"reply",text:chunk}}});
    emit(text.slice(0,30)); emit(text.slice(30));
    await f.end("a", "error-text");
    const row = f.observer.snapshot().rows[0];
    assert.deepEqual(row.samples[0], {
      id: digest(["a", "error-text"]), at: row.samples[0].at, outcome: "failed", failure: "other", failureSource: "response_error",
    });
    const stats = summarizeHealth(row);
    assert.equal(stats.success, 0); assert.equal(stats.failed, 1);
    assert.equal(stats.responseCount, 0); assert.equal(stats.speedCount, 0); assert.equal(stats.streamSpeedCount, 0);
    await f.observer.store.flush();
    const saved = await readFile(f.observer.store.path, "utf8");
    assert.ok(!saved.includes("Requested entity") && !saved.includes("agent executor error"));
    const restarted = new HealthStore(f.root); await restarted.load();
    assert.deepEqual(restarted.snapshot().rows[0], row); await restarted.dispose();
    // Cancellation stays cancellation, and a real failed event retains its category.
    for (const outcome of ["canceled", "failed"] as const) {
      await f.start("a", outcome);
      f.listeners.get("a")?.({event:{type:"timeline",turnId:outcome,item:{type:"assistant_message",text}}});
      await f.end("a", outcome, outcome);
      const sample = f.observer.snapshot().rows[0].samples.at(-1)!;
      assert.equal(sample.outcome, outcome);
      assert.equal(sample.failureSource, undefined);
      if (outcome === "failed") assert.equal(sample.failure, "rate_limit");
    }
  } finally { await f.dispose(); }
});

test("other providers and ordinary Antigravity replies keep their native outcome", async () => {
  for (const agent of ["codex", "antigravity"] as const) {
    const f = await observerFixture(agent);
    try {
      await f.start("a", "normal");
      const text = agent === "codex" ? "⚠ agent executor error: generating and executing: Error 404" : "Here is how to diagnose HTTP 404.\n⚠ agent executor error: generating and executing: Error 404";
      f.listeners.get("a")?.({event:{type:"timeline",turnId:"normal",item:{type:"assistant_message",text}}});
      await f.end("a", "normal");
      assert.equal(f.observer.snapshot().rows[0].samples[0].outcome,"completed");
    } finally {await f.dispose();}
  }
});
