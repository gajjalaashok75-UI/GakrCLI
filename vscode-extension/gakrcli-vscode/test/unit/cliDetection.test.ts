import { describe, expect, it } from 'vitest';
import {
  detectCli,
  npmGuidance,
  parseVersion,
  INSTALL_COMMAND,
  type ExecFn,
} from '../../src/terminal/cliDetection';

const execReturning = (stdout: string): ExecFn => async () => ({ stdout, stderr: '' });

describe('parseVersion', () => {
  it('reads a bare version', () => {
    expect(parseVersion('0.6.1')).toBe('0.6.1');
  });

  it('reads a version with a name suffix', () => {
    expect(parseVersion('0.6.1 (GakrCLI)\n')).toBe('0.6.1');
  });

  it('strips ANSI colour codes', () => {
    expect(parseVersion('\u001B[32mv1.2.3\u001B[0m')).toBe('1.2.3');
  });

  it('returns null when no version is present', () => {
    expect(parseVersion('command not found')).toBeNull();
  });
});

describe('detectCli', () => {
  it('reports the resolved path and version', async () => {
    const info = await detectCli({
      executable: 'gakrcli',
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      exists: (candidate) => candidate === '/usr/bin/gakrcli',
      exec: execReturning('0.6.1'),
    });
    expect(info.executable).toBe('/usr/bin/gakrcli');
    expect(info.version).toBe('0.6.1');
    expect(info.problem).toBeUndefined();
  });

  it('reports missing when the binary is absent', async () => {
    const info = await detectCli({
      executable: 'gakrcli',
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      exists: () => false,
      exec: execReturning('0.6.1'),
    });
    expect(info.executable).toBeNull();
    expect(info.problem).toBe('missing');
  });

  it('reports permission failures distinctly', async () => {
    const info = await detectCli({
      executable: 'gakrcli',
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      exists: () => true,
      exec: async () => {
        throw Object.assign(new Error('spawn EACCES'), { code: 'EACCES' });
      },
    });
    expect(info.problem).toBe('permission');
    expect(info.detail).toContain('Permission denied');
  });

  it('reports invalid-path when the binary runs but prints no version', async () => {
    const info = await detectCli({
      executable: 'gakrcli',
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      exists: () => true,
      exec: execReturning('Segmentation fault'),
    });
    expect(info.problem).toBe('invalid-path');
    expect(info.executable).toBe('/usr/bin/gakrcli');
  });

  it('passes leading wrapper args before --version', async () => {
    const calls: string[][] = [];
    await detectCli({
      executable: 'node /opt/cli.mjs',
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      exists: (candidate) => candidate === '/usr/bin/node',
      exec: async (_command, args) => {
        calls.push(args);
        return { stdout: '1.0.0', stderr: '' };
      },
    });
    expect(calls[0]).toEqual(['/opt/cli.mjs', '--version']);
  });

  it('resolves a Windows .cmd shim', async () => {
    const info = await detectCli({
      executable: 'gakrcli',
      platform: 'win32',
      env: { PATH: 'C:\\bin', PATHEXT: '.CMD' },
      exists: (candidate) => candidate === 'C:\\bin\\gakrcli.CMD',
      exec: execReturning('0.6.1'),
    });
    expect(info.executable).toBe('C:\\bin\\gakrcli.CMD');
    expect(info.version).toBe('0.6.1');
  });
});

describe('install guidance', () => {
  it('names the exact install command', () => {
    expect(INSTALL_COMMAND).toBe('npm install -g @gakr-gakr/gakrcli');
  });

  it('gives platform-appropriate npm guidance', () => {
    expect(npmGuidance('win32')).toContain('nodejs.org');
    expect(npmGuidance('linux')).toContain('nodejs.org');
  });
});
