export interface DocsNavItem {
  title: string
  href: string
}

export interface DocsNavGroup {
  group: string
  items: DocsNavItem[]
}

export const docsNav: DocsNavGroup[] = [
  {
    group: 'getting started',
    items: [
      { title: 'Overview', href: '/docs/' },
      { title: 'Installation', href: '/docs/installation/' },
      { title: 'Quickstart', href: '/docs/quickstart/' },
      { title: 'Providers', href: '/docs/providers/' },
    ],
  },
  {
    group: 'daily use',
    items: [
      { title: 'Slash commands', href: '/docs/slash-commands/' },
      { title: 'Tools', href: '/docs/tools/' },
      { title: 'Agents', href: '/docs/agents/' },
      { title: 'Skills', href: '/docs/skills/' },
      { title: 'Code mode', href: '/docs/code-mode/' },
      { title: 'Keybindings', href: '/docs/keybindings/' },
      { title: 'Configuration', href: '/docs/configuration/' },
    ],
  },
  {
    group: 'editors & integrations',
    items: [
      { title: 'Gakrcli in Chrome', href: '/docs/gakrcli-in-chrome/' },
      { title: 'VS Code extension', href: '/docs/vscode-extension/' },
      { title: 'GitHub Actions', href: '/docs/github-actions/' },
      { title: 'Messaging gateway', href: '/docs/messaging-gateway/' },
    ],
  },
  {
    group: 'reference',
    items: [{ title: 'CLI reference', href: '/docs/cli-reference/' }],
  },
]

export const docsPages: DocsNavItem[] = docsNav.flatMap(g => g.items)

export function pagerFor(href: string): { prev?: DocsNavItem; next?: DocsNavItem } {
  const i = docsPages.findIndex(p => p.href === href)
  if (i === -1) return {}
  return {
    prev: i > 0 ? docsPages[i - 1] : undefined,
    next: i < docsPages.length - 1 ? docsPages[i + 1] : undefined,
  }
}
