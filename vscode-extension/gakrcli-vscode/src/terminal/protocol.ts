/**
 * Message contract between the terminal webview and the extension host.
 *
 * Every message that can act on a process carries the `sessionId` it was
 * produced for, so a stale webview cannot drive a session that replaced it.
 */

export type SessionState =
  | 'starting'
  | 'running'
  | 'disconnected'
  | 'exited'
  | 'error';

/** CLI discovery result, shown by the install screen when it fails. */
export interface CliInfo {
  /** Resolved executable path, when one was found. */
  executable: string | null;
  /** Output of `gakrcli --version`, when it could be read. */
  version: string | null;
  /** Why discovery failed, when it did. */
  problem?: 'missing' | 'node' | 'npm' | 'permission' | 'invalid-path';
  /** Human-readable detail for the failure. */
  detail?: string;
}

export interface TerminalSettings {
  fontFamily: string;
  fontSize: number;
  scrollback: number;
}

export interface TerminalInitMessage {
  type: 'init';
  sessionId: string | null;
  /** Full scrollback, replayed when the webview (re)attaches. */
  buffer: string;
  cols: number;
  rows: number;
  state: SessionState;
  cwd: string;
  /** Exit code, once the process has exited. */
  exitCode?: number;
  /** Present when the CLI could not be started. */
  error?: string;
  cli: CliInfo;
  settings: TerminalSettings;
  /** True when this init was caused by a reconnect rather than a new spawn. */
  reconnected: boolean;
}

export type HostToTerminalMessage =
  | TerminalInitMessage
  | { type: 'data'; sessionId: string; data: string }
  | { type: 'clear'; sessionId: string }
  | {
      type: 'status';
      sessionId: string | null;
      state: SessionState;
      exitCode?: number;
    }
  | { type: 'exit'; sessionId: string; exitCode: number }
  | { type: 'error'; sessionId: string; message: string }
  | { type: 'cli'; cli: CliInfo };

export type TerminalToHostMessage =
  /** `cols`/`rows` are the size the webview actually renders at. */
  | { type: 'ready'; cols?: number; rows?: number }
  | { type: 'attach'; sessionId: string | null; cols?: number; rows?: number }
  | { type: 'input'; sessionId: string; data: string }
  | { type: 'resize'; sessionId: string; cols: number; rows: number }
  | { type: 'clear'; sessionId: string }
  | { type: 'restart'; sessionId: string | null }
  | { type: 'copy'; text: string }
  | { type: 'paste'; sessionId: string; text: string }
  | { type: 'checkCli' }
  | { type: 'installCli' }
  | { type: 'disconnect'; sessionId: string };

const SESSION_STATES: ReadonlySet<string> = new Set<SessionState>([
  'starting',
  'running',
  'disconnected',
  'exited',
  'error',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** A usable terminal dimension, or `undefined` when absent or nonsense. */
function optionalDim(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : undefined;
}

/**
 * Validates a webview message.
 *
 * Webviews are the least trusted part of the extension, so a malformed or
 * unexpected message is dropped here rather than reaching the PTY. Returns
 * `null` for anything unrecognised.
 */
export function parseTerminalToHostMessage(
  raw: unknown,
): TerminalToHostMessage | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return null;
  }
  switch (raw.type) {
    case 'ready':
      return {
        type: 'ready',
        cols: optionalDim(raw.cols),
        rows: optionalDim(raw.rows),
      };
    case 'checkCli':
    case 'installCli':
      return { type: raw.type };
    case 'attach':
      return {
        type: 'attach',
        sessionId: isSessionId(raw.sessionId) ? raw.sessionId : null,
        cols: optionalDim(raw.cols),
        rows: optionalDim(raw.rows),
      };
    case 'restart':
      return {
        type: 'restart',
        sessionId: isSessionId(raw.sessionId) ? raw.sessionId : null,
      };
    case 'input':
      if (!isSessionId(raw.sessionId) || typeof raw.data !== 'string') {
        return null;
      }
      return { type: 'input', sessionId: raw.sessionId, data: raw.data };
    case 'paste':
      if (!isSessionId(raw.sessionId) || typeof raw.text !== 'string') {
        return null;
      }
      return { type: 'paste', sessionId: raw.sessionId, text: raw.text };
    case 'resize':
      if (
        !isSessionId(raw.sessionId) ||
        typeof raw.cols !== 'number' ||
        typeof raw.rows !== 'number' ||
        !Number.isFinite(raw.cols) ||
        !Number.isFinite(raw.rows)
      ) {
        return null;
      }
      return {
        type: 'resize',
        sessionId: raw.sessionId,
        cols: raw.cols,
        rows: raw.rows,
      };
    case 'clear':
      if (!isSessionId(raw.sessionId)) {
        return null;
      }
      return { type: 'clear', sessionId: raw.sessionId };
    case 'copy':
      if (typeof raw.text !== 'string') {
        return null;
      }
      return { type: 'copy', text: raw.text };
    case 'disconnect':
      if (!isSessionId(raw.sessionId)) {
        return null;
      }
      return { type: 'disconnect', sessionId: raw.sessionId };
    default:
      return null;
  }
}

export function isSessionState(value: unknown): value is SessionState {
  return typeof value === 'string' && SESSION_STATES.has(value);
}
