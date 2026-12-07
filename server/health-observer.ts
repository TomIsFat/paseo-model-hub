import type { PluginServerContext, PluginHookPayload } from "@getpaseo/plugin/server";
import { join } from "node:path";
import { z } from "zod";
import { agentIds } from "../shared/contracts";
import { healthKey, type HealthSample } from "../shared/health";
import { providerIdFor } from "../shared/providerId";
import { pickerModelId } from "./adapter-common";
import { connectionSlug } from "./slug";
import { HealthMeter, failureCategory } from "./health-meter";
import { ResponseErrorDetector } from "./response-error";
import { HealthFeed } from "./health-feed";
import { HealthStore, digest, readBoundedJson, type HealthTarget } from "./health-store";
import type { PaseoApi } from "./types";

const MAX_ACTIVE = 128;
const MAX_TURN_MS = 24 * 60 * 60 * 1000;
const READ_TIMEOUT_MS = 5000;
// Only the manager's own persisted catalog, never a vendor catalog request.
const catalogSchema = z.object({
  version: z.literal(3),
  connections: z.array(z.object({
    id: z.string(), name: z.string(), url: z.string(), protocol: z.string(), key: z.string(),
    models: z.array(z.object({ id: z.string(), listed: z.boolean() })),
  })),
  bindings: z.array(z.object({ agent: z.enum(agentIds), connection: z.string(), selected: z.array(z.string()) })),
});

export function targetsFromCatalog(raw: unknown): HealthTarget[] {
  const state = catalogSchema.parse(raw);
  const connections = new Map(state.connections.map((c) => [c.id, c]));
  const result: HealthTarget[] = [];
  for (const binding of state.bindings) {
    const conn = connections.get(binding.connection);
    if (!conn) continue;
    const provider = providerIdFor(binding.agent, connectionSlug(conn.name));
    const fingerprint = digest([conn.id, conn.url, conn.protocol, conn.key]);
    const present = new Set(conn.models.filter((m) => m.listed).map((m) => m.id));
    for (const model of new Set(binding.selected)) {
      if (present.has(model)) result.push({ provider, model, fingerprint, runtimeModel: pickerModelId(binding.agent, model) });
    }
  }
  return result;
}

type Before = PluginHookPayload<"agent.turn.before">;
type After = PluginHookPayload<"agent.turn.after">;
type Handle = ReturnType<PaseoApi["agents"]["ref"]>;
type Stream = Parameters<Parameters<Handle["timeline"]["subscribe"]>[0]>[0];
interface Active {
  provider: string;
  turnId: string;
  id: string;
  at: number;
  meter: HealthMeter;
  responseError: ResponseErrorDetector;
  target?: HealthTarget;
  modelChanged: boolean;
  finishing?: boolean;
  handle?: Handle;
  release?: () => void;
  resolve: Promise<void>;
}

async function within<T>(work: Promise<T>, ms = READ_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Observation timed out")), ms);
      timer.unref();
    })]);
  } finally { clearTimeout(timer); }
}

/** Notification hooks plus live subscriptions for active managed turns only.
 * No send/run/reload/patch, history refetch, process wrapping, or vendor requests. */
export class HealthObserver {
  readonly store: HealthStore;
  readonly ready: Promise<void>;
  private targets = new Map<string, HealthTarget>();
  private active = new Map<string, Active>();
  private finishing = new Set<Active>();
  private closed = false;
  private syncing?: Promise<void>;
  private lastSync = 0;
  private lastConfigSync = 0;
  private catalogAvailable = true;
  private sweep: ReturnType<typeof setInterval>;
  private removers: Array<() => void> = [];
  readonly feed = new HealthFeed(() => this.snapshot());

  constructor(readonly root: string) {
    this.store = new HealthStore(root, () => this.feed.changed());
    this.ready = this.store.load().then(() => this.sync());
    this.sweep = setInterval(() => {
      for (const [agent, active] of this.active) {
        if (Date.now() - active.at > MAX_TURN_MS) this.interrupt(agent);
      }
    }, 60_000);
    this.sweep.unref();
  }

  sync(paseo?: PaseoApi, force = false): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.syncing) return this.syncing.then(() => force ? this.sync(paseo, true) : undefined);
    if (!force && Date.now() - this.lastSync < 1000 && (!paseo || Date.now() - this.lastConfigSync < 1000)) return Promise.resolve();
    this.syncing = (async () => {
      const wasAvailable = this.catalogAvailable;
      try {
        let targets: HealthTarget[];
        try { targets = targetsFromCatalog(await readBoundedJson(join(this.root, "state.json"))); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") targets = [];
          else throw error;
        }
        if (paseo) {
          const { config } = await within(paseo.config.get());
          // A successful local config read is authoritative; a failed read is not deletion.
          targets = targets.filter((t) => {
            const entry = config.providers[t.provider];
            return entry && (!Array.isArray(entry.models) || entry.models.some((m: unknown) =>
              typeof m === "object" && m !== null && "id" in m && m.id === t.runtimeModel));
          });
        }
        if (this.closed) return;
        this.targets = new Map(targets.map((t) => [healthKey(t.provider, t.runtimeModel), t]));
        this.store.reconcile(targets);
        for (const [agent, active] of this.active) {
          if (active.target && this.targets.get(healthKey(active.provider, active.target.runtimeModel))?.fingerprint !== active.target.fingerprint)
            this.interrupt(agent);
        }
        for (const active of this.finishing) {
          if (active.target && this.targets.get(healthKey(active.provider, active.target.runtimeModel))?.fingerprint !== active.target.fingerprint) {
            active.modelChanged = true;
            this.feed.changed();
          }
        }
        this.catalogAvailable = true;
        this.lastSync = Date.now();
        if (paseo) this.lastConfigSync = this.lastSync;
      } catch {
        this.catalogAvailable = false;
      } finally {
        if (wasAvailable !== this.catalogAvailable) this.feed.changed();
      }
    })().finally(() => { this.syncing = undefined; });
    return this.syncing;
  }

  snapshot() {
    const snapshot = this.store.snapshot();
    const counts = new Map<string, { provider: string; model: string; count: number }>();
    for (const active of [...this.active.values(), ...this.finishing]) {
      if (!active.target || active.modelChanged) continue;
      const { provider, model } = active.target;
      const key = healthKey(provider, model);
      const row = counts.get(key) ?? { provider, model, count: 0 };
      row.count++;
      counts.set(key, row);
    }
    return { ...snapshot, available: snapshot.available && this.catalogAvailable, active: [...counts.values()] };
  }

  register(server: PluginServerContext) {
    this.removers.push(
      server.addHook("agent.turn.before", async (event, { paseo }) => { await this.before(event, paseo); }),
      server.addHook("agent.turn.after", async (event, { paseo }) => { await this.after(event, paseo); }),
      server.addHook("agent.close.after", async ({ agent }) => { this.interrupt(agent.id); }),
      server.addHook("agent.archive.after", async ({ agent }) => { this.interrupt(agent.id); }),
    );
  }

  async before(event: Before, paseo: PaseoApi) {
    if (this.closed || !event.turnId || !/^p?pm-/.test(event.agent.provider)) return;
    const old = this.active.get(event.agent.id);
    if (old?.turnId === event.turnId) return;
    if (old) this.interrupt(event.agent.id);
    if (this.active.size + this.finishing.size >= MAX_ACTIVE) return;
    const at = Date.now();
    const active: Active = {
      provider: event.agent.provider, turnId: event.turnId,
      id: digest([event.agent.id, event.turnId]), at, meter: new HealthMeter(at),
      responseError: new ResponseErrorDetector(/^p?pm-antigravity-/.test(event.agent.provider)),
      modelChanged: false, resolve: Promise.resolve(),
    };
    this.active.set(event.agent.id, active);
    // Attach immediately. The hook timestamp and first text receipt are local observations,
    // not upstream HTTP timestamps; buffered or already-started output cannot be reconstructed.
    try {
      const ref = paseo.agents.ref(event.agent.id);
      active.handle = ref;
      const subscription = ref.timeline.subscribe((update) => this.observe(active, update));
      active.release = () => { subscription(); };
      void subscription.ready.catch(() => active.meter.invalidate());
      active.resolve = (async () => {
        await this.ready;
        await this.sync(paseo);
        if (this.closed || (!active.finishing && this.active.get(event.agent.id) !== active)) return;
        const result = await within(ref.refresh());
        if (this.closed || (!active.finishing && this.active.get(event.agent.id) !== active)) return;
        const agent = result?.agent;
        // Never substitute a provider default when the actual model is unknown.
        if (!agent?.model || agent.provider !== active.provider) return;
        if (agent.activeTurn && agent.activeTurn.turnId !== active.turnId) return;
        active.target = this.targets.get(healthKey(active.provider, agent.model));
        if (active.target) this.feed.changed();
      })().catch(() => { active.meter.invalidate(); });
      await active.resolve;
    } catch { active.meter.invalidate(); }
  }

  private observe(active: Active, update: Stream) {
    if (this.closed) return;
    const event = update.event;
    if (event.type === "replacement" || event.type === "subscription_restored" || event.type === "error") {
      active.meter.invalidate();
      return;
    }
    if ("turnId" in event && event.turnId && event.turnId !== active.turnId) return;
    if (event.type === "timeline") {
      // Unattributed chunks must not poison another turn's metrics.
      if (event.turnId !== active.turnId) { active.meter.invalidate(); return; }
      if (event.item.type === "assistant_message") {
        active.responseError.text(event.item.text, event.item.messageId);
        active.meter.text(event.item.text, Date.now(), event.item.messageId);
      } else {
        if (event.item.type === "reasoning" || event.item.type === "tool_call") active.responseError.boundary();
        if (event.item.type === "reasoning" && event.item.text.trim())
          active.meter.response("reasoning", Date.now());
        else if (event.item.type === "tool_call") {
          const at = Date.now();
          if (event.item.status === "running") active.meter.response("tool", at);
          // Completed-only tools can be notifications/messages. They are neither
          // the model's first response nor evidence that all timing was lost.
          active.meter.pause("tool", event.item.callId, event.item.status === "running", at);
        }
      }
    } else if (event.type === "permission_requested") {
      active.meter.pause("permission", event.request.id, true, Date.now());
    } else if (event.type === "permission_resolved") {
      active.meter.pause("permission", event.requestId, false, Date.now());
    }
  }

  async after(event: After, paseo: PaseoApi) {
    const active = this.active.get(event.agent.id);
    if (!active || event.turnId !== active.turnId) return;
    // Mark completion before awaiting identity/config reads, so a follow-up can start independently.
    active.finishing = true;
    this.active.delete(event.agent.id);
    this.finishing.add(active);
    active.release?.();
    active.release = undefined;
    const at = Date.now();
    try {
      await active.resolve;
      await this.sync(paseo);
      if (this.closed || !active.target || active.modelChanged) return;
      // Check the identity again: a model switch during this turn is ambiguous.
      const end = active.handle ? await within(active.handle.refresh()) : null;
      if (!end || end.agent.provider !== active.provider || end.agent.model !== active.target.runtimeModel) return;
      if (end.agent.activeTurn && end.agent.activeTurn.turnId !== active.turnId) return;
      const responseError = event.outcome.kind === "completed" && active.responseError.detected;
      const sample: HealthSample = {
        id: active.id, at, outcome: responseError ? "failed" : event.outcome.kind,
        ...(event.outcome.kind === "completed" && !responseError ? active.meter.metrics(at) : {}),
        ...(responseError ? { failure: "other" as const, failureSource: "response_error" as const } : {}),
        ...(event.outcome.kind === "failed" ? { failure: failureCategory(event.outcome.error.message) } : {}),
      };
      if (!this.closed && !active.modelChanged) this.store.record(active.target, sample);
    } catch { /* Identity is unknown; do not assign a failure to a guessed model. */ }
    finally { this.finishing.delete(active); this.feed.changed(); }
  }

  private interrupt(agent: string) {
    const active = this.active.get(agent);
    if (!active) return;
    this.active.delete(agent);
    active.release?.();
    if (active.target && !active.modelChanged)
      this.store.record(active.target, { id: active.id, at: Date.now(), outcome: "interrupted" });
    this.feed.changed();
  }

  async dispose() {
    this.closed = true;
    this.feed.dispose();
    clearInterval(this.sweep);
    for (const remove of this.removers) remove();
    for (const agent of this.active.keys()) this.interrupt(agent);
    await this.store.dispose();
  }
}
