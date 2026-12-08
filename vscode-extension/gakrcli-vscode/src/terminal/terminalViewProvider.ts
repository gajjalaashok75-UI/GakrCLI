import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import { PtySessionManager } from './ptySessionManager';
import {
  buildCliLaunch,
  buildExecFileInvocation,
  resolveSessionCwd,
  resolveExecutable,
} from './cliLaunch';
import { generateNonce } from './htmlGenerator';
import {
  parseTerminalToHostMessage,
  type CliInfo,
  type HostToTerminalMessage,
  type SessionState,
  type TerminalSettings,
} from './protocol';
import { resolveCliCommand } from '../settings/cliExecutable';
import { detectCli, INSTALL_COMMAND, type ExecFn } from './cliDetection';

export const TERMINAL_VIEW_TYPE = 'gakrcliTerminal';
export const TERMINAL_VIEW_TYPE_SECONDARY = 'gakrcliTerminalSecondary';

const HEAP_SIZE_SETTING = 'terminalHeapSizeMb';
const DEFAULT_HEAP_SIZE_MB = 8192;
const DEFAULT_FONT_SIZE = 12;
const DEFAULT_SCROLLBACK = 10000;

const runCommand: ExecFn = (command, args, options) =>
  new Promise((resolve, reject) => {
    // A .cmd/.bat shim is not an executable: execFile throws spawn EINVAL for
    // it, so batch files go through cmd.exe /c (see buildExecFileInvocation).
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
  });

/**
 * Hosts one interactive GakrCLI PTY and renders it in a webview.
 *
 * The PTY belongs to the extension host, not the webview, so collapsing the
 * sidebar or re-creating the webview never touches the running session. The
 * webview only renders bytes it is given and sends keystrokes back.
 */
export class TerminalViewProvider implements vscode.WebviewViewProvider {
  /** Attached webviews, keyed by view id. Both share one PTY. */
  private readonly views = new Map<string, vscode.WebviewView>();
  /** Guards against a double `ready`/`attach` racing into two processes. */
  private spawning = false;
  private sessionId: string | null = null;
  private error: string | undefined;
  private cli: CliInfo = { executable: null, version: null };
  private detectingCli = false;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly manager: PtySessionManager,
    private readonly output: vscode.OutputChannel,
    private readonly exec: ExecFn = runCommand,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.views.set(view.viewType, view);

    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview'),
      ],
    };
    view.webview.html = this.getHtml(view.webview);
    view.webview.onDidReceiveMessage(
      (raw: unknown) => this.handleMessage(view, raw),
      undefined,
      [],
    );
    view.onDidDispose(() => {
      // A re-created view may already be registered under the same view type;
      // deleting unconditionally would orphan the new one.
      if (this.views.get(view.viewType) === view) {
        this.views.delete(view.viewType);
      }
    });
  }

  /** Current session, if any, so other surfaces can share it later. */
  get activeSessionId(): string | null {
    return this.sessionId;
  }

  /** State of the current session, or `disconnected` when there is none. */
  get state(): SessionState {
    if (this.error) {
      return 'error';
    }
    const session = this.sessionId
      ? this.manager.getSession(this.sessionId)
      : undefined;
    if (!session) {
      return 'disconnected';
    }
    if (session.state === 'running' || session.state === 'starting') {
      return session.state;
    }
    return session.state === 'exited' ? 'exited' : 'error';
  }

  private settings(): TerminalSettings {
    const config = vscode.workspace.getConfiguration('gakrcli');
    const fontSize = config.get<number>('terminalFontSize', DEFAULT_FONT_SIZE);
    const scrollback = config.get<number>('terminalScrollback', DEFAULT_SCROLLBACK);
    const fontFamily = config.get<string>('terminalFontFamily', '');
    return {
      fontFamily:
        fontFamily.trim() ||
        vscode.workspace
          .getConfiguration('editor')
          .get<string>('fontFamily', 'monospace'),
      fontSize: fontSize && fontSize > 0 ? fontSize : DEFAULT_FONT_SIZE,
      scrollback: scrollback && scrollback >= 0 ? scrollback : DEFAULT_SCROLLBACK,
    };
  }

  /**
   * Builds the init payload for one view.
   *
   * Sent per view rather than broadcast: a reconnecting webview needs its own
   * full replay, while an already-rendered view must not receive it twice.
   */
  private buildInit(reconnected: boolean): HostToTerminalMessage {
    const session = this.sessionId
      ? this.manager.getSession(this.sessionId)
      : undefined;
    return {
      type: 'init',
      sessionId: this.sessionId,
      buffer: this.sessionId ? this.manager.getBuffer(this.sessionId) : '',
      cols: session?.cols ?? 80,
      rows: session?.rows ?? 24,
      state: this.state,
      cwd: session?.cwd ?? this.currentCwd(),
      exitCode: session?.exitCode ?? undefined,
      error: this.error,
      cli: this.cli,
      settings: this.settings(),
      reconnected,
    };
  }

  private postTo(view: vscode.WebviewView, message: HostToTerminalMessage): void {
    void view.webview.postMessage(message);
  }

  private async handleMessage(
    view: vscode.WebviewView,
    raw: unknown,
  ): Promise<void> {
    const message = parseTerminalToHostMessage(raw);
    if (!message) {
      this.output.appendLine('[terminal] dropped malformed webview message');
      return;
    }

    switch (message.type) {
      case 'ready':
      case 'attach': {
        // Attaching must never start a second CLI: it only replays.
        const reconnected = Boolean(
          this.sessionId && this.manager.getSession(this.sessionId),
        );
        if (!reconnected) {
          // Spawn at the webview's real size: starting at the 80x24 default
          // would force an immediate SIGWINCH and a full redraw.
          await this.ensureSession(message.cols, message.rows);
        } else if (this.sessionId && message.cols && message.rows) {
          this.manager.resize(this.sessionId, message.cols, message.rows);
        }
        this.postTo(view, this.buildInit(reconnected));
        break;
      }
      case 'input':
        this.writeToSession(message.sessionId, message.data);
        break;
      case 'paste':
        this.writeToSession(message.sessionId, message.text);
        break;
      case 'resize':
        // A resized view must not drive a session that replaced it.
        if (message.sessionId === this.sessionId) {
          this.manager.resize(message.sessionId, message.cols, message.rows);
        }
        break;
      case 'clear':
        this.clearSession(message.sessionId);
        break;
      case 'restart':
        await this.restart();
        break;
      case 'disconnect':
        await this.disconnect(message.sessionId);
        break;
      case 'copy':
        await vscode.env.clipboard.writeText(message.text);
        break;
      case 'checkCli':
        await this.refreshCli(true);
        this.broadcast({ type: 'cli', cli: this.cli });
        break;
      case 'installCli':
        await this.installCli();
        break;
    }
  }

  /** Rejects input aimed at a session that is no longer current. */
  private writeToSession(sessionId: string, data: string): void {
    if (sessionId !== this.sessionId) {
      this.output.appendLine(
        `[terminal] ignoring input for stale session ${sessionId}`,
      );
      return;
    }
    this.manager.write(sessionId, data);
  }

  /** Clears the display only; the CLI process and conversation survive. */
  private clearSession(sessionId: string): void {
    if (sessionId !== this.sessionId) {
      return;
    }
    this.manager.clearBuffer(sessionId);
    for (const view of this.views.values()) {
      this.postTo(view, { type: 'clear', sessionId });
    }
  }

  private currentCwd(): string {
    return resolveSessionCwd(
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    );
  }

  /** Re-runs CLI discovery. Cached unless `force` is set. */
  private async refreshCli(force = false): Promise<CliInfo> {
    if (this.detectingCli) {
      return this.cli;
    }
    if (!force && this.cli.executable) {
      return this.cli;
    }
    this.detectingCli = true;
    try {
      const { executable } = resolveCliCommand(
        vscode.workspace.getConfiguration('gakrcli'),
      );
      this.cli = await detectCli({ executable, exec: this.exec });
      // Only a missing executable is fatal; a failed `--version` probe is not,
      // because the CLI still launches (it can be slow to answer on Windows).
      this.output.appendLine(
        !this.cli.executable
          ? `[terminal] CLI unavailable: ${this.cli.detail ?? 'unknown'}`
          : this.cli.version
            ? `[terminal] CLI ${this.cli.version} at ${this.cli.executable}`
            : `[terminal] CLI at ${this.cli.executable} (version unknown: ${
                this.cli.detail ?? 'no output'
              })`,
      );
      return this.cli;
    } finally {
      this.detectingCli = false;
    }
  }

  private async ensureSession(cols?: number, rows?: number): Promise<void> {
    if (this.spawning) {
      return;
    }
    const existing = this.sessionId
      ? this.manager.getSession(this.sessionId)
      : undefined;
    if (existing && existing.state !== 'exited') {
      return;
    }
    if (existing) {
      // The dead session's scrollback is about to be replaced; release it.
      this.manager.disposeSession(existing.id);
      this.sessionId = null;
    }
    this.spawning = true;
    try {
      const cli = await this.refreshCli();
      if (!cli.executable) {
        this.error = undefined;
        this.broadcast({ type: 'cli', cli });
        return;
      }
      this.spawnSession(cols, rows);
    } finally {
      this.spawning = false;
    }
  }

  private spawnSession(cols = 80, rows = 24): void {
    const cwd = this.currentCwd();
    const { executable, args } = resolveCliCommand(
      vscode.workspace.getConfiguration('gakrcli'),
    );
    const heapSizeMb = heapSizeFromConfig();

    this.error = undefined;
    this.output.appendLine(
      `[terminal] spawning ${executable} in ${cwd} (heap ${heapSizeMb} MB)`,
    );

    // node-pty reports a missing binary as a normal exit, so resolve first to
    // keep "not installed" distinct from "crashed on startup".
    const resolved = resolveExecutable(executable);
    if (!resolved) {
      this.error = this.describeFailure(executable);
      this.output.appendLine(`[terminal] CLI not found: ${executable}`);
      this.broadcast({ type: 'cli', cli: this.cli });
      return;
    }

    try {
      const launch = buildCliLaunch({
        executable: resolved,
        extraArgs: args,
        heapSizeMb,
        cwd,
      });
      this.output.appendLine(
        `[terminal] launch: ${launch.file} ${JSON.stringify(launch.args)}`,
      );
      const session = this.manager.createSession(cwd, cols, rows, launch);
      this.sessionId = session.id;
      if (session.state === 'exited') {
        this.error = this.describeFailure(executable);
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
  }

  dispose(): void {
    // The PTY session is owned by PtySessionManager, which the extension host
    // disposes separately; nothing session-scoped is held here.
  }

  private describeFailure(executable: string): string {
    return (
      `Could not start the GakrCLI CLI ("${executable}").\n` +
      `Install it with: ${INSTALL_COMMAND}`
    );
  }

  /**
   * Starts a new conversation: the current CLI process is replaced by a fresh
   * one. Confirmation happens here because `window.confirm` is blocked in
   * webviews, which is why the old button appeared dead.
   */
  private async restart(): Promise<void> {
    const running = this.state === 'running' || this.state === 'starting';
    if (running) {
      const choice = await vscode.window.showWarningMessage(
        'Start a new conversation? The current one will be discarded.',
        { modal: true },
        'New Conversation',
      );
      if (choice !== 'New Conversation') {
        return;
      }
    }
    const previous = this.sessionId;
    const previousSession = previous
      ? this.manager.getSession(previous)
      : undefined;
    const cols = previousSession?.cols;
    const rows = previousSession?.rows;
    if (previous) {
      this.manager.disposeSession(previous);
      this.sessionId = null;
    }
    // Reuse the size the CLI was already running at: a fresh 80x24 spawn
    // would redraw immediately once the webview re-fit it.
    await this.ensureSession(cols, rows);
    this.broadcastInit(false);
  }

  /** Restart requested from outside the webview (command palette). */
  async requestRestart(): Promise<void> {
    await this.restart();
  }

  /**
   * Disconnects the current session without starting a new one.
   * The CLI process is terminated and the session state becomes 'disconnected'.
   */
  private async disconnect(sessionId: string): Promise<void> {
    if (sessionId !== this.sessionId) {
      return;
    }
    this.manager.disposeSession(sessionId);
    this.sessionId = null;
    this.state = 'disconnected';
    this.broadcast({
      type: 'status',
      sessionId,
      state: 'disconnected',
      exitCode: 0,
    });
  }

  /** Opens a VS Code terminal that installs the CLI, then re-checks. */
  private async installCli(): Promise<void> {
    const term = vscode.window.createTerminal('GakrCLI Install');
    term.sendText(INSTALL_COMMAND);
    term.show();
  }

  private broadcast(message: HostToTerminalMessage): void {
    for (const view of this.views.values()) {
      this.postTo(view, message);
    }
  }

  private broadcastInit(reconnected: boolean): void {
    for (const view of this.views.values()) {
      this.postTo(view, this.buildInit(reconnected));
    }
  }

  /** Called by the manager when a session produces output. */
  pushData(sessionId: string, data: string): void {
    if (sessionId !== this.sessionId) {
      return;
    }
    this.broadcast({ type: 'data', sessionId, data });
  }

  pushExit(
    sessionId: string,
    exitCode: number,
    signal: number | string | null = null,
  ): void {
    if (sessionId !== this.sessionId) {
      return;
    }
    this.output.appendLine(
      `[terminal] session ${sessionId} exited (code ${exitCode}${
        signal ? `, signal ${signal}` : ''
      })`,
    );
    this.broadcast({ type: 'exit', sessionId, exitCode });
    this.broadcast({
      type: 'status',
      sessionId,
      state: 'exited',
      exitCode,
    });
  }

  pushError(sessionId: string, message: string): void {
    if (sessionId !== this.sessionId) {
      return;
    }
    this.error = message;
    this.broadcast({ type: 'error', sessionId, message });
    this.broadcast({ type: 'status', sessionId, state: 'error' });
  }

  /** Re-sends settings after a configuration change. */
  refreshSettings(): void {
    this.broadcastInit(true);
  }

  private getHtml(webview: vscode.Webview): string {
    const distPath = vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview');
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(distPath, 'terminal.js'),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(distPath, 'terminal.css'),
    );
    const nonce = generateNonce();

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="${styleUri}" rel="stylesheet">
  <style>
    html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
    body { background: var(--vscode-sideBar-background); }
    #root { height: 100vh; display: flex; flex-direction: column; }
  </style>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}" type="module"></script>
</body>
</html>`;
  }
}

/** Reads the configured heap size, shared with the launch spec. */
export function heapSizeFromConfig(): number {
  const value = vscode.workspace
    .getConfiguration('gakrcli')
    .get<number>(HEAP_SIZE_SETTING, DEFAULT_HEAP_SIZE_MB);
  return value && value > 0 ? value : DEFAULT_HEAP_SIZE_MB;
}
