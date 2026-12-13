import * as React from 'react';
import { useCallback, useState } from 'react';
import { Box, Text, Tabs, Tab, useInput } from '../../ink.js';
import { useExitOnCtrlCDWithKeybindings } from '../../hooks/useExitOnCtrlCDWithKeybindings.js';
import { useTerminalSize } from '../../hooks/useTerminalSize.js';
import { useIsInsideModal } from '../../context/modalContext.js';
import { getSettings_DEPRECATED, updateSettingsForSource } from '../../utils/settings/settings.js';
import {
  getWebSearchOrder,
  moveWebSearchOrder,
  resetWebToolsSettingsCache,
} from '../../tools/webToolsConfig.js';
import type { LocalJSXCommandCall, LocalJSXCommandContext } from '../../types/command.js';

// ── Types ──────────────────────────────────────────────────────────────────

type SearchAdapterKey = 'auto' | 'duckduckgo' | 'firecrawl' | 'tavily' | 'exa' | 'you' | 'jina' | 'brave' | 'bing' | 'mojeek' | 'linkup' | 'bing-html' | 'custom';
type FetchAdapterKey = 'tavily' | 'http';

interface AdapterMeta {
  key: SearchAdapterKey | FetchAdapterKey;
  label: string;
  description: string;
  hasConfig: boolean;
}

type SettingsJson = Record<string, unknown> & {
  webSearchAdapter?: SearchAdapterKey;
  webFetchAdapter?: FetchAdapterKey;
  webSearchOrder?: string[];
  tavilyApiKey?: string;
  tavilyEndpointUrl?: string;
  firecrawlApiKey?: string;
  firecrawlApiUrl?: string;
  exaApiKey?: string;
  braveApiKey?: string;
  bingApiKey?: string;
  youApiKey?: string;
  jinaApiKey?: string;
  mojeekApiKey?: string;
  linkupApiKey?: string;
  webFetchHttpTimeoutMs?: number;
  customSearchPreset?: string;
  customSearchUrl?: string;
  customSearchMethod?: string;
  customSearchQueryParam?: string;
  customSearchJsonPath?: string;
  customSearchParams?: string;
  customSearchHeaders?: string;
  customSearchBodyTemplate?: string;
  customSearchApiKey?: string;
  customSearchAuthHeader?: string;
  customSearchAuthScheme?: string;
  customSearchTimeoutSec?: number;
};

type ViewState = { kind: 'main' } | { kind: 'config'; adapter: AdapterMeta };

// ── Data ───────────────────────────────────────────────────────────────────

// Rows that are not part of the auto-mode priority list.
const SEARCH_FIXED_ADAPTERS: AdapterMeta[] = [
  { key: 'auto', label: 'Auto', description: 'Configured providers in priority order, then the keyless backends', hasConfig: false },
  { key: 'duckduckgo', label: 'DuckDuckGo', description: 'Keyless backend (no API key needed)', hasConfig: false },
  { key: 'bing-html', label: 'Bing (keyless)', description: 'Bing result page, used when DuckDuckGo is rate-limited', hasConfig: false },
];

// Keyed providers, looked up by the names used in settings.webSearchOrder.
const SEARCH_PROVIDER_ADAPTERS: Record<string, AdapterMeta> = {
  tavily: { key: 'tavily', label: 'Tavily', description: 'Tavily Search API (needs API key)', hasConfig: true },
  firecrawl: { key: 'firecrawl', label: 'Firecrawl', description: 'Firecrawl Search API (needs API key)', hasConfig: true },
  exa: { key: 'exa', label: 'Exa', description: 'Exa AI search (needs API key)', hasConfig: true },
  you: { key: 'you', label: 'You.com', description: 'You.com Search API (needs API key)', hasConfig: true },
  jina: { key: 'jina', label: 'Jina', description: 'Jina Search API (needs API key); snippets only by default', hasConfig: true },
  brave: { key: 'brave', label: 'Brave', description: 'Brave Search API (needs API key); also serves image and video search', hasConfig: true },
  bing: { key: 'bing', label: 'Bing', description: 'Bing Web Search API (needs API key); also serves image and video search', hasConfig: true },
  mojeek: { key: 'mojeek', label: 'Mojeek', description: 'Mojeek Search API (needs API key, independent index)', hasConfig: true },
  linkup: { key: 'linkup', label: 'Linkup', description: 'Linkup Search API (needs API key); filters domains upstream', hasConfig: true },
};

const CUSTOM_ADAPTER: AdapterMeta = {
  key: 'custom',
  label: 'Custom',
  description: 'Your own endpoint: SearXNG, SerpAPI or a generic JSON API (explicit selection only)',
  hasConfig: true,
};

/** Search rows: fixed head, keyed providers in saved priority order, custom last. */
function buildSearchAdapters(order: string[]): AdapterMeta[] {
  const providers = order
    .map(name => SEARCH_PROVIDER_ADAPTERS[name])
    .filter((adapter): adapter is AdapterMeta => Boolean(adapter));
  return [...SEARCH_FIXED_ADAPTERS, ...providers, CUSTOM_ADAPTER];
}

const FETCH_ADAPTERS: AdapterMeta[] = [
  { key: 'tavily', label: 'Tavily Extract', description: 'Use Tavily /extract when a key is set, else direct HTTP', hasConfig: true },
  { key: 'http', label: 'HTTP Direct', description: 'Fetch URL directly via HTTP', hasConfig: true },
];

// ── Config field definitions ───────────────────────────────────────────────

type ConfigField = {
  key: string;
  label: string;
  placeholder: string;
  maskInput: boolean;
  getValue: (s: SettingsJson) => string;
  setValue: (s: SettingsJson, v: string) => SettingsJson;
};

// ── Main View ──────────────────────────────────────────────────────────────

function MainView({
  tab,
  adapters,
  current,
  fieldLabel,
  onConfigure,
  onSwitchTab,
  onSelectAdapter,
  onReorder,
  reorderableKeys,
  onClose,
  contentHeight,
}: {
  tab: 'search' | 'fetch';
  adapters: AdapterMeta[];
  current: string;
  fieldLabel: string;
  onConfigure: (adapter: AdapterMeta) => void;
  onSwitchTab: (tab: 'search' | 'fetch') => void;
  onSelectAdapter: (key: string) => void;
  /** Move a provider one slot; returns false when it is already at the edge. */
  onReorder?: (key: string, direction: -1 | 1) => boolean;
  reorderableKeys?: Set<string>;
  onClose: () => void;
  contentHeight: number;
}): React.ReactNode {
  const [cursor, setCursor] = useState(
    Math.max(
      0,
      adapters.findIndex(a => a.key === current),
    ),
  );

  useInput((input, key) => {
    if (key.upArrow && key.shift) {
      // Reorder: the cursor travels with the provider it moved.
      const adapter = adapters[cursor];
      if (adapter && reorderableKeys?.has(adapter.key) && onReorder?.(adapter.key, -1)) {
        setCursor(c => Math.max(0, c - 1));
      }
    } else if (key.downArrow && key.shift) {
      const adapter = adapters[cursor];
      if (adapter && reorderableKeys?.has(adapter.key) && onReorder?.(adapter.key, 1)) {
        setCursor(c => Math.min(c + 1, adapters.length - 1));
      }
    } else if (key.upArrow) {
      setCursor(c => Math.max(0, c - 1));
    } else if (key.downArrow) {
      setCursor(c => Math.min(c + 1, adapters.length - 1));
    } else if (key.tab && tab === 'search') {
      onSwitchTab('fetch');
      setCursor(0);
    } else if (key.tab && tab === 'fetch') {
      onSwitchTab('search');
      setCursor(0);
    } else if (key.escape) {
      onClose();
    } else if (key.return) {
      const adapter = adapters[cursor];
      if (adapter) {
        onConfigure(adapter);
      }
    }
    // Space toggles selection without entering config
    else if (input === ' ') {
      const adapter = adapters[cursor];
      if (adapter) {
        onSelectAdapter(adapter.key);
      }
    }
  });

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>{fieldLabel}</Text>
      <Box flexDirection="column" marginTop={1}>
        {adapters.map((adapter, idx) => {
          const isSelected = adapter.key === current;
          const isCursor = idx === cursor;
          const highlight = isCursor || isSelected;

          return (
            <Box key={adapter.key} flexDirection="row">
              <Text color={isSelected ? 'success' : undefined}>
                {isCursor ? '›' : ' '}
                <Text color={isSelected ? 'success' : undefined}> {isSelected ? '\u25CF' : '\u25CB'} </Text>
              </Text>
              <Text
                bold={isSelected}
                backgroundColor={highlight ? 'suggestion' : undefined}
                color={highlight ? 'inverseText' : undefined}
              >
                {adapter.label}
              </Text>
              <Text> </Text>
              <Text dimColor={!isSelected}>{adapter.description}</Text>
            </Box>
          );
        })}
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Box flexDirection="row" gap={2}>
          <Text dimColor>{'\u2191\u2193'} navigate · Space select · Enter config · Esc close</Text>
          <Text dimColor>Tab switch tab</Text>
        </Box>
        {reorderableKeys && reorderableKeys.size > 0 ? (
          <Text dimColor>Shift+{'\u2191\u2193'} reorder provider priority (saved immediately)</Text>
        ) : null}
      </Box>
    </Box>
  );
}

// ── Config View ────────────────────────────────────────────────────────────

function getConfigFields(adapter: AdapterMeta): ConfigField[] {
  const fields: ConfigField[] = [];
  switch (adapter.key) {
    case 'tavily':
      fields.push({
        key: 'tavilyApiKey',
        label: 'API Key',
        placeholder: 'tvly-...',
        maskInput: true,
        getValue: s => s.tavilyApiKey ?? '',
        setValue: (s, v) => ({ ...s, tavilyApiKey: v || undefined }),
      });
      fields.push({
        key: 'tavilyEndpointUrl',
        label: 'Endpoint URL',
        placeholder: 'https://api.tavily.com',
        maskInput: false,
        getValue: s => s.tavilyEndpointUrl ?? 'https://api.tavily.com',
        setValue: (s, v) => ({ ...s, tavilyEndpointUrl: v || undefined }),
      });
      break;
    case 'firecrawl':
      fields.push({
        key: 'firecrawlApiKey',
        label: 'API Key',
        placeholder: 'fc-...',
        maskInput: true,
        getValue: s => s.firecrawlApiKey ?? '',
        setValue: (s, v) => ({ ...s, firecrawlApiKey: v || undefined }),
      });
      fields.push({
        key: 'firecrawlApiUrl',
        label: 'API URL',
        placeholder: 'https://api.firecrawl.dev',
        maskInput: false,
        getValue: s => s.firecrawlApiUrl ?? 'https://api.firecrawl.dev',
        setValue: (s, v) => ({ ...s, firecrawlApiUrl: v || undefined }),
      });
      break;
    case 'brave':
      fields.push({
        key: 'braveApiKey',
        label: 'API Key',
        placeholder: 'BSA...',
        maskInput: true,
        getValue: s => s.braveApiKey ?? '',
        setValue: (s, v) => ({ ...s, braveApiKey: v || undefined }),
      });
      break;
    case 'bing':
      fields.push({
        key: 'bingApiKey',
        label: 'API Key',
        placeholder: 'Bing subscription key',
        maskInput: true,
        getValue: s => s.bingApiKey ?? '',
        setValue: (s, v) => ({ ...s, bingApiKey: v || undefined }),
      });
      break;
    case 'exa':
      fields.push({
        key: 'exaApiKey',
        label: 'API Key',
        placeholder: 'exa-...',
        maskInput: true,
        getValue: s => s.exaApiKey ?? '',
        setValue: (s, v) => ({ ...s, exaApiKey: v || undefined }),
      });
      break;
    case 'you':
      fields.push({
        key: 'youApiKey',
        label: 'API Key',
        placeholder: 'You.com API key',
        maskInput: true,
        getValue: s => s.youApiKey ?? '',
        setValue: (s, v) => ({ ...s, youApiKey: v || undefined }),
      });
      break;
    case 'jina':
      fields.push({
        key: 'jinaApiKey',
        label: 'API Key',
        placeholder: 'jina-...',
        maskInput: true,
        getValue: s => s.jinaApiKey ?? '',
        setValue: (s, v) => ({ ...s, jinaApiKey: v || undefined }),
      });
      break;
    case 'mojeek':
      fields.push({
        key: 'mojeekApiKey',
        label: 'API Key',
        placeholder: 'Mojeek API key',
        maskInput: true,
        getValue: s => s.mojeekApiKey ?? '',
        setValue: (s, v) => ({ ...s, mojeekApiKey: v || undefined }),
      });
      break;
    case 'linkup':
      fields.push({
        key: 'linkupApiKey',
        label: 'API Key',
        placeholder: 'Linkup API key',
        maskInput: true,
        getValue: s => s.linkupApiKey ?? '',
        setValue: (s, v) => ({ ...s, linkupApiKey: v || undefined }),
      });
      break;
    case 'custom':
      fields.push({
        key: 'customSearchPreset',
        label: 'Preset',
        placeholder: 'searxng | serpapi | (blank for generic)',
        maskInput: false,
        getValue: s => s.customSearchPreset ?? '',
        setValue: (s, v) => ({ ...s, customSearchPreset: v || undefined }),
      });
      fields.push({
        key: 'customSearchUrl',
        label: 'Endpoint URL',
        placeholder: 'https://searx.example.com/search',
        maskInput: false,
        getValue: s => s.customSearchUrl ?? '',
        setValue: (s, v) => ({ ...s, customSearchUrl: v || undefined }),
      });
      fields.push({
        key: 'customSearchMethod',
        label: 'Method',
        placeholder: 'GET',
        maskInput: false,
        getValue: s => s.customSearchMethod ?? 'GET',
        setValue: (s, v) => ({ ...s, customSearchMethod: v ? v.toUpperCase() : undefined }),
      });
      fields.push({
        key: 'customSearchQueryParam',
        label: 'Query param',
        placeholder: 'q',
        maskInput: false,
        getValue: s => s.customSearchQueryParam ?? 'q',
        setValue: (s, v) => ({ ...s, customSearchQueryParam: v || undefined }),
      });
      fields.push({
        key: 'customSearchJsonPath',
        label: 'Results path',
        placeholder: 'results (dotted path, blank = auto-detect)',
        maskInput: false,
        getValue: s => s.customSearchJsonPath ?? '',
        setValue: (s, v) => ({ ...s, customSearchJsonPath: v || undefined }),
      });
      fields.push({
        key: 'customSearchParams',
        label: 'Extra params',
        placeholder: '{"language":"en"}',
        maskInput: false,
        getValue: s => s.customSearchParams ?? '',
        setValue: (s, v) => ({ ...s, customSearchParams: v || undefined }),
      });
      fields.push({
        key: 'customSearchHeaders',
        label: 'Headers',
        placeholder: 'X-Api-Version: 2; Accept-Language: en',
        maskInput: false,
        getValue: s => s.customSearchHeaders ?? '',
        setValue: (s, v) => ({ ...s, customSearchHeaders: v || undefined }),
      });
      fields.push({
        key: 'customSearchBodyTemplate',
        label: 'POST body',
        placeholder: '{"q":"{query}","limit":10}',
        maskInput: false,
        getValue: s => s.customSearchBodyTemplate ?? '',
        setValue: (s, v) => ({ ...s, customSearchBodyTemplate: v || undefined }),
      });
      fields.push({
        key: 'customSearchApiKey',
        label: 'API Key',
        placeholder: 'sent as header or ?api_key= depending on preset',
        maskInput: true,
        getValue: s => s.customSearchApiKey ?? '',
        setValue: (s, v) => ({ ...s, customSearchApiKey: v || undefined }),
      });
      fields.push({
        key: 'customSearchAuthHeader',
        label: 'Auth header',
        placeholder: 'Authorization (blank = preset default, "-" = none)',
        maskInput: false,
        getValue: s => s.customSearchAuthHeader ?? '',
        setValue: (s, v) => ({ ...s, customSearchAuthHeader: v === '-' ? '' : v || undefined }),
      });
      fields.push({
        key: 'customSearchAuthScheme',
        label: 'Auth scheme',
        placeholder: 'Bearer (blank = default, "-" = bare token)',
        maskInput: false,
        getValue: s => s.customSearchAuthScheme ?? '',
        setValue: (s, v) => ({ ...s, customSearchAuthScheme: v === '-' ? '' : v || undefined }),
      });
      fields.push({
        key: 'customSearchTimeoutSec',
        label: 'Timeout (s)',
        placeholder: '30',
        maskInput: false,
        getValue: s => String(s.customSearchTimeoutSec ?? 30),
        setValue: (s, v) => ({ ...s, customSearchTimeoutSec: v ? Number(v) || undefined : undefined }),
      });
      break;
    case 'http':
      fields.push({
        key: 'webFetchHttpTimeoutMs',
        label: 'Timeout (ms)',
        placeholder: '60000',
        maskInput: false,
        getValue: s => String(s.webFetchHttpTimeoutMs ?? 60000),
        setValue: (s, v) => ({ ...s, webFetchHttpTimeoutMs: v ? Number(v) || undefined : undefined }),
      });
      break;
    default:
      break;
  }
  return fields;
}

function ConfigView({
  adapter,
  onBack,
  onSave,
  onSelect,
}: {
  adapter: AdapterMeta;
  onBack: () => void;
  onSave: (msg: string) => void;
  onSelect: (msg: string) => void;
}): React.ReactNode {
  const fields = getConfigFields(adapter);
  const settings = getSettings_DEPRECATED() as unknown as SettingsJson;

  if (fields.length === 0) {
    return <NoConfigView adapter={adapter} onBack={onBack} onSelect={onSelect} />;
  }

  return <ConfigFieldsEditor fields={fields} adapter={adapter} onBack={onBack} onSave={onSave} settings={settings} />;
}

function NoConfigView({
  adapter,
  onBack,
  onSelect,
}: {
  adapter: AdapterMeta;
  onBack: () => void;
  onSelect: (msg: string) => void;
}): React.ReactNode {
  const [cursor, setCursor] = useState(0);

  useInput((input, key) => {
    if (key.upArrow || key.downArrow) {
      setCursor(c => (c === 0 ? 1 : 0));
    } else if (key.escape) {
      onBack();
    } else if (key.return) {
      if (cursor === 0) {
        onSelect(`Selected ${adapter.label}.`);
      } else {
        onBack();
      }
    }
  });

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>{adapter.label}</Text>
      <Box flexDirection="column" marginTop={1}>
        <Text>{adapter.description}</Text>
        <Box marginTop={1}>
          <Text dimColor>No additional configuration needed.</Text>
        </Box>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Box>
          <Text>{cursor === 0 ? '\u203A' : ' '} </Text>
          <Text
            backgroundColor={cursor === 0 ? 'suggestion' : undefined}
            color={cursor === 0 ? 'inverseText' : undefined}
            bold
          >
            [ Select & Close ]
          </Text>
        </Box>
        <Box>
          <Text>{cursor === 1 ? '\u203A' : ' '} </Text>
          <Text
            backgroundColor={cursor === 1 ? 'suggestion' : undefined}
            color={cursor === 1 ? 'inverseText' : undefined}
          >
            [ Back ]
          </Text>
        </Box>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>{'\u2191\u2193'} navigate · Enter confirm · Esc back</Text>
      </Box>
    </Box>
  );
}

function ConfigFieldsEditor({
  fields,
  adapter,
  onBack,
  onSave,
  settings,
}: {
  fields: ConfigField[];
  adapter: AdapterMeta;
  onBack: () => void;
  onSave: (msg: string) => void;
  settings: SettingsJson;
}): React.ReactNode {
  const [cursor, setCursor] = useState(0);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState('');
  const [editCursor, setEditCursor] = useState(0);

  // Reset edit state when field cursor changes
  const resetEdit = useCallback(() => {
    setEditing(false);
    setEditValue('');
    setEditCursor(0);
  }, []);

  // Row count: fields + "Save" button + "Back" button
  const fieldRowStart = 0;
  const fieldRowEnd = fields.length - 1;
  const saveRow = fields.length;
  const backRow = fields.length + 1;

  const handleSave = useCallback(() => {
    let updated: SettingsJson = { ...settings } as SettingsJson;
    for (const f of fields) {
      const currentVal = f.getValue(settings);
      updated = f.setValue(updated, currentVal);
    }
    updateSettingsForSource('userSettings', updated as Record<string, unknown> & SettingsJson);
    // webToolsConfig caches settings for a second; drop it so the next search
    // in this session sees the values that were just saved.
    resetWebToolsSettingsCache();
    onSave(`Configuration saved for ${adapter.label}.`);
  }, [fields, settings, adapter.label, onSave]);

  const handleFieldEdit = useCallback(() => {
    const field = fields[cursor];
    if (!field) return;
    const currentVal = field.getValue(settings);
    setEditValue(currentVal);
    setEditCursor(currentVal.length);
    setEditing(true);
  }, [cursor, fields, settings]);

  const handleEditSubmit = useCallback(() => {
    const field = fields[cursor];
    if (!field) return;
    const updated = field.setValue({ ...settings } as SettingsJson, editValue);
    // Store locally for preview, actual save on "Save"
    Object.assign(settings, updated);
    setEditing(false);
  }, [cursor, fields, settings, editValue]);

  useInput((input, key) => {
    if (editing) {
      // In edit mode, all typing goes to the field value
      if (key.escape) {
        resetEdit();
      } else if (key.return) {
        handleEditSubmit();
      } else if (key.backspace || key.delete) {
        setEditValue((v: string) => {
          const pos = editCursor;
          if (pos > 0) {
            setEditCursor(pos - 1);
            return v.slice(0, pos - 1) + v.slice(pos);
          }
          return v;
        });
      } else if (key.leftArrow) {
        setEditCursor(c => Math.max(0, c - 1));
      } else if (key.rightArrow) {
        setEditCursor(c => Math.min(editValue.length, c + 1));
      } else if (input && input.length === 1 && !key.ctrl && !key.meta) {
        setEditValue((v: string) => {
          const pos = editCursor;
          setEditCursor(pos + 1);
          return v.slice(0, pos) + input + v.slice(pos);
        });
      }
    } else {
      // Not editing — navigate fields
      if (key.upArrow) {
        setCursor(c => Math.max(0, c - 1));
      } else if (key.downArrow) {
        setCursor(c => Math.min(backRow, c + 1));
      } else if (key.escape) {
        onBack();
      } else if (key.return) {
        if (cursor === saveRow) {
          handleSave();
        } else if (cursor === backRow) {
          onBack();
        } else {
          handleFieldEdit();
        }
      }
    }
  });

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>{adapter.label} Configuration</Text>
      <Box flexDirection="column" marginTop={1}>
        {fields.map((field, idx) => {
          const isCursor = idx === cursor && !editing;
          const val = field.getValue(settings);
          const displayVal =
            editing && idx === cursor
              ? field.maskInput
                ? '\u2022'.repeat(editValue.length)
                : editValue
              : field.maskInput && val
                ? '\u2022'.repeat(Math.min(val.length, 16))
                : val;

          return (
            <Box key={field.key} flexDirection="row">
              <Text>{isCursor ? '›' : ' '} </Text>
              <Text dimColor>{field.label}: </Text>
              <Text
                backgroundColor={isCursor ? 'suggestion' : undefined}
                color={editing && idx === cursor ? 'success' : isCursor ? 'inverseText' : undefined}
              >
                {displayVal || <Text dimColor>(empty)</Text>}
              </Text>
              {editing && idx === cursor && (
                <Text dimColor>
                  {' |'} pos {editCursor}/{editValue.length}
                </Text>
              )}
            </Box>
          );
        })}
        <Box marginTop={1}>
          <Text>{cursor === saveRow ? '›' : ' '} </Text>
          <Text
            backgroundColor={cursor === saveRow ? 'suggestion' : undefined}
            color={cursor === saveRow ? 'inverseText' : undefined}
            bold
          >
            [ Save ]
          </Text>
        </Box>
        <Box>
          <Text>{cursor === backRow ? '›' : ' '} </Text>
          <Text
            backgroundColor={cursor === backRow ? 'suggestion' : undefined}
            color={cursor === backRow ? 'inverseText' : undefined}
          >
            [ Back ]
          </Text>
        </Box>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>
          {editing
            ? '\u2190\u2192 move cursor · Type to edit · Enter confirm · Esc cancel edit'
            : '\u2191\u2193 navigate · Enter edit field · Esc go back'}
        </Text>
      </Box>
    </Box>
  );
}

// ── Top-level panel ────────────────────────────────────────────────────────

function WebToolsPanel({
  onClose,
  _context: __context,
}: {
  onClose: (result?: string) => void;
  _context: LocalJSXCommandContext;
}): React.ReactNode {
  const [currentTab, setCurrentTab] = useState<'search' | 'fetch'>('search');
  const [view, setView] = useState<ViewState>({ kind: 'main' });
  // Priority order for auto mode, held locally so a reorder re-renders at once.
  const [order, setOrder] = useState<string[]>(() => getWebSearchOrder());

  const settings = getSettings_DEPRECATED() as unknown as SettingsJson;
  const currentSearch = settings.webSearchAdapter ?? 'auto';
  const currentFetch = settings.webFetchAdapter ?? 'tavily';

  const insideModal = useIsInsideModal();
  const { rows } = useTerminalSize();
  const contentHeight = insideModal ? rows + 1 : Math.max(14, Math.min(Math.floor(rows * 0.7), 24));

  useExitOnCtrlCDWithKeybindings();

  const handleSelectAdapter = useCallback(
    (key: string) => {
      const t = currentTab;
      const field = t === 'search' ? 'webSearchAdapter' : ('webFetchAdapter' as keyof SettingsJson);
      updateSettingsForSource('userSettings', { [field]: key } as SettingsJson);
      resetWebToolsSettingsCache();
      const adapters = t === 'search' ? buildSearchAdapters(order) : FETCH_ADAPTERS;
      const label = adapters.find(a => a.key === key)?.label ?? key;
      onClose(`${t === 'search' ? 'Web search' : 'Web fetch'} backend set to ${label}.`);
    },
    [currentTab, onClose, order],
  );

  const handleReorder = useCallback(
    (key: string, direction: -1 | 1): boolean => {
      const next = moveWebSearchOrder(order, key, direction);
      if (next.join(',') === order.join(',')) return false;
      setOrder(next);
      updateSettingsForSource('userSettings', { webSearchOrder: next } as SettingsJson);
      resetWebToolsSettingsCache();
      return true;
    },
    [order],
  );

  const handleConfigure = useCallback((adapter: AdapterMeta) => {
    setView({ kind: 'config', adapter });
  }, []);

  const handleBackFromConfig = useCallback(() => {
    setView({ kind: 'main' });
  }, []);

  const handleSaveConfig = useCallback(
    (msg: string) => {
      onClose(msg);
    },
    [onClose],
  );

  const handleSelectFromConfig = useCallback(
    (msg: string) => {
      // Also save the adapter selection when coming from config detail
      const adapter = (view as Extract<ViewState, { kind: 'config' }>).adapter;
      const isSearchAdapter =
        SEARCH_FIXED_ADAPTERS.some(a => a.key === adapter.key) ||
        order.includes(adapter.key) ||
        adapter.key === CUSTOM_ADAPTER.key;
      const tab = view.kind === 'config' ? (isSearchAdapter ? 'search' : 'fetch') : currentTab;
      const field = tab === 'search' ? ('webSearchAdapter' as const) : ('webFetchAdapter' as const);
      updateSettingsForSource('userSettings', { [field]: adapter.key } as SettingsJson);
      onClose(msg);
    },
    [onClose, view, currentTab, order],
  );

  if (view.kind === 'config') {
    return (
      <ConfigView
        adapter={view.adapter}
        onBack={handleBackFromConfig}
        onSave={handleSaveConfig}
        onSelect={handleSelectFromConfig}
      />
    );
  }

  // Main view with tabs
  const searchAdapters = buildSearchAdapters(order);
  const reorderableKeys = new Set(order);
  const current = currentTab === 'search' ? currentSearch : currentFetch;

  return (
    <Tabs title="Web Tools" contentHeight={contentHeight}>
      <Tab key="search" title="Search">
        <MainView
          tab={currentTab}
          adapters={searchAdapters}
          current={currentSearch}
          fieldLabel="Choose a web search backend:"
          onConfigure={handleConfigure}
          onSwitchTab={setCurrentTab}
          onSelectAdapter={handleSelectAdapter}
          onReorder={handleReorder}
          reorderableKeys={reorderableKeys}
          onClose={() => onClose('Web tools panel dismissed')}
          contentHeight={contentHeight}
        />
      </Tab>
      <Tab key="fetch" title="Fetch">
        <MainView
          tab={currentTab}
          adapters={FETCH_ADAPTERS}
          current={currentFetch}
          fieldLabel="Choose a web fetch backend:"
          onConfigure={handleConfigure}
          onSwitchTab={setCurrentTab}
          onSelectAdapter={handleSelectAdapter}
          onClose={() => onClose('Web tools panel dismissed')}
          contentHeight={contentHeight}
        />
      </Tab>
    </Tabs>
  );
}

export const call: LocalJSXCommandCall = async (onDone, context) => {
  return <WebToolsPanel onClose={onDone} _context={context} />;
};
