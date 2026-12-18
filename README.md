# Model Hub

[简体中文](README.zh-CN.md) · [Upstream project](https://github.com/LucasLan666666/paseo-providers-manager) · [MIT license](LICENSE)

Manage AI gateway connections, model settings, recent model performance and clipboard transfers in Paseo.

Model Hub is a fork of **Providers Manager by LucasLan666666**, based on upstream commit `486edec`. The original author built the shared connection management and agent adapters. This fork adds passive model observations, a ranked composer picker, batch clipboard transfers with overwrite-on-match, and interface adaptations. It is maintained by [TomIsFat](https://github.com/TomIsFat) for personal use and is not an official upstream release. The original copyright and MIT license are retained.

## Install and update

Requires Paseo **0.17.4 or later compatible versions** on the host and app, with plugins enabled and the coding-agent CLIs you use already installed. Verification was performed with Paseo 0.19.1 on Linux and the web app; native iOS/Android has not been tested on physical devices.

Install directly from GitHub:

```bash
paseo plugin add git:TomIsFat/paseo-model-hub
```

In the app, open **Settings → Plugins** on the target host and enter `git:TomIsFat/paseo-model-hub` as the plugin source. This works without a marketplace listing. Model Hub has not yet been submitted to the registry.

Update an installation:

```bash
paseo plugin update paseo-model-hub
```

To install this release specifically, add `--ref v0.3.0`. Normal Git updates follow the repository's default branch.

**Enable only one manager on each host.** Model Hub shares the data directory and generated provider IDs with upstream Providers Manager and the earlier local history extension. Export your connections before switching, then disable the existing manager before enabling Model Hub. Keep the old installation available for rollback. Do not run both together.

The public manifest ID is `paseo-model-hub`. The earlier local installation used `paseo-providers-manager-history`. They use the same compatible connection storage, but per-device plugin preferences may need to be set again.

## What it does

- Configure a gateway URL, protocol and API key once, then select models independently for each supported agent.
- Match model limits and capabilities against gateway catalogs and models.dev, with manual overrides and explicit confirmation for uncertain values.
- Select models from the composer's **Available models** action. New conversations can choose across gateways; existing conversations keep their provider.
- Compare the most recent 10 observed turns per model: success rate, first response, text flow speed or whole-reply efficiency. Opening the picker does not send test requests.
- Export selected connections to the clipboard and import selected connections on another host. Matching IDs overwrite; unknown IDs are added.
- Follow Paseo's language or choose English / 简体中文 per device. Desktop uses a standard toolbar icon; compact layouts show a full row in the agent settings sheet.

## Screenshots

Current interface with synthetic connections and model observations:

<img src="assets/screenshots/model-hub-import.png" alt="Select connections for clipboard import; matching IDs overwrite" width="320" />
<img src="assets/screenshots/model-hub-picker.png" alt="Available model picker showing recent observations" width="263" />

## Supported agents

| Agent | Connection support |
| --- | --- |
| Claude Code | Anthropic Messages |
| Codex | OpenAI Responses. Matches full bundled IDs, manual mappings, and exact model names after the last slash, preserving gateway routes. |
| GitHub Copilot | Chat Completions, Responses, Anthropic Messages |
| OpenCode | Chat Completions, Responses, Anthropic Messages |
| Pi / Oh My Pi | Chat Completions, Responses, Anthropic Messages |
| Antigravity | Gemini-compatible gateways; models must map to the CLI's supported picker IDs |
| fx | Chat Completions, Responses, Anthropic Messages |
| Muse Code / Hoplite | Inspect their own account/project model catalogs; no verified custom gateway integration |

Adapters are inherited from upstream. Compatibility depends on the installed CLI and its exposed models/events; each gateway and CLI combination has not been independently tested by this fork.

## Moving configuration between two hosts

1. On the source host, open Model Hub → **Export providers**, select connections, and copy.
2. On the destination host, open **Import providers**, paste, review the selected connections, and import.
3. Matching connection-name-derived provider IDs replace the URL, protocol, key, model catalog, manual settings and complete agent model selections/defaults. Omitted old settings and bindings are removed. Internal connection UUIDs are retained; repeating an import does not create duplicate connections.

Only selected rows are imported. Unknown IDs create connections. Duplicate IDs within a selected batch are rejected, so select one entry per ID. Validation and configuration submission apply to the whole batch; failed submission preserves the previous configuration. Older version 1 exports remain supported.

Exports include **API keys in plain text**. Keep them private and out of GitHub. They omit conversations, observations, sessions, agent profiles and generated machine paths. Direct clipboard access depends on the platform; if unavailable, use the input field and the OS Paste command. Each batch supports up to 1000 connections and 10 MB of text.

GitHub/plugin updates synchronize **code**, not connection settings or keys. A phone and computer connected to the same Paseo daemon already share that daemon's connections; two separate daemons use the export/import flow.

## Measurement limits and data access

History records the observed Paseo turn outcome, not every underlying HTTP request or answer quality. Timing is derived from locally visible text, reasoning and tool events. Flow speed counts characters, not tokens; reply efficiency includes thinking and waiting. Missing observations remain unknown, and past success does not guarantee future availability. See [the measurement definitions](MODEL_HISTORY.md) for window, ranking, timing and retention details.

Connection keys and bounded model observations are stored under `$PASEO_HOME/plugin-data/paseo-providers-manager/`. CLI configuration may also contain credentials in Paseo's config or generated local files. The observer persists metrics and hashed turn identifiers, not conversation text. It does not send health probes or retry model requests.

Gateways receive model-list requests, user-triggered tests and normal agent inference traffic. models.dev receives metadata requests without gateway credentials. **Test all models** refreshes catalogs and checks configuration; **Send test requests** sends small inference requests. The installed agent CLIs have their own network behavior. Unreferenced generated configuration directories have a seven-day grace period before cleanup.

Renaming a connection changes its generated `pm-<agent>-<name>` provider IDs. Agent profiles are moved where supported; existing session records and schedules are not rewritten. Read the [overview](OVERVIEW.md) before changing connections used by existing sessions.

## Development

```bash
git clone https://github.com/TomIsFat/paseo-model-hub.git
cd paseo-model-hub
npm ci --ignore-scripts
npm run typecheck
npm test
```

Paseo compiles the plugin's TypeScript; no separate runtime build is needed. The current plugin imports host-provided libraries and Node standard modules only. Install your local checkout by absolute path for development, then typecheck and reload `paseo-model-hub` after editing. Do not edit a managed Git installation in place.

The fork's 150 automated tests cover adapters, storage, observations, selection and clipboard transfer behavior. Please file issues for this fork at [TomIsFat/paseo-model-hub](https://github.com/TomIsFat/paseo-model-hub/issues).

## Attribution

Original project and bundled original artwork: [LucasLan666666/paseo-providers-manager](https://github.com/LucasLan666666/paseo-providers-manager), Copyright © 2026 LucasLan666666, MIT. Model Hub additions are maintained by TomIsFat under the same [MIT license](LICENSE). The upstream Git history is preserved; the initial fork release consolidates the local additions in one commit.
