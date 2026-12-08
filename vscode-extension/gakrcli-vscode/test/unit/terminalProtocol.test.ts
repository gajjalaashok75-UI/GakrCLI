import { describe, expect, it } from 'vitest';
import {
  isSessionState,
  parseTerminalToHostMessage,
} from '../../src/terminal/protocol';

describe('parseTerminalToHostMessage', () => {
  it('accepts the no-payload messages', () => {
    for (const type of ['ready', 'checkCli', 'installCli'] as const) {
      expect(parseTerminalToHostMessage({ type })).toEqual({ type });
    }
  });

  it('rejects non-objects and unknown types', () => {
    expect(parseTerminalToHostMessage(null)).toBeNull();
    expect(parseTerminalToHostMessage('ready')).toBeNull();
    expect(parseTerminalToHostMessage({})).toBeNull();
    expect(parseTerminalToHostMessage({ type: 'nope' })).toBeNull();
    expect(parseTerminalToHostMessage({ type: 42 })).toBeNull();
  });

  it('requires a session id for input', () => {
    expect(parseTerminalToHostMessage({ type: 'input', data: 'x' })).toBeNull();
    expect(parseTerminalToHostMessage({ type: 'input', sessionId: '', data: 'x' })).toBeNull();
    expect(parseTerminalToHostMessage({ type: 'input', sessionId: 's', data: 1 })).toBeNull();
    expect(parseTerminalToHostMessage({ type: 'input', sessionId: 's', data: 'x' })).toEqual({
      type: 'input',
      sessionId: 's',
      data: 'x',
    });
  });

  it('validates resize dimensions', () => {
    expect(
      parseTerminalToHostMessage({ type: 'resize', sessionId: 's', cols: 80 }),
    ).toBeNull();
    expect(
      parseTerminalToHostMessage({
        type: 'resize',
        sessionId: 's',
        cols: Number.NaN,
        rows: 24,
      }),
    ).toBeNull();
    expect(
      parseTerminalToHostMessage({
        type: 'resize',
        sessionId: 's',
        cols: 80,
        rows: 24,
      }),
    ).toEqual({ type: 'resize', sessionId: 's', cols: 80, rows: 24 });
  });

  it('accepts attach/restart with a null session', () => {
    expect(parseTerminalToHostMessage({ type: 'attach', sessionId: null })).toEqual({
      type: 'attach',
      sessionId: null,
    });
    expect(parseTerminalToHostMessage({ type: 'restart' })).toEqual({
      type: 'restart',
      sessionId: null,
    });
  });

  it('validates paste and copy payloads', () => {
    expect(parseTerminalToHostMessage({ type: 'paste', sessionId: 's' })).toBeNull();
    expect(
      parseTerminalToHostMessage({ type: 'paste', sessionId: 's', text: 'hi' }),
    ).toEqual({ type: 'paste', sessionId: 's', text: 'hi' });
    expect(parseTerminalToHostMessage({ type: 'copy', text: 5 })).toBeNull();
    expect(parseTerminalToHostMessage({ type: 'copy', text: 'hi' })).toEqual({
      type: 'copy',
      text: 'hi',
    });
  });

  it('requires a session id for clear', () => {
    expect(parseTerminalToHostMessage({ type: 'clear' })).toBeNull();
    expect(parseTerminalToHostMessage({ type: 'clear', sessionId: 's' })).toEqual({
      type: 'clear',
      sessionId: 's',
    });
  });

  it('requires a session id for disconnect', () => {
    expect(parseTerminalToHostMessage({ type: 'disconnect' })).toBeNull();
    expect(parseTerminalToHostMessage({ type: 'disconnect', sessionId: '' })).toBeNull();
    expect(parseTerminalToHostMessage({ type: 'disconnect', sessionId: 's' })).toEqual({
      type: 'disconnect',
      sessionId: 's',
    });
  });
});

describe('isSessionState', () => {
  it('recognises every documented state', () => {
    for (const state of ['starting', 'running', 'disconnected', 'exited', 'error']) {
      expect(isSessionState(state)).toBe(true);
    }
  });

  it('rejects unknown values', () => {
    expect(isSessionState('missing')).toBe(false);
    expect(isSessionState(null)).toBe(false);
  });
});
