# Model Hub

Model Hub extends [Providers Manager by LucasLan666666](https://github.com/LucasLan666666/paseo-providers-manager) with recent-performance model selection and clipboard import/export.

Open Model Hub from the Paseo sidebar: pick an agent, add or reuse a gateway connection, and choose which models appear in the new-session picker. Each model's context window, max output and capabilities (reasoning, image input, tool calls) are stored on the connection and shared by every agent that uses it; the model selection and default model belong to each agent. Changing a shared connection's URL or key updates every configuration that uses it.

Requires Paseo 0.17.4 or a later compatible version, with each agent's CLI installed on the daemon host. The manager shows how each agent connects:

- **Claude Code**: Anthropic Messages gateway. Limits are written only for models Claude Code doesn't know, or for manual values.
- **Codex**: OpenAI Responses gateway. Models in Codex's built-in table keep their limits and reasoning effort options. For gateway aliases, Model Hub matches the exact model name after the last slash, for example auto/gpt-6.3-astra uses the bundled gpt-6.3-astra reasoning options, and preserves the full gateway ID. Manual mapping and per-connection effort limits remain available.
- **GitHub Copilot**: Chat Completions, Responses or Anthropic Messages gateway, through the Copilot CLI's providers file.
- **OpenCode**: Chat Completions, Responses or Anthropic Messages gateway, with per-model context window, max output and capabilities stored in private files and injected when opening a session so multiple gateways stay isolated.
- **Pi / Oh My Pi**: Chat Completions, Responses or Anthropic Messages gateway, with per-model context window, max output and capabilities.
- **Antigravity**: Gemini-compatible gateway plus native agy ACP sessions. agy's ACP model picker only accepts its built-in names (for example `gemini-4-argon` or `gemini-3.1-pro`, optionally with `-low/-medium/-high/-xhigh`); gateway models are mapped onto them. Choose the thinking level in Paseo for the selected model.
- **fx**: Chat Completions, Responses or Anthropic Messages gateway, written to fx's `settings.json`.
- **Muse Code / Hoplite**: no verifiable custom inference gateway; only their own account model lists can be checked and used.

OpenAI-compatible gateway URLs are used exactly as entered; the plugin never adds `/v1` to them. Anthropic and Gemini gateways accept either the host root or a versioned base, and their own API path (`/v1/messages`, `/v1beta/models`) is added as their clients expect.

## Model selection and recent performance

The composer's Available models action ranks enabled models across gateways for a new conversation. Existing conversations can select models from their current provider. It retains at most the last 10 observed turns per managed model, showing success/failure, first response, text flow or whole-reply efficiency. These measurements reflect locally observed events, not standardized token throughput or future availability. The observer stores metrics and hashed turn identifiers, not conversation text; it sends no probe requests. See the repository's model history documentation for the definitions.

Only one manager may be enabled on a host: Model Hub shares its data directory and generated provider IDs with the upstream Providers Manager and the earlier local history extension. Disable the other manager before enabling this one. Updating the plugin updates code; it does not synchronize keys or settings between hosts.

## Clipboard import and export

The manager's **Export providers** and **Import providers** buttons list providers by connection, with every row selected initially. Toggle individual rows or use Select all / Deselect all.

- **Export**: choose connections and click Copy selected to copy JSON directly to this device's clipboard. The bundle includes URLs, protocols, **API keys in plain text**, model catalogs and manual settings, plus each agent's selected and default models.
- **Import**: the dialog tries to read the clipboard, then previews the providers before Import selected. If direct clipboard reading is unavailable, paste into the field using the OS Paste action or Ctrl+V / Cmd+V and click Read provider list. Only version 1 JSON exported by this plugin is accepted.
- Import matches the provider identity derived from the connection name. Matching IDs overwrite the URL, protocol, API key, model catalog, manual settings and the complete set of agent model selections/defaults, removing old settings or bindings omitted from the bundle. Unknown IDs are added. Existing internal connection UUIDs are retained, so repeated imports do not create copies; older version 1 exports remain compatible. Duplicate IDs within the selected batch are rejected: select one entry per ID. The batch is validated and committed together; failure preserves the previous configuration.
- Bundles omit conversation history, health statistics, sessions, agent profiles and machine-specific generated paths. Import regenerates agent provider configurations locally without immediately requesting the gateway; transferred model catalogs can be refreshed normally afterward.
- Treat the clipboard bundle as a credential. If copying fails, the dialog offers text for manual copying. Each batch supports up to 1000 connections and 10 MB of text.

## Context window and max output

When a connection is saved or refreshed, the plugin reads the gateway's model list and matches each model by name on [models.dev](https://models.dev), preferring the vendor's own entry:

- Exact matches are used directly, with their source shown.
- Guesses from related models, unpublished output limits and values found only in third-party catalogs are marked “to confirm”; adopt them one by one or all at once.
- OpenAI models default to the 272K price tier; the full window can be chosen per model.
- Embedding, reranking, image and other non-chat models are greyed out and cannot be selected.
- Models no source knows use the connection's fallback (128K / 16K by default).

Manual values win; when an online value changes later, you can compare both and choose. An automatic max output never reaches the context window.

## Provider IDs

Each enabled agent + connection pair is one Paseo provider with the ID `pm-<agent>-<connection name>`, for example `pm-claude-tokenapi-claude`. The name is turned into lowercase ASCII, with Chinese written as pinyin (`TokenAPI-国模` → `tokenapi-guomo`), so connection names must differ from each other. The ID is shown on the connection card and can be copied.

- Renaming a connection, or moving an agent to another gateway with "Switch connection" on the card, changes the ID to match the new name. Agent profiles that use the old ID move to the new one in the same config write.
- Clearing all models only switches the provider off; it keeps its ID and comes back when you select models again.
- "Remove from this agent" or deleting the connection deletes the provider.
- Only agent profiles are rewritten. Session records, schedules, and IDs written in your own scripts or prompts are not; after an ID changes, resuming an older session reports the provider as unavailable.

Upgrading from an earlier version replaces the old IDs, which end in the connection UUID or start with `ppm-`, the same way, and moves agent profiles with them.

## Testing

“Test all models” re-reads the model list and checks the values the generated configuration will use. It sends no inference requests and uses no tokens. “Send test requests” in the model sheet sends one tiny request to each selected chat model and shows the result on each model.

## Language

Under Settings → Plugins → Model Hub, choose “Follow Paseo”, “简体中文” or “English”. The choice is stored on the current device.

## Data and security

Connection keys are stored in plain text in the restricted data directory `$PASEO_HOME/plugin-data/paseo-providers-manager/` on the daemon host, and each CLI's launch configuration may also contain the key in Paseo's config or in generated local files. Normal lists and editing forms do not return saved keys; explicit export sends the selected connections' keys to the client for copying to the clipboard. A gateway receives model-list requests, test requests and the model requests of the agents you enable; a copied connection reuses the original key only for the same host and port. models.dev requests go out without credentials. Each enabled combination becomes its own Paseo provider, named after the agent and connection; generated directories are kept for a while after a change so running sessions keep their configuration, then the plugin cleans them up.
