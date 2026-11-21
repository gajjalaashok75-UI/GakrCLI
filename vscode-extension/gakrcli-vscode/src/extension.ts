import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import { resolveCliExecutable } from './settings/cliExecutable';
import { McpIdeServer } from './mcp/mcpIdeServer';
import { PtySessionManager } from './terminal/ptySessionManager';
import {
  TerminalViewProvider,
  TERMINAL_VIEW_TYPE,
  TERMINAL_VIEW_TYPE_SECONDARY,
} from './terminal/terminalViewProvider';
import { detectCli, INSTALL_COMMAND } from './terminal/cliDetection';
import { buildExecFileInvocation } from './terminal/cliLaunch';

/**
 * Module-scoped so `deactivate()` — a separate top-level function — can
 * terminate the CLI process. Declaring it inside `activate()` left it out of
 * scope there, which skipped cleanup and orphaned `gakrcli` child processes on
 * window reload or VS Code close.
 */
let ptyManager: PtySessionManager | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('GakrCLI', { log: true });
  context.subscriptions.push(output);
  output.info('GakrCLI VS Code extension activated');

  // VS Code 1.106+ moved the secondary sidebar out of preview.
  const [major, minor] = vscode.version.split('.').map(Number);
  const supportsSecondarySidebar = major > 1 || (major === 1 && minor >= 106);
  if (!supportsSecondarySidebar) {
    void vscode.commands.executeCommand(
      'setContext',
      'gakrcli:doesNotSupportSecondarySidebar',
      true,
    );
  }

  // === Interactive terminal (the extension's only interface) ===
  // `let` is required: the manager's callbacks close over the provider, but the
  // provider is constructed with the manager, so one must be assigned after.
  // eslint-disable-next-line prefer-const
  let terminalViewProvider: TerminalViewProvider | undefined;
  ptyManager = new PtySessionManager({
    onData: (sessionId, data) => terminalViewProvider?.pushData(sessionId, data),
    onExit: (sessionId, exitCode, signal) =>
      terminalViewProvider?.pushExit(sessionId, exitCode, signal),
    onError: (sessionId, error) => {
      output.error(`[terminal] session ${sessionId} failed: ${error.message}`);
      terminalViewProvider?.pushError(sessionId, error.message);
    },
  });
  const manager = ptyManager;

  terminalViewProvider = new TerminalViewProvider(
    context.extensionUri,
    manager,
    output,
  );

  // Two view ids exist because VS Code needs unique ids per container and the
  // `when` clauses are mutually exclusive. One provider instance serves both,
  // so the PTY is never duplicated.
  for (const viewId of [TERMINAL_VIEW_TYPE, TERMINAL_VIEW_TYPE_SECONDARY]) {
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(viewId, terminalViewProvider, {
        // Keeps the xterm canvas alive across sidebar switches; the PTY buffer
        // still covers full webview re-creation.
        webviewOptions: { retainContextWhenHidden: true },
      }),
    );
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('gakrcli.terminal.restart', () => {
      void terminalViewProvider?.requestRestart();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('gakrcli.showLogs', () => output.show()),
  );

  // Reveal the terminal view rather than spawning a second terminal surface:
  // the extension owns exactly one PTY and one view.
  const revealTerminal = async (): Promise<void> => {
    for (const viewId of [TERMINAL_VIEW_TYPE, TERMINAL_VIEW_TYPE_SECONDARY]) {
      try {
        await vscode.commands.executeCommand(`${viewId}.focus`);
        return;
      } catch {
        // View is not in this container layout; try the next one.
      }
    }
    await vscode.commands.executeCommand(
      'workbench.view.extension.gakrcli-sidebar',
    );
  };
  for (const command of [
    'gakrcli.terminal.open',
    'gakrcli.terminal.open.keyboard',
  ]) {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, () => void revealTerminal()),
    );
  }

  // Font and scrollback changes must reach the live webview without a reload;
  // the PTY itself is untouched.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration('gakrcli.terminalFontSize') ||
        event.affectsConfiguration('gakrcli.terminalFontFamily') ||
        event.affectsConfiguration('gakrcli.terminalScrollback')
      ) {
        terminalViewProvider?.refreshSettings();
      }
    }),
  );

  context.subscriptions.push({ dispose: () => manager.dispose() });

  // === MCP IDE server ===
  // The PTY-launched CLI discovers this server through the lockfile it writes
  // to ~/.gakrcli/ide, so it belongs to the terminal runtime, not the UI.
  const workspaceFolder =
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
  const mcpIdeServer = new McpIdeServer(workspaceFolder);
  mcpIdeServer
    .start()
    .then(({ port }) => output.info(`[GakrCLI] MCP IDE server running on port ${port}`))
    .catch((err: Error) =>
      output.warn(`[GakrCLI] Failed to start MCP IDE server: ${err.message}`),
    );
  context.subscriptions.push(mcpIdeServer);

  // === CLI install check (non-blocking) ===
  void (async () => {
    const executable = resolveCliExecutable(
      vscode.workspace.getConfiguration('gakrcli'),
    );
    const detected = await detectCli({
      executable,
      exec: (command, args, options) =>
        new Promise((resolve, reject) => {
          // Batch shims cannot be spawned directly on Windows (spawn EINVAL);
          // buildExecFileInvocation routes them through cmd.exe /c.
          const invocation = buildExecFileInvocation(command, args);
          execFile(
            invocation.file,
            invocation.args,
            { timeout: options.timeout, env: options.env, windowsHide: true },
            (error, stdout, stderr) => {
              if (error) {
                reject(Object.assign(error, { stdout, stderr }));
                return;
              }
              resolve({ stdout: String(stdout), stderr: String(stderr) });
            },
          );
        }),
    });
    // A resolved executable is enough to launch; `--version` can be slow or
    // fail without meaning the CLI is missing, and warning then is misleading.
    if (detected.executable) {
      output.info(
        detected.version
          ? `[GakrCLI] CLI binary found: ${detected.executable} (v${detected.version})`
          : `[GakrCLI] CLI binary found: ${detected.executable} (version probe failed: ${
              detected.detail ?? 'no output'
            })`,
      );
      return;
    }
    output.warn(`[GakrCLI] CLI unavailable: ${detected.detail ?? 'not found on PATH'}`);
    const selection = await vscode.window.showWarningMessage(
      `GakrCLI requires the CLI. Install it with: ${INSTALL_COMMAND}`,
      'Install GakrCLI',
    );
    if (selection === 'Install GakrCLI') {
      const term = vscode.window.createTerminal('GakrCLI Install');
      term.sendText(INSTALL_COMMAND);
      term.show();
    }
  })();

  output.info('GakrCLI: terminal view registered');
}

export function deactivate(): void {
  // dispose() sends SIGTERM and escalates to SIGKILL after the grace period.
  // Nothing else holds a process handle.
  ptyManager?.dispose();
  ptyManager = undefined;
}
