import { describe, it, expect, afterEach } from 'vitest';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PtySessionManager } from '../../src/terminal/ptySessionManager';
import type { CliLaunchSpec } from '../../src/terminal/cliLaunch';

/**
 * These tests drive a real PTY, so they need a POSIX shell. Linux and macOS
 * always have one at /bin/sh; stock Windows does not, so fall back to the
 * shell Git for Windows ships. Without either, the suite is skipped rather
 * than failing on a host that cannot run it.
 */
const WINDOWS_POSIX_SHELLS = [
  'C:/Program Files/Git/bin/bash.exe',
  'C:/Program Files/Git/usr/bin/bash.exe',
  'C:/Program Files (x86)/Git/bin/bash.exe',
];

const shellPath =
  process.platform === 'win32'
    ? WINDOWS_POSIX_SHELLS.find((candidate) => existsSync(candidate))
    : '/bin/sh';

/** /tmp is a POSIX path; node-pty needs a real directory on Windows. */
const cwd = process.platform === 'win32' ? tmpdir() : '/tmp';

const shell = (script: string): CliLaunchSpec => ({
  file: shellPath ?? '/bin/sh',
  args: ['-c', script],
  env: { ...process.env, TERM: 'xterm-256color' } as NodeJS.ProcessEnv,
  cwd,
});

function waitFor(
  predicate: () => boolean,
  timeoutMs = 5000,
): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (predicate()) {
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        reject(new Error('timed out waiting for condition'));
      } else {
        setTimeout(tick, 10);
      }
    };
    tick();
  });
}

describe.skipIf(!shellPath)('PtySessionManager', () => {
  let manager: PtySessionManager | undefined;

  afterEach(() => {
    manager?.dispose();
    manager = undefined;
  });

  it('spawns a real PTY and streams its output', async () => {
    const chunks: string[] = [];
    manager = new PtySessionManager({
      onData: (_id, data) => chunks.push(data),
    });

    const session = manager.createSession(cwd, 80, 24, shell('echo PTY_HELLO'));
    expect(session.state).toBe('running');

    await waitFor(() => chunks.join('').includes('PTY_HELLO'));
    expect(chunks.join('')).toContain('PTY_HELLO');
  });

  it('reports the real exit code and marks the session exited', async () => {
    const exits: Array<{ id: string; code: number }> = [];
    manager = new PtySessionManager({
      onExit: (id, code) => exits.push({ id, code }),
    });

    const session = manager.createSession(cwd, 80, 24, shell('exit 7'));
    await waitFor(() => exits.length === 1);

    expect(exits[0].code).toBe(7);
    expect(manager.getSession(session.id)?.state).toBe('exited');
  });

  it('forwards keystrokes to the PTY', async () => {
    const chunks: string[] = [];
    manager = new PtySessionManager({
      onData: (_id, data) => chunks.push(data),
    });

    // `read` blocks until the manager writes a line into the PTY.
    const session = manager.createSession(
      cwd,
      80,
      24,
      shell('read line; echo "GOT:$line"'),
    );

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(manager.write(session.id, 'typed-input\r')).toBe(true);

    await waitFor(() => chunks.join('').includes('GOT:typed-input'));
    expect(chunks.join('')).toContain('GOT:typed-input');
  });

  it('resizes the PTY and reflects the new geometry', async () => {
    const chunks: string[] = [];
    manager = new PtySessionManager({
      onData: (_id, data) => chunks.push(data),
    });

    const session = manager.createSession(
      cwd,
      80,
      24,
      shell('sleep 0.3; stty size'),
    );

    expect(manager.resize(session.id, 120, 40)).toBe(true);
    expect(session.cols).toBe(120);
    expect(session.rows).toBe(40);

    // `stty size` prints rows then columns.
    await waitFor(() => /40\s+120/.test(chunks.join('')));
    expect(chunks.join('')).toMatch(/40\s+120/);
  });

  it('ignores redundant resizes', () => {
    manager = new PtySessionManager();
    const session = manager.createSession(cwd, 80, 24, shell('sleep 5'));

    expect(manager.resize(session.id, 80, 24)).toBe(false);
    expect(manager.resize(session.id, 100, 30)).toBe(true);
  });

  it('replays buffered output to a reattached consumer', async () => {
    const chunks: string[] = [];
    manager = new PtySessionManager({
      onData: (_id, data) => chunks.push(data),
    });

    const session = manager.createSession(cwd, 80, 24, shell('echo BUFFERED_LINE'));
    await waitFor(() => chunks.join('').includes('BUFFERED_LINE'));

    // A fresh webview gets the same bytes from the host-owned buffer.
    expect(manager.getBuffer(session.id)).toContain('BUFFERED_LINE');
  });

  it('keeps the buffer bounded', async () => {
    manager = new PtySessionManager({ bufferLimit: 200 });
    const session = manager.createSession(
      cwd,
      80,
      24,
      shell('printf "x%.0s" $(seq 1 5000); sleep 0.2'),
    );

    await waitFor(() => manager!.getBuffer(session.id).length > 0);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(manager.getBuffer(session.id).length).toBeLessThanOrEqual(200);
  });

  it('keeps sessions isolated by id', async () => {
    manager = new PtySessionManager();
    const first = manager.createSession(cwd, 80, 24, shell('sleep 5'));
    const second = manager.createSession(cwd, 80, 24, shell('sleep 5'));

    expect(first.id).not.toBe(second.id);
    expect(manager.size).toBe(2);

    manager.disposeSession(first.id);
    expect(manager.size).toBe(1);
    expect(manager.getSession(second.id)?.state).toBe('running');
  });

  it('surfaces a missing binary as an exit rather than throwing', async () => {
    const errors: Error[] = [];
    const exits: number[] = [];
    manager = new PtySessionManager({
      onError: (_id, error) => errors.push(error),
      onExit: (_id, code) => exits.push(code),
    });

    // POSIX: node-pty starts a process even for a missing path and exits 1.
    // Windows: ConPTY refuses to start it and node-pty throws, which the
    // manager reports through onError. Either way the view provider guards
    // this by resolving the executable before spawning.
    const session = manager.createSession(cwd, 80, 24, {
      file: '/nonexistent/definitely-not-a-binary',
      args: [],
      env: process.env as NodeJS.ProcessEnv,
      cwd,
    });

    await waitFor(() => manager!.getSession(session.id)?.state === 'exited');
    if (process.platform === 'win32') {
      expect(errors).toHaveLength(1);
      expect(exits).toHaveLength(0);
    } else {
      expect(errors).toHaveLength(0);
      expect(exits[0]).toBe(1);
    }
  });

  it('refuses writes to a session that has exited', async () => {
    manager = new PtySessionManager();
    const session = manager.createSession(cwd, 80, 24, shell('exit 0'));

    await waitFor(() => manager!.getSession(session.id)?.state === 'exited');
    expect(manager.write(session.id, 'ignored')).toBe(false);
  });

  it('kills the process when a session is disposed', async () => {
    manager = new PtySessionManager();
    const session = manager.createSession(cwd, 80, 24, shell('sleep 30'));

    manager.disposeSession(session.id);
    expect(manager.getSession(session.id)).toBeUndefined();
    expect(manager.size).toBe(0);
  });

  it('disposes every session at once', () => {
    manager = new PtySessionManager();
    manager.createSession(cwd, 80, 24, shell('sleep 30'));
    manager.createSession(cwd, 80, 24, shell('sleep 30'));

    manager.dispose();
    expect(manager.size).toBe(0);
    expect(() => manager!.createSession(cwd)).toThrow(/disposed/);
  });
});

describe.skipIf(!shellPath)('PtySessionManager (Phase 2 lifecycle)', () => {
  let manager: PtySessionManager | undefined;

  afterEach(() => {
    manager?.dispose();
    manager = undefined;
  });

  it('coalesces rapid output into fewer messages without dropping data', async () => {
    const chunks: string[] = [];
    manager = new PtySessionManager({
      onData: (_id, data) => chunks.push(data),
      flushIntervalMs: 16,
    });
    const session = manager.createSession(
      cwd,
      80,
      24,
      shell('for i in $(seq 1 200); do printf "line-%s\\n" "$i"; done'),
    );

    await waitFor(() => manager?.getSession(session.id)?.state === 'exited');
    const joined = chunks.join('');
    for (let i = 1; i <= 200; i += 1) {
      expect(joined).toContain(`line-${i}`);
    }
    // 200 writes must not produce 200 messages.
    expect(chunks.length).toBeLessThan(200);
  });

  it('preserves output ordering across batches', async () => {
    const chunks: string[] = [];
    manager = new PtySessionManager({
      onData: (_id, data) => chunks.push(data),
      flushIntervalMs: 5,
    });
    manager.createSession(
      cwd,
      80,
      24,
      shell('printf "A"; sleep 0.05; printf "B"; sleep 0.05; printf "C"'),
    );

    // ConPTY prepends escape sequences (including an OSC title with the shell
    // path) that contain A/B/C, so strip them before waiting or comparing.
    const plain = (): string =>
      chunks
        .join('')
        .replace(/\u001b\][^\u0007]*\u0007/g, '')
        .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '');

    await waitFor(() => plain().replace(/[^ABC]/g, '') === 'ABC');
    expect(plain().replace(/[^ABC]/g, '')).toBe('ABC');
  });

  it('reports the exit code and signal once', async () => {
    const exits: Array<{ code: number; signal: number | string | null }> = [];
    manager = new PtySessionManager({
      onExit: (_id, exitCode, signal) => exits.push({ code: exitCode, signal }),
    });
    const session = manager.createSession(cwd, 80, 24, shell('exit 7'));

    await waitFor(() => exits.length > 0);
    expect(exits).toHaveLength(1);
    expect(exits[0].code).toBe(7);
    expect(manager.getSession(session.id)?.state).toBe('exited');
  });

  it('flushes buffered output before reporting the exit', async () => {
    const order: string[] = [];
    manager = new PtySessionManager({
      onData: () => order.push('data'),
      onExit: () => order.push('exit'),
      flushIntervalMs: 50,
    });
    manager.createSession(cwd, 80, 24, shell('printf "bye"; exit 0'));

    await waitFor(() => order.includes('exit'));
    expect(order.indexOf('data')).toBeLessThan(order.indexOf('exit'));
  });

  it('removes the session and its process on disposeSession', async () => {
    manager = new PtySessionManager();
    const session = manager.createSession(cwd, 80, 24, shell('sleep 60'));
    await waitFor(() => manager?.getSession(session.id)?.state === 'running');
    const pid = manager.getSession(session.id)?.pty?.pid;

    manager.disposeSession(session.id);
    expect(manager.getSession(session.id)).toBeUndefined();
    expect(manager.size).toBe(0);

    // ConPTY reports pid 0, which process.kill treats as the current process
    // group, so there is no per-process liveness check to make there.
    if (pid !== undefined && pid > 0) {
      await waitFor(() => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      });
    }
  });

  it('clears scrollback without killing the process', async () => {
    manager = new PtySessionManager({ onData: () => undefined });
    // `read` keeps the shell alive and answering; ConPTY does not echo writes
    // for a child that never reads stdin, so the output must come from the
    // shell itself.
    const session = manager.createSession(
      cwd,
      80,
      24,
      shell('while read line; do echo "seen:$line"; done'),
    );
    await waitFor(() => manager?.getSession(session.id)?.state === 'running');
    manager.write(session.id, 'hello\r');
    await waitFor(() => (manager?.getBuffer(session.id) ?? '').includes('seen:hello'));

    manager.clearBuffer(session.id);
    expect(manager.getBuffer(session.id)).toBe('');
    expect(manager.getSession(session.id)?.state).toBe('running');
  });

  it('ignores writes and resizes for an exited session', async () => {
    manager = new PtySessionManager();
    const session = manager.createSession(cwd, 80, 24, shell('exit 0'));
    await waitFor(() => manager?.getSession(session.id)?.state === 'exited');

    expect(manager.write(session.id, 'x')).toBe(false);
    expect(manager.resize(session.id, 100, 40)).toBe(false);
  });

  it('rejects writes for an unknown session id', () => {
    manager = new PtySessionManager();
    expect(manager.write('does-not-exist', 'x')).toBe(false);
    expect(manager.resize('does-not-exist', 10, 10)).toBe(false);
  });

  it('tracks the last requested size', async () => {
    manager = new PtySessionManager();
    const session = manager.createSession(cwd, 80, 24, shell('sleep 60'));
    await waitFor(() => manager?.getSession(session.id)?.state === 'running');

    expect(manager.resize(session.id, 120, 40)).toBe(true);
    expect(manager.getSession(session.id)?.cols).toBe(120);
    expect(manager.getSession(session.id)?.rows).toBe(40);
    // Same size again is a no-op, so the UI cannot spam ConPTY.
    expect(manager.resize(session.id, 120, 40)).toBe(false);
  });

  it('clamps nonsensical resize values', async () => {
    manager = new PtySessionManager();
    const session = manager.createSession(cwd, 80, 24, shell('sleep 60'));
    await waitFor(() => manager?.getSession(session.id)?.state === 'running');

    expect(manager.resize(session.id, 0, 0)).toBe(true);
    expect(manager.getSession(session.id)?.cols).toBe(1);
    expect(manager.getSession(session.id)?.rows).toBe(1);
  });

  it('disposes every session on manager dispose', async () => {
    const local = new PtySessionManager();
    const a = local.createSession(cwd, 80, 24, shell('sleep 60'));
    await waitFor(() => local.getSession(a.id)?.state === 'running');
    local.dispose();
    expect(local.size).toBe(0);
    expect(() => local.createSession(cwd)).toThrow(/disposed/);
  });

  // On POSIX node-pty does not throw for a missing binary: it starts and exits
  // with code 1. On Windows ConPTY rejects it synchronously, so the manager
  // reports onError instead. This is why callers must resolve the executable
  // before spawning.
  it('reports a missing binary without throwing', async () => {
    const exits: number[] = [];
    const errors: Error[] = [];
    manager = new PtySessionManager({
      onExit: (_id, exitCode) => exits.push(exitCode),
      onError: (_id, error) => errors.push(error),
    });
    const session = manager.createSession(cwd, 80, 24, {
      file: '/nonexistent/definitely-not-here',
      args: [],
      env: process.env,
      cwd,
    });
    await waitFor(() => manager?.getSession(session.id)?.state === 'exited');
    if (process.platform === 'win32') {
      expect(errors).toHaveLength(1);
    } else {
      expect(exits).toEqual([1]);
    }
  });

  it('bounds stored scrollback to the configured limit', async () => {
    manager = new PtySessionManager({ bufferLimit: 256, onData: () => undefined });
    const session = manager.createSession(
      cwd,
      80,
      24,
      shell('for i in $(seq 1 100); do printf "abcdefghij"; done'),
    );
    await waitFor(() => manager?.getSession(session.id)?.state === 'exited');
    expect((manager.getBuffer(session.id) ?? '').length).toBeLessThanOrEqual(256);
  });
});
