# Configuration Reference

All settings live under `gakrcli.*`. Open Settings (`Ctrl+,`) and search "GakrCLI".

| Setting | Type | Default | Description |
|---|---|---|---|
| `gakrcli.gakrcliProcessWrapper` | string | `""` | Full command used to launch the CLI. Empty means `gakrcli` from `PATH`. Accepts arguments, e.g. `node /path/to/bin/gakrcli` or `npx gakrcli`. |
| `gakrcli.terminalHeapSizeMb` | number | `8192` | Node old-space heap size, in MB, for the CLI process. |
| `gakrcli.terminalFontSize` | number | `12` | Terminal font size in pixels. |
| `gakrcli.terminalFontFamily` | string | `""` | Terminal font family. Empty follows `editor.fontFamily`. |
| `gakrcli.terminalScrollback` | number | `10000` | Lines of scrollback kept in the terminal buffer. |

## Example

```json
{
  "gakrcli.gakrcliProcessWrapper": "node /home/me/gakrcli/bin/gakrcli",
  "gakrcli.terminalFontSize": 13,
  "gakrcli.terminalFontFamily": "JetBrains Mono",
  "gakrcli.terminalScrollback": 20000,
  "gakrcli.terminalHeapSizeMb": 4096
}
```

## Settings that are not here

Model choice, provider credentials, permission modes, and MCP servers are configured **in the CLI**, not in VS Code. Use the CLI's own slash commands (`/provider`, `/model`, `/permissions`) or its config files. The extension deliberately does not duplicate them — a second copy would drift from the CLI's actual behaviour.
