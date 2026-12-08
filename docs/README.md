# GakrCLI Documentation

This directory is the structured documentation entry point for the GakrCLI CLI, SDK, provider system, integrations, sandboxing, storage, and the editor extensions.

## Start Here

| Document | Purpose |
| --- | --- |
| [../README.md](../README.md) | Main project overview, install steps, features, SDK summary, and release notes. |
| [quick-start-windows.md](quick-start-windows.md) | Windows install and first-run guide. |
| [quick-start-mac-linux.md](quick-start-mac-linux.md) | macOS and Linux install and first-run guide. |
| [non-technical-setup.md](non-technical-setup.md) | Plain-language setup for non-developer users. |
| [QUICK_START_INTEGRATION.md](QUICK_START_INTEGRATION.md) | Combined CLI and VS Code extension quick start. |
| [windows-aliases-and-launchers.md](windows-aliases-and-launchers.md) | Optional PowerShell helpers for launching `gakrcli` after a global npm install. |

## Core References

| Document | Purpose |
| --- | --- |
| [PROVIDERS.md](PROVIDERS.md) | Current provider presets, credentials, endpoints, and examples. |
| [advanced-setup.md](advanced-setup.md) | Source builds, Bun workflows, provider profiles, diagnostics, and runtime control. |
| [env-setup-guide.md](env-setup-guide.md) | Complete environment variable setup, provider recipes, purposes, examples, and full inventory. |
| [settings/REFERENCE.md](settings/REFERENCE.md) | Fully annotated settings reference generated from `src/utils/settings/types.ts`. |
| [GAKRCLI_SDK.md](GAKRCLI_SDK.md) | Public SDK import path, query APIs, session APIs, permissions, MCP, and host controls. |
| [gakrcli-subarguments.md](gakrcli-subarguments.md) | Every CLI subcommand, flag, and argument, with sources. |
| [permissions.md](permissions.md) | Permission modes, the rule engine, prompt UI, and runtime behavior. |
| [context.md](context.md) | Concrete main-agent system prompt, dynamic context, hidden user-context, and API request shape. |
| [context-building.md](context-building.md) | How GakrCLI builds and manages context. |
| [context-cal.md](context-cal.md) | Context architecture end to end: building, measuring, displaying, compacting. |
| [repo-map.md](repo-map.md) | The repo map: ranked structural summary injected at session start. |
| [local-usage.md](local-usage.md) | The local token usage ledger that powers `/usage` across providers. |
| [agent-routing.md](agent-routing.md) | Routing different agents to different models, and per-agent step limits. |
| [smart-routing.md](smart-routing.md) | Opt-in simple/strong turn classification and model routing. |
| [code-mode.md](code-mode.md) | Experimental Code Mode: the `REPL` tool, the QuickJS sandbox, and its limits. |
| [grpc-server.md](grpc-server.md) | Running the engine as a headless gRPC service. |
| [hook-chains.md](hook-chains.md) | Hook configuration and execution flow. |
| [codex-oauth-browser-sign-in.md](codex-oauth-browser-sign-in.md) | Browser sign-in flow documentation. |
| [litellm-setup.md](litellm-setup.md) | LiteLLM setup guidance. |

## Architecture

| Document | Purpose |
| --- | --- |
| [architecture/COMPLETE_SYSTEM_ARCHITECTURE.md](architecture/COMPLETE_SYSTEM_ARCHITECTURE.md) | Current high-level architecture for CLI, SDK, provider routing, tools, sessions, and VS Code. |
| [architecture/project-structure.md](architecture/project-structure.md) | Repository folder and file map for maintainers. |
| [architecture/integrations.md](architecture/integrations.md) | Integration architecture and descriptor flow. |
| [SYSTEM_FLOW_DIAGRAMS.md](SYSTEM_FLOW_DIAGRAMS.md) | Text flow diagrams for major runtime paths. |
| [CLI-INTERNALS.md](CLI-INTERNALS.md) | Captured interactive CLI transcripts and internal command output. |
| [self-improvement-architecture.md](self-improvement-architecture.md) | Self-improvement and feedback architecture. |
| [slash-commands-audit.md](slash-commands-audit.md) | Point-in-time audit of the command registry and its feature-flag gating. |

## Sandbox

| Document | Purpose |
| --- | --- |
| [sandbox/HOST_INTEGRATION_SPEC.md](sandbox/HOST_INTEGRATION_SPEC.md) | Implementation blueprint for Windows sandbox host integration (spec only). |
| [sandbox/WINDOWS_PROPOSAL.md](sandbox/WINDOWS_PROPOSAL.md) | Windows sandbox integration proposal and change plan. |
| [sandbox/SRT_WIN_AUDIT.md](sandbox/SRT_WIN_AUDIT.md) | Security audit checklist for the vendored `srt-win` helper. |

## Storage, Sessions, And Memory

| Document | Purpose |
| --- | --- |
| [storage-sessions-memory-knowledge-graph.md](storage-sessions-memory-knowledge-graph.md) | Inventory of where GakrCLI keeps state on disk. |
| [storage/session-storage.md](storage/session-storage.md) | Session transcript storage. |
| [storage/autoupdate-store.md](storage/autoupdate-store.md) | Auto-memory / auto-update store. |
| [storage/knowledge-store.md](storage/knowledge-store.md) | Memory retrieval store (`memdir` + `memory.db`). |

## Build And Feature Flags

| Document | Purpose |
| --- | --- |
| [build/README.md](build/README.md) | Build documentation entry point. |
| [build/feature-flags-overview.md](build/feature-flags-overview.md) | How build-time feature flags work. |
| [build/feature-flags-reference.md](build/feature-flags-reference.md) | Full reference for current `scripts/build.ts` feature flags. |
| [build/kairos-and-internal-flags.md](build/kairos-and-internal-flags.md) | Kairos, assistant mode, and private/incomplete flag notes. |
| [build/feature-flag-change-checklist.md](build/feature-flag-change-checklist.md) | Checklist for safely changing build flags. |

## Agent Swarms And Coordinator Mode

| Document | Purpose |
| --- | --- |
| [swarm/README.md](swarm/README.md) | Swarm overview and documentation map. |
| [swarm/usage.md](swarm/usage.md) | How to enable agent teams, create teams, spawn teammates, message, assign tasks, and clean up. |
| [swarm/architecture.md](swarm/architecture.md) | Backend selection, spawn flow, team files, mailboxes, permissions, and source map. |
| [swarm/coordinator-mode.md](swarm/coordinator-mode.md) | Coordinator mode, worker agents, and how it differs from teammate swarms. |

## Integrations

| Folder/File | Purpose |
| --- | --- |
| [integrations/overview.md](integrations/overview.md) | Integration system overview. |
| [integrations/reference-samples.md](integrations/reference-samples.md) | Reference descriptor examples. |
| [integrations/common-pitfalls.md](integrations/common-pitfalls.md) | Common integration mistakes and fixes. |
| [integrations/glossary.md](integrations/glossary.md) | Integration terminology. |
| [integrations/reasoning-effort.md](integrations/reasoning-effort.md) | How effort levels map onto each provider. |
| [integrations/how-to/](integrations/how-to/) | Step-by-step guides for adding vendors, gateways, models, Anthropic proxies, and usage support. |

## Editor And Browser Integrations

### VS Code extension

The extension has its own docs under [`../vscode-extension/gakrcli-vscode/docs/`](../vscode-extension/gakrcli-vscode/docs/).

| Document | Purpose |
| --- | --- |
| [../vscode-extension/gakrcli-vscode/README.md](../vscode-extension/gakrcli-vscode/README.md) | Extension overview, features, and marketplace install. |
| [../vscode-extension/gakrcli-vscode/docs/INSTALLATION.md](../vscode-extension/gakrcli-vscode/docs/INSTALLATION.md) | Marketplace, VSIX, and prerequisite setup. |
| [../vscode-extension/gakrcli-vscode/docs/USAGE.md](../vscode-extension/gakrcli-vscode/docs/USAGE.md) | Day-to-day use of the sidebar terminal. |
| [../vscode-extension/gakrcli-vscode/docs/CONFIGURATION.md](../vscode-extension/gakrcli-vscode/docs/CONFIGURATION.md) | Every `gakrcli.*` setting the extension contributes. |
| [../vscode-extension/gakrcli-vscode/docs/PERMISSIONS.md](../vscode-extension/gakrcli-vscode/docs/PERMISSIONS.md) | How permission prompts surface inside the editor. |
| [../vscode-extension/gakrcli-vscode/docs/DEVELOPMENT.md](../vscode-extension/gakrcli-vscode/docs/DEVELOPMENT.md) | Local build, debug, and test workflow. |
| [../vscode-extension/gakrcli-vscode/docs/ARCHITECTURE.md](../vscode-extension/gakrcli-vscode/docs/ARCHITECTURE.md) | Extension runtime architecture. |
| [../vscode-extension/gakrcli-vscode/docs/PUBLISHING.md](../vscode-extension/gakrcli-vscode/docs/PUBLISHING.md) | Extension release checklist. |

### GakrCLI in Chrome

| Document | Purpose |
| --- | --- |
| [gakrcli-in-chrome/README.md](gakrcli-in-chrome/README.md) | Architecture: extension, native host, MCP server, side-panel terminal backend, and tool-call path. |
| [gakrcli-in-chrome/delete.md](gakrcli-in-chrome/delete.md) | Record of the Web Editor and element-marker removal, including the couplings that must be preserved. |
| [WEB_LANDING_SETUP.md](WEB_LANDING_SETUP.md) | How the web landing page and docs site are built and deployed. |

## Maintenance Notes

- Keep version references aligned with root [../package.json](../package.json) and extension [../vscode-extension/gakrcli-vscode/package.json](../vscode-extension/gakrcli-vscode/package.json).
- Provider docs should match generated integration artifacts from `src/integrations/generated/integrationArtifacts.generated.ts`.
- SDK docs should match `src/entrypoints/sdk.d.ts` and the SDK tests under `tests/sdk/`.
- Extension command, keybinding, and setting docs should match `vscode-extension/gakrcli-vscode/package.json`.
- The user-facing docs site mirrors these topics under `web/src/pages/docs/`; its reference tables are seeded from the same `src/` files. When a command, flag, tool, or setting changes, update both.
- `storage/autoupdate-store.md` and `storage-sessions-memory-knowledge-graph.md` contain historical notes that predate the current memory layer; treat `storage/knowledge-store.md` as authoritative for retrieval.
