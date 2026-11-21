import { describe, it, expect, afterEach } from 'vitest';
import {
  buildCliLaunch,
  buildExecFileInvocation,
  DISABLE_HEAP_RELAUNCH_ENV,
  HEAP_SIZE_ENV,
  resolveExecutable,
  resolveHeapSizeMb,
} from '../../src/terminal/cliLaunch';

describe('buildCliLaunch', () => {
  it('disables the launcher self-relaunch and passes the heap limit via NODE_OPTIONS', () => {
    const spec = buildCliLaunch({
      executable: 'gakrcli',
      heapSizeMb: 4096,
      cwd: '/tmp',
      baseEnv: {},
      platform: 'linux',
    });

    expect(spec.env[DISABLE_HEAP_RELAUNCH_ENV]).toBe('1');
    expect(spec.env.NODE_OPTIONS).toContain('--max-old-space-size=4096');
    expect(spec.env.TERM).toBe('xterm-256color');
    expect(spec.file).toBe('gakrcli');
    expect(spec.args).toEqual([]);
    expect(spec.cwd).toBe('/tmp');
  });

  it('keeps an inherited heap limit instead of adding a second one', () => {
    const spec = buildCliLaunch({
      executable: 'gakrcli',
      heapSizeMb: 8192,
      cwd: '/tmp',
      baseEnv: { NODE_OPTIONS: '--max-old-space-size=2048 --no-warnings' },
      platform: 'linux',
    });

    const matches = (spec.env.NODE_OPTIONS ?? '').match(/--max-old-space-size/g);
    expect(matches).toHaveLength(1);
    expect(spec.env.NODE_OPTIONS).toContain('--no-warnings');
  });

  it('goes through cmd.exe on Windows so .cmd shims resolve', () => {
    const spec = buildCliLaunch({
      executable: 'C:\\Program Files\\gakrcli\\gakrcli.cmd',
      heapSizeMb: 8192,
      cwd: 'C:\\work',
      extraArgs: ['--version'],
      baseEnv: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' },
      platform: 'win32',
    });

    expect(spec.file).toBe('C:\\Windows\\system32\\cmd.exe');
    // The shim path stays unquoted: node-pty quotes spaced arguments itself,
    // and pre-quoting makes cmd.exe treat the quotes as literal characters.
    expect(spec.args.slice(0, 3)).toEqual([
      '/c',
      'C:\\Program Files\\gakrcli\\gakrcli.cmd',
      '--version',
    ]);
  });

  it('appends extra args on POSIX without a shell', () => {
    const spec = buildCliLaunch({
      executable: '/usr/local/bin/gakrcli',
      heapSizeMb: 1024,
      cwd: '/tmp',
      extraArgs: ['--version'],
      baseEnv: {},
      platform: 'darwin',
    });

    expect(spec.file).toBe('/usr/local/bin/gakrcli');
    expect(spec.args).toEqual(['--version']);
  });
});

describe('buildExecFileInvocation', () => {
  it('routes a Windows batch shim through cmd.exe /c unquoted', () => {
    const invocation = buildExecFileInvocation(
      'C:\\Users\\me\\AppData\\Roaming\\npm\\gakrcli.CMD',
      ['--version'],
      { platform: 'win32', env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } },
    );

    expect(invocation.file).toBe('C:\\Windows\\system32\\cmd.exe');
    expect(invocation.args).toEqual([
      '/c',
      'C:\\Users\\me\\AppData\\Roaming\\npm\\gakrcli.CMD',
      '--version',
    ]);
  });

  it('matches .bat case-insensitively', () => {
    const invocation = buildExecFileInvocation('C:\\bin\\gakrcli.BaT', [], {
      platform: 'win32',
      env: {},
    });
    expect(invocation.file).toBe('cmd.exe');
    expect(invocation.args).toEqual(['/c', 'C:\\bin\\gakrcli.BaT']);
  });

  it('runs real executables directly on Windows', () => {
    const invocation = buildExecFileInvocation('C:\\bin\\gakrcli.exe', ['--version'], {
      platform: 'win32',
      env: {},
    });
    expect(invocation.file).toBe('C:\\bin\\gakrcli.exe');
    expect(invocation.args).toEqual(['--version']);
  });

  it('leaves POSIX commands untouched', () => {
    const invocation = buildExecFileInvocation('/usr/local/bin/gakrcli', ['--version'], {
      platform: 'linux',
      env: {},
    });
    expect(invocation.file).toBe('/usr/local/bin/gakrcli');
    expect(invocation.args).toEqual(['--version']);
  });
});

describe('resolveExecutable', () => {
  const exists = (present: string[]) => (candidate: string) =>
    present.includes(candidate);

  it('finds a bare command on PATH', () => {
    const found = resolveExecutable('gakrcli', {
      platform: 'linux',
      env: { PATH: '/usr/bin:/usr/local/bin' },
      exists: exists(['/usr/local/bin/gakrcli']),
    });
    expect(found).toBe('/usr/local/bin/gakrcli');
  });

  it('returns null when the command is not on PATH', () => {
    const found = resolveExecutable('gakrcli', {
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      exists: exists([]),
    });
    expect(found).toBeNull();
  });

  it('accepts an absolute path that exists', () => {
    const found = resolveExecutable('/opt/gakrcli', {
      platform: 'linux',
      env: {},
      exists: exists(['/opt/gakrcli']),
    });
    expect(found).toBe('/opt/gakrcli');
  });

  it('rejects an absolute path that does not exist', () => {
    const found = resolveExecutable('/opt/missing', {
      platform: 'linux',
      env: {},
      exists: exists([]),
    });
    expect(found).toBeNull();
  });

  it('tries PATHEXT entries on Windows', () => {
    const found = resolveExecutable('gakrcli', {
      platform: 'win32',
      env: { Path: 'C:\\bin', PATHEXT: '.EXE;.CMD' },
      exists: exists(['C:\\bin\\gakrcli.CMD']),
    });
    expect(found).toBe('C:\\bin\\gakrcli.CMD');
  });
});

describe('resolveHeapSizeMb', () => {
  it('prefers the launcher env var over the configured value', () => {
    expect(resolveHeapSizeMb(4096, { [HEAP_SIZE_ENV]: '2048' })).toBe(2048);
  });

  it('falls back to the configured value when the env var is absent', () => {
    expect(resolveHeapSizeMb(4096, {})).toBe(4096);
  });

  it('ignores an unusable env value', () => {
    expect(resolveHeapSizeMb(4096, { [HEAP_SIZE_ENV]: 'not-a-number' })).toBe(4096);
    expect(resolveHeapSizeMb(4096, { [HEAP_SIZE_ENV]: '0' })).toBe(4096);
  });

  it('applies the env value to NODE_OPTIONS and keeps the env contract', () => {
    const spec = buildCliLaunch({
      executable: 'gakrcli',
      heapSizeMb: 4096,
      cwd: '/tmp',
      platform: 'linux',
      baseEnv: { [HEAP_SIZE_ENV]: '2048' },
    });
    expect(spec.env.NODE_OPTIONS).toContain('--max-old-space-size=2048');
    expect(spec.env[HEAP_SIZE_ENV]).toBe('2048');
    expect(spec.env[DISABLE_HEAP_RELAUNCH_ENV]).toBe('1');
  });
});
