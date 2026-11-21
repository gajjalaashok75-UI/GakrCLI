/**
 * Decides whether a key event belongs to VS Code instead of the terminal.
 *
 * xterm's custom key handler returns false to let the event bubble to the
 * workbench. Ctrl+C, Ctrl+D and Ctrl+R must reach the PTY (interrupt, EOF,
 * history), so only workbench chords are claimed.
 */
export function shouldSkipShell(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey'>,
  platform: 'mac' | 'other' = 'other',
): boolean {
  const key = event.key.toLowerCase();

  // On macOS the clipboard and workbench chords use Cmd, so Ctrl stays with the
  // shell; intercepting Ctrl+C there would break interrupt.
  if (platform === 'mac' && event.metaKey) {
    return ['c', 'v', 'a', 'p', 'b', 'j', '`'].includes(key);
  }
  if (!event.ctrlKey) {
    return false;
  }
  // Quick open, sidebar toggle, panel toggle, command palette.
  return ['p', 'b', 'j', '`'].includes(key);
}

export function detectPlatform(): 'mac' | 'other' {
  return navigator.platform.toLowerCase().includes('mac') ? 'mac' : 'other';
}
