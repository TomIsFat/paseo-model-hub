import test from "node:test";
import assert from "node:assert/strict";
import { modelPickerChoices } from "../server/model-picker";
import { pickerOutcome, rankedChoices, selectPickerChoice, type PickerChoice } from "../shared/model-picker";
import { healthSnapshotSchema, type HealthSnapshot } from "../shared/health";
import type { Snapshot } from "../shared/contracts";

const choice = (provider: string, model = "m"): PickerChoice => ({ provider, model, historyModel: model, label: model, connection: provider, agent: "Codex" });
const success = { id: "a".repeat(64), at: Date.now(), outcome: "completed" as const };
const health: HealthSnapshot = { available: true, rows: [
  { provider: "good", model: "m", samples: [success] },
  { provider: "bad", model: "m", samples: [{ ...success, outcome: "failed" }] },
] };

test("ranked picker keeps failed and unknown models without mutating selections or history", () => {
  const choices = [choice("bad"), choice("unknown"), choice("good")];
  const before = JSON.stringify({ choices, health });
  assert.deepEqual(rankedChoices(choices, health, null, "").map((r) => r.choice.provider), ["good", "unknown", "bad"]);
  assert.deepEqual(rankedChoices(choices, health, "bad", "").map((r) => r.choice.provider), ["bad"]);
  assert.deepEqual(rankedChoices(choices, health, null, "GOOD codex").map((r) => r.choice.provider), ["good"]);
  assert.deepEqual(rankedChoices(choices, { ...health, available: false }, null, "").map((r) => r.choice.provider), ["bad", "unknown", "good"]);
  assert.equal(JSON.stringify({ choices, health }), before);
});

test("most recent outcome is distinct from historical success totals", () => {
  const row = { ...health.rows[0], samples: [success, { ...success, outcome: "failed" as const }, { ...success, outcome: "canceled" as const }] };
  assert.equal(pickerOutcome(row), "failed");
  assert.equal(pickerOutcome({ ...row, samples: [{ ...success, at: 0 }] }), "stale");
  assert.equal(pickerOutcome({ ...row, samples: [{ ...success, outcome: "interrupted" }] }), "unknown");
});

test("picker metadata includes only selected configured models and their correct runtime IDs", () => {
  const snapshot: Snapshot = { agents: [], connections: [{ id: "c", name: "Demo", slug: "demo", url: "https://private.example", protocol: "chat", catalogProvider: "", hasKey: true, lastRefresh: null, error: null,
    models: [{ id: "m", label: "M", listed: true }, { id: "old", label: "old", listed: false }, { id: "unselected", label: "X", listed: true }] }],
    bindings: [{ agent: "opencode", connection: "c", selected: ["m", "old", "gone"] }] };
  const configured = { "pm-opencode-demo": { models: [{ id: "ppm/m", label: "M" }, { id: "ppm/old", label: "Old" }, { id: "ppm/unselected", label: "X" }] } };
  const before = JSON.stringify({ snapshot, configured });
  const result = modelPickerChoices(snapshot, configured);
  assert.deepEqual(result.map((r) => [r.model, r.historyModel]), [["ppm/m", "m"], ["ppm/old", "old"]]);
  assert.ok(!JSON.stringify(result).includes("private.example"));
  assert.equal(JSON.stringify({ snapshot, configured }), before);
  assert.deepEqual(modelPickerChoices(snapshot, { "pm-opencode-demo": { ...configured["pm-opencode-demo"], enabled: false } }), []);
  assert.doesNotThrow(() => healthSnapshotSchema.parse(health));
});

test("selection changes only the chosen draft or same-provider conversation, never sends text", async () => {
  const calls: string[] = [];
  const composer = { context: "draft" as const, agent: { provider: "old", model: "m" },
    setProvider: async (id: string) => { calls.push(`provider:${id}`); },
    setModel: async (id: string) => { calls.push(`model:${id}`); } };
  await selectPickerChoice(composer, choice("good"));
  assert.deepEqual(calls, ["provider:good", "model:m"]);
  calls.length = 0;
  await assert.rejects(selectPickerChoice({ ...composer, context: "agent" }, choice("good")));
  assert.deepEqual(calls, []);
  await selectPickerChoice({ ...composer, context: "agent" }, choice("old", "other"));
  assert.deepEqual(calls, ["model:other"]);
});

test("a failed model choice restores the draft's previous provider and model", async () => {
  const calls: string[] = [];
  await assert.rejects(selectPickerChoice({ context: "new-workspace", agent: { provider: "old", model: "old-model" },
    setProvider: async (id) => { calls.push(`provider:${id}`); },
    setModel: async (id) => { calls.push(`model:${id}`); if (id === "m") throw new Error("Unavailable"); },
  }, choice("good")), /Unavailable/);
  assert.deepEqual(calls, ["provider:good", "model:m", "provider:old", "model:old-model"]);
});
