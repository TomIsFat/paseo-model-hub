import type { Snapshot } from "../shared/contracts";
import type { PickerChoice } from "../shared/model-picker";
import { providerIdFor } from "../shared/providerId";
import { pickerModelId } from "./adapter-common";

interface ConfiguredProvider {
  enabled?: boolean;
  models?: readonly { id: string; label: string }[];
}

/** Explicitly project only picker metadata. Never expose endpoint, key or provider options. */
export function modelPickerChoices(snapshot: Snapshot, providers: Record<string, ConfiguredProvider>): PickerChoice[] {
  const choices: PickerChoice[] = [];
  const seen = new Set<string>();
  const connections = new Map(snapshot.connections.map((connection) => [connection.id, connection]));
  for (const binding of snapshot.bindings) {
    const connection = connections.get(binding.connection);
    if (!connection) continue;
    const provider = providerIdFor(binding.agent, connection.slug);
    const config = providers[provider];
    if (!config || config.enabled === false) continue;
    const configured = new Map((config.models ?? []).map((model) => [model.id, model]));
    const catalog = new Map(connection.models.map((model) => [model.id, model]));
    for (const historyModel of binding.selected) {
      const model = pickerModelId(binding.agent, historyModel);
      const entry = configured.get(model);
      const key = JSON.stringify([provider, model]);
      if (!entry || seen.has(key)) continue;
      const metadata = catalog.get(historyModel);
      if (metadata?.kind && metadata.kind !== "chat") continue;
      seen.add(key);
      choices.push({ provider, model, historyModel, label: entry.label || metadata?.label || historyModel,
        connection: connection.name, agent: snapshot.agents.find((agent) => agent.id === binding.agent)?.label ?? binding.agent });
    }
  }
  return choices;
}
