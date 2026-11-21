import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CLI_EXECUTABLE,
  parseCliCommand,
  resolveCliCommand,
  resolveCliExecutable,
} from '../../src/settings/cliExecutable';

describe('resolveCliExecutable', () => {
  it('uses a configured wrapper when it is non-empty', () => {
    const config = {
      get: (_key: string, _defaultValue?: string) => '  C:\\Tools\\gakrcli.cmd  ',
    };

    expect(resolveCliExecutable(config)).toBe('C:\\Tools\\gakrcli.cmd');
  });

  it('falls back to gakrcli when the wrapper is empty', () => {
    const config = {
      get: (_key: string, _defaultValue?: string) => '   ',
    };

    expect(resolveCliExecutable(config)).toBe('gakrcli');
  });
});

describe('parseCliCommand', () => {
  it('defaults to the bundled binary when unset', () => {
    expect(parseCliCommand('')).toEqual({ executable: DEFAULT_CLI_EXECUTABLE, args: [] });
    expect(parseCliCommand('   ')).toEqual({ executable: DEFAULT_CLI_EXECUTABLE, args: [] });
  });

  it('keeps a plain path intact', () => {
    expect(parseCliCommand('/usr/local/bin/gakrcli')).toEqual({
      executable: '/usr/local/bin/gakrcli',
      args: [],
    });
  });

  it('splits a wrapper command into executable and leading args', () => {
    expect(parseCliCommand('node /opt/cli/dist/cli.mjs')).toEqual({
      executable: 'node',
      args: ['/opt/cli/dist/cli.mjs'],
    });
  });

  it('honours quoted paths containing spaces', () => {
    expect(parseCliCommand('node "/Applications/My App/cli.mjs" --flag')).toEqual({
      executable: 'node',
      args: ['/Applications/My App/cli.mjs', '--flag'],
    });
    expect(parseCliCommand("'/opt/my app/cli'")).toEqual({
      executable: '/opt/my app/cli',
      args: [],
    });
  });
});

describe('resolveCliCommand', () => {
  it('returns executable plus args from the setting', () => {
    const config = { get: (_key: string, _defaultValue?: string) => 'npx gakrcli' };
    expect(resolveCliCommand(config)).toEqual({ executable: 'npx', args: ['gakrcli'] });
  });

  it('falls back to the default binary', () => {
    const config = { get: (_key: string, _defaultValue?: string) => '' };
    expect(resolveCliCommand(config)).toEqual({
      executable: DEFAULT_CLI_EXECUTABLE,
      args: [],
    });
  });
});
