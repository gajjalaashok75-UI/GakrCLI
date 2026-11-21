<div align="center">

<img src="resources/gakrcli-logo.png" alt="GakrCLI VS Code" width="128" height="128">

# GakrCLI VS Code

**The open AI coding assistant for VS Code — powered by any LLM you choose.**

OpenAI · Anthropic · Google Gemini · DeepSeek · Ollama · AWS Bedrock · Vertex AI · GitHub Models · 200+ OpenAI-compatible endpoints.

[![VS Code Marketplace Version](https://img.shields.io/visual-studio-marketplace/v/gakr-gakr.gakrcli-vscode?label=marketplace&color=007ACC)](https://marketplace.visualstudio.com/items?itemName=gakr-gakr.gakrcli-vscode)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/gakr-gakr.gakrcli-vscode)](https://marketplace.visualstudio.com/items?itemName=gakr-gakr.gakrcli-vscode)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

</div>

---

## What is GakrCLI?

GakrCLI is a **VS Code extension** that hosts the open-source [GakrCLI CLI](https://www.npmjs.com/package/@gakr-gakr/gakrcli) — an AI coding assistant that works with any LLM provider. The CLI handles all intelligence (tool use, provider routing, MCP, slash commands, permissions). The extension gives that CLI a real terminal in your sidebar, so the interface you already know from your shell works unchanged inside the editor.

Unlike assistants locked to a single provider, GakrCLI lets you **bring your own model** — or switch between them mid-session.

---

## Features

### A real terminal, not a reimplementation
- **The GakrCLI TUI itself**, running in a real PTY inside VS Code — the same interface you get in your shell
- **Full interactivity** — arrow-key menus, `Tab` completion, `Ctrl+C` interrupts, and full-screen redraws all work
- **Session survives view changes** — collapsing the sidebar or switching views never disturbs the running CLI
- **A toolbar for the basics** — New Conversation, Copy, Paste, and Reconnect, so the common actions do not need CLI keys
- **No dead-end states** — when the CLI exits (`/exit`), the panel says so and `Enter` starts a fresh conversation

### Native VS Code Integration
- **Editor-matching fonts** — the terminal follows `editor.fontFamily` unless you override it
- **Live settings** — font size and scrollback changes apply without restarting the session
- **IDE tools for the CLI** — the extension serves diagnostics and code execution over localhost, which the CLI discovers automatically
- **One-click install prompt** when the CLI is missing from `PATH`

### Multi-Provider
Provider setup belongs to the CLI. Switch with `/provider` or environment variables:

| Provider | Setup |
|---|---|
| **OpenAI** | `OPENAI_API_KEY` |
| **Anthropic** | Claude Code OAuth or `ANTHROPIC_API_KEY` |
| **Google Gemini** | `GOOGLE_API_KEY` |
| **Ollama** | `OPENAI_BASE_URL=http://localhost:11434/v1` |
| **DeepSeek** | OpenAI-compatible endpoint |
| **AWS Bedrock** | AWS credentials |
| **Google Vertex AI** | GCP credentials |
| **GitHub Models** | GitHub PAT |
| **Custom** | Any OpenAI-compatible endpoint |

### Developer Tools
- **MCP (Model Context Protocol)** server integration
- **Slash commands** — `/provider`, `/model`, `/commit`, `/review`, `/diff`, `/resume`, `/compact`, `/mcp`, and more
- **Everything the CLI does**, with no extension update required

---

## Quick Start

### Prerequisites

```bash
npm install -g @gakr-gakr/gakrcli
```

The CLI is required — the extension is a UI wrapper around it.

### Install the Extension

```bash
code --install-extension gakr-gakr.gakrcli-vscode
```

Or search for **GakrCLI** in the Extensions panel (`Ctrl+Shift+X`).

### Configure a Provider

```bash
# OpenAI
export OPENAI_API_KEY=sk-your-key
export OPENAI_MODEL=gpt-4o

# Anthropic
export ANTHROPIC_API_KEY=sk-ant-your-key

# Ollama (local)
export OPENAI_BASE_URL=http://localhost:11434/v1
export OPENAI_MODEL=llama3

# Any OpenAI-compatible endpoint
export OPENAI_BASE_URL=https://api.deepseek.com/v1
export OPENAI_MODEL=deepseek-chat
```

Or use `/provider` interactively inside GakrCLI.

### Open and Use

- **`Ctrl+Escape`** (Windows/Linux) or **`Cmd+Escape`** (macOS)
- Click the GakrCLI icon in the Activity Bar
- Type your prompt, use `@` to reference files, `/` for commands

---

## Permissions

Permission modes and rules belong to the CLI, so prompts appear in the terminal exactly as the CLI draws them. Answer them with normal keystrokes. See [Permissions](https://github.com/gajjalaashok75-UI/gakrcli-vscode/blob/main/docs/PERMISSIONS.md).

---

## Keyboard Shortcuts

| Action | macOS | Windows / Linux |
|---|---|---|
| Open / Focus GakrCLI | `Cmd+Escape` | `Ctrl+Escape` |
| New conversation | Toolbar or Command Palette | Toolbar or Command Palette |
| Copy / paste | Toolbar, or `Cmd+C` / `Cmd+V` | Toolbar, or `Ctrl+C` / `Ctrl+V` |

Everything else — completion, history, interrupts — is handled by the CLI's own keybindings inside the terminal.

---

## Slash Commands

| Command | Description |
|---|---|
| `/provider` | Set up and switch LLM providers |
| `/model` | Switch between models |
| `/compact` | Compact conversation context |
| `/resume` | Browse and resume past sessions |
| `/diff` | Show current git diff |
| `/commit` | Create a git commit |
| `/review` | Review code or a PR |
| `/mcp` | Manage MCP servers |
| `/plugins` | Manage plugins |
| `/help` | Show all commands |

---

## Configuration

See [Configuration Reference](https://github.com/gajjalaashok75-UI/gakrcli-vscode/blob/main/docs/CONFIGURATION.md) for the full settings reference, or browse `gakrcli.*` settings in VS Code's Settings UI.

Key settings: `gakrcli.gakrcliProcessWrapper`, `gakrcli.terminalFontSize`, `gakrcli.terminalFontFamily`, `gakrcli.terminalScrollback`, `gakrcli.terminalHeapSizeMb`.

Model choice, credentials, and permission modes are configured in the CLI, not in VS Code.

---

## Architecture

```
Webview (React + xterm.js)     ← renders PTY bytes, sends keystrokes
        │ postMessage (nonce CSP)
Extension Host (TypeScript)    ← owns the PTY, VS Code integration, IDE tools
        │ node-pty
GakrCLI CLI (child process)    ← Intelligence: tools, providers, MCP, permissions
        │ OpenAI Chat Completions API
Any LLM provider               ← OpenAI / Anthropic / Gemini / Ollama / …
```

The extension is deliberately thin. It allocates a real terminal and forwards bytes, so every CLI feature works without an extension change. Upgrading the brain means `npm install -g @gakr-gakr/gakrcli@latest` with no VS Code reinstall.

See [Architecture](https://github.com/gajjalaashok75-UI/gakrcli-vscode/blob/main/docs/ARCHITECTURE.md) for details.

---

## Documentation

- [Installation Guide](https://github.com/gajjalaashok75-UI/gakrcli-vscode/blob/main/docs/INSTALLATION.md)
- [Usage Guide](https://github.com/gajjalaashok75-UI/gakrcli-vscode/blob/main/docs/USAGE.md)
- [Permission System](https://github.com/gajjalaashok75-UI/gakrcli-vscode/blob/main/docs/PERMISSIONS.md)
- [Configuration Reference](https://github.com/gajjalaashok75-UI/gakrcli-vscode/blob/main/docs/CONFIGURATION.md)
- [Architecture](https://github.com/gajjalaashok75-UI/gakrcli-vscode/blob/main/docs/ARCHITECTURE.md)
- [Development Guide](https://github.com/gajjalaashok75-UI/gakrcli-vscode/blob/main/docs/DEVELOPMENT.md)
- [Publishing Guide](https://github.com/gajjalaashok75-UI/gakrcli-vscode/blob/main/docs/PUBLISHING.md)

---

## License

MIT — see [LICENSE](LICENSE).
