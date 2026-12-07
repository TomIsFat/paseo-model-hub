import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Loading } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import {
  agentIds,
  type Action,
  type AgentId,
  type Connection,
  type Protocol,
  type Snapshot,
} from "../shared/contracts";
import { AgentRail } from "./AgentRail";
import { AgentView } from "./AgentView";
import { ConnectionForm } from "./ConnectionForm";
import { ConnectionLibrary } from "./ConnectionLibrary";
import { ProviderTransferActions } from "./ProviderTransfer";
import { agentsUsing, bindingFor, connectionById } from "./derive";
import { count, protocolLabel } from "./format";
import { ModelSheet } from "./ModelSheet";
import { MoveBindingSheet } from "./MoveBindingSheet";
import { providerIdFor } from "../shared/providerId";
import {
  readScreenMemory,
  rememberAgent,
  rememberForm,
  rememberModelConnection,
  rememberView,
  type FormPreset,
  type ScreenForm,
  type ScreenView,
} from "./screenState";
import { useManager } from "./useManager";
import {
  Btn,
  Card,
  ConfirmDialog,
  EmptyState,
  IconBtn,
  Notice,
  Segmented,
  UiProvider,
  useLayout,
  useTokens,
  useTr,
} from "./ui";
import { useLanguage } from "./i18n";

interface BootState {
  view: ScreenView;
  agentId: AgentId | null;
  modelConnectionId: string | null;
  form: ScreenForm | null;
}

function createBoot(params: PluginScreenProps["params"]): BootState {
  const memory = readScreenMemory();
  const requestedAgent =
    params.agent && agentIds.includes(params.agent as AgentId)
      ? (params.agent as AgentId)
      : null;
  const agentId = requestedAgent ?? memory.agentId;
  // Explicit deep-link params win over a remembered panel from another agent.
  const preservePanels = !requestedAgent || requestedAgent === memory.agentId;
  return {
    view:
      params.view === "library" || params.view === "agents"
        ? params.view
        : memory.view,
    agentId,
    modelConnectionId: preservePanels ? memory.modelConnectionId : null,
    form: preservePanels ? memory.form : null,
  };
}

export function ManagerScreen(props: PluginScreenProps) {
  const { lang, ready } = useLanguage();
  return (
    <UiProvider theme={props.theme} compact={props.layout.compact} lang={lang}>
      {/* Wait for the device language setting: the first requests carry the
          language and their messages may be stored, so they must not go out
          in the "follow Paseo" language when the user chose another one. */}
      {ready ? (
        <Manager {...props} />
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: props.theme.colors.surface0 }}>
          <Loading />
        </View>
      )}
    </UiProvider>
  );
}

function Manager(props: PluginScreenProps) {
  const { theme, compact } = useLayout();
  const { tr, lang } = useTr();
  const t = useTokens(theme, compact);
  const manager = useManager(lang);
  const { snapshot, loading, loadError, busy, autoRefreshing, autoRefreshError } = manager;

  const bootRef = useRef<BootState | null>(null);
  if (!bootRef.current) bootRef.current = createBoot(props.params);
  const boot = bootRef.current;

  const [view, setView] = useState<ScreenView>(boot.view);
  const [agentId, setAgentId] = useState<AgentId | null>(boot.agentId);
  const [modelConnectionId, setModelConnectionId] = useState<string | null>(
    boot.modelConnectionId,
  );
  const [form, setForm] = useState<ScreenForm | null>(boot.form);
  const [deleteTarget, setDeleteTarget] = useState<Connection | null>(null);
  /** The connection whose binding (for the current agent) is being switched or removed. */
  const [moveFrom, setMoveFrom] = useState<Connection | null>(null);
  const [unbindTarget, setUnbindTarget] = useState<Connection | null>(null);
  const [autoErrorDismissed, setAutoErrorDismissed] = useState(false);

  const activeAgentId = agentId ?? snapshot?.agents[0]?.id ?? null;
  const descriptor =
    snapshot?.agents.find((agent) => agent.id === activeAgentId) ?? null;
  const formConnection =
    snapshot && form?.kind === "edit"
      ? connectionById(snapshot, form.connectionId) ?? null
      : null;
  const formActive =
    form?.kind === "create" || (form?.kind === "edit" && Boolean(formConnection));
  const formOrigin = form?.origin
    ? snapshot?.agents.find((agent) => agent.id === form.origin)
    : undefined;

  useEffect(() => {
    setAutoErrorDismissed(false);
  }, [autoRefreshError]);

  useEffect(() => {
    if (activeAgentId) rememberAgent(activeAgentId);
  }, [activeAgentId]);

  useEffect(() => {
    rememberView(view);
  }, [view]);

  useEffect(() => {
    rememberModelConnection(modelConnectionId);
  }, [modelConnectionId]);

  useEffect(() => {
    rememberForm(form);
  }, [form]);

  useEffect(() => {
    if (!snapshot) return;
    if (agentId && snapshot.agents.some((agent) => agent.id === agentId)) return;
    const requested = props.params.agent;
    const requestedValid =
      requested && snapshot.agents.some((agent) => agent.id === requested)
        ? (requested as AgentId)
        : null;
    setAgentId(requestedValid ?? snapshot.agents[0]?.id ?? null);
  }, [snapshot, agentId, props.params.agent]);

  useEffect(() => {
    if (!snapshot || !modelConnectionId) return;
    if (!connectionById(snapshot, modelConnectionId)) {
      setModelConnectionId(null);
      rememberModelConnection(null);
    }
  }, [snapshot, modelConnectionId]);

  useEffect(() => {
    if (!snapshot || form?.kind !== "edit") return;
    if (!connectionById(snapshot, form.connectionId)) {
      setForm(null);
      rememberForm(null);
    }
  }, [snapshot, form]);

  const modelConnection = snapshot ? connectionById(snapshot, modelConnectionId ?? "") : undefined;
  const modelBinding =
    snapshot && descriptor && modelConnection
      ? bindingFor(snapshot, descriptor.id, modelConnection.id)
      : undefined;

  const closeModels = () => {
    setModelConnectionId(null);
    rememberModelConnection(null);
  };

  const closeForm = () => {
    setForm(null);
    rememberForm(null);
  };

  const openModels = (connection: Connection) => {
    closeForm();
    setModelConnectionId(connection.id);
    rememberModelConnection(connection.id);
  };

  const selectAgent = (next: AgentId) => {
    setAgentId(next);
    rememberAgent(next);
    setView("agents");
    rememberView("agents");
    closeModels();
    closeForm();
  };

  const changeView = (next: ScreenView) => {
    setView(next);
    rememberView(next);
  };

  // `origin` is set only when an agent's page opens the form; the top bar and
  // the library never imply a "current agent".
  const openCreate = (origin?: AgentId, preset?: FormPreset) => {
    closeModels();
    const next: ScreenForm = { kind: "create", origin, preset };
    setForm(next);
    rememberForm(next);
  };

  const openEdit = (connection: Connection, origin?: AgentId, preset?: FormPreset) => {
    closeModels();
    const next: ScreenForm = { kind: "edit", connectionId: connection.id, origin, preset };
    setForm(next);
    rememberForm(next);
  };

  const copyPreset = (connection: Connection, protocol?: Protocol): FormPreset => ({
    protocol,
    name: protocol ? `${connection.name} (${protocolLabel(protocol)})` : tr(`${connection.name} 副本`, `${connection.name} copy`),
    url: connection.url,
    catalogProvider: connection.catalogProvider,
    copyFrom: connection.id,
  });

  // After a form opened from an agent page saves, continue straight to choosing
  // that agent's models on the connection — but only if that agent can use the
  // saved protocol; otherwise the sheet would offer models it cannot save.
  const afterSave = (
    origin: AgentId | undefined,
    connectionId: string | undefined,
    protocol: Protocol,
  ) => {
    if (!origin || !connectionId) return;
    const agent = snapshot?.agents.find((item) => item.id === origin);
    if (!agent?.protocols.includes(protocol)) return;
    setAgentId(origin);
    rememberAgent(origin);
    setView("agents");
    rememberView("agents");
    setModelConnectionId(connectionId);
    rememberModelConnection(connectionId);
  };

  const refreshConnection = (connection: Connection) => {
    void manager.run(
      { type: "refresh", connection: connection.id },
      { key: `refresh:${connection.id}`, errorPrefix: tr("刷新连接失败", "Refreshing the connection failed") },
    );
  };

  const testConnection = (connection: Connection) => {
    void manager.run(
      { type: "testConnection", connection: connection.id },
      { key: `testConnection:${connection.id}`, errorPrefix: tr("测试失败", "Test failed") },
    );
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const ok = await manager.run(
      { type: "deleteConnection", connection: target.id },
      { key: "deleteConnection", errorPrefix: tr("删除连接失败", "Deleting the connection failed") },
    );
    if (!ok) return;
    setDeleteTarget(null);
    if (modelConnectionId === target.id) closeModels();
    if (form?.kind === "edit" && form.connectionId === target.id) closeForm();
  };

  const moveBinding = moveFrom && descriptor && snapshot ? bindingFor(snapshot, descriptor.id, moveFrom.id) : undefined;
  const unbindBinding =
    unbindTarget && descriptor && snapshot ? bindingFor(snapshot, descriptor.id, unbindTarget.id) : undefined;

  const confirmMove = async (to: Connection) => {
    if (!moveFrom || !descriptor) return;
    const ok = await manager.run(
      { type: "moveBinding", agent: descriptor.id, connection: moveFrom.id, to: to.id },
      { key: "moveBinding", errorPrefix: tr("切换连接失败", "Switching the connection failed") },
    );
    if (!ok) return;
    if (modelConnectionId === moveFrom.id) closeModels();
    setMoveFrom(null);
  };

  const confirmUnbind = async () => {
    if (!unbindTarget || !descriptor) return;
    const ok = await manager.run(
      { type: "removeBinding", agent: descriptor.id, connection: unbindTarget.id },
      { key: "removeBinding", errorPrefix: tr("移除失败", "Removing failed") },
    );
    if (!ok) return;
    if (modelConnectionId === unbindTarget.id) closeModels();
    setUnbindTarget(null);
  };

  const body =
    view === "library" || !descriptor ? (
      snapshot ? (
        <ConnectionLibrary
          snapshot={snapshot}
          busy={busy}
          onNew={() => openCreate()}
          onEdit={(connection) => openEdit(connection)}
          onDelete={setDeleteTarget}
          onRefresh={refreshConnection}
          onTest={testConnection}
          onOpenAgent={selectAgent}
        />
      ) : null
    ) : (
      <AgentView
        snapshot={snapshot!}
        descriptor={descriptor}
        busy={busy}
        onManageModels={openModels}
        onEditConnection={(connection) => openEdit(connection)}
        onCreateConnection={() => openCreate(descriptor.id)}
        onAdaptConnection={(connection, mode, protocol) =>
          mode === "switch"
            ? openEdit(connection, descriptor.id, { protocol })
            : openCreate(descriptor.id, copyPreset(connection, protocol))
        }
        onDeleteConnection={setDeleteTarget}
        onRefreshConnection={refreshConnection}
        onTestConnection={testConnection}
        onMoveBinding={setMoveFrom}
        onUnbind={setUnbindTarget}
        onOpenLibrary={() => changeView("library")}
      />
    );

  return (
    <View testID="ppm-screen" style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View
        style={{
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          paddingHorizontal: compact ? 16 : 26,
          paddingTop: compact ? 12 : 16,
          paddingBottom: compact ? 10 : 12,
          gap: 10,
        }}
      >
        <View
          style={{
            flexDirection: compact ? "column" : "row",
            alignItems: compact ? "stretch" : "flex-start",
            gap: compact ? 8 : 12,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, justifyContent: "center" }}>
            <Text style={t.small} numberOfLines={compact ? 2 : 1}>
              {compact
                ? tr("按 Agent 管理连接、模型与限额；过期目录自动刷新。", "Manage connections, models and limits per agent; stale lists refresh automatically.")
                : tr(
                    "先选 Agent，再为它复用连接、选择模型、校准上下文与输出限额。打开页面时自动刷新过期目录。",
                    "Pick an agent, then reuse a connection, choose models and tune context and output limits. Stale model lists refresh when the page opens.",
                  )}
            </Text>
          </View>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: compact ? "flex-start" : "flex-end",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <Btn
              label={compact ? tr("刷新", "Refresh") : tr("刷新过期", "Refresh stale")}
              icon="RefreshCw"
              size={compact ? "sm" : "md"}
              onPress={() => void manager.refreshStale()}
              pending={autoRefreshing}
              disabled={!snapshot}
              testID="ppm-refresh-stale"
            />
            <Btn
              label={compact ? tr("新建", "New") : tr("新建连接", "New connection")}
              variant="primary"
              icon="Plus"
              size={compact ? "sm" : "md"}
              onPress={() => openCreate()}
              disabled={!snapshot}
              testID="ppm-new-connection"
            />
            <ProviderTransferActions manager={manager} />
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <View style={{ flex: compact ? 1 : undefined, minWidth: compact ? 0 : 300, maxWidth: 380 }}>
            <Segmented
              value={view}
              onChange={changeView}
              options={[
                { value: "agents", label: tr("Agent 配置", "Agents"), count: snapshot?.agents.length },
                { value: "library", label: tr("连接库", "Connections"), count: snapshot?.connections.length },
              ]}
              testID="ppm-view-tabs"
            />
          </View>
        </View>

        {autoRefreshError && !autoErrorDismissed ? (
          <Notice
            tone="warning"
            title={tr("自动刷新过期连接失败", "Refreshing stale connections failed")}
            action={
              <View style={{ flexDirection: "row", gap: 4 }}>
                <Btn
                  label={tr("重试", "Retry")}
                  size="sm"
                  variant="ghost"
                  onPress={() => void manager.refreshStale()}
                  pending={autoRefreshing}
                />
                <IconBtn
                  icon="X"
                  label={tr("忽略刷新错误", "Dismiss refresh error")}
                  onPress={() => setAutoErrorDismissed(true)}
                />
              </View>
            }
          >
            {autoRefreshError}
          </Notice>
        ) : null}

        {loadError && snapshot ? (
          <Notice
            tone="danger"
            title={tr("同步最新数据失败", "Syncing the latest data failed")}
            action={<Btn label={tr("重试", "Retry")} size="sm" variant="ghost" onPress={() => void manager.reload()} />}
          >
            {loadError}
          </Notice>
        ) : null}
      </View>

      {loading && !snapshot ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10 }}>
          <Loading />
          <Text style={t.small}>{tr("正在读取供应商配置…", "Loading provider settings…")}</Text>
        </View>
      ) : !snapshot ? (
        <View style={{ flex: 1, padding: 20 }}>
          <Card style={{ padding: 0 }}>
            <EmptyState
              icon="CircleAlert"
              title={tr("无法加载供应商配置", "Cannot load provider settings")}
              description={loadError ?? tr("服务端没有返回数据。", "The server returned no data.")}
              action={
                <Btn
                  label={tr("重新加载", "Reload")}
                  variant="primary"
                  icon="RefreshCw"
                  onPress={() => void manager.reload()}
                />
              }
            />
          </Card>
        </View>
      ) : (
        <View style={{ flex: 1, flexDirection: compact ? "column" : "row" }}>
          {snapshot.agents.length ? (
            <AgentRail
              snapshot={snapshot}
              selected={activeAgentId ?? snapshot.agents[0].id}
              onSelect={selectAgent}
            />
          ) : null}
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{
              padding: compact ? 16 : 24,
              paddingBottom: 40,
            }}
            keyboardShouldPersistTaps="handled"
          >
            <View style={{ width: "100%", maxWidth: 1040, alignSelf: "center" }}>
              {snapshot.agents.length === 0 ? (
                <NoAgents snapshot={snapshot} />
              ) : view === "agents" && !descriptor ? (
                <NoAgents snapshot={snapshot} />
              ) : (
                body
              )}
            </View>
          </ScrollView>
        </View>
      )}

      {snapshot && descriptor && modelConnection ? (
        <ModelSheet
          open
          agent={descriptor}
          connection={modelConnection}
          binding={modelBinding}
          snapshot={snapshot}
          busy={busy}
          onClose={closeModels}
          onEditConnection={(connection) => openEdit(connection)}
          run={manager.run}
          reload={manager.reload}
        />
      ) : null}

      <ConnectionForm
        open={formActive && Boolean(snapshot)}
        connection={formConnection}
        agents={snapshot?.agents ?? []}
        bindings={snapshot?.bindings ?? []}
        connections={snapshot?.connections ?? []}
        origin={formOrigin && formOrigin.protocols.length > 0 ? formOrigin : undefined}
        preset={form?.preset}
        onClose={closeForm}
        onSaved={(connectionId, protocol) => afterSave(form?.origin, connectionId, protocol)}
        onCopy={(connection) => openCreate(form?.origin, copyPreset(connection))}
        run={manager.run}
        busy={busy === "saveConnection"}
      />

      {snapshot && descriptor && moveFrom && moveBinding ? (
        <MoveBindingSheet
          snapshot={snapshot}
          agent={descriptor}
          from={moveFrom}
          binding={moveBinding}
          pending={busy === "moveBinding"}
          onMove={(to) => void confirmMove(to)}
          onClose={() => setMoveFrom(null)}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(unbindTarget && unbindBinding && descriptor)}
        title={tr("从此 Agent 移除连接？", "Remove the connection from this agent?")}
        description={
          unbindTarget && unbindBinding && descriptor
            ? tr(
                `将从 ${descriptor.label} 移除 ${unbindTarget.name}，并删除 Paseo provider ${providerIdFor(descriptor.id, unbindTarget.slug)}；引用它的 Profile 会失效。连接本身和其他 Agent 不受影响。如果只想暂时不用，可以取消全部模型（Provider 停用但保留 ID），或切换到其他连接。`,
                `${unbindTarget.name} is removed from ${descriptor.label} and the Paseo provider ${providerIdFor(descriptor.id, unbindTarget.slug)} is deleted; profiles that reference it stop working. The connection and other agents are not affected. To pause it instead, clear its models (the provider is switched off and keeps its ID), or switch to another connection.`,
              )
            : ""
        }
        confirmLabel={tr("移除", "Remove")}
        pending={busy === "removeBinding"}
        onConfirm={() => void confirmUnbind()}
        onCancel={() => setUnbindTarget(null)}
        testID="ppm-unbind-connection"
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={tr("删除连接？", "Delete the connection?")}
        description={
          deleteTarget
            ? (() => {
                const using = snapshot ? agentsUsing(snapshot, deleteTarget.id).length : 0;
                return tr(
                  `将永久删除 ${deleteTarget.name} 及其密钥。${
                    using ? `这会同时从 ${using} 个 Agent 移除该连接和模型选择，并删除对应的 Paseo provider，引用它们的 Profile 会失效。若要让这些 Profile 继续可用，请先在 Agent 页面把这些 Agent 切换到其他连接，Profile 会跟着改用新 ID。` : "当前没有 Agent 使用它。"
                  }此操作无法撤销。`,
                  `${deleteTarget.name} and its key will be deleted permanently. ${
                    using
                      ? `It is also removed from ${using} ${using === 1 ? "agent" : "agents"}, with their model selection, and their Paseo providers are deleted; profiles that reference them stop working. To keep those profiles working, switch the agents to another connection first; the profiles move to the new IDs.`
                      : "No agent uses it."
                  } This cannot be undone.`,
                );
              })()
            : ""
        }
        confirmLabel={tr("删除连接", "Delete connection")}
        pending={busy === "deleteConnection"}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
        testID="ppm-delete-connection"
      />
    </View>
  );
}

function NoAgents({ snapshot }: { snapshot: Snapshot }) {
  const { tr } = useTr();
  return (
    <Card style={{ padding: 0 }}>
      <EmptyState
        icon="Bot"
        title={tr("服务端没有返回 Agent", "The server returned no agents")}
        description={tr(
          `当前快照包含 ${snapshot.connections.length} 个连接，但没有任何 Agent 描述。请刷新或检查插件服务端。`,
          `The snapshot has ${count(snapshot.connections.length, "connection", "connections")} but no agent descriptions. Refresh or check the plugin server.`,
        )}
      />
    </Card>
  );
}
