import * as pty from 'node-pty';
import type { IPty } from 'node-pty';
import { randomUUID } from 'node:crypto';
import { buildCliLaunch, type CliLaunchSpec } from './cliLaunch';

export type SessionState = 'starting' | 'running' | 'exited';

export interface PtySession {
  readonly id: string;
  readonly cwd: string;
  state: SessionState;
  pty: IPty | null;
  /** Bounded raw output, replayed when a webview attaches. */
  buffer: string;
  cols: number;
  rows: number;
  exitCode: number | null;
  exitSignal: number | string | null;
  startedAt: number;
  /** Pending output batch, flushed on the coalescing timer. */
  pending: string[];
  pendingChars: number;
  flushTimer: NodeJS.Timeout | null;
}

export interface SessionManagerOptions {
  /** How much scrollback to retain per session, in characters. */
  bufferLimit?: number;
  /** Coalescing window for output events, in ms. */
  flushIntervalMs?: number;
  /** How long to wait before forcing SIGKILL, in ms. 0 disables escalation. */
  killGraceMs?: number;
  /** Builds the spawn spec; injectable so tests can use a stub executable. */
  createLaunch?: (cwd: string) => CliLaunchSpec;
  /** Receives coalesced output for a session. */
  onData?: (sessionId: string, data: string) => void;
  /** Called once when the process exits. */
  onExit?: (sessionId: string, exitCode: number, signal: number | string | null) => void;
  /** Called once the PTY has been spawned. */
  onStart?: (sessionId: string) => void;
  /** Called when the PTY could not be started. */
  onError?: (sessionId: string, error: Error) => void;
}

const DEFAULT_BUFFER_LIMIT = 512 * 1024;
const DEFAULT_FLUSH_INTERVAL_MS = 16;
const DEFAULT_KILL_GRACE_MS = 2000;
/** Cap per coalescing window so one burst cannot allocate without bound. */
const MAX_PENDING_CHARS = 1024 * 1024;

/**
 * Owns every PTY for the terminal surface.
 *
 * Sessions are keyed by id from the start so adding tabs later only needs UI
 * work: the message contract and buffer store are already session-scoped.
 * The process, its scrollback, and its lifecycle all live in the extension
 * host, which is why hiding the webview cannot lose a session.
 */
export class PtySessionManager {
  private readonly sessions = new Map<string, PtySession>();
  private readonly bufferLimit: number;
  private readonly flushIntervalMs: number;
  private readonly killGraceMs: number;
  private readonly createLaunch: (cwd: string) => CliLaunchSpec;
  private readonly onData?: (sessionId: string, data: string) => void;
  private readonly onExit?: (
    sessionId: string,
    exitCode: number,
    signal: number | string | null,
  ) => void;
  private readonly onStart?: (sessionId: string) => void;
  private readonly onError?: (sessionId: string, error: Error) => void;
  private disposed = false;

  constructor(options: SessionManagerOptions = {}) {
    this.bufferLimit = options.bufferLimit ?? DEFAULT_BUFFER_LIMIT;
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.createLaunch =
      options.createLaunch ??
      ((cwd) =>
        buildCliLaunch({
          executable: 'gakrcli',
          heapSizeMb: 8192,
          cwd,
        }));
    this.onData = options.onData;
    this.onExit = options.onExit;
    this.onStart = options.onStart;
    this.onError = options.onError;
  }

  list(): PtySession[] {
    return [...this.sessions.values()];
  }

  getSession(id: string): PtySession | undefined {
    return this.sessions.get(id);
  }

  get size(): number {
    return this.sessions.size;
  }

  createSession(
    cwd: string,
    cols = 80,
    rows = 24,
    launch?: CliLaunchSpec,
  ): PtySession {
    if (this.disposed) {
      throw new Error('PtySessionManager has been disposed');
    }

    const session: PtySession = {
      id: randomUUID(),
      cwd,
      state: 'starting',
      pty: null,
      buffer: '',
      cols,
      rows,
      exitCode: null,
      exitSignal: null,
      startedAt: Date.now(),
      pending: [],
      pendingChars: 0,
      flushTimer: null,
    };
    this.sessions.set(session.id, session);

    try {
      const spec = launch ?? this.createLaunch(cwd);
      const child = pty.spawn(spec.file, spec.args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd: spec.cwd,
        env: spec.env as Record<string, string>,
      });

      session.pty = child;
      session.state = 'running';

      child.onData((data) => this.ingest(session, data));
      child.onExit(({ exitCode, signal }) =>
        this.handleExit(session, exitCode, signal ?? null),
      );

      this.onStart?.(session.id);
    } catch (error) {
      session.state = 'exited';
      this.onError?.(
        session.id,
        error instanceof Error ? error : new Error(String(error)),
      );
    }

    return session;
  }

  /** Buffers output and schedules one coalesced emit per window. */
  private ingest(session: PtySession, data: string): void {
    session.pending.push(data);
    session.pendingChars += data.length;
    // A burst larger than the cap is flushed early instead of growing the
    // pending list until the timer fires; ordering is preserved because the
    // flush drains everything queued so far.
    if (session.pendingChars >= MAX_PENDING_CHARS) {
      this.flush(session);
      return;
    }
    if (session.flushTimer) {
      return;
    }
    session.flushTimer = setTimeout(() => this.flush(session), this.flushIntervalMs);
  }

  /** Emits everything queued, preserving order. Never drops data. */
  private flush(session: PtySession): void {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer);
      session.flushTimer = null;
    }
    if (session.pendingChars === 0 && session.pending.length === 0) {
      return;
    }
    const chunk = session.pending.join('');
    session.pending.length = 0;
    session.pendingChars = 0;
    if (!chunk) {
      return;
    }
    session.buffer += chunk;
    if (session.buffer.length > this.bufferLimit) {
      session.buffer = session.buffer.slice(-this.bufferLimit);
    }
    this.onData?.(session.id, chunk);
  }

  private handleExit(
    session: PtySession,
    exitCode: number,
    signal: number | string | null,
  ): void {
    // A trailing partial batch must not be lost to the exit.
    this.flush(session);
    session.state = 'exited';
    session.exitCode = exitCode;
    session.exitSignal = signal;
    session.pty = null;
    this.onExit?.(session.id, exitCode, signal);
  }

  write(id: string, data: string): boolean {
    const session = this.sessions.get(id);
    if (!session?.pty || session.state !== 'running') {
      return false;
    }
    session.pty.write(data);
    return true;
  }

  resize(id: string, cols: number, rows: number): boolean {
    const session = this.sessions.get(id);
    if (!session?.pty || session.state !== 'running') {
      return false;
    }
    const safeCols = Math.max(1, Math.floor(cols));
    const safeRows = Math.max(1, Math.floor(rows));
    if (session.cols === safeCols && session.rows === safeRows) {
      return false;
    }
    try {
      session.pty.resize(safeCols, safeRows);
    } catch {
      // ConPTY rejects resizes during teardown; the session is going away.
      return false;
    }
    session.cols = safeCols;
    session.rows = safeRows;
    return true;
  }

  /** Full scrollback for a fresh webview. */
  getBuffer(id: string): string {
    return this.sessions.get(id)?.buffer ?? '';
  }

  /**
   * Drops stored scrollback without touching the process.
   *
   * The UI keeps its own rendered rows; this only stops a later replay from
   * resurrecting output the user asked to clear.
   */
  clearBuffer(id: string): void {
    const session = this.sessions.get(id);
    if (session) {
      session.buffer = '';
    }
  }

  /**
   * Terminates a session, escalating from a graceful signal to SIGKILL.
   *
   * ConPTY and some shells ignore the polite signal, and a PTY whose process
   * survives leaves an orphaned CLI behind, so the forced pass is not optional.
   */
  disposeSession(id: string): void {
    const session = this.sessions.get(id);
    if (!session) {
      return;
    }
    if (session.flushTimer) {
      clearTimeout(session.flushTimer);
      session.flushTimer = null;
    }
    session.pending.length = 0;
    this.terminate(session);
    session.state = 'exited';
    this.sessions.delete(id);
  }

  private terminate(session: PtySession): void {
    const child = session.pty;
    session.pty = null;
    if (!child) {
      return;
    }
    const pid = child.pid;
    try {
      child.kill();
    } catch {
      // Already dead.
    }
    // A non-positive pid has no process to escalate to. ConPTY reports pid 0,
    // and signalling 0 targets the current process group, which would kill
    // the extension host instead of the terminal.
    if (this.killGraceMs <= 0 || typeof pid !== 'number' || pid <= 0) {
      return;
    }
    // If the process is still alive after the grace period, force it down.
    const timer = setTimeout(() => {
      if (!this.isAlive(pid)) {
        return;
      }
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Exited between the check and the signal.
      }
    }, this.killGraceMs);
    timer.unref?.();
  }

  private isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const id of [...this.sessions.keys()]) {
      this.disposeSession(id);
    }
  }
}
