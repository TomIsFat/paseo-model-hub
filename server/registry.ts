import type { PaseoApi } from "./types";
import type { ProviderPatch } from "./types";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Binding } from "../shared/contracts";
import { buildProvider } from "./adapters";
import { codexBundledCatalog } from "./codex-catalog";
import { GATEWAY_KEY_ENV } from "./adapter-common";
import { fxProvider } from "./fx";
import { agents } from "./agents";
import { findConnection, providerIdOf, resolvedModels, type State } from "./state";
import { L } from "./i18n";
import { legacyProviderId } from "../shared/providerId";

/** Unreferenced generation directories are kept briefly for running sessions. */
const GENERATION_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** How many Paseo agent profiles a prepared patch moves to a new provider id. */
const profileMoves = new WeakMap<object, number>();
export const movedProfiles = (patch: object | null) => (patch && profileMoves.get(patch)) ?? 0;

const hashOf = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Bumped when an adapter's output changes in a way existing providers must pick
 * up even though their inputs did not change. Only listed agents regenerate.
 * v2 (all listed): the CLI's real config/home is no longer replaced —
 * claude without CLAUDE_CONFIG_DIR, codex through `-c` instead of CODEX_HOME,
 * pi/omp through a `-e` extension instead of a private agent dir, opencode
 * without private XDG roots, antigravity sharing ~/.gemini.
 * v3: codex publishes per-model thinkingOptions and per-connection alias/effort
 * overrides; opencode stores config & key in private files injected at session open.
 * v4: codex automatically maps route-prefixed bundled model IDs.
 */
const GENERATOR_VERSIONS: Partial<Record<Binding["agent"], number>> = {
  claude: 2,
  codex: 4,
  pi: 2,
  omp: 2,
  opencode: 3,
  antigravity: 3,
};

interface Planned {
  binding: Binding;
  fingerprint: string;
  /**
   * A binding without selected models keeps its provider switched off instead
   * of removing it, so Paseo profiles that reference the id don't lose it.
   */
  enabled: boolean;
}

/**
 * `fingerprint` covers everything a generated config depends on. It is stored
 * in the provider env as PPM_FINGERPRINT, so a later generator change can be
 * detected against what is actually deployed.
 */
function plan(state: State, options: { lenient?: boolean; codexSalt?: string } = {}) {
  const aliases = new Map<string, Planned>();
  for (const binding of state.bindings) {
    if (!binding.selected.length) {
      if (state.connections.some((connection) => connection.id === binding.connection))
        aliases.set(providerIdOf(state, binding), { binding, fingerprint: "disabled", enabled: false });
      continue;
    }
    try {
      const conn = findConnection(state, binding.connection);
      const agent = agents.find((item) => item.id === binding.agent)!;
      if (!agent.protocols.includes(conn.protocol))
        throw new Error(
          L(
            `${agent.label} 无法使用此网关协议，请先取消该连接上的模型选择。`,
            `${agent.label} cannot use this gateway protocol. Clear its model selection on this connection first.`,
          ),
        );
      const models = resolvedModels(state, binding);
      // The generated Codex catalog starts from the installed Codex's built-in
      // one; a Codex upgrade must regenerate it.
      const salt = binding.agent === "codex" && options.codexSalt ? [options.codexSalt] : [];
      const version = GENERATOR_VERSIONS[binding.agent];
      if (version) salt.push(`generator-${version}`);
      aliases.set(providerIdOf(state, binding), {
        binding,
        fingerprint: hashOf([conn.name, conn.url, conn.protocol, conn.key, models, ...salt]),
        enabled: true,
      });
    } catch (error) {
      // The committed state is only planned to know what is deployed. If it no
      // longer validates (an older rule set), it must not block the action that
      // repairs it: the alias is treated as existing but out of date.
      if (!options.lenient || !state.connections.some((connection) => connection.id === binding.connection)) {
        if (!options.lenient) throw error;
        continue;
      }
      aliases.set(providerIdOf(state, binding), { binding, fingerprint: "invalid", enabled: true });
    }
  }
  return aliases;
}

export async function preparePatch(
  root: string,
  current: State,
  next: State,
  paseo: PaseoApi,
) {
  const codex = next.bindings.some((b) => b.agent === "codex" && b.selected.length)
    ? await codexBundledCatalog()
    : undefined;
  const codexSalt = codex ? hashOf(codex) : undefined;
  const previous = plan(current, { lenient: true, codexSalt });
  const wanted = plan(next, { codexSalt });
  const { config } = await paseo.config.get();
  const removeProviders = new Set(
    [...previous.keys()].filter((id) => !wanted.has(id)),
  );
  // A crash between applying a config patch and writing state can leave an
  // alias owned by this plugin with no binding. Remove those orphans on the
  // next action too, not only the aliases this action itself drops.
  for (const [id, entry] of Object.entries(config.providers ?? {})) {
    const env = entry?.env as Record<string, string> | undefined;
    if (env?.PPM_OWNER === next.owner && !wanted.has(id)) removeProviders.add(id);
  }
  // A provider config can disappear (or lose its generated directory) while the
  // plugin state still has the binding. Regenerate it instead of trusting the
  // fingerprint alone.
  const broken = new Set<string>();
  for (const [id, { enabled }] of wanted) {
    if (!enabled) continue;
    const entry = config.providers[id];
    if (!entry) {
      broken.add(id);
      continue;
    }
    const generation = (entry.env as Record<string, string> | undefined)
      ?.PPM_GENERATION;
    if (!generation) continue;
    try {
      const openCodeConfig = (entry.env as Record<string, string>).PPM_OPENCODE_CONFIG;
      if (openCodeConfig) {
        await Promise.all([stat(openCodeConfig), stat(join(generation, "gateway.key"))]);
      } else {
        await stat(generation);
      }
    } catch {
      broken.add(id);
    }
  }
  // Compare against what is deployed, not against a fingerprint recomputed from
  // the committed state: a recomputation uses today's generator on both sides
  // and can never notice that a config was written by an older generator.
  // Switching a provider off keeps its last generated config; one that was
  // never deployed has nothing to keep.
  const disable = [...wanted]
    .filter(([id, value]) => !value.enabled && config.providers[id] && config.providers[id].enabled !== false)
    .map(([id]) => id);
  const changed = [...wanted].filter(([id, value]) => {
    if (!value.enabled) return false;
    if (broken.has(id)) return true;
    if (config.providers[id]?.enabled === false) return true;
    const env = config.providers[id]?.env as Record<string, string> | undefined;
    // Providers generated before PPM_FINGERPRINT existed used the same formula.
    const deployed = env?.PPM_FINGERPRINT || previous.get(id)?.fingerprint;
    return deployed !== value.fingerprint;
  });
  // Provider ids replaced in this action (old → new): renamed connections
  // from the diff, plus moves and the version-3 migration recorded by the action.
  const renamed: Record<string, string> = { ...next.renamed };
  delete next.renamed;
  for (const binding of next.bindings) {
    const before = current.bindings.some((b) => b.agent === binding.agent && b.connection === binding.connection);
    if (!before || !current.connections.some((c) => c.id === binding.connection)) continue;
    const [from, to] = [providerIdOf(current, binding), providerIdOf(next, binding)];
    if (from !== to) renamed[from] = to;
  }
  // Ids generated before the "pm-" prefix (ppm-<agent>-<slug>) move the same way.
  for (const id of wanted.keys()) {
    const legacy = legacyProviderId(id);
    const legacyEnv = config.providers[legacy]?.env as Record<string, string> | undefined;
    if (!Object.hasOwn(renamed, legacy) && legacyEnv?.PPM_OWNER === next.owner) renamed[legacy] = id;
  }
  const resolveRenamed = (provider: string) => {
    let id = provider;
    const seen = new Set<string>([id]);
    while (Object.hasOwn(renamed, id)) {
      const nextId = renamed[id];
      if (seen.has(nextId)) break;
      seen.add(nextId);
      id = nextId;
    }
    return id === provider ? undefined : id;
  };
  // A switched-off provider keeps its last config under the new id, so its
  // profiles still find it.
  const carried = new Map<string, string>();
  for (const from of Object.keys(renamed)) {
    const to = resolveRenamed(from);
    if (!to) continue;
    const plan = wanted.get(to);
    const source = config.providers[from];
    const env = source?.env as Record<string, string> | undefined;
    if (plan && !plan.enabled && !config.providers[to] && env?.PPM_OWNER === next.owner) carried.set(to, from);
  }
  // References to a replaced id move to its replacement in the same patch that
  // creates it, so nothing points at a missing provider. Only `provider` changes.
  const isOwned = (id: string) =>
    (config.providers[id]?.env as Record<string, string> | undefined)?.PPM_OWNER === next.owner;
  const exists = (id: string) => wanted.get(id)?.enabled || isOwned(id) || carried.has(id);
  const target = (provider: string) => {
    const id = resolveRenamed(provider);
    return id && wanted.has(id) && exists(id) ? id : undefined;
  };
  const moved = (config.agentProfiles ?? []).filter((profile) => target(profile.provider)).length;
  const agentProfiles: ProviderPatch["agentProfiles"] = moved
    ? config.agentProfiles!.map((profile) => {
        const id = target(profile.provider);
        return id ? { ...profile, provider: id } : profile;
      })
    : undefined;
  const generation = config.metadataGeneration;
  const metadataGeneration: ProviderPatch["metadataGeneration"] = generation?.providers?.some((entry) => target(entry.provider))
    ? {
        ...generation,
        providers: generation.providers.map((entry) => {
          const id = target(entry.provider);
          return id ? { ...entry, provider: id } : entry;
        }),
      }
    : undefined;
  if (!removeProviders.size && !changed.length && !disable.length && !carried.size && !agentProfiles && !metadataGeneration)
    return null;
  for (const alias of [
    ...removeProviders,
    ...wanted.keys(),
  ]) {
    const entry = config.providers[alias];
    const env = entry?.env as Record<string, string> | undefined;
    if (entry && env?.PPM_OWNER !== next.owner)
      throw new Error(
        L("同名 Paseo provider 已存在，无法覆盖其他配置。", "A Paseo provider with the same name exists and is not managed by this plugin."),
      );
  }
  const providers: NonNullable<ProviderPatch["providers"]> = {};
  // The whole entry is written back: Paseo deep-merges it, and a full entry
  // stays correct even where a patch would replace it.
  for (const id of disable) providers[id] = { ...config.providers[id], enabled: false };
  for (const [id, from] of carried) providers[id] = { ...config.providers[from], enabled: false };
  const dirs: string[] = [];
  try {
    for (const [id, { binding }] of changed) {
      const conn = findConnection(next, binding.connection);
      const models = resolvedModels(next, binding);
      const base = join(root, "generated", id);
      await mkdir(base, { recursive: true, mode: 0o700 });
      const dir = await mkdtemp(join(base, "config-"));
      dirs.push(dir);
      if (binding.agent === "hoplite")
        throw new Error(L("Hoplite 仅提供云项目的原生模型。", "Hoplite only offers the native models of its cloud project."));
      const settings =
        binding.agent === "fx"
          ? await fxProvider(conn, models, dir)
          : await buildProvider(binding.agent, conn, models, dir, {
              ...(binding.agent === "codex" && codex ? { codexCatalog: codex } : {}),
            });
      providers[id] = {
        ...settings,
        enabled: true,
        label: `${agents.find((a) => a.id === binding.agent)!.label} · ${conn.name}`,
        // Paseo deep-merges provider entries, so a removed key must be written as
        // an empty value instead of disappearing from the patch.
        env: {
          ...settings.env,
          [GATEWAY_KEY_ENV]: settings.env[GATEWAY_KEY_ENV] ?? "",
          PPM_OWNER: next.owner,
          PPM_GENERATION: dir,
          PPM_FINGERPRINT: wanted.get(id)!.fingerprint,
        },
      };
    }
  } catch (error) {
    await Promise.all(
      dirs.map((dir) => rm(dir, { recursive: true, force: true })),
    );
    throw error;
  }
  const patch = {
    providers,
    removeProviders: [...removeProviders],
    ...(agentProfiles ? { agentProfiles } : {}),
    ...(metadataGeneration ? { metadataGeneration } : {}),
  };
  profileMoves.set(patch, moved);
  return patch;
}

/**
 * Remove generated config directories no provider points at anymore. A provider
 * change leaves its old directory behind until every session started from it has
 * had time to finish, so keep recent ones even when unreferenced.
 */
export async function pruneGenerations(root: string, paseo: PaseoApi) {
  const { config } = await paseo.config.get();
  const referenced = new Set<string>();
  for (const provider of Object.values(config.providers ?? {})) {
    const env = provider?.env as Record<string, string> | undefined;
    if (env?.PPM_GENERATION) referenced.add(env.PPM_GENERATION);
  }
  const generated = join(root, "generated");
  let aliases: string[];
  try {
    aliases = await readdir(generated);
  } catch {
    return;
  }
  const cutoff = Date.now() - GENERATION_GRACE_MS;
  for (const alias of aliases) {
    const directory = join(generated, alias);
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch {
      continue;
    }
    let kept = 0;
    for (const entry of entries) {
      const target = join(directory, entry);
      if (referenced.has(target)) {
        kept += 1;
        continue;
      }
      try {
        if ((await stat(target)).mtimeMs < cutoff)
          await rm(target, { recursive: true, force: true });
        else kept += 1;
      } catch {
        kept += 1;
      }
    }
    if (kept === 0) await rm(directory, { recursive: true, force: true });
  }
}
