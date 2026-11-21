import { describe, it, expect } from 'vitest';
import { shouldSkipShell } from '../../webview/src/terminal/keymap';

const key = (k: string, mods: { ctrl?: boolean; meta?: boolean } = {}) => ({
  key: k,
  ctrlKey: Boolean(mods.ctrl),
  metaKey: Boolean(mods.meta),
});

describe('shouldSkipShell (Linux/Windows)', () => {
  it('sends Ctrl+C to the PTY so interrupt works', () => {
    expect(shouldSkipShell(key('c', { ctrl: true }), 'other')).toBe(false);
  });

  it('sends Ctrl+D to the PTY so EOF works', () => {
    expect(shouldSkipShell(key('d', { ctrl: true }), 'other')).toBe(false);
  });

  it('sends Ctrl+R to the PTY so reverse search works', () => {
    expect(shouldSkipShell(key('r', { ctrl: true }), 'other')).toBe(false);
  });

  it('leaves plain typing with the PTY', () => {
    expect(shouldSkipShell(key('a'), 'other')).toBe(false);
    expect(shouldSkipShell(key('Enter'), 'other')).toBe(false);
    expect(shouldSkipShell(key('Escape'), 'other')).toBe(false);
  });

  it('claims workbench chords', () => {
    for (const k of ['p', 'b', 'j', '`']) {
      expect(shouldSkipShell(key(k, { ctrl: true }), 'other')).toBe(true);
    }
  });

  it('is case-insensitive for workbench chords', () => {
    expect(shouldSkipShell(key('P', { ctrl: true }), 'other')).toBe(true);
  });

  it('ignores the meta key on non-mac platforms', () => {
    expect(shouldSkipShell(key('p', { meta: true }), 'other')).toBe(false);
  });
});

describe('shouldSkipShell (macOS)', () => {
  it('claims Cmd+C so copy works instead of sending interrupt', () => {
    expect(shouldSkipShell(key('c', { meta: true }), 'mac')).toBe(true);
  });

  it('claims Cmd+V, Cmd+A and workbench chords', () => {
    for (const k of ['v', 'a', 'p', 'b', 'j', '`']) {
      expect(shouldSkipShell(key(k, { meta: true }), 'mac')).toBe(true);
    }
  });

  it('still sends Ctrl+C to the PTY on macOS', () => {
    expect(shouldSkipShell(key('c', { ctrl: true }), 'mac')).toBe(false);
  });

  it('sends Ctrl+K and Ctrl+U to the PTY (readline editing)', () => {
    expect(shouldSkipShell(key('k', { ctrl: true }), 'mac')).toBe(false);
    expect(shouldSkipShell(key('u', { ctrl: true }), 'mac')).toBe(false);
  });
});
