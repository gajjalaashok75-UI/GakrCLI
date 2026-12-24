import type { ToolUseContext } from '../../../Tool.js'
import type { GatewayDeps, PromptCommandMatch } from './types.js'

function getMacroVersion(): string {
  const macro = (
    globalThis as {
      MACRO?: { DISPLAY_VERSION?: string; VERSION?: string }
    }
  ).MACRO
  return macro?.DISPLAY_VERSION ?? macro?.VERSION ?? 'unknown'
}

async function createPromptCommandContext(
  cwd: string,
): Promise<ToolUseContext> {
  const { getDefaultAppState } = await import(
    '../../../state/AppStateStore.js'
  )
  const state = getDefaultAppState()
  return {
    options: {
      commands: [],
      debug: false,
      mainLoopModel: state.mainLoopModel,
      tools: [],
      verbose: false,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: true,
      agentDefinitions: state.agentDefinitions,
    },
    abortController: new AbortController(),
    readFileState: {
      get: () => undefined,
      set: () => {},
      delete: () => false,
      has: () => false,
      clear: () => {},
    },
    getAppState: () => state,
    setAppState: () => {},
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    messages: [],
    getCwd: () => cwd,
  } as unknown as ToolUseContext
}

export const defaultGatewayDeps: GatewayDeps = {
  version: getMacroVersion,

  async listModels() {
    const { getActiveProviderProfile, getProfileModelOptions } =
      await import('../../../utils/providerProfiles.js')
    const { MODEL_ALIASES } = await import(
      '../../../utils/model/aliases.js'
    )
    const profile = getActiveProviderProfile()
    const options = profile
      ? getProfileModelOptions(profile)
          .map(option =>
            typeof option.value === 'string' ? option.value : '',
          )
          .filter(Boolean)
      : []
    return options.length > 0 ? options : [...MODEL_ALIASES]
  },

  async listProviders() {
    const { getActiveProviderProfile, getProviderProfiles } =
      await import('../../../utils/providerProfiles.js')
    const profiles = getProviderProfiles().map(profile => ({
      id: profile.id,
      name: profile.name,
      provider: profile.provider,
      model: profile.model,
    }))
    const active = getActiveProviderProfile()
    return { profiles, activeId: active?.id }
  },

  async useProvider(idOrName) {
    const { getProviderProfiles, setActiveProviderProfile } =
      await import('../../../utils/providerProfiles.js')
    const needle = idOrName.trim().toLowerCase()
    const profiles = getProviderProfiles()
    const match =
      profiles.find(profile => profile.id.toLowerCase() === needle) ??
      profiles.find(profile => profile.name.toLowerCase() === needle)
    if (!match) {
      return `Provider profile not found: ${idOrName.trim()}. Send /providers to list them.`
    }
    const active = setActiveProviderProfile(match.id)
    if (!active) {
      return `Could not activate provider profile: ${idOrName.trim()}`
    }
    return `Active provider switched to ${active.name} (${active.provider}, model ${active.model}).`
  },

  async listMcpServers(cwd) {
    const { getAllMcpConfigs, isMcpServerDisabled } = await import(
      '../../../services/mcp/config.js'
    )
    const { servers } = await getAllMcpConfigs(cwd)
    return Object.keys(servers)
      .sort()
      .map(name => ({
        name,
        enabled: !isMcpServerDisabled(name, cwd),
      }))
  },

  async setMcpEnabled(cwd, name, enabled) {
    const { getAllMcpConfigs, setMcpServerEnabled } = await import(
      '../../../services/mcp/config.js'
    )
    const { servers } = await getAllMcpConfigs(cwd)
    if (!(name in servers)) {
      return `MCP server not found: ${name}`
    }
    const { isComputerUseMcpSessionLocked } = await import(
      '../../../utils/computerUse/common.js'
    )
    if (enabled && isComputerUseMcpSessionLocked(name)) {
      return 'Computer-use MCP is only available in sessions started with --computer-use'
    }
    setMcpServerEnabled(name, enabled)
    return `MCP server "${name}" ${enabled ? 'enabled' : 'disabled'}.`
  },

  async listPlugins() {
    const { loadAllPlugins } = await import(
      '../../../utils/plugins/pluginLoader.js'
    )
    const { enabled, disabled } = await loadAllPlugins()
    const map = (plugin: (typeof enabled)[number], isEnabled: boolean) => ({
      id: plugin.source,
      name: plugin.manifest?.name ?? plugin.name ?? plugin.source,
      enabled: isEnabled,
    })
    return [
      ...enabled.map(plugin => map(plugin, true)),
      ...disabled.map(plugin => map(plugin, false)),
    ].sort((a, b) => a.name.localeCompare(b.name))
  },

  async setPluginEnabled(idOrName, enabled) {
    const { loadAllPlugins } = await import(
      '../../../utils/plugins/pluginLoader.js'
    )
    const { setPluginEnabledOp } = await import(
      '../../../services/plugins/pluginOperations.js'
    )
    const { enabled: enabledPlugins, disabled: disabledPlugins } =
      await loadAllPlugins()
    const allPlugins = [...enabledPlugins, ...disabledPlugins]
    const needle = idOrName.trim().toLowerCase()
    const match = allPlugins.find(
      plugin =>
        plugin.source.toLowerCase() === needle ||
        plugin.name.toLowerCase() === needle ||
        plugin.source.split('@')[0]?.toLowerCase() === needle,
    )
    if (!match) {
      return `Plugin not found: ${idOrName.trim()}. Send /plugins to list them.`
    }
    const result = await setPluginEnabledOp(match.source, enabled)
    return result.message
  },

  async listSkills(cwd) {
    const { getCommands } = await import('../../../commands.js')
    const commands = await getCommands(cwd)
    const seen = new Map<string, string>()
    for (const command of commands) {
      if (command.type !== 'prompt' || command.userInvocable === false) {
        continue
      }
      seen.set(command.name, command.description ?? '')
    }
    return [...seen.entries()]
      .map(([name, description]) => ({ name, description }))
      .sort((a, b) => a.name.localeCompare(b.name))
  },

  async findPromptCommand(cwd, name): Promise<PromptCommandMatch | null> {
    try {
      const { getCommands, findCommand } = await import('../../../commands.js')
      const commands = await getCommands(cwd)
      const command = findCommand(name, commands)
      if (
        !command ||
        command.type !== 'prompt' ||
        command.userInvocable === false
      ) {
        return null
      }
      return {
        name: command.name,
        description: command.description,
        model: command.model,
        effort: command.effort,
        expand: async (args: string) => {
          const blocks = await command.getPromptForCommand(
            args,
            await createPromptCommandContext(cwd),
          )
          return blocks
            .filter(
              (block): block is { type: 'text'; text: string } =>
                block.type === 'text' &&
                typeof (block as { text?: unknown }).text === 'string',
            )
            .map(block => block.text)
            .join('\n\n')
        },
      }
    } catch {
      return null
    }
  },
}
