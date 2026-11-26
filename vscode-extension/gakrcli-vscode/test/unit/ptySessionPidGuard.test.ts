import { describe, it, expect, vi, afterEach } from 'vitest';
import { PtySessionManager } from '../../src/terminal/ptySessionManager';

const { fakePty } = vi.hoisted(() => ({
  fakePty: {
    // ConPTY reports pid 0 for a session it started.
    pid: 0,
    kill: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    onData: vi.fn(),
    onExit: vi.fn(),
  },
}));

vi.mock('node-pty', () => ({ spawn: () => fakePty }));

describe('PtySessionManager pid guard', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fakePty.kill.mockClear();
  });

  it('never signals pid 0 when escalating a disposed session', () => {
    // process.kill(0, …) targets the current process group, so escalating a
    // pid-less ConPTY session would kill the extension host itself.
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    vi.useFakeTimers();

    const manager = new PtySessionManager({ killGraceMs: 10 });
    const session = manager.createSession(process.cwd());
    manager.disposeSession(session.id);
    vi.advanceTimersByTime(100);

    expect(fakePty.kill).toHaveBeenCalled();
    expect(killSpy.mock.calls.filter(([pid]) => pid === 0)).toEqual([]);
    manager.dispose();
  });
});
