import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import './terminal.css';
import { shouldSkipShell, detectPlatform } from './keymap';
import { isLightTheme, themeFromDocument } from './theme';

type SessionState = 'starting' | 'running' | 'disconnected' | 'exited' | 'error';

interface CliInfo {
  executable: string | null;
  version: string | null;
  problem?: 'missing' | 'node' | 'npm' | 'permission' | 'invalid-path';
  detail?: string;
}

interface Settings {
  fontFamily: string;
  fontSize: number;
  scrollback: number;
}

interface InitMessage {
  type: 'init';
  sessionId: string | null;
  buffer: string;
  cols: number;
  rows: number;
  state: SessionState;
  cwd: string;
  exitCode?: number;
  error?: string;
  cli: CliInfo;
  settings: Settings;
  reconnected: boolean;
}

type HostMessage =
  | InitMessage
  | { type: 'data'; sessionId: string; data: string }
  | { type: 'clear'; sessionId: string }
  | { type: 'status'; sessionId: string | null; state: SessionState; exitCode?: number }
  | { type: 'exit'; sessionId: string; exitCode: number }
  | { type: 'error'; sessionId: string; message: string }
  | { type: 'cli'; cli: CliInfo };

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
const platform = detectPlatform();
const INSTALL_COMMAND = 'npm install -g @gakr-gakr/gakrcli';
/**
 * How long the terminal waits for resizing to settle before telling the PTY.
 *
 * The CLI redraws its whole screen on SIGWINCH and each redraw is appended to
 * scrollback, so forwarding every pixel of a sidebar drag would stack dozens of
 * copies of the conversation. One resize after the drag ends means one redraw.
 */
const RESIZE_SETTLE_MS = 150;
/**
 * How long the layout waits before re-fitting xterm.
 *
 * Re-flowing the buffer on every frame of a drag makes the CLI's redraw land
 * on a half-reflowed screen, which is what produced stacked copies of the
 * conversation. Fit once, after the drag.
 */
const FIT_SETTLE_MS = 120;

const STATUS_LABEL: Record<SessionState, string> = {
  starting: 'Starting',
  running: 'Running',
  disconnected: 'Disconnected',
  exited: 'Exited',
  error: 'Error',
};

export function TerminalApp(): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const sessionRef = useRef<string | null>(null);
  /** Session whose scrollback this webview has already rendered. */
  const renderedRef = useRef<string | null>(null);
  /** False until the first `init` arrives; earlier data would be replayed twice. */
  const initializedRef = useRef(false);
  const [state, setState] = useState<SessionState>('disconnected');
  const [error, setError] = useState<string | undefined>(undefined);
  const [exitCode, setExitCode] = useState<number | undefined>(undefined);
  const [cli, setCli] = useState<CliInfo>({ executable: null, version: null });
  const [cwd, setCwd] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const post = useCallback((message: unknown) => vscode.postMessage(message), []);

  // Read inside the terminal's input handler, which is created once.
  const runningRef = useRef(false);
  const newConversationRef = useRef<() => void>(() => {});

  // A dead PTY swallows keystrokes, so the cursor must stop claiming otherwise.
  useEffect(() => {
    const alive = state === 'running' || state === 'starting';
    runningRef.current = alive;
    if (termRef.current) {
      termRef.current.options.cursorBlink = alive;
    }
  }, [state]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'monospace',
      fontSize: 12,
      theme: themeFromDocument(undefined, isLightTheme() ? 'light' : 'dark'),
      allowProposedApi: true,
      scrollback: 10000,
      convertEol: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(container);
    termRef.current = term;

    // Ctrl/Cmd+P, Ctrl/Cmd+B, Ctrl/Cmd+J stay with VS Code. Everything else,
    // including Ctrl+C, Ctrl+D, Ctrl+R, arrows and Escape, reaches the PTY.
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') {
        return true;
      }
      return !shouldSkipShell(event, platform);
    });

    const safeFit = (): void => {
      try {
        fit.fit();
      } catch {
        // Container has no size yet.
      }
    };
    safeFit();

    // Trailing debounce: a drag fires the observer many times per second and
    // every fit reflows the whole buffer under the CLI's feet.
    let fitTimer: number | undefined;
    const scheduleFit = (): void => {
      if (fitTimer !== undefined) {
        window.clearTimeout(fitTimer);
      }
      fitTimer = window.setTimeout(() => {
        fitTimer = undefined;
        safeFit();
      }, FIT_SETTLE_MS);
    };

    term.onData((data) => {
      const sessionId = sessionRef.current;
      if (!sessionId) {
        return;
      }
      if (!runningRef.current) {
        // Nothing can consume input once the CLI has exited: Enter starts a
        // new conversation, everything else is dropped rather than lost in a
        // terminal that still looks alive.
        if (data === '\r') {
          newConversationRef.current();
        }
        return;
      }
      post({ type: 'input', sessionId, data });
    });

    // Trailing debounce: the PTY hears only the size the user settled on.
    let resizeTimer: number | undefined;
    let pendingDims: { cols: number; rows: number } | null = null;
    const flushResize = (): void => {
      resizeTimer = undefined;
      const sessionId = sessionRef.current;
      const dims = pendingDims;
      pendingDims = null;
      if (!sessionId || !dims) {
        return;
      }
      post({ type: 'resize', sessionId, cols: dims.cols, rows: dims.rows });
    };

    term.onResize(({ cols, rows }) => {
      // A collapsed or hidden view reports a degenerate size; forwarding it
      // would make the CLI redraw at 1 column.
      if (cols < 2 || rows < 1) {
        return;
      }
      pendingDims = { cols, rows };
      if (resizeTimer !== undefined) {
        window.clearTimeout(resizeTimer);
      }
      resizeTimer = window.setTimeout(flushResize, RESIZE_SETTLE_MS);
    });

    // Browser-native paste (Ctrl+V / Cmd+V and context menu) bypasses xterm's
    // key handling, so it is forwarded explicitly.
    const onPaste = (event: ClipboardEvent): void => {
      const text = event.clipboardData?.getData('text');
      const sessionId = sessionRef.current;
      if (text && sessionId) {
        event.preventDefault();
        post({ type: 'paste', sessionId, text });
      }
    };
    container.addEventListener('paste', onPaste);

    const resizeObserver = new ResizeObserver(() => scheduleFit());
    resizeObserver.observe(container);

    const onMessage = (event: MessageEvent<HostMessage>): void => {
      const message = event.data;
      switch (message.type) {
        case 'init': {
          sessionRef.current = message.sessionId;
          initializedRef.current = true;
          // Replay only when this webview has not rendered this session yet;
          // writing the buffer again would duplicate every line.
          const needsReplay =
            message.sessionId !== null &&
            renderedRef.current !== message.sessionId;
          setState(message.state);
          setError(message.error);
          setExitCode(message.exitCode);
          setCli(message.cli);
          setCwd(message.cwd);

          term.options.fontFamily = message.settings.fontFamily;
          term.options.fontSize = message.settings.fontSize;
          term.options.scrollback = message.settings.scrollback;

          if (needsReplay) {
            term.reset();
            // The saved stream was produced at the session's size; replaying
            // it at a different width wraps every line wrongly and leaves the
            // screen full of broken copies.
            if (message.cols >= 2 && message.rows >= 1) {
              term.resize(message.cols, message.rows);
            }
            renderedRef.current = message.sessionId;
            if (message.buffer) {
              // Fit only once the replay has been parsed: resizing mid-write
              // reflows a half-written screen.
              term.write(message.buffer, () => safeFit());
            } else {
              safeFit();
            }
          } else {
            safeFit();
          }
          term.focus();
          break;
        }
        case 'data':
          // Output that races ahead of `init` is already inside the replayed
          // buffer; writing it here would duplicate it.
          if (initializedRef.current) {
            term.write(message.data);
          }
          break;
        case 'clear':
          term.clear();
          renderedRef.current = message.sessionId;
          break;
        case 'status':
          setState(message.state);
          setExitCode(message.exitCode);
          break;
        case 'exit':
          setState('exited');
          setExitCode(message.exitCode);
          break;
        case 'error':
          setError(message.message);
          setState('error');
          break;
        case 'cli':
          setCli(message.cli);
          break;
      }
    };

    window.addEventListener('message', onMessage);

    // VS Code swaps body classes when the theme changes; re-read the vars so
    // the terminal does not keep the previous palette.
    const themeObserver = new MutationObserver(() => {
      term.options.theme = themeFromDocument(
        undefined,
        isLightTheme() ? 'light' : 'dark',
      );
    });
    themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class'],
    });

    // The real size travels with `ready` so the PTY starts at the size the
    // webview renders; spawning at 80x24 first would force an immediate redraw.
    post({ type: 'ready', cols: term.cols, rows: term.rows });

    return () => {
      window.removeEventListener('message', onMessage);
      themeObserver.disconnect();
      container.removeEventListener('paste', onPaste);
      resizeObserver.disconnect();
      if (fitTimer !== undefined) {
        window.clearTimeout(fitTimer);
      }
      if (resizeTimer !== undefined) {
        window.clearTimeout(resizeTimer);
      }
      term.dispose();
      termRef.current = null;
    };
  }, [post]);

  const session = (): string | null => sessionRef.current;

  const newConversation = (): void => {
    // Confirmation is the host's job: `window.confirm` is blocked inside VS
    // Code webviews and returns false, which silently swallowed the click.
    setError(undefined);
    setExitCode(undefined);
    post({ type: 'restart', sessionId: session() });
  };
  newConversationRef.current = newConversation;

  const reconnect = (): void => {
    post({ type: 'attach', sessionId: session() });
  };

  const disconnect = (): void => {
    const sessionId = session();
    if (sessionId) {
      post({ type: 'disconnect', sessionId });
    }
  };

  const copySelection = async (): Promise<void> => {
    const selection = termRef.current?.getSelection();
    if (!selection) {
      return;
    }
    // Clipboard API is unavailable in some webview contexts; the host owns the
    // authoritative clipboard write.
    post({ type: 'copy', text: selection });
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const paste = async (): Promise<void> => {
    const sessionId = session();
    if (!sessionId) {
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        post({ type: 'paste', sessionId, text });
        termRef.current?.focus();
      }
    } catch {
      // Denied by permissions; the user can still use Ctrl/Cmd+V.
      setError('Clipboard access was denied. Use Ctrl/Cmd+V to paste.');
    }
  };

  const copyInstallCommand = async (): Promise<void> => {
    post({ type: 'copy', text: INSTALL_COMMAND });
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const needsInstall = !cli.executable && cli.problem !== undefined;
  const running = state === 'running' || state === 'starting';
  // The CLI exits on `/exit`; without this the panel keeps a blinking cursor
  // over a process that is gone.
  const ended = !needsInstall && (state === 'exited' || state === 'error');

  return (
    <>
      <div className="terminal-toolbar" role="toolbar" aria-label="Terminal actions">
        <button
          type="button"
          className="terminal-action"
          onClick={newConversation}
          title={
            running
              ? 'Start a new conversation (the current one is discarded)'
              : 'Start GakrCLI'
          }
          aria-label={running ? 'Start a new conversation' : 'Start terminal session'}
        >
          {running ? 'New Conversation' : 'Start'}
        </button>
        <button
          type="button"
          className="terminal-action"
          onClick={() => void copySelection()}
          title="Copy the selected text"
          aria-label="Copy selection"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button
          type="button"
          className="terminal-action"
          onClick={() => void paste()}
          title="Paste into the terminal"
          aria-label="Paste into terminal"
        >
          Paste
        </button>
        <button
          type="button"
          className="terminal-action"
          onClick={reconnect}
          title="Reattach to the running session and replay output"
          aria-label="Reconnect to session"
        >
          Reconnect
        </button>
        {running && (
          <button
            type="button"
            className="terminal-action"
            onClick={disconnect}
            title="Disconnect from the current session (session can be reconnected later)"
            aria-label="Disconnect from session"
          >
            Disconnect
          </button>
        )}
      </div>

      <div className="terminal-body">
        <div className="terminal-surface" ref={containerRef} tabIndex={-1} />

        {ended ? (
          <div className="terminal-ended" role="status">
            <span>
              {state === 'exited'
                ? `Session ended${exitCode !== undefined ? ` (code ${exitCode})` : ''}.`
                : 'Session stopped.'}
            </span>
            <span className="terminal-ended-hint">Press Enter or</span>
            <button type="button" className="terminal-action" onClick={newConversation}>
              Start a new conversation
            </button>
          </div>
        ) : null}
      </div>

      {needsInstall ? (
        <div className="terminal-install" role="alert">
          <h2>GakrCLI is not installed</h2>
          <p>
            The terminal needs the GakrCLI command-line tool. Install it once, then
            check again.
          </p>
          <pre>
            <code>{INSTALL_COMMAND}</code>
          </pre>
          <div className="terminal-install-actions">
            <button type="button" onClick={() => void copyInstallCommand()}>
              {copied ? 'Copied' : 'Copy Command'}
            </button>
            <button type="button" onClick={() => post({ type: 'installCli' })}>
              Install GakrCLI
            </button>
            <button type="button" onClick={() => post({ type: 'checkCli' })}>
              Check Again
            </button>
          </div>
          {cli.detail ? <p className="terminal-install-detail">{cli.detail}</p> : null}
        </div>
      ) : null}

      <div className="terminal-status">
        <span className={`terminal-dot ${state}`} aria-hidden="true" />
        <span role="status" aria-live="polite">
          {STATUS_LABEL[state]}
          {state === 'exited' && exitCode !== undefined ? ` (code ${exitCode})` : ''}
        </span>
        {cli.version ? (
          <span className="terminal-meta">v{cli.version}</span>
        ) : null}
        <span className="terminal-meta" title={cwd}>
          {cwd}
        </span>
        {error ? <span className="terminal-error">{error}</span> : null}
      </div>
    </>
  );
}
