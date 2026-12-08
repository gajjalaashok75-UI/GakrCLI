# GakrCLI Web

The Vite + React + TypeScript site behind the GakrCLI landing page and docs.
Routes are client-side (React Router), and the production output is a static
bundle in `web/dist/`.

## Structure

```text
web/
  public/                  static assets (logo, og images, robots.txt, sitemap.xml,
                           the Chrome extension zip served by the docs page)
  src/App.tsx              route table — / plus every /docs/* page
  src/pages/Home.tsx       landing page
  src/pages/docs/          one file per docs route
  src/components/          layout, docs shell, sidebar, toc, SEO, terminal, nav
  src/data/                content and reference data (see below)
  src/lib/                 motion, glow, scroll-reveal, markdown export helpers
  src/styles/global.css    global styles and themes
```

### Data files

The docs pages render from these modules, so a reference change usually means
editing one data file rather than the page:

| Module | Seeded from |
|---|---|
| `data/docsNav.ts` | the docs sidebar order, groups, and prev/next pagination |
| `data/site.ts` | site metadata, canonical URL, install command, version |
| `data/commands.ts` | slash commands — `src/commands.ts` and `src/commands/*/index.ts` |
| `data/tools.ts` | built-in tools — `src/tools.ts` (`getAllBaseTools`) and per-tool constants |
| `data/cliFlags.ts` | flags and subcommands — the commander definitions in `src/main.tsx` |
| `data/configuration.ts` | settings keys and env vars — `src/utils/settings/types.ts`, `src/utils/envUtils.ts` |
| `data/keybindings.ts` | defaults — `src/keybindings/defaultBindings.ts` |
| `data/skills.ts` | bundled skills — `src/skills/bundled/index.ts` |
| `data/providers.ts` | provider presets — the repo README table plus `src/utils/providerProfile.ts` |
| `data/gakrcliInChrome.ts` | shared facts for the Chrome docs page |

When the CLI changes a command, flag, tool, skill, or default keybinding, update
the matching data file in the same PR — the site has no build-time code
generation, so nothing catches the drift for you.

## Scripts

Run these from the repository root:

```sh
bun run web:dev
bun run web:typecheck
bun run web:build
bun run web:preview
```

On Windows PowerShell, if the `bun` shim is blocked by execution policy, use
`bun.cmd` instead:

```sh
bun.cmd run web:build
```

## Notes

- Routes: `/`, `/docs/`, `/docs/{installation,quickstart,providers,slash-commands,tools,agents,skills,code-mode,keybindings,configuration,gakrcli-in-chrome,vscode-extension,cli-reference}/`.
- Adding a page means three edits: the component under `src/pages/docs/`, an
  entry in `src/data/docsNav.ts`, and a route in `src/App.tsx` (plus the URL in
  `public/sitemap.xml`).
- Theme preference is stored in `localStorage` as `gakrcli-theme`.
- Production output is written to `web/dist/`.
