import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Manager } from "../server/manager";
import { exportProviders, importProviders } from "../server/provider-transfer";
import { initialState, type SavedConnection } from "../server/state";
import { connectionSlug } from "../server/slug";
import { actionRpc, exportProvidersRpc, type PortableProvider } from "../shared/contracts";
import { MAX_TRANSFER_CHARS, parseProviderTransfer } from "../shared/provider-transfer";
import type { PaseoApi, ProviderPatch } from "../server/types";

function fixture(name = "Gateway"): SavedConnection {
  return {
    id: randomUUID(), name, url: "https://gateway.example/v1", protocol: "chat",
    catalogProvider: "openai", key: "test-export-secret", hasKey: true,
    lastRefresh: 100, error: "old refresh error", errorTexts: { zh: "旧错误", en: "old error" },
    probes: { alpha: { ok: false, at: 100 } },
    models: [
      { id: "alpha", label: "Alpha", listed: true, fresh: true, context: { value: 64000, source: "gateway" } },
      { id: "beta", label: "Beta", listed: true },
    ],
    fallback: { context: 128000, output: 8192 },
    settings: { alpha: { output: { value: 4096 }, tools: true, codexReasoning: { model: "gpt-alias", efforts: ["high", "xhigh"] } } },
  };
}

function source() {
  const state = initialState();
  state.connections = [fixture(), { ...fixture("Other"), key: "other-secret" }];
  state.bindings = [
    { agent: "fx", connection: state.connections[0].id, selected: ["beta", "alpha"], default: "alpha" },
    { agent: "pi", connection: state.connections[0].id, selected: ["beta"] },
    { agent: "fx", connection: state.connections[1].id, selected: ["beta"] },
  ];
  return state;
}

test("selected export/import round-trip preserves credentials, models, settings and bindings with new local identities", () => {
  const state = source();
  const id = state.connections[0].id;
  const data = exportProviders(state, [id, id]);
  assert.equal(data.providers.length, 1);
  const json = JSON.stringify(data);
  assert.ok(!json.includes("other-secret"));
  assert.ok(!json.includes(id));
  assert.ok(!json.includes(state.owner));
  assert.ok(!json.includes("old refresh error"));
  assert.ok(!json.includes('"probes"'));
  assert.ok(!json.includes('"fresh"'));
  const target = initialState();
  const owner = target.owner;
  importProviders(target, parseProviderTransfer(json, "en").providers);
  assert.equal(target.owner, owner);
  assert.notEqual(target.connections[0].id, id);
  assert.equal(target.connections[0].key, "test-export-secret");
  assert.equal(target.connections[0].hasKey, true);
  assert.deepEqual(target.connections[0].settings, state.connections[0].settings);
  assert.deepEqual(target.connections[0].fallback, state.connections[0].fallback);
  assert.deepEqual(target.bindings.map(({ connection, ...binding }) => {
    assert.equal(connection, target.connections[0].id);
    return binding;
  }), data.providers[0].bindings);
  assert.deepEqual(exportProviders(target, [target.connections[0].id]), data);
});

test("matching provider IDs overwrite connections, including Chinese and truncated name slugs", () => {
  const target = source();
  target.connections.push(fixture("a".repeat(2048)), fixture("国模"));
  const originals = structuredClone(target.connections);
  const incoming = exportProviders(target, target.connections.map((connection) => connection.id)).providers;
  incoming[0].name = "GATEWAY";
  incoming[2].name = "a".repeat(40) + " different suffix";
  incoming[3].name = "guomo";
  incoming.forEach((provider) => { provider.key = "updated-secret"; });
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = importProviders(target, incoming);
    assert.deepEqual(result, { count: 4, created: 0, overwritten: 4 });
    assert.equal(target.connections.length, originals.length);
    assert.deepEqual(target.connections.map((connection) => connection.id), originals.map((connection) => connection.id));
    assert.ok(target.connections.every((connection) => connection.key === "updated-secret"));
    assert.deepEqual(exportProviders(target, target.connections.map((connection) => connection.id)).providers, incoming);
  }
  assert.equal(new Set(target.connections.map((connection) => connectionSlug(connection.name))).size, target.connections.length);
  assert.equal(new Set(target.connections.map((connection) => connection.id)).size, target.connections.length);
});

test("overwrite replaces optional settings and agent bindings, clears stale diagnostics and preserves unrelated connections", () => {
  const target = source();
  const originalId = target.connections[0].id;
  const owner = target.owner;
  const unrelated = structuredClone(target.connections[1]);
  const unrelatedBindings = structuredClone(target.bindings.filter((binding) => binding.connection === unrelated.id));
  const incoming = exportProviders(target, [originalId]).providers[0];
  incoming.url = "https://replacement.example/v1";
  incoming.key = "";
  incoming.models = [incoming.models[1]];
  incoming.bindings = [{ agent: "fx", selected: ["beta"] }];
  delete incoming.settings;
  delete incoming.fallback;
  const result = importProviders(target, [incoming]);
  assert.deepEqual(result, { count: 1, created: 0, overwritten: 1 });
  assert.equal(target.owner, owner);
  assert.equal(target.connections[0].id, originalId);
  assert.equal(target.connections[0].url, incoming.url);
  assert.equal(target.connections[0].key, "");
  assert.equal(target.connections[0].hasKey, false);
  assert.equal(target.connections[0].settings, undefined);
  assert.equal(target.connections[0].fallback, undefined);
  assert.equal(target.connections[0].error, null);
  assert.equal(target.connections[0].errorTexts, undefined);
  assert.equal(target.connections[0].probes, undefined);
  assert.deepEqual(target.connections[0].models, incoming.models);
  assert.deepEqual(target.bindings.filter((binding) => binding.connection === originalId), [
    { agent: "fx", connection: originalId, selected: ["beta"] },
  ]);
  assert.deepEqual(target.connections[1], unrelated);
  assert.deepEqual(target.bindings.filter((binding) => binding.connection === unrelated.id), unrelatedBindings);
  importProviders(target, [{ ...incoming, bindings: [] }]);
  assert.ok(target.bindings.every((binding) => binding.connection !== originalId));
});

test("a batch with duplicate derived provider IDs is rejected before changing any connection", () => {
  const target = source();
  const before = structuredClone(target);
  const incoming = exportProviders(target, [target.connections[0].id]).providers[0];
  assert.throws(() => importProviders(target, [incoming, { ...incoming, name: "GATEWAY" }]), /Provider ID/);
  assert.deepEqual(target, before);
});

test("empty, malformed, future-version and oversized clipboard data return useful errors without disclosing keys", () => {
  const state = source();
  const data = exportProviders(state, [state.connections[0].id]);
  for (const value of ["", "test-export-secret", "{}", JSON.stringify({ ...data, version: 2 }), JSON.stringify({ ...data, providers: [] })]) {
    assert.throws(() => parseProviderTransfer(value, "en"), (error: Error) => {
      assert.match(error.message, /Invalid provider data/);
      assert.ok(!error.message.includes("test-export-secret"));
      return true;
    });
  }
  assert.throws(() => parseProviderTransfer("x".repeat(MAX_TRANSFER_CHARS + 1), "en"), /10 MB/);
  assert.deepEqual(parseProviderTransfer("\uFEFF\n " + JSON.stringify(data) + "\n", "en"), data);
  assert.throws(() => exportProviders(state, [randomUUID()]), /找不到连接/);
  assert.throws(() => exportProvidersRpc.input.parse({ connections: [] }));
});

test("untrusted clipboard records cannot introduce invalid URLs, model references, defaults or duplicate bindings", () => {
  const state = source();
  const data = exportProviders(state, [state.connections[0].id]);
  const mutations: Array<(provider: PortableProvider) => void> = [
    (p) => { p.url = "file:///tmp/config"; },
    (p) => { p.url = "https://user:secret@gateway.example"; },
    (p) => { p.url += "?key=secret"; },
    (p) => { p.name = "   "; },
    (p) => { p.models.push(p.models[0]); },
    (p) => { p.models[0].id = "__proto__"; },
    (p) => { p.settings = JSON.parse('{"constructor": {"tools": true}}'); },
    (p) => { p.bindings[0].selected = ["missing"]; },
    (p) => { p.bindings[0].default = "missing"; },
    (p) => { p.bindings[0].selected = ["alpha", "alpha"]; },
    (p) => { p.bindings.push(p.bindings[0]); },
  ];
  for (const mutate of mutations) {
    const invalid = structuredClone(data);
    mutate(invalid.providers[0]);
    assert.throws(() => parseProviderTransfer(JSON.stringify(invalid), "en"), /Invalid provider data/);
  }
});

test("batch import persists chosen providers and regenerates configs atomically; rejection keeps previous state", async () => {
  const root = await mkdtemp(join(tmpdir(), "ppm-transfer-"));
  const state = source();
  const data = exportProviders(state, state.connections.map((connection) => connection.id));
  const providers: Record<string, any> = { unrelated: { enabled: true } };
  let rejectPatch = false;
  let patches = 0;
  const api = {
    config: {
      get: async () => ({ config: { providers } }),
      patch: async (patch: ProviderPatch) => {
        patches++;
        if (rejectPatch) throw new Error("simulated patch rejection");
        Object.assign(providers, patch.providers);
        for (const id of patch.removeProviders ?? []) delete providers[id];
      },
    },
  } as unknown as PaseoApi;
  try {
    const manager = new Manager(root);
    await manager.snapshot(api);
    // Choose only the first provider, just as the import UI does.
    const action = actionRpc.input.parse({ type: "importProviders", providers: [data.providers[0]] });
    await manager.action(action, api);
    assert.equal(patches, 1);
    assert.deepEqual(Object.keys(providers).sort(), ["pm-fx-gateway", "pm-pi-gateway", "unrelated"]);
    const snapshot = await new Manager(root).snapshot(api);
    assert.equal(snapshot.connections.length, 1);
    assert.ok(!JSON.stringify(snapshot).includes("test-export-secret"));
    assert.deepEqual(await manager.exportProviders([snapshot.connections[0].id], api), { ...data, providers: [data.providers[0]] });
    const before = await readFile(join(root, "state.json"), "utf8");
    rejectPatch = true;
    await assert.rejects(manager.action({ type: "importProviders", providers: data.providers }, api), /Paseo/);
    assert.equal(await readFile(join(root, "state.json"), "utf8"), before);
    assert.equal((await manager.snapshot(api)).connections.length, 1);
    rejectPatch = false;
    const updated = structuredClone(data.providers);
    updated[0].key = "replacement-secret";
    updated[0].bindings = [{ agent: "fx", selected: ["alpha"], default: "alpha" }];
    const operation = await manager.action({ type: "importProviders", providers: updated }, api);
    assert.match(operation.message, /覆盖 1 个，新增 1 个/);
    const after = await manager.snapshot(api);
    assert.equal(after.connections.length, 2);
    assert.equal(after.connections[0].id, snapshot.connections[0].id);
    assert.ok(providers["pm-fx-gateway"]);
    assert.ok(!providers["pm-fx-gateway-2"]);
    assert.ok(!providers["pm-pi-gateway"]);
    assert.ok(providers["pm-fx-other"]);
    assert.deepEqual(await manager.exportProviders([after.connections[0].id], api), { ...data, providers: [updated[0]] });
    // A rejected overwrite must preserve the existing secret, selections and configs.
    const beforeOverwrite = await readFile(join(root, "state.json"), "utf8");
    const configs = structuredClone(providers);
    rejectPatch = true;
    await assert.rejects(manager.action({ type: "importProviders", providers: data.providers }, api), /Paseo/);
    assert.equal(await readFile(join(root, "state.json"), "utf8"), beforeOverwrite);
    assert.deepEqual(providers, configs);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a bad entry rejects the entire batch before writing state or patching providers", async () => {
  const root = await mkdtemp(join(tmpdir(), "ppm-transfer-invalid-"));
  const state = source();
  const data = exportProviders(state, [state.connections[0].id]);
  let patches = 0;
  const api = { config: {
    get: async () => ({ config: { providers: {} } }),
    patch: async () => { patches++; },
  } } as unknown as PaseoApi;
  try {
    const target = initialState();
    await writeFile(join(root, "state.json"), JSON.stringify(target));
    const before = await readFile(join(root, "state.json"), "utf8");
    const mutations: Array<(provider: PortableProvider) => void> = [
      (p) => { p.bindings[0].agent = "codex"; },
      (p) => { p.models[0].kind = "embedding"; },
      (p) => { p.settings = { alpha: { output: { value: 1000000 } } }; },
      (p) => { p.fallback = { context: 100, output: 200 }; },
      (p) => { p.key = undefined as unknown as string; },
    ];
    for (const mutate of mutations) {
      const invalid = structuredClone(data.providers[0]);
      invalid.name = "Invalid entry";
      mutate(invalid);
      await assert.rejects(new Manager(root).action({ type: "importProviders", providers: [data.providers[0], invalid] }, api));
      assert.equal(await readFile(join(root, "state.json"), "utf8"), before);
      assert.equal(patches, 0);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
