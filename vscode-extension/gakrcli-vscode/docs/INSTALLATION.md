# Installation Guide

## Prerequisites

- **VS Code** 1.94.0 or later
- **Node.js** 18.x or later
- **GakrCLI CLI** (`npm install -g @gakr-gakr/gakrcli`)

The extension is a UI wrapper around the [GakrCLI CLI](https://www.npmjs.com/package/@gakr-gakr/gakrcli). The CLI must be installed separately — it handles all provider communication, tool execution, and AI orchestration.

## Install from VS Code Marketplace

1. Open VS Code
2. Go to Extensions (`Ctrl+Shift+X` / `Cmd+Shift+X`)
3. Search for **GakrCLI**
4. Click **Install**

Or via command line:

```bash
code --install-extension gakr-gakr.gakrcli-vscode
```

## Install from VSIX

Download the latest `.vsix` from the [Releases page](https://github.com/gajjalaashok75-UI/gakrcli-vscode/releases):

```bash
code --install-extension gakrcli-vscode-1.5.0.vsix
```

## Quick Setup

### 1. Install the CLI

```bash
npm install -g @gakr-gakr/gakrcli
```

### 2. Configure an AI provider

Set environment variables OR use `/provider` inside GakrCLI:

```bash
# OpenAI
export OPENAI_API_KEY=sk-your-key-here
export OPENAI_MODEL=gpt-4o

# Anthropic
export ANTHROPIC_API_KEY=sk-ant-your-key-here

# Google Gemini
export GOOGLE_API_KEY=AIza-your-key-here
export GEMINI_MODEL=gemini-2.0-flash

# Ollama (local)
export OPENAI_BASE_URL=http://localhost:11434/v1
export OPENAI_MODEL=llama3
```

### 3. Open GakrCLI

- Press `Ctrl+Escape` (Windows/Linux) or `Cmd+Escape` (macOS)
- Click the GakrCLI icon in the Activity Bar
- Or run `GakrCLI: Focus Terminal` from the Command Palette

## Verify Installation

Open GakrCLI and type a prompt. If the CLI is properly installed, the GakrCLI TUI renders in the sidebar and answers — exactly as it does in a shell. If the panel instead shows "GakrCLI is not installed", the CLI is not on your `PATH`; see the troubleshooting section below.

## Troubleshooting

### "GakrCLI CLI not found"

Ensure `@gakr-gakr/gakrcli` is installed globally:

```bash
npm install -g @gakr-gakr/gakrcli
gakrcli --version
```

### "Not logged in" or provider errors

Configure a provider via `/provider` in the terminal or set the appropriate environment variables. See [USAGE.md](USAGE.md) for how the view behaves, and the [CLI documentation](https://www.npmjs.com/package/@gakr-gakr/gakrcli) for provider-specific setup.

### Extension fails to start

Check the GakrCLI output channel: run `GakrCLI: Show Logs` from the Command Palette. The log shows CLI detection, the resolved executable, and the exact launch command, which is where Windows path problems surface (see [ARCHITECTURE.md](ARCHITECTURE.md)).
