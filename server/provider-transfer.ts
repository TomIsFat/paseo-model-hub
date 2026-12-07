import { randomUUID } from "node:crypto";
import { providerTransferSchema, type PortableProvider } from "../shared/contracts";
import { limitIssue, resolveModel } from "../shared/limits";
import { agents } from "./agents";
import { antigravityPickerId } from "./adapter-common";
import { L } from "./i18n";
import { connectionSlug } from "./slug";
import { findConnection, type State, type SavedConnection } from "./state";

export function exportProviders(state: State, ids: string[]) {
  // Explicitly pick portable fields; private runtime fields never enter a backup.
  return providerTransferSchema.parse({
    format: "paseo-providers-manager",
    version: 1,
    providers: [...new Set(ids)].map((id) => {
      const conn = findConnection(state, id);
      return {
        name: conn.name, url: conn.url, protocol: conn.protocol,
        catalogProvider: conn.catalogProvider, key: conn.key,
        models: conn.models, fallback: conn.fallback, settings: conn.settings,
        bindings: state.bindings.filter((binding) => binding.connection === id)
          .map(({ connection: _connection, ...binding }) => binding),
      };
    }),
  });
}

/** Mutates only the pending state. Manager commits the whole batch in one transaction. */
export function importProviders(next: State, input: PortableProvider[]) {
  const parsed = providerTransferSchema.shape.providers.safeParse(input);
  if (!parsed.success)
    throw new Error(L("Provider 数据无效，未导入任何连接。", "Invalid provider data. No connections were imported."));
  // Portable bundles have no internal UUID. Match the same name-derived identity
  // used by providerIdFor, including Chinese names and the slug length limit.
  const incomingSlugs = parsed.data.map((provider) => connectionSlug(provider.name));
  if (new Set(incomingSlugs).size !== incomingSlugs.length)
    throw new Error(L("所选内容有多个连接生成相同的 Provider ID，请每个 ID 只选择一项。", "Selected connections generate duplicate provider IDs. Select only one entry per ID."));
  const existingBySlug = new Map(next.connections.map((connection, index) => [connectionSlug(connection.name), index]));
  let created = 0;
  let overwritten = 0;
  for (const { bindings, ...provider } of parsed.data) {
    const index = existingBySlug.get(connectionSlug(provider.name));
    const existing = index === undefined ? undefined : next.connections[index];
    const conn: SavedConnection = {
      ...provider, id: existing?.id ?? randomUUID(), hasKey: Boolean(provider.key),
      // Keep the transferred model list until the normal stale refresh is due.
      lastRefresh: Date.now(), error: null,
    };
    if (conn.fallback?.context !== undefined && conn.fallback?.output !== undefined &&
        conn.fallback.output >= conn.fallback.context)
      throw new Error(L("导入配置的兜底输出必须小于上下文。", "Imported fallback output must be smaller than context."));
    for (const binding of bindings) {
      if (!agents.find((agent) => agent.id === binding.agent)?.protocols.includes(conn.protocol))
        throw new Error(L("导入配置中的 Agent 与网关协议不兼容。", "An imported agent does not support the gateway protocol."));
      for (const id of binding.selected) {
        const model = conn.models.find((model) => model.id === id)!;
        const resolved = resolveModel(conn, model);
        if (!resolved.chat || limitIssue(resolved) ||
            (binding.agent === "antigravity" && antigravityPickerId(id) === undefined))
          throw new Error(L("导入配置包含不可用的模型选择或限额。", "An imported model selection or limit is invalid."));
      }
    }
    if (index === undefined) {
      next.connections.push(conn);
      created++;
    } else {
      next.connections[index] = conn;
      overwritten++;
    }
    // Replace the entire binding set too, including removed agents and defaults.
    next.bindings = next.bindings.filter((binding) => binding.connection !== conn.id);
    next.bindings.push(...bindings.map((binding) => ({ ...binding, connection: conn.id })));
  }
  return { count: parsed.data.length, created, overwritten };
}
