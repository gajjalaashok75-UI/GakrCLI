// Seeded from src/keybindings/defaultBindings.ts. User overrides live in
// ~/.gakrcli/keybindings.json (open it with /keybindings).

export interface Keybinding {
  keys: string
  action: string
  context: string
}

export const keybindings: Keybinding[] = [
  { keys: 'Ctrl+C', action: 'Interrupt the current turn (double-press handling)', context: 'global' },
  { keys: 'Ctrl+D', action: 'Exit the REPL (double-press handling)', context: 'global' },
  { keys: 'Ctrl+L', action: 'Redraw the screen', context: 'global' },
  { keys: 'Ctrl+T', action: 'Toggle the todo list', context: 'global' },
  { keys: 'Ctrl+O', action: 'Toggle the transcript view', context: 'global' },
  { keys: 'Ctrl+R', action: 'Search prompt history', context: 'global' },
  { keys: 'Ctrl+Shift+O', action: 'Toggle the teammate preview', context: 'global' },
  { keys: 'Ctrl+G / Ctrl+X Ctrl+E', action: 'Edit the prompt in your external $EDITOR', context: 'prompt' },
  { keys: 'Ctrl+S', action: 'Stash the current prompt draft', context: 'prompt' },
  { keys: 'Ctrl+_ / Ctrl+Shift+-', action: 'Undo in the prompt input', context: 'prompt' },
  { keys: 'Ctrl+V (Alt+V on Windows)', action: 'Paste an image from the clipboard', context: 'prompt' },
  { keys: 'Ctrl+X Ctrl+K', action: 'Kill running subagents', context: 'prompt' },
  { keys: 'Shift+Tab (Meta+M without VT mode)', action: 'Cycle permission modes', context: 'prompt' },
  { keys: 'Meta+P', action: 'Open the model picker', context: 'prompt' },
  { keys: 'Meta+O', action: 'Toggle fast mode', context: 'prompt' },
  { keys: 'Meta+T', action: 'Toggle thinking', context: 'prompt' },
  { keys: 'Shift+Up', action: 'Open message actions for the previous message', context: 'prompt' },
  { keys: 'Ctrl+P / Ctrl+N', action: 'Previous / next item', context: 'menus & pickers' },
  { keys: 'Ctrl+E', action: 'Toggle the explanation panel', context: 'permission dialogs' },
  { keys: 'Ctrl+D', action: 'Toggle permission debug details', context: 'permission dialogs' },
  { keys: 'Ctrl+E', action: 'Toggle showing all output', context: 'transcript' },
  { keys: 'Ctrl+B', action: 'Send the current task to the background', context: 'task running' },
  { keys: 'Ctrl+Up / Shift+Up', action: 'Jump to the oldest message', context: 'message selector' },
  { keys: 'Ctrl+Down / Shift+Down', action: 'Jump to the newest message', context: 'message selector' },
  { keys: 'Ctrl+Home / Ctrl+End', action: 'Scroll to the top / bottom', context: 'scrolling' },
  { keys: 'Ctrl+Shift+C / Cmd+C', action: 'Copy the selection', context: 'selection' },
  { keys: 'Esc', action: 'Cancel / close the current dialog', context: 'dialogs' },
  { keys: 'Shift+Enter', action: 'Insert a newline (install via /terminal-setup)', context: 'prompt' },
]
