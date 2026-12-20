import {
  addOwner,
  formatPendingUser,
  listPending,
  removeOwner,
} from '../access.js'
import { loadAccess, loadSessions } from '../config.js'
import type { GatewayCommand } from './types.js'

const providersCommand: GatewayCommand = {
  name: 'providers',
  description: 'List provider profiles and the active one',
  ownerOnly: true,
  run: async context => {
    const { profiles, activeId } = await context.deps.listProviders()
    if (profiles.length === 0) {
      return 'No provider profiles are configured. Use gakrcli to create one.'
    }
    const lines = profiles.map(profile => {
      const marker = profile.id === activeId ? '*' : ' '
      const model = profile.model ? `, model ${profile.model}` : ''
      return `${marker} ${profile.name} (${profile.provider}${model}) [id: ${profile.id}]`
    })
    return `Provider profiles (active marked with *):\n${lines.join('\n')}`
  },
}

const providerCommand: GatewayCommand = {
  name: 'provider',
  description: 'Show or switch the active provider profile',
  argumentHint: '[use <id|name>]',
  ownerOnly: true,
  run: async (context, args) => {
    const parts = args.trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0) {
      const { profiles, activeId } = await context.deps.listProviders()
      const active = profiles.find(profile => profile.id === activeId)
      if (!active) return 'No active provider profile. Send /providers to list them.'
      return `Active provider: ${active.name} (${active.provider}, model ${active.model ?? '(none)'})\nUse /provider use <id|name> to switch.`
    }
    if (parts[0]?.toLowerCase() === 'use' && parts.length > 1) {
      return context.deps.useProvider(parts.slice(1).join(' '))
    }
    return 'Usage: /provider use <id|name>. Send /providers to list profiles.'
  },
}

const mcpCommand: GatewayCommand = {
  name: 'mcp',
  description: 'List, enable, or disable MCP servers',
  argumentHint: '[enable|disable <server-name>]',
  ownerOnly: true,
  run: async (context, args) => {
    const parts = args.trim().split(/\s+/).filter(Boolean)
    const action = parts[0]?.toLowerCase()
    if ((action === 'enable' || action === 'disable') && parts.length > 1) {
      return context.deps.setMcpEnabled(
        context.config.cwd,
        parts.slice(1).join(' '),
        action === 'enable',
      )
    }
    const servers = await context.deps.listMcpServers(context.config.cwd)
    if (servers.length === 0) return 'No MCP servers are configured.'
    const lines = servers.map(
      server => `${server.enabled ? '[on]' : '[off]'} ${server.name}`,
    )
    return `MCP servers:\n${lines.join('\n')}\nUse /mcp enable <name> or /mcp disable <name>.`
  },
}

const pluginsCommand: GatewayCommand = {
  name: 'plugin',
  aliases: ['plugins'],
  description: 'List, enable, or disable plugins',
  argumentHint: '[enable|disable <plugin>]',
  ownerOnly: true,
  run: async (context, args) => {
    const parts = args.trim().split(/\s+/).filter(Boolean)
    const action = parts[0]?.toLowerCase()
    if ((action === 'enable' || action === 'disable') && parts.length > 1) {
      return context.deps.setPluginEnabled(
        parts.slice(1).join(' '),
        action === 'enable',
      )
    }
    const plugins = await context.deps.listPlugins()
    if (plugins.length === 0) return 'No plugins are installed.'
    const lines = plugins.map(
      plugin =>
        `${plugin.enabled ? '[on]' : '[off]'} ${plugin.name} [id: ${plugin.id}]`,
    )
    return `Plugins:\n${lines.join('\n')}\nUse /plugins enable <id|name> or /plugins disable <id|name>.`
  },
}

const skillsCommand: GatewayCommand = {
  name: 'skills',
  description: 'List available skills and prompt commands',
  ownerOnly: true,
  run: async context => {
    const skills = await context.deps.listSkills(context.config.cwd)
    if (skills.length === 0) return 'No skills or prompt commands are available.'
    const lines = skills.map(skill =>
      skill.description
        ? `/${skill.name} - ${skill.description}`
        : `/${skill.name}`,
    )
    return `Skills and prompt commands:\n${lines.join('\n')}`
  },
}

const configCommand: GatewayCommand = {
  name: 'config',
  description: 'Show the gateway configuration summary',
  ownerOnly: true,
  run: context => {
    const access = loadAccess(context.platform)
    const sessions = loadSessions(context.platform).chats
    return [
      `Platform: ${context.platform}`,
      `Enabled: ${context.config.enabled ? 'yes' : 'no'}`,
      `Working directory: ${context.config.cwd}`,
      `Permission mode: ${context.config.permissionMode}`,
      `Auto-approve: ${context.config.autoApprove ? 'on' : 'off'}`,
      `Owners: ${access.owners.length > 0 ? access.owners.join(', ') : '(none)'}`,
      `Allowed users: ${access.allowed.length}`,
      `Pending requests: ${access.pending.length}`,
      `Chat sessions: ${Object.keys(sessions).length}`,
      `Config directory: ~/.gakrcli/gateway/${context.platform}`,
    ].join('\n')
  },
}

const ownersCommand: GatewayCommand = {
  name: 'owners',
  description: 'List, add, or remove gateway owners',
  argumentHint: '[list|add <id>|remove <id>]',
  ownerOnly: true,
  run: (context, args) => {
    const parts = args.trim().split(/\s+/).filter(Boolean)
    const action = parts[0]?.toLowerCase()
    const target = parts[1]
    if (action === 'add' && target) {
      const { added, state } = addOwner(context.platform, target)
      return added
        ? `Added owner ${target}. Owners: ${state.owners.join(', ')}`
        : `${target} is already an owner. Owners: ${state.owners.join(', ')}`
    }
    if (action === 'remove' && target) {
      const { removed, state, error } = removeOwner(context.platform, target)
      if (!removed) return error ?? `Could not remove owner ${target}.`
      return `Removed owner ${target}. Owners: ${state.owners.join(', ') || '(none)'}`
    }
    const access = loadAccess(context.platform)
    return access.owners.length > 0
      ? `Owners: ${access.owners.join(', ')}\nUse /owners add <id> or /owners remove <id>.`
      : 'No owners configured. Run `gakrcli gateway configure`.'
  },
}

const pendingCommand: GatewayCommand = {
  name: 'pending',
  description: 'List pending pairing requests',
  ownerOnly: true,
  run: context => {
    const pending = listPending(context.platform)
    if (pending.length === 0) return 'No pending pairing requests.'
    const lines = pending.map(
      request => `${request.code} - ${formatPendingUser(request)}`,
    )
    return `Pending pairing requests:\n${lines.join('\n')}\nUse /approve <code> or /deny <code>.`
  },
}

export const OWNER_COMMANDS: GatewayCommand[] = [
  providersCommand,
  providerCommand,
  mcpCommand,
  pluginsCommand,
  skillsCommand,
  configCommand,
  ownersCommand,
  pendingCommand,
]
