# Changelog

## 0.3.1

- Automatically map route-prefixed Codex model IDs to bundled reasoning options when their final path segment exactly matches a bundled model. Keep the full gateway ID and preserve manual mappings and effort allowlists.
- Regenerate existing Codex provider configurations so the new matching applies after updating.

## 0.3.0

First Model Hub release, based on Providers Manager 0.2.0 by LucasLan666666.

- Keep at most the last 10 observed turns per managed model and compare recent outcomes, first response and text flow or reply efficiency.
- Add an Available models composer action with cross-gateway selection for drafts and provider-scoped selection for existing conversations.
- Export and import selected connections through the clipboard, including keys, model settings and agent selections. Matching derived provider IDs overwrite existing connections; new IDs are added.
- Use Paseo's standard composer control on desktop and compact layouts.
- Add English and Chinese Model Hub names, installation instructions and fork attribution.

Validation: TypeScript checks and 150 automated tests; browser checks on Paseo 0.19.1 with isolated synthetic providers. Native mobile applications have not been tested on physical devices.
