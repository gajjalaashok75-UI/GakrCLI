import * as React from 'react';
import { useCallback, useState } from 'react';
import { Box, Text, Tabs, Tab, useInput } from '../../ink.js';
import { useExitOnCtrlCDWithKeybindings } from '../../hooks/useExitOnCtrlCDWithKeybindings.js';
import { useTerminalSize } from '../../hooks/useTerminalSize.js';
import { useIsInsideModal } from '../../context/modalContext.js';
import { Select } from '../../components/CustomSelect/index.js';
import { Dialog } from '../../components/design-system/Dialog.js';
import { TextEntryDialog } from '../provider/provider.js';
import { getSettings_DEPRECATED, updateSettingsForSource } from '../../utils/settings/settings.js';
import { resetWebToolsSettingsCache, type WebToolsSettings } from '../../tools/webToolsConfig.js';
import {
  getWebProviderFieldValue,
  getWebProviders,
  setWebProviderFieldValue,
  type WebProviderField,
  type WebProviderInfo,
  type WebToolKind,
} from '../../tools/webToolsProviders.js';
import type { LocalJSXCommandCall, LocalJSXCommandContext } from '../../types/command.js';

type SettingsJson = Record<string, unknown> & WebToolsSettings;

type ViewState = { kind: 'main' } | { kind: 'config'; provider: WebProviderInfo };

const TAB_ORDER: WebToolKind[] = ['search', 'fetch', 'image', 'video'];

const TAB_META: Record<
  WebToolKind,
  { title: string; heading: string; empty: string }
> = {
  search: {
    title: 'Search',
    heading: 'Configure web search providers:',
    empty: 'No web search providers are available.',
  },
  fetch: {
    title: 'Fetch',
    heading: 'Configure web fetch providers:',
    empty: 'No web fetch providers are available.',
  },
  image: {
    title: 'Images',
    heading: 'Configure image search providers:',
    empty: 'No image search providers are available.',
  },
  video: {
    title: 'Videos',
    heading: 'Configure video search providers:',
    empty: 'No video search providers are available.',
  },
};

// ── Main View ──────────────────────────────────────────────────────────────

function MainView({
  tab,
  providers,
  onConfigure,
  onClose,
}: {
  tab: WebToolKind;
  providers: WebProviderInfo[];
  onConfigure: (provider: WebProviderInfo) => void;
  onClose: () => void;
}): React.ReactNode {
  const [cursor, setCursor] = useState(0);
  const meta = TAB_META[tab];

  useInput((input, key) => {
    if (key.upArrow) {
      setCursor(c => Math.max(0, c - 1));
    } else if (key.downArrow) {
      setCursor(c => Math.min(c + 1, Math.max(0, providers.length - 1)));
    } else if (key.escape) {
      onClose();
    } else if (key.return) {
      const provider = providers[cursor];
      if (provider) onConfigure(provider);
    }
  });

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>{meta.heading}</Text>
      <Box flexDirection="column" marginTop={1}>
        {providers.length === 0 ? (
          <Text dimColor>{meta.empty}</Text>
        ) : (
          providers.map((provider, idx) => {
            const isCursor = idx === cursor;
            const configured = provider.isConfigured();

            return (
              <Box key={provider.id} flexDirection="row">
                <Text>{isCursor ? '›' : ' '} </Text>
                <Text color={configured ? 'success' : undefined}>
                  {configured ? '●' : '○'}
                </Text>
                <Text> </Text>
                <Text
                  bold={isCursor}
                  backgroundColor={isCursor ? 'suggestion' : undefined}
                  color={isCursor ? 'inverseText' : undefined}
                >
                  {provider.label}
                </Text>
                <Text> </Text>
                <Text color={configured ? 'success' : undefined} dimColor={!configured}>
                  {configured ? 'Configured' : 'Not configured'}
                </Text>
                <Text dimColor> — {provider.description}</Text>
              </Box>
            );
          })
        )}
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>↑↓ navigate · Enter configure · Tab switch tab · Esc close</Text>
        <Text dimColor>
          Keyless backends run in parallel when no provider is configured.
        </Text>
      </Box>
    </Box>
  );
}

// ── Config View ────────────────────────────────────────────────────────────

function ConfigView({
  provider,
  onBack,
  onSave,
}: {
  provider: WebProviderInfo;
  onBack: () => void;
  onSave: (msg: string) => void;
}): React.ReactNode {
  const fields = provider.fields;
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<SettingsJson>(
    () => ({ ...getSettings_DEPRECATED() }) as SettingsJson,
  );

  if (step < fields.length) {
    const field = fields[step]!;
    return (
      <TextEntryDialog
        resetStateKey={`${provider.id}:${field.key}:${step}`}
        title={`${provider.label} setup`}
        subtitle={`Step ${step + 1} of ${fields.length}`}
        description={`Enter the ${field.label} for ${provider.label}. Leave blank to clear it.`}
        initialValue={getWebProviderFieldValue(draft, field)}
        placeholder={field.placeholder}
        mask={field.mask ? '*' : undefined}
        allowEmpty
        onSubmit={value => {
          setDraft(
            current => setWebProviderFieldValue(current, field, value) as SettingsJson,
          );
          setStep(s => s + 1);
        }}
        onCancel={() => {
          if (step === 0) {
            onBack();
          } else {
            setStep(s => s - 1);
          }
        }}
      />
    );
  }

  return (
    <SaveConfigStep
      provider={provider}
      fields={fields}
      draft={draft}
      onBack={() => setStep(fields.length - 1)}
      onCancel={onBack}
      onSave={() => {
        const updated = { ...getSettings_DEPRECATED() } as SettingsJson;
        for (const field of fields) {
          (updated as Record<string, unknown>)[field.key] = draft[field.key];
        }
        updateSettingsForSource('userSettings', updated);
        // webToolsConfig caches settings for a second; drop it so the next
        // web tool call in this session sees what was just saved.
        resetWebToolsSettingsCache();
        onSave(`Configuration saved for ${provider.label}.`);
      }}
    />
  );
}

function SaveConfigStep({
  provider,
  fields,
  draft,
  onBack,
  onCancel,
  onSave,
}: {
  provider: WebProviderInfo;
  fields: WebProviderField[];
  draft: SettingsJson;
  onBack: () => void;
  onCancel: () => void;
  onSave: () => void;
}): React.ReactNode {
  return (
    <Dialog title={`${provider.label} setup`} subtitle="Save configuration" onCancel={onCancel}>
      <Box flexDirection="column" gap={1}>
        <Text>Review the values below, then save or go back to edit.</Text>
        <Box flexDirection="column">
          {fields.map(field => {
            const value = getWebProviderFieldValue(draft, field);
            const display = !value
              ? '(empty)'
              : field.mask
                ? '•'.repeat(Math.min(value.length, 16))
                : value;
            return (
              <Text key={field.key} dimColor>
                {field.label}: {display}
              </Text>
            );
          })}
        </Box>
        <Select
          options={[
            { label: 'Save configuration', value: 'save' },
            { label: 'Back', value: 'back' },
          ]}
          defaultValue="save"
          defaultFocusValue="save"
          visibleOptionCount={2}
          onChange={(value: string) => {
            if (value === 'save') {
              onSave();
            } else {
              onBack();
            }
          }}
          onCancel={onCancel}
        />
      </Box>
    </Dialog>
  );
}

// ── Top-level panel ────────────────────────────────────────────────────────

function WebToolsPanel({
  onClose,
}: {
  onClose: (result?: string) => void;
}): React.ReactNode {
  const [currentTab, setCurrentTab] = useState<WebToolKind>('search');
  const [view, setView] = useState<ViewState>({ kind: 'main' });

  const insideModal = useIsInsideModal();
  const { rows } = useTerminalSize();
  const contentHeight = insideModal ? rows + 1 : Math.max(14, Math.min(Math.floor(rows * 0.7), 24));

  useExitOnCtrlCDWithKeybindings();

  const handleConfigure = useCallback((provider: WebProviderInfo) => {
    setView({ kind: 'config', provider });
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

  if (view.kind === 'config') {
    return (
      <ConfigView
        provider={view.provider}
        onBack={handleBackFromConfig}
        onSave={handleSaveConfig}
      />
    );
  }

  const renderTab = (tab: WebToolKind) => (
    <MainView
      key={tab}
      tab={tab}
      providers={getWebProviders(tab)}
      onConfigure={handleConfigure}
      onClose={() => onClose('Web tools panel dismissed')}
    />
  );

  return (
    <Tabs
      title="Web Tools"
      selectedTab={currentTab}
      onTabChange={id => setCurrentTab(id as WebToolKind)}
      contentHeight={contentHeight}
    >
      {TAB_ORDER.map(tab => (
        <Tab key={tab} title={TAB_META[tab].title}>
          {renderTab(tab)}
        </Tab>
      ))}
    </Tabs>
  );
}

export const call: LocalJSXCommandCall = async (onDone, _context: LocalJSXCommandContext) => {
  return <WebToolsPanel onClose={onDone} />;
};
